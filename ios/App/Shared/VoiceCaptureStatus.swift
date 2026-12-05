import Foundation
import ActivityKit
import AppIntents

enum VoiceCaptureStatus {
    enum State: String, Codable { case idle, preparing, listening, grading, failed }
    private struct Snapshot: Codable {
        let id: String
        let token: String
        let state: State
        let message: String?
        let date: Date
    }

    private static var defaults: UserDefaults? { UserDefaults(suiteName: ReviewDeckStore.appGroup) }
    private static let key = "widgetVoice.capture"
    static var enabledOwner: String? {
        get { defaults?.string(forKey: "widgetVoice.owner") }
        set { defaults?.set(newValue, forKey: "widgetVoice.owner") }
    }
    static var credentialExpiry: Date? {
        get { defaults?.object(forKey: "widgetVoice.expiry") as? Date }
        set { defaults?.set(newValue, forKey: "widgetVoice.expiry") }
    }
    static var readyOwner: String? {
        get { defaults?.string(forKey: "widgetVoice.readyOwner") }
        set { defaults?.set(newValue, forKey: "widgetVoice.readyOwner") }
    }
    static var localGradingReady: Bool {
        get { defaults?.bool(forKey: "widgetVoice.localGradingReady") == true }
        set { defaults?.set(newValue, forKey: "widgetVoice.localGradingReady") }
    }
    static var canRecordFromWidget: Bool {
        guard let owner = enabledOwner, owner == readyOwner, owner == ReviewDeckStore.load().deck?.ownerId else { return false }
        return localGradingReady || (credentialExpiry?.timeIntervalSinceNow ?? 0) > 45
    }

    private static func snapshot(for turn: WidgetTurn) -> Snapshot? {
        guard let data = defaults?.data(forKey: key),
              let item = try? JSONDecoder().decode(Snapshot.self, from: data),
              item.id == turn.reviewId, item.token == turn.token else { return nil }
        // A terminated process cannot leave a card showing an active microphone indefinitely.
        return item.state == .failed || item.date.addingTimeInterval(90) > Date() ? item : nil
    }
    static func current(for turn: WidgetTurn) -> State { snapshot(for: turn)?.state ?? .idle }
    static func message(for turn: WidgetTurn) -> String? { snapshot(for: turn)?.message }
    static func refreshDate(for turn: WidgetTurn) -> Date? {
        if let item = snapshot(for: turn), [.preparing, .listening, .grading].contains(item.state) {
            return item.date.addingTimeInterval(91)
        }
        guard turn.phase == .recall, !localGradingReady, let expiry = credentialExpiry,
              expiry.timeIntervalSinceNow > 45 else { return nil }
        return expiry.addingTimeInterval(-44)
    }
    static func set(_ state: State, turn: WidgetTurn, message: String? = nil) {
        let item = Snapshot(id: turn.reviewId, token: turn.token, state: state, message: message, date: Date())
        defaults?.set(try? JSONEncoder().encode(item), forKey: key)
    }
}

@available(iOS 16.1, *)
struct WidgetVoiceAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable { var status: String }
    let word: String
    let reviewID: String
    let token: String
}

@available(iOS 18.0, *)
struct WidgetRecordIntent: AudioRecordingIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "위젯에서 말하기"
    static let isDiscoverable = false
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .background }
    @Parameter(title: "복습 ID") var reviewID: String
    @Parameter(title: "카드 차례") var token: String
    @Parameter(title: "녹음 마치기", default: false) var stopOnly: Bool
    init() {}
    init(_ turn: WidgetTurn) { self.init(reviewID: turn.reviewId, token: turn.token, stopOnly: false) }
    init(reviewID: String, token: String, stopOnly: Bool) {
        self.reviewID = reviewID
        self.token = token
        self.stopOnly = stopOnly
    }
    @MainActor
    func perform() async throws -> some IntentResult {
        // AudioRecordingIntent is performed by the containing app, including on a cold launch.
        #if ORANGE_DUST_APP
        await WidgetVoiceBackground.shared.toggle(id: reviewID, token: token, stopOnly: stopOnly)
        #endif
        return .result()
    }
}
