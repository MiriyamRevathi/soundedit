"""
Pure-Python endpoint input validators for SoundForge database-free Django views.
"""
import json
import re
from pathlib import Path
from typing import Any, Dict

from python_backend.schemas import (
    ProjectCreateRequest,
    ProjectUpdateRequest,
    SchemaValidationError,
)

ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".ogg", ".webm", ".flac", ".m4a"}
MAX_JSON_BODY_BYTES = 15 * 1024 * 1024  # 15 MiB


def sanitize_id(raw: str) -> str:
    stripped = (raw or "").strip()
    if stripped.startswith("_"):
        raise SchemaValidationError("Reserved project ID prefix", "project_id", code="INVALID_PROJECT_ID")
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "_", stripped).strip("_")[:64]
    if not cleaned or cleaned == "_SoundLibrary":
        raise SchemaValidationError("Invalid project ID", "project_id", code="INVALID_PROJECT_ID")
    return cleaned


def sanitize_filename(raw: str) -> str:
    base = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(raw or "").name)[:120]
    if not base or base.startswith(".") or ".." in base:
        raise SchemaValidationError("Invalid filename", "filename", code="INVALID_FILENAME")
    return base


def validate_audio_filename(raw: str) -> str:
    safe_file = sanitize_filename(raw)
    ext = Path(safe_file).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        raise SchemaValidationError(
            f"Unsupported audio file extension: {ext or '(none)'}",
            "filename",
            code="UNSUPPORTED_EXTENSION",
        )
    return safe_file


def resolve_safe_path(base: Path, *parts: str) -> Path:
    resolved_base = base.resolve()
    target = (resolved_base.joinpath(*parts)).resolve()
    if target != resolved_base and not target.is_relative_to(resolved_base):
        raise SchemaValidationError("Path escapes allowed storage root", "path", code="PATH_ESCAPE")
    return target


def parse_json_request_body(raw_bytes: bytes, max_bytes: int = MAX_JSON_BODY_BYTES) -> Dict[str, Any]:
    if len(raw_bytes) > max_bytes:
        raise SchemaValidationError(
            f"JSON payload exceeds limit ({max_bytes} bytes)",
            "body",
            code="PAYLOAD_TOO_LARGE",
        )
    try:
        parsed = json.loads(raw_bytes.decode("utf-8") or "{}")
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SchemaValidationError(f"Malformed JSON body: {exc}", "body", code="INVALID_JSON") from exc
    if not isinstance(parsed, dict):
        raise SchemaValidationError("JSON root must be an object", "body", code="INVALID_JSON")
    return parsed


def validate_project_create_payload(raw_bytes: bytes) -> ProjectCreateRequest:
    return ProjectCreateRequest.from_json(parse_json_request_body(raw_bytes))


def validate_project_update_payload(raw_bytes: bytes) -> ProjectUpdateRequest:
    return ProjectUpdateRequest.from_json(parse_json_request_body(raw_bytes))
