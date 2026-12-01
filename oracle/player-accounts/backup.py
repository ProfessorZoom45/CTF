import os
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path


def back_up(source, destination, now):
    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
    output = destination / f"ctf-accounts-{now:%Y%m%dT%H%M%SZ}.sqlite3"
    temporary = output.with_suffix(".tmp")
    try:
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as original, closing(
            sqlite3.connect(temporary)
        ) as copy:
            original.backup(copy)
            if copy.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                raise RuntimeError("SQLite backup integrity check failed")
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    cutoff = (now - timedelta(days=14)).timestamp()
    for snapshot in destination.glob("ctf-accounts-*.sqlite3"):
        if snapshot.stat().st_mtime < cutoff:
            snapshot.unlink()
    return output


if __name__ == "__main__":
    database = Path(os.environ["CTF_ACCOUNTS_DB"]).resolve(strict=True)
    back_up(database, database.parent / "backups", datetime.now(timezone.utc))
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "ctf_accounts.settings")

    import django
    from django.utils import timezone as django_timezone

    django.setup()
    from ctf_accounts.models import RequestLimit

    RequestLimit.objects.filter(expires__lte=django_timezone.now()).delete()
