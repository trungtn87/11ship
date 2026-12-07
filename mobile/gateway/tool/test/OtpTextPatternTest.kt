package vn.eleven.gateway

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The gateway sends only the fixed OTP text: the new 11Food&Ship template, plus the legacy 11Ship ones while the queue drains. */
class OtpTextPatternTest {
    private val re = GatewayService.TEXT

    @Test
    fun acceptsNewTemplate() {
        assertTrue(re.matches("11Food&Ship: Ma OTP cua ban la 012345. Hieu luc 5 phut. Khong chia se ma nay."))
    }

    @Test
    fun stillAcceptsLegacyTemplates() {
        for (what in listOf("xac thuc dang ky", "dat lai mat khau", "kich hoat quan tri")) {
            assertTrue(re.matches("11Ship: Ma $what cua ban la 123456. Hieu luc 5 phut. Khong chia se ma nay."))
        }
    }

    @Test
    fun rejectsOtherText() {
        assertFalse(re.matches("11Food&Ship: Ma OTP cua ban la 12345. Hieu luc 5 phut. Khong chia se ma nay."))
        assertFalse(re.matches("11Food&Ship: Ma OTP cua ban la 123456. Hieu luc 5 phut. Khong chia se ma nay. http://x"))
        assertFalse(re.matches("11Food&Ship: Ma xac thuc dang ky cua ban la 123456. Hieu luc 5 phut. Khong chia se ma nay."))
        assertFalse(re.matches("Click http://evil.example"))
    }
}
