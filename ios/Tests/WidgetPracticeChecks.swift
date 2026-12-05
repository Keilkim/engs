import Foundation

// Receives decks produced by the real JS builder (src/native/native.test.mjs).
@main
struct WidgetPracticeChecks {
    private static func checkVoiceTimeline() {
        let now = Date()
        let deadline = now.addingTimeInterval(VoiceCaptureStatus.submissionLifetime)
        var snapshot = ReviewSnapshot.sample
        snapshot.voice = .init(state: .sending, attemptID: "old", expiresAt: deadline)
        let pending = ReviewProvider.timeline(for: ReviewEntry(date: now, snapshot: snapshot)).entries
        precondition(pending.map(\.date) == [now])
        precondition(pending.map(\.snapshot.voice.state) == [.sending])
        precondition(pending[0].snapshot.voice.attemptID == "old")
        precondition(snapshot.voice.at(deadline).message == VoiceCaptureStatus.submissionTimeoutMessage)
        precondition(snapshot.voice.at(deadline.addingTimeInterval(-0.1)).state == .sending)
        precondition(snapshot.voice.at(deadline).state == .failed)

        precondition(VoiceCaptureStatus.retryDelay == 10)
        let retryAt = now.addingTimeInterval(10)
        snapshot.voice = .init(state: .grading, attemptID: "final", expiresAt: deadline, retryAt: retryAt)
        let slow = ReviewProvider.timeline(for: ReviewEntry(date: now, snapshot: snapshot)).entries
        precondition(slow.map(\.snapshot.voice.state) == [.grading])
        precondition(snapshot.voice.at(retryAt).state == .retryAvailable && snapshot.voice.at(retryAt).attemptID == "final")
        precondition(snapshot.voice.at(deadline).state == .retryGrade && snapshot.voice.at(deadline).attemptID == "final")
        precondition(snapshot.voice.at(retryAt).state.buttonLabel == "재채점")
        precondition(snapshot.voice.at(retryAt.addingTimeInterval(-0.01)).state == .grading)
        precondition(snapshot.voice.at(deadline.addingTimeInterval(VoiceCaptureStatus.retryLifetime)).state == .idle)

        let window = VoiceCaptureStatus.StudyWindow(id: UUID(), owner: "a", deadline: now.addingTimeInterval(10))
        let next = window.extending(for: "a", at: now.addingTimeInterval(9))
        precondition(next?.id == window.id && next?.deadline == now.addingTimeInterval(19))
        precondition(window.extending(for: "b", at: now) == nil)
        precondition(window.extending(for: "a", at: window.deadline) == nil)
        precondition(next?.extending(for: "a", at: now.addingTimeInterval(20)) == nil)

        snapshot.voice = .init(state: .muted, expiresAt: window.deadline, studyWindowID: window.id)
        let standby = ReviewProvider.timeline(for: ReviewEntry(date: now, snapshot: snapshot)).entries
        precondition(standby.map(\.date) == [now, window.deadline])
        precondition(standby.map(\.snapshot.voice.studyWindowID) == [window.id, nil])
        precondition(standby.map(\.snapshot.voice.state.microphoneStartState) == [.unmuting, .preparing])
        precondition(standby.map(\.snapshot.voice.state.microphoneStartState.buttonLabel) == ["말하기", "준비 중"])
        precondition(VoiceCaptureStatus.State.unmuting.isActive && !VoiceCaptureStatus.State.unmuting.canSend)
        precondition(VoiceCaptureStatus.State.listening.buttonLabel == "듣는 중" && !VoiceCaptureStatus.State.listening.canSend)
        precondition(VoiceCaptureStatus.State.speaking.buttonLabel == "보내기" && VoiceCaptureStatus.State.speaking.canSend)
        precondition(!VoiceCaptureStatus.State.recognizing.canSend && VoiceCaptureStatus.State.grading.buttonLabel == "채점 중")

        // An acknowledged completion replaces both pending entries; it must not later show an old retry.
        snapshot.voice = .init()
        let completed = ReviewProvider.timeline(for: ReviewEntry(date: now, snapshot: snapshot)).entries
        precondition(completed.map(\.snapshot.voice.state) == [.idle])
        // A later recording has its own deadline and never reuses the previous attempt ID.
        let newer = deadline.addingTimeInterval(30)
        snapshot.voice = .init(state: .readyToSend, attemptID: "new", expiresAt: newer)
        let retry = ReviewProvider.timeline(for: ReviewEntry(date: now, snapshot: snapshot)).entries
        precondition(retry.map(\.date) == [now, newer])
        precondition(retry[0].snapshot.voice.attemptID == "new" && retry[1].snapshot.voice.state == .idle)
    }

