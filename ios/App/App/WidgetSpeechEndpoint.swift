import Foundation

/// Tracks speech above the room's noise level between partial recognition results.
struct WidgetSpeechEndpoint {
    private var noiseFloor: Float?
    private var voicedDuration: TimeInterval = 0
    private var lastVoice: TimeInterval?

    mutating func observe(decibels: Float, duration: TimeInterval, now: TimeInterval) {
        let floor = noiseFloor ?? decibels
        // Follow quiet intervals quickly and rises slowly so a spoken word stays above the floor.
        let adaptation = min(1, duration / (decibels < floor ? 0.12 : 2))
        noiseFloor = floor + Float(adaptation) * (decibels - floor)
        if decibels > max(-58, floor + 7) {
            voicedDuration += duration
            if voicedDuration >= 0.05 { lastVoice = now }
        } else {
            voicedDuration = 0
        }
    }

    func shouldFinish(now: TimeInterval, startedAt: TimeInterval, lastTranscript: TimeInterval?) -> Bool {
        if now - startedAt >= 25 { return true }
        if let lastTranscript {
            return now - max(lastVoice ?? lastTranscript, lastTranscript) >= 1.2
        }
        // A short answer may produce its first transcript only after endAudio().
        if let lastVoice { return now - lastVoice >= 1.8 }
        return now - startedAt >= 8
    }
}
