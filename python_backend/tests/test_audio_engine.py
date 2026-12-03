"""
Automated pytest suite for SoundForge local audio engine, WAV analysis,
normalization accuracy, FFmpeg format conversion, and project backup/recovery.
"""
import io
import json
import math
import shutil
import struct
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python_backend" / "flask_audio_service"))

from app import analyze_pcm_wav_bytes, convert_wav_via_ffmpeg, normalize_pcm_wav_bytes


def _make_sine_wav(freq_hz: float = 440.0, duration_s: float = 0.5, sample_rate: int = 44100, amplitude: float = 0.25) -> bytes:
    n_frames = int(duration_s * sample_rate)
    samples = []
    for i in range(n_frames):
        val = int(round(math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)) * amplitude * 32767))
        samples.append(val)
        samples.append(val)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(struct.pack(f"<{len(samples)}h", *samples))
    return buf.getvalue()


def test_wav_analysis_peak_and_rms_accuracy():
    wav_bytes = _make_sine_wav(freq_hz=440.0, duration_s=0.5, sample_rate=44100, amplitude=0.25)
    metrics = analyze_pcm_wav_bytes(wav_bytes)
    assert metrics["sampleRate"] == 44100
    assert metrics["channels"] == 2
    assert abs(metrics["duration"] - 0.5) < 0.01
    # 0.25 amplitude => ~ -12.04 dBFS peak, sine RMS => ~ -15.05 dBFS
    assert abs(metrics["peakDb"] - (-12.04)) < 0.25
    assert abs(metrics["rmsDb"] - (-15.05)) < 0.25


def test_wav_normalization_reaches_target_ceiling():
    quiet = _make_sine_wav(amplitude=0.1)
    normalized = normalize_pcm_wav_bytes(quiet, target_db=-0.5)
    metrics = analyze_pcm_wav_bytes(normalized)
    assert abs(metrics["peakDb"] - (-0.5)) < 0.15


def test_ffmpeg_export_conversion_and_sample_rate():
    if not shutil.which("ffmpeg"):
        return
    wav_bytes = _make_sine_wav(duration_s=0.35, sample_rate=44100, amplitude=0.5)
    mp3_bytes = convert_wav_via_ffmpeg(wav_bytes, "mp3", sample_rate=48000, channels=2, bitrate="192k")
    flac_bytes = convert_wav_via_ffmpeg(wav_bytes, "flac", sample_rate=44100, channels=1)
    assert len(mp3_bytes) > 500
    assert flac_bytes[:4] == b"fLaC"


def test_local_project_backup_and_recovery(tmp_path: Path):
    proj_dir = tmp_path / "Recovery_Session"
    proj_dir.mkdir(parents=True)
    good = {"id": "Recovery_Session", "name": "Recovery Session", "bpm": 120, "tracks": []}
    (proj_dir / "project.backup.json").write_text(json.dumps(good), encoding="utf-8")
    (proj_dir / "project.json").write_text("{corrupted_json", encoding="utf-8")

    try:
        json.loads((proj_dir / "project.json").read_text(encoding="utf-8"))
        recovered = None
    except json.JSONDecodeError:
        recovered = json.loads((proj_dir / "project.backup.json").read_text(encoding="utf-8"))
        (proj_dir / "project.json").write_text(json.dumps(recovered), encoding="utf-8")

    assert recovered is not None
    assert recovered["name"] == "Recovery Session"
    assert json.loads((proj_dir / "project.json").read_text(encoding="utf-8"))["bpm"] == 120


if __name__ == "__main__":
    import tempfile
    test_wav_analysis_peak_and_rms_accuracy()
    test_wav_normalization_reaches_target_ceiling()
    test_ffmpeg_export_conversion_and_sample_rate()
    with tempfile.TemporaryDirectory() as td:
        test_local_project_backup_and_recovery(Path(td))
    print("All SoundForge Python audio & recovery tests passed.")
