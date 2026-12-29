import AVFoundation
import Capacitor
import CoreImage
import ImageIO
import UIKit
import WebKit

/// The preview stays behind WebKit. Only the camera frame is transparent,
/// so the same controls, dialogs and transfer queue work on all platforms.
@objc(SnapCamera)
final class SnapCamera: CAPPlugin, CAPBridgedPlugin, AVCapturePhotoCaptureDelegate, AVCaptureVideoDataOutputSampleBufferDelegate {
    let identifier = "SnapCamera"
    let jsName = "SnapCamera"
    let pluginMethods: [CAPPluginMethod] = ["start", "stop", "layout", "zoom", "focus", "sample", "shoot"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let session = AVCaptureSession()
    private let output = AVCapturePhotoOutput()
    // Sample only on request. Images used for finding a board never enter the upload queue.
    private let frames = AVCaptureVideoDataOutput()
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var waiting: CAPPluginCall?
    private var samplesAvailable = false
    private let work = DispatchQueue(label: "app.snapboard.capture", qos: .userInitiated)
    private let encode = DispatchQueue(label: "app.snapboard.jpeg", qos: .userInitiated)
    // Only touch the device, session configuration and pending calls on work.
    private var device: AVCaptureDevice?
    private struct Region {
        let points: [CGPoint]   // top-left first, clockwise in the upright preview
        let aspect: CGFloat
    }
    private struct Shot {
        let call: CAPPluginCall
        let region: Region?
    }
    private var pending: [Int64: Shot] = [:]
    // The preview and generation are owned by the main queue.
    private var preview: AVCaptureVideoPreviewLayer?
    private var generation = 0
    private var revision = 0
    private var orientation = AVCaptureVideoOrientation.portrait

    override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(background),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    @objc private func background() {
        DispatchQueue.main.async { self.closeCamera() }
    }

    private func closeCamera() {
        generation += 1
        preview?.removeFromSuperlayer()
        preview = nil
        work.async {
            self.pauseSamples()
            if self.session.isRunning { self.session.stopRunning() }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.closeCamera()
            self.work.async { call.resolve() }
        }
    }

    private func configure() -> Bool {
        if device != nil { return true }
        guard let back = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
              let input = try? AVCaptureDeviceInput(device: back) else { return false }
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        session.sessionPreset = .photo
        guard session.canAddInput(input) else { return false }
        session.addInput(input)
        guard session.canAddOutput(output) else {
            session.removeInput(input)
            return false
        }
        session.addOutput(output)
        output.maxPhotoQualityPrioritization = .balanced
        frames.alwaysDiscardsLateVideoFrames = true
        if session.canAddOutput(frames) {
            session.addOutput(frames)
            if let link = frames.connection(with: .video), link.isVideoOrientationSupported {
                if link.isVideoStabilizationSupported { link.preferredVideoStabilizationMode = .off }
                link.isEnabled = false
                frames.setSampleBufferDelegate(self, queue: work)
                samplesAvailable = true
            } else {
                session.removeOutput(frames)
            }
        }
        device = back
        return true
    }

    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.generation += 1
            let ticket = self.generation
            AVCaptureDevice.requestAccess(for: .video) { allowed in
                DispatchQueue.main.async {
                    guard ticket == self.generation, allowed,
                          let web = self.bridge?.webView, let scene = web.window?.windowScene,
                          scene.activationState != .background else {
                        call.reject("Camera is unavailable")
                        return
                    }
                    self.work.async {
                        guard self.configure() else {
                            call.reject("No back camera")
                            return
                        }
                        DispatchQueue.main.async {
                            guard ticket == self.generation else { call.reject("Cancelled"); return }
                            self.preview?.removeFromSuperlayer()
                            web.isOpaque = false
                            web.backgroundColor = .clear
                            web.scrollView.backgroundColor = .clear
                            let layer = AVCaptureVideoPreviewLayer(session: self.session)
                            layer.videoGravity = .resizeAspect
                            layer.backgroundColor = UIColor.black.cgColor
                            web.layer.insertSublayer(layer, at: 0)
                            self.revision += 1
                            self.preview = layer
                            self.place(call)
                            self.work.async {
                                if !self.session.isRunning { self.session.startRunning() }
                                let started = self.session.isRunning
                                DispatchQueue.main.async {
                                    guard ticket == self.generation else { call.reject("Cancelled"); return }
                                    guard started else {
                                        self.closeCamera()
                                        call.reject("Could not start camera")
                                        return
                                    }
                                    call.resolve(["smartCrop": self.samplesAvailable, "revision": self.revision])
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private var interfaceDirection: AVCaptureVideoOrientation {
        switch bridge?.webView?.window?.windowScene?.interfaceOrientation {
        case .landscapeLeft: return .landscapeLeft
        case .landscapeRight: return .landscapeRight
        case .portraitUpsideDown: return .portraitUpsideDown
        default: return .portrait
        }
    }

    private func place(_ call: CAPPluginCall) {
        guard let layer = preview else { return }
        let previous = orientation
        orientation = interfaceDirection
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.frame = CGRect(x: call.getDouble("x", 0), y: call.getDouble("y", 0),
                             width: call.getDouble("width", 0), height: call.getDouble("height", 0))
        if let c = layer.connection, c.isVideoOrientationSupported { c.videoOrientation = orientation }
        CATransaction.commit()
        if previous != orientation {
            revision += 1
            work.async { self.pauseSamples() }
        }
    }

    @objc func layout(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.place(call)
            call.resolve(["revision": self.revision])
        }
    }

    private func adjust(_ call: CAPPluginCall, change: @escaping (AVCaptureDevice) -> Void) {
        work.async {
            guard let camera = self.device, self.session.isRunning else { call.reject("Camera stopped"); return }
            do {
                try camera.lockForConfiguration()
                defer { camera.unlockForConfiguration() }
                change(camera)
                call.resolve()
            } catch { call.reject("Camera busy") }
        }
    }

    @objc func zoom(_ call: CAPPluginCall) {
        let desired = CGFloat(call.getDouble("factor", 1))
        adjust(call) { camera in
            camera.videoZoomFactor = max(camera.minAvailableVideoZoomFactor,
                                         min(camera.maxAvailableVideoZoomFactor, min(3, desired)))
        }
    }

    @objc func focus(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let layer = self.preview else { call.reject("No preview"); return }
            let tap = CGPoint(x: call.getDouble("x", 0), y: call.getDouble("y", 0))
            let p = layer.captureDevicePointConverted(fromLayerPoint: tap)
            guard (0...1).contains(p.x), (0...1).contains(p.y) else { call.resolve(); return }
            self.adjust(call) { camera in
                if camera.isFocusPointOfInterestSupported && camera.isFocusModeSupported(.continuousAutoFocus) {
                    camera.focusPointOfInterest = p
                    camera.focusMode = .continuousAutoFocus
                }
                if camera.isExposurePointOfInterestSupported && camera.isExposureModeSupported(.continuousAutoExposure) {
                    camera.exposurePointOfInterest = p
                    camera.exposureMode = .continuousAutoExposure
                }
            }
        }
    }

    // All sample connection and waiter changes run on the serial capture queue.
    private func pauseSamples() {
        waiting?.reject("Preview cancelled")
        waiting = nil
        frames.connection(with: .video)?.isEnabled = false
    }

    @objc func sample(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if call.getBool("pause", false) {
                self.work.async { self.pauseSamples(); call.resolve() }
                return
            }
            guard self.preview != nil, call.getInt("revision") == self.revision else {
                call.reject("Preview changed")
                return
            }
            let direction = self.orientation
            self.work.async {
                guard self.samplesAvailable, self.session.isRunning, !self.session.isInterrupted,
                      self.waiting == nil, let link = self.frames.connection(with: .video) else {
                    call.reject("Preview unavailable")
                    return
                }
                if link.videoOrientation != direction { link.videoOrientation = direction }
                self.waiting = call
                if !link.isEnabled { link.isEnabled = true }
                self.work.asyncAfter(deadline: .now() + 1) { [weak self, weak call] in
                    guard let self, let call, self.waiting === call else { return }
                    self.pauseSamples()
                }
            }
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        guard let call = waiting, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let source = CIImage(cvPixelBuffer: buffer)
        let w = source.extent.width, h = source.extent.height
        let portrait = connection.videoOrientation == .portrait || connection.videoOrientation == .portraitUpsideDown
        guard min(w,h) > 0, (h > w) == portrait else { return }
        waiting = nil
        let scale = min(1, 416 / max(w,h))
        let small = source.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        guard let cg = context.createCGImage(small, from: small.extent.integral),
              let bytes = UIImage(cgImage: cg).jpegData(compressionQuality: 0.86) else {
            call.reject("Preview encoding failed")
            return
        }
        call.resolve(["jpeg": bytes.base64EncodedString(), "aspect": Double(w / h)])
    }

    private static func region(_ call: CAPPluginCall) -> Region? {
        guard let values = call.getArray("corners", NSNumber.self), values.count == 8,
              let ratio = call.getDouble("aspect"), ratio.isFinite, ratio > 0 else { return nil }
        let points = stride(from: 0, to: 8, by: 2).map {
            CGPoint(x: values[$0].doubleValue, y: values[$0 + 1].doubleValue)
        }
        for i in 0..<4 {
            let a = points[i], b = points[(i + 1) % 4], c = points[(i + 2) % 4]
            guard (0...1).contains(a.x), (0...1).contains(a.y),
                  hypot(b.x - a.x, b.y - a.y) > 0.07,
                  (b.x-a.x)*(c.y-b.y) - (b.y-a.y)*(c.x-b.x) > 0.008 else { return nil }
        }
        return Region(points: points, aspect: CGFloat(ratio))
    }

    @objc func shoot(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var region: Region?
            if call.getBool("crop", false) {
                guard self.preview != nil, call.getInt("revision") == self.revision,
                      self.interfaceDirection == self.orientation,
                      let selection = Self.region(call) else {
                    call.reject("Invalid or outdated crop")
                    return
                }
                region = selection
            }
            let shot = Shot(call: call, region: region)
            let direction = self.orientation
            self.work.async {
                guard self.session.isRunning, !self.session.isInterrupted, self.pending.count < 3,
                      let connection = self.output.connection(with: .video), connection.isActive else {
                    call.reject("Camera busy")
                    return
                }
                if connection.isVideoOrientationSupported { connection.videoOrientation = direction }
                let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
                settings.flashMode = .off
                settings.photoQualityPrioritization = .speed
                self.pending[settings.uniqueID] = shot
                self.output.capturePhoto(with: settings, delegate: self)
            }
        }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto,
                     error: Error?) {
        let id = photo.resolvedSettings.uniqueID
        let data = error == nil ? photo.fileDataRepresentation() : nil
        work.async {
            guard let shot = self.pending.removeValue(forKey: id) else { return }
            let call = shot.call
            self.encode.async {
                autoreleasepool {
                    guard let data, let raw = CGImageSourceCreateWithData(data as CFData, nil),
                          let pair = self.process(raw, region: shot.region) else {
                        call.reject("Photo encoding failed")
                        return
                    }
                    call.resolve(["preview": pair.preview.base64EncodedString(), "full": pair.full.base64EncodedString(),
                                  "cropped": shot.region != nil])
                }
            }
        }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor settings: AVCaptureResolvedPhotoSettings,
                     error: Error?) {
        let id = settings.uniqueID
        work.async {
            self.pending.removeValue(forKey: id)?.call.reject("Capture did not complete")
        }
    }

    // ImageIO applies EXIF rotation first. Core Image uses a bottom-left coordinate origin.
    // Both payload sizes come from this same corrected raster. Never substitute the raw shot.
    private func process(_ raw: CGImageSource, region: Region?) -> (preview: Data, full: Data)? {
        guard let region else {
            guard let preview = Self.jpeg(raw, edge: 320, maxBytes: 100_000),
                  let full = Self.jpeg(raw, edge: 1920, maxBytes: 2_000_000) else { return nil }
            return (preview, full)
        }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 3072]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(raw, 0, opts as CFDictionary),
              let filter = CIFilter(name: "CIPerspectiveCorrection") else { return nil }
        let w = CGFloat(cg.width), h = CGFloat(cg.height)
        guard abs(w / h / region.aspect - 1) < 0.025 else { return nil }
        filter.setValue(CIImage(cgImage: cg), forKey: kCIInputImageKey)
        let keys = ["inputTopLeft", "inputTopRight", "inputBottomRight", "inputBottomLeft"]
        for (key, point) in zip(keys, region.points) {
            filter.setValue(CIVector(x: point.x * w, y: (1 - point.y) * h), forKey: key)
        }
        guard let image = filter.outputImage, !image.extent.isInfinite,
              min(image.extent.width, image.extent.height) >= 16 else { return nil }
        let scale = min(1, 1920 / max(image.extent.width, image.extent.height))
        let corrected = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        guard let thumb = correctedJPEG(corrected, edge: 320, limit: 100_000),
              let full = correctedJPEG(corrected, edge: 1920, limit: 2_000_000) else { return nil }
        return (thumb, full)
    }

    private func correctedJPEG(_ image: CIImage, edge: CGFloat, limit: Int) -> Data? {
        let length = max(image.extent.width, image.extent.height)
        for target in [edge, edge * 0.75] {
            let scale = min(1, target / length)
            let scaled = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
            guard let cg = context.createCGImage(scaled, from: scaled.extent.integral) else { continue }
            let picture = UIImage(cgImage: cg)
            for q: CGFloat in [edge == 320 ? 0.7 : 0.86, 0.72, 0.55] {
                if let bytes = picture.jpegData(compressionQuality: q), bytes.count <= limit { return bytes }
            }
        }
        return nil
    }

    // Apply orientation before re-encoding, and pass no source metadata to the relay.
    private static func jpeg(_ source: CGImageSource, edge: Int, maxBytes: Int) -> Data? {
        for size in [edge, edge * 3 / 4] {
            let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: size]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) else { continue }
            for quality: CGFloat in [edge == 320 ? 0.7 : 0.86, 0.72, 0.55] {
                if let data = UIImage(cgImage: image).jpegData(compressionQuality: quality),
                   data.count <= maxBytes { return data }
            }
        }
        return nil
    }
}
