#!/usr/bin/env python3
"""Builds the Create ML training set for the coin classifier from the app's bundled coin images.

Every national-side series (public/assets/coins/catalog.json) and every EUR 2 commemorative coin
(public/assets/commemoratives/catalog.json) becomes one class. There is only one picture per
class, so each picture is turned into many synthetic "photos": the coin is cut out of its white
background, rotated, scaled, tilted, lit differently and put on varied backgrounds, then blurred,
given noise and saved as JPEG, roughly like a phone photo of a coin lying on a table.

Real photos can be added at any time: put them in ml/photos/<label>/ (any JPEG/PNG/HEIC that
Pillow can read). They are copied into the training set as they are and also augmented.

Class labels (folder names) are what the model returns and what the app parses:
  standard coin series   <ISO>-<denomination>-s<series>   e.g. BE-1e-s3, AD-2c-s1
  same design, merged    labels joined with "+"            e.g. DE-1c-s1+DE-2c-s1+DE-5c-s1
  EUR 2 commemorative    cc-<commemorative id>             e.g. cc-2025-mc-marquisat-des-baux
  EUR 2 joint issue      cc-joint-<year>                   e.g. cc-joint-2022 (every country's coin)

Coins that look the same in a photo are one class, because no model can tell them apart:
  - 1, 2 and 5 cent (all copper, only the size differs, which a cropped photo doesn't show) and
    10, 20 and 50 cent (all Nordic gold) of one country and series, when the ECB text describes
    the same design ("1, 2 and 5-cent coins: the oak twig..."; no text means one design too);
  - the countries' versions of an EUR 2 joint issue ("joint" in the commemorative catalog), which
    differ only in the country's name.
The app then lets the user pick the denomination or the country.

Output (git-ignored):
  ml/build/dataset/train/<label>/*.jpg   used for training (Create ML holds out its own validation)
  ml/build/dataset/test/<label>/*.jpg    a few differently seeded images for the evaluation report
  ml/build/labels.json                    label -> human readable name, for checking results

Usage:
  python3 ml/prepare_dataset.py                       # all classes, 40 training images each
  python3 ml/prepare_dataset.py --per-class 60 --test-per-class 5
  python3 ml/prepare_dataset.py --no-commemoratives   # national sides only (295 classes)
  python3 ml/prepare_dataset.py --only BE,BG          # a quick experiment with a few countries

Needs Python 3.9+ with Pillow and NumPy (pip install -r ml/requirements.txt).
"""

from __future__ import annotations

import argparse
import json
import math
import random
import re
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageOps

try:
    # Lets Pillow open iPhone photos (HEIC); without it they are skipped with a message
    from pillow_heif import register_heif_opener
    register_heif_opener()
except ImportError:
    pass

APP_DIR = Path(__file__).resolve().parent.parent
PUBLIC_DIR = APP_DIR / 'public'
COINS_CATALOG = PUBLIC_DIR / 'assets/coins/catalog.json'
COMMEMORATIVES_CATALOG = PUBLIC_DIR / 'assets/commemoratives/catalog.json'
PHOTOS_DIR = APP_DIR / 'ml/photos'
BUILD_DIR = APP_DIR / 'ml/build'

# Create ML scales every image down to its feature extractor's input (299 px for the scene
# print extractor), so larger images only cost disk space and time.
OUTPUT_SIZE = 360
DENOMINATION_NAMES = {
    '1c': '1 cent', '2c': '2 cent', '5c': '5 cent', '10c': '10 cent',
    '20c': '20 cent', '50c': '50 cent', '1e': '1 euro', '2e': '2 euro',
}
PHOTO_SUFFIXES = {'.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif'}


@dataclass
class CoinClass:
    label: str
    name: str
    # One catalog image per coin in the class (several when coins share a design)
    images: list[Path]
    # The single-coin labels in the class; real photos may sit in ml/photos/<any of them>/
    members: list[str]


# Denominations whose coins have the same metal and differ only in size
SAME_METAL = (('1c', '2c', '5c'), ('10c', '20c', '50c'))
DENOMINATION_ORDER = list(DENOMINATION_NAMES)


