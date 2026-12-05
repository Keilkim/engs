import Foundation
import UIKit
import Capacitor
import WidgetKit
import UserNotifications
import notify

extension Notification.Name {
    static let widgetVoiceConsentRevoked = Notification.Name("widgetVoiceConsentRevoked")
    static let widgetVoiceConsentChanged = Notification.Name("widgetVoiceConsentChanged")
}

@MainActor
enum WidgetVoiceConsent {
    private static func key(_ owner: String) -> String { "widgetVoice.geminiConsent.v1." + owner }

    static func isGranted(for owner: String) -> Bool {
        UserDefaults.standard.bool(forKey: key(owner))
    }

    static func grant(for owner: String) {
        UserDefaults.standard.set(true, forKey: key(owner))
        NotificationCenter.default.post(name: .widgetVoiceConsentChanged, object: owner)
    }

    static func revoke(for owner: String) {
        UserDefaults.standard.removeObject(forKey: key(owner))
        WidgetVoiceGrader.shared.revokeConsent(for: owner)
        NotificationCenter.default.post(name: .widgetVoiceConsentChanged, object: owner)
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
    }
}

/// Native side of `src/native` ReviewWidget calls. Shared web code must reach it only through
/// src/native/index.js, which checks Capacitor.isPluginAvailable("ReviewWidget") first, so an older
/// installed app without this plugin simply keeps the web behaviour.
@objc(ReviewWidgetPlugin)
public class ReviewWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    @MainActor private var practiceMicrophone: (id: String, capture: WidgetSpeechCapture)?
    public let identifier = "ReviewWidgetPlugin"
    public let jsName = "ReviewWidget"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setDeck", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPendingAnswers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resumeMicrophone", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVoiceSessionRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishVoiceSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVoiceConsent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVoiceGradeModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWidgetReviewDirection", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "gradePracticeSpeech", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listenForPracticeSpeech", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endPracticeSpeech", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "revokeVoiceConsent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPendingAnswers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise)
    ]

    public override func load() {
        super.load()
        NotificationCenter.default.addObserver(self, selector: #selector(voiceConsentChanged(_:)),
                                              name: .widgetVoiceConsentChanged, object: nil)
        Task { @MainActor [weak self] in
            WidgetVoiceGrader.shared.requestDidChange = { [weak self] in
                self?.notifyListeners("widgetVoiceSessionChanged", data: [:])
            }
        }
    }

    @objc private func voiceConsentChanged(_ notification: Notification) {
        notifyListeners("widgetVoiceConsentChanged", data: [:])
    }

    @objc func resumeMicrophone(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard isAppPage, let owner = call.getString("userId"),
                  let scene = bridge?.viewController?.view.window?.windowScene?.delegate as? SceneDelegate else {
                call.resolve(["resumed": false])
                return
            }
            do { call.resolve(["resumed": try await scene.resumeMicrophone(for: owner)]) }
            catch { call.resolve(["error": error.localizedDescription]) }
        }
    }

    @objc func getVoiceSessionRequest(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard isAppPage else { call.resolve(); return }
            call.resolve(WidgetVoiceGrader.shared.sessionRequest(for: call.getString("userId")))
        }
    }

    @objc func finishVoiceSession(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard isAppPage else { call.resolve(); return }
            WidgetVoiceGrader.shared.finishSession(id: call.getString("id"), userID: call.getString("userId"),
                                           token: call.getString("token"), expiresAt: call.getString("expiresAt"), error: call.getString("error"))
            call.resolve()
        }
    }

    @MainActor private var isAppPage: Bool {
        guard let url = webView?.url, let appURL = bridge?.config.serverURL else { return false }
        return url.scheme == appURL.scheme && url.host == appURL.host && url.port == appURL.port
    }

    @MainActor private func consentOwner(_ call: CAPPluginCall, in data: WidgetReviewData? = nil) -> String? {
        guard isAppPage, let id = call.getString("userId"), !id.isEmpty,
              let deck = (data ?? ReviewDeckStore.load()).deck, deck.signedIn, deck.ownerId == id else { return nil }
        return id
    }

    @objc func getVoiceConsent(_ call: CAPPluginCall) {
        Task { @MainActor in
            let data = ReviewDeckStore.load()
            guard let owner = consentOwner(call, in: data) else { call.resolve(["granted": false]); return }
            call.resolve(["granted": WidgetVoiceConsent.isGranted(for: owner),
                          "gradingProvider": VoiceGradeModel.current(for: owner).rawValue,
                          "appleAvailable": LocalWidgetVoiceGrade.isAvailable,
                          "reviewDirection": data.reviewDirection.rawValue])
        }
    }

    @objc func setWidgetReviewDirection(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let owner = consentOwner(call), let value = call.getString("direction"),
                  let direction = WidgetReviewDirection(rawValue: value) else { call.resolve(["saved": false]); return }
            do {
                var saved = false
                try ReviewDeckStore.update { saved = $0.setReviewDirection(direction, for: owner) }
                if saved {
                    WidgetVoiceGrader.shared.validatePending()
                    notify_post(VoiceCaptureStatus.silentChoiceNotification)
                    WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
                    notifyListeners("widgetVoiceConsentChanged", data: [:])
                }
                call.resolve(["saved": saved])
            } catch { call.reject("위젯 출제 방향을 저장하지 못했어요.", nil, error) }
        }
    }

    @objc func setVoiceGradeModel(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let owner = consentOwner(call), let name = call.getString("model"), let model = VoiceGradeModel(rawValue: name),
                  model == .gemini || LocalWidgetVoiceGrade.isAvailable else { call.resolve(["saved": false]); return }
            model.save(for: owner)
            notifyListeners("widgetVoiceConsentChanged", data: [:])
            WidgetVoiceGrader.shared.requestDidChange?()
            call.resolve(["saved": true])
        }
    }

    @objc func gradePracticeSpeech(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let owner = consentOwner(call) else { call.reject("로그인을 확인해 주세요."); return }
            guard VoiceGradeModel.current(for: owner) == .apple else { call.resolve(["provider": "gemini"]); return }
            guard let question = call.getString("question"), let expected = call.getString("expectedMeaning"),
                  let answer = call.getString("transcript") else { call.reject("채점할 답이 없어요."); return }
            do {
                let prompt = ReviewPrompt(word: question, definition: expected)
                let score = try await LocalWidgetVoiceGrade.score(prompt: prompt, transcript: answer)
                guard consentOwner(call) == owner else { call.reject("계정이 바뀌었어요."); return }
                call.resolve(["provider": "apple", "score": score])
            } catch { call.reject("기기에서 채점을 마치지 못했어요. 다시 시도해 주세요.") }
        }
    }

    @objc func listenForPracticeSpeech(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard isAppPage, UIApplication.shared.applicationState == .active, let id = call.getString("id"),
                  practiceMicrophone == nil else { call.reject("마이크를 열 수 없어요."); return }
            let capture = WidgetSpeechCapture(locale: Locale(identifier: "en-US"))
            practiceMicrophone = (id, capture)
            defer {
                if practiceMicrophone?.id == id {
                    capture.cancel()
                    practiceMicrophone = nil
                }
            }
            var final: String?
            capture.start { final = $0 }
            while practiceMicrophone?.id == id {
                if capture.phase == .readyToSend { capture.send() }
                if let final { call.resolve(["transcript": final]); return }
                if capture.phase == .idle {
                    if let error = capture.errorMessage { call.reject(error) } else { call.resolve() }
                    return
                }
                try? await Task.sleep(nanoseconds: 80_000_000)
            }
            call.resolve()
        }
    }

    @objc func endPracticeSpeech(_ call: CAPPluginCall) {
        Task { @MainActor in
            if isAppPage, let mic = practiceMicrophone, mic.id == call.getString("id") {
                if call.getBool("submit") == true && mic.capture.phase != .preparing {
                    mic.capture.send()
                } else {
                    mic.capture.cancel()
                    practiceMicrophone = nil
                }
            }
            call.resolve()
        }
    }

    @objc func revokeVoiceConsent(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let id = consentOwner(call) else { call.resolve(["revoked": false]); return }
            WidgetVoiceConsent.revoke(for: id)
            call.resolve(["revoked": true])
        }
    }

    /// Remove a previous account's cards even when the next download is offline.
    @objc func setAccount(_ call: CAPPluginCall) {
        let owner = call.getString("userId")
        let previous = ReviewDeckStore.load().deck
        guard previous?.ownerId != owner || previous?.signedIn != (owner != nil) else {
            call.resolve()
            return
        }
        do {
            try ReviewDeckStore.update { data in
                if data.deck?.ownerId != owner || data.deck?.signedIn != (owner != nil) {
                    data.replaceDeck(ReviewDeck(cards: [], ownerId: owner, progress: .init(done: 0, target: 0),
                        dueCount: 0, signedIn: owner != nil, updatedAt: ReviewDeckStore.isoString(Date())))
                }
            }
            WidgetCenter.shared.reloadAllTimelines()
            Task { @MainActor in
                WidgetVoiceGrader.shared.validatePending()
                NotificationCenter.default.post(name: .widgetVoiceConsentChanged, object: owner)
            }
            call.resolve()
        } catch {
            call.reject("Could not switch widget account", nil, error)
        }
    }

    /// setDeck({ cards, progress, dueCount, signedIn, updatedAt }) → stores the deck for the widget and
    /// redraws it. dueCount and signedIn are optional (ReviewDeck decodes them leniently).
    @objc func setDeck(_ call: CAPPluginCall) {
        var raw: [String: Any] = [
            "cards": call.options["cards"] ?? [],
            "progress": call.options["progress"] ?? [:],
            "updatedAt": call.options["updatedAt"] ?? ""
        ]
        for key in ["dueCount", "signedIn", "ownerId", "practiceCards", "sample"] {
            if let value = call.options[key] { raw[key] = value }
        }
        guard JSONSerialization.isValidJSONObject(raw) else {
            call.reject("deck is not valid JSON")
            return
        }
        do {
            let data = try JSONSerialization.data(withJSONObject: raw)
            let deck = try JSONDecoder().decode(ReviewDeck.self, from: data)
            try ReviewDeckStore.update { $0.replaceDeck(deck) }
            WidgetCenter.shared.reloadAllTimelines()
            Task { @MainActor in WidgetVoiceGrader.shared.validatePending() }
            call.resolve(["count": deck.cards.count])
        } catch {
            call.reject("Could not save deck", nil, error)
        }
    }

    /// getPendingAnswers() → { answers: [{ reviewId, correct, at }] } recorded on the widget.
    @objc func getPendingAnswers(_ call: CAPPluginCall) {
        let data = ReviewDeckStore.load()
        let answers: [[String: Any]] = data.pending(for: call.getString("userId") ?? data.deck?.ownerId).map {
            ["reviewId": $0.reviewId, "correct": $0.correct, "at": $0.at]
        }
        call.resolve(["answers": answers])
    }

    /// clearPendingAnswers({ reviewIds }) → drops only the answers the app has recorded.
    @objc func clearPendingAnswers(_ call: CAPPluginCall) {
        guard let ids = call.options["reviewIds"] as? [Any] else {
            call.reject("reviewIds is required")
            return
        }
        let set = Set(ids.map { "\($0)" })
        do {
            try ReviewDeckStore.update { data in
                let owner = call.getString("userId") ?? data.deck?.ownerId
                data.answers.removeAll { set.contains($0.reviewId) && ($0.ownerId == nil || $0.ownerId == owner) }
            }
            WidgetCenter.shared.reloadAllTimelines()
            call.resolve()
        } catch {
            call.reject("Could not clear saved answers", nil, error)
        }
    }

    /// setBadge({ count }) → app icon badge (0 clears it). Needs badge permission, which the
    /// reminder permission request already asks for; without it iOS ignores the call.
    @objc func setBadge(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        if #available(iOS 16.0, *) {
            UNUserNotificationCenter.current().setBadgeCount(count) { _ in
                call.resolve()
            }
        } else {
            DispatchQueue.main.async {
                UIApplication.shared.applicationIconBadgeNumber = count
                call.resolve()
            }
        }
    }
}
