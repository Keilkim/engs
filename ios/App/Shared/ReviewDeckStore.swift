import Foundation

// Shared by the App target (ReviewWidgetPlugin writes) and ReviewWidgetExtension (reads, records answers).
// Both targets use the same coordinated file in the App Group.

struct ReviewPrompt: Codable, Equatable {
    var word: String
    var lemma: String?
    var definition: String
    var distractor: String?

    func matchesSpokenDefinition(_ answer: String) -> Bool {
        let reference = definition.trimmingCharacters(in: .whitespacesAndNewlines)
        let spoken = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard reference.rangeOfCharacter(from: .alphanumerics) != nil else { return false }
        if spoken == reference { return true }
        // Korean dictation regularly adds a sentence-ending period to a dictionary entry.
        guard let last = reference.unicodeScalars.last, (0xAC00...0xD7A3).contains(last.value) else { return false }
        return spoken == reference + "."
    }
}

struct ReviewCard: Codable {
    var reviewId: String
    var annotationId: String
    var word: String
    var lemma: String
    var definition: String
    var kind: String
    var distractor: String?
    var parts: [ReviewPrompt]?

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
        distractor = try c.decodeIfPresent(String.self, forKey: .distractor)
        parts = try c.decodeIfPresent([ReviewPrompt].self, forKey: .parts)
    }

    var prompts: [ReviewPrompt] {
        if let parts, !parts.isEmpty { return parts }
        return [ReviewPrompt(word: word, lemma: lemma, definition: definition, distractor: distractor)]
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

struct ReviewDeck: Codable {
    var cards: [ReviewCard]
    var practiceCards: [ReviewCard]
    var ownerId: String?
    var sample: Bool
    var progress: ReviewProgress
    /// All of today's due cards when the deck was written (the badge's number); the deck may hold
    /// fewer. Nil for a deck written before the app sent it: the deck's own cards are counted then.
    var dueCount: Int?
    /// False when the app wrote this deck on sign-out (no cards because no account, not because done).
    var signedIn: Bool
    var updatedAt: String

    init(cards: [ReviewCard], practiceCards: [ReviewCard] = [], ownerId: String? = nil, sample: Bool = false,
         progress: ReviewProgress, dueCount: Int?, signedIn: Bool, updatedAt: String) {
        self.cards = cards
        self.practiceCards = practiceCards
        self.ownerId = ownerId
        self.sample = sample
        self.progress = progress
        self.dueCount = dueCount
        self.signedIn = signedIn
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let all = (try? c.decode([ReviewCard].self, forKey: .cards)) ?? []
        cards = all.filter { !$0.reviewId.isEmpty && !$0.word.isEmpty }
        practiceCards = (try c.decodeIfPresent([ReviewCard].self, forKey: .practiceCards) ?? [])
            .filter { !$0.reviewId.isEmpty && !$0.word.isEmpty }
        ownerId = try c.decodeIfPresent(String.self, forKey: .ownerId)
        sample = try c.decodeIfPresent(Bool.self, forKey: .sample) ?? false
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
    var ownerId: String?
    // One slot per phrase. Recall misses and card-only practice have no AI score.
    var voiceScores: [Int?]?
}

private struct PendingAnswers: Codable {
    var answers: [PendingAnswer]
}

enum ReviewDeckStore {
    static let appGroup = "group.app.orangedust.engs"
    private static var file: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("widget-review.json")
    }

    private static func read(_ file: URL) throws -> WidgetReviewData {
        if FileManager.default.fileExists(atPath: file.path) {
            return try JSONDecoder().decode(WidgetReviewData.self, from: Data(contentsOf: file))
        }
        // Upgrade in place, including answers still waiting for the next app launch.
        let old = UserDefaults(suiteName: appGroup)
        let deck = old?.data(forKey: "deck").flatMap { try? JSONDecoder().decode(ReviewDeck.self, from: $0) }
        let pending = old?.data(forKey: "pendingAnswers").flatMap { try? JSONDecoder().decode(PendingAnswers.self, from: $0) }
        return WidgetReviewData(deck: deck, answers: pending?.answers ?? [])
    }

    static func load() -> WidgetReviewData {
        // Writes are atomic; readers see a complete revision.
        guard let file else { return WidgetReviewData() }
        return (try? read(file)) ?? WidgetReviewData()
    }

    // A widget tap and an app refresh can run in different processes. Commit the
    // card position and pending answers together, under the same coordinated write.
    static func update(_ edit: (inout WidgetReviewData) -> Void) throws {
        guard let file else { throw CocoaError(.fileNoSuchFile) }
        var coordinationError: NSError?
        var outcome: Result<Void, Error>?
        NSFileCoordinator().coordinate(writingItemAt: file, options: [], error: &coordinationError) { url in
            outcome = Result {
                let migrating = !FileManager.default.fileExists(atPath: url.path)
                var data = try read(url)
                edit(&data)
                try JSONEncoder().encode(data).write(to: url, options: .atomic)
                if migrating {
                    let old = UserDefaults(suiteName: appGroup)
                    for key in ["deck", "pendingAnswers", "deckWrittenAt", "revealedReviewId"] {
                        old?.removeObject(forKey: key)
                    }
                }
            }
        }
        if let error = coordinationError { throw error }
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        try outcome.get()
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
