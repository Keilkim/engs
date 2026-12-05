import Foundation

enum ReviewPhase: String, Codable { case recall, choice, compare, study }
enum ReviewAction: String, Codable { case forgot, remember, showCard, first, second, missed, matched, next, readPage }

enum WidgetReviewDirection: String, Codable {
    case englishToMeaning, meaningToEnglish

    var answerLocale: Locale { Locale(identifier: self == .meaningToEnglish ? "en-US" : "ko-KR") }
}

struct WidgetTurn {
    let reviewId: String
    let token: String
    let prompt: ReviewPrompt
    let phase: ReviewPhase
    let correctFirst: Bool
    let scheduled: Bool
    let sample: Bool
    var readingPage = 0
    var score: Int?
    var ungraded = false
    var direction = WidgetReviewDirection.englishToMeaning
    var englishDistractor: String?

    var question: String { direction == .meaningToEnglish ? prompt.definition : prompt.word }
    var expectedAnswer: String { direction == .meaningToEnglish ? prompt.word : prompt.definition }
    var gradingPrompt: ReviewPrompt { ReviewPrompt(word: question, definition: expectedAnswer) }

    func matchesSpokenAnswer(_ text: String) -> Bool {
        if direction == .englishToMeaning { return prompt.matchesSpokenDefinition(text) }
        // English dictation capitalizes the first word and adds sentence punctuation.
        let reference = expectedAnswer.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let spoken = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard reference.rangeOfCharacter(from: .alphanumerics) != nil else { return false }
        return spoken == reference || [".", "?", "!"].contains { spoken == reference + $0 }
    }

    var options: [String] {
        guard let other = direction == .meaningToEnglish ? englishDistractor : prompt.distractor else { return [] }
        return correctFirst ? [expectedAnswer, other] : [other, expectedAnswer]
    }
}

struct WidgetPractice: Codable {
    var lastCompletedId: String?
    var activeId: String?
    var partIndex = 0
    var allCorrect = true
    var phase = ReviewPhase.recall
    var correctFirst = true
    var readingPage: Int?
    var viewedPart: Bool?
    var voiceScores: [Int?]?
    // Cards consulted without grading are still due. Give the other due cards a turn first.
    var deferredIds: Set<String>?
    // A stable initial value also works for decks from the previous app version.
    var token = "initial"
}

struct WidgetFeedback: Codable {
    let reviewId: String
    let prompt: ReviewPrompt
    let scheduled: Bool
    let sample: Bool
    let score: Int?
    let ungraded: Bool
}

struct WidgetReviewData: Codable {
    var deck: ReviewDeck?
    var answers: [PendingAnswer] = []
    var practice = WidgetPractice()
    // Keep the answer on screen after committing it, including across a sync which removes it from the due list.
    var feedback: WidgetFeedback?
    private(set) var directionsByOwner: [String: WidgetReviewDirection]?

    var reviewDirection: WidgetReviewDirection {
        deck?.ownerId.flatMap { directionsByOwner?[$0] } ?? .englishToMeaning
    }

    @discardableResult
    mutating func setReviewDirection(_ direction: WidgetReviewDirection, for owner: String) -> Bool {
        guard deck?.signedIn == true, deck?.ownerId == owner else { return false }
        guard reviewDirection != direction else { return true }
        var preferences = directionsByOwner ?? [:]
        preferences[owner] = direction
        directionsByOwner = preferences
        if feedback == nil {
            // A visible choice has already revealed the answer. Keep the part ungraded.
            if practice.phase == .choice { practice.phase = .compare }
            practice.readingPage = nil
            practice.token = UUID().uuidString
        }
        return true
    }

    func pending(for ownerId: String?) -> [PendingAnswer] {
        answers.filter { $0.ownerId == nil || $0.ownerId == ownerId }
    }

    private func currentCard() -> (card: ReviewCard, scheduled: Bool)? {
        guard let deck, deck.signedIn else { return nil }
        let answered = Set(pending(for: deck.ownerId).map(\.reviewId))
        let due = deck.cards.filter { !answered.contains($0.reviewId) }
        if let active = due.first(where: { $0.reviewId == practice.activeId }) { return (active, true) }
        if let card = due.first(where: { practice.deferredIds?.contains($0.reviewId) != true }) { return (card, true) }
        let pool = deck.cards + deck.practiceCards
        guard !pool.isEmpty else { return nil }
        let last = pool.firstIndex { $0.reviewId == practice.lastCompletedId }
        let card = pool.first { $0.reviewId == practice.activeId } ?? pool[((last ?? -1) + 1) % pool.count]
        return (card, due.contains { $0.reviewId == card.reviewId })
    }

    private var practiceTurn: WidgetTurn? {
        guard let deck, let (card, scheduled) = currentCard() else { return nil }
        let parts = card.prompts
        let resumed = practice.activeId == card.reviewId && parts.indices.contains(practice.partIndex)
        let phase = resumed ? practice.phase : .recall
        let prompt = parts[resumed ? practice.partIndex : 0]
        let direction = reviewDirection
        var englishDistractor: String?
        if direction == .meaningToEnglish, let meaning = prompt.distractor {
            // The deck builder already selected a different sense. Use its English side.
            englishDistractor = [deck.cards, deck.practiceCards].joined().lazy
                .filter { $0.reviewId != card.reviewId }.flatMap(\.prompts)
                .first { $0.definition == meaning && !$0.word.isEmpty &&
                         $0.word.caseInsensitiveCompare(prompt.word) != .orderedSame }?.word
        }
        return WidgetTurn(reviewId: card.reviewId, token: practice.token, prompt: prompt, phase: phase,
                          correctFirst: practice.correctFirst, scheduled: scheduled, sample: deck.sample,
                          readingPage: practice.readingPage ?? 0, ungraded: phase == .choice || phase == .compare,
                          direction: direction, englishDistractor: englishDistractor)
    }

