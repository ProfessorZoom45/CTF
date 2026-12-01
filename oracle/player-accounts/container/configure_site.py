import argparse
import re
from pathlib import Path


PREVIOUS_ORIGIN = "https://ctf-play.193-122-174-254.sslip.io"
ACCOUNT_FILES = ("index.html", "play.html", "deckbuilder.html", "assets/js/ctf-profile.js")
DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", re.ASCII)


def configure_site(site_root, hostname):
    labels = hostname.split(".")
    if len(hostname) > 253 or len(labels) < 2 or not all(DNS_LABEL.fullmatch(label) for label in labels):
        raise ValueError("CTF_ACCOUNTS_HOST must be one lowercase public DNS hostname.")
    origin = f"https://{hostname}"
    files = []
    for relative_path in ACCOUNT_FILES:
        path = site_root / relative_path
        content = path.read_bytes()
        if PREVIOUS_ORIGIN.encode("ascii") not in content and origin.encode("ascii") not in content:
            raise ValueError(f"The expected CTF account links were missing from {relative_path}.")
        files.append((path, content))
    for path, content in files:
        updated = content.replace(PREVIOUS_ORIGIN.encode("ascii"), origin.encode("ascii"))
        if updated != content:
            path.write_bytes(updated)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Configure same-origin CTF account links in a staged public site.")
    parser.add_argument("site_root", type=Path)
    parser.add_argument("hostname")
    arguments = parser.parse_args()
    try:
        configure_site(arguments.site_root, arguments.hostname)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
