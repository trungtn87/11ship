package vn.eleven.m14.gps

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.*
import android.os.*

/** No boot receiver, uploads, or location access until an explicit foreground start. */
open class RecorderService: Service() {
    companion object {
        @Volatile var runningInProcess = false
            private set
        const val ACTION = "vn.eleven.m14.GPS_STATE"
        const val STOP = "vn.eleven.m14.STOP"
        const val CHANNEL = "m14-recording"
        fun preferences(c: Context) = c.getSharedPreferences("m14-gps", Context.MODE_PRIVATE)
        fun active(c: Context): Boolean = preferences(c).getBoolean("recording", false)
    }
    protected open val notificationTitle = "11Ship đang cập nhật vị trí"
    protected open val notificationText = "Chu kỳ mục tiêu 60 giây · chỉ giữ vị trí mới nhất"
    /** The notification's own stop button; null removes it (11Ship stops sharing with its online button, not with the notification). */
    protected open val stopActionLabel: String? = "Dừng ghi"
    /** Optional test-only sink; production core has no database or history dependency. */
    protected open fun onAcceptedLocation(location: Location) {}
    /** A service that may be restarted by the system (a null intent) decides here whether anyone still wants it; false = stop at once. */
    protected open fun mayStart(intent: Intent?): Boolean = true
    /** What the system does after the process dies: the GPS test app never restarts by itself. */
    protected open val restartPolicy: Int get() = START_NOT_STICKY
    /** Called once when collection ends, for every reason (stop button, permission lost, owner's stop, system). */
    protected open fun onShutdown() {}
    /** Tells whoever listens (the Flutter plugin) that the state in the preferences changed. */
    protected fun publish() { sendBroadcast(Intent(ACTION).setPackage(packageName)) }
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var manager: LocationManager
    private var request: FreshLocationRequest? = null
    private var wake: PowerManager.WakeLock? = null
    private var coldAttempt = true
    private var running = false
    private var lastAcceptedElapsed = 0L
    private val cycle = object: Runnable {
        override fun run() { if(running) { acquire(); handler.postDelayed(this, 60_000) } }
    }
    override fun onCreate() {
        super.onCreate()
        manager = getSystemService(LocationManager::class.java)
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL,"Đang ghi GPS",NotificationManager.IMPORTANCE_LOW))
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if(intent?.action == STOP) { shutdown(); return START_NOT_STICKY }
        if (!hasPrecisePermission()) {
            shutdown("Chưa được cấp quyền vị trí chính xác")
            return START_NOT_STICKY
        }
        val stop = PendingIntent.getService(this,1,Intent(this,javaClass).setAction(STOP),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let { PendingIntent.getActivity(this,2,it,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
        val builder = Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle(notificationTitle).setContentText(notificationText)
            .setOngoing(true).setContentIntent(open)
        stopActionLabel?.let { builder.addAction(Notification.Action.Builder(null,it,stop).build()) }
        val notification = builder.build()
        try {
            if(Build.VERSION.SDK_INT >= 29) startForeground(14,notification,ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION) else startForeground(14,notification)
        } catch (_: SecurityException) {
            shutdown("Mở ứng dụng và kiểm tra quyền vị trí chính xác")
            return START_NOT_STICKY
        } catch (_: IllegalStateException) {
            shutdown("Mở ứng dụng để chia sẻ lại vị trí")
            return START_NOT_STICKY
        }
        if(!mayStart(intent)) { shutdown(); return START_NOT_STICKY }
        if(!running) {
            running=true; runningInProcess=true
            preferences(this).edit().putBoolean("recording",true)
                .remove("lat").remove("lon").remove("time").remove("elapsed").remove("accuracy").apply()
            // Keeps the target timer running with the screen locked; GPS uses a bounded initial cold-fix window, then at most 25s/min. GPS and network are both requested.
            wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"11Ship:GPSRecording").also { it.acquire() }
            cycle.run()
        }
        return restartPolicy
    }
    protected fun hasPrecisePermission(): Boolean =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun acquire() {
        if (!hasPrecisePermission()) { shutdown("Quyền vị trí đã bị thu hồi"); return }
        if(request != null) return
        state("Đang lấy vị trí qua GPS và mạng…", "ACQUIRING")
        val fixTimeout=if(coldAttempt) 120_000L else 25_000L
        coldAttempt=false
        val current = FreshLocationRequest(manager, handler, true)
        request = current
        current.start(timeoutMillis = fixTimeout, onFix = { location ->
            if(running && request === current) {
                request = null
                if (!hasPrecisePermission()) {
                    shutdown("Quyền vị trí đã bị thu hồi")
                    return@start
                }
                if(location.elapsedRealtimeNanos > lastAcceptedElapsed) {
                    lastAcceptedElapsed=location.elapsedRealtimeNanos
                    onAcceptedLocation(location)
                    preferences(this).edit().putString("lat",location.latitude.toString()).putString("lon",location.longitude.toString())
                        .putFloat("accuracy",location.accuracy).putLong("time",location.time).putLong("elapsed",location.elapsedRealtimeNanos/1_000_000).apply()
                    state("Đã lấy vị trí mới · sai số khoảng ${location.accuracy.toInt()} m", "FIX")
                }
            }
        }, onFailure = { code ->
            if(running && request === current) {
                request = null
                when(code) {
                    "DENIED" -> shutdown("Quyền vị trí đã bị thu hồi — hãy cấp lại quyền để tiếp tục")
                    "DISABLED" -> state("Định vị đang tắt — bật Vị trí trên điện thoại", "DISABLED")
                    "TIMEOUT" -> state("Hết thời gian chờ vị trí mới — sẽ thử lại ở chu kỳ tiếp theo", "TIMEOUT")
                    else -> state("Chưa lấy được vị trí từ GPS và mạng — sẽ thử lại")
                }
            }
        })
    }
    private fun cancelFix() { request?.cancel(); request=null }
    private fun state(message: String, code: String = "UNAVAILABLE") {
        preferences(this).edit().putString("status",message).putString("fixState",code).apply()
        sendBroadcast(Intent(ACTION).setPackage(packageName))
    }
    protected fun shutdown(reason: String = "Đã dừng ghi — không tiếp tục thu thập vị trí") {
        running=false; runningInProcess=false; handler.removeCallbacksAndMessages(null); cancelFix()
        onShutdown()
        preferences(this).edit().putBoolean("recording",false)
            .remove("lat").remove("lon").remove("time").remove("elapsed").remove("accuracy").apply()
        wake?.let { if(it.isHeld) it.release() }; wake=null
        state(reason)
        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf()
    }
    override fun onDestroy() { if(running) shutdown(); super.onDestroy() }
    override fun onBind(intent: Intent?): IBinder? = null
}
