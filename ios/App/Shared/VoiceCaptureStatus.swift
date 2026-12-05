import Foundation
#if os(iOS)
import ActivityKit
import AppIntents
import notify
#endif

enum VoiceCaptureStatus {
    static let draftLifetime: TimeInterval = 45
    static let submissionLifetime: TimeInterval = 20
    static let retryDelay: TimeInterval = 10
    static let retryLifetime: TimeInterval = 120
    static let submissionTimeoutMessage = "시간 안에 채점 결과를 받지 못했어요. 다시 말해 주세요."

    enum State: String, Codable, Hashable {
        case idle, muted, connecting, preparing, unmuting, listening, speaking, finishing, recognizing, readyToSend, sending, grading, retryAvailable, retryGrade, failed, needsSetup

        var isActive: Bool { self != .idle && self != .muted && self != .retryGrade && self != .failed && self != .needsSetup }
        var canSend: Bool { self == .speaking || self == .finishing || self == .readyToSend }
        var isSubmitting: Bool { self == .sending || self == .grading || self == .retryAvailable }
        var microphoneStartState: Self { self == .muted ? .unmuting : .preparing }

        var statusLabel: String {
            switch self {
            case .idle: return "말하기"
            case .muted: return "음소거"
            case .connecting: return "채점 연결 중"
            case .preparing: return "마이크 준비 중"
            case .unmuting: return "음소거 해제 중"
            case .listening: return "듣는 중"
            case .speaking: return "말소리 감지됨"
            case .finishing: return "녹음 마침 · 글로 변환 중"
            case .recognizing: return "말소리 확인 중"
            case .readyToSend: return "녹음 완료"
            case .sending: return "보내는 중"
            case .grading: return "채점 중"
            case .retryAvailable, .retryGrade: return "다시 채점하기"
            case .failed: return "다시 말하기"
            case .needsSetup: return "앱에서 설정"
            }
        }

        var buttonLabel: String {
            switch self {
            case .muted, .unmuting: return "말하기"
            case .preparing: return "준비 중"
            case .retryAvailable, .retryGrade: return "재채점"
            case .speaking, .finishing, .readyToSend: return "보내기"
            default: return statusLabel
            }
        }

        var symbol: String {
            switch self {
            case .idle, .preparing, .unmuting: return "mic.fill"
            case .muted: return "mic.slash.fill"
            case .connecting: return "ellipsis"
            case .listening: return "waveform"
            case .speaking: return "waveform"
            case .finishing, .recognizing: return "text.bubble"
            case .readyToSend, .sending: return "paperplane.fill"
            case .grading: return "ellipsis"
            case .failed, .retryAvailable, .retryGrade: return "arrow.clockwise"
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
        var submissionDeadline: Date?
    }

    private static var defaults: UserDefaults? { UserDefaults(suiteName: ReviewDeckStore.appGroup) }

    // Only the app creates a window. Widget actions can extend that specific live window,
    // including while the app is suspended, but a late write cannot reopen an ended session.
    struct StudyWindow: Codable {
        static let lifetime: TimeInterval = 10
        let id: UUID
        let owner: String
        var deadline: Date

        func extending(for owner: String, at date: Date) -> Self? {
            guard self.owner == owner, date < deadline else { return nil }
            var updated = self
            updated.deadline = max(deadline, date.addingTimeInterval(Self.lifetime))
            return updated
        }
    }
    private static let windowKey = "widgetVoice.study.window"
    private static let touchKey = "widgetVoice.study.lastAction"

    static func beginStudyWindow(owner: String, at date: Date = Date()) -> StudyWindow {
        let window = StudyWindow(id: UUID(), owner: owner, deadline: date.addingTimeInterval(StudyWindow.lifetime))
        defaults?.set(try? JSONEncoder().encode(window), forKey: windowKey)
        return window
    }

    static var studyWindow: StudyWindow? {
        func read(_ key: String) -> StudyWindow? {
            defaults?.data(forKey: key).flatMap { try? JSONDecoder().decode(StudyWindow.self, from: $0) }
        }
        guard let window = read(windowKey) else { return nil }
        if let touch = read(touchKey), touch.id == window.id, touch.deadline > window.deadline { return touch }
        return window
    }

    static func noteStudyAction(owner: String, at date: Date = Date()) {
        guard let update = studyWindow?.extending(for: owner, at: date) else { return }
        defaults?.set(try? JSONEncoder().encode(update), forKey: touchKey)
    }

    static func clearStudyWindow() {
        defaults?.removeObject(forKey: windowKey)
        defaults?.removeObject(forKey: touchKey)
    }
    private static let key = "widgetVoice.gemini.capture"
    static var unreachableMicrophoneTarget: String? {
        get { defaults?.string(forKey: "widgetVoice.unreachableTarget") }
        set { defaults?.set(newValue, forKey: "widgetVoice.unreachableTarget") }
    }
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
        var retryAt: Date?
        var studyWindowID: UUID?

        func at(_ date: Date) -> Self {
            if let expiresAt, date >= expiresAt, state == .grading || state == .retryAvailable {
                let cutoff = expiresAt.addingTimeInterval(retryLifetime)
                return date < cutoff ? Self(state: .retryGrade, attemptID: attemptID, expiresAt: cutoff) : Self()
            }
            if state == .grading, let retryAt, date >= retryAt {
                return Self(state: .retryAvailable, attemptID: attemptID, expiresAt: expiresAt)
            }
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
        case .idle, .muted: expiresAt = nil
        case .failed: expiresAt = item.date.addingTimeInterval(30)
        case .readyToSend: expiresAt = item.date.addingTimeInterval(draftLifetime)
        case .sending, .grading, .retryAvailable: expiresAt = item.submissionDeadline ?? item.date.addingTimeInterval(submissionLifetime)
        case .retryGrade: expiresAt = item.date.addingTimeInterval(retryLifetime)
        default: expiresAt = item.date.addingTimeInterval(90)
        }
        return Presentation(state: item.state, message: item.message, attemptID: item.attemptID, expiresAt: expiresAt,
                            retryAt: item.state == .grading ? item.date.addingTimeInterval(retryDelay) : nil).at(date)
    }

