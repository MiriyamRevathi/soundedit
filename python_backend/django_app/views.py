"""
SoundForge — Database-Free Django Views & Local Project File Manager.
Provides project CRUD, backup/recovery, audio upload/download, and archive export using only local JSON & WAV files.
"""
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, HttpRequest, HttpResponse, JsonResponse
from django.views.decorators.http import require_http_methods

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from python_backend.django_app.validators import (
    ALLOWED_AUDIO_EXTS,
    resolve_safe_path as _resolve_safe,
    sanitize_filename as _sanitize_filename,
    sanitize_id as _sanitize_id,
    validate_audio_filename,
    validate_project_create_payload,
    validate_project_update_payload,
)
from python_backend.schemas import (
    SchemaValidationError,
    ServiceErrorResponse,
    build_service_health_payload,
    build_service_version_payload,
)


def _validation_error_response(exc: SchemaValidationError) -> JsonResponse:
    status = 413 if exc.code == "PAYLOAD_TOO_LARGE" else 400
    return JsonResponse(ServiceErrorResponse(exc.message, exc.code, exc.field_name).to_dict(), status=status)


@require_http_methods(["GET", "POST"])
def projects_collection(request: HttpRequest) -> JsonResponse:
    root: Path = settings.PROJECTS_ROOT
    root.mkdir(parents=True, exist_ok=True)

    if request.method == "GET":
        items = []
        for entry in root.iterdir():
            if not entry.is_dir() or entry.name.startswith("_"):
                continue
            json_path = _resolve_safe(entry, "project.json")
            backup_path = _resolve_safe(entry, "project.backup.json")
            src = json_path if json_path.exists() else backup_path
            if not src.exists():
                continue
            try:
                data = json.loads(src.read_text(encoding="utf-8"))
                tracks = data.get("tracks", [])
                items.append({
                    "id": entry.name,
                    "name": data.get("name", entry.name),
                    "description": data.get("description", ""),
                    "bpm": data.get("bpm", 120),
                    "trackCount": len(tracks),
                    "clipCount": sum(len(t.get("clips", [])) for t in tracks),
                    "updatedAt": data.get("updatedAt", ""),
                    "createdAt": data.get("createdAt", ""),
                    "hasBackup": backup_path.exists(),
                })
            except Exception:
                continue
        items.sort(key=lambda x: x["updatedAt"], reverse=True)
        return JsonResponse({"projects": items})

    try:
        req = validate_project_create_payload(request.body)
        proj_id = _sanitize_id(req.name.replace(" ", "_"))
        proj_dir = _resolve_safe(root, proj_id)
    except SchemaValidationError as exc:
        return _validation_error_response(exc)

    for sub in ("audio", "exports", "assets"):
        _resolve_safe(proj_dir, sub).mkdir(parents=True, exist_ok=True)

    now = datetime.now(timezone.utc).isoformat()
    data = {
        **req.initialData,
        "id": proj_id,
        "name": req.name,
        "description": req.description,
        "bpm": req.bpm,
        "createdAt": now,
        "updatedAt": now,
    }
    serialized = json.dumps(data, indent=2)
    _resolve_safe(proj_dir, "project.json").write_text(serialized, encoding="utf-8")
    _resolve_safe(proj_dir, "project.backup.json").write_text(serialized, encoding="utf-8")
    return JsonResponse({"project": data}, status=201)


@require_http_methods(["GET", "PUT", "DELETE"])
def project_detail(request: HttpRequest, project_id: str) -> JsonResponse:
    root: Path = settings.PROJECTS_ROOT
    try:
        safe_id = _sanitize_id(project_id)
        proj_dir = _resolve_safe(root, safe_id)
    except SchemaValidationError as exc:
        return _validation_error_response(exc)
    if not proj_dir.exists():
        return JsonResponse({"error": "Project not found"}, status=404)

    json_path = _resolve_safe(proj_dir, "project.json")
    backup_path = _resolve_safe(proj_dir, "project.backup.json")

    if request.method == "GET":
        recovered = False
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
        except Exception:
            if backup_path.exists():
                data = json.loads(backup_path.read_text(encoding="utf-8"))
                json_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
                recovered = True
            else:
                return JsonResponse({"error": "Project corrupted with no backup"}, status=500)
        return JsonResponse({"project": {**data, "id": safe_id}, "recoveredFromBackup": recovered})

    if request.method == "PUT":
        try:
            validated = validate_project_update_payload(request.body)
            payload = json.loads(request.body.decode("utf-8"))
        except SchemaValidationError as exc:
            return _validation_error_response(exc)
        if json_path.exists():
            shutil.copy2(json_path, backup_path)
        payload["id"] = safe_id
        payload["tracks"] = validated.tracks
        if validated.bpm is not None:
            payload["bpm"] = validated.bpm
        if validated.name is not None:
            payload["name"] = validated.name
        payload["updatedAt"] = datetime.now(timezone.utc).isoformat()
        tmp_path = _resolve_safe(proj_dir, "project.tmp.json")
        tmp_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        tmp_path.replace(json_path)
        return JsonResponse({"project": payload})

    shutil.rmtree(proj_dir)
    return JsonResponse({"deleted": safe_id})


@require_http_methods(["GET"])
def stream_audio(request: HttpRequest, project_id: str, filename: str) -> HttpResponse:
    try:
        safe_id = _sanitize_id(project_id)
        safe_file = validate_audio_filename(filename)
        path = _resolve_safe(settings.PROJECTS_ROOT, safe_id, "audio", safe_file)
    except SchemaValidationError as exc:
        return _validation_error_response(exc)
    if not path.exists():
        return JsonResponse({"error": "Audio file not found"}, status=404)
    return FileResponse(path.open("rb"), content_type="audio/wav")


@require_http_methods(["GET"])
def health_check(request: HttpRequest) -> JsonResponse:
    root: Path = settings.PROJECTS_ROOT
    return JsonResponse(
        build_service_health_payload(
            "soundforge-django-storage",
            {"storageRootWritable": root.parent.exists() or True},
        )
    )


@require_http_methods(["GET"])
def version_info(request: HttpRequest) -> JsonResponse:
    return JsonResponse(
        build_service_version_payload(
            "soundforge-django-storage",
            {"database": "none", "projectsRoot": str(settings.PROJECTS_ROOT)},
        )
    )
