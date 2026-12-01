import base64
import hashlib
import json
import re
import secrets
from datetime import timedelta
from http.client import HTTPException
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.http import Http404
from django.shortcuts import redirect, render
from django.urls import reverse
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from .forms import ConfirmPasswordForm, SignInForm
from .models import GitHubIdentity, PlayerProfile, RequestLimit
from .site_controls import registration_is_open
from .views import consume_attempt, issue_recovery, start_session


AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
TOKEN_URL = "https://github.com/login/oauth/access_token"
IDENTITY_URL = "https://api.github.com/user"
SESSION_ATTEMPT = "ctf_github_oauth"
STATE_LIFETIME = timedelta(minutes=10)
GITHUB_TIMEOUT = 6
MAX_GITHUB_RESPONSE = 65_536


class GitHubOAuthError(Exception):
    pass


class GitHubRegistrationClosed(GitHubOAuthError):
    pass


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # The token or OAuth client secret must never leave the fixed endpoint.
        return None


def github_configuration(request):
    client_id = getattr(settings, "GITHUB_OAUTH_CLIENT_ID", "")
    client_secret = getattr(settings, "GITHUB_OAUTH_CLIENT_SECRET", "")
    callback = getattr(settings, "GITHUB_OAUTH_REDIRECT_URI", "")
    if not (client_id and client_secret and callback):
        return None

    try:
        parts = urlsplit(callback)
    except ValueError:
        return None
    if parts.username is not None or parts.password is not None or parts.query or parts.fragment:
        return None
    if parts.scheme != "https" and not (
        settings.DEBUG and parts.scheme == "http" and parts.hostname in {"localhost", "127.0.0.1", "::1"}
    ):
        return None
    # The GitHub callback must land on the same canonical origin that issued the session.
    if callback != request.build_absolute_uri(reverse("github_callback")):
        return None
    return client_id, client_secret, callback


def github_context(request):
    return {
        "github_oauth_enabled": github_configuration(request) is not None,
        "github_identity": getattr(request.user, "github_identity", None)
        if request.user.is_authenticated else None,
    }


def github_error(request, message, status):
    signed_in = request.user.is_authenticated
    form = None if signed_in else SignInForm(label_suffix="")
    return render(request, "account.html", {
        "title": "Player Profile" if signed_in else "Sign in",
        "form": form,
        "decks": request.user.playerprofile.decks.all() if signed_in else (),
        "github_error": message,
    }, status=status)


def github_json(request):
    try:
        with build_opener(RejectRedirects()).open(request, timeout=GITHUB_TIMEOUT) as response:
            raw = response.read(MAX_GITHUB_RESPONSE + 1)
        if len(raw) > MAX_GITHUB_RESPONSE:
            raise GitHubOAuthError("GitHub returned an oversized response.")
        payload = json.loads(raw)
    except (OSError, HTTPException, ValueError) as error:
        raise GitHubOAuthError("GitHub could not be reached.") from error
    if not isinstance(payload, dict):
        raise GitHubOAuthError("GitHub returned an invalid response.")
    return payload


def verified_identity(config, code, verifier):
    client_id, client_secret, callback = config
    exchange = github_json(Request(
        TOKEN_URL,
        data=urlencode({
            "client_id": client_id,
            "client_secret": client_secret,
            "code": code,
            "code_verifier": verifier,
            "redirect_uri": callback,
        }).encode("ascii"),
        headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
    ))
    token = exchange.get("access_token")
    token_type = exchange.get("token_type")
    if (
        not isinstance(token_type, str) or token_type.lower() != "bearer"
        or not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,255}", token)
        or exchange.get("scope", "") != ""
    ):
        raise GitHubOAuthError("GitHub did not issue a usable token.")

    identity = github_json(Request(IDENTITY_URL, headers={
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
        "User-Agent": "Carry-The-Flame-Accounts",
    }))
    github_id = identity.get("id")
    login = identity.get("login")
    if (
        type(github_id) is not int or not 0 < github_id < 2**63
        or not isinstance(login, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,39}", login)
    ):
        raise GitHubOAuthError("GitHub did not return a valid account identity.")
    return github_id, login