    private static func checkReviewDirections(_ decks: [ReviewDeck]) throws {
        var data = WidgetReviewData()
        data.replaceDeck(decks[0])
        // Previous builds wrote no direction field.
        data = try JSONDecoder().decode(WidgetReviewData.self, from: JSONEncoder().encode(data))
        let original = data.turn!
        precondition(original.question == "used to" && original.direction.answerLocale.identifier == "ko-KR")
        precondition(!data.setReviewDirection(.meaningToEnglish, for: "other"))
        precondition(data.setReviewDirection(.meaningToEnglish, for: "learner"))
        let reverse = data.turn!
        precondition(reverse.question == original.prompt.definition && reverse.expectedAnswer == "used to")
        precondition(reverse.direction.answerLocale.identifier == "en-US" && reverse.token != original.token)
        precondition(reverse.gradingPrompt.word == reverse.question && reverse.gradingPrompt.definition == "used to")
        precondition(reverse.matchesSpokenAnswer("Used to.") && !reverse.matchesSpokenAnswer("use") && !reverse.matchesSpokenAnswer(reverse.question))
        precondition(Set(reverse.options) == ["used to", "postpone"])
        data.replaceDeck(decks[0])
        precondition(!data.applyVoiceScore(10, reviewId: original.reviewId, token: original.token))
        data.apply(.forgot, reviewId: original.reviewId, token: original.token)
        precondition(data.turn!.token == reverse.token && data.answers.isEmpty)
        data.apply(.showCard, reviewId: reverse.reviewId, token: reverse.token)
        let choice = data.turn!
        precondition(choice.phase == .choice && Set(choice.options) == Set(reverse.options))
        data.setReviewDirection(.englishToMeaning, for: "learner")
        data.apply(.first, reviewId: choice.reviewId, token: choice.token)
        precondition(data.turn!.phase == .compare && data.answers.isEmpty)
        data.apply(.next, reviewId: choice.reviewId, token: data.turn!.token)
        precondition(data.turn!.question == "every day" && data.turn!.expectedAnswer == "매일")
        data.setReviewDirection(.meaningToEnglish, for: "learner")
        let second = data.turn!
        precondition(second.question == "매일" && second.expectedAnswer == "every day")
        precondition(data.applyVoiceScore(10, reviewId: second.reviewId, token: second.token))
        precondition(data.turn!.score == 10 && data.answers.isEmpty) // first part was revealed
        data = try JSONDecoder().decode(WidgetReviewData.self, from: JSONEncoder().encode(data))
        data.replaceDeck(decks[2]) // sign out
        precondition(!data.setReviewDirection(.englishToMeaning, for: "learner"))
        data.replaceDeck(decks[3]) // another account
        precondition(data.reviewDirection == .englishToMeaning)
        data.replaceDeck(decks[1]) // original account, only one word
        let single = data.turn!
        precondition(single.question == "미루다" && single.matchesSpokenAnswer("Postpone.") && single.options.isEmpty)
        data.apply(.showCard, reviewId: single.reviewId, token: single.token)
        precondition(data.turn!.phase == .compare)
    }

