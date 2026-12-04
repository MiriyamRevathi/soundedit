"""
Static Python dependency pinning and security hygiene checks for SoundForge backend services.
Verifies exact version pins in requirements.txt, absence of shell=True subprocess calls,
zero hardcoded credentials, and preservation of database-free Django settings.
"""
import re
from pathlib import Path
from typing import Dict, List

PIN_RE = re.compile(r"^[A-Za-z0-9_.\-]+==[A-Za-z0-9_.\-+!]+$")


def validate_requirements_pinning(requirements_path: Path) -> List[str]:
    """Returns a list of error strings for any unpinned or malformed requirement lines."""
    errors: List[str] = []
    if not requirements_path.exists():
        return [f"Missing requirements file: {requirements_path}"]

    lines = requirements_path.read_text(encoding="utf-8").splitlines()
    if not lines:
        return ["requirements.txt must not be empty"]

    for idx, raw in enumerate(lines, start=1):
        stripped = raw.split("#", 1)[0].strip()
        if not stripped:
            continue
        if not PIN_RE.match(stripped):
            errors.append(f"Line {idx} is not strictly pinned with '==': {stripped}")
    return errors


def scan_python_backend_security(backend_dir: Path) -> Dict[str, List[str]]:
    """Checks all Python files under backend_dir for unsafe subprocess flags or hardcoded tokens."""
    findings: List[str] = []
    secret_patterns = [
        re.compile(r"ghp_[A-Za-z0-9]{20,}"),
        re.compile(r"AKIA[0-9A-Z]{16}"),
        re.compile(r"SECRET_KEY\s*=\s*['\"][A-Za-z0-9_\-]{8,}['\"]"),
    ]

    for py_file in sorted(backend_dir.rglob("*.py")):
        if "__pycache__" in py_file.parts or py_file.name == "security_audit.py":
            continue
        text = py_file.read_text(encoding="utf-8")
        if "shell=True" in text:
            findings.append(f"Forbidden shell=True subprocess call in {py_file.name}")
        for pat in secret_patterns:
            if pat.search(text):
                findings.append(f"Potential hardcoded secret detected in {py_file.name}")

    settings_file = backend_dir / "django_app" / "settings.py"
    if settings_file.exists():
        st = settings_file.read_text(encoding="utf-8")
        if "DATABASES = {}" not in st:
            findings.append("django_app/settings.py must explicitly keep DATABASES = {}")

    return {"findings": findings}
