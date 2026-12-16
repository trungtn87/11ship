package vn.eleven.gateway

import android.content.Context

enum class StopReason { UNAUTHORIZED, NOT_PAIRED, USER, SYSTEM, CRASH }

class GatewaySession(val baseUrl: String, val credential: String)

class CredentialUnreadable : Exception("credential unreadable")

class GatewayLoop(
    private val stopRequested: () -> Boolean,
    private val isPaired: () -> Boolean,
    private val session: () -> GatewaySession?,
    private val turn: (GatewaySession) -> Int,
    private val failed: (Throwable, Int) -> Unit,
    private val sleep: (Int) -> Unit,
) {
    fun run(): StopReason? {
        var backoffSeconds = 0
        while (!stopRequested()) {
            try {
                if (!isPaired()) return StopReason.NOT_PAIRED
                val wait = turn(session() ?: throw CredentialUnreadable())
                backoffSeconds = 0
                if (wait > 0) sleep(wait)
            } catch (e: GatewayApi.Unauthorized) {
                return StopReason.UNAUTHORIZED
            } catch (e: Throwable) {
                if (stopRequested()) break
                backoffSeconds = if (backoffSeconds == 0) 5 else minOf(60, backoffSeconds * 2)
                try {
                    failed(e, backoffSeconds)
                } catch (ignored: Throwable) {
                }
                sleep(backoffSeconds)
            }
        }
        return null
    }
}

class SingleWorker(private val body: () -> Unit, private val finished: () -> Unit) {
    private var thread: Thread? = null
    private var restart = false

    @Volatile
    var active = false
        private set

    @Synchronized
    fun start(): Boolean {
        if (active) return false
        active = true
        restart = false
        thread = Thread({ drive() }, "gateway-loop").also { it.start() }
        return true
    }

    @Synchronized
    fun restartAfterCurrent() {
        restart = true
    }

    @Synchronized
    fun stop() {
        restart = false
        thread?.interrupt()
    }

    private fun drive() {
        do {
            body()
        } while (runAgain())
        finished()
    }

    @Synchronized
    private fun runAgain(): Boolean {
        if (restart) {
            restart = false
            return true
        }
        active = false
        return false
    }
}

object GatewayWatchdog {
    fun ensure(ctx: Context?, running: Boolean, start: () -> Unit): Boolean {
        if (running || !GatewayStore.isPaired(ctx) || !GatewayStore.isEnabled(ctx)) return false
        return try {
            start()
            true
        } catch (e: Exception) {
            GatewayStore.recordConnection(ctx, false, "START_BLOCKED", null)
            false
        }
    }
}

fun applyStop(ctx: Context?, reason: StopReason) {
    if (reason == StopReason.UNAUTHORIZED) {
        GatewayStore.clearClaimRequestId(ctx)
        GatewayStore.setAuthFailed(ctx, true)
    }
    GatewayStore.setEnabled(ctx, false)
    GatewayStore.recordConnection(ctx, false, reason.name, null)
    GatewayStore.setStopReason(ctx, reason)
}

fun noteOrphanedRun(ctx: Context?) {
    if (GatewayStore.serviceActive(ctx)) GatewayStore.setStopReason(ctx, StopReason.CRASH)
}
