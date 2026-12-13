package vn.eleven.n11

import android.app.Application
import vn.eleven.m14.flutter.ShipSessionLink

class N11Application : Application() {
    override fun onCreate() {
        super.onCreate()
        N11PushChannel.ensureFirebase(this)
        N11PushChannel.createChannels(this)
        val store = N11DeviceStore(this)
        ShipSessionLink.tokenReader = { store.readToken() }
    }
}
