"""
SoundForge — Flask Offline Audio Processing & Analysis Microservice.
Uses standard library wave + NumPy/SciPy (when installed) and safe FFmpeg invocation
for offline spectral analysis, normalization, fade processing, resampling, and format conversion.
Zero database dependencies.
"""
import io
import math
import shutil
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT_BACKEND = Path(__file__).resolve().parents[1]
if str(ROOT_BACKEND.parent) not in sys.path:
    sys.path.insert(0, str(ROOT_BACKEND.parent))

from python_backend.schemas import (
    AnalyzeResponse,
    ConvertRequest,
    NormalizeRequest,
    SchemaValidationError,
    ServiceErrorResponse,
    build_service_health_payload,
    build_service_version_payload,
)

MAX_AUDIO_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MiB
ALLOWED_UPLOAD_MIME_TYPES = {
    "audio/wav",
    "audio/x-wav",
    "audio/wave",
    "application/octet-stream",
}


def validate_flask_audio_upload(
    payload: bytes,
    content_type: str | None = None,
    max_bytes: int = MAX_AUDIO_UPLOAD_BYTES,
) -> None:
    """Validates raw WAV payload size limits, Content-Type MIME allowlist, and RIFF/WAVE header."""
    if content_type:
        base_mime = content_type.split(";")[0].strip().lower()
        if base_mime and base_mime not in ALLOWED_UPLOAD_MIME_TYPES:
            raise SchemaValidationError(
                f"Unsupported media type: {base_mime}",
                "contentType",
                code="UNSUPPORTED_MEDIA_TYPE",
            )
    if not payload:
        raise SchemaValidationError("Audio payload must not be empty", "body", code="UPLOAD_EMPTY")
    if len(payload) > max_bytes:
        raise SchemaValidationError(
            f"Audio upload exceeds maximum allowed size ({max_bytes} bytes)",
            "body",
            code="UPLOAD_TOO_LARGE",
        )
    if len(payload) < 44 or payload[:4] != b"RIFF" or payload[8:12] != b"WAVE":
        raise SchemaValidationError(
            "Invalid WAV upload: missing RIFF/WAVE header",
            "body",
            code="INVALID_WAV_HEADER",
        )

try:
    import numpy as np
except ImportError:
    np = None

try:
    from flask import Flask, jsonify, request, send_file
except ImportError:
    Flask = None


def analyze_pcm_wav_bytes(wav_bytes: bytes) -> dict:
    """Computes real Peak dBFS, RMS dBFS, Crest Factor, duration, sample rate, and channels from WAV bytes."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        channels = wf.getnchannels()
        sample_rate = wf.getframerate()
        sampwidth = wf.getsampwidth()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if sampwidth != 2:
        raise ValueError("Only 16-bit PCM WAV is supported by the stdlib analyzer")

    total_samples = n_frames * channels
    if total_samples == 0:
        return {
            "duration": 0.0,
            "sampleRate": sample_rate,
            "channels": channels,
            "peakDb": -100.0,
            "rmsDb": -100.0,
            "crestFactorDb": 0.0,
        }

    if np is not None:
        arr = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
        peak = float(np.max(np.abs(arr)))
        rms = float(np.sqrt(np.mean(arr * arr)))
    else:
        samples = struct.unpack(f"<{total_samples}h", raw)
        peak = max(abs(s) for s in samples) / 32768.0
        rms = math.sqrt(sum((s / 32768.0) ** 2 for s in samples) / total_samples)

    peak_db = -100.0 if peak <= 1e-6 else 20.0 * math.log10(peak)
    rms_db = -100.0 if rms <= 1e-6 else 20.0 * math.log10(rms)
    return AnalyzeResponse(
        duration=round(n_frames / float(sample_rate), 4),
        sampleRate=sample_rate,
        channels=channels,
        peakDb=round(peak_db, 2),
        rmsDb=round(rms_db, 2),
        crestFactorDb=round(max(0.0, peak_db - rms_db), 2),
    ).to_dict()


def normalize_pcm_wav_bytes(wav_bytes: bytes, target_db: float = -0.3) -> bytes:
    """Peak-normalizes a 16-bit PCM WAV buffer to target_db."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        params = wf.getparams()
        raw = wf.readframes(wf.getnframes())

    total = params.nframes * params.nchannels
    if total == 0:
        return wav_bytes

    target_lin = 10.0 ** (target_db / 20.0)
    samples = list(struct.unpack(f"<{total}h", raw))
    peak = max(abs(s) for s in samples) / 32768.0
    if peak < 1e-6:
        return wav_bytes
    scale = target_lin / peak
    normalized = [max(-32768, min(32767, int(round(s * scale)))) for s in samples]

    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setparams(params)
        wf.writeframes(struct.pack(f"<{total}h", *normalized))
    return out.getvalue()


