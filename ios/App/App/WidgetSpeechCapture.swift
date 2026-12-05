import Accelerate
import AVFAudio
import Combine
import Speech
import UIKit

/// Captures one spoken meaning. Only the recognized text leaves this component.
@MainActor
final class WidgetSpeechCapture: ObservableObject {
    typealias Phase = WidgetSpeechPhase

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var levels = Array(repeating: CGFloat.zero, count: 15)
    @Published private(set) var transcript = ""
    @Published private(set) var speechDetected = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var needsSettings = false

    private var attempt: UUID?
    private var onFinal: ((String) -> Void)?
    private var preparation: Task<Void, Never>?
    private var recording: SpeechRecording?
    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []
    private var startedAt: TimeInterval = 0
    private var lastTranscriptAt: TimeInterval?
    private var draftDeadline: Date?

    static var hasPermissions: Bool {
        let mic: Bool
        if #available(iOS 17.0, *) {
            mic = AVAudioApplication.shared.recordPermission == .granted
        } else {
            mic = AVAudioSession.sharedInstance().recordPermission == .granted
        }
        return mic && SFSpeechRecognizer.authorizationStatus() == .authorized
    }

    static func requestPermissions() async -> Bool {
        guard await microphonePermission() else { return false }
        return await speechPermission() == .authorized
    }

    static var koreanRecognizer: SFSpeechRecognizer? {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ko-KR")),
              recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else { return nil }
        return recognizer
    }

    static let recognitionUnavailable = "이 기기에서 한국어 음성 인식을 사용할 수 없어요. 카드보기로 연습할 수 있어요."

    func start(allowBackground: Bool = false, onFinal: @escaping (String) -> Void) {
        guard phase == .idle else { return }
        let id = UUID()
        attempt = id
        self.onFinal = onFinal
        transcript = ""
        speechDetected = false
        errorMessage = nil
        needsSettings = false
        phase = .preparing
        if allowBackground {
            guard Self.hasPermissions else {
                fail("앱에서 마이크와 음성 인식을 먼저 허용해 주세요.", settings: true)
                return
            }
            preparation = Task { await beginListening(id, allowBackground: true) }
            return
        }

        preparation = Task { [weak self] in
            let microphoneAllowed = await Self.microphonePermission()
            guard let self, self.attempt == id else { return }
            guard microphoneAllowed else {
                self.fail("설정에서 Orange Dust의 마이크를 허용해 주세요.", settings: true)
                return
            }

            let status = await Self.speechPermission()
            guard self.attempt == id else { return }
            guard status == .authorized else {
                if status == .denied {
                    self.fail("설정에서 Orange Dust의 음성 인식을 허용해 주세요.", settings: true)
                } else {
                    self.fail("이 기기에서는 음성 인식을 사용할 수 없어요.")
                }
                return
            }
            await self.beginListening(id, allowBackground: false)
        }
    }

    func send() {
        guard !expireDraftIfNeeded() else { return }
        switch phase.requestSend() {
        case .closeInput: finishInput()
        case .deliverFinal: deliver()
        default: break
        }
    }

    @discardableResult
    func expireDraftIfNeeded() -> Bool {
        guard phase == .readyToSend, let draftDeadline, draftDeadline <= Date() else { return false }
        fail("음성을 보내는 시간이 지났어요. 다시 말해 주세요.")
        return true
    }

    private func finishInput() {
        zeroLevels()
        timer?.invalidate()
        recording?.finishInput()
        // A recognizer can stall after endAudio. Never grade a partial result on timeout.
        guard let id = attempt else { return }
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.attempt == id, self.phase == .finishing || self.phase == .sending else { return }
                self.fail(self.transcript.isEmpty ? "말소리를 듣지 못했어요. 다시 말해 주세요." : "음성 인식을 마치지 못했어요. 다시 말해 주세요.")
            }
        }
    }

    func cancel() {
        reset()
        transcript = ""
        errorMessage = nil
        needsSettings = false
    }

    static func prepareKoreanRecognition() async -> Bool {
        if #available(iOS 26, *), await KoreanSpeechTranscription.installedModule() != nil { return true }
        return koreanRecognizer != nil
    }

    private func beginListening(_ id: UUID, allowBackground: Bool) async {
        var live: SpeechStream?
        if #available(iOS 26, *), let module = await KoreanSpeechTranscription.installedModule() {
            live = await KoreanSpeechTranscription.prepare(module)
        }
        guard attempt == id, !Task.isCancelled else { return }
        let recognizer = Self.koreanRecognizer
        guard live != nil || recognizer != nil else { fail(Self.recognitionUnavailable); return }
        let audio = SpeechRecording(recognizer: recognizer, stream: live, allowBackground: allowBackground)
        recording = audio
        do {
            try audio.start { [weak self] text, final, failed in
                Task { @MainActor in
                    guard let self, self.attempt == id, self.phase == .listening || self.phase == .finishing || self.phase == .sending else { return }
                    if !text.isEmpty, self.transcript != text {
                        self.transcript = text
                        if !self.speechDetected { self.speechDetected = true }
                        self.lastTranscriptAt = ProcessInfo.processInfo.systemUptime
                    }
                    if final && !text.isEmpty && !failed {
                        switch self.phase.receiveFinal() {
                        case .deliverFinal: self.deliver()
                        case .holdFinal:
                            self.closeInput()
                            self.draftDeadline = Date().addingTimeInterval(VoiceCaptureStatus.draftLifetime)
                            self.timer = Timer.scheduledTimer(withTimeInterval: VoiceCaptureStatus.draftLifetime, repeats: false) { [weak self] _ in
                                Task { @MainActor in
                                    guard self?.attempt == id else { return }
                                    self?.expireDraftIfNeeded()
                                }
                            }
                        default: break
                        }
                    } else if failed || final {
                        self.fail("말소리를 정확히 듣지 못했어요. 다시 말해 주세요.")
                    }
                }
            }
        } catch {
            let reason = error as NSError
            if reason.domain == NSOSStatusErrorDomain,
               [AVAudioSession.ErrorCode.cannotInterruptOthers, .insufficientPriority].contains(where: { $0.rawValue == reason.code }) {
                fail("지금은 마이크를 사용할 수 없어요. 통화나 다른 녹음을 마친 뒤 마이크를 다시 눌러 주세요.")
            } else {
                fail("녹음을 시작하지 못했어요. 마이크를 다시 눌러 주세요.")
            }
            return
        }

        startedAt = ProcessInfo.processInfo.systemUptime
        lastTranscriptAt = nil
        phase = .listening
        timer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.attempt == id, self.phase == .listening else { return }
                self.updateLevels()
            }
        }
        let center = NotificationCenter.default
        let interrupted = center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let value = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  value == AVAudioSession.InterruptionType.began.rawValue else { return }
            Task { @MainActor in
                guard let self, self.attempt == id, self.phase != .readyToSend else { return }
                self.fail("녹음이 중단됐어요. 다시 말해 주세요.")
            }
        }
        observers = [interrupted]
        if !allowBackground {
            observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.attempt == id else { return }
                    self.cancel()
                }
            })
        }
    }

    private func updateLevels() {
        guard let sample = recording?.input.activity else { return }
        levels = Array(levels.dropFirst()) + [sample.level]
        if sample.endpoint.hasVoice && !speechDetected { speechDetected = true }
        let now = ProcessInfo.processInfo.systemUptime
        if sample.endpoint.shouldFinish(now: now, startedAt: startedAt, lastTranscript: lastTranscriptAt) {
            phase = .finishing
            finishInput()
        }
    }

    private func zeroLevels() {
        levels = Array(repeating: 0, count: levels.count)
    }

    private func closeInput() {
        timer?.invalidate()
        timer = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        recording?.close()
        recording = nil
        zeroLevels()
    }

    private func deliver() {
        let finished = onFinal
        let text = transcript
        reset()
        finished?(text)
    }

    private func reset() {
        attempt = nil
        preparation?.cancel()
        preparation = nil
        onFinal = nil
        draftDeadline = nil
        closeInput()
        speechDetected = false
        phase = .idle
    }

    private func fail(_ message: String, settings: Bool = false) {
        reset()
        transcript = ""
        errorMessage = message
        needsSettings = settings
    }

    private static func microphonePermission() async -> Bool {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return true
            case .denied: return false
            default: return await AVAudioApplication.requestRecordPermission()
            }
        } else {
            let session = AVAudioSession.sharedInstance()
            switch session.recordPermission {
            case .granted: return true
            case .denied: return false
            default:
                return await withCheckedContinuation { continuation in
                    session.requestRecordPermission { continuation.resume(returning: $0) }
                }
            }
        }
    }

    private static func speechPermission() async -> SFSpeechRecognizerAuthorizationStatus {
        let status = SFSpeechRecognizer.authorizationStatus()
        guard status == .notDetermined else { return status }
        return await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
    }

    deinit {
        timer?.invalidate()
        observers.forEach(NotificationCenter.default.removeObserver)
        recording?.close()
    }
}

