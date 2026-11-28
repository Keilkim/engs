import Foundation
import UIKit
import Capacitor
import WidgetKit
import UserNotifications

/// Native side of `src/native` ReviewWidget calls. Shared web code must reach it only through
/// src/native/index.js, which checks Capacitor.isPluginAvailable("ReviewWidget") first, so an older
/// installed app without this plugin simply keeps the web behaviour.
@objc(ReviewWidgetPlugin)
public class ReviewWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ReviewWidgetPlugin"
    public let jsName = "ReviewWidget"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setDeck", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPendingAnswers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPendingAnswers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise)
    ]

    /// setDeck({ cards, progress, dueCount, signedIn, updatedAt }) → stores the deck for the widget and
    /// redraws it. dueCount and signedIn are optional (ReviewDeck decodes them leniently).
    @objc func setDeck(_ call: CAPPluginCall) {
        var raw: [String: Any] = [
            "cards": call.options["cards"] ?? [],
            "progress": call.options["progress"] ?? [:],
            "updatedAt": call.options["updatedAt"] ?? ""
        ]
        for key in ["dueCount", "signedIn"] {
            if let value = call.options[key] { raw[key] = value }
        }
        guard JSONSerialization.isValidJSONObject(raw) else {
            call.reject("deck is not valid JSON")
            return
        }
        do {
            let data = try JSONSerialization.data(withJSONObject: raw)
            let deck = try JSONDecoder().decode(ReviewDeck.self, from: data)
            try ReviewDeckStore.saveDeck(deck)
            WidgetCenter.shared.reloadAllTimelines()
            call.resolve(["count": deck.cards.count])
        } catch {
            call.reject("Could not save deck", nil, error)
        }
    }

    /// getPendingAnswers() → { answers: [{ reviewId, correct, at }] } recorded on the widget.
    @objc func getPendingAnswers(_ call: CAPPluginCall) {
        let answers: [[String: Any]] = ReviewDeckStore.loadPendingAnswers().map {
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
        ReviewDeckStore.clearPendingAnswers(reviewIds: set)
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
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