    static func current(for turn: WidgetTurn) -> State { presentation(for: turn).state }
    static func attemptID(for turn: WidgetTurn) -> String? { presentation(for: turn).attemptID }

    // WidgetKit reloads after an intent returns. Give a quick score a chance to
    // replace the loading state in that reload, even if app-requested reloads are deferred.
    @available(iOS 18.0, macOS 13.0, *)
    static func waitForScoreDisplay(turn: WidgetTurn, attempt: String) async {
        let clock = ContinuousClock()
        let end = clock.now.advanced(by: .seconds(retryDelay + 5)) // Includes speech finalization.
        while clock.now < end && !Task.isCancelled {
            let voice = presentation(for: turn)
            guard voice.attemptID == attempt, voice.state.canSend || voice.state == .sending || voice.state == .grading else { return }
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
        }
    }

    static func set(_ state: State, turn: WidgetTurn, message: String? = nil, attemptID: String? = nil, at date: Date = Date(), submissionDeadline: Date? = nil) {
        let item = Snapshot(attemptID: attemptID, id: turn.reviewId, token: turn.token, state: state, message: message, date: date, submissionDeadline: submissionDeadline)
        defaults?.set(try? JSONEncoder().encode(item), forKey: key)
    }
}

#if os(iOS)
@available(iOS 16.1, *)
struct WidgetVoiceAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var status: String
        var phase: VoiceCaptureStatus.State? = nil
        var word: String? = nil
        var reviewID: String? = nil
        var token: String? = nil
        var attemptID: String? = nil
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

/// Only the widget and its already-running recording session exchange these short-lived taps.
@available(iOS 18.0, *)
struct WidgetMicrophoneTap: Codable {
    static let notification = "app.orangedust.engs.widget.microphoneTap"
    let reviewID: String
    let token: String
    let studyWindowID: UUID?
    let attemptID: String?
    let deadline: Date

