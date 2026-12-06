// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CoinRecognizer",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "CoinRecognizer",
            targets: ["CoinRecognizerPlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")
    ],
    targets: [
        .target(
            name: "CoinRecognizerPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/CoinRecognizerPlugin",
            // CoinClassifier.mlmodel (written by ml/train.swift) is compiled to
            // CoinClassifier.mlmodelc and bundled with the plugin
            resources: [.process("Resources")])
    ]
)
