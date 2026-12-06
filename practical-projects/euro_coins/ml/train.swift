// Trains the coin image classifier with Create ML and writes the Core ML model into the
// CoinRecognizer Capacitor plugin, where the iOS app bundles it.
//
// Runs on a Mac only (Create ML is part of macOS), from the euro_coins folder:
//
//   swift ml/train.swift                       # after python3 ml/prepare_dataset.py
//   swift ml/train.swift --iterations 40 --revision 1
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
// The model is small (the feature extractor ships with iOS), so it is committed to git.
// Image augmentation is done by prepare_dataset.py. Create ML's own options are left off on
// purpose: its "flip" would mirror the coin, and a mirrored design is a different coin.

import CreateML
import Foundation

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

guard FileManager.default.fileExists(atPath: trainDir.path) else {
    print("No training data in \(trainDir.path). Run: python3 ml/prepare_dataset.py")
    exit(1)
}

let parameters = MLImageClassifier.ModelParameters(
    validation: .split(strategy: .automatic),
    maxIterations: iterations,
    augmentation: [],
    algorithm: .transferLearning(
        featureExtractor: .scenePrint(revision: revision),
        classifier: .logisticRegressor
    )
)

print("Training on \(trainDir.path) (scene print revision \(revision), \(iterations) iterations).")
print("Extracting features takes a while: roughly a few minutes per 10,000 images on Apple silicon.")
let started = Date()
let classifier = try MLImageClassifier(trainingData: .labeledDirectories(at: trainDir),
                                       parameters: parameters)

func percent(_ error: Double) -> String {
    String(format: "%.1f%%", (1 - error) * 100)
}

print("Training accuracy:   \(percent(classifier.trainingMetrics.classificationError))")
print("Validation accuracy: \(percent(classifier.validationMetrics.classificationError))")

if FileManager.default.fileExists(atPath: testDir.path) {
    let evaluation = classifier.evaluation(on: .labeledDirectories(at: testDir))
    print("Test accuracy:       \(percent(evaluation.classificationError))")
}

let metadata = MLModelMetadata(
    author: "Euro Coins",
    shortDescription: "Recognises the national side of euro coins and EUR 2 commemoratives. "
        + "Labels: <ISO>-<denomination>-s<series> or cc-<commemorative id>.",
    version: ISO8601DateFormatter().string(from: Date())
)

try FileManager.default.createDirectory(at: outputURL.deletingLastPathComponent(),
                                        withIntermediateDirectories: true)
if FileManager.default.fileExists(atPath: outputURL.path) {
    try FileManager.default.removeItem(at: outputURL)
}
try classifier.write(to: outputURL, metadata: metadata)

let minutes = Int(Date().timeIntervalSince(started) / 60)
print("Saved \(outputURL.path) after \(minutes) min.")
print("Next: npm run ios (or npm run ios:device) to build the app with the new model.")
