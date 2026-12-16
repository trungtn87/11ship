package vn.eleven.gateway

import android.content.SharedPreferences
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class GatewayLoopTest {

    private class MemoryPreferences : SharedPreferences {
        val values = HashMap<String, Any?>()
        override fun getAll(): MutableMap<String, *> = HashMap(values)
        override fun getString(key: String?, defValue: String?): String? = values[key] as? String ?: defValue
        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            values[key] as? MutableSet<String> ?: defValues
        override fun getInt(key: String?, defValue: Int): Int = values[key] as? Int ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = values[key] as? Long ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = values[key] as? Float ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = values[key] as? Boolean ?: defValue
        override fun contains(key: String?): Boolean = values.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val staged = HashMap<String, Any?>()
            private val removed = HashSet<String>()
            private var clearAll = false
            private fun put(key: String?, value: Any?): SharedPreferences.Editor {
                if (value == null) removed.add(key!!) else staged[key!!] = value
                return this
            }
            override fun putString(key: String?, value: String?) = put(key, value)
            override fun putStringSet(key: String?, values: MutableSet<String>?) = put(key, values)
            override fun putInt(key: String?, value: Int) = put(key, value)
            override fun putLong(key: String?, value: Long) = put(key, value)
            override fun putFloat(key: String?, value: Float) = put(key, value)
            override fun putBoolean(key: String?, value: Boolean) = put(key, value)
            override fun remove(key: String?) = put(key, null)
            override fun clear(): SharedPreferences.Editor {
                clearAll = true
                return this
            }
            override fun commit(): Boolean {
                if (clearAll) values.clear()
                removed.forEach { values.remove(it) }
                values.putAll(staged)
                return true
            }
            override fun apply() {
                commit()
            }
        }
    }

    private lateinit var prefs: MemoryPreferences
    private val sleeps = ArrayList<Int>()
    private val failures = ArrayList<Throwable>()
    private var turnsLeft = 0

    @Before
    fun setUp() {
        prefs = MemoryPreferences()
        GatewayStore.testPrefs = prefs
    }

    @After
    fun tearDown() {
        GatewayStore.testPrefs = null
    }

    private fun pairWithUnreadableCredential() {
        prefs.values["base_url"] = "https://api.example.vn"
        prefs.values["cred_iv"] = "broken"
        prefs.values["cred"] = "broken"
        prefs.values["enabled"] = true
    }

    private fun loop(
        rounds: Int,
        session: () -> GatewaySession? = { GatewaySession("https://api.example.vn", "secret") },
        turn: (GatewaySession) -> Int = { 5 },
    ): GatewayLoop {
        turnsLeft = rounds
        return GatewayLoop(
            stopRequested = { turnsLeft <= 0 },
            isPaired = { GatewayStore.isPaired(null) },
            session = session,
            turn = turn,
            failed = { error, _ -> failures.add(error) },
            sleep = { seconds ->
                sleeps.add(seconds)
                turnsLeft--
            },
        )
    }

    @Test
    fun unreadableCredentialWhilePairedKeepsRetryingWithBackoffAndStaysEnabled() {
        pairWithUnreadableCredential()
        assertTrue(GatewayStore.isPaired(null))
        assertNull(GatewayStore.loadCredential(null))

        val end = loop(6, session = { GatewayStore.loadCredential(null)?.let { GatewaySession("u", it) } }).run()

        assertNull(end)
        assertEquals(listOf(5, 10, 20, 40, 60, 60), sleeps)
        assertTrue(failures.all { it is CredentialUnreadable })
        assertTrue(GatewayStore.isEnabled(null))
        assertTrue("the sealed credential must be kept", GatewayStore.isPaired(null))
    }

    @Test
    fun aCredentialThatBecomesReadableAgainIsUsedAndResetsTheBackoff() {
        pairWithUnreadableCredential()
        var reads = 0
        val used = ArrayList<String>()

        loop(4, session = { if (++reads <= 2) null else GatewaySession("u", "secret") }, turn = {
            used.add(it.credential)
            if (used.size == 2) throw java.io.IOException("down")
            5
        }).run()

        assertEquals(listOf("secret", "secret"), used)
        assertEquals(listOf(5, 10, 5, 5), sleeps)
    }

    @Test
    fun unexpectedThrowableDoesNotEndTheLoop() {
        pairWithUnreadableCredential()
        var turns = 0

        val end = loop(3, turn = {
            turns++
            if (turns == 1) throw AssertionError("boom")
            if (turns == 2) throw IllegalArgumentException("bad url")
            5
        }).run()

        assertNull(end)
        assertEquals(3, turns)
        assertEquals(2, failures.size)
        assertEquals(listOf(5, 10, 5), sleeps)
    }

    @Test
    fun aFailureWhileRecordingAFailureDoesNotEndTheLoop() {
        pairWithUnreadableCredential()
        var turns = 0
        turnsLeft = 2
        val end = GatewayLoop(
            stopRequested = { turnsLeft <= 0 },
            isPaired = { true },
            session = { GatewaySession("u", "secret") },
            turn = { turns++; throw RuntimeException("turn") },
            failed = { _, _ -> throw RuntimeException("notification") },
            sleep = { turnsLeft-- },
        ).run()

        assertNull(end)
        assertEquals(2, turns)
    }

    @Test
    fun unauthorizedStillStopsAndMarksAuthFailed() {
        pairWithUnreadableCredential()

        val end = loop(5, turn = { throw GatewayApi.Unauthorized() }).run()
        assertEquals(StopReason.UNAUTHORIZED, end)
        assertTrue(sleeps.isEmpty())

        applyStop(null, end!!)
        assertTrue(GatewayStore.authFailed(null))
        assertFalse(GatewayStore.isEnabled(null))
        assertEquals("UNAUTHORIZED", GatewayStore.stopReason(null))
        assertEquals("UNAUTHORIZED", GatewayStore.lastError(null))
        assertTrue(GatewayStore.isPaired(null))
    }

    @Test
    fun emptyStoreStopsAsNotPaired() {
        prefs.values["enabled"] = true

        val end = loop(5, turn = { throw AssertionError("must not run") }).run()
        assertEquals(StopReason.NOT_PAIRED, end)

        applyStop(null, end!!)
        assertFalse(GatewayStore.isEnabled(null))
        assertFalse(GatewayStore.authFailed(null))
        assertEquals("NOT_PAIRED", GatewayStore.stopReason(null))
    }

    @Test
    fun aSecondStartNeverCreatesASecondWorker() {
        val release = CountDownLatch(1)
        val done = CountDownLatch(1)
        val runs = AtomicInteger()
        val worker = SingleWorker({
            runs.incrementAndGet()
            release.await(5, TimeUnit.SECONDS)
        }, { done.countDown() })

        assertTrue(worker.start())
        assertFalse(worker.start())
        assertTrue(worker.active)
        release.countDown()
        assertTrue(done.await(5, TimeUnit.SECONDS))
        assertEquals(1, runs.get())
        assertFalse(worker.active)
    }

    @Test
    fun aStartWhileStoppingRunsTheSameWorkerAgainAndAStopCancelsThat() {
        for (cancel in listOf(false, true)) {
            val release = CountDownLatch(1)
            val done = CountDownLatch(1)
            val runs = AtomicInteger()
            val worker = SingleWorker({
                runs.incrementAndGet()
                while (true) {
                    try {
                        release.await(5, TimeUnit.SECONDS)
                        break
                    } catch (e: InterruptedException) {
                    }
                }
            }, { done.countDown() })

            worker.start()
            worker.restartAfterCurrent()
            if (cancel) worker.stop()
            release.countDown()
            assertTrue(done.await(5, TimeUnit.SECONDS))
            assertEquals(if (cancel) 1 else 2, runs.get())
        }
    }

    @Test
    fun watchdogStartsOnlyWhenEnabledPairedAndNotRunning() {
        var starts = 0
        fun check(running: Boolean) = GatewayWatchdog.ensure(null, running) { starts++ }

        assertFalse(check(false))
        pairWithUnreadableCredential()
        assertFalse(check(true))
        assertTrue(check(false))
        prefs.values["enabled"] = false
        assertFalse(check(false))
        assertEquals(1, starts)
    }

    @Test
    fun watchdogRecordsABlockedStartWithoutThrowing() {
        pairWithUnreadableCredential()

        assertFalse(GatewayWatchdog.ensure(null, false) { throw IllegalStateException("background") })
        assertEquals("START_BLOCKED", GatewayStore.lastError(null))
        assertTrue(GatewayStore.isEnabled(null))
    }

    @Test
    fun anActiveMarkerLeftBehindIsReportedAsCrashOnTheNextStart() {
        noteOrphanedRun(null)
        assertNull(GatewayStore.stopReason(null))

        GatewayStore.setServiceActive(null, true)
        noteOrphanedRun(null)

        assertEquals("CRASH", GatewayStore.stopReason(null))
        assertEquals("CRASH", GatewayStore.snapshot(null)["lastStopReason"])
    }
}
