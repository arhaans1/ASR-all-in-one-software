import UIKit
import UserNotifications
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = AppWeb.shared // it may already be on a call
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)

        // The notification whose tap opened the app, handed to @capacitor/push-notifications, which keeps it for the page
        // that's still loading. The plugin listens to the notification centre only from here on, which can be too late
        // for this one; told twice, the page opens it once (tappedPath in native-bridge.ts).
        if let response = connectionOptions.notificationResponse {
            AppWeb.shared.bridge?.notificationRouter.pushNotificationHandler?.didReceive(response: response)
        }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        // The app is open: its icon's count and the notifications it stood for are done with. The server starts
        // counting from 0 again too, when the web app saves the push token (native-app-bridge.tsx).
        UIApplication.shared.applicationIconBadgeNumber = 0
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
