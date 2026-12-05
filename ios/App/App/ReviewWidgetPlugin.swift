import Foundation
import UIKit
import Capacitor
import WidgetKit
import UserNotifications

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

    @MainActor private func consentOwner(_ call: CAPPluginCall) -> String? {
        guard isAppPage, let id = call.getString("userId"), !id.isEmpty,
              let deck = ReviewDeckStore.load().deck, deck.signedIn, deck.ownerId == id else { return nil }
        return id
    }

    @objc func getVoiceConsent(_ call: CAPPluginCall) {
        Task { @MainActor in
            let granted = consentOwner(call).map { WidgetVoiceConsent.isGranted(for: $0) } ?? false
            call.resolve(["granted": granted, "gradingProvider": "gemini"])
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
