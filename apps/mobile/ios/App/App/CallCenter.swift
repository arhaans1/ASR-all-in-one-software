import AVFoundation
import CallKit
import PushKit
import UIKit

/// An incoming call as the server's push describes it (NativeCallPayload in packages/core/src/push-native.ts).
struct IncomingCall {
    let id: UUID
    let callerName: String
    /// The page that answers it: a path in the app.
    let url: String
    /// Why it stopped ringing; nil while it rings.
    let state: String?

    /// The id as the server writes it.
    var key: String { id.uuidString.lowercased() }

    init?(_ payload: Any?) {
        guard let call = payload as? [String: Any], let text = call["callId"] as? String, let id = UUID(uuidString: text) else { return nil }
        self.id = id
        let name = (call["callerName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        callerName = name.isEmpty ? "ASR CRM" : name
        let path = call["url"] as? String ?? "/"
        url = path.hasPrefix("/") && !path.hasPrefix("//") && !path.contains("\\") ? path : "/"
        state = call["state"] as? String
    }
}

/// The phone's side of a call (docs/MOBILE-APP.md "Calls"): PushKit wakes the app, CallKit rings and takes Answer and
/// Decline. The call itself (its sound, WebRTC) is the web page's; CallsPlugin joins the two. One call at a time.
/// Everything here runs on the main thread.
final class CallCenter: NSObject {
    static let shared = CallCenter()

    /// The caller gives up after 45 seconds; the server says so, and this is for when that never arrives.
    private static let ringSeconds = 60.0
    /// After Answer, the page has this long to open and take the call.
    private static let takeSeconds = 45.0

    private let registry = PKPushRegistry(queue: .main)
    private let controller = CXCallController()
    private lazy var provider: CXProvider = {
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = false
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = false
        configuration.ringtoneSound = "ring.wav"
        configuration.iconTemplateImageData = UIImage(named: "CallIcon")?.pngData()
        return CXProvider(configuration: configuration)
    }()

    private(set) var voipToken: String?
    private(set) var call: IncomingCall?
    private var answered = false
    /// The page has the call: it ends it, or a new page without a call does.
    private var taken = false
    /// Calls that are over here: a push about one that comes late (or twice) doesn't ring for long.
    private var over: [UUID] = []

    private weak var page: CallsPlugin?
    private var waiting: [(event: String, data: [String: Any])] = []

    /// At launch, before anything else: iOS starts the app for a call and expects it to be ready.
    func start() {
        provider.setDelegate(self, queue: nil)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        voipToken = registry.pushToken(for: .voIP).map(Self.hex)
    }

    // MARK: From the page

    func attach(_ plugin: CallsPlugin) {
        page = plugin
        for e in waiting { plugin.send(e.event, e.data) }
        waiting = []
    }

    func update(_ callId: String, _ state: String) {
        guard let id = UUID(uuidString: callId) else { return }
        guard let call = call, call.id == id else {
            done(id) // answered or over in the page before its push got here
            return
        }
        if state == "ended" {
            // Not through a CXEndCallAction: the page has already told the server.
            finish(answered ? .remoteEnded : .unanswered)
            return
        }
        taken = true
        // Answered on the page's own button: CallKit stops ringing and gives the call its sound.
        if !answered { controller.request(CXTransaction(action: CXAnswerCallAction(call: id))) { _ in } }
    }

    /// A fresh page without a call: one the page before it had is over.
    func idle() {
        if taken { finish(.failed) }
    }

    func setMuted(_ callId: String, _ muted: Bool) {
        guard let call = call, call.key == callId.lowercased() else { return }
        controller.request(CXTransaction(action: CXSetMutedCallAction(call: call.id, muted: muted))) { _ in }
    }

    func setSpeaker(_ on: Bool) {
        try? AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
    }

    // MARK: The pieces

    /// iOS stops the app, and then its VoIP pushes, if one arrives and no call is reported. So every push is, also one that
    /// says a call is over: for a call CallKit still has, the report only fails, and the call then ends.
    private func received(_ payload: [AnyHashable: Any], _ completion: @escaping () -> Void) {
        let push = IncomingCall(payload["call"])
        let id = push?.id ?? UUID()
        let known = call?.id == id
        let busy = call != nil && !known
        let rings = push != nil && push?.state == nil && !known && !busy && !over.contains(id)
        if rings {
            call = push
            answered = false
            taken = false
        }

        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: push?.callerName ?? "ASR CRM")
        update.localizedCallerName = push?.callerName ?? "ASR CRM"
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        provider.reportNewIncomingCall(with: id, update: update) { error in
            DispatchQueue.main.async {
                if rings {
                    if error == nil { self.ringing(id) } else if self.call?.id == id { self.finish(nil) } // Focus, or a blocked caller
                } else if known {
                    self.stopped(id, push?.state)
                } else {
                    self.provider.reportCall(with: id, endedAt: nil, reason: Self.reason(push?.state))
                    self.done(id)
                }
                completion()
            }
        }
    }

    private func ringing(_ id: UUID) {
        guard call?.id == id else { return }
        send("ringing")
        // The page loads while it rings, so an answer is quick.
        AppWeb.shared.wake()
        after(Self.ringSeconds, id) { if !self.answered { self.finish(.unanswered) } }
    }

    /// The server says it stopped ringing: answered on another device, declined, missed or cancelled.
    private func stopped(_ id: UUID, _ state: String?) {
        guard call?.id == id, let state = state else { return }
        // Answered here, and the page is on its way or has it: the page knows better.
        if answered && (taken || state == "answered") { return }
        finish(Self.reason(state))
    }

    private static func reason(_ state: String?) -> CXCallEndedReason {
        switch state {
        case "answered": return .answeredElsewhere
        case "declined": return .declinedElsewhere
        case "missed": return .unanswered
        default: return .remoteEnded
        }
    }

    /// `reason` nil: CallKit already knows it's over.
    private func finish(_ reason: CXCallEndedReason?) {
        guard let call = call else { return }
        done(call.id)
        self.call = nil
        answered = false
        taken = false
        if page == nil { waiting = [] } // a page that opens later asks the server
        if let reason = reason { provider.reportCall(with: call.id, endedAt: nil, reason: reason) }
    }

    private func done(_ id: UUID) {
        if !over.contains(id) { over.append(id) }
        if over.count > 20 { over.removeFirst() }
    }

    private func after(_ seconds: Double, _ id: UUID, _ run: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
            if self.call?.id == id { run() }
        }
    }

