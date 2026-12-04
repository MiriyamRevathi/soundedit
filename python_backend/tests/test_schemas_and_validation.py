"""Tests for SoundForge shared Python service request/response schemas (PR 091+)."""
import sys
from pathlib import Path
import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from python_backend.schemas import (
    AnalyzeResponse,
    ConvertRequest,
    NormalizeRequest,
    ProjectCreateRequest,
    ProjectUpdateRequest,
    SchemaValidationError,
    ServiceErrorResponse,
)


def test_shared_python_service_schemas_validate_bounds():
    norm = NormalizeRequest.from_raw("-1.5")
    assert norm.targetDb == -1.5
    with pytest.raises(SchemaValidationError):
        NormalizeRequest.from_raw("2.0")

    conv = ConvertRequest.from_raw("FLAC", "48000", "2", "320k")
    assert conv.format == "flac"
    assert conv.sampleRate == 48000
    with pytest.raises(SchemaValidationError):
        ConvertRequest.from_raw("exe", 44100, 2, "320k")
    with pytest.raises(SchemaValidationError):
        ConvertRequest.from_raw("mp3", 999999, 2, "320k")

    proj = ProjectCreateRequest.from_json({"name": "Session Alpha", "bpm": 128})
    assert proj.name == "Session Alpha"
    assert proj.bpm == 128
    with pytest.raises(SchemaValidationError):
        ProjectCreateRequest.from_json({"name": " ", "bpm": 120})
    with pytest.raises(SchemaValidationError):
        ProjectCreateRequest.from_json({"name": "Test", "bpm": 999})

    upd = ProjectUpdateRequest.from_json({"tracks": [{"id": "t1"}], "bpm": 140})
    assert upd.bpm == 140
    with pytest.raises(SchemaValidationError):
        ProjectUpdateRequest.from_json({"tracks": "not-a-list"})

    resp = AnalyzeResponse(1.5, 48000, 2, -1.0, -14.0, 13.0).to_dict()
    assert resp["schemaVersion"] == "1.0"
    err = ServiceErrorResponse("Bad format", field="format").to_dict()
    assert err["field"] == "format"


def test_flask_upload_size_mime_and_riff_validation():
    sys.path.insert(0, str(ROOT / "python_backend" / "flask_audio_service"))
    from app import validate_flask_audio_upload

    fake_wav = b"RIFF" + (40).to_bytes(4, "little") + b"WAVEfmt " + b"\x00" * 32
    validate_flask_audio_upload(fake_wav, "audio/wav; charset=binary", max_bytes=1024)

    with pytest.raises(SchemaValidationError) as exc_mime:
        validate_flask_audio_upload(fake_wav, "text/html")
    assert exc_mime.value.code == "UNSUPPORTED_MEDIA_TYPE"

    with pytest.raises(SchemaValidationError) as exc_size:
        validate_flask_audio_upload(fake_wav, "audio/wav", max_bytes=16)
    assert exc_size.value.code == "UPLOAD_TOO_LARGE"

    with pytest.raises(SchemaValidationError) as exc_empty:
        validate_flask_audio_upload(b"", "audio/wav")
    assert exc_empty.value.code == "UPLOAD_EMPTY"

    with pytest.raises(SchemaValidationError) as exc_hdr:
        validate_flask_audio_upload(b"MZ_NOT_A_WAV" + b"\x00" * 40, "audio/wav")
    assert exc_hdr.value.code == "INVALID_WAV_HEADER"


def test_django_endpoint_input_validators(tmp_path: Path):
    from python_backend.django_app.validators import (
        parse_json_request_body,
        resolve_safe_path,
        sanitize_id,
        validate_audio_filename,
        validate_project_create_payload,
        validate_project_update_payload,
    )

    assert sanitize_id("Demo Session 1") == "Demo_Session_1"
    with pytest.raises(SchemaValidationError):
        sanitize_id("_SoundLibrary")
    with pytest.raises(SchemaValidationError):
        sanitize_id("   ")

    assert validate_audio_filename("kick_take_1.wav") == "kick_take_1.wav"
    with pytest.raises(SchemaValidationError):
        validate_audio_filename("payload.exe")

    with pytest.raises(SchemaValidationError):
        resolve_safe_path(tmp_path, "..", "etc", "passwd")

    with pytest.raises(SchemaValidationError):
        parse_json_request_body(b"{bad_json")
    with pytest.raises(SchemaValidationError):
        parse_json_request_body(b"[1, 2, 3]")

    created = validate_project_create_payload(b'{"name": "Synth Mix", "bpm": 124}')
    assert created.name == "Synth Mix"
    assert created.bpm == 124

    updated = validate_project_update_payload(b'{"tracks": [{"id": "t1", "clips": []}], "bpm": 130}')
    assert len(updated.tracks) == 1


def test_service_health_and_version_payloads():
    from python_backend.schemas import (
        APP_VERSION,
        build_service_health_payload,
        build_service_version_payload,
    )

    healthy = build_service_health_payload("soundforge-flask-audio", {"ffmpeg": True, "numpy": True})
    assert healthy["status"] == "ok"
    assert healthy["version"] == APP_VERSION
    assert healthy["database"] == "none"

    degraded = build_service_health_payload("soundforge-flask-audio", {"ffmpeg": False, "numpy": True})
    assert degraded["status"] == "degraded"

    ver = build_service_version_payload("soundforge-django-storage", {"database": "none"})
    assert ver["service"] == "soundforge-django-storage"
    assert ver["version"] == APP_VERSION
    assert "pythonVersion" in ver
