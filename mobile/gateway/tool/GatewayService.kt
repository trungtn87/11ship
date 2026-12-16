package vn.eleven.gateway

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.telephony.SmsManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class GatewayService : Service() {
    companion object {
        @Volatile
        var running = false
            private set

        const val ACTION_STOP = "vn.eleven.gateway.STOP"
        private const val ACTION_SENT = "vn.eleven.gateway.SMS_SENT"
        private const val ACTION_DELIVERED = "vn.eleven.gateway.SMS_DELIVERED"
        private const val CHANNEL = "gateway"
        private const val NOTIFICATION_ID = 1811
        internal val TEXT = Regex(
            "^(?:11Food&Ship: Ma OTP|11Ship: Ma (?:xac thuc dang ky|dat lai mat khau|kich hoat quan tri)) cua ban la [0-9]{6}\\. " +
                "Hieu luc [0-9]{1,2} phut\\. Khong chia se ma nay\\.$"
        )
        private val PHONE = Regex("^\\+84[0-9]{9}$")

        fun start(ctx: Context) {
            ContextCompat.startForegroundService(ctx, Intent(ctx, GatewayService::class.java))
        }

        fun stop(ctx: Context) {
            if (running) {
                ContextCompat.startForegroundService(
                    ctx, Intent(ctx, GatewayService::class.java).setAction(ACTION_STOP)
                )
            }
        }
    }

    @Volatile
    private var stopRequested = false

    @Volatile
    private var currentTask = "IDLE"
    private val worker = SingleWorker({ loop() }, { Handler(Looper.getMainLooper()).post { finish() } })

    @Volatile
    private var destroyed = false
    private var pollSeconds = 5
    private var lastBeat = 0L
    private var wakeLock: PowerManager.WakeLock? = null
    private val sentResults = ConcurrentHashMap<String, LinkedBlockingQueue<Int>>()
    private lateinit var flusher: ReportFlusher
    private var activeApi: GatewayApi? = null

    private val resultReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val job = intent.getStringExtra("job") ?: return
            when (intent.action) {
                ACTION_SENT -> sentResults[job]?.offer(resultCode)
                ACTION_DELIVERED -> {
                    if (resultCode != Activity.RESULT_OK) return
                    val attempt = intent.getStringExtra("attempt") ?: return
                    Thread {
                        try {
                            val base = GatewayStore.baseUrl(applicationContext)
                            val cred = GatewayStore.loadCredential(applicationContext)
                            if (base != null && cred != null) {
                                GatewayApi(base, cred).ack(job, attempt, "DELIVERED", null)
                            }
                        } catch (e: Exception) {
                        }
                    }.start()
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val filter = IntentFilter().apply {
            addAction(ACTION_SENT)
            addAction(ACTION_DELIVERED)
        }
        ContextCompat.registerReceiver(this, resultReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        enterForeground("Đang khởi động...")
        if (intent?.action == ACTION_STOP) {
            stopRequested = true
            GatewayStore.setStopReason(this, StopReason.USER)
            worker.stop()
            if (!worker.active) stopSelf()
            return START_NOT_STICKY
        }
        if (!GatewayStore.isPaired(this) || !GatewayStore.isEnabled(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        val stopping = stopRequested
        stopRequested = false
        running = true
        if (wakeLock == null) {
            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "11ship:gateway").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        if (!worker.active) noteOrphanedRun(this)
        if (!worker.start() && stopping) worker.restartAfterCurrent()
        return START_STICKY
    }

    override fun onDestroy() {
        if (worker.active && !stopRequested) GatewayStore.setStopReason(this, StopReason.SYSTEM)
        destroyed = true
        stopRequested = true
        running = false
        try {
            unregisterReceiver(resultReceiver)
        } catch (e: Exception) {
        }
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    private fun loop() {
        GatewayStore.setServiceActive(this, true)
        pollSeconds = 5
        lastBeat = 0L
        activeApi = null
        flusher = ReportFlusher(
            ContextPendingStore(this),
            ack = { report ->
                val client = activeApi ?: throw IOException("no connection")
                try {
                    client.ack(report.jobId, report.attemptId, report.result, report.errorCode)
                } catch (e: GatewayApi.Rejected) {
                    throw AckHttpError(e.status)
                } catch (e: GatewayApi.ServerError) {
                    throw AckHttpError(e.status)
                }
            },
            sleep = { seconds -> sleepSeconds(seconds) },
        )
        var recovered = false
        try {
            val end = GatewayLoop(
                stopRequested = { stopRequested },
                isPaired = { GatewayStore.isPaired(this) },
                session = { session() },
                turn = { current ->
                    if (!recovered) {
                        recoverCrashedAttempt()
                        recovered = true
                    }
                    turn(GatewayApi(current.baseUrl, current.credential))
                },
                failed = { error, backoffSeconds -> onFailure(error, backoffSeconds) },
                sleep = { seconds -> sleepSeconds(seconds) },
            ).run()
            if (end != null) applyStop(this, end)
        } finally {
            activeApi?.let {
                try {
                    currentTask = "IDLE"
                    it.heartbeat(versionName(), hasSmsPermission(), true, versionCode(), telemetry())
                } catch (e: Throwable) {
                }
            }
            GatewayStore.setServiceActive(this, false)
        }
    }

    private fun finish() {
        if (destroyed || worker.active) return
        running = false
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun session(): GatewaySession? {
        val base = GatewayStore.baseUrl(this) ?: return null
        val credential = GatewayStore.loadCredential(this) ?: return null
        return GatewaySession(base, credential)
    }

    private fun turn(client: GatewayApi): Int {
        activeApi = client
        val permission = hasSmsPermission()
        val now = System.currentTimeMillis()
        if (now - lastBeat > 60_000) {
            val beat = client.heartbeat(versionName(), permission, false, versionCode(), telemetry())
            pollSeconds = beat.pollSeconds.coerceIn(2, 60)
            GatewayStore.setUpdateHint(this, beat.update?.versionName)
            lastBeat = now
        }
        if (!flusher.mayClaim()) {
            GatewayStore.recordConnection(this, false, flusher.lastFailureCode ?: "ACK_PENDING", null)
            setStatus("Chờ báo kết quả gửi về VPS, tạm chưa nhận việc mới")
            return pollSeconds
        }
        val claimReqId = try {
            GatewayStore.getOrCreateClaimRequestId(this)
        } catch (e: IllegalStateException) {
            GatewayStore.recordConnection(this, false, "STORAGE", null)
            setStatus("Lỗi lưu trữ thiết bị, thử lại sau ${pollSeconds}s")
            return pollSeconds
        }
        val claim = client.claim(permission, false, claimReqId)
        GatewayStore.recordConnection(this, true, null, claim.sendingEnabled)
        setStatus(if (claim.sendingEnabled) "Đã kết nối VPS" else "Đã kết nối, VPS đang tắt gửi SMS")
        val job = claim.job
        if (job != null) {
            process(client, job)
            return 0
        }
        GatewayStore.clearClaimRequestId(this)
        return pollSeconds
    }

    private fun onFailure(error: Throwable, backoffSeconds: Int) {
        if (error is GatewayApi.Rejected && error.status != 429) {
            GatewayStore.clearClaimRequestId(this)
        }
        GatewayStore.recordConnection(this, false, errorCode(error), null)
        setStatus(
            if (error is CredentialUnreadable) "Chưa đọc được mã ghép cặp, thử lại sau ${backoffSeconds}s"
            else "Mất kết nối VPS, thử lại sau ${backoffSeconds}s"
        )
    }

    private fun sleepSeconds(seconds: Int): Boolean {
        return try {
            Thread.sleep(seconds * 1000L)
            !stopRequested
        } catch (e: InterruptedException) {
            false
        }
    }

    private fun errorCode(e: Throwable): String = when (e) {
        is CredentialUnreadable -> "CREDENTIAL_UNREADABLE"
        is GatewayApi.ServerError -> "SERVER_${e.status}"
        is GatewayApi.Rejected -> "REJECTED_${e.status}"
        is javax.net.ssl.SSLException -> "TLS"
        is java.net.UnknownHostException -> "DNS"
        is java.net.SocketTimeoutException -> "TIMEOUT"
        is IOException -> "NETWORK"
        is IllegalStateException -> "STORAGE"
        is Error -> "CRASH"
        else -> "ERROR"
    }

    private fun process(api: GatewayApi, job: GatewayApi.Job) {
        if (!PHONE.matches(job.to) || !TEXT.matches(job.text) || job.text.length > 160) {
            GatewayStore.clearClaimRequestId(this)
            report(api, job.jobId, job.attemptId, "FAILED", "REJECTED_TEMPLATE")
            return
        }
        if (!hasSmsPermission()) {
            GatewayStore.clearClaimRequestId(this)
            report(api, job.jobId, job.attemptId, "FAILED", "NO_PERMISSION")
            return
        }
        if (!GatewayStore.markAttempt(this, job.jobId, job.attemptId)) {
            return
        }
        GatewayStore.clearClaimRequestId(this)
        currentTask = "SENDING"
        val results = LinkedBlockingQueue<Int>()
        sentResults[job.jobId] = results
        try {
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val sentIntent = Intent(ACTION_SENT).setPackage(packageName)
                .putExtra("job", job.jobId).putExtra("attempt", job.attemptId)
            val deliveredIntent = Intent(ACTION_DELIVERED).setPackage(packageName)
                .putExtra("job", job.jobId).putExtra("attempt", job.attemptId)
            val code = job.jobId.hashCode()
            val sentPi = PendingIntent.getBroadcast(this, code, sentIntent, flags)
            val deliveredPi = PendingIntent.getBroadcast(this, code xor 0x5a5a5a5a, deliveredIntent, flags)
            try {
                smsManager().sendTextMessage(job.to, null, job.text, sentPi, deliveredPi)
            } catch (e: Exception) {
                report(api, job.jobId, job.attemptId, "FAILED", "SEND_EXCEPTION")
                return
            }
            val sent = results.poll(45, TimeUnit.SECONDS)
            when {
                sent == null -> report(api, job.jobId, job.attemptId, "UNKNOWN", "NO_SENT_REPORT")
                sent == Activity.RESULT_OK -> report(api, job.jobId, job.attemptId, "SENT", null)
                else -> report(api, job.jobId, job.attemptId, "FAILED", sendErrorName(sent))
            }
        } catch (e: InterruptedException) {
            report(api, job.jobId, job.attemptId, "UNKNOWN", "INTERRUPTED")
        } finally {
            sentResults.remove(job.jobId)
        }
    }

    private fun sendErrorName(code: Int): String = when (code) {
        SmsManager.RESULT_ERROR_GENERIC_FAILURE -> "GENERIC_FAILURE"
        SmsManager.RESULT_ERROR_RADIO_OFF -> "RADIO_OFF"
        SmsManager.RESULT_ERROR_NULL_PDU -> "NULL_PDU"
        SmsManager.RESULT_ERROR_NO_SERVICE -> "NO_SERVICE"
        SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "LIMIT_EXCEEDED"
        else -> "ERROR_$code"
    }

    private fun report(api: GatewayApi, jobId: String, attemptId: String, result: String, errorCode: String?) {
        activeApi = api
        flusher.record(PendingReport(jobId, attemptId, result, errorCode))
        GatewayStore.clearAttempt(this)
        GatewayStore.countResult(this, result == "SENT")
        currentTask = "REPORTING"
        try {
            flusher.flush()
        } finally {
            currentTask = "IDLE"
        }
    }

    private fun recoverCrashedAttempt() {
        val crashed = GatewayStore.attempt(this) ?: return
        if (GatewayStore.pending(this) == null) {
            GatewayStore.savePending(
                this, PendingReport(crashed.first, crashed.second, "UNKNOWN", "RESTARTED")
            )
            GatewayStore.countResult(this, false)
        }
        GatewayStore.clearAttempt(this)
    }

    private fun hasSmsPermission() =
        ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED

    @Suppress("DEPRECATION")
    private fun smsManager(): SmsManager =
        if (Build.VERSION.SDK_INT >= 31) getSystemService(SmsManager::class.java) else SmsManager.getDefault()

    private fun telemetry(): Telemetry =
        DeviceTelemetry.read(this, GatewayStore.unreportedCount(this), currentTask, GatewayStore.lastError(this))

    @Suppress("DEPRECATION")
    private fun versionCode(): Int? = try {
        val info = packageManager.getPackageInfo(packageName, 0)
        (if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()).toInt().takeIf { it > 0 }
    } catch (e: Exception) {
        null
    }

    private fun versionName(): String = try {
        packageManager.getPackageInfo(packageName, 0).versionName ?: "0"
    } catch (e: Exception) {
        "0"
    }

    private fun notification(text: String): Notification {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "11Ship SMS Gateway", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("11Ship SMS Gateway")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
    }

    private fun enterForeground(text: String) {
        val n = notification(text)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, n)
        }
    }

    private fun setStatus(text: String) {
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .notify(NOTIFICATION_ID, notification(text))
    }
}
