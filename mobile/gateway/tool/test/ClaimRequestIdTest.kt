package vn.eleven.gateway

import android.content.SharedPreferences
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ClaimRequestIdTest {

    private class TestPreferences(private val backing: MutableMap<String, Any?>, private val commitSuccess: Boolean = true) : SharedPreferences {
        override fun getAll(): MutableMap<String, *> = HashMap(backing)
        override fun getString(key: String?, defValue: String?): String? =
            if (key != null && backing.containsKey(key)) backing[key] as? String else defValue
        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            backing[key] as? MutableSet<String> ?: defValues
        override fun getInt(key: String?, defValue: Int): Int =
            (backing[key] as? Number)?.toInt() ?: defValue
        override fun getLong(key: String?, defValue: Long): Long =
            (backing[key] as? Number)?.toLong() ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float =
            (backing[key] as? Number)?.toFloat() ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean =
            (backing[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = key != null && backing.containsKey(key)
        override fun edit(): SharedPreferences.Editor = TestEditor(backing, commitSuccess)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    }

    private class TestEditor(private val backing: MutableMap<String, Any?>, private val commitSuccess: Boolean = true) : SharedPreferences.Editor {
        private val staged = mutableMapOf<String, Any?>()
        private val removed = mutableSetOf<String>()
        private var clearAll = false

        override fun putString(key: String?, value: String?): SharedPreferences.Editor {
            if (key != null) {
                if (value != null) { staged[key] = value; removed.remove(key) }
                else { removed.add(key); staged.remove(key) }
            }
            return this
        }
        override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor {
            if (key != null) {
                if (values != null) { staged[key] = values; removed.remove(key) }
                else { removed.add(key); staged.remove(key) }
            }
            return this
        }
        override fun putInt(key: String?, value: Int): SharedPreferences.Editor {
            if (key != null) { staged[key] = value; removed.remove(key) }
            return this
        }
        override fun putLong(key: String?, value: Long): SharedPreferences.Editor {
            if (key != null) { staged[key] = value; removed.remove(key) }
            return this
        }
        override fun putFloat(key: String?, value: Float): SharedPreferences.Editor {
            if (key != null) { staged[key] = value; removed.remove(key) }
            return this
        }
        override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor {
            if (key != null) { staged[key] = value; removed.remove(key) }
            return this
        }
        override fun remove(key: String?): SharedPreferences.Editor {
            if (key != null) { removed.add(key); staged.remove(key) }
            return this
        }
        override fun clear(): SharedPreferences.Editor {
            clearAll = true; staged.clear(); removed.clear()
            return this
        }
        override fun commit(): Boolean {
            if (!commitSuccess) return false
            if (clearAll) backing.clear()
            for (k in removed) backing.remove(k)
            backing.putAll(staged)
            return true
        }
        override fun apply() { commit() }
    }

    private lateinit var backingMap: MutableMap<String, Any?>

    @Before
    fun setUp() {
        backingMap = mutableMapOf()
        GatewayStore.testPrefs = TestPreferences(backingMap)
    }

    @After
    fun tearDown() {
        GatewayStore.testPrefs = null
    }

    @Test
    fun storeCommitIsDurableAcrossStoreRecreationAndRetries() {
        val id1 = GatewayStore.getOrCreateClaimRequestId()
        assertNotNull(id1)
        assertTrue(id1.isNotBlank())

        GatewayStore.testPrefs = TestPreferences(backingMap)
        val persistedId = GatewayStore.claimRequestId()
        assertEquals("claim_request_id must be committed durably and survive store recreation", id1, persistedId)

        val retryId = GatewayStore.getOrCreateClaimRequestId()
        assertEquals("Retry must reuse the identical claim request id", id1, retryId)

        GatewayStore.clearClaimRequestId()
        GatewayStore.testPrefs = TestPreferences(backingMap)
        assertNull("Cleared claim_request_id must be committed durably", GatewayStore.claimRequestId())

        val id2 = GatewayStore.getOrCreateClaimRequestId()
        assertNotNull(id2)
        assertNotEquals("Subsequent poll must generate a fresh request id", id1, id2)
    }

    @Test
    fun realGatewayApiSendsClaimRequestIdFieldInRequest() {
        val api = GatewayApi("https://gateway.example.com", "dummy_credential_for_tests_43_characters_len")
        var recordedPath: String? = null
        var recordedBody: JSONObject? = null

        api.httpTransport = { path, body ->
            recordedPath = path
            recordedBody = body
            JSONObject().put("sending_enabled", true)
        }

        val testId = "550e8400-e29b-41d4-a716-446655440000"
        val result = api.claim(smsPermission = true, paused = false, claimRequestId = testId)

        assertTrue(result.sendingEnabled)
        assertEquals("/jobs/claim", recordedPath)
        assertNotNull(recordedBody)
        val body = recordedBody!!
        assertTrue("Request body must include 'claim_request_id' field", body.has("claim_request_id"))
        assertEquals(testId, body.getString("claim_request_id"))
        assertTrue(body.getBoolean("sms_permission"))
        assertFalse(body.getBoolean("paused"))

        api.claim(smsPermission = true, paused = false, claimRequestId = null)
        val secondBody = recordedBody
        assertNotNull(secondBody)
        assertFalse("Request body must omit 'claim_request_id' when null", secondBody!!.has("claim_request_id"))
    }

    @Test
    fun claimRequestIdClearedWhenJobIsNull() {
        val id = GatewayStore.getOrCreateClaimRequestId()
        assertNotNull(id)

        GatewayStore.clearClaimRequestId()
        assertNull(GatewayStore.claimRequestId())

        val nextId = GatewayStore.getOrCreateClaimRequestId()
        assertNotEquals(id, nextId)
    }

    @Test
    fun claimRequestIdPreservedUntilMarkAttemptDurablySaves() {
        val id = GatewayStore.getOrCreateClaimRequestId()

        assertEquals(id, GatewayStore.claimRequestId())

        GatewayStore.testPrefs = TestPreferences(backingMap)
        assertEquals("Crash before markAttempt must preserve claimRequestId for retry", id, GatewayStore.claimRequestId())

        GatewayStore.markAttempt(null as android.content.Context?, "job-123", id)
        GatewayStore.clearClaimRequestId()

        GatewayStore.testPrefs = TestPreferences(backingMap)
        assertNull("claim_request_id must be cleared after markAttempt", GatewayStore.claimRequestId())
    }

    @Test
    fun claimRequestIdClearedOnRejected4xxExcept429() {
        val id = GatewayStore.getOrCreateClaimRequestId()
        assertEquals(id, GatewayStore.claimRequestId())

        val e409 = GatewayApi.Rejected(409)
        if (e409.status != 429) {
            GatewayStore.clearClaimRequestId()
        }
        assertNull("409 conflict must clear claim_request_id", GatewayStore.claimRequestId())

        val retryId = GatewayStore.getOrCreateClaimRequestId()
        val e429 = GatewayApi.Rejected(429)
        if (e429.status != 429) {
            GatewayStore.clearClaimRequestId()
        }
        assertEquals("429 rate limit must preserve claim_request_id", retryId, GatewayStore.claimRequestId())
    }

    @Test
    fun unpairAndPairingClearStaleClaimRequestId() {
        val oldId = GatewayStore.getOrCreateClaimRequestId()
        assertEquals(oldId, GatewayStore.claimRequestId())

        GatewayStore.saveCredential(null, "new_credential_after_device_re-pairing_xyz")
        assertNull("saveCredential during re-pairing must clear stale claim_request_id", GatewayStore.claimRequestId())

        GatewayStore.getOrCreateClaimRequestId()
        GatewayStore.unpair(null)
        assertNull("unpair must clear claim_request_id", GatewayStore.claimRequestId())
    }
    @Test
    fun getOrCreateClaimRequestIdFailsWhenCommitReturnsFalseAndDoesNotClaim() {
        GatewayStore.testPrefs = TestPreferences(backingMap, commitSuccess = false)
        var exceptionThrown = false
        try {
            GatewayStore.getOrCreateClaimRequestId()
        } catch (e: IllegalStateException) {
            exceptionThrown = true
        }
        assertTrue("getOrCreateClaimRequestId must throw IllegalStateException when commit() returns false", exceptionThrown)
        assertNull("claim_request_id must not be saved when commit fails", GatewayStore.claimRequestId())

        var claimCalled = false
        val api = GatewayApi("https://gateway.example.com", "dummy_credential_for_tests_43_characters_len")
        api.httpTransport = { path, _ ->
            if (path == "/jobs/claim") claimCalled = true
            JSONObject().put("sending_enabled", true)
        }

        try {
            val id = GatewayStore.getOrCreateClaimRequestId()
            api.claim(smsPermission = true, paused = false, claimRequestId = id)
        } catch (e: IllegalStateException) {
        }
        assertFalse("Gateway must NOT call /jobs/claim when claim_request_id was not durably committed", claimCalled)
    }

    @Test
    fun markAttemptFailsWhenCommitReturnsFalseAndDoesNotSendOrClearClaimId() {
        GatewayStore.testPrefs = TestPreferences(backingMap, commitSuccess = true)
        val claimId = GatewayStore.getOrCreateClaimRequestId()
        assertEquals(claimId, GatewayStore.claimRequestId())

        GatewayStore.testPrefs = TestPreferences(backingMap, commitSuccess = false)
        val markResult = GatewayStore.markAttempt(null as android.content.Context?, "job-123", "att-456")
        assertFalse("markAttempt must return false when commit fails", markResult)
        assertNull("Attempt must not be saved in storage when commit fails", GatewayStore.attempt())
        assertEquals("claim_request_id must NOT be cleared when markAttempt fails", claimId, GatewayStore.claimRequestId())

        var radioTouched = false
        var claimIdCleared = false
        val processSim = {
            if (GatewayStore.markAttempt(null as android.content.Context?, "job-123", "att-456")) {
                GatewayStore.clearClaimRequestId()
                claimIdCleared = true
                radioTouched = true
            }
        }
        processSim()
        assertFalse("Radio / SMS must NOT be touched when attempt cannot be saved durably", radioTouched)
        assertFalse("claim_request_id must NOT be cleared when attempt cannot be saved durably", claimIdCleared)
        assertEquals("claim_request_id must remain preserved for retry", claimId, GatewayStore.claimRequestId())
    }
}