    private static var directory: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: ReviewDeckStore.appGroup)?
            .appendingPathComponent("widget-microphone-taps", isDirectory: true)
    }

    func deliver() async throws -> Bool {
        guard let directory = Self.directory else { return false }
        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent(UUID().uuidString).appendingPathExtension("pending")
        let claimed = url.deletingPathExtension().appendingPathExtension("active")
        try JSONEncoder().encode(self).write(to: url, options: .atomic)
        notify_post(Self.notification)
        // The host acknowledges after the microphone has changed state. A dead host cannot
        // consume a tap that the widget has withdrawn when this deadline passes.
        while Date() < deadline && !Task.isCancelled {
            if !files.fileExists(atPath: url.path), !files.fileExists(atPath: claimed.path) { return true }
            try? await Task.sleep(for: .milliseconds(15))
        }
        do { try files.removeItem(at: url); return false }
        catch { return !files.fileExists(atPath: url.path) }
    }

    @MainActor static func receive(_ handle: (Self) async -> Void) async {
        let files = FileManager.default
        guard let directory, let urls = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        for url in urls {
            if url.pathExtension == "active" {
                if let date = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, date.timeIntervalSinceNow < -30 {
                    try? files.removeItem(at: url)
                }
                continue
            }
            guard url.pathExtension == "pending" else { continue }
            let claimed = url.deletingPathExtension().appendingPathExtension("active")
            do {
                try files.moveItem(at: url, to: claimed)
                defer { try? files.removeItem(at: claimed) }
                let tap = try JSONDecoder().decode(Self.self, from: Data(contentsOf: claimed))
                if tap.deadline > Date() { await handle(tap) }
            } catch { continue }
        }
    }
}

/// The widget performs this locally and signals the session that owns the live microphone.
@available(iOS 18.0, *)
struct WidgetStudyMicrophoneIntent: AppIntent {
    static let title: LocalizedStringResource = "복습 마이크 조작"
    static let isDiscoverable = false
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .widgetKitExtension }
    @Parameter(title: "복습 ID") var reviewID: String
    @Parameter(title: "카드 차례") var token: String
    @Parameter(title: "대기 세션") var studyWindowID: String?
    @Parameter(title: "보낼 답변") var attemptID: String?

    init() {}
    init(resuming turn: WidgetTurn, window: UUID) {
        reviewID = turn.reviewId
        token = turn.token
        studyWindowID = window.uuidString
    }
    init(submitting id: String, token: String, attempt: String?) {
        reviewID = id
        self.token = token
        attemptID = attempt
    }

    @MainActor func perform() async throws -> some IntentResult {
        guard let turn = ReviewDeckStore.load().turn, turn.phase == .recall, turn.reviewId == reviewID, turn.token == token else { return .result() }
        let window = studyWindowID.flatMap(UUID.init(uuidString:))
        guard window != nil || attemptID != nil else { return .result() }
        let tap = WidgetMicrophoneTap(reviewID: reviewID, token: token, studyWindowID: window,
                                      attemptID: attemptID, deadline: Date().addingTimeInterval(0.8))
        if (try? await tap.deliver()) == true {
            if let attemptID { await VoiceCaptureStatus.waitForScoreDisplay(turn: turn, attempt: attemptID) }
        } else {
            // Let a new recording intent wake a suspended app on the next tap.
            if let target = studyWindowID ?? attemptID { VoiceCaptureStatus.unreachableMicrophoneTarget = target }
        }
        return .result()
    }
}

@available(iOS 18.0, *)
struct WidgetSilentAnswerIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "말하기 없이 복습하기"
    static let isDiscoverable = false
    @Parameter(title: "복습 ID") var reviewID: String
    @Parameter(title: "카드 차례") var token: String
    @Parameter(title: "답변") var action: String
    init() {}
    init(_ turn: WidgetTurn, _ action: ReviewAction) {
        self.reviewID = turn.reviewId
        self.token = turn.token
        self.action = action.rawValue
    }
    @MainActor func perform() async throws -> some IntentResult {
        #if ORANGE_DUST_APP
        if let action = ReviewAction(rawValue: action) {
            try await WidgetVoiceBackground.shared.chooseSilently(action, reviewID: reviewID, token: token)
        }
        #endif
        return .result()
    }
}

@available(iOS 18.0, *)
struct WidgetRetryGradeIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "다시 채점하기"
    static let isDiscoverable = false
    @Parameter(title: "복습 ID") var reviewID: String
    @Parameter(title: "카드 차례") var token: String
    @Parameter(title: "답변 ID") var attemptID: String
    init() {}
    init(_ turn: WidgetTurn, attemptID: String) {
        self.reviewID = turn.reviewId
        self.token = turn.token
        self.attemptID = attemptID
    }
    @MainActor func perform() async throws -> some IntentResult {
        #if ORANGE_DUST_APP
        await WidgetVoiceBackground.shared.retryGrade(id: reviewID, token: token, attempt: attemptID)
        #endif
        return .result()
    }
}
#endif