/// The audio tap and main thread share the request and meter. Ending input waits for any in-flight append.
private final class SpeechInput {
    let request = SFSpeechAudioBufferRecognitionRequest()
    var stream: SpeechStream?

    init(stream: SpeechStream?) { self.stream = stream }
    private let lock = NSLock()
    private var ended = false
    private var level: CGFloat = 0
    private var endpoint = WidgetSpeechEndpoint()

    var activity: (level: CGFloat, endpoint: WidgetSpeechEndpoint) {
        lock.lock()
        defer { lock.unlock() }
        return (level, endpoint)
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard !ended else { return }
        if let stream { stream.append(buffer) } else { request.append(buffer) }
        guard buffer.frameLength > 0, let samples = buffer.floatChannelData else { level = 0; return }
        let count = vDSP_Length(buffer.frameLength)
        let channels = Int(buffer.format.channelCount)
        var rms: Float = 0
        if buffer.format.isInterleaved {
            vDSP_rmsqv(samples[0], 1, &rms, count * vDSP_Length(channels))
        } else {
            for channel in 0..<channels {
                var channelRMS: Float = 0
                vDSP_rmsqv(samples[channel], 1, &channelRMS, count)
                rms = max(rms, channelRMS)
            }
        }
        let decibels = 20 * log10f(max(rms, 0.00001))
        endpoint.observe(decibels: decibels, duration: Double(buffer.frameLength) / buffer.format.sampleRate,
                         now: ProcessInfo.processInfo.systemUptime)
        level = CGFloat(min(1, max(0, (decibels + 55) / 50)))
    }

