import ActivityKit
import Combine
import UIKit
import WidgetKit

/// Owns the one user-initiated recording. The widget renders snapshots; it never opens the audio input itself.
@available(iOS 18.0, *)
@MainActor
final class WidgetVoiceBackground {
    static let shared = WidgetVoiceBackground()
    private let capture = WidgetSpeechCapture()
    private var current: WidgetTurn?
    private var activeAttempt: String?
    private var displayedState: VoiceCaptureStatus.State?
    private var ownerID: String?
    private var activity: Activity<WidgetVoiceAttributes>?
    private var observation: AnyCancellable?
    private var activityWatcher: Task<Void, Never>?
    private var liveUpdate: Task<Void, Never>?
    private var grading: Task<Void, Never>?
    private var submissionDeadline: Date?
    private var submissionTimeout: Task<Void, Never>?
    private var executionTime = UIBackgroundTaskIdentifier.invalid
    private var revocation: AnyCancellable?

    private init() {
        revocation = NotificationCenter.default.publisher(for: .widgetVoiceConsentRevoked)
            .sink { [weak self] note in
                guard let owner = note.object as? String else { return }
                Task { @MainActor in
                    guard let self, self.ownerID == owner, let turn = self.current else { return }
                    self.publish(.idle, turn)
                    await self.finish()
                }
            }
    }

