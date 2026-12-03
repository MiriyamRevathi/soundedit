"""
SoundForge — Database-Free Django Configuration.
Strictly enforces zero database engines, no Django ORM, no DB-backed sessions, and no admin.
"""
import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
PROJECTS_ROOT = Path(os.environ.get("SOUNDFORGE_PROJECTS_DIR", BASE_DIR.parent.parent / "SoundForgeProjects")).resolve()

# Ephemeral signing key per runtime if env var is unset (no hardcoded literal secrets)
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY") or secrets.token_hex(32)
DEBUG = os.environ.get("DJANGO_DEBUG", "false").lower() == "true"
ALLOWED_HOSTS = ["127.0.0.1", "localhost"]

INSTALLED_APPS = [
    "django.contrib.staticfiles",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
]

ROOT_URLCONF = "urls"

# Explicitly zero databases configured
DATABASES = {}

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR.parent.parent / "dist"],
        "APP_DIRS": False,
        "OPTIONS": {"context_processors": []},
    }
]

STATIC_URL = "/assets/"
STATICFILES_DIRS = [BASE_DIR.parent.parent / "dist" / "assets"]
USE_TZ = True
