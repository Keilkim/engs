import ActivityKit
import AVFAudio
import Combine
import UIKit
import WidgetKit
import notify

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
    private var studyOwner: String?
    private var idleTimer: Task<Void, Never>?
    private var standbyExecutionTime = UIBackgroundTaskIdentifier.invalid
    private var systemEvents = Set<AnyCancellable>()
    private var answer: RetryAnswer?
    private var retryExpiry: Task<Void, Never>?
    private var microphoneNotifications: Int32 = -1
    private var silentChoiceNotifications: Int32 = -1

    private struct RetryAnswer {
        let owner: String
        let turn: WidgetTurn
        let text: String
        var attempt: String
    }

    private init() {
        notify_register_dispatch(WidgetMicrophoneTap.notification, &microphoneNotifications, .main) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                await WidgetMicrophoneTap.receive { tap in
                    await self.toggle(id: tap.reviewID, token: tap.token, stopOnly: tap.attemptID != nil,
                                      attemptID: tap.attemptID, resumingWindow: tap.studyWindowID, waitForGrade: false)
                }
            }
        }
        notify_register_dispatch(VoiceCaptureStatus.silentChoiceNotification, &silentChoiceNotifications, .main) { [weak self] _ in
            Task { @MainActor in await self?.discardObsoleteAnswer() }
        }
        revocation = NotificationCenter.default.publisher(for: .widgetVoiceConsentRevoked)
            .sink { [weak self] note in
                guard let owner = note.object as? String else { return }
                Task { @MainActor in
                    guard let self, self.studyOwner == owner || self.ownerID == owner || self.answer?.owner == owner else { return }
                    if let turn = self.current ?? self.answer?.turn { self.publish(.idle, turn) }
                    await self.finish()
                }
            }
        for name in [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereResetNotification,
                     UIApplication.willEnterForegroundNotification] {
            NotificationCenter.default.publisher(for: name).sink { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.studyOwner != nil, self.current == nil else { return }
                    await self.finish()
                }
            }.store(in: &systemEvents)
        }
    }

    func toggle(id: String, token: String, stopOnly: Bool, attemptID: String?, resumingWindow: UUID? = nil, waitForGrade: Bool = true) async {
        // A new tap can arrive ahead of the notification for the previous silent choice.
        if current != nil { await discardObsoleteAnswer() }
        if resumingWindow != nil && current != nil { return }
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
                    } else if capture.offersWidgetSend && [.listening, .finishing, .readyToSend].contains(capture.phase) {
                        await submit(current, attempt: attemptID, waitForGrade: waitForGrade)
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
        if let resumingWindow {
            guard let window = VoiceCaptureStatus.studyWindow, window.id == resumingWindow else { return }
            guard window.owner == owner, studyOwner == owner, window.deadline > Date(),
                  capture.hasPreparedMicrophone, activity?.activityState == .active else {
                publish(.failed, turn, "마이크 대기가 끝났어요. 다시 눌러 주세요.")
                await finish()
                return
            }
        } else if let studyOwner, studyOwner != owner || (VoiceCaptureStatus.studyWindow?.deadline ?? .distantPast) <= Date() {
            await finish()
        }
        if stopOnly {
            // A cold launch cannot submit a transcript that iOS removed with the old process.
            if VoiceCaptureStatus.current(for: turn).isActive, VoiceCaptureStatus.attemptID(for: turn) == attemptID {
                publish(.failed, turn, "녹음이 끝났어요. 마이크를 눌러 다시 말해 주세요.")
            }
            for live in Activity<WidgetVoiceAttributes>.activities where
                (live.content.state.token ?? live.attributes.token) == token &&
                (live.content.state.attemptID ?? live.attributes.attemptID) == attemptID {
                await live.end(nil, dismissalPolicy: .immediate)
            }
            return
        }
        if let message = setupNeeded(for: owner) {
            if VoiceCaptureStatus.readyOwner == owner { VoiceCaptureStatus.readyOwner = nil }
            publish(.needsSetup, turn, message)
            return
        }
        cancelIdleTimer()
        retryExpiry?.cancel()
        answer = nil
        current = turn
        studyOwner = owner
        let attempt = UUID().uuidString
        activeAttempt = attempt
        ownerID = owner
        // Grading credentials are read or renewed by grade() when the user sends an answer.
        let resuming = capture.hasPreparedMicrophone && activity?.activityState == .active
        if resuming {
            // Reserve this turn while the muted input reopens. Send requires actual microphone input.
            displayedState = .unmuting
            VoiceCaptureStatus.set(.unmuting, turn: turn, attemptID: attempt)
        } else {
            publish(.preparing, turn)
        }
        do {
            // Clean up a system activity left by an interrupted process before starting another one.
            if !resuming {
                for old in Activity<WidgetVoiceAttributes>.activities where old.id != activity?.id {
                    await old.end(nil, dismissalPolicy: .immediate)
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
            }
            if let live = activity, live.activityState == .active {
                if !resuming { await live.update(activityContent(.preparing)) }
                guard activeAttempt == attempt else { return }
            } else {
                let live = try Activity.request(
                    attributes: WidgetVoiceAttributes(word: turn.question, reviewID: id, token: token, attemptID: attempt),
                    content: activityContent(.preparing),
                    pushType: nil
                )
                activity = live
                activityWatcher = Task { [weak self] in
                    for await state in live.activityStateUpdates {
                        guard !Task.isCancelled, let self, self.activity?.id == live.id else { return }
                        if state == .dismissed || state == .ended {
                            self.capture.cancel()
                            if self.grading == nil {
                                if let activeTurn = self.current {
                                    self.publish(.failed, activeTurn, "녹음을 마쳤어요. 다시 말할 수 있어요.")
                                }
                                await self.finish()
                            }
                            return
                        }
                    }
                }
            }
            observation = capture.$phase.combineLatest(capture.$offersWidgetSend).dropFirst().sink { [weak self] _, _ in
                Task { @MainActor in
                    guard let self, self.activeAttempt == attempt, self.grading == nil else { return }
                    switch self.capture.phase {
                    case .listening:
                        self.show(self.capture.offersWidgetSend ? .speaking : .listening, turn)
                    case .finishing:
                        self.holdExecutionTime(turn)
                        self.show(self.capture.offersWidgetSend ? .finishing : .recognizing, turn)
                    case .readyToSend:
                        if self.capture.offersWidgetSend { self.show(.readyToSend, turn) }
                        else { self.holdExecutionTime(turn) }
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
            guard currentTurnMatches(turn, owner: owner) else {
                await discardObsoleteAnswer()
                return
            }
            capture.start(allowBackground: true, reuseOnly: resumingWindow != nil, answerLocale: turn.direction.answerLocale) { [weak self] spoken in
                guard let self, self.activeAttempt == attempt, self.grading == nil, self.currentTurnMatches(turn, owner: owner) else { return }
                self.holdExecutionTime(turn)
                self.capture.prepareNextAnswer()
                self.beginGrading(spoken, turn: turn, owner: owner, attempt: attempt)
            }
            if capture.phase == .idle, let error = capture.errorMessage {
                // Release this attempt before the intent returns so the next tap can start a new recording.
                publish(.failed, turn, error)
                await finish()
                return
            }
            // Release the start intent as soon as audio is accepted, even if local transcription is warming up.
            if capture.phase == .preparing {
                for await phase in capture.$phase.values {
                    if phase != .preparing || activeAttempt != attempt { break }
                }
            }
            if activeAttempt == attempt, capture.phase == .listening {
                show(capture.offersWidgetSend ? .speaking : .listening, turn)
            }
        } catch {
            if activeAttempt == attempt {
                publish(.failed, turn, "홈 화면에서 녹음을 시작하지 못했어요. 실시간 현황 설정을 확인해 주세요.")
                await finish()
            }
        }
    }

    private func discardObsoleteAnswer() async {
        guard let turn = current ?? answer?.turn, let owner = ownerID ?? answer?.owner else { return }
        let data = ReviewDeckStore.load()
        let sameOwner = data.deck?.signedIn == true && data.deck?.ownerId == owner
        let visible = data.turn
        if sameOwner, visible?.phase == .recall, visible?.reviewId == turn.reviewId, visible?.token == turn.token { return }
        guard current != nil else {
            retryExpiry?.cancel()
            retryExpiry = nil
            answer = nil
            return
        }
        // The widget already committed a new token. Drop buffered audio, pending recognition
        // and any in-flight score for the old turn before another microphone tap can use them.
        VoiceCaptureStatus.set(.idle, turn: turn)
        await finish(keepStudy: sameOwner && studyOwner == owner)
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
    }

    private func beginGrading(_ spoken: String, turn: WidgetTurn, owner: String, attempt: String) {
        let id = turn.reviewId
        let token = turn.token
        answer = RetryAnswer(owner: owner, turn: turn, text: spoken, attempt: attempt)
        show(.grading, turn)
        grading = Task { @MainActor in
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
                if saved {
                    self.publish(.idle, turn)
                    await self.finish(keepStudy: true)
                    return
                }
                self.publish(.failed, turn, "카드가 바뀌었어요. 다시 확인해 주세요.")
            } catch {
                guard self.activeAttempt == attempt, !Task.isCancelled else { return }
                if self.currentTurnMatches(turn, owner: owner) {
                    let state = self.failureState(for: error)
                    self.publish(state == .failed ? .retryGrade : state, turn, error.localizedDescription)
                    await self.finish(keepAnswer: state == .failed)
                    return
                }
            }
            if self.activeAttempt == attempt { await self.finish() }
        }
    }

    func retryGrade(id: String, token: String, attempt: String) async {
        guard let turn = ReviewDeckStore.load().turn, turn.reviewId == id, turn.token == token, turn.phase == .recall else { return }
        var shown = VoiceCaptureStatus.presentation(for: turn)
        if shown.state == .retryAvailable, shown.attemptID == attempt, activeAttempt == attempt, let grading {
            // A late first score is still valid. Resubmit the saved answer only
            // if the request the user was waiting for actually fails.
            publish(.grading, turn)
            await grading.value
            shown = VoiceCaptureStatus.presentation(for: turn)
        }
        guard shown.attemptID == attempt, shown.state == .retryGrade else {
            WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
            return
        }
        guard let answer, answer.attempt == attempt, currentTurnMatches(turn, owner: answer.owner),
              WidgetVoiceConsent.isGranted(for: answer.owner) else {
            publish(.failed, turn, "답변이 만료됐어요. 다시 말해 주세요.")
            return
        }
        retryExpiry?.cancel()
        grading?.cancel()
        submissionTimeout?.cancel()
        let next = UUID().uuidString
        activeAttempt = next
        current = turn
        ownerID = answer.owner
        releaseExecutionTime()
        holdExecutionTime(turn)
        _ = armSubmissionTimeout(turn, attempt: next)
        displayedState = nil
        beginGrading(answer.text, turn: turn, owner: answer.owner, attempt: next)
        await VoiceCaptureStatus.waitForScoreDisplay(turn: turn, attempt: next)
    }

    private func submit(_ turn: WidgetTurn, attempt: String, waitForGrade: Bool) async {
        let timeout = armSubmissionTimeout(turn, attempt: attempt)
        capture.send()
        holdExecutionTime(turn)
        // A ready draft can synchronously enter grading on Send.
        if grading == nil { show(.sending, turn) }
        if waitForGrade { await timeout.value }
    }

    private func armSubmissionTimeout(_ turn: WidgetTurn, attempt: String) -> Task<Void, Never> {
        submissionDeadline = Date().addingTimeInterval(VoiceCaptureStatus.submissionLifetime)
        let timeout = Task { @MainActor in
            do { try await Task.sleep(for: .seconds(VoiceCaptureStatus.submissionLifetime)) }
            catch { return }
            guard activeAttempt == attempt else { return }
            await timeOutSubmission(turn)
        }
        submissionTimeout = timeout
        return timeout
    }

    private func timeOutSubmission(_ turn: WidgetTurn) async {
        let canRetry = answer?.attempt == activeAttempt && answer != nil
        publish(canRetry ? .retryGrade : .failed, turn, VoiceCaptureStatus.submissionTimeoutMessage)
        await finish(keepAnswer: canRetry)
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
        VoiceCaptureStatus.set(state, turn: turn, message: message, attemptID: activeAttempt, at: date, submissionDeadline: submissionDeadline)
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
    }

    private func activityContent(_ state: VoiceCaptureStatus.State) -> ActivityContent<WidgetVoiceAttributes.ContentState> {
        let stale = state.isSubmitting ? submissionDeadline : Date().addingTimeInterval(state == .readyToSend ? VoiceCaptureStatus.draftLifetime : 90)
        return ActivityContent(state: .init(status: state.statusLabel, phase: state, word: current?.question,
                                            reviewID: current?.reviewId, token: current?.token, attemptID: activeAttempt), staleDate: stale)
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
                if self.submissionDeadline != nil {
                    await self.timeOutSubmission(turn)
                    return
                }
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

    private func cancelIdleTimer() {
        idleTimer?.cancel()
        idleTimer = nil
        VoiceCaptureStatus.clearStudyWindow()
        let hold = standbyExecutionTime
        standbyExecutionTime = .invalid
        if hold != .invalid { UIApplication.shared.endBackgroundTask(hold) }
    }

    private func idleAfterGrade(owner: String) {
        let window = VoiceCaptureStatus.beginStudyWindow(owner: owner)
        standbyExecutionTime = UIApplication.shared.beginBackgroundTask(withName: "Resume muted widget microphone") { [weak self] in
            Task { @MainActor in
                guard let self, self.current == nil, self.studyOwner == owner,
                      VoiceCaptureStatus.studyWindow?.id == window.id else { return }
                await self.finish()
            }
        }
        idleTimer = Task { @MainActor in
            var deadline = window.deadline
            while !Task.isCancelled {
                if deadline > Date() {
                    do { try await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow))) } catch { return }
                }
                guard !Task.isCancelled, self.current == nil, self.studyOwner == owner,
                      let updated = VoiceCaptureStatus.studyWindow, updated.id == window.id else { return }
                if updated.deadline <= Date() { await self.finish(); return }
                deadline = updated.deadline
                self.showMuted(window: updated)
            }
        }
        showMuted(window: window)
    }

    private func showMuted(window: VoiceCaptureStatus.StudyWindow) {
        guard let live = activity else { return }
        let prior = liveUpdate
        liveUpdate = Task {
            await prior?.value
            guard !Task.isCancelled, self.activity?.id == live.id, self.current == nil,
                  VoiceCaptureStatus.studyWindow?.id == window.id else { return }
            await live.update(ActivityContent(state: .init(status: "음소거", phase: .muted, word: "Orange Dust"), staleDate: window.deadline))
        }
    }

    private func finish(keepStudy: Bool = false, keepAnswer: Bool = false) async {
        let warm = keepStudy && capture.hasPreparedMicrophone && studyOwner != nil && activity?.activityState == .active
        cancelIdleTimer()
        retryExpiry?.cancel()
        retryExpiry = nil
        if keepAnswer, let pending = answer {
            retryExpiry = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(VoiceCaptureStatus.retryLifetime)) } catch { return }
                if self?.answer?.attempt == pending.attempt { self?.answer = nil }
            }
        } else { answer = nil }

        submissionTimeout?.cancel()
        submissionTimeout = nil
        submissionDeadline = nil
        current = nil
        activeAttempt = nil
        displayedState = nil
        ownerID = nil
        observation?.cancel()
        observation = nil
        capture.cancel(keepPrepared: warm)
        grading?.cancel()
        grading = nil
        let hold = executionTime
        executionTime = .invalid
        if warm, let studyOwner {
            capture.prepareNextAnswer()
            idleAfterGrade(owner: studyOwner)
        } else {
            studyOwner = nil
            await endActivity()
        }
        if hold != .invalid { UIApplication.shared.endBackgroundTask(hold) }
    }
}