    func end() {
        lock.lock()
        defer { lock.unlock() }
        guard !ended else { return }
        ended = true
        level = 0
        if let stream { stream.finishInput() } else { request.endAudio() }
    }
}

/// Audio callbacks can run on a real-time thread and must not inherit the UI's main-actor isolation.
private final class SpeechRecording {
    let input: SpeechInput
    private let engine = AVAudioEngine()
    private let recognizer: SFSpeechRecognizer?
    private let settings: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)
    private var task: SFSpeechRecognitionTask?
    private var hasTap = false
    private var active = false
    private var previousAudioSettings: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?

    init(recognizer: SFSpeechRecognizer?, stream: SpeechStream?, allowBackground: Bool) {
        input = SpeechInput(stream: stream)
        self.recognizer = recognizer
        // A widget recording starts in the background, where iOS can deny requests to interrupt other audio.
        settings = allowBackground ? (.playAndRecord, .default, [.mixWithOthers]) : (.record, .measurement, [])
    }

    func start(result: @escaping (String, Bool, Bool) -> Void) throws {
        let session = AVAudioSession.sharedInstance()
        let previous = (session.category, session.mode, session.categoryOptions)
        try session.setCategory(settings.category, mode: settings.mode, options: settings.options)
        previousAudioSettings = previous
        try session.setActive(true)
        active = true
        let node = engine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { throw CocoaError(.featureUnsupported) }
        let input = self.input
        input.request.requiresOnDeviceRecognition = true
        input.request.shouldReportPartialResults = true
        input.request.taskHint = .dictation
        if let stream = input.stream {
            do { try stream.start(format: format, result: result) }
            catch {
                guard recognizer != nil else { throw error }
                stream.cancel()
                input.stream = nil
            }
        }
        node.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in input.append(buffer) }
        hasTap = true
        engine.prepare()
        try engine.start()
        guard input.stream == nil else { return }
        task = recognizer?.recognitionTask(with: input.request) { recognition, error in
            let text = recognition?.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            result(text, recognition?.isFinal == true, error != nil)
        }
    }

    func finishInput() {
        if engine.isRunning { engine.stop() }
        if hasTap {
            engine.inputNode.removeTap(onBus: 0)
            hasTap = false
        }
        input.end()
        let session = AVAudioSession.sharedInstance()
        if active {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            active = false
        }
        if let previous = previousAudioSettings, session.category == settings.category, session.mode == settings.mode,
           session.categoryOptions == settings.options {
            try? session.setCategory(previous.0, mode: previous.1, options: previous.2)
        }
        previousAudioSettings = nil
    }

    func close() {
        finishInput()
        task?.cancel()
        task = nil
        input.stream?.cancel()
    }
}

