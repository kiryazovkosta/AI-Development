#!/usr/bin/env bash
# Builds the training set and trains the Core ML coin classifier (macOS only).
# Run from anywhere: bash ml/train.sh [prepare_dataset.py options] [-- train.swift options]
#   bash ml/train.sh
#   bash ml/train.sh --per-class 60 -- --revision 1
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ "$(uname)" != "Darwin" ]]; then
  echo "Create ML runs on macOS only. prepare_dataset.py alone works anywhere." >&2
  exit 1
fi

prepare_args=()
train_args=()
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--" ]]; then
    shift
    train_args=("$@")
    break
  fi
  prepare_args+=("$1")
  shift
done

if [[ ! -x ml/.venv/bin/python ]]; then
  echo "Creating the Python environment in ml/.venv"
  python3 -m venv ml/.venv
fi
ml/.venv/bin/python -m pip install --quiet --upgrade pip
ml/.venv/bin/python -m pip install --quiet -r ml/requirements.txt

# -u: progress lines appear at once, also when the output goes to a file
ml/.venv/bin/python -u ml/prepare_dataset.py ${prepare_args[@]+"${prepare_args[@]}"}
# Compiled with optimisations rather than run in the `swift` interpreter
swiftc -O ml/train.swift -o ml/build/train
ml/build/train ${train_args[@]+"${train_args[@]}"}
