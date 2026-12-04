"""
Shared typed request and response schemas for SoundForge Python services
(Flask offline audio microservice and Django local project storage API).
"""
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
import math
import platform
from typing import Any, Dict, List, Optional

SCHEMA_VERSION = "1.0"
APP_VERSION = "1.0.0"
ALLOWED_EXPORT_FORMATS = {"wav", "mp3", "flac", "ogg"}
ALLOWED_BITRATES = {"128k", "192k", "256k", "320k"}


class SchemaValidationError(ValueError):
    """Raised when an incoming API request violates field bounds or type contracts."""

    def __init__(self, message: str, field_name: Optional[str] = None, code: str = "VALIDATION_ERROR"):
        super().__init__(message)
        self.message = message
        self.field_name = field_name
        self.code = code


@dataclass(frozen=True)
class AnalyzeResponse:
    duration: float
    sampleRate: int
    channels: int
    peakDb: float
    rmsDb: float
    crestFactorDb: float
    schemaVersion: str = SCHEMA_VERSION

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class NormalizeRequest:
    targetDb: float = -0.3

    @classmethod
    def from_raw(cls, raw_target_db: Any) -> "NormalizeRequest":
        try:
            val = float(raw_target_db)
        except (TypeError, ValueError) as exc:
            raise SchemaValidationError("targetDb must be a numeric dBFS value", "targetDb") from exc
        if not math.isfinite(val) or val < -48.0 or val > 0.0:
            raise SchemaValidationError("targetDb must be between -48.0 and 0.0 dBFS", "targetDb")
        return cls(targetDb=val)


@dataclass(frozen=True)
class ConvertRequest:
    format: str = "mp3"
    sampleRate: int = 44100
    channels: int = 2
    bitrate: str = "320k"

    @classmethod
    def from_raw(cls, fmt: Any, sample_rate: Any, channels: Any, bitrate: Any) -> "ConvertRequest":
        clean_fmt = str(fmt or "mp3").strip().lower()
        if clean_fmt not in ALLOWED_EXPORT_FORMATS:
            raise SchemaValidationError(f"Unsupported audio format: {clean_fmt}", "format")

        try:
            sr = int(sample_rate)
        except (TypeError, ValueError) as exc:
            raise SchemaValidationError("sampleRate must be an integer", "sampleRate") from exc
        if sr < 8000 or sr > 192000:
            raise SchemaValidationError("sampleRate must be between 8000 and 192000 Hz", "sampleRate")

        try:
            ch = int(channels)
        except (TypeError, ValueError) as exc:
            raise SchemaValidationError("channels must be 1 or 2", "channels") from exc
        if ch not in (1, 2):
            raise SchemaValidationError("channels must be 1 (mono) or 2 (stereo)", "channels")

        clean_br = str(bitrate or "320k").strip().lower()
        if clean_br not in ALLOWED_BITRATES:
            raise SchemaValidationError(f"Unsupported bitrate preset: {clean_br}", "bitrate")

        return cls(format=clean_fmt, sampleRate=sr, channels=ch, bitrate=clean_br)


@dataclass(frozen=True)
class ProjectCreateRequest:
    name: str
    bpm: int = 120
    description: str = ""
    initialData: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_json(cls, payload: Dict[str, Any]) -> "ProjectCreateRequest":
        if not isinstance(payload, dict):
            raise SchemaValidationError("Request body must be a JSON object")
        raw_name = str(payload.get("name", "")).strip()
        if not raw_name:
            raise SchemaValidationError("Project name must not be empty", "name")
        if len(raw_name) > 80:
            raise SchemaValidationError("Project name must be <= 80 characters", "name")

        raw_bpm = payload.get("bpm", 120)
        if isinstance(raw_bpm, bool):
            raise SchemaValidationError("bpm must be a numeric tempo", "bpm")
        try:
            bpm_val = int(round(float(raw_bpm)))
        except (TypeError, ValueError) as exc:
            raise SchemaValidationError("bpm must be a numeric tempo", "bpm") from exc
        if bpm_val < 40 or bpm_val > 260:
            raise SchemaValidationError("bpm must be between 40 and 260", "bpm")

        desc = str(payload.get("description", "")).strip()[:500]
        init = payload.get("initialData") or {}
        if not isinstance(init, dict):
            raise SchemaValidationError("initialData must be an object", "initialData")

        return cls(name=raw_name, bpm=bpm_val, description=desc, initialData=init)


@dataclass(frozen=True)
class ProjectUpdateRequest:
    tracks: List[Dict[str, Any]]
    name: Optional[str] = None
    bpm: Optional[int] = None

    @classmethod
    def from_json(cls, payload: Dict[str, Any]) -> "ProjectUpdateRequest":
        if not isinstance(payload, dict):
            raise SchemaValidationError("Project update body must be a JSON object")
        tracks = payload.get("tracks")
        if not isinstance(tracks, list) or not all(isinstance(t, dict) for t in tracks):
            raise SchemaValidationError("tracks must be an array of track objects", "tracks")

        name_val: Optional[str] = None
        if "name" in payload and payload["name"] is not None:
            name_val = str(payload["name"]).strip()
            if not name_val or len(name_val) > 80:
                raise SchemaValidationError("name must be 1..80 characters", "name")

        bpm_val: Optional[int] = None
        if "bpm" in payload and payload["bpm"] is not None:
            if isinstance(payload["bpm"], bool):
                raise SchemaValidationError("bpm must be an integer between 40 and 260", "bpm")
            try:
                bpm_val = int(round(float(payload["bpm"])))
            except (TypeError, ValueError) as exc:
                raise SchemaValidationError("bpm must be numeric", "bpm") from exc
            if bpm_val < 40 or bpm_val > 260:
                raise SchemaValidationError("bpm must be between 40 and 260", "bpm")

        return cls(tracks=tracks, name=name_val, bpm=bpm_val)


@dataclass(frozen=True)
class ServiceErrorResponse:
    error: str
    code: str = "BAD_REQUEST"
    field: Optional[str] = None
    schemaVersion: str = SCHEMA_VERSION

    def to_dict(self) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "error": self.error,
            "code": self.code,
            "schemaVersion": self.schemaVersion,
        }
        if self.field:
            payload["field"] = self.field
        return payload


@dataclass(frozen=True)
class ServiceHealthResponse:
    status: str
    service: str
    version: str
    database: str = "none"
    checks: Dict[str, bool] = field(default_factory=dict)
    schemaVersion: str = SCHEMA_VERSION

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def build_service_health_payload(
    service: str,
    checks: Optional[Dict[str, bool]] = None,
    version: str = APP_VERSION,
) -> Dict[str, Any]:
    resolved_checks = dict(checks or {})
    overall = "ok" if all(resolved_checks.values()) or not resolved_checks else "degraded"
    return ServiceHealthResponse(
        status=overall,
        service=service,
        version=version,
        database="none",
        checks=resolved_checks,
    ).to_dict()


def build_service_version_payload(
    service: str,
    capabilities: Optional[Dict[str, Any]] = None,
    version: str = APP_VERSION,
) -> Dict[str, Any]:
    return {
        "service": service,
        "version": version,
        "schemaVersion": SCHEMA_VERSION,
        "pythonVersion": platform.python_version(),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "capabilities": dict(capabilities or {}),
    }
