import Foundation
import UIKit
import CoreLocation
import CoreMotion
import AVFoundation
import Speech
import Capacitor

/// Custom Capacitor Bridge ViewController that registers SkiSensorsPlugin automatically.
@objc(SkiBridgeViewController)
public class SkiBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(SkiSensorsPlugin())
    }
}

/// Native iOS Hardware Plugin for SkiPulse (iPhone 14 Plus):
/// - Instant Zero-Lag Carrier-Phase Doppler GPS (`CLLocationManager`, `kCLLocationAccuracyBestForNavigation`)
/// - 20 Hz IMU Motion Detector (`CMMotionManager`) for instant 0.00 km/h Zero-Velocity snap (ZUPT)
/// - Hardware Barometer (`CMAltimeter` ~0.1m relative elevation precision)
/// - Background Audio Ducking + Offline Russian TTS (`AVSpeechSynthesizer`)
/// - Synthesized Headphone Chime & Hands-free Russian Wake Recognition (`SFSpeechRecognizer`)
@objc(SkiSensorsPlugin)
public class SkiSensorsPlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate, AVSpeechSynthesizerDelegate {
    public let identifier = "SkiSensorsPlugin"
    public let jsName = "SkiSensors"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startTracking", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopTracking", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playChime", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startVoiceWake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopVoiceWake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepScreenOn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise)
    ]

    // Location, Barometer & 20Hz IMU Motion
    private var locationManager: CLLocationManager?
    private let altimeter = CMAltimeter()
    private let motionManager = CMMotionManager()
    private var isTracking = false
    private var hasBaroSample = false
    private var latestRelativeAltM: Double = 0.0
    private var baseGpsAltitude: Double?

    // Instant stationary detector (20 Hz userAcceleration RMS)
    private var accelWindow: [Double] = []
    private var latestRmsAccelG: Double = 0.0
    private var stillnessSince: TimeInterval?
    private var lastLocation: CLLocation?
    private var lastEmittedZero = true

    // Speech Synthesis & Chime
    private let synthesizer = AVSpeechSynthesizer()
    private var chimePlayer: AVAudioPlayer?

    // Voice Wake Recognition
    private let speechRecognizer = SFSpeechRecognizer(locale: Locale(identifier: "ru-RU"))
    private var audioEngine: AVAudioEngine?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var isVoiceListening = false
    private var rolloverTimer: Timer?

    override public func load() {
        super.load()
        synthesizer.delegate = self
    }

    // MARK: - Instant GPS + 20Hz IMU + Barometer Tracking

    @objc func startTracking(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.locationManager == nil {
                let mgr = CLLocationManager()
                mgr.delegate = self
                mgr.desiredAccuracy = kCLLocationAccuracyBestForNavigation
                mgr.distanceFilter = kCLDistanceFilterNone
                mgr.activityType = .fitness
                mgr.pausesLocationUpdatesAutomatically = false

                if let bgModes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String],
                   bgModes.contains("location") {
                    mgr.allowsBackgroundLocationUpdates = true
                    if #available(iOS 11.0, *) {
                        mgr.showsBackgroundLocationIndicator = true
                    }
                }
                self.locationManager = mgr
            }

            self.isTracking = true
            self.baseGpsAltitude = nil
            self.hasBaroSample = false
            self.latestRelativeAltM = 0.0
            self.accelWindow.removeAll()
            self.latestRmsAccelG = 0.0
            self.stillnessSince = nil
            self.lastLocation = nil
            self.lastEmittedZero = true

            // 1. Start iPhone Hardware Barometer
            if CMAltimeter.isRelativeAltitudeAvailable() {
                self.altimeter.stopRelativeAltitudeUpdates()
                self.altimeter.startRelativeAltitudeUpdates(to: .main) { [weak self] data, error in
                    guard let self = self, error == nil, let d = data else { return }
                    self.latestRelativeAltM = d.relativeAltitude.doubleValue
                    self.hasBaroSample = true
                }
            }

            // 2. Start 20Hz IMU DeviceMotion for instant zero-velocity detection (ZUPT)
            if self.motionManager.isDeviceMotionAvailable {
                self.motionManager.stopDeviceMotionUpdates()
                self.motionManager.deviceMotionUpdateInterval = 0.05 // 20 Hz (50ms)
                self.motionManager.startDeviceMotionUpdates(to: .main) { [weak self] motion, _ in
                    guard let self = self, self.isTracking, let m = motion else { return }
                    let ua = m.userAcceleration
                    let mag = sqrt(ua.x * ua.x + ua.y * ua.y + ua.z * ua.z)
                    self.accelWindow.append(mag)
                    if self.accelWindow.count > 10 {
                        self.accelWindow.removeFirst()
                    }
                    let sumSq = self.accelWindow.reduce(0.0) { $0 + $1 * $1 }
                    self.latestRmsAccelG = sqrt(sumSq / Double(max(1, self.accelWindow.count)))

                    let now = Date().timeIntervalSince1970
                    if self.latestRmsAccelG < 0.035 {
                        if self.stillnessSince == nil {
                            self.stillnessSince = now
                        } else if let since = self.stillnessSince,
                                  (now - since) >= 0.30,
                                  !self.lastEmittedZero,
                                  let loc = self.lastLocation,
                                  loc.speed < 2.2 {
                            // User came to a physical stop -> snap speed to 0.00 immediately (within 300ms)!
                            self.lastEmittedZero = true
                            self.emitLocationSample(loc, forceZeroSpeed: true)
                        }
                    } else {
                        self.stillnessSince = nil
                    }
                }
            }

            guard let mgr = self.locationManager else {
                call.resolve(["started": false])
                return
            }

            let status: CLAuthorizationStatus
            if #available(iOS 14.0, *) {
                status = mgr.authorizationStatus
            } else {
                status = CLLocationManager.authorizationStatus()
            }

            if status == .notDetermined {
                mgr.requestWhenInUseAuthorization()
            } else if status == .authorizedWhenInUse || status == .authorizedAlways {
                mgr.startUpdatingLocation()
            }

            call.resolve(["started": true, "barometerAvailable": CMAltimeter.isRelativeAltitudeAvailable()])
        }
    }

    @objc func stopTracking(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.isTracking = false
            self.locationManager?.stopUpdatingLocation()
            if CMAltimeter.isRelativeAltitudeAvailable() {
                self.altimeter.stopRelativeAltitudeUpdates()
            }
            if self.motionManager.isDeviceMotionAvailable {
                self.motionManager.stopDeviceMotionUpdates()
            }
            call.resolve(["stopped": true])
        }
    }

    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard isTracking else { return }
        let status: CLAuthorizationStatus
        if #available(iOS 14.0, *) {
            status = manager.authorizationStatus
        } else {
            status = CLLocationManager.authorizationStatus()
        }
        if status == .authorizedWhenInUse || status == .authorizedAlways {
            manager.startUpdatingLocation()
        }
    }

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard isTracking else { return }

        for loc in locations {
            if loc.horizontalAccuracy < 0 { continue }
            // Ignore stale cached location fixes older than 3 seconds
            if abs(loc.timestamp.timeIntervalSinceNow) > 3.0 { continue }
            self.lastLocation = loc
            emitLocationSample(loc, forceZeroSpeed: false)
        }
    }

    private func emitLocationSample(_ loc: CLLocation, forceZeroSpeed: Bool) {
        if baseGpsAltitude == nil {
            if loc.verticalAccuracy >= 0 && loc.verticalAccuracy < 35 {
                baseGpsAltitude = loc.altitude - latestRelativeAltM
            }
        }

        let anchor = baseGpsAltitude ?? loc.altitude
        let fusedAlt = hasBaroSample ? (anchor + latestRelativeAltM) : loc.altitude

        var speedAcc: Double = -1
        if #available(iOS 13.4, *) {
            speedAcc = loc.speedAccuracy
        }

        // Determine clean instantaneous speed in m/s:
        // Clamp GPS Doppler noise floor (< 0.42 m/s = 1.5 km/h, or < 0.80 m/s when IMU shows stillness)
        let rawDoppler = loc.speed >= 0 ? loc.speed : 0.0
        let isStillByImu = motionManager.isDeviceMotionAvailable && latestRmsAccelG < 0.038
        let isNoiseFloor = rawDoppler < 0.42 || (rawDoppler < 0.85 && isStillByImu) ||
            (speedAcc > 0 && rawDoppler < 0.75 && rawDoppler < speedAcc * 0.85)

        let cleanSpeedMs: Double = (forceZeroSpeed || isNoiseFloor) ? 0.0 : rawDoppler
        self.lastEmittedZero = (cleanSpeedMs == 0.0)

        var payload: [String: Any] = [
            "lat": loc.coordinate.latitude,
            "lon": loc.coordinate.longitude,
            "altitude": fusedAlt,
            "hasBarometer": hasBaroSample,
            "baroRelativeAlt": latestRelativeAltM,
            "dopplerSpeedMs": cleanSpeedMs,
            "isStationary": cleanSpeedMs == 0.0,
            "accuracy": loc.horizontalAccuracy,
            "verticalAccuracy": loc.verticalAccuracy,
            "timestamp": forceZeroSpeed
                ? (Date().timeIntervalSince1970 * 1000.0)
                : (loc.timestamp.timeIntervalSince1970 * 1000.0)
        ]

        if speedAcc >= 0 {
            payload["speedAccuracyMs"] = speedAcc
        }

        notifyListeners("telemetrySample", data: payload)
    }

    // MARK: - Background Audio Ducking & Offline TTS

    private func configurePlaybackDuckingSession() {
        guard !isVoiceListening else { return }
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .voicePrompt, options: [.mixWithOthers, .duckOthers])
        try? session.setActive(true)
    }

    @objc func speak(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let rate = call.getFloat("rate") ?? AVSpeechUtteranceDefaultSpeechRate
        guard !text.isEmpty else {
            call.resolve()
            return
        }

        DispatchQueue.main.async {
            self.configurePlaybackDuckingSession()
            if self.synthesizer.isSpeaking {
                self.synthesizer.stopSpeaking(at: .immediate)
            }
            let utter = AVSpeechUtterance(string: text)
            utter.voice = AVSpeechSynthesisVoice(language: "ru-RU")
            utter.rate = rate
            utter.volume = 1.0
            self.synthesizer.speak(utter)
            call.resolve()
        }
    }

    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        if !isVoiceListening {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    // MARK: - Synthesized Headphone Chime

    @objc func playChime(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? "listen"
        let isConfirm = (kind == "confirm")

        DispatchQueue.main.async {
            self.configurePlaybackDuckingSession()
            let wav = self.makeChimeWav(confirm: isConfirm)
            if let player = try? AVAudioPlayer(data: wav) {
                self.chimePlayer = player
                player.volume = 0.85
                player.play()
            }
            call.resolve()
        }
    }

    private func makeChimeWav(confirm: Bool) -> Data {
        let sampleRate: Int32 = 44100
        let durationSec: Double = 0.28
        let numSamples = Int(Double(sampleRate) * durationSec)
        var pcm = [Int16](repeating: 0, count: numSamples)
        let f1 = confirm ? 659.25 : 523.25
        let f2 = confirm ? 880.00 : 783.99

        for i in 0..<numSamples {
            let t = Double(i) / Double(sampleRate)
            let freq = t < 0.10 ? f1 : f2
            let localT = t < 0.10 ? t : (t - 0.10)
            let env = exp(-localT * 16.0) * min(1.0, localT / 0.01)
            let sample = sin(2.0 * Double.pi * freq * t) * env * 0.38
            let clamped = max(-1.0, min(1.0, sample))
            pcm[i] = Int16(clamped * Double(Int16.max))
        }

        let dataSize = Int32(numSamples * 2)
        let chunkSize = Int32(36) + dataSize
        var data = Data()
        data.append(contentsOf: [0x52, 0x49, 0x46, 0x46])
        withUnsafeBytes(of: chunkSize.littleEndian) { data.append(contentsOf: $0) }
        data.append(contentsOf: [0x57, 0x41, 0x56, 0x45])
        data.append(contentsOf: [0x66, 0x6D, 0x74, 0x20])
        let subchunk1Size: Int32 = 16
        let audioFormat: Int16 = 1
        let numChannels: Int16 = 1
        let byteRate: Int32 = sampleRate * 2
        let blockAlign: Int16 = 2
        let bitsPerSample: Int16 = 16
        withUnsafeBytes(of: subchunk1Size.littleEndian) { data.append(contentsOf: $0) }
        withUnsafeBytes(of: audioFormat.littleEndian) { data.append(contentsOf: $0) }
        withUnsafeBytes(of: numChannels.littleEndian) { data.append(contentsOf: $0) }
        withUnsafeBytes(of: sampleRate.littleEndian) { data.append(contentsOf: $0) }
        withUnsafeBytes(of: byteRate.littleEndian) { data.append(contentsOf: $0) }
        withUnsafeBytes(of: blockAlign.littleEndian) { data.append(contentsOf: $0) }
        withUnsafeBytes(of: bitsPerSample.littleEndian) { data.append(contentsOf: $0) }
        data.append(contentsOf: [0x64, 0x61, 0x74, 0x61])
        withUnsafeBytes(of: dataSize.littleEndian) { data.append(contentsOf: $0) }
        pcm.withUnsafeBytes { rawBuf in data.append(contentsOf: rawBuf) }
        return data
    }

    // MARK: - Hands-Free Wake Word Recognition ("Старт" -> Number)

    @objc func startVoiceWake(_ call: CAPPluginCall) {
        SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
            guard let self = self, authStatus == .authorized else {
                call.resolve(["started": false])
                return
            }
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                guard granted else {
                    call.resolve(["started": false])
                    return
                }
                DispatchQueue.main.async {
                    let ok = self.beginRecognitionCycle()
                    call.resolve(["started": ok])
                }
            }
        }
    }

    @objc func stopVoiceWake(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.teardownRecognition()
            call.resolve(["stopped": true])
        }
    }

    private func beginRecognitionCycle() -> Bool {
        teardownRecognition()
        guard let recognizer = speechRecognizer, recognizer.isAvailable else { return false }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(
                .playAndRecord,
                mode: .measurement,
                options: [.mixWithOthers, .duckOthers, .allowBluetooth, .defaultToSpeaker]
            )
            try session.setActive(true, options: .notifyOthersOnDeactivation)

            let engine = AVAudioEngine()
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true

            let inputNode = engine.inputNode
            let recordingFormat = inputNode.outputFormat(forBus: 0)
            inputNode.removeTap(onBus: 0)
            inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { buffer, _ in
                request.append(buffer)
            }

            engine.prepare()
            try engine.start()

            self.audioEngine = engine
            self.recognitionRequest = request
            self.isVoiceListening = true

            self.recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
                guard let self = self else { return }
                if let r = result {
                    let transcript = r.bestTranscription.formattedString
                    self.notifyListeners("voiceTranscript", data: [
                        "text": transcript,
                        "isFinal": r.isFinal
                    ])
                }
                if error != nil && self.isVoiceListening {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                        if self.isVoiceListening {
                            _ = self.beginRecognitionCycle()
                        }
                    }
                }
            }

            self.rolloverTimer = Timer.scheduledTimer(withTimeInterval: 50.0, repeats: false) { [weak self] _ in
                guard let self = self, self.isVoiceListening else { return }
                _ = self.beginRecognitionCycle()
            }

            return true
        } catch {
            teardownRecognition()
            return false
        }
    }

    private func teardownRecognition() {
        rolloverTimer?.invalidate()
        rolloverTimer = nil
        isVoiceListening = false

        if let engine = audioEngine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        recognitionRequest?.endAudio()
        recognitionTask?.cancel()

        audioEngine = nil
        recognitionRequest = nil
        recognitionTask = nil
    }

    // MARK: - Screen Wake Lock & Haptics

    @objc func setKeepScreenOn(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
            call.resolve()
        }
    }

    @objc func haptic(_ call: CAPPluginCall) {
        let style = call.getString("style") ?? "medium"
        DispatchQueue.main.async {
            if style == "success" {
                let gen = UINotificationFeedbackGenerator()
                gen.notificationOccurred(.success)
            } else if style == "light" {
                let gen = UIImpactFeedbackGenerator(style: .light)
                gen.impactOccurred()
            } else {
                let gen = UIImpactFeedbackGenerator(style: .medium)
                gen.impactOccurred()
            }
            call.resolve()
        }
    }
}
