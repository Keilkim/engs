import Foundation
#if os(iOS)
import ActivityKit
import AppIntents
#endif

enum VoiceCaptureStatus {
    static let draftLifetime: TimeInterval = 45
    static let submissionLifetime: TimeInterval = 20
    static let submissionTimeoutMessage = "시간 안에 채점 결과를 받지 못했어요. 다시 말해 주세요."

    enum State: String, Codable, Hashable {
        case idle, connecting, preparing, listening, speaking, finishing, readyToSend, sending, grading, failed, needsSetup

        var isActive: Bool { self != .idle && self != .failed && self != .needsSetup }
        var canSend: Bool { self == .listening || self == .speaking || self == .finishing || self == .readyToSend }
        var isSubmitting: Bool { self == .sending || self == .grading }

        var statusLabel: String {
            switch self {
            case .idle: return "말하기"
            case .connecting: return "채점 연결 중"
            case .preparing: return "마이크 준비 중"
            case .listening: return "녹음 중 · 말해 주세요"
            case .speaking: return "말소리 감지됨"
            case .finishing: return "녹음 마침 · 글로 변환 중"
            case .readyToSend: return "녹음 완료"
            case .sending: return "보내는 중"
            case .grading: return "답변 보냄 · 채점 중"
            case .failed: return "다시 말하기"
            case .needsSetup: return "앱에서 설정"
            }
        }

        var buttonLabel: String {
            switch self {
            case .listening, .speaking, .finishing, .readyToSend: return "음성 보내기"
            default: return statusLabel
            }
        }

        var symbol: String {
            switch self {
            case .idle, .preparing: return "mic.fill"
            case .connecting: return "ellipsis"
            case .listening: return "record.circle"
            case .speaking: return "waveform"
            case .finishing: return "text.bubble"
            case .readyToSend, .sending: return "paperplane.fill"
            case .grading: return "ellipsis"
            case .failed: return "arrow.clockwise"
            case .needsSetup: return "arrow.up.forward.app"
            }
        }
    }
    private struct Snapshot: Codable {
        let attemptID: String?
        let id: String
        let token: String
        let state: State
        let message: String?
        let date: Date
    }

    private static var defaults: UserDefaults? { UserDefaults(suiteName: ReviewDeckStore.appGroup) }
    private static let key = "widgetVoice.gemini.capture"
    static var enabledOwner: String? {
        get { defaults?.string(forKey: "widgetVoice.gemini.owner") }
        set { defaults?.set(newValue, forKey: "widgetVoice.gemini.owner") }
    }
    static var readyOwner: String? {
        get { defaults?.string(forKey: "widgetVoice.gemini.readyOwner") }
        set { defaults?.set(newValue, forKey: "widgetVoice.gemini.readyOwner") }
    }
    // A prior opt-in can be tried in place, even on installations that cleared
    // readyOwner when an old grading credential expired. The app checks actual
    // consent, system permissions, card and account before attaching the mic.
    static var voiceEnabledForCurrentDeck: Bool {
        guard let deck = ReviewDeckStore.load().deck, deck.signedIn, let owner = deck.ownerId,
              enabledOwner == owner else { return false }
        return readyOwner.map { $0 == owner } ?? true
    }

    struct Presentation {
        var state: State = .idle
        var message: String?
        var attemptID: String?
        var expiresAt: Date?

        func at(_ date: Date) -> Self {
            guard let expiresAt, date >= expiresAt else { return self }
            return state.isSubmitting ? Self(state: .failed, message: submissionTimeoutMessage) : Self()
        }
    }

    static func presentation(for turn: WidgetTurn, at date: Date = Date()) -> Presentation {
        guard let data = defaults?.data(forKey: key),
              let item = try? JSONDecoder().decode(Snapshot.self, from: data),
              item.id == turn.reviewId, item.token == turn.token else { return Presentation() }

        let expiresAt: Date?
        switch item.state {
        case .idle, .failed: expiresAt = nil
        case .readyToSend: expiresAt = item.date.addingTimeInterval(draftLifetime)
        case .sending, .grading: expiresAt = item.date.addingTimeInterval(submissionLifetime)
        default: expiresAt = item.date.addingTimeInterval(90)
        }
        return Presentation(state: item.state, message: item.message, attemptID: item.attemptID, expiresAt: expiresAt).at(date)
    }

    static func current(for turn: WidgetTurn) -> State { presentation(for: turn).state }
    static func attemptID(for turn: WidgetTurn) -> String? { presentation(for: turn).attemptID }

    static func set(_ state: State, turn: WidgetTurn, message: String? = nil, attemptID: String? = nil, at date: Date = Date()) {
        let item = Snapshot(attemptID: attemptID, id: turn.reviewId, token: turn.token, state: state, message: message, date: date)
        defaults?.set(try? JSONEncoder().encode(item), forKey: key)
    }
}

#if os(iOS)
@available(iOS 16.1, *)
struct WidgetVoiceAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var status: String
        var phase: VoiceCaptureStatus.State? = nil
    }
    let word: String
    let reviewID: String
    let token: String
    var attemptID: String? = nil
}

@available(iOS 18.0, *)
struct WidgetRecordIntent: AudioRecordingIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "위젯에서 말하기"
    static let isDiscoverable = false
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .background }
    @Parameter(title: "복습 ID") var reviewID: String
    @Parameter(title: "카드 차례") var token: String
    @Parameter(title: "음성 보내기", default: false) var stopOnly: Bool
    @Parameter(title: "녹음 ID") var attemptID: String?
    init() {}
    init(_ turn: WidgetTurn) { self.init(reviewID: turn.reviewId, token: turn.token, stopOnly: false) }
    init(reviewID: String, token: String, stopOnly: Bool, attemptID: String? = nil) {
        self.reviewID = reviewID
        self.token = token
        self.stopOnly = stopOnly
        self.attemptID = attemptID
    }
    @MainActor
    func perform() async throws -> some IntentResult {
        // AudioRecordingIntent is performed by the containing app, including on a cold launch.
        #if ORANGE_DUST_APP
        await WidgetVoiceBackground.shared.toggle(id: reviewID, token: token, stopOnly: stopOnly, attemptID: attemptID)
        #endif
        return .result()
    }
}
#endif
