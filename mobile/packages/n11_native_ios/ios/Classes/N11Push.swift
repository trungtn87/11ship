import Flutter
import FirebaseCore
import FirebaseMessaging
import UIKit
import UserNotifications

final class N11Push: NSObject, FlutterPlugin, UNUserNotificationCenterDelegate, MessagingDelegate {
    static func register(with registrar: FlutterPluginRegistrar) {
        let instance = shared
        let channel = FlutterMethodChannel(name: "vn.eleven.n11/push", binaryMessenger: registrar.messenger())
        instance.channel = channel
        channel.setMethodCallHandler { call, result in instance.handle(call, result) }
        registrar.addApplicationDelegate(instance)
        if instance.configure() {
            Messaging.messaging().delegate = instance
            UNUserNotificationCenter.current().delegate = instance
        }
    }

    static let shared = N11Push()
    private var channel: FlutterMethodChannel?
    private var launchId: String?
    private var lastToken: String?
    private var reportedFailures = Set<String>()

    private func plist(_ key: String) -> String {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String) ?? ""
    }

    private func configure() -> Bool {
        if FirebaseApp.app() != nil { return true }
        let appId = plist("N11_FCM_APP_ID"), sender = plist("N11_FCM_SENDER_ID"), project = plist("N11_FCM_PROJECT_ID"), key = plist("N11_FCM_API_KEY")
        if appId.isEmpty || sender.isEmpty || project.isEmpty || key.isEmpty { return false }
        let options = FirebaseOptions(googleAppID: appId, gcmSenderID: sender)
        options.apiKey = key
        options.projectID = project
        FirebaseApp.configure(options: options)
        return FirebaseApp.app() != nil
    }

    private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
        if call.method == "setBadge" {
            setBadge(call, result)
            return
        }
        guard configure() else {
            switch call.method {
            case "state": result(["supported": false, "permission": "unknown"])
            case "openSettings": N11Push.openSystemSettings(); result(nil)
            default: result(nil)
            }
            return
        }
        switch call.method {
        case "state": state(result)
        case "requestPermission": requestPermission(result)
        case "openSettings": N11Push.openSystemSettings(); result(nil)
        case "deleteToken":
            DispatchQueue.main.async { self.lastToken = nil }
            Messaging.messaging().deleteToken { _ in result(nil) }
        default: result(FlutterMethodNotImplemented)
        }
    }

    private func setBadge(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
        let requested = (call.arguments as? Int) ?? 0
        let count = max(0, min(requested, 99999))
        DispatchQueue.main.async {
            if #available(iOS 16.0, *) {
                UNUserNotificationCenter.current().setBadgeCount(count) { _ in result(nil) }
            } else {
                UIApplication.shared.applicationIconBadgeNumber = count
                result(nil)
            }
        }
    }

    private static func openSystemSettings() {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        }
    }

    private func permission(_ settings: UNNotificationSettings) -> String {
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "granted"
        case .denied: return "denied"
        default: return "unknown"
        }
    }

    private func state(_ result: @escaping FlutterResult) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let permission = self.permission(settings)
            if permission == "granted" {
                DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
            }
            let launch = self.launchId
            self.launchId = nil
            Messaging.messaging().token { token, error in
                DispatchQueue.main.async {
                    var answer: [String: Any] = ["supported": true, "permission": permission]
                    if let token = token, !token.isEmpty {
                        answer["token"] = token
                    } else if let cached = self.lastToken, !cached.isEmpty {
                        answer["token"] = cached
                    }
                    if let launch = launch { answer["launch_notification_id"] = launch }
                    if let error = error, permission == "granted", Messaging.messaging().apnsToken != nil {
                        self.reportFailure("PUSH_IOS_FCM_TOKEN_FAILED", error)
                    }
                    result(answer)
                }
            }
        }
    }

    private func requestPermission(_ result: @escaping FlutterResult) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            if granted {
                DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
            }
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                let permission = self.permission(settings)
                DispatchQueue.main.async { result(permission) }
            }
        }
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        if FirebaseApp.app() != nil { Messaging.messaging().apnsToken = deviceToken }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        DispatchQueue.main.async { self.reportFailure("PUSH_IOS_APNS_FAILED", error) }
    }

    private func reportFailure(_ code: String, _ error: Error) {
        guard reportedFailures.insert(code).inserted else { return }
        let nsError = error as NSError
        let description = String(nsError.localizedDescription.prefix(120))
        channel?.invokeMethod("failure", arguments: ["code": code, "detail": "\(nsError.domain) \(nsError.code): \(description)"])
    }

    func messaging(_ messaging: Messaging, didReceiveRegistrationToken fcmToken: String?) {
        guard let token = fcmToken, !token.isEmpty else { return }
        DispatchQueue.main.async {
            self.lastToken = token
            self.channel?.invokeMethod("token", arguments: token)
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        defer { completionHandler() }
        guard let id = response.notification.request.content.userInfo["notification_id"] as? String,
              id.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil else { return }
        DispatchQueue.main.async {
            if let channel = self.channel { channel.invokeMethod("tap", arguments: id) } else { self.launchId = id }
        }
    }
}
