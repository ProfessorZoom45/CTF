# Carry The Flame player accounts

CTF accounts use a username, password, and single-use recovery code. The
Deckbuilder and game settings use the same account from any device. Guest play
stays available. Django handles password hashing, sessions, and form protection.
SQLite stores the accounts and saves on the Oracle VM under the CTF service user.

## GitHub sign-in and administration

Register a GitHub OAuth app for the same HTTPS origin as the player account
site. Set the callback to `https://<account-host>/account/github/callback/`.
Configure `CTF_ACCOUNTS_GITHUB_CLIENT_ID`, `CTF_ACCOUNTS_GITHUB_CLIENT_SECRET`,
and `CTF_ACCOUNTS_GITHUB_REDIRECT_URI` in the private service environment.
The integration requests public GitHub identity and keeps the numeric account
ID and username. It discards the access token after the identity check.
Existing CTF players can link GitHub from Account security after confirming
their CTF password. CTF sign-out ends the local session.

To designate the initial lead, verify the owner's active CTF username, then
run `python manage.py set_lead_admin <exact-username>` as the CTF service
user with its production environment. The command requires an existing player
profile and rejects a second lead. The lead can grant and revoke other
administrators from the dashboard. Administrators can see aggregate account
and deck activity, publish an announcement, and pause new registrations.

Keep the sign-in, Deckbuilder, and Play pages on the same HTTPS origin so that
sync works with cross-site cookies disabled. GitHub remains the source repository
and GitHub Pages can keep serving guest play. After the Oracle release passes
its checks, update the public Account links to the Oracle origin.

## Local smoke test

Use Python 3.10 or later. From this directory, install `requirements.txt` in a
virtual environment, then run these commands in Bash. The development server
binds to loopback and uses a local test database.

```bash
export CTF_ACCOUNTS_DEV=1
python manage.py migrate
python manage.py test
python manage.py runserver 127.0.0.1:8788
```

Open `http://127.0.0.1:8788/account/`. Register a test account, save a deck
and change a Play setting, then sign in again in a separate browser profile.

## Oracle deployment

1. Confirm the existing VM has a supported Python, Caddy, space for the site
   and backups, and room for the service within the existing capacity. Use the
   existing VM and free HTTPS. The deployment requires no paid account provider
   or additional compute instance.
2. Create a system user and group named `ctf-accounts` with no login shell.
   Install the source in `/opt/ctf-accounts/app` with a separate virtual
   environment at `/opt/ctf-accounts/app/.venv`. Install `requirements.txt` in
   that environment. Keep the source writable by the deployer only.
3. Stage the public files from the same CTF git revision into
   `/opt/ctf-accounts/site`. Include the public root HTML, `play_inline.js`,
   `service-worker.js`, `offline-assets.js`, `manifest.json`, `icon-ctf.svg`,
   and the public asset and document directories. Serve the staged web files
   only. Keep app code, virtual environments, environment files, the SQLite
   database, and backups outside that web root.
4. Install `ctf-accounts.env.example` as `/etc/ctf-accounts.env`, owned by
   root with mode `0600`. Fill `CTF_ACCOUNTS_SECRET` with a freshly generated
   strong random value and keep it stable across service restarts. The sample
   origin matches `assets/js/ctf-profile.js`. Update both together if the
   hostname changes. Leave `CTF_ACCOUNTS_DEV` unset in production.
5. Install the three systemd files and enable `ctf-accounts.service` and
   `ctf-accounts-backup.timer`. The service migrates its own database at
   start, stores it in `/var/lib/ctf-accounts`, and listens on loopback
   port `8788`. Check the CTF service journal for migration or startup
   errors.
6. Add the separate site block from `Caddyfile.example` to the VM's existing
   Caddy configuration. Validate the full configuration before reloading
   Caddy. Preserve the Running Late and Forge site blocks. The account
   backend trusts client IP and HTTPS headers only from its local proxy.
7. Verify `/api/accounts/health` over HTTPS. Confirm account creation
   and recovery, sign-in on two devices, deck save/edit/delete, settings
   sync, guest play, and access isolation between test accounts. Confirm
   persistence after restarting just the CTF service and verify the
   Running Late service status again.
8. Before making Oracle the default game origin, verify the existing
   friend-room and Forge services accept the new origin. Add it to their
   authorized origin lists if needed, and smoke-test the existing public
   sites as well. Those services are deployed separately from accounts.

## Backups and older profiles

The daily timer snapshots SQLite using its backup API and checks the copy
before retaining it. The VM keeps 14 days of snapshots. Keep an encrypted
copy off the VM and keep the environment secret in a separate secure
backup. An operator can test a restore by starting a local instance with
the snapshot and the same secret. Keep account backups private.

Old ChatGPT-linked profiles and on-device saves still belong to their
original site or browser. A player can open each old deck in the existing
Deckbuilder, export it, then import and save it on their new account.
Settings can be set again on the Play page. No automatic identity matching
or transfer of old account data runs during rollout.
