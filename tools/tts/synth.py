"""Local TTS sidecar. Reads JSON lines {"id", "text", "out"} on stdin, writes a wav per request
and answers with one JSON line {"id", "ok", "error"?} on stdout. Logs go to stderr."""
import argparse
import json
import sys

import soundfile as sf
from kokoro_onnx import Kokoro


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--voices", required=True)
    ap.add_argument("--voice", default="af_sarah")
    args = ap.parse_args()

    kokoro = Kokoro(args.model, args.voices)
    print(json.dumps({"ready": True}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        try:
            samples, sample_rate = kokoro.create(req["text"], voice=args.voice, speed=1.0, lang="en-us")
            sf.write(req["out"], samples, sample_rate)
            print(json.dumps({"id": req["id"], "ok": True}), flush=True)
        except Exception as e:  # report and keep serving
            print(json.dumps({"id": req["id"], "ok": False, "error": str(e)}), flush=True)


if __name__ == "__main__":
    main()