    var turn: WidgetTurn? {
        if let feedback, deck?.signedIn == true {
            return WidgetTurn(reviewId: feedback.reviewId, token: practice.token,
                              prompt: feedback.prompt, phase: .study, correctFirst: false,
                              scheduled: feedback.scheduled, sample: feedback.sample,
                              readingPage: practice.readingPage ?? 0, score: feedback.score, ungraded: feedback.ungraded)
        }
        return practiceTurn
    }

    mutating func replaceDeck(_ next: ReviewDeck) {
        let previous = practiceTurn
        let sameAccount = deck?.ownerId == next.ownerId && deck?.signedIn == true && next.signedIn
        if sameAccount {
            practice.activeId = previous?.reviewId
            practice.deferredIds?.formIntersection(next.cards.map(\.reviewId))
        } else {
            practice = WidgetPractice()
            feedback = nil
        }
        deck = next
        let current = practiceTurn
        if !sameAccount || previous?.reviewId != current?.reviewId || previous?.scheduled != current?.scheduled ||
            previous?.prompt.word != current?.prompt.word || previous?.prompt.definition != current?.prompt.definition {
            let token = feedback == nil ? UUID().uuidString : practice.token
            let page = feedback == nil ? nil : practice.readingPage
            practice = WidgetPractice(lastCompletedId: practice.lastCompletedId, readingPage: page,
                                      deferredIds: practice.deferredIds, token: token)
        } else if practice.phase == .choice && previous?.options != current?.options {
            // The web deck builder may choose a different distractor on refresh. The learner has
            // already seen the answer; invalidate old buttons without reopening graded recall.
            if current?.options.isEmpty == true { practice.phase = .compare }
            practice.readingPage = nil
            practice.token = UUID().uuidString
        }
        // Foregrounding the microphone screen can trigger a fresh deck. Keep its token valid if
        // the user, prompt and answer still match. A changed prompt or a real action rotates it.
    }

    static let passingVoiceScore = 8

    @discardableResult
    mutating func applyVoiceScore(_ score: Int, reviewId: String, token: String, now: Date = Date()) -> Bool {
        guard (0...10).contains(score), let turn, turn.phase == .recall,
              turn.reviewId == reviewId, turn.token == token else { return false }
        finish(turn, correct: score >= Self.passingVoiceScore, score: score, now: now)
        return true
    }

    mutating func apply(_ action: ReviewAction, reviewId: String, token: String, page: Int? = nil, now: Date = Date()) {
        guard let turn, turn.reviewId == reviewId, turn.token == token else { return }
        if action == .readPage {
            guard let page, page >= 0, page != turn.readingPage else { return }
            practice.readingPage = page
            practice.token = UUID().uuidString
            return
        }
        if feedback != nil {
            guard action == .next else { return }
            feedback = nil
        } else {
            switch (turn.phase, action) {
            case (.recall, .showCard), (.recall, .remember):
                practice.activeId = reviewId
                practice.correctFirst = Bool.random()
                practice.phase = turn.options.isEmpty ? .compare : .choice
            case (.recall, .forgot):
                finish(turn, correct: false, now: now)
                return
            case (.choice, .first), (.choice, .second):
                if (action == .first) != turn.correctFirst {
                    finish(turn, correct: nil, now: now)
                    return
                }
                advance(correct: nil, score: nil, now: now)
            case (.choice, .forgot):
                finish(turn, correct: nil, now: now)
                return
            case (.compare, .next), (.compare, .matched), (.compare, .missed):
                advance(correct: nil, score: nil, now: now)
            case (.study, .next):
                // A missed answer already revealed by an earlier app version.
                advance(correct: false, score: nil, now: now)
            default:
                return
            }
        }
        practice.readingPage = nil
        practice.token = UUID().uuidString
    }

    private mutating func finish(_ turn: WidgetTurn, correct: Bool?, score: Int? = nil, now: Date) {
        advance(correct: correct, score: score, now: now)
        feedback = WidgetFeedback(reviewId: turn.reviewId, prompt: turn.prompt, scheduled: turn.scheduled,
                                  sample: turn.sample, score: score, ungraded: correct == nil)
        practice.readingPage = nil
        practice.token = UUID().uuidString
    }

    private mutating func advance(correct: Bool?, score: Int?, now: Date) {
        guard let (card, scheduled) = currentCard() else { return }
        let allCorrect = practice.allCorrect && correct != false
        let viewedPart = practice.viewedPart == true || correct == nil
        var scores = practice.voiceScores ?? Array(repeating: nil, count: practice.partIndex)
        scores.append(score)
        if practice.partIndex + 1 < card.prompts.count {
            practice.activeId = card.reviewId
            practice.partIndex += 1
            practice.allCorrect = allCorrect
            practice.viewedPart = viewedPart
            practice.voiceScores = scores
            practice.phase = .recall
            return
        }
        var deferred = practice.deferredIds ?? []
        if scheduled {
            // A real miss merits another review. A partly revealed card cannot earn a successful review.
            if !allCorrect || !viewedPart {
                answers.append(PendingAnswer(reviewId: card.reviewId, correct: allCorrect,
                                             at: ReviewDeckStore.isoString(now), ownerId: deck?.ownerId,
                                             voiceScores: scores.contains { $0 != nil } ? scores : nil))
                deferred.remove(card.reviewId)
            } else {
                deferred.insert(card.reviewId)
            }
        }
        practice = WidgetPractice(lastCompletedId: card.reviewId, deferredIds: deferred)
    }
}