    private func send(_ event: String, _ data: [String: Any] = [:]) {
        guard let call = call else { return }
        let full = data.merging(["callId": call.key]) { mine, _ in mine }
        if let page = page { page.send(event, full) } else { waiting.append((event, full)) }
    }

    private static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}

// MARK: - PushKit

extension CallCenter: PKPushRegistryDelegate {
    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        voipToken = Self.hex(pushCredentials.token)
        page?.send("voipToken", ["token": voipToken ?? ""])
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        voipToken = nil
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        received(payload.dictionaryPayload, completion)
    }
}

// MARK: - CallKit

extension CallCenter: CXProviderDelegate {
    func providerDidReset(_ provider: CXProvider) {
        send("ended")
        finish(nil)
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard let call = call, call.id == action.callUUID else { return action.fail() }
        answered = true
        // Only prepared: CallKit turns the sound on (didActivate) once this is fulfilled.
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP])
        AppWeb.shared.wake()
        if !taken { send("answered", ["url": call.url]) }
        after(Self.takeSeconds, call.id) { if !self.taken { self.finish(.failed) } }
        action.fulfill()
    }

    /// Decline while it rings, End once answered.
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        if let call = call, call.id == action.callUUID {
            send("ended")
            // Only stops a call that's still ringing; one the page has taken is ended by the page.
            AppWeb.shared.decline(call.key)
            finish(nil)
        }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        if call?.id == action.callUUID { send("muted", ["muted": action.isMuted]) }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        send("audio")
    }
}
