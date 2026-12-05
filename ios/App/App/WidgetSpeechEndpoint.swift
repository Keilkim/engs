import Foundation

/// Tracks speech above the room's noise level between partial recognition results.
struct WidgetSpeechEndpoint {
    private var noiseFloor: Float?
    private var voicedDuration: TimeInterval = 0
    private var lastVoice: TimeInterval?
    private var clearVoiceDuration: TimeInterval = 0
    private var lastClearVoice: TimeInterval?
    var hasVoice: Bool { lastVoice != nil }

    // The manual Send button can appear before the turn's longer transcription endpoint.
    func remainingSendDelay(at now: TimeInterval) -> TimeInterval? {
        lastClearVoice.map { max(0, $0 + 0.5 - now) }
    }

    mutating func observe(decibels: Float, duration: TimeInterval, now: TimeInterval) {
        let floor = noiseFloor ?? decibels
        // Follow quiet intervals quickly and rises slowly so a spoken word stays above the floor.
        let adaptation = min(1, duration / (decibels < floor ? 0.12 : 2))
        noiseFloor = floor + Float(adaptation) * (decibels - floor)
        if decibels > max(-48, floor + 8) {
            clearVoiceDuration += duration
            if clearVoiceDuration >= 0.05 { lastClearVoice = now }
        } else {
            clearVoiceDuration = 0
        }
        if decibels > max(-58, floor + 7) {
            voicedDuration += duration
            if voicedDuration >= 0.05 { lastVoice = now }
        } else {
            voicedDuration = 0
        }
    }

    func shouldFinish(now: TimeInterval, startedAt: TimeInterval, lastTranscript: TimeInterval?) -> Bool {
        if now - startedAt >= 25 { return true }
        // Send closes input immediately. Give the speaker room to think mid-answer
        // when they haven't tapped it, even if recognition hasn't produced text yet.
        let lastSpeech = max(lastVoice ?? startedAt, lastTranscript ?? startedAt)
        let silenceLimit = hasVoice || lastTranscript != nil ? 3.5 : 8.0
        return now - lastSpeech >= silenceLimit
    }
}

/// Recognition and the Send tap can arrive in either order. Only delivery consumes both.
enum WidgetSpeechPhase {
    case idle, preparing, listening, finishing, readyToSend, sending
    enum Action { case none, closeInput, waitForFinal, holdFinal, deliverFinal }

    mutating func requestSend() -> Action {
        switch self {
        case .listening: self = .sending; return .closeInput
        case .finishing: self = .sending; return .waitForFinal
        case .readyToSend: self = .idle; return .deliverFinal
        default: return .none
        }
    }

    mutating func receiveFinal() -> Action {
        switch self {
        case .listening, .finishing: self = .readyToSend; return .holdFinal
        case .sending: self = .idle; return .deliverFinal
        default: return .none
        }
    }
}
