import ipaddress
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path


DATA_DIR = Path("/var/lib/ctf-accounts")
DATABASE = DATA_DIR / "accounts.sqlite3"
SITE_ROOT = "/opt/ctf-accounts/site"
HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def verify_configuration():
    host = os.environ.get("CTF_ACCOUNTS_HOST", "")
    if len(host) > 253 or "." not in host or not all(HOST_LABEL.fullmatch(label) for label in host.split(".")):
        raise ValueError("Set CTF_ACCOUNTS_HOST to the single public HTTPS hostname.")
    port = os.environ.get("PORT", "")
    if not re.fullmatch(r"[0-9]{4,5}", port) or not 1024 <= int(port) <= 65535 or int(port) == 8788:
        raise ValueError("Set PORT to an unprivileged port other than the internal account port 8788.")
    secret = os.environ.get("CTF_ACCOUNTS_SECRET", "")
    if len(secret) < 32 or any(character.isspace() for character in secret):
        raise ValueError("Set CTF_ACCOUNTS_SECRET to the original production secret or a new sandbox secret.")
    if os.environ.get("CTF_ACCOUNTS_DEV", "0") != "0":
        raise ValueError("The account container requires production settings.")
    if os.environ.get("CTF_ACCOUNTS_DB") != str(DATABASE) or os.environ.get("CTF_SITE_ROOT") != SITE_ROOT:
        raise ValueError("Use the fixed container database and static root paths.")
    networks = os.environ.get("CTF_TRUSTED_PROXY_CIDRS", "").split()
    if not networks:
        raise ValueError("Configure a trusted proxy CIDR or retain the loopback-only default.")
    for network in networks:
        try:
            prefix_length = ipaddress.ip_network(network).prefixlen
        except ValueError:
            raise ValueError("Set CTF_TRUSTED_PROXY_CIDRS to a space-separated list of ingress CIDRs.") from None
        if prefix_length == 0:
            raise ValueError("Trust only the proven ingress proxy ranges.")
    oauth = [os.environ.get(f"CTF_ACCOUNTS_GITHUB_{key}", "") for key in ("CLIENT_ID", "CLIENT_SECRET", "REDIRECT_URI")]
    if any(oauth) and (not all(oauth) or oauth[2] != f"https://{host}/account/github/callback/"):
        raise ValueError("Set all three GitHub OAuth settings and use the public callback URL.")


def verify_restore():
    if not DATABASE.is_file() or DATABASE.is_symlink():
        raise ValueError("Place the verified production SQLite backup on the persistent volume before starting.")
    with closing(sqlite3.connect(DATABASE.as_uri() + "?mode=ro", uri=True)) as connection:
        if connection.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("SQLite integrity check failed.")
        migration = connection.execute(
            "SELECT 1 FROM django_migrations WHERE app = ? AND name = ?",
            ("ctf_accounts", "0001_initial"),
        ).fetchone()
        if migration is None:
            raise ValueError("The database is missing the initial CTF account migration.")
        connection.execute("SELECT 1 FROM ctf_accounts_playerprofile LIMIT 1").fetchone()


def prepare_database():
    mode = os.environ.get("CTF_ACCOUNTS_MODE", "")
    if mode not in {"restored", "sandbox"}:
        raise ValueError("Select restored mode after verifying the production backup, or explicitly select sandbox mode.")
    marker = DATA_DIR / ".ctf-accounts-mode"
    if marker.is_symlink() or DATABASE.is_symlink():
        raise ValueError("The mode marker and database must be real files on the persistent volume.")
    if marker.exists() and marker.read_text(encoding="ascii").strip() != mode:
        raise ValueError("The volume was initialized in a different mode. Use a separate volume.")
    if mode == "restored":
        verify_restore()
    elif not marker.exists() and DATABASE.exists():
        raise ValueError("Sandbox mode requires an empty volume when first initialized.")
    if not marker.exists():
        marker.write_text(mode + "\n", encoding="ascii")


if __name__ == "__main__":
    try:
        verify_configuration()
        prepare_database()
    except (OSError, ValueError, sqlite3.Error) as error:
        raise SystemExit(f"CTF account startup refused: {error}") from None
