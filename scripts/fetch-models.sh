#!/usr/bin/env bash
# Usage: bash scripts/fetch-models.sh whisper|kokoro
set -euo pipefail
cd "$(dirname "$0")/.."

fetch() { # url dest
  mkdir -p "$(dirname "$2")"
  if [ -s "$2" ]; then echo "already present: $2"; return; fi
  echo "downloading $2"
  curl -L --fail --progress-bar -o "$2.part" "$1"
  mv "$2.part" "$2"
}

case "${1:-}" in
  whisper)
    # whisper.cpp ggml models (MIT-licensed weights from OpenAI Whisper)
    fetch "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin" models/whisper/ggml-small.en.bin
    ;;
  *)
    echo "usage: bash scripts/fetch-models.sh whisper|kokoro" >&2
    exit 2
    ;;
esac
