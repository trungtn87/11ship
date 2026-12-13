package vn.eleven.n11

import android.app.Application

class N11Application : Application() {
    override fun onCreate() {
        super.onCreate()
        N11PushChannel.ensureFirebase(this)
        N11PushChannel.createChannels(this)
    }
}
