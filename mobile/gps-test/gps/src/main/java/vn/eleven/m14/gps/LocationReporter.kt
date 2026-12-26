package vn.eleven.m14.gps

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

data class Fix(val lat: Double, val lon: Double, val accuracyM: Float, val measuredAtMs: Long, val elapsedMs: Long, val mock: Boolean = false)

object ReportRules {
    const val MAX_ACCURACY_M = 1000f
    const val MAX_AGE_MS = 120_000L

    fun valid(fix: Fix, nowMs: Long): Boolean {
        val age = nowMs - fix.measuredAtMs
        return !fix.mock && fix.lat.isFinite() && fix.lat in -90.0..90.0 && fix.lon.isFinite() && fix.lon in -180.0..180.0 &&
            fix.accuracyM.isFinite() && fix.accuracyM > 0f && fix.accuracyM <= MAX_ACCURACY_M && age in 0 until MAX_AGE_MS
    }

    fun body(fix: Fix): String = "{\"lat\":${fix.lat},\"lng\":${fix.lon},\"accuracy_m\":${fix.accuracyM.toDouble()}}"

    fun fingerprint(token: String): String =
        MessageDigest.getInstance("SHA-256").digest(token.toByteArray(Charsets.UTF_8)).take(8).joinToString("") { "%02x".format(it) }

    fun flag(body: String, name: String): Boolean? = Regex("\"$name\"\\s*:\\s*(true|false)").find(body)?.groupValues?.get(1)?.toBooleanStrictOrNull()

    fun validBase(base: String): Boolean = Regex("https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/?").matches(base)
}

data class ReportResponse(val status: Int, val body: String)

interface ReportTransport {
    @Throws(IOException::class)
    fun put(url: String, token: String, body: String): ReportResponse

    fun cancel()
}

interface SessionLink {
    @Throws(Exception::class)
    fun token(): String?
}

interface ReportListener {
    fun uploaded(atWallMs: Long, shouldShare: Boolean?, intentOnline: Boolean?)
    fun failed()
    fun refused()
    fun sessionEnded()
    fun notNeeded()
}

class LocationReporter(
    private val transport: ReportTransport,
    private val link: SessionLink,
    private val listener: ReportListener,
    private val clock: () -> Long,
    private val executor: (Runnable) -> Unit,
    private val stopGraceMs: Long = 90_000L,
) {
    private val lock = Any()
    private var base: String? = null
    private var fingerprint: String? = null
    private var startedAtMs = 0L
    private var generation = 0
    private var inFlight = false
    private var pending: Fix? = null
    private var latest: Fix? = null
    private var lastSentElapsed = Long.MIN_VALUE
    private var retried = false

    fun start(base: String, fingerprint: String) {
        synchronized(lock) {
            require(ReportRules.validBase(base)) { "address" }
            generation++
            this.base = base.trimEnd('/')
            this.fingerprint = fingerprint
            startedAtMs = clock()
            inFlight = false
            pending = null
            latest = null
            lastSentElapsed = Long.MIN_VALUE
            retried = false
        }
    }

    fun stop() {
        synchronized(lock) {
            generation++
            base = null
            fingerprint = null
            pending = null
            latest = null
            inFlight = false
        }
        transport.cancel()
    }

    val running: Boolean get() = synchronized(lock) { base != null }

    fun submit(fix: Fix) {
        val go = synchronized(lock) {
            if (base == null || !ReportRules.valid(fix, clock()) || fix.elapsedMs <= lastSentElapsed) return
            latest = fix
            retried = false
            pending = fix
            if (inFlight) false else { inFlight = true; true }
        }
        if (go) executor(Runnable { drain() })
    }

    fun retryLatest() {
        val go = synchronized(lock) {
            val fix = latest
            if (base == null || fix == null || retried || fix.elapsedMs <= lastSentElapsed || !ReportRules.valid(fix, clock())) return
            retried = true
            pending = fix
            if (inFlight) false else { inFlight = true; true }
        }
        if (go) executor(Runnable { drain() })
    }

    private class Job(val fix: Fix, val gen: Int, val url: String, val expected: String)

    private fun drain() {
        while (true) {
            val job = synchronized(lock) {
                val fix = pending
                val target = base
                if (fix == null || target == null) {
                    inFlight = false
                    null
                } else {
                    pending = null
                    Job(fix, generation, "$target/v1/driver/location", fingerprint ?: "")
                }
            } ?: return
            send(job.fix, job.gen, job.url, job.expected)
            if (!current(job.gen)) return
        }
    }

    private fun send(fix: Fix, gen: Int, url: String, expected: String) {
        val token = try {
            link.token()
        } catch (e: Exception) {
            if (current(gen)) listener.failed()
            return
        }
        if (token == null || ReportRules.fingerprint(token) != expected) {
            if (current(gen)) { stopped(gen); listener.sessionEnded() }
            return
        }
        val response = try {
            transport.put(url, token, ReportRules.body(fix))
        } catch (e: IOException) {
            if (current(gen)) listener.failed()
            return
        }
        if (!current(gen)) return
        when {
            response.status == 200 -> {
                val shouldShare = ReportRules.flag(response.body, "should_share_location")
                synchronized(lock) { lastSentElapsed = maxOf(lastSentElapsed, fix.elapsedMs) }
                listener.uploaded(clock(), shouldShare, ReportRules.flag(response.body, "intent_online"))
                val grace = synchronized(lock) { clock() - startedAtMs < stopGraceMs }
                if (shouldShare == false && !grace) { stopped(gen); listener.notNeeded() }
            }
            response.status == 401 -> { stopped(gen); listener.sessionEnded() }
            response.status in 400..499 -> listener.refused()
            else -> listener.failed()
        }
    }

    private fun current(gen: Int): Boolean = synchronized(lock) { generation == gen && base != null }

    private fun stopped(gen: Int) {
        synchronized(lock) {
            if (generation == gen) { generation++; base = null; fingerprint = null; pending = null; latest = null }
        }
    }
}

class HttpsReportTransport : ReportTransport {
    @Volatile private var connection: HttpURLConnection? = null

    override fun put(url: String, token: String, body: String): ReportResponse {
        val target = URL(url)
        if (target.protocol != "https") throw IOException("https only")
        val c = target.openConnection() as HttpURLConnection
        connection = c
        try {
            c.requestMethod = "PUT"
            c.connectTimeout = 15_000
            c.readTimeout = 15_000
            c.doOutput = true
            c.instanceFollowRedirects = false
            c.setRequestProperty("authorization", "Bearer $token")
            c.setRequestProperty("content-type", "application/json; charset=utf-8")
            c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = c.responseCode
            val stream = if (status >= 400) c.errorStream else c.inputStream
            val text = stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
            return ReportResponse(status, text)
        } finally {
            connection = null
            c.disconnect()
        }
    }

    override fun cancel() { connection?.disconnect() }
}
