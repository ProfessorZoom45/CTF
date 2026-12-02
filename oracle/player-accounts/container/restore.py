import base64
import hashlib
import os
import re
import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from preflight import DATABASE


def verify_snapshot(snapshot, expected_sha256):
    with snapshot.open("rb") as file:
        actual_sha256 = hashlib.file_digest(file, "sha256").hexdigest()
    if actual_sha256 != expected_sha256:
        raise ValueError("The staged account database does not match the approved SHA-256 checksum.")

    with closing(sqlite3.connect(snapshot.as_uri() + "?mode=ro&immutable=1", uri=True)) as connection:
        if connection.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("The staged account database failed its SQLite integrity check.")
        has_account_schema = connection.execute(
            "SELECT 1 FROM django_migrations WHERE app = ? AND name = ?",
            ("ctf_accounts", "0001_initial"),
        ).fetchone()
        connection.execute("SELECT 1 FROM ctf_accounts_playerprofile LIMIT 1").fetchone()
    if has_account_schema is None:
        raise ValueError("The staged SQLite database does not contain the initial CTF account migration.")


def install_snapshot(source, expected_sha256, encoding, database):
    if database.exists() or database.is_symlink():
        return

    marker = database.parent / ".ctf-accounts-mode"
    if marker.is_symlink() or (marker.exists() and marker.read_text(encoding="ascii").strip() != "restored"):
        raise ValueError("The persistent volume was initialized in a different mode.")
    for suffix in ("-wal", "-shm", "-journal"):
        sidecar = database.with_name(database.name + suffix)
        if sidecar.exists() or sidecar.is_symlink():
            raise ValueError("Resolve existing SQLite journal files before importing an account database.")

    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix=".ctf-import-", dir=database.parent, delete=False) as target:
            temporary = Path(target.name)
            with source.open("rb") as snapshot:
                if encoding == "base64":
                    base64.decode(snapshot, target)
                else:
                    shutil.copyfileobj(snapshot, target)
            target.flush()
            os.fsync(target.fileno())

        verify_snapshot(temporary, expected_sha256)
        os.link(temporary, database)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)

    print("Restored the verified SQLite snapshot to the persistent account volume.")


def restore_from_environment():
    source = os.environ.get("CTF_ACCOUNTS_IMPORT_FILE", "")
    expected_sha256 = os.environ.get("CTF_ACCOUNTS_IMPORT_SHA256", "")
    encoding = os.environ.get("CTF_ACCOUNTS_IMPORT_ENCODING", "")
    if not (source or expected_sha256 or encoding):
        return
    if os.environ.get("CTF_ACCOUNTS_MODE") != "restored":
        raise ValueError("Account database import requires restored mode.")
    if DATABASE.exists() or DATABASE.is_symlink():
        return
    if not source or re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256) is None:
        raise ValueError("Set the mounted account database import file and its SHA-256 checksum together.")
    if encoding not in {"", "raw", "base64"}:
        raise ValueError("Account database import encoding must be raw or base64.")

    install_snapshot(Path(source), expected_sha256.lower(), encoding, DATABASE)


if __name__ == "__main__":
    try:
        restore_from_environment()
    except ValueError as error:
        raise SystemExit(f"CTF account import refused: {error}") from None
    except (OSError, sqlite3.DatabaseError):
        raise SystemExit("CTF account import failed while reading or installing the SQLite snapshot.") from None
