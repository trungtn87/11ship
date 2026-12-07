package vn.eleven.m14.flutter

import android.content.Context
import android.content.Intent
import android.location.Location
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors
import vn.eleven.m14.gps.Fix
import vn.eleven.m14.gps.HttpsReportTransport
import vn.eleven.m14.gps.LocationReporter
import vn.eleven.m14.gps.RecorderService
import vn.eleven.m14.gps.ReportListener
import vn.eleven.m14.gps.ReportRules

class ShipLocationService: RecorderService() {
    override val notificationTitle = "11Ship đang chia sẻ vị trí"
    override val notificationText = "Để nhận đơn gần bạn và cập nhật tiến trình giao hàng · tắt Online để dừng"
    override val stopActionLabel: String? = null
    override val restartPolicy: Int get() = if (link(this).getBoolean(WANTED, false)) START_STICKY else START_NOT_STICKY

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val reporter: LocationReporter by lazy {
        LocationReporter(HttpsReportTransport(), ShipSessionLink, listener, System::currentTimeMillis, { task -> worker.execute(task) })
    }

    private val listener: ReportListener = object: ReportListener {
        override fun uploaded(atWallMs: Long, shouldShare: Boolean?, intentOnline: Boolean?) {
            val edit = preferences(this@ShipLocationService).edit().putLong("uploadedAt", atWallMs).putString("uploadState", "OK")
            if (shouldShare == null) edit.remove("shouldShare") else edit.putBoolean("shouldShare", shouldShare)
            if (intentOnline == null) edit.remove("intentOnline") else edit.putBoolean("intentOnline", intentOnline)
            edit.apply()
            announce()
        }
        override fun failed() {
            preferences(this@ShipLocationService).edit().putString("uploadState", "FAILED").apply()
            announce()
            main.postDelayed({
                if (hasPrecisePermission()) reporter.retryLatest() else shutdown("Quyền vị trí đã bị thu hồi")
            }, RETRY_MS)
        }
        override fun refused() {
            preferences(this@ShipLocationService).edit().putString("uploadState", "REFUSED").apply()
            announce()
        }
        override fun sessionEnded() {
            preferences(this@ShipLocationService).edit().putString("uploadState", "SESSION_ENDED").apply()
            stopFor("Phiên đăng nhập đã kết thúc — dừng chia sẻ vị trí")
        }
        override fun notNeeded() {
            stopFor("Đã dừng chia sẻ vị trí — không còn đơn cần xử lý")
        }
    }

    private fun announce() = publish()

    private fun stopFor(reason: String) { main.post { shutdown(reason) } }

    override fun mayStart(intent: Intent?): Boolean {
        val store = link(this)
        val base = intent?.getStringExtra(EXTRA_BASE)
        val fingerprint = intent?.getStringExtra(EXTRA_FINGERPRINT)
        if (base != null || fingerprint != null) {
            if (base == null || fingerprint == null || !ReportRules.validBase(base)) return false
            store.edit().putString(BASE, base).putString(FINGERPRINT, fingerprint).putBoolean(WANTED, true).apply()
        } else if (!store.getBoolean(WANTED, false)) {
            return false
        }
        if (!reporter.running) {
            val savedBase = store.getString(BASE, null)
            val savedFingerprint = store.getString(FINGERPRINT, null)
            if (savedBase == null || savedFingerprint == null) return false
            reporter.start(savedBase, savedFingerprint)
            preferences(this).edit().remove("uploadedAt").remove("shouldShare").remove("intentOnline").remove("uploadState").apply()
        }
        return true
    }

    override fun onAcceptedLocation(location: Location) {
        reporter.submit(Fix(location.latitude, location.longitude, location.accuracy, location.time, location.elapsedRealtimeNanos / 1_000_000L))
    }

    override fun onShutdown() {
        reporter.stop()
        main.removeCallbacksAndMessages(null)
        clearLink(this)
    }

    override fun onDestroy() {
        super.onDestroy()
        worker.shutdownNow()
    }

    companion object {
        const val EXTRA_BASE = "vn.eleven.m14.ship.BASE"
        const val EXTRA_FINGERPRINT = "vn.eleven.m14.ship.FINGERPRINT"
        private const val BASE = "base"
        private const val FINGERPRINT = "fingerprint"
        private const val WANTED = "wanted"
        private const val RETRY_MS = 10_000L

        private fun link(c: Context) = c.getSharedPreferences("m14-ship-link", Context.MODE_PRIVATE)

        fun clearLink(c: Context) {
            link(c).edit().clear().apply()
        }

        fun startIntent(c: Context, base: String, token: String): Intent =
            Intent(c, ShipLocationService::class.java).putExtra(EXTRA_BASE, base).putExtra(EXTRA_FINGERPRINT, ReportRules.fingerprint(token))
    }
}
