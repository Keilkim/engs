import Foundation
import Security
import WidgetKit

/// A foreground, signed-in web session can issue a short-lived, grading-only credential.
/// Audio and the user's Supabase access/refresh tokens never cross this bridge.
@MainActor
final class WidgetVoiceGrader {
    static let shared = WidgetVoiceGrader()
    var requestDidChange: (() -> Void)?

    private struct Issuance {
        let id: UUID
        let owner: String
        var waiter: CheckedContinuation<Void, Error>?
    }
    private struct GradeJob {
        let id: UUID
        let owner: String
        let turn: WidgetTurn
        let task: Task<Int, Error>
    }
    private struct Failure: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }

    private var issuing: Issuance?
    private var timeout: Task<Void, Never>?
    private var activeGrade: GradeJob?
    private let http: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 25
        config.timeoutIntervalForResource = 30
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()
    private let endpoint: URL? = {
        guard let path = Bundle.main.url(forResource: "capacitor.config", withExtension: "json"),
              let data = try? Data(contentsOf: path),
              let config = try? JSONDecoder().decode(AppConfig.self, from: data),
              let site = URL(string: config.server.url), site.scheme == "https", site.host != nil else { return nil }
        return URL(string: "/api/gemini", relativeTo: site)?.absoluteURL
    }()
    private struct AppConfig: Decodable {
        struct Server: Decodable { let url: String }
        let server: Server
    }

    private func eligible(_ owner: String) -> Bool {
        let deck = ReviewDeckStore.load().deck
        return deck?.signedIn == true && deck?.ownerId == owner && VoiceCaptureStatus.enabledOwner == owner
    }

    func hasCredential(for ownerID: String) -> Bool {
        guard eligible(ownerID), let credential = VoiceCredential.read(), credential.owner == ownerID else { return false }
        return credential.expiresAt.timeIntervalSinceNow > 45
    }

    func prepare(ownerID: String) async throws {
        try Task.checkCancellation()
        guard eligible(ownerID) else { throw accountChanged }
        if LocalWidgetVoiceGrade.isAvailable {
            // Foreground may prefetch a fallback, but local setup also completes offline.
            requestDidChange?()
            return
        }
        if hasCredential(for: ownerID) { return }
        let id = UUID()
        try await withTaskCancellationHandler(operation: {
            try Task.checkCancellation()
            try await withCheckedThrowingContinuation { continuation in
                clearIssuance(.failure(CancellationError()))
                beginIssuance(ownerID, id: id, waiter: continuation)
                requestDidChange?()
            }
        }, onCancel: {
            Task { @MainActor in
                if self.issuing?.id == id { self.clearIssuance(.failure(CancellationError())) }
            }
        })
    }

    private func beginIssuance(_ owner: String, id: UUID, waiter: CheckedContinuation<Void, Error>? = nil) {
        issuing = Issuance(id: id, owner: owner, waiter: waiter)
        timeout = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { return }
            guard let self, self.issuing?.id == id else { return }
            self.clearIssuance(.failure(Failure("채점 연결 시간이 지났어요. 로그인과 인터넷 연결을 확인해 주세요.")))
        }
    }

    private func clearIssuance(_ result: Result<Void, Error>) {
        let waiter = issuing?.waiter
        issuing = nil
        timeout?.cancel()
        timeout = nil
        waiter?.resume(with: result)
    }

    // No transcripts or credentials are returned to the web here. An ID binds the reply to this attempt.
    func sessionRequest(for userID: String?) -> [String: Any] {
        validatePending()
        guard let owner = userID, eligible(owner) else { return [:] }
        if let issuing { return issuing.owner == owner ? ["id": issuing.id.uuidString] : [:] }
        if let credential = VoiceCredential.read(), credential.usable(by: owner), credential.renewAfter > Date() {
            return ["renewAfter": credential.renewAfter.timeIntervalSince1970 * 1000]
        }
        let id = UUID()
        beginIssuance(owner, id: id)
        return ["id": id.uuidString]
    }

    func finishSession(id: String?, userID: String?, token: String?, expiresAt: String?, error: String?) {
        validatePending()
        guard let issued = issuing, issued.id.uuidString == id, issued.owner == userID else { return }
        guard error == nil, let token, token.hasPrefix("odw1."), token.utf8.count < 16_384,
              let expiry = expiresAt.flatMap(ReviewDeckStore.parseISO), expiry > Date().addingTimeInterval(45) else {
            let message = error == "login" ? "앱에서 로그인한 뒤 다시 연결해 주세요." : "음성 채점에 연결할 수 없어요. 잠시 후 다시 시도해 주세요."
            clearIssuance(.failure(Failure(message)))
            return
        }
        let credential = VoiceCredential(owner: issued.owner, token: token, expiresAt: expiry,
            renewAfter: Date().addingTimeInterval(max(30, expiry.timeIntervalSinceNow - 75)))
        guard credential.save() else {
            clearIssuance(.failure(Failure("이 기기에 채점 권한을 저장할 수 없어요.")))
            return
        }
        VoiceCaptureStatus.credentialExpiry = expiry
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
        clearIssuance(.success(()))
    }

    func revokeConsent(for ownerID: String) {
        if VoiceCaptureStatus.enabledOwner == ownerID {
            VoiceCaptureStatus.enabledOwner = nil
            VoiceCaptureStatus.credentialExpiry = nil
        }
        if VoiceCredential.read()?.owner == ownerID { removeCredential() }
        if issuing?.owner == ownerID { clearIssuance(.failure(accountChanged)) }
        if activeGrade?.owner == ownerID { activeGrade?.task.cancel(); activeGrade = nil }
        requestDidChange?()
    }

    // Called after a deck/account change, including sign-out while the recorder is running.
    func validatePending() {
        if let owner = VoiceCaptureStatus.enabledOwner, !eligible(owner) {
            revokeConsent(for: owner)
        }
        if let credential = VoiceCredential.read(), !eligible(credential.owner) { removeCredential() }
        if let issuing, !eligible(issuing.owner) { clearIssuance(.failure(accountChanged)) }
        if let job = activeGrade, !isCurrent(job.turn, owner: job.owner) { job.task.cancel(); activeGrade = nil }
    }

    func grade(turn: WidgetTurn, ownerID: String, transcript: String) async throws -> Int {
        try Task.checkCancellation()
        guard isCurrent(turn, owner: ownerID) else { throw accountChanged }
        let answer = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !answer.isEmpty else { throw Failure("말소리를 듣지 못했어요. 다시 말해 주세요.") }
        activeGrade?.task.cancel()
        let id = UUID()
        let scoring = Task {
            try Task.checkCancellation()
            guard isCurrent(turn, owner: ownerID) else { throw accountChanged }
            var missingCredential = sessionExpired
            if LocalWidgetVoiceGrade.isAvailable {
                do {
                    let score = try await LocalWidgetVoiceGrade.score(turn: turn, transcript: answer)
                    guard (0...10).contains(score) else { throw Failure("채점 결과 범위를 확인할 수 없어요.") }
                    return score
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    try Task.checkCancellation()
                    guard isCurrent(turn, owner: ownerID) else { throw accountChanged }
                    missingCredential = Failure("기기 채점을 마치지 못했어요. 잠시 후 다시 시도해 주세요.")
                }
            }
            guard let credential = VoiceCredential.read(), credential.usable(by: ownerID) else { throw missingCredential }
            return try await cloudScore(turn: turn, owner: ownerID, answer: answer, credential: credential)
        }
        activeGrade = GradeJob(id: id, owner: ownerID, turn: turn, task: scoring)
        defer { if activeGrade?.id == id { activeGrade = nil } }
        let score = try await withTaskCancellationHandler(operation: { try await scoring.value }, onCancel: { scoring.cancel() })
        try Task.checkCancellation()
        guard activeGrade?.id == id, isCurrent(turn, owner: ownerID) else { throw accountChanged }
        return score
    }

    private func cloudScore(turn: WidgetTurn, owner: String, answer: String, credential: VoiceCredential) async throws -> Int {
        try Task.checkCancellation()
        guard isCurrent(turn, owner: owner) else { throw accountChanged }
        guard let endpoint else { throw Failure("채점 서버 주소를 확인할 수 없어요.") }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("Bearer " + credential.token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["task": "widget-review-score", "question": turn.prompt.word,
            "expectedMeaning": turn.prompt.definition, "transcript": answer])
        let result: (Data, URLResponse)
        do {
            result = try await http.data(for: request)
        } catch {
            try Task.checkCancellation()
            throw Failure("채점 서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.")
        }
        try Task.checkCancellation()
        guard isCurrent(turn, owner: owner) else { throw accountChanged }
        guard let response = result.1 as? HTTPURLResponse else { throw Failure("채점 응답을 확인할 수 없어요.") }
        if response.statusCode == 401 {
            if VoiceCredential.read()?.token == credential.token { removeCredential(); requestDidChange?() }
            throw sessionExpired
        }
        if response.statusCode == 429 && response.value(forHTTPHeaderField: "X-Gemini-Upstream") != "1" {
            throw Failure("오늘의 AI 이용 한도에 도달했어요.")
        }
        struct Score: Decodable { let score: Int }
        guard response.statusCode == 200, let score = try? JSONDecoder().decode(Score.self, from: result.0).score,
              (0...10).contains(score) else { throw Failure("AI 채점 결과를 받을 수 없어요. 다시 시도해 주세요.") }
        return score
    }

    private var sessionExpired: Failure { Failure("채점 연결이 만료됐어요. 앱을 열어 다시 연결해 주세요.") }
    private var accountChanged: Failure { Failure("계정이나 카드가 바뀌었어요. 위젯에서 다시 시작해 주세요.") }

    private func removeCredential() {
        VoiceCredential.remove()
        VoiceCaptureStatus.credentialExpiry = nil
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
    }

    private func isCurrent(_ turn: WidgetTurn, owner: String) -> Bool {
        let data = ReviewDeckStore.load()
        guard data.deck?.signedIn == true, data.deck?.ownerId == owner, VoiceCaptureStatus.enabledOwner == owner,
              let current = data.turn else { return false }
        return current.phase == .recall && current.reviewId == turn.reviewId && current.token == turn.token &&
            current.prompt.word == turn.prompt.word && current.prompt.definition == turn.prompt.definition
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private struct VoiceCredential: Codable {
    let owner: String
    let token: String
    let expiresAt: Date
    let renewAfter: Date

    func usable(by user: String) -> Bool { owner == user && expiresAt > Date() }
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.orangedust.engs.widget-voice",
         kSecAttrAccount as String: "grading-session"]
    }

    static func read() -> Self? {
        var query = Self.query
        query[kSecReturnData as String] = true
        var data: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &data) == errSecSuccess, let bytes = data as? Data else { return nil }
        return try? JSONDecoder().decode(Self.self, from: bytes)
    }

    func save() -> Bool {
        guard let data = try? JSONEncoder().encode(self) else { return false }
        let values: [String: Any] = [kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(Self.query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            return SecItemAdd(Self.query.merging(values) { _, value in value } as CFDictionary, nil) == errSecSuccess
        }
        return status == errSecSuccess
    }

    static func remove() { SecItemDelete(query as CFDictionary) }
}
