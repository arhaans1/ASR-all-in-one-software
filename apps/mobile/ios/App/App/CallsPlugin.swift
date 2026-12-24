import Capacitor

/// The page's side of a call (apps/web/src/lib/native-calls.ts). The Android app has the same plugin: keep them in step.
@objc(CallsPlugin)
final class CallsPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    /// NATIVE_CALLS_VERSION in packages/core/src/push-native.ts: from 1, calls come over PushKit and ring with CallKit.
    private static let version = 1

    let identifier = "CallsPlugin"
    let jsName = "AsrCalls"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "idle", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMuted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSpeaker", returnType: CAPPluginReturnPromise)
    ]

    override func load() {
        DispatchQueue.main.async { CallCenter.shared.attach(self) }
    }

    /// Kept for the page that's still loading.
    func send(_ event: String, _ data: [String: Any]) {
        notifyListeners(event, data: data, retainUntilConsumed: true)
    }

    @objc func info(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var result: [String: Any] = ["version": Self.version]
            if let token = CallCenter.shared.voipToken { result["voipToken"] = token }
            if let id = CallCenter.shared.call?.key { result["callId"] = id }
            call.resolve(result)
        }
    }

    @objc func update(_ call: CAPPluginCall) {
        guard let id = call.getString("callId"), let state = call.getString("state") else {
            call.reject("callId and state are needed")
            return
        }
        DispatchQueue.main.async {
            CallCenter.shared.update(id, state)
            call.resolve()
        }
    }

    @objc func idle(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            CallCenter.shared.idle()
            call.resolve()
        }
    }

    @objc func setMuted(_ call: CAPPluginCall) {
        let id = call.getString("callId") ?? ""
        let muted = call.getBool("muted") ?? false
        DispatchQueue.main.async {
            CallCenter.shared.setMuted(id, muted)
            call.resolve()
        }
    }

    @objc func setSpeaker(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            CallCenter.shared.setSpeaker(on)
            call.resolve()
        }
    }
}
