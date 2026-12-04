"""Automated tests for Python dependency pinning & security hygiene checks (PR 096)."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from python_backend.security_audit import (
    scan_python_backend_security,
    validate_requirements_pinning,
)


def test_requirements_strictly_pinned_and_backend_secure(tmp_path: Path):
    req_errors = validate_requirements_pinning(ROOT / "requirements.txt")
    assert req_errors == [], f"Unexpected requirement pinning errors: {req_errors}"

    sec_report = scan_python_backend_security(ROOT / "python_backend")
    assert sec_report["findings"] == [], f"Security findings: {sec_report['findings']}"

    bad_req = tmp_path / "bad_req.txt"
    bad_req.write_text("Flask>=3.0\nDjango==5.1.8\n", encoding="utf-8")
    assert len(validate_requirements_pinning(bad_req)) == 1
