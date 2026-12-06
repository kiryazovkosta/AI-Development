import AVFoundation
import Capacitor
import CoreML
import Foundation
import UIKit
import Vision

/// Takes a photo (or picks one from the photo library), keeps it in memory only and recognises
/// the euro coin on it with the bundled Core ML model (Resources/CoinClassifier.mlmodel).
///
/// Nothing is written to disk or to the photo library: UIImagePickerController hands the photo
/// over as a UIImage, which is shrunk, classified and released as soon as the call is answered.
/// The only copy that leaves this class is a small JPEG preview returned to the web view.
@objc(CoinRecognizerPlugin)
public class CoinRecognizerPlugin: CAPPlugin, CAPBridgedPlugin, UIImagePickerControllerDelegate,
    UINavigationControllerDelegate {
    public let identifier = "CoinRecognizerPlugin"
    public let jsName = "CoinRecognizer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recognize", returnType: CAPPluginReturnPromise)
    ]

    private static let modelName = "CoinClassifier"
    /// Longest side of the image handed to Vision (the model itself works on 299 px)
    private static let workingSize: CGFloat = 640
    /// Longest side of the preview sent back to the web view
    private static let previewSize: CGFloat = 480

    /// Model loading and classification run here, off the main thread
    private let queue = DispatchQueue(label: "CoinRecognizer", qos: .userInitiated)
    /// Loaded on first use; only touched on `queue`
    private var loadedModel: Result<VNCoreMLModel, RecognizerError>?
    /// The recognize() call waiting for the picker; only touched on the main thread
    private var pendingCall: CAPPluginCall?

    // MARK: - Plugin methods

    /// Whether a model is bundled and loads on this iOS version, and whether there is a camera
    @objc func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let cameraAvailable = UIImagePickerController.isSourceTypeAvailable(.camera)
            self.queue.async {
                var result: [String: Any] = ["cameraAvailable": cameraAvailable]
                switch self.model() {
                case .success:
                    result["modelAvailable"] = true
                case .failure(let error):
                    result["modelAvailable"] = false
                    result["modelError"] = error.code
                }
                call.resolve(result)
            }
        }
    }

    /// Options: source "camera" (default) or "photos"; maxResults 1...10 (default 3).
    /// Resolves { cancelled, predictions: [{ label, confidence }], preview? }.
    @objc func recognize(_ call: CAPPluginCall) {
        let source: UIImagePickerController.SourceType =
            call.getString("source") == "photos" ? .photoLibrary : .camera

        // Check the model first: there is no point in taking a photo that can't be recognised
        queue.async {
            if case .failure(let error) = self.model() {
                call.reject(error.localizedDescription, error.code)
                return
            }
            DispatchQueue.main.async {
                self.start(source, for: call)
            }
        }
    }

    // MARK: - Picker

    private func start(_ source: UIImagePickerController.SourceType, for call: CAPPluginCall) {
        guard pendingCall == nil else {
            call.reject("A photo is already being taken", "BUSY")
            return
        }
        guard UIImagePickerController.isSourceTypeAvailable(source) else {
            call.reject(source == .camera ? "This device has no camera" : "The photo library is not available",
                        "UNAVAILABLE")
            return
        }
        guard source == .camera else {
            present(source, for: call)
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            present(source, for: call)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    if granted {
                        self.present(source, for: call)
                    } else {
                        call.reject("Camera access was not allowed", "PERMISSION_DENIED")
                    }
                }
            }
        default:
            call.reject("Camera access is turned off for this app in Settings", "PERMISSION_DENIED")
        }
    }

    private func present(_ source: UIImagePickerController.SourceType, for call: CAPPluginCall) {
        guard let viewController = bridge?.viewController else {
            call.reject("The app is not ready to show the camera", "UNAVAILABLE")
            return
        }
        let picker = UIImagePickerController()
        picker.sourceType = source
        picker.mediaTypes = ["public.image"]
        // The square crop step lets the user frame the coin, which helps the model a lot
        picker.allowsEditing = true
        picker.delegate = self
        if source == .camera {
            picker.cameraCaptureMode = .photo
        }
        pendingCall = call
        viewController.present(picker, animated: true)
    }

    public func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        takePendingCall()?.resolve(["cancelled": true, "predictions": []])
    }

    public func imagePickerController(_ picker: UIImagePickerController,
                                      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        let photo = (info[.editedImage] ?? info[.originalImage]) as? UIImage
        picker.dismiss(animated: true)
        guard let call = takePendingCall() else { return }
        guard let photo else {
            call.reject("No photo was taken", "NO_IMAGE")
            return
        }
        let maxResults = max(1, min(call.getInt("maxResults") ?? 3, 10))
        queue.async {
            self.classify(photo, maxResults: maxResults, call: call)
        }
    }

    private func takePendingCall() -> CAPPluginCall? {
        defer { pendingCall = nil }
        return pendingCall
    }

    // MARK: - Classification

    private func classify(_ photo: UIImage, maxResults: Int, call: CAPPluginCall) {
        // Drawing the photo applies its EXIF orientation and shrinks it, all in memory
        let working = Self.resized(photo, maxSide: Self.workingSize)
        guard let cgImage = working.cgImage else {
            call.reject("The photo could not be read", "NO_IMAGE")
            return
        }
        let model: VNCoreMLModel
        switch self.model() {
        case .success(let loaded):
            model = loaded
        case .failure(let error):
            call.reject(error.localizedDescription, error.code)
            return
        }

        let request = VNCoreMLRequest(model: model)
        request.imageCropAndScaleOption = .centerCrop
        do {
            try VNImageRequestHandler(cgImage: cgImage, orientation: .up).perform([request])
        } catch {
            call.reject("Recognition failed: \(error.localizedDescription)", "RECOGNITION_FAILED", error)
            return
        }

        let observations = (request.results as? [VNClassificationObservation] ?? [])
            .sorted { $0.confidence > $1.confidence }
            .prefix(maxResults)
        var result: [String: Any] = [
            "cancelled": false,
            "predictions": observations.map { observation -> [String: Any] in
                ["label": observation.identifier, "confidence": Double(observation.confidence)]
            }
        ]
        if let jpeg = Self.resized(working, maxSide: Self.previewSize).jpegData(compressionQuality: 0.7) {
            result["preview"] = "data:image/jpeg;base64," + jpeg.base64EncodedString()
        }
        call.resolve(result)
    }

    /// Must run on `queue`
    private func model() -> Result<VNCoreMLModel, RecognizerError> {
        if let loadedModel {
            return loadedModel
        }
        let result = Self.loadModel()
        loadedModel = result
        return result
    }

    private static func loadModel() -> Result<VNCoreMLModel, RecognizerError> {
        // Normally inside the plugin's resource bundle; the app bundle works too
        let url = [Bundle.module, Bundle.main].lazy
            .compactMap { $0.url(forResource: modelName, withExtension: "mlmodelc") }
            .first
        guard let url else {
            return .failure(.modelMissing)
        }
        do {
            let mlModel = try MLModel(contentsOf: url, configuration: MLModelConfiguration())
            return .success(try VNCoreMLModel(for: mlModel))
        } catch {
            // E.g. a model trained with scene print revision 2 on iOS 15/16
            return .failure(.modelLoadFailed(error.localizedDescription))
        }
    }

    private static func resized(_ image: UIImage, maxSide: CGFloat) -> UIImage {
        let size = image.size
        let scale = min(1, maxSide / max(size.width, size.height, 1))
        let target = CGSize(width: max(1, floor(size.width * scale)), height: max(1, floor(size.height * scale)))
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }
}

enum RecognizerError: LocalizedError {
    case modelMissing
    case modelLoadFailed(String)

    /// Error code seen by JavaScript
    var code: String {
        switch self {
        case .modelMissing: return "MODEL_MISSING"
        case .modelLoadFailed: return "MODEL_LOAD_FAILED"
        }
    }

    var errorDescription: String? {
        switch self {
        case .modelMissing:
            return "No coin recognition model is installed in this build"
        case .modelLoadFailed(let reason):
            return "The coin recognition model could not be loaded: \(reason)"
        }
    }
}
