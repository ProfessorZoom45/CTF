# Portable CTF accounts deployment

The image serves the Django account service through Caddy and keeps Account,
Play and Deckbuilder on one HTTPS origin for session cookies and deck saves.
The GitHub Pages site, online referee, Forge review inbox, Outlook mail worker
and Discord bot use separate deployments.

## Build and configure

Use the repository root as the Docker build context and
`oracle/player-accounts/container/Dockerfile` as the Dockerfile.

```sh
docker build -f oracle/player-accounts/container/Dockerfile -t ctf-accounts .
```

Run one replica. Attach a persistent volume directly at
`/var/lib/ctf-accounts`, writable by UID and GID `10001` and inaccessible to
other workloads. Set the host's reverse proxy to preserve the browser's Host
header, terminate HTTPS and forward to the container's HTTP port `8080`.
Expose the container port only through that HTTPS ingress. Use
`/api/accounts/health` for the readiness check.

| Setting | Value |
| --- | --- |
| `CTF_ACCOUNTS_HOST` | The exact public hostname, without a scheme, port, or path. On Northflank the container can use its assigned hostname automatically when the service has one public `code.run` host. |
| `CTF_ACCOUNTS_MODE` | `sandbox` for an isolated disposable account store or `restored` after staging a verified production backup. |
| `CTF_ACCOUNTS_SECRET` | A new secret for sandbox, or the original Django secret for production. Store it in the provider's secret settings. The original secret is required for existing recovery codes. |
| `PORT` | The container's internal HTTP port. The default is `8080`. |
| `CTF_TRUSTED_PROXY_CIDRS` | Optional, space-separated CIDRs of verified ingress proxies that correctly append the actual connecting address to `X-Forwarded-For`. The default trusts loopback only. |

With the default proxy settings, public requests routed through a remote ingress
can share a sign-in rate-limit bucket. Verify the provider's client-address
handling at the new origin before exposing the account service to players.
Keep the default while staging if the ingress network is unknown.

Northflank's public HTTP ingress overwrites `X-Envoy-External-Address`.
Private traffic can supply that header, so staging must verify the ingress
boundary and the per-client rate-limit buckets before using that header.
The package trusts only the configured ingress CIDRs and uses
`X-Forwarded-For`. Use a verified ingress configuration before cutover.
[Northflank networking](https://northflank.com/docs/v1/application/network/networking-on-northflank)

For GitHub sign-in, set `CTF_ACCOUNTS_GITHUB_CLIENT_ID`,
`CTF_ACCOUNTS_GITHUB_CLIENT_SECRET` and `CTF_ACCOUNTS_GITHUB_REDIRECT_URI`
together. The callback is
`https://<public-hostname>/account/github/callback/`. Leave all three unset
when OAuth registration is pending.

## Restore and verify

1. Recover the latest Oracle SQLite backup, check its timestamp and verify
   that it contains the expected production accounts and decks. Transfer the
   backup and original Django secret through private channels.
2. Stage the SQLite backup as `/var/lib/ctf-accounts/accounts.sqlite3` on a
   fresh production volume. Use `restored` mode. Startup checks SQLite
   integrity and applies any pending migrations. An existing sandbox volume
   stays sandbox-only. Keep real signup and save traffic away from the new
   host until the production snapshot is restored and the cutoff is agreed.
3. Confirm account behavior at the new HTTPS hostname. Check sign-in,
   recovery, sign-out, saved decks and settings from separate sessions,
   admin permissions, and restarts with the same volume. Check the public
   static pages and the service worker. Keep the public homepage, Play,
   Deckbuilder, and shared assets cacheable. Keep account and profile
   responses out of the shared cache.
4. Confirm the hosted online referee and Forge accept the new origin before
   switching the public Account link. Publish the exact new hostname in the
   GitHub Pages account links when both services pass.
5. Keep one writable production account service during cutover. Schedule
   off-host private backups and test restoring one. The existing
   `python backup.py` command takes a consistent snapshot under the mounted
   volume's `backups/` directory.

Test the package with an empty persistent sandbox volume and a disposable
secret before using any production files.

## Northflank Free Sandbox

Use `northflank-staging.json` in the Northflank template editor for the Default
Free project. It creates one minimum-size service and a single-writer NVMe
volume. The provider generates the staging secret. Run the template once and
verify that the service is healthy and test decks survive a restart.
The template leaves existing resources alone on subsequent runs.
