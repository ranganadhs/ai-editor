#!/usr/bin/env bash
# Usage: bash scripts/fetch-models.sh whisper|kokoro
set -euo pipefail
cd "$(dirname "$0")/.."

fetch() { # url dest
  mkdir -p "$(dirname "$2")"
  if [ -s "$2" ]; then echo "already present: $2"; return; fi
  echo "downloading $2"
  # resume partial downloads; abort and retry when the connection stalls
  curl -L --fail --progress-bar -C - --retry 8 --retry-delay 2 --retry-all-errors \
    --speed-time 30 --speed-limit 20000 -o "$2.part" "$1"
  mv "$2.part" "$2"
}

case "${1:-}" in
  whisper)
    # whisper.cpp ggml models (MIT-licensed weights from OpenAI Whisper)
    fetch "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin" models/whisper/ggml-small.en.bin
    ;;
  kokoro)
    # Kokoro-82M ONNX (model: Apache-2.0, kokoro-onnx: MIT)
    base="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1"
    fetch "$base/kokoro-v1.0.onnx" models/kokoro/kokoro-v1.0.onnx
    fetch "$base/voices-v1.0.bin" models/kokoro/voices-v1.0.bin
    ;;
  *)
    echo "usage: bash scripts/fetch-models.sh whisper|kokoro" >&2
    exit 2
    ;;
esac
