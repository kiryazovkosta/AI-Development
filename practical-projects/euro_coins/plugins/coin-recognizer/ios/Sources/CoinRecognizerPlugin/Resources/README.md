# Core ML model

`CoinClassifier.mlmodel` in this folder is the trained coin classifier. It is written by
`ml/train.swift` (see `ml/README.md`) and bundled into the iOS app by Swift Package Manager.

Without it the app still builds; the Recognize Coin screen then says that no model is installed.
