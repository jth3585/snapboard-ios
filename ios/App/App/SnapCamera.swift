import AVFoundation
import Capacitor
import ImageIO
import UIKit
import WebKit

/// The preview stays behind WebKit. Only the camera frame is transparent,
/// so the same controls, dialogs and transfer queue work on all platforms.
@objc(SnapCamera)
final class SnapCamera: CAPPlugin, CAPBridgedPlugin, AVCapturePhotoCaptureDelegate {
    let identifier = "SnapCamera"
    let jsName = "SnapCamera"
    let pluginMethods: [CAPPluginMethod] = ["start", "stop", "layout", "zoom", "focus", "shoot"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let session = AVCaptureSession()
    private let output = AVCapturePhotoOutput()
    private let work = DispatchQueue(label: "app.snapboard.capture", qos: .userInitiated)
    private let encode = DispatchQueue(label: "app.snapboard.jpeg", qos: .userInitiated)
    // Only touch the device, session configuration and pending calls on work.
    private var device: AVCaptureDevice?
    private var pending: [Int64: CAPPluginCall] = [:]
    // The preview and generation are owned by the main queue.
    private var preview: AVCaptureVideoPreviewLayer?
    private var generation = 0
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
                                    call.resolve()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func place(_ call: CAPPluginCall) {
        guard let layer = preview else { return }
        switch bridge?.webView?.window?.windowScene?.interfaceOrientation {
        case .landscapeLeft: orientation = .landscapeLeft
        case .landscapeRight: orientation = .landscapeRight
        case .portraitUpsideDown: orientation = .portraitUpsideDown
        default: orientation = .portrait
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.frame = CGRect(x: call.getDouble("x", 0), y: call.getDouble("y", 0),
                             width: call.getDouble("width", 0), height: call.getDouble("height", 0))
        if let c = layer.connection, c.isVideoOrientationSupported { c.videoOrientation = orientation }
        CATransaction.commit()
    }

    @objc func layout(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.place(call); call.resolve() }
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

    @objc func shoot(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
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
                self.pending[settings.uniqueID] = call
                self.output.capturePhoto(with: settings, delegate: self)
            }
        }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto,
                     error: Error?) {
        let id = photo.resolvedSettings.uniqueID
        let data = error == nil ? photo.fileDataRepresentation() : nil
        work.async {
            guard let call = self.pending.removeValue(forKey: id) else { return }
            self.encode.async {
                autoreleasepool {
                    guard let data, let source = CGImageSourceCreateWithData(data as CFData, nil),
                          let small = Self.jpeg(source, edge: 320, maxBytes: 100_000),
                          let full = Self.jpeg(source, edge: 1920, maxBytes: 2_000_000) else {
                        call.reject("Photo encoding failed")
                        return
                    }
                    call.resolve(["preview": small.base64EncodedString(), "full": full.base64EncodedString()])
                }
            }
        }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor settings: AVCaptureResolvedPhotoSettings,
                     error: Error?) {
        let id = settings.uniqueID
        work.async {
            self.pending.removeValue(forKey: id)?.reject("Capture did not complete")
        }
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
