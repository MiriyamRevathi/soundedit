"""
SoundForge — Database-Free Django Views & Local Project File Manager.
Provides project CRUD, backup/recovery, audio upload/download, and archive export using only local JSON & WAV files.
"""
import json
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, HttpRequest, HttpResponse, JsonResponse
from django.views.decorators.http import require_http_methods

ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".ogg", ".webm", ".flac", ".m4a"}


def _sanitize_id(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "_", (raw or "").strip()).strip("_")[:64]
    if not cleaned or cleaned == "_SoundLibrary":
        raise ValueError("Invalid project ID")
    return cleaned


def _sanitize_filename(raw: str) -> str:
    base = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(raw or "").name)[:120]
    if not base or base.startswith("."):
        raise ValueError("Invalid filename")
    return base


def _resolve_safe(base: Path, *parts: str) -> Path:
    resolved_base = base.resolve()
    target = (resolved_base.joinpath(*parts)).resolve()
    if target != resolved_base and not target.is_relative_to(resolved_base):
        raise ValueError("Path escapes allowed storage root")
    return target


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

    body = json.loads(request.body.decode("utf-8") or "{}")
    name = str(body.get("name", "Untitled Session")).strip()[:80]
    proj_id = _sanitize_id(name.replace(" ", "_"))
    proj_dir = _resolve_safe(root, proj_id)
    for sub in ("audio", "exports", "assets"):
        _resolve_safe(proj_dir, sub).mkdir(parents=True, exist_ok=True)

    now = datetime.now(timezone.utc).isoformat()
    data = {
        **(body.get("initialData") or {}),
        "id": proj_id,
        "name": name,
        "bpm": int(body.get("bpm", 120)),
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
    safe_id = _sanitize_id(project_id)
    proj_dir = _resolve_safe(root, safe_id)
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
        payload = json.loads(request.body.decode("utf-8"))
        if not isinstance(payload.get("tracks"), list):
            return JsonResponse({"error": "Invalid project payload"}, status=400)
        if json_path.exists():
            shutil.copy2(json_path, backup_path)
        payload["id"] = safe_id
        payload["updatedAt"] = datetime.now(timezone.utc).isoformat()
        tmp_path = _resolve_safe(proj_dir, "project.tmp.json")
        tmp_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        tmp_path.replace(json_path)
        return JsonResponse({"project": payload})

    shutil.rmtree(proj_dir)
    return JsonResponse({"deleted": safe_id})


@require_http_methods(["GET"])
def stream_audio(request: HttpRequest, project_id: str, filename: str) -> HttpResponse:
    safe_id = _sanitize_id(project_id)
    safe_file = _sanitize_filename(filename)
    path = _resolve_safe(settings.PROJECTS_ROOT, safe_id, "audio", safe_file)
    if not path.exists():
        return JsonResponse({"error": "Audio file not found"}, status=404)
    return FileResponse(path.open("rb"), content_type="audio/wav")
