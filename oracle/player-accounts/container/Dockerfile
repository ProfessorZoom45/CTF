# syntax=docker/dockerfile:1
FROM caddy:2.11.9-alpine AS proxy
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CTF_ACCOUNTS_DB=/var/lib/ctf-accounts/accounts.sqlite3 \
    CTF_SITE_ROOT=/opt/ctf-accounts/site \
    XDG_DATA_HOME=/tmp/caddy-data \
    XDG_CONFIG_HOME=/tmp/caddy-config \
    PORT=8080 \
    CTF_TRUSTED_PROXY_CIDRS="127.0.0.1/32 ::1/128"

RUN apt-get update \
    && apt-get install --no-install-recommends -y tini util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 ctf \
    && useradd --uid 10001 --gid ctf --no-create-home ctf \
    && install -d -m 0700 -o ctf -g ctf /var/lib/ctf-accounts \
    && install -d -m 0755 -o ctf -g ctf /opt/ctf-accounts/site

COPY --from=proxy /usr/bin/caddy /usr/local/bin/caddy
WORKDIR /opt/ctf-accounts/app
COPY oracle/player-accounts/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY oracle/player-accounts/manage.py oracle/player-accounts/serve.py oracle/player-accounts/backup.py ./
COPY oracle/player-accounts/ctf_accounts/ ./ctf_accounts/
COPY oracle/player-accounts/templates/ ./templates/
COPY oracle/player-accounts/container/ ./container/

COPY --chown=ctf:ctf *.html play_inline.js offline-assets.js service-worker.js manifest.json icon-ctf.svg /opt/ctf-accounts/site/
COPY --chown=ctf:ctf assets/ /opt/ctf-accounts/site/assets/
COPY --chown=ctf:ctf images/ /opt/ctf-accounts/site/images/
COPY --chown=ctf:ctf docs/ /opt/ctf-accounts/site/docs/
COPY --chown=ctf:ctf ALPHA/alphasubmit.html ALPHA/forge-review-data.json /opt/ctf-accounts/site/ALPHA/
COPY --chown=ctf:ctf ALPHA/docs/ /opt/ctf-accounts/site/ALPHA/docs/
COPY --chown=ctf:ctf ALPHA/pdfs/ /opt/ctf-accounts/site/ALPHA/pdfs/

USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD python -c 'import os, urllib.request; urllib.request.urlopen("http://127.0.0.1:" + os.environ["PORT"] + "/api/accounts/health", timeout=4).close()'
ENTRYPOINT ["/usr/bin/tini", "--", "/bin/bash", "/opt/ctf-accounts/app/container/start.sh"]
