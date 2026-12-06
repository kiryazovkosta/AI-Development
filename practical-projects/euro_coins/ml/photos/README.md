# Real coin photos

Optional extra training photos, one folder per model label:

    ml/photos/BG-1e-s1/IMG_0001.jpg
    ml/photos/cc-2025-mc-marquisat-des-baux/IMG_0002.heic

Labels are `<ISO>-<denomination>-s<series>` for national sides and `cc-<commemorative id>`
for EUR 2 commemoratives; `ml/build/labels.json` (written by `prepare_dataset.py`) lists them all.
Crop each photo roughly to a square around the coin. See TRAIN_MODEL.md.
