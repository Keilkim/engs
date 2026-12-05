import Foundation

enum ReviewPhase: String, Codable { case recall, choice, compare, study }
enum ReviewAction: String { case forgot, remember, first, second, missed, matched, next, readPage }

struct WidgetTurn {
    let reviewId: String
    let token: String
    let prompt: ReviewPrompt
    let phase: ReviewPhase
    let correctFirst: Bool
    let scheduled: Bool
    let sample: Bool
    var readingPage = 0

    var options: [String] {
        guard let other = prompt.distractor else { return [] }
        return correctFirst ? [prompt.definition, other] : [other, prompt.definition]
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
    // A stable initial value also works for decks from the previous app version.
    var token = "initial"
}

struct WidgetReviewData: Codable {
    var deck: ReviewDeck?
    var answers: [PendingAnswer] = []
    var practice = WidgetPractice()

    func pending(for ownerId: String?) -> [PendingAnswer] {
        answers.filter { $0.ownerId == nil || $0.ownerId == ownerId }
    }

    private func currentCard() -> (card: ReviewCard, scheduled: Bool)? {
        guard let deck, deck.signedIn else { return nil }
        let answered = Set(pending(for: deck.ownerId).map(\.reviewId))
        if let card = deck.cards.first(where: { !answered.contains($0.reviewId) }) { return (card, true) }
        let pool = deck.cards + deck.practiceCards
        guard !pool.isEmpty else { return nil }
        let last = pool.firstIndex { $0.reviewId == practice.lastCompletedId }
        return (pool[((last ?? -1) + 1) % pool.count], false)
    }

    var turn: WidgetTurn? {
        guard let (card, scheduled) = currentCard() else { return nil }
        let parts = card.prompts
        let resumed = practice.activeId == card.reviewId && parts.indices.contains(practice.partIndex)
        return WidgetTurn(reviewId: card.reviewId, token: practice.token,
                          prompt: parts[resumed ? practice.partIndex : 0], phase: resumed ? practice.phase : .recall,
                          correctFirst: practice.correctFirst, scheduled: scheduled, sample: deck?.sample == true,
                          readingPage: practice.readingPage ?? 0)
    }

    mutating func replaceDeck(_ next: ReviewDeck) {
        let previous = turn
        let sameAccount = deck?.ownerId == next.ownerId && deck?.signedIn == true && next.signedIn
        if !sameAccount { practice = WidgetPractice() }
        deck = next
        let current = turn
        if previous?.reviewId != current?.reviewId || previous?.scheduled != current?.scheduled ||
            previous?.prompt.word != current?.prompt.word || previous?.prompt.definition != current?.prompt.definition ||
            (practice.phase == .choice && previous?.prompt.distractor != current?.prompt.distractor) {
            practice = WidgetPractice(lastCompletedId: practice.lastCompletedId)
        }
        practice.token = UUID().uuidString
    }

    mutating func apply(_ action: ReviewAction, reviewId: String, token: String, page: Int? = nil, now: Date = Date()) {
        guard let turn, turn.reviewId == reviewId, turn.token == token else { return }
        if action == .readPage {
            guard let page, page >= 0, page != turn.readingPage else { return }
            practice.readingPage = page
            practice.token = UUID().uuidString
            return
        }
        switch (turn.phase, action) {
        case (.recall, .remember):
            practice.activeId = reviewId
            practice.correctFirst = Bool.random()
            practice.phase = turn.options.isEmpty ? .compare : .choice
        case (.recall, .forgot), (.choice, .forgot):
            practice.activeId = reviewId
            practice.phase = .study
        case (.choice, .first), (.choice, .second):
            if (action == .first) == turn.correctFirst { advance(correct: true, now: now) }
            else { practice.phase = .study }
        case (.compare, .matched):
            advance(correct: true, now: now)
        case (.compare, .missed), (.study, .next):
            advance(correct: false, now: now)
        default:
            return
        }
        practice.readingPage = nil
        // A delayed double tap must also be harmless on a single-card repeating deck.
        practice.token = UUID().uuidString
    }

    private mutating func advance(correct: Bool, now: Date) {
        guard let (card, scheduled) = currentCard() else { return }
        let correct = practice.allCorrect && correct
        if practice.partIndex + 1 < card.prompts.count {
            practice.activeId = card.reviewId
            practice.partIndex += 1
            practice.allCorrect = correct
            practice.phase = .recall
            return
        }
        if scheduled {
            answers.append(PendingAnswer(reviewId: card.reviewId, correct: correct,
                                         at: ReviewDeckStore.isoString(now), ownerId: deck?.ownerId))
        }
        practice = WidgetPractice(lastCompletedId: card.reviewId)
    }
}
