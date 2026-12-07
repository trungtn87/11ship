package vn.eleven.n11

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class N11FirebaseService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        N11PushChannel.sink?.invoke("token", token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
    }
}