def design_key(description: str | None) -> str:
    """The ECB text without the coin's value: "The 2 cent coin shows X" -> "the shows x"."""
    text = (description or '').lower()
    text = re.sub(r'\b\d+\s*[- ]?\s*cents?\b', ' ', text)
    text = re.sub(r'\bcoins?\b', ' ', text)
    # Spacing and punctuation vary between otherwise identical texts ("coins:First")
    return ' '.join(re.sub(r'\W+', ' ', text).split())


def load_classes(include_commemoratives: bool, only: set[str] | None) -> list[CoinClass]:
    # (country, series, metal group, years, design) -> [(denomination, label, image)]
    groups: dict[tuple, list[tuple[str, str, Path]]] = {}
    catalog = json.loads(COINS_CATALOG.read_text(encoding='utf-8'))
    for coin in catalog['coins']:
        country = coin['countryCode']
        denomination = coin['denomination']
        if only and country not in only:
            continue
        metal = next((i for i, g in enumerate(SAME_METAL) if denomination in g), None)
        for series in coin['series']:
            image = series['image']
            label = f'{country}-{denomination}-s{series["seriesNo"]}'
            if image.startswith('http'):
                print(f'skipped {label}: image only in Supabase Storage '
                      '(run npm run coins:sync first)', file=sys.stderr)
                continue
            if metal is None:
                key: tuple = (label,)
            else:
                key = (country, series['seriesNo'], metal, series['years'],
                       design_key(coin.get('description')))
            groups.setdefault(key, []).append((denomination, label, PUBLIC_DIR / image))

    classes: list[CoinClass] = []
    for members in groups.values():
        members.sort(key=lambda m: DENOMINATION_ORDER.index(m[0]))
        first = members[0][1]
        country, _, series_no = first.split('-')
        values = '/'.join(DENOMINATION_NAMES[d].split()[0] for d, _, _ in members)
        unit = DENOMINATION_NAMES[members[0][0]].split()[1]
        classes.append(CoinClass(
            '+'.join(label for _, label, _ in members),
            f'{country} {values} {unit} series {series_no[1:]}',
            [image for _, _, image in members],
            [label for _, label, _ in members],
        ))

    if include_commemoratives:
        commemoratives = json.loads(COMMEMORATIVES_CATALOG.read_text(encoding='utf-8'))
        joint: dict[int, list[dict]] = {}
        for coin in commemoratives['coins']:
            if only and coin['countryCode'] not in only:
                continue
            if coin['joint']:
                joint.setdefault(coin['year'], []).append(coin)
                continue
            classes.append(CoinClass(
                f'cc-{coin["id"]}',
                f'{coin["country"]} 2 euro {coin["year"]}: {coin["feature"]}',
                [PUBLIC_DIR / coin['image']],
                [f'cc-{coin["id"]}'],
            ))
        # One joint issue per year so far; the app finds the coins by year
        for year, coins in sorted(joint.items()):
            classes.append(CoinClass(
                f'cc-joint-{year}',
                f'2 euro joint issue {year}: {coins[0]["feature"]} ({len(coins)} coins)',
                [PUBLIC_DIR / c['image'] for c in coins],
                [f'cc-{c["id"]}' for c in coins],
            ))

    for c in classes:
        for image in c.images:
            if not image.exists():
                print(f'skipped {image}: not found', file=sys.stderr)
        c.images = [image for image in c.images if image.exists()]
    return [c for c in classes if c.images]


# ---------------------------------------------------------------------------------------------
# Coin cut-out


