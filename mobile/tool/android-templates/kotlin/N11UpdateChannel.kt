package vn.eleven.n11

import android.app.Activity
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File

class N11UpdateChannel(private val activity: Activity) : MethodChannel.MethodCallHandler {
    fun register(messenger: BinaryMessenger) {
        MethodChannel(messenger, CHANNEL).setMethodCallHandler(this)
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "dataDirectory" -> result.success(File(activity.filesDir, "n11-ops").also { it.mkdirs() }.absolutePath)
            else -> result.notImplemented()
        }
    }

    companion object {
        const val CHANNEL = "vn.eleven.n11/update"
    }
}
