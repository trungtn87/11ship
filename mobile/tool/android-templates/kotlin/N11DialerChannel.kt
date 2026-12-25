package vn.eleven.n11

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

class N11DialerChannel(private val activity: Activity) : MethodChannel.MethodCallHandler {
    fun register(messenger: BinaryMessenger) {
        MethodChannel(messenger, CHANNEL).setMethodCallHandler(this)
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "dial" -> {
                val phone = call.argument<String>("phone") ?: ""
                result.success(isPhone(phone) && start(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", phone, null))))
            }
            "open_zalo" -> {
                val phone = call.argument<String>("phone") ?: ""
                result.success(isPhone(phone) && start(Intent(Intent.ACTION_VIEW, Uri.parse("https://zalo.me/" + phone.substring(1)))))
            }
            else -> result.notImplemented()
        }
    }

    private fun start(intent: Intent): Boolean =
        try {
            activity.startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            false
        } catch (e: SecurityException) {
            false
        }

    companion object {
        const val CHANNEL = "vn.eleven.n11/dialer"
        private val PHONE = Regex("^\\+84[0-9]{9}$")

        fun isPhone(value: String): Boolean = PHONE.matches(value)
    }
}