def cut_out_coin(path: Path) -> Image.Image:
    """Returns the coin as a square RGBA image with a transparent background.

    The catalog images show the coin on white. The coin is round, so a circular mask fitted to the
    non-white area is cleaner than thresholding (which would also eat the coin's own highlights).
    """
    rgb = Image.open(path).convert('RGB')
    gray = np.asarray(rgb.convert('L'), dtype=np.int16)
    ys, xs = np.nonzero(gray < 235)
    if len(xs) == 0:
        box = (0, 0, rgb.width, rgb.height)
    else:
        box = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    coin = rgb.crop(box)
    side = max(coin.size)
    square = Image.new('RGB', (side, side), (255, 255, 255))
    square.paste(coin, ((side - coin.width) // 2, (side - coin.height) // 2))

    # Slightly inside the edge, so no white halo is left around the rim
    mask = Image.new('L', (side * 4, side * 4), 0)
    inset = side * 4 * 0.012
    ImageDraw.Draw(mask).ellipse((inset, inset, side * 4 - inset, side * 4 - inset), fill=255)
    mask = mask.resize((side, side), Image.LANCZOS)
    square.putalpha(mask)
    return square


# ---------------------------------------------------------------------------------------------
# Backgrounds


def random_color(rng: random.Random, light: bool | None = None) -> tuple[int, int, int]:
    if light is None:
        light = rng.random() < 0.5
    base = rng.randint(150, 250) if light else rng.randint(10, 120)
    tint = [rng.randint(-25, 25) for _ in range(3)]
    return tuple(int(np.clip(base + t, 0, 255)) for t in tint)  # type: ignore[return-value]


def background(rng: random.Random, size: int) -> Image.Image:
    kind = rng.choice(['plain', 'gradient', 'noise', 'wood', 'cloth', 'skin'])
    np_rng = np.random.default_rng(rng.getrandbits(32))
    if kind == 'plain':
        img = Image.new('RGB', (size, size), random_color(rng))
    elif kind == 'gradient':
        a = np.array(random_color(rng), dtype=np.float32)
        b = np.array(random_color(rng), dtype=np.float32)
        angle = rng.uniform(0, math.pi)
        yy, xx = np.mgrid[0:size, 0:size] / size
        t = (np.cos(angle) * xx + np.sin(angle) * yy)
        t = (t - t.min()) / max(t.max() - t.min(), 1e-6)
        img = Image.fromarray((a * (1 - t[..., None]) + b * t[..., None]).astype(np.uint8))
    elif kind == 'noise':
        base = np.array(random_color(rng), dtype=np.float32)
        noise = np_rng.normal(0, rng.uniform(6, 30), (size // 8, size // 8, 1))
        small = Image.fromarray(np.clip(base + noise, 0, 255).astype(np.uint8))
        img = small.resize((size, size), Image.BICUBIC)
    elif kind == 'wood':
        base = np.array([rng.randint(90, 200), rng.randint(60, 140), rng.randint(30, 90)],
                        dtype=np.float32)
        # Drawn 1.5x larger and cropped after rotating, so no empty corners show
        big = int(size * 1.5)
        yy, xx = np.mgrid[0:big, 0:big].astype(np.float32)
        freq = rng.uniform(0.04, 0.15)
        waves = np.sin(yy * freq + 3 * np.sin(xx * 0.01 + rng.uniform(0, 6)))
        grain = np_rng.normal(0, 6, (big, big))
        shade = (waves * rng.uniform(8, 22) + grain)[..., None]
        img = Image.fromarray(np.clip(base + shade, 0, 255).astype(np.uint8))
        img = img.rotate(rng.uniform(0, 180), resample=Image.BILINEAR, expand=False)
        margin = (big - size) // 2
        img = img.crop((margin, margin, margin + size, margin + size))
    elif kind == 'cloth':
        base = np.array(random_color(rng), dtype=np.float32)
        yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
        period = rng.uniform(2.5, 6)
        weave = (np.sin(xx * 2 * math.pi / period) * np.sin(yy * 2 * math.pi / period))
        shade = (weave * rng.uniform(4, 14) + np_rng.normal(0, 4, (size, size)))[..., None]
        img = Image.fromarray(np.clip(base + shade, 0, 255).astype(np.uint8))
    else:  # skin: a coin held in a palm
        base = np.array([rng.randint(170, 240), rng.randint(120, 190), rng.randint(95, 160)],
                        dtype=np.float32)
        noise = np_rng.normal(0, 8, (size // 16, size // 16, 1))
        small = Image.fromarray(np.clip(base + noise, 0, 255).astype(np.uint8))
        img = small.resize((size, size), Image.BICUBIC)
    return img.convert('RGB')


# ---------------------------------------------------------------------------------------------
# Augmentation


def light_coin(coin: Image.Image, rng: random.Random) -> Image.Image:
    """Changes exposure, contrast, colour and adds a soft highlight across the coin."""
    alpha = coin.getchannel('A')
    rgb = coin.convert('RGB')
    rgb = ImageEnhance.Brightness(rgb).enhance(rng.uniform(0.6, 1.3))
    rgb = ImageEnhance.Contrast(rgb).enhance(rng.uniform(0.7, 1.3))
    rgb = ImageEnhance.Color(rgb).enhance(rng.uniform(0.6, 1.3))

    arr = np.asarray(rgb, dtype=np.float32)
    # Colour temperature: warm indoor bulbs to cool daylight
    warm = rng.uniform(-0.12, 0.12)
    arr[..., 0] *= 1 + warm
    arr[..., 2] *= 1 - warm
    # A directional highlight / shadow gradient, like a lamp on one side
    h, w = arr.shape[:2]
    angle = rng.uniform(0, 2 * math.pi)
    yy, xx = np.mgrid[0:h, 0:w] / max(h, w) - 0.5
    ramp = (np.cos(angle) * xx + np.sin(angle) * yy) * rng.uniform(0, 120)
    arr += ramp[..., None]
    # Occasionally a specular spot
    if rng.random() < 0.4:
        cx, cy = rng.uniform(0.2, 0.8) * w, rng.uniform(0.2, 0.8) * h
        r = rng.uniform(0.08, 0.3) * w
        d2 = ((np.arange(w)[None, :] - cx) ** 2 + (np.arange(h)[:, None] - cy) ** 2) / (r * r)
        arr += (np.exp(-d2) * rng.uniform(30, 110))[..., None]
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    out.putalpha(alpha)
    return out


def tilt(coin: Image.Image, rng: random.Random) -> Image.Image:
    """Squashes the coin into an ellipse: a photo taken slightly from the side."""
    squash = rng.uniform(0.82, 1.0)
    w, h = coin.size
    tilted = coin.resize((w, max(1, int(h * squash))), Image.BICUBIC)
    return tilted.rotate(rng.uniform(0, 180), resample=Image.BICUBIC, expand=True)


def augment(coin: Image.Image, rng: random.Random, size: int = OUTPUT_SIZE) -> Image.Image:
    # Any rotation: a coin can lie any way up
    img = coin.rotate(rng.uniform(0, 360), resample=Image.BICUBIC, expand=False)
    img = light_coin(img, rng)
    if rng.random() < 0.6:
        img = tilt(img, rng)

    # The app crops the photo to a square around the coin, so the coin fills most of the frame
    diameter = int(size * rng.uniform(0.62, 1.02))
    scale = diameter / max(img.size)
    img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))),
                     Image.LANCZOS)

    canvas = background(rng, size)
    max_shift = max(0, (size - diameter) // 2) + int(size * 0.04)
    x = (size - img.width) // 2 + rng.randint(-max_shift, max_shift)
    y = (size - img.height) // 2 + rng.randint(-max_shift, max_shift)

    # Soft drop shadow under the coin
    if rng.random() < 0.7:
        shadow = Image.new('L', canvas.size, 0)
        offset = (rng.randint(-8, 8), rng.randint(2, 12))
        shadow.paste(img.getchannel('A'), (x + offset[0], y + offset[1]))
        shadow = shadow.filter(ImageFilter.GaussianBlur(rng.uniform(3, 9)))
        shadow = shadow.point(lambda v: int(v * rng.uniform(0.3, 0.6)))
        canvas = Image.composite(Image.new('RGB', canvas.size, (0, 0, 0)), canvas, shadow)
    canvas.paste(img, (x, y), img)

    # Camera effects
    if rng.random() < 0.5:
        canvas = canvas.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.8)))
    if rng.random() < 0.15:
        # A little motion blur
        canvas = canvas.filter(ImageFilter.BoxBlur(rng.uniform(0.5, 1.5)))
    if rng.random() < 0.6:
        np_rng = np.random.default_rng(rng.getrandbits(32))
        arr = np.asarray(canvas, dtype=np.float32)
        arr += np_rng.normal(0, rng.uniform(2, 10), arr.shape)
        canvas = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    if rng.random() < 0.2:
        canvas = ImageOps.grayscale(canvas).convert('RGB')
        canvas = ImageChops.multiply(canvas, Image.new('RGB', canvas.size, random_color(rng, True)))
    return canvas


