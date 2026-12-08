"""Use the application's non-debug settings only inside the disposable trial."""
from pathlib import Path

from hms_backend.settings import *  # noqa: F401,F403

if (DEBUG or DATABASES["default"]["NAME"] != "django_trial"
        or DATABASES["default"]["HOST"] != "db" or (Path(BASE_DIR) / ".env").exists()):
    raise RuntimeError("The lab load trial requires its own isolated PostgreSQL and settings")
# Discard application logs in this synthetic run. The HTTP and SQL assertions inspect
# durable audit events separately. Application logs can otherwise contain raw identifiers.
LOGGING = {"version": 1, "disable_existing_loggers": False,
           "handlers": {"discard": {"class": "logging.NullHandler"}},
           "root": {"handlers": ["discard"], "level": "WARNING"}}
EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
