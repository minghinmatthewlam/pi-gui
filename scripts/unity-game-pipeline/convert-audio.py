#!/usr/bin/env python3
"""Convert an audio file (ogg/wav/flac/mp3) to 16-bit mono/stereo PCM WAV.

Usage: python Tools/GamePipeline/convert-audio.py <input> <output.wav>
Requires Python package soundfile (`python -m pip install soundfile`).
"""
import argparse
import sys

try:
    import soundfile
except ImportError:  # pragma: no cover - environment guidance
    print(
        "ERROR: soundfile is required: python -m pip install soundfile",
        file=sys.stderr,
    )
    sys.exit(1)


def main() -> int:
    parser = argparse.ArgumentParser(description="Convert audio to 16-bit PCM WAV")
    parser.add_argument("input")
    parser.add_argument("output")
    args = parser.parse_args()
    data, sample_rate = soundfile.read(args.input, always_2d=True)
    soundfile.write(args.output, data, sample_rate, subtype="PCM_16")
    print(f"OK: wrote {args.output} ({len(data)} frames @ {sample_rate} Hz)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
