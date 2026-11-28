import Foundation

// Shared by the App target (ReviewWidgetPlugin writes) and ReviewWidgetExtension (reads, records answers).
// Both talk only through the App Group UserDefaults below. JSON shapes match docs/web-vs-app.md.

struct ReviewCard: Codable, Hashable {
    var reviewId: String
    var annotationId: String
    var word: String
    var lemma: String
    var definition: String
    var kind: String

    init(reviewId: String, annotationId: String, word: String, lemma: String, definition: String, kind: String) {
        self.reviewId = reviewId
        self.annotationId = annotationId
        self.word = word
        self.lemma = lemma
        self.definition = definition
        self.kind = kind
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        reviewId = c.lenientString(.reviewId)
        annotationId = c.lenientString(.annotationId)
        word = c.lenientString(.word)
        lemma = c.lenientString(.lemma)
        definition = c.lenientString(.definition)
        kind = c.lenientString(.kind)
    }

    /// "went → go" when the base form differs from the word as it appeared.
    var lemmaHint: String? {
        let base = lemma.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !base.isEmpty, base.lowercased() != word.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return nil }
        return "\(word) → \(base)"
    }
}

struct ReviewProgress: Codable, Hashable {
    var done: Int
    var target: Int

    init(done: Int, target: Int) {
        self.done = done
        self.target = target
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        done = max(0, c.lenientInt(.done))
        target = max(0, c.lenientInt(.target))
    }
}

struct ReviewDeck: Codable, Hashable {
    var cards: [ReviewCard]
    var progress: ReviewProgress
    /// All of today's due cards when the deck was written (the badge's number); the deck may hold
    /// fewer. Nil for a deck written before the app sent it: the deck's own cards are counted then.
    var dueCount: Int?
    /// False when the app wrote this deck on sign-out (no cards because no account, not because done).
    var signedIn: Bool
    var updatedAt: String

    init(cards: [ReviewCard], progress: ReviewProgress, dueCount: Int?, signedIn: Bool, updatedAt: String) {
        self.cards = cards
        self.progress = progress
        self.dueCount = dueCount
        self.signedIn = signedIn
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let all = (try? c.decode([ReviewCard].self, forKey: .cards)) ?? []
        cards = all.filter { !$0.reviewId.isEmpty && !$0.word.isEmpty }
        progress = (try? c.decode(ReviewProgress.self, forKey: .progress)) ?? ReviewProgress(done: 0, target: 0)
        dueCount = c.lenientOptionalInt(.dueCount).map { max(0, $0) }
        signedIn = (try? c.decode(Bool.self, forKey: .signedIn)) ?? true
        updatedAt = c.lenientString(.updatedAt)
    }
}

struct PendingAnswer: Codable, Hashable {
    var reviewId: String
    var correct: Bool
    /// ISO 8601 time the answer was given on the widget.
    var at: String
}

private struct PendingAnswers: Codable {
    var answers: [PendingAnswer]
}

enum ReviewDeckStore {
    static let appGroup = "group.app.orangedust.engs"
    static let deckKey = "deck"
    static let pendingKey = "pendingAnswers"
    /// Native-only bookkeeping (not part of the JS contract).
    static let deckWrittenAtKey = "deckWrittenAt"
    static let revealedKey = "revealedReviewId"

    static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }

    // MARK: deck

    static func loadDeck() -> ReviewDeck? {
        guard let data = defaults?.data(forKey: deckKey) else { return nil }
        return try? JSONDecoder().decode(ReviewDeck.self, from: data)
    }

    static func saveDeck(_ deck: ReviewDeck) throws {
        let data = try JSONEncoder().encode(deck)
        defaults?.set(data, forKey: deckKey)
        defaults?.set(Date().timeIntervalSince1970, forKey: deckWrittenAtKey)
    }

    static var deckWrittenAt: Date? {
        guard let t = defaults?.object(forKey: deckWrittenAtKey) as? Double else { return nil }
        return Date(timeIntervalSince1970: t)
    }

    // MARK: pending answers

    static func loadPendingAnswers() -> [PendingAnswer] {
        guard let data = defaults?.data(forKey: pendingKey),
              let wrapper = try? JSONDecoder().decode(PendingAnswers.self, from: data) else { return [] }
        return wrapper.answers
    }

    private static func savePendingAnswers(_ answers: [PendingAnswer]) {
        guard let data = try? JSONEncoder().encode(PendingAnswers(answers: answers)) else { return }
        defaults?.set(data, forKey: pendingKey)
    }

    /// Records one answer. A second tap on the same card is ignored so a card is never graded twice.
    static func appendAnswer(reviewId: String, correct: Bool, at date: Date = Date()) {
        var answers = loadPendingAnswers()
        guard !answers.contains(where: { $0.reviewId == reviewId }) else { return }
        answers.append(PendingAnswer(reviewId: reviewId, correct: correct, at: isoString(date)))
        savePendingAnswers(answers)
    }

    static func clearPendingAnswers(reviewIds: Set<String>) {
        let remaining = loadPendingAnswers().filter { !reviewIds.contains($0.reviewId) }
        savePendingAnswers(remaining)
    }

    // MARK: reveal state (widget only)

    static var revealedReviewId: String? {
        get { defaults?.string(forKey: revealedKey) }
        set { defaults?.set(newValue, forKey: revealedKey) }
    }

    // MARK: dates

    static func isoString(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: date)
    }

    static func parseISO(_ string: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: string) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: string)
    }
}

extension KeyedDecodingContainer {
    func lenientString(_ key: Key) -> String {
        if let s = try? decode(String.self, forKey: key) { return s }
        if let i = try? decode(Int.self, forKey: key) { return String(i) }
        if let d = try? decode(Double.self, forKey: key) { return String(d) }
        return ""
    }

    func lenientInt(_ key: Key) -> Int {
        lenientOptionalInt(key) ?? 0
    }

    /// Nil when the key is missing, null or not a number.
    func lenientOptionalInt(_ key: Key) -> Int? {
        if let i = try? decode(Int.self, forKey: key) { return i }
        if let d = try? decode(Double.self, forKey: key), d.isFinite { return Int(d) }
        if let s = try? decode(String.self, forKey: key), let i = Int(s) { return i }
        return nil
    }
}
