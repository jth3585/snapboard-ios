import UIKit
import Capacitor
import Photos
import WebKit

final class SnapController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SnapPlugin())
        bridge?.registerPluginInstance(SnapCamera())
    }
}

@objc(SnapPlugin)
final class SnapPlugin: CAPPlugin, CAPBridgedPlugin, UIDragInteractionDelegate {
    let identifier = "SnapPlugin"
    let jsName = "Snap"
    let pluginMethods: [CAPPluginMethod] = ["store", "gallery", "copy", "erase", "frames", "direct", "exportPhoto", "haptic"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private var tiles: [(CGRect, URL)] = []
    private let files = FileManager.default

    override func load() {
        DispatchQueue.main.async {
            let drag = UIDragInteraction(delegate: self)
            drag.isEnabled = true
            self.bridge?.webView?.addInteraction(drag)
        }
    }

    private func folder() throws -> URL {
        var url = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                appropriateFor: nil, create: true).appendingPathComponent("Snap", isDirectory: true)
        try files.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        return url
    }

    private func imageURL(_ id: String?) throws -> URL {
        guard let id = id, UUID(uuidString: id) != nil else { throw CocoaError(.fileReadInvalidFileName) }
        return try folder().appendingPathComponent(id + ".jpg")
    }

    private func bytes(_ call: CAPPluginCall) throws -> Data {
        guard let string = call.getString("data"), let data = Data(base64Encoded: string),
              UIImage(data: data) != nil else { throw CocoaError(.fileReadCorruptFile) }
        return data
    }

    @objc func store(_ call: CAPPluginCall) {
        do {
            let url = try imageURL(call.getString("id"))
            let image = try bytes(call)
            let meta = url.appendingPathExtension("seq")
            try String(call.getInt("seq") ?? 0).write(to: meta, atomically: true, encoding: .utf8)
            try image.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            call.resolve()
        } catch { call.reject("Could not store photo", nil, error) }
    }

    @objc func gallery(_ call: CAPPluginCall) {
        do {
            let urls = try files.contentsOfDirectory(at: folder(), includingPropertiesForKeys: [.contentModificationDateKey])
            let rows: [[String: Any]] = try urls.filter { $0.pathExtension == "jpg" }.map { url in
                let at = try url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate ?? Date()
                let seq = try? String(contentsOf: url.appendingPathExtension("seq"), encoding: .utf8)
                return ["at": at.timeIntervalSince1970 * 1000, "id": url.deletingPathExtension().lastPathComponent,
                        "seq": Int(seq ?? "0") ?? 0, "src": url.absoluteString]
            }
            call.resolve(["items": rows])
        } catch { call.reject("Could not read gallery", nil, error) }
    }

    @objc func erase(_ call: CAPPluginCall) {
        do {
            let url = try imageURL(call.getString("id"))
            try files.removeItem(at: url)
            try? files.removeItem(at: url.appendingPathExtension("seq"))
            call.resolve()
        } catch { call.reject("Could not delete photo", nil, error) }
    }

    private func write(_ data: Data, local: Bool, call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let scene = self.bridge?.webView?.window?.windowScene,
                  scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive else {
                call.reject("Window is in background")
                return
            }
            let clipboard = UIPasteboard.general
            let previous = clipboard.changeCount
            clipboard.setItems([["public.jpeg": data]], options: [.localOnly: local])
            if clipboard.changeCount != previous { call.resolve() }
            else { call.reject("Clipboard unavailable") }
        }
    }

    @objc func haptic(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.bridge?.webView?.window?.windowScene?.activationState == .foregroundActive {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
            call.resolve()
        }
    }

    @objc func copy(_ call: CAPPluginCall) {
        do {
            let data = try Data(contentsOf: imageURL(call.getString("id")))
            write(data, local: true, call: call)
        } catch { call.reject("Could not copy photo", nil, error) }
    }

    @objc func direct(_ call: CAPPluginCall) {
        do { write(try bytes(call), local: false, call: call) }
        catch { call.reject("Could not copy photo", nil, error) }
    }

    @objc func exportPhoto(_ call: CAPPluginCall) {
        guard let image = try? bytes(call) else { call.reject("Invalid image"); return }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { permission in
            guard permission == .authorized || permission == .limited else {
                call.reject("Photo access denied")
                return
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: image, options: nil)
            }, completionHandler: { saved, error in
                if saved { call.resolve() } else { call.reject("Saving failed", nil, error) }
            })
        }
    }

    @objc func frames(_ call: CAPPluginCall) {
        let rows = call.getArray("rects", JSObject.self) ?? []
        let mapped: [(CGRect, URL)] = rows.compactMap { row in
            guard let x = row["x"] as? NSNumber, let y = row["y"] as? NSNumber,
                  let w = row["width"] as? NSNumber, let h = row["height"] as? NSNumber,
                  let url = try? imageURL(row["id"] as? String) else { return nil }
            return (CGRect(x: x.doubleValue, y: y.doubleValue, width: w.doubleValue, height: h.doubleValue), url)
        }
        DispatchQueue.main.async { self.tiles = mapped; call.resolve() }
    }

    func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: UIDragSession) -> [UIDragItem] {
        guard let view = interaction.view else { return [] }
        let point = session.location(in: view)
        guard let hit = tiles.first(where: { $0.0.contains(point) }),
              let image = UIImage(contentsOfFile: hit.1.path) else { return [] }
        let provider = NSItemProvider(object: image)
        provider.suggestedName = "SnapBoard"
        let item = UIDragItem(itemProvider: provider)
        item.previewProvider = {
            let preview = UIImageView(image: image)
            preview.frame = CGRect(origin: .zero, size: hit.0.size)
            preview.contentMode = .scaleAspectFit
            return UIDragPreview(view: preview)
        }
        return [item]
    }
}