    func toggle(id: String, token: String, stopOnly: Bool, attemptID: String?) async {
        // A tap can wake the app before an overdue watchdog gets CPU time.
        if let current, let submissionDeadline, Date() >= submissionDeadline {
            await timeOutSubmission(current)
        }
        if let current {
            if current.reviewId == id, current.token == token {
                if stopOnly {
                    guard let attemptID, activeAttempt == attemptID, submissionDeadline == nil else { return }
                    if capture.expireDraftIfNeeded() {
                        publish(.failed, current, capture.errorMessage)
                        await finish()
                    } else if [.listening, .finishing, .readyToSend].contains(capture.phase) {
                        await submit(current, attempt: attemptID)
                    }
                    return
                }
                // After iOS suspends a ready draft its timer may not run before the next tap.
                capture.expireDraftIfNeeded()
                guard capture.phase == .idle, capture.errorMessage != nil else { return }
            }
            guard !stopOnly, let next = ReviewDeckStore.load().turn, next.phase == .recall,
                  next.reviewId == id, next.token == token else { return }
            await finish()
        }
        let data = ReviewDeckStore.load()
        guard current == nil, let turn = data.turn, turn.phase == .recall, turn.reviewId == id, turn.token == token,
              data.deck?.signedIn == true, let owner = data.deck?.ownerId else { return }
        if stopOnly {
            // A cold launch cannot submit a transcript that iOS removed with the old process.
            if VoiceCaptureStatus.current(for: turn).isActive, VoiceCaptureStatus.attemptID(for: turn) == attemptID {
                publish(.failed, turn, "녹음이 끝났어요. 마이크를 눌러 다시 말해 주세요.")
            }
            for live in Activity<WidgetVoiceAttributes>.activities where live.attributes.token == token && live.attributes.attemptID == attemptID {
                await live.end(nil, dismissalPolicy: .immediate)
            }
            return
        }
        if let message = setupNeeded(for: owner) {
            if VoiceCaptureStatus.readyOwner == owner { VoiceCaptureStatus.readyOwner = nil }
            publish(.needsSetup, turn, message)
            return
        }
        current = turn
        let attempt = UUID().uuidString
        activeAttempt = attempt
        ownerID = owner
        let grader = WidgetVoiceGrader.shared
        let needsCredential = !grader.hasCredential(for: owner)
        publish(needsCredential ? .connecting : .preparing, turn)
        do {
            // Clean up a system activity left by an interrupted process before starting another one.
            for old in Activity<WidgetVoiceAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
            guard activeAttempt == attempt else { return }
            if needsCredential || !grader.hasCredential(for: owner) {
                do {
                    try await grader.prepare(ownerID: owner, fromWidget: true)
                } catch {
                    guard activeAttempt == attempt else { return }
                    if currentTurnMatches(turn, owner: owner) {
                        publish(failureState(for: error), turn, error.localizedDescription)
                    }
                    await finish()
                    return
                }
            }
            guard activeAttempt == attempt else { return }
            guard currentTurnMatches(turn, owner: owner) else {
                await finish()
                return
            }
            if let message = setupNeeded(for: owner) {
                if VoiceCaptureStatus.readyOwner == owner { VoiceCaptureStatus.readyOwner = nil }
                publish(.needsSetup, turn, message)
                await finish()
                return
            }
            if displayedState != .preparing { publish(.preparing, turn) }
            let live = try Activity.request(
                attributes: WidgetVoiceAttributes(word: turn.prompt.word, reviewID: id, token: token, attemptID: attempt),
                content: activityContent(.preparing),
                pushType: nil
            )
            activity = live
            activityWatcher = Task { [weak self] in
                for await state in live.activityStateUpdates {
                    guard !Task.isCancelled, let self, self.activity?.id == live.id else { return }
                    if state == .dismissed || state == .ended {
                        if self.grading == nil {
                            self.publish(.failed, turn, "녹음을 마쳤어요. 다시 말할 수 있어요.")
                            await self.finish()
                        }
                        return
                    }
                }
            }
            observation = capture.$phase.combineLatest(capture.$speechDetected).dropFirst().sink { [weak self] _, _ in
                Task { @MainActor in
                    guard let self, self.activeAttempt == attempt, self.grading == nil else { return }
                    switch self.capture.phase {
                    case .listening:
                        self.show(self.capture.speechDetected ? .speaking : .listening, turn)
                    case .finishing:
                        self.holdExecutionTime(turn)
                        self.show(.finishing, turn)
                    case .readyToSend:
                        self.show(.readyToSend, turn)
                    case .sending:
                        self.show(.sending, turn)
                    case .idle:
                        if let error = self.capture.errorMessage {
                            self.publish(.failed, turn, error)
                            await self.finish()
                        }
                    case .preparing: break
                    }
                }
            }
            capture.start(allowBackground: true) { [weak self] spoken in
                guard let self, self.activeAttempt == attempt, self.grading == nil else { return }
                self.holdExecutionTime(turn)
                // A ready draft delivers synchronously on tap. Keep its sending snapshot visible
                // while Gemini works so WidgetKit and the Live Activity see the same acknowledgement.
                self.grading = Task { @MainActor in
                    do {
                        try Task.checkCancellation()
                        let score = try await WidgetVoiceGrader.shared.grade(turn: turn, ownerID: owner, transcript: spoken)
                        try Task.checkCancellation()
                        guard self.activeAttempt == attempt, let deadline = self.submissionDeadline else { return }
                        guard Date() < deadline else {
                            await self.timeOutSubmission(turn)
                            return
                        }
                        var saved = false
                        try ReviewDeckStore.update { data in
                            if data.deck?.ownerId == owner {
                                saved = data.applyVoiceScore(score, reviewId: id, token: token)
                            }
                        }
                        if saved { self.publish(.idle, turn) }
                        else { self.publish(.failed, turn, "카드가 바뀌었어요. 다시 확인해 주세요.") }
                    } catch {
                        guard self.activeAttempt == attempt, !Task.isCancelled else { return }
                        if self.currentTurnMatches(turn, owner: owner) {
                            self.publish(self.failureState(for: error), turn, error.localizedDescription)
                        }
                    }
                    if self.activeAttempt == attempt { await self.finish() }
                }
            }
            if capture.phase == .idle, let error = capture.errorMessage {
                // Release this attempt before the intent returns so the next tap can start a new recording.
                publish(.failed, turn, error)
                await finish()
                return
            }
            // Keep the intent alive until the input is attached (or permission/recognition fails).
            while activeAttempt == attempt && capture.phase == .preparing {
                try await Task.sleep(nanoseconds: 50_000_000)
            }
        } catch {
            if activeAttempt == attempt {
                publish(.failed, turn, "홈 화면에서 녹음을 시작하지 못했어요. 실시간 현황 설정을 확인해 주세요.")
                await finish()
            }
        }
    }

    private func submit(_ turn: WidgetTurn, attempt: String) async {
        let start = Date()
        submissionDeadline = start.addingTimeInterval(VoiceCaptureStatus.submissionLifetime)
        holdExecutionTime(turn)
        show(.sending, turn, at: start)
        let timeout = Task { @MainActor in
            do { try await Task.sleep(for: .seconds(VoiceCaptureStatus.submissionLifetime)) }
            catch { return }
            guard activeAttempt == attempt else { return }
            await timeOutSubmission(turn)
        }
        submissionTimeout = timeout
        capture.send()
        // Returning the send intent before recognition and grading finish can suspend
        // the containing app. Every terminal path cancels this wait in finish().
        await timeout.value
    }

