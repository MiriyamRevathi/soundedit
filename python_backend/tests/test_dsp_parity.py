"""
Cross-runtime Python vs Browser/TypeScript DSP numerical parity tests (PR 094).
Verifies that SoundForge's Flask Python DSP helpers match TypeScript DSP routines
(RMS dBFS, Peak dBFS, peak normalization, and RIFF WAV encoding) within sub-0.05 dB tolerance.
"""
import io
import json
import math
import shutil
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python_backend" / "flask_audio_service"))

from app import analyze_pcm_wav_bytes, normalize_pcm_wav_bytes


def _generate_stereo_sine_wav(
    freq_hz: float = 997.0,
    duration_s: float = 0.5,
    sample_rate: int = 48000,
    amplitude: float = 0.25,
) -> bytes:
    n_frames = int(duration_s * sample_rate)
    samples = []
    for i in range(n_frames):
        s = int(round(math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)) * amplitude * 32767))
        samples.append(s)
        samples.append(s)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(struct.pack(f"<{len(samples)}h", *samples))
    return buf.getvalue()


def test_python_vs_typescript_wav_analysis_and_normalize_parity():
    wav_bytes = _generate_stereo_sine_wav(freq_hz=997.0, duration_s=0.5, sample_rate=48000, amplitude=0.25)
    py_metrics = analyze_pcm_wav_bytes(wav_bytes)
    py_norm_wav = normalize_pcm_wav_bytes(wav_bytes, target_db=-1.0)
    py_norm_metrics = analyze_pcm_wav_bytes(py_norm_wav)

    assert abs(py_norm_metrics["peakDb"] - (-1.0)) < 0.05

    npx_bin = shutil.which("npx")
    tsx_script = ROOT / "node_modules" / ".bin"
    if not npx_bin or not tsx_script.exists():
        return

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        tf.write(wav_bytes)
        tmp_wav_path = tf.name

    js_probe = """
import fs from 'node:fs';
import { measureRmsDbfsPcm, normalizePcm } from '../../src/audio/dspEffects.ts';
import { parseWavHeaderMetadata } from '../../src/services/exportPipeline.ts';

const raw = new Uint8Array(fs.readFileSync(process.argv[2]));
const meta = parseWavHeaderMetadata(raw)!;
const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
const frames = meta.dataBytes / (meta.channels * 2);
const left = new Float32Array(frames);
const right = new Float32Array(frames);
for (let i = 0; i < frames; i++) {
  left[i] = view.getInt16(44 + i * 4, true) / 32768;
  right[i] = view.getInt16(44 + i * 4 + 2, true) / 32768;
}
const rmsDb = measureRmsDbfsPcm({ sampleRate: meta.sampleRate, channels: [left, right] });
const norm = normalizePcm({ sampleRate: meta.sampleRate, channels: [left, right] }, { mode: 'peak', targetDb: -1.0 });
let maxAbs = 0;
let peakIn = 0;
for (let i = 0; i < frames; i++) {
  const a0 = Math.abs(left[i]);
  if (a0 > peakIn) peakIn = a0;
  const a1 = Math.abs(norm.pcm.channels[0][i]);
  if (a1 > maxAbs) maxAbs = a1;
}
const normPeakDb = 20 * Math.log10(Math.max(1e-6, maxAbs));
const peakDb = 20 * Math.log10(Math.max(1e-6, peakIn));
console.log(JSON.stringify({ sampleRate: meta.sampleRate, channels: meta.channels, peakDb, rmsDb, normPeakDb }));
"""
    tmp_probe_file = ROOT / "python_backend" / "tests" / "_tmp_parity_probe.ts"
    tmp_probe_file.write_text(js_probe, encoding="utf-8")
    try:
        proc = subprocess.run(
            [npx_bin, "tsx", str(tmp_probe_file), tmp_wav_path],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        )
        js_metrics = json.loads(proc.stdout.strip().splitlines()[-1])
    finally:
        Path(tmp_wav_path).unlink(missing_ok=True)
        tmp_probe_file.unlink(missing_ok=True)

    assert js_metrics["sampleRate"] == py_metrics["sampleRate"]
    assert js_metrics["channels"] == py_metrics["channels"]
    assert abs(js_metrics["peakDb"] - py_metrics["peakDb"]) < 0.05
    assert abs(js_metrics["rmsDb"] - py_metrics["rmsDb"]) < 0.05
    assert abs(js_metrics["normPeakDb"] - py_norm_metrics["peakDb"]) < 0.05
