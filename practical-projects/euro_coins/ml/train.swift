// Trains the coin image classifier with Create ML Components and writes the Core ML model into
// the CoinRecognizer Capacitor plugin, where the iOS app bundles it.
//
// Runs on a Mac only (macOS 14 or later), from the euro_coins folder. ml/train.sh compiles and
// runs it after building the dataset:
//
//   bash ml/train.sh
//   bash ml/train.sh -- --iterations 100 --revision 1
//
// Options:
//   --iterations N   maximum logistic regression iterations (default 50)
//   --revision 1|2   Vision scene print feature extractor revision (default 2).
//                    Revision 2 is more accurate but the model then needs iOS 17 or later;
//                    use 1 if the app must recognise coins on iOS 15/16.
//   --dataset DIR    default ml/build/dataset (with train/ and optionally test/)
//   --output FILE    default plugins/coin-recognizer/ios/Sources/CoinRecognizerPlugin/
//                    Resources/CoinClassifier.mlmodel
//
// Why not MLImageClassifier: it decodes the whole training set at once, and with ~35,000 images
// Vision runs out of buffers ("Failed to create CVPixelBufferPool", "Error creating IOSurface").
// Here the feature print is taken one image at a time, then a logistic regression is trained on
// the features. The exported model is the same kind MLImageClassifier writes: the scene print
// (part of iOS) followed by the classifier, so it is small and Vision returns class labels.
//
// Image augmentation is done by prepare_dataset.py. No flipping: a mirrored design is a
// different coin.

import CoreImage
import CoreML
import CreateMLComponents
import Foundation

typealias Feature = AnnotatedFeature<MLShapedArray<Float>, String>

// Show progress lines at once, also when the output goes to a file or a pipe
setvbuf(stdout, nil, _IOLBF, 0)

func option(_ name: String) -> String? {
    let args = CommandLine.arguments
    guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
    return args[index + 1]
}

let datasetDir = URL(fileURLWithPath: option("--dataset") ?? "ml/build/dataset", isDirectory: true)
let trainDir = datasetDir.appendingPathComponent("train", isDirectory: true)
let testDir = datasetDir.appendingPathComponent("test", isDirectory: true)
let outputURL = URL(fileURLWithPath: option("--output")
    ?? "plugins/coin-recognizer/ios/Sources/CoinRecognizerPlugin/Resources/CoinClassifier.mlmodel")
let iterations = Int(option("--iterations") ?? "") ?? 50
let revision = Int(option("--revision") ?? "") ?? 2

/// Every .jpg under <dir>/<label>/
func samples(in dir: URL) throws -> [(url: URL, label: String)] {
    let fm = FileManager.default
    guard fm.fileExists(atPath: dir.path) else { return [] }
    var result: [(url: URL, label: String)] = []
    for label in try fm.contentsOfDirectory(atPath: dir.path).sorted() where !label.hasPrefix(".") {
        let classDir = dir.appendingPathComponent(label, isDirectory: true)
        for file in try fm.contentsOfDirectory(atPath: classDir.path).sorted()
        where file.lowercased().hasSuffix(".jpg") {
            result.append((classDir.appendingPathComponent(file), label))
        }
    }
    return result
}

/// The scene print of each image, one at a time, so memory stays small
func features(_ items: [(url: URL, label: String)], name: String) async throws -> [Feature] {
    let extractor = ImageFeaturePrint(revision: revision)
    var out: [Feature] = []
    out.reserveCapacity(items.count)
    let start = Date()
    // About every 2% (at least every 100 images)
    let step = max(100, items.count / 50)
    for (index, item) in items.enumerated() {
        let image = try ImageReader.read(url: item.url)
        out.append(Feature(feature: try await extractor.applied(to: image), annotation: item.label))
        let done = index + 1
        if done % step == 0 || done == items.count {
            let elapsed = Date().timeIntervalSince(start)
            let left = elapsed / Double(done) * Double(items.count - done)
            print(String(format: "  %@: %d/%d images (%.0f%%), %@ elapsed, about %@ left",
                         name, done, items.count, Double(done) / Double(items.count) * 100,
                         duration(elapsed), duration(left)))
        }
    }
    return out
}

