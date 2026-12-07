package vn.eleven.m14.flutter

import vn.eleven.m14.gps.SessionLink

object ShipSessionLink : SessionLink {
    @Volatile
    var tokenReader: (() -> String?)? = null

    override fun token(): String? = try {
        tokenReader?.invoke()
    } catch (e: Exception) {
        null
    }
}