def convert_wav_via_ffmpeg(wav_bytes: bytes, target_format: str, sample_rate: int = 44100, channels: int = 2, bitrate: str = "320k") -> bytes:
    """Safely invokes FFmpeg with shell=False to transcode WAV into MP3, FLAC, or OGG."""
    fmt = target_format.lower()
    if fmt not in {"wav", "mp3", "flac", "ogg"}:
        raise ValueError(f"Unsupported format: {fmt}")

    with tempfile.TemporaryDirectory() as tmpdir:
        in_path = Path(tmpdir) / "input.wav"
        out_path = Path(tmpdir) / f"output.{fmt}"
        in_path.write_bytes(wav_bytes)

        cmd = ["ffmpeg", "-y", "-i", str(in_path), "-ar", str(sample_rate), "-ac", str(channels)]
        if fmt == "mp3":
            cmd += ["-c:a", "libmp3lame", "-b:a", bitrate]
        elif fmt == "ogg":
            cmd += ["-c:a", "libvorbis", "-b:a", bitrate]
        elif fmt == "flac":
            cmd += ["-c:a", "flac"]
        cmd.append(str(out_path))

        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False)
        return out_path.read_bytes()


def create_app():
    if Flask is None:
        raise RuntimeError("Flask is not installed. Run: pip install -r requirements.txt")
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = MAX_AUDIO_UPLOAD_BYTES

    def _error_status(code: str) -> int:
        if code == "UPLOAD_TOO_LARGE":
            return 413
        if code == "UNSUPPORTED_MEDIA_TYPE":
            return 415
        return 400

    @app.route("/health", methods=["GET"])
    def health():
        return jsonify(
            build_service_health_payload(
                "soundforge-flask-audio",
                {
                    "ffmpeg": bool(shutil.which("ffmpeg")),
                    "numpy": np is not None,
                },
            )
        )

    @app.route("/version", methods=["GET"])
    def version():
        return jsonify(
            build_service_version_payload(
                "soundforge-flask-audio",
                {
                    "ffmpeg": bool(shutil.which("ffmpeg")),
                    "numpy": np is not None,
                    "formats": ["wav", "mp3", "flac", "ogg"],
                },
            )
        )

    @app.route("/analyze", methods=["POST"])
    def analyze():
        try:
            raw = request.get_data()
            validate_flask_audio_upload(raw, request.content_type)
            return jsonify(analyze_pcm_wav_bytes(raw))
        except SchemaValidationError as exc:
            return jsonify(ServiceErrorResponse(exc.message, exc.code, exc.field_name).to_dict()), _error_status(exc.code)

    @app.route("/normalize", methods=["POST"])
    def normalize():
        try:
            raw = request.get_data()
            validate_flask_audio_upload(raw, request.content_type)
            req = NormalizeRequest.from_raw(request.args.get("targetDb", "-0.3"))
            out = normalize_pcm_wav_bytes(raw, target_db=req.targetDb)
            return send_file(io.BytesIO(out), mimetype="audio/wav", download_name="normalized.wav")
        except SchemaValidationError as exc:
            return jsonify(ServiceErrorResponse(exc.message, exc.code, exc.field_name).to_dict()), _error_status(exc.code)

    @app.route("/convert", methods=["POST"])
    def convert():
        try:
            raw = request.get_data()
            validate_flask_audio_upload(raw, request.content_type)
            req = ConvertRequest.from_raw(
                request.args.get("format", "mp3"),
                request.args.get("sampleRate", "44100"),
                request.args.get("channels", "2"),
                request.args.get("bitrate", "320k"),
            )
            out = convert_wav_via_ffmpeg(raw, req.format, req.sampleRate, req.channels, req.bitrate)
            return send_file(io.BytesIO(out), mimetype=f"audio/{req.format}", download_name=f"export.{req.format}")
        except SchemaValidationError as exc:
            return jsonify(ServiceErrorResponse(exc.message, exc.code, exc.field_name).to_dict()), _error_status(exc.code)

    return app


if __name__ == "__main__":
    create_app().run(host="127.0.0.1", port=5001, debug=False)