# ---------------------------------------------------------------------------------------------


def build_class(job: tuple[CoinClass, int, int, int, Path]) -> int:
    coin_class, per_class, test_per_class, seed, out_dir = job
    rng = random.Random(f'{seed}:{coin_class.label}')
    sources = [cut_out_coin(image) for image in coin_class.images]

    # Photos of any coin in the class, or filed under the class label itself
    photos: list[Image.Image] = []
    for folder in dict.fromkeys([*coin_class.members, coin_class.label]):
        photo_dir = PHOTOS_DIR / folder
        if not photo_dir.is_dir():
            continue
        for p in sorted(photo_dir.iterdir()):
            if p.suffix.lower() in PHOTO_SUFFIXES:
                try:
                    photos.append(ImageOps.exif_transpose(Image.open(p)).convert('RGB'))
                except Exception as error:  # noqa: BLE001 - report and continue
                    print(f'skipped photo {p}: {error}', file=sys.stderr)

    train_dir = out_dir / 'train' / coin_class.label
    test_dir = out_dir / 'test' / coin_class.label
    train_dir.mkdir(parents=True, exist_ok=True)
    count = 0

    # Real photos go in unchanged, plus lightly augmented copies (no cut-out: a photo has its
    # own background already)
    for i, photo in enumerate(photos):
        ImageOps.fit(photo, (OUTPUT_SIZE, OUTPUT_SIZE)).save(train_dir / f'photo{i:03}.jpg',
                                                             quality=92)
        for j in range(4):
            p = photo.rotate(rng.uniform(0, 360), resample=Image.BICUBIC)
            p = ImageEnhance.Brightness(p).enhance(rng.uniform(0.7, 1.25))
            ImageOps.fit(p, (OUTPUT_SIZE, OUTPUT_SIZE), centering=(rng.random(), rng.random())) \
                .save(train_dir / f'photo{i:03}-{j}.jpg', quality=rng.randint(60, 92))
        count += 5

    # A merged class gets more images (each of its coins appears as often as a single coin
    # does in a class of its own, up to 3 times as many), so it isn't underrepresented
    total = per_class * min(len(sources), 3)
    for i in range(total):
        img = augment(sources[i % len(sources)], rng)
        img.save(train_dir / f'synthetic{i:03}.jpg', quality=rng.randint(55, 92))
        count += 1

    if test_per_class:
        test_dir.mkdir(parents=True, exist_ok=True)
        test_rng = random.Random(f'test:{seed}:{coin_class.label}')
        for i in range(test_per_class):
            source = sources[i % len(sources)]
            augment(source, test_rng).save(test_dir / f'test{i:02}.jpg', quality=80)
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--per-class', type=int, default=40,
                        help='synthetic training images per class (default 40)')
    parser.add_argument('--test-per-class', type=int, default=3,
                        help='synthetic test images per class (default 3, 0 to skip)')
    parser.add_argument('--no-commemoratives', action='store_true',
                        help='leave out the EUR 2 commemorative coins')
    parser.add_argument('--only', help='comma separated country codes, e.g. BE,BG')
    parser.add_argument('--seed', type=int, default=2026)
    parser.add_argument('--out', type=Path, default=BUILD_DIR / 'dataset')
    parser.add_argument('--jobs', type=int, default=None, help='worker processes')
    args = parser.parse_args()

    only = {c.strip().upper() for c in args.only.split(',')} if args.only else None
    classes = load_classes(not args.no_commemoratives, only)
    if not classes:
        sys.exit('No classes found.')

    if args.out.exists():
        shutil.rmtree(args.out)
    args.out.mkdir(parents=True)

    print(f'{len(classes)} classes, {args.per_class} synthetic images each -> {args.out}')
    jobs = [(c, args.per_class, args.test_per_class, args.seed, args.out) for c in classes]
    total = 0
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        for done, n in enumerate(pool.map(build_class, jobs, chunksize=4), start=1):
            total += n
            if done % 50 == 0 or done == len(jobs):
                print(f'  {done}/{len(jobs)} classes')

    labels = {c.label: c.name for c in classes}
    (args.out.parent / 'labels.json').write_text(
        json.dumps(labels, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'Done: {total} training images.')


if __name__ == '__main__':
    main()
