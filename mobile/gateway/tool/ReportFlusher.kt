package vn.eleven.gateway

class PendingReport(val jobId: String, val attemptId: String, val result: String, val errorCode: String?)

interface PendingStore {
    fun pending(): PendingReport?
    fun save(report: PendingReport)
    fun clear()
}

class AckHttpError(val status: Int) : Exception("ack http $status")

fun isTerminalAckStatus(status: Int): Boolean = status == 404 || status == 409

class ReportFlusher(
    private val store: PendingStore,
    private val ack: (PendingReport) -> Unit,
    private val sleep: (Int) -> Boolean,
) {
    fun record(report: PendingReport) {
        val existing = store.pending()
        check(existing == null || (existing.jobId == report.jobId && existing.attemptId == report.attemptId)) {
            "an earlier result is still unreported"
        }
        store.save(report)
    }

    var lastFailureCode: String? = null
        private set

    fun flush(): Boolean {
        val report = store.pending() ?: return true
        var wait = 2
        for (attempt in 1..4) {
            try {
                ack(report)
                store.clear()
                lastFailureCode = null
                return true
            } catch (e: AckHttpError) {
                if (isTerminalAckStatus(e.status)) {
                    store.clear()
                    lastFailureCode = null
                    return true
                }
                lastFailureCode = "ACK_HTTP_${e.status}"
            } catch (e: Exception) {
                lastFailureCode = "ACK_PENDING"
            }
            if (attempt == 4 || !sleep(wait)) return false
            wait *= 2
        }
        return false
    }

    fun mayClaim(): Boolean = flush()
}