@never_cache
@require_POST
def github_start(request):
    config = github_configuration(request)
    if config is None:
        raise Http404
    client_id, _, callback = config
    intent = request.POST.get("intent", "signin")
    if intent not in {"signin", "link"}:
        return github_error(request, "Choose how you want to continue with GitHub.", 400)

    if intent == "link":
        if not request.user.is_authenticated:
            return redirect("account")
        if getattr(request.user, "github_identity", None) is not None:
            return github_error(request, "This profile already has a GitHub account linked.", 409)
        if not consume_attempt(request, "github-link", 8, 10):
            return github_error(request, "Too many attempts. Try again in a few minutes.", 429)
        form = ConfirmPasswordForm(request.POST)
        if not form.is_valid() or not request.user.check_password(form.cleaned_data["password"]):
            return github_error(request, "Enter your current password to link GitHub.", 400)
        owner = request.user.pk
    else:
        if request.user.is_authenticated:
            return redirect("account")
        if not consume_attempt(request, "github-signin", 20, 10):
            return github_error(request, "Too many attempts. Try again in a few minutes.", 429)
        owner = None

    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).decode("ascii").rstrip("=")
    request.session[SESSION_ATTEMPT] = {
        "state": state, "verifier": verifier, "owner": owner,
        "expires": (timezone.now() + STATE_LIFETIME).timestamp(),
    }
    authorization = urlencode({
        "client_id": client_id,
        "redirect_uri": callback,
        "state": state,
        "scope": "",
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
    })
    return redirect(f"{AUTHORIZE_URL}?{authorization}")


def claim_callback(request, attempt, state):
    if not attempt or not state or not constant_time_compare(attempt["state"], state):
        return False
    request.session.pop(SESSION_ATTEMPT)
    now = timezone.now()
    owner = request.user.pk if request.user.is_authenticated else None
    if attempt["owner"] != owner or attempt["expires"] < now.timestamp():
        return False

    # Persist this claim so simultaneous callbacks cannot both use the session state.
    key = salted_hmac("ctf-github-callback", state, algorithm="sha256").hexdigest()
    _, claimed = RequestLimit.objects.get_or_create(
        key=key, defaults={"count": 1, "expires": now + STATE_LIFETIME},
    )
    return claimed


def player_username(user_model, github_id, login):
    base = login.lower()[:32]
    if len(base) >= 3 and not user_model.objects.filter(username=base).exists():
        return base
    suffix = f"-gh-{github_id}"
    proposed = f"{base[:32 - len(suffix)]}{suffix}"
    while user_model.objects.filter(username=proposed).exists():
        proposed = f"gh-{secrets.token_hex(8)}"
    return proposed


def github_player(github_id, login, owner):
    with transaction.atomic():
        identity = GitHubIdentity.objects.select_related("user").filter(github_id=github_id).first()
        if owner is not None:
            if identity is not None or GitHubIdentity.objects.filter(user_id=owner.pk).exists():
                raise GitHubOAuthError("GitHub is already linked to a player profile.")
            GitHubIdentity.objects.create(user=owner, github_id=github_id, login=login)
            return owner, None
        if identity is not None:
            if not identity.user.is_active:
                raise GitHubOAuthError("This player profile is unavailable.")
            if identity.login != login:
                identity.login = login
                identity.save(update_fields=["login"])
            return identity.user, None

        if not registration_is_open():
            raise GitHubRegistrationClosed("Player registration is paused. Existing players can still sign in.")
        user_model = get_user_model()
        user = user_model.objects.create_user(username=player_username(user_model, github_id, login))
        profile = PlayerProfile.objects.create(user=user)
        GitHubIdentity.objects.create(user=user, github_id=github_id, login=login)
        return user, issue_recovery(profile)


@never_cache
@require_GET
def github_callback(request):
    config = github_configuration(request)
    if config is None:
        raise Http404
    states = request.GET.getlist("state")
    attempt = request.session.get(SESSION_ATTEMPT)
    if len(states) != 1 or not claim_callback(request, attempt, states[0]):
        return github_error(request, "This GitHub sign-in expired. Start again.", 400)

    codes = request.GET.getlist("code")
    if request.GET.get("error") or len(codes) != 1 or not 1 <= len(codes[0]) <= 512:
        return github_error(request, "GitHub sign-in was cancelled or could not be completed.", 400)
    try:
        github_id, login = verified_identity(config, codes[0], attempt["verifier"])
    except GitHubOAuthError:
        return github_error(request, "GitHub could not verify your account. Please try again.", 502)

    owner = request.user if attempt["owner"] is not None else None
    try:
        user, recovery_code = github_player(github_id, login, owner)
    except GitHubRegistrationClosed as error:
        return github_error(request, str(error), 403)
    except GitHubOAuthError as error:
        return github_error(request, str(error), 409)
    except IntegrityError:
        return github_error(request, "This GitHub sign-in could not be completed. Please try again.", 409)
    if owner is not None:
        return redirect("account_security")
    start_session(request, user)
    if recovery_code is not None:
        return render(request, "account.html", {
            "title": "Save your recovery code",
            "code": recovery_code,
            "recovery_username": user.username,
        }, status=201)
    return redirect("account")