    private func timeOutSubmission(_ turn: WidgetTurn) async {
        publish(.failed, turn, VoiceCaptureStatus.submissionTimeoutMessage)
        await finish()
    }

    private func currentTurnMatches(_ turn: WidgetTurn, owner: String) -> Bool {
        let data = ReviewDeckStore.load()
        return data.deck?.signedIn == true && data.deck?.ownerId == owner && data.turn?.phase == .recall
            && data.turn?.reviewId == turn.reviewId && data.turn?.token == turn.token
    }

    private func failureState(for error: Error) -> VoiceCaptureStatus.State {
        guard let failure = error as? WidgetVoiceGrader.ConnectionFailure, failure != .network else { return .failed }
        return .needsSetup
    }

    private func setupNeeded(for owner: String) -> String? {
        guard WidgetVoiceConsent.isGranted(for: owner), VoiceCaptureStatus.enabledOwner == owner else {
            return "앱에서 음성 채점에 동의해 주세요."
        }
        guard WidgetSpeechCapture.hasPermissions else { return "앱에서 마이크와 음성 인식을 허용해 주세요." }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "설정에서 실시간 현황을 허용해 주세요." }
        return nil
    }

    private func publish(_ state: VoiceCaptureStatus.State, _ turn: WidgetTurn, _ message: String? = nil, at date: Date = Date()) {
        displayedState = state
        VoiceCaptureStatus.set(state, turn: turn, message: message, attemptID: activeAttempt, at: date)
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
    }

    private func activityContent(_ state: VoiceCaptureStatus.State) -> ActivityContent<WidgetVoiceAttributes.ContentState> {
        let stale = state.isSubmitting ? submissionDeadline : Date().addingTimeInterval(state == .readyToSend ? VoiceCaptureStatus.draftLifetime : 90)
        return ActivityContent(state: .init(status: state.statusLabel, phase: state), staleDate: stale)
    }

    private func show(_ state: VoiceCaptureStatus.State, _ turn: WidgetTurn, at date: Date = Date()) {
        guard state != displayedState else { return }
        publish(state, turn, at: date)
        guard let live = activity else { return }
        if state == .readyToSend { holdExecutionTime(turn) }
        let prior = liveUpdate
        liveUpdate = Task {
            await prior?.value
            guard !Task.isCancelled, self.activity?.id == live.id, self.displayedState == state else { return }
            await live.update(self.activityContent(state))
            if state == .readyToSend, self.activity?.id == live.id, self.displayedState == state {
                // Keep the draft in memory while suspended. A new send intent grants execution again.
                self.releaseExecutionTime()
            }
        }
    }

    private func holdExecutionTime(_ turn: WidgetTurn) {
        guard executionTime == .invalid else { return }
        let attempt = activeAttempt
        executionTime = UIApplication.shared.beginBackgroundTask(withName: "Finish spoken widget answer") { [weak self] in
            Task { @MainActor in
                guard let self, self.activeAttempt == attempt, self.executionTime != .invalid else { return }
                self.publish(.failed, turn, "답변 처리 시간이 끝났어요. 다시 말해 주세요.")
                await self.finish()
            }
        }
    }

    private func releaseExecutionTime() {
        let hold = executionTime
        executionTime = .invalid
        if hold != .invalid { UIApplication.shared.endBackgroundTask(hold) }
    }

    private func endActivity() async {
        activityWatcher?.cancel()
        activityWatcher = nil
        liveUpdate?.cancel()
        liveUpdate = nil
        let ending = activity
        activity = nil
        await ending?.end(nil, dismissalPolicy: .immediate)
    }

    private func finish() async {
        submissionTimeout?.cancel()
        submissionTimeout = nil
        submissionDeadline = nil
        current = nil
        activeAttempt = nil
        displayedState = nil
        ownerID = nil
        observation?.cancel()
        observation = nil
        capture.cancel()
        grading?.cancel()
        grading = nil
        let hold = executionTime
        executionTime = .invalid
        await endActivity()
        if hold != .invalid { UIApplication.shared.endBackgroundTask(hold) }
    }
}