private protocol SpeechStream: AnyObject {
    func start(format: AVAudioFormat, result: @escaping (String, Bool, Bool) -> Void) throws
    func append(_ buffer: AVAudioPCMBuffer)
    func finishInput()
    func cancel()
}

@available(iOS 26, *)
private final class KoreanSpeechTranscription: SpeechStream {
    @MainActor private static var download: Task<Void, Never>?

    @MainActor static func installedModule() async -> SpeechTranscriber? {
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "ko-KR")) else { return nil }
        let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        if await SpeechTranscriber.installedLocales.contains(locale) { return module }
        switch await AssetInventory.status(forModules: [module]) {
        case .installed: return module
        case .supported, .downloading:
            if download == nil {
                download = Task {
                    defer { download = nil }
                    do {
                        if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                            try await request.downloadAndInstall()
                        }
                    } catch { /* Use the installed legacy recognizer until the asset is ready. */ }
                }
            }
            return nil
        default: return nil
        }
    }

    static func prepare(_ module: SpeechTranscriber) async -> KoreanSpeechTranscription? {
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else { return nil }
        let session = KoreanSpeechTranscription(module: module, format: format)
        do { try await session.analyzer.prepareToAnalyze(in: format); return session }
        catch { return nil }
    }

    private let module: SpeechTranscriber
    private let analyzer: SpeechAnalyzer
    private let format: AVAudioFormat
    private var converter: AVAudioConverter?
    private let channel = AsyncThrowingStream<AnalyzerInput, Error>.makeStream()
    private var analysis: Task<Void, Never>?
    private var results: Task<Void, Never>?

    private init(module: SpeechTranscriber, format: AVAudioFormat) {
        self.module = module
        self.analyzer = SpeechAnalyzer(modules: [module])
        self.format = format
    }

    func start(format source: AVAudioFormat, result: @escaping (String, Bool, Bool) -> Void) throws {
        guard let converter = AVAudioConverter(from: source, to: format) else { throw CocoaError(.featureUnsupported) }
        self.converter = converter
        results = Task { [module] in
            var committed = ""
            do {
                for try await segment in module.results {
                    let words = String(segment.text.characters)
                    let combined = [committed, words].filter { !$0.isEmpty }.joined(separator: " ")
                    if segment.isFinal { committed = combined }
                    if !Task.isCancelled { result(combined, false, false) }
                }
                if !Task.isCancelled { result(committed, true, false) }
            } catch {
                if !Task.isCancelled { result("", false, true) }
            }
        }
        analysis = Task { [analyzer, channel] in
            do {
                try await analyzer.start(inputSequence: channel.stream)
                try Task.checkCancellation()
                try await analyzer.finalizeAndFinishThroughEndOfInput()
            } catch {
                if !Task.isCancelled { result("", false, true) }
                await analyzer.cancelAndFinishNow()
            }
        }
    }

    // Called under SpeechInput's lock. Convert into owned storage before the engine reuses its tap buffer.
    func append(_ buffer: AVAudioPCMBuffer) {
        guard let converter, buffer.frameLength > 0 else { return }
        let frames = ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames) + 32) else { return }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: converted, error: &error) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        if status == .error {
            channel.continuation.finish(throwing: error ?? CocoaError(.coderInvalidValue))
        } else if converted.frameLength > 0 {
            channel.continuation.yield(AnalyzerInput(buffer: converted))
        }
    }

    func finishInput() { channel.continuation.finish() }

    func cancel() {
        results?.cancel()
        analysis?.cancel()
        channel.continuation.finish()
        Task { [analyzer] in await analyzer.cancelAndFinishNow() }
    }
}