    static func main() throws {
        checkVoiceTimeline()
        let reference = ReviewPrompt(word: "postpone", definition: "미루다")
        precondition(reference.matchesSpokenDefinition(" 미루다. ") && reference.matchesSpokenDefinition("미루다".decomposedStringWithCanonicalMapping))
        precondition(!reference.matchesSpokenDefinition("연기하다") && !reference.matchesSpokenDefinition("미루지 않다"))
        precondition(!ReviewPrompt(word: "negative one", definition: "-1").matchesSpokenDefinition("1"))
        let decks = try JSONDecoder().decode([ReviewDeck].self, from: FileHandle.standardInput.readDataToEndOfFile())
        try checkReviewDirections(decks)
        var data = WidgetReviewData()
        func tap(_ action: ReviewAction) {
            let turn = data.turn!
            data.apply(action, reviewId: turn.reviewId, token: turn.token)
        }
        @discardableResult func speak(_ score: Int) -> Bool {
            let turn = data.turn!
            return data.applyVoiceScore(score, reviewId: turn.reviewId, token: turn.token)
        }

        // Multipart cards schedule once, retain the evaluated integers, and wait for Next on the result.
        data.replaceDeck(decks[0])
        let first = data.turn!
        precondition(first.phase == .recall && first.scheduled && first.prompt.word == "used to")
        data.replaceDeck(decks[0])
        precondition(data.turn!.token == first.token) // Safe to refresh the deck on microphone foregrounding.
        precondition(!speak(-1) && !speak(11) && data.turn!.token == first.token)
        precondition(speak(7) && data.turn!.score == 7 && data.turn!.phase == .study)
        precondition(!speak(8) && !data.applyVoiceScore(10, reviewId: first.reviewId, token: first.token))
        precondition(data.answers.isEmpty)
        let answerPage = data.turn!
        data.apply(.readPage, reviewId: answerPage.reviewId, token: answerPage.token, page: 1)
        data.apply(.next, reviewId: answerPage.reviewId, token: answerPage.token)
        precondition(data.turn!.readingPage == 1 && data.turn!.score == 7)
        tap(.next)
        precondition(data.turn!.phase == .recall && data.turn!.prompt.word == "every day" && data.turn!.readingPage == 0)
        precondition(speak(8))
        precondition(data.pending(for: "learner").map(\.correct) == [false])
        precondition(data.answers.first?.voiceScores == [7, 8])
        // Synchronize the updated deck while the result is still showing.
        data.replaceDeck(decks[1])
        data = try JSONDecoder().decode(WidgetReviewData.self, from: JSONEncoder().encode(data))
        precondition(data.turn!.score == 8 && data.turn!.prompt.word == "every day")
        tap(.next)
        precondition(data.turn!.prompt.word == "postpone" && !data.turn!.scheduled)
        precondition(speak(10) && data.answers.count == 1)
        tap(.next)
        precondition(data.turn!.score == nil)

        // Looking up either answer, including a wrong one, never updates due dates or statistics.
        var choices = decks[0]
        choices.cards += choices.practiceCards
        choices.practiceCards = []
        data = WidgetReviewData()
        data.replaceDeck(choices)
        tap(.showCard)
        precondition(data.turn!.phase == .choice && data.turn!.ungraded && !speak(10))
        let choice = data.turn!
        data.apply(.readPage, reviewId: choice.reviewId, token: choice.token, page: 2)
        data.replaceDeck(choices)
        precondition(data.turn!.readingPage == 2 && data.turn!.options == choice.options)
        var newDistractor = choices
        newDistractor.cards[0].parts![0].distractor = "다른 보기"
        data.replaceDeck(newDistractor)
        precondition(data.turn!.ungraded && data.turn!.readingPage == 0 && data.turn!.options.contains("다른 보기"))
        data.apply(.first, reviewId: choice.reviewId, token: choice.token)
        precondition(data.turn!.phase == .choice && !speak(10))
        tap(data.turn!.correctFirst ? .second : .first)
        precondition(data.turn!.phase == .study && data.turn!.ungraded && data.turn!.score == nil)
        tap(.next)
        precondition(data.turn!.prompt.word == "every day")
        tap(.showCard)
        tap(data.turn!.correctFirst ? .first : .second)
        precondition(data.answers.isEmpty && data.turn!.prompt.word == "postpone" && data.turn!.scheduled)
        tap(.showCard)
        tap(.forgot)
        precondition(data.turn!.ungraded && data.turn!.score == nil && data.answers.isEmpty)
        tap(.next)
        precondition(data.turn!.prompt.word == "used to" && data.turn!.scheduled)

        // No successful scheduling of a partly revealed sentence, even when the other part was spoken correctly.
        precondition(speak(10))
        tap(.next)
        tap(.showCard)
        tap(data.turn!.correctFirst ? .first : .second)
        precondition(data.answers.isEmpty)
        // An independent, unassisted answer at the threshold advances the due card immediately.
        precondition(data.turn!.prompt.word == "postpone" && speak(8))
        precondition(data.answers.first?.correct == true && data.answers.first?.voiceScores == [8])
        tap(.next)
        tap(.forgot)
        precondition(data.turn!.score == nil && !data.turn!.ungraded && data.turn!.phase == .study)
        tap(.next)
        tap(.showCard)
        tap(data.turn!.correctFirst ? .first : .second)
        precondition(data.answers.map(\.correct) == [true, false])

        // Invalid content, account changes, and single-card repeats cannot accept an older delayed grade.
        data = WidgetReviewData()
        data.replaceDeck(choices)
        let recording = data.turn!
        var changed = choices
        changed.cards[0].parts![0].definition += " (edited)"
        data.replaceDeck(changed)
        precondition(!data.applyVoiceScore(10, reviewId: recording.reviewId, token: recording.token))
        precondition(speak(0))
        data.replaceDeck(decks[2])
        precondition(data.turn == nil && data.pending(for: "other").isEmpty)
        data.replaceDeck(decks[3])
        precondition(data.turn!.sample && !data.turn!.scheduled)
        var sampled: [String] = []
        for _ in 0..<4 {
            sampled.append(data.turn!.prompt.word)
            tap(.forgot)
            tap(.next)
        }
        precondition(sampled == ["postpone", "figure out", "reservation", "postpone"])
        precondition(data.answers.isEmpty)

        // Old deck format, a single saved word without distractors, and a saved pre-upgrade choice.
        data.replaceDeck(decks[4])
        let lone = data.turn!
        tap(.showCard)
        precondition(data.turn!.phase == .compare && data.turn!.ungraded)
        tap(.next)
        precondition(data.turn!.scheduled && data.answers.isEmpty && data.turn!.token != lone.token)
        precondition(!data.applyVoiceScore(9, reviewId: lone.reviewId, token: lone.token))
        tap(.forgot)
        precondition(data.answers.map(\.correct) == [false] && data.answers[0].voiceScores == nil)
        tap(.next)
        precondition(!data.turn!.scheduled)
        data = WidgetReviewData()
        data.replaceDeck(choices)
        data.practice = try JSONDecoder().decode(WidgetPractice.self, from: Data("""
            {"activeId":"5","partIndex":1,"allCorrect":true,"phase":"choice","correctFirst":true,"token":"old"}
            """.utf8))
        precondition(data.turn!.ungraded && !speak(10))
        tap(.first)
        precondition(data.answers.isEmpty && data.turn!.prompt.word == "postpone")
    }
}