let all = try samples(in: trainDir)
guard !all.isEmpty else {
    print("No training data in \(trainDir.path). Run: python3 ml/prepare_dataset.py")
    exit(1)
}

// 10% held out for validation, the same split on every run
var generator = SeededGenerator(seed: 2026)
let shuffled = all.shuffled(using: &generator)
let validationCount = max(1, shuffled.count / 10)
let validationItems = Array(shuffled.prefix(validationCount))
let trainItems = Array(shuffled.dropFirst(validationCount))
let testItems = try samples(in: testDir)
let labels = Set(all.map(\.label))

print("\(labels.count) classes: \(trainItems.count) training, \(validationItems.count) validation, "
    + "\(testItems.count) test images (scene print revision \(revision), \(iterations) iterations)")
let started = Date()
let trainFeatures = try await features(trainItems, name: "train")
let validationFeatures = try await features(validationItems, name: "validation")

print("Training the classifier (up to \(iterations) iterations, usually a few minutes)...")
var configuration = LogisticRegressionClassifier<Float, String>.Configuration()
configuration.maximumIterations = iterations
let classifier = try await LogisticRegressionClassifier<Float, String>(
    labels: labels, configuration: configuration
).fitted(to: trainFeatures, validateOn: validationFeatures) { event in
    // One line per iteration, with the accuracy so far
    let percent = { (key: MetricsKey) -> String in
        (event.metrics[key] as? Double).map { String(format: "%.1f%%", $0 * 100) } ?? "-"
    }
    print("  iteration \(event.itemCount)/\(event.totalItemCount ?? iterations): "
        + "training \(percent(.trainingAccuracy)), validation \(percent(.validationAccuracy))")
}

func accuracy(_ data: [Feature]) async throws -> String {
    var correct = 0
    for item in data where try await classifier.applied(to: item.feature).mostLikelyLabel == item.annotation {
        correct += 1
    }
    return String(format: "%.1f%%", Double(correct) / Double(max(data.count, 1)) * 100)
}

print("Training accuracy:   \(try await accuracy(trainFeatures))")
print("Validation accuracy: \(try await accuracy(validationFeatures))")
if !testItems.isEmpty {
    print("Test accuracy:       \(try await accuracy(try await features(testItems, name: "test")))")
}

let metadata = ModelMetadata(
    description: "Recognises the national side of euro coins and EUR 2 commemoratives. "
        + "Labels: <ISO>-<denomination>-s<series> or cc-<commemorative id>.",
    version: ISO8601DateFormatter().string(from: Date()),
    author: "Euro Coins"
)
try FileManager.default.createDirectory(at: outputURL.deletingLastPathComponent(),
                                        withIntermediateDirectories: true)
if FileManager.default.fileExists(atPath: outputURL.path) {
    try FileManager.default.removeItem(at: outputURL)
}
// The same feature extractor as above, followed by the trained classifier
try ImageFeaturePrint(revision: revision).appending(classifier).export(to: outputURL, metadata: metadata)

let minutes = Int(Date().timeIntervalSince(started) / 60)
print("Saved \(outputURL.path) after \(minutes) min.")
print("Next: npm run ios (or npm run ios:device) to build the app with the new model.")

/// "1 min 05 s"
func duration(_ seconds: TimeInterval) -> String {
    let total = Int(seconds.rounded())
    return total < 60 ? "\(total) s" : String(format: "%d min %02d s", total / 60, total % 60)
}

/// A small deterministic generator (SplitMix64), so the validation split is repeatable
struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64
    init(seed: UInt64) { state = seed }
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}
