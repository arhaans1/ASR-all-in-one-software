import Capacitor
import WebKit

/// The one web view of the app. It lives here and not in the scene, because an incoming call can start the app with no
/// scene (a locked phone): the page then loads unseen, takes the call, and shows once the person opens the app.
final class AppWeb: CAPBridgeViewController {
    static let shared = AppWeb()

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(CallsPlugin())
    }

    /// Starts loading the page if nothing has yet.
    func wake() {
        loadViewIfNeeded()
    }

    /// Declines a call that's still ringing (POST /api/comm-calls/<id>/decline), as the person signed in to the app: with
    /// the web view's cookies, and what the server sets in return goes back there (it may have renewed the session).
    func decline(_ callId: String) {
        wake()
        guard let server = bridge?.config.serverURL,
              let url = URL(string: "/api/comm-calls/\(callId)/decline", relativeTo: server)?.absoluteURL,
              let store = webView?.configuration.websiteDataStore.httpCookieStore else { return }
        let background = UIApplication.shared.beginBackgroundTask(withName: "decline")
        let finish = { DispatchQueue.main.async { UIApplication.shared.endBackgroundTask(background) } }
        store.getAllCookies { cookies in
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 8
            let jar = configuration.httpCookieStorage
            cookies.forEach { jar?.setCookie($0) }
            let session = URLSession(configuration: configuration)
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("ASRCRMApp/ios", forHTTPHeaderField: "User-Agent")
            func attempt(_ left: Int) {
                session.dataTask(with: request) { _, response, _ in
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 500
                    if status >= 500 && left > 0 {
                        DispatchQueue.global().asyncAfter(deadline: .now() + 0.7) { attempt(left - 1) }
                        return
                    }
                    DispatchQueue.main.async {
                        for cookie in jar?.cookies(for: url) ?? [] where !cookies.contains(cookie) {
                            store.setCookie(cookie)
                        }
                        session.finishTasksAndInvalidate()
                        finish()
                    }
                }.resume()
            }
            attempt(2)
        }
    }
}
