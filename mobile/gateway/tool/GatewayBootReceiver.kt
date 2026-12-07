package vn.eleven.gateway

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class GatewayBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (!GatewayStore.isPaired(context) || !GatewayStore.isEnabled(context)) return
        try {
            GatewayService.start(context)
        } catch (e: Exception) {
            GatewayStore.recordConnection(context, false, "START_BLOCKED", null)
        }
    }
}
