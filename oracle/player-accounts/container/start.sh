#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ -z ${CTF_ACCOUNTS_HOST:-} && ${NF_HOSTS:-} == *.code.run && $NF_HOSTS != *,* ]]; then
    export CTF_ACCOUNTS_HOST="$NF_HOSTS"
fi

state=/var/lib/ctf-accounts
if ! awk -v state="$state" '$5 == state { found = 1 } END { exit !found }' /proc/self/mountinfo; then
    printf 'Mount a persistent account volume at %s before starting.\n' "$state" >&2
    exit 1
fi

exec 9>"$state/.ctf-accounts.lock"
if ! flock -n 9; then
    printf 'Another CTF account container already holds the database volume.\n' >&2
    exit 1
fi

set +x
load_secret_file() {
    local name=$1
    local file_name=${name}_FILE
    local source=${!file_name:-}
    if [[ -z $source ]]; then
        return
    fi
    if [[ -n ${!name:-} || ! -f $source || ! -r $source ]]; then
        printf 'Set only one source for %s and ensure its mounted file is readable.\n' "$name" >&2
        exit 1
    fi
    local value
    value=$(<"$source")
    export "$name=$value"
}
load_secret_file CTF_ACCOUNTS_SECRET
load_secret_file CTF_ACCOUNTS_GITHUB_CLIENT_SECRET

python container/restore.py
python container/preflight.py
python container/configure_site.py "$CTF_SITE_ROOT" "$CTF_ACCOUNTS_HOST"
caddy validate --config container/Caddyfile --adapter caddyfile
python manage.py migrate --noinput

python serve.py &
accounts_pid=$!
caddy run --config container/Caddyfile --adapter caddyfile &
proxy_pid=$!

stop_services() {
    kill -TERM "$accounts_pid" "$proxy_pid" 2>/dev/null || true
    wait "$accounts_pid" "$proxy_pid" 2>/dev/null || true
}
trap 'stop_services; exit 143' TERM
trap 'stop_services; exit 130' INT

status=0
wait -n "$accounts_pid" "$proxy_pid" || status=$?
stop_services
if (( status == 0 )); then
    exit 1
fi
exit "$status"
