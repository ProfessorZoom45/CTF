import os
import secrets
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured


BASE_DIR = Path(__file__).resolve().parents[1]
DEBUG = os.environ.get("CTF_ACCOUNTS_DEV") == "1"
ALLOWED_HOSTS = os.environ.get("CTF_ACCOUNTS_HOST", "localhost,127.0.0.1").split(",")
SECRET_KEY = os.environ.get("CTF_ACCOUNTS_SECRET", "")
if not SECRET_KEY:
    if not DEBUG:
        raise ImproperlyConfigured("Set CTF_ACCOUNTS_SECRET before starting the service.")
    SECRET_KEY = secrets.token_urlsafe(48)
GITHUB_OAUTH_CLIENT_ID = os.environ.get("CTF_ACCOUNTS_GITHUB_CLIENT_ID", "")
GITHUB_OAUTH_CLIENT_SECRET = os.environ.get("CTF_ACCOUNTS_GITHUB_CLIENT_SECRET", "")
GITHUB_OAUTH_REDIRECT_URI = os.environ.get("CTF_ACCOUNTS_GITHUB_REDIRECT_URI", "")

INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "ctf_accounts",
]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]
ROOT_URLCONF = "ctf_accounts.urls"
WSGI_APPLICATION = "ctf_accounts.wsgi.application"
TEMPLATES = [{
    "BACKEND": "django.template.backends.django.DjangoTemplates",
    "DIRS": [BASE_DIR / "templates"],
    "OPTIONS": {"context_processors": [
        "django.template.context_processors.request",
        "ctf_accounts.github_auth.github_context",
        "ctf_accounts.site_controls.site_controls_context",
    ]},
}]
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": os.environ.get("CTF_ACCOUNTS_DB", BASE_DIR / "accounts.sqlite3"),
        "OPTIONS": {"transaction_mode": "IMMEDIATE", "timeout": 8},
    },
}
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
     "OPTIONS": {"min_length": 12}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]
LOGIN_URL = "/account/"
SESSION_COOKIE_NAME = "ctf_account"
SESSION_COOKIE_AGE = 60 * 60 * 24 * 14
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_NAME = "ctf_csrf"
CSRF_COOKIE_HTTPONLY = True
CSRF_COOKIE_SECURE = not DEBUG
SECURE_SSL_REDIRECT = not DEBUG
SECURE_REFERRER_POLICY = "same-origin"
SECURE_HSTS_SECONDS = 31536000 if not DEBUG else 0
X_FRAME_OPTIONS = "DENY"
DATA_UPLOAD_MAX_MEMORY_SIZE = 32 * 1024
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
CTF_SITE_ROOT = Path(os.environ.get("CTF_SITE_ROOT", BASE_DIR.parents[1]))
