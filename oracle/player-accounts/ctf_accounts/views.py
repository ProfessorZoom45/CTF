import json
import re
import secrets
import unicodedata
import uuid
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout, update_session_auth_hash
from django.contrib.auth.decorators import login_required
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.db import DatabaseError, IntegrityError, connection, transaction
from django.http import Http404, JsonResponse
from django.middleware.csrf import get_token
from django.shortcuts import redirect, render
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac
from django.views import static
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST, require_http_methods

from .forms import ChangePasswordForm, ConfirmPasswordForm, RecoveryForm, SignInForm, SignUpForm
from .models import Deck, PlayerProfile, RequestLimit
from .site_controls import registration_is_open


MAX_DECKS = 24
MAX_JSON_BYTES = 12_000
CARD_ID = re.compile(r"[a-z0-9_][a-z0-9_-]{0,95}", re.ASCII | re.IGNORECASE)
BOOLEAN_PREFS = {"cardArt", "contrast", "motion", "compact", "clarity", "watchMode"}
NUMERIC_PREFS = {"scale": range(75, 131, 5), "logMax": {50, 100, 200, 500}}
SECTION_LIMITS = {"main": 60, "fusion": 15, "side": 15}
PUBLIC_DIRECTORIES = {"assets", "images", "ALPHA", "pdfs", "docs"}
PUBLIC_ROOT_FILES = {"service-worker.js", "offline-assets.js", "play_inline.js", "manifest.json", "icon-ctf.svg"}


def consume_attempt(request, action, limit, minutes):
    address = request.META.get("REMOTE_ADDR", "")
    key = salted_hmac("ctf-rate", f"{action}:{address}", algorithm="sha256").hexdigest()
    now = timezone.now()
    with transaction.atomic():
        bucket, _ = RequestLimit.objects.get_or_create(key=key, defaults={
            "expires": now + timedelta(minutes=minutes),
        })
        if bucket.expires <= now:
            bucket.count = 0
            bucket.expires = now + timedelta(minutes=minutes)
        if bucket.count >= limit:
            return False
        bucket.count += 1
        bucket.save(update_fields=["count", "expires"])
    return True


def recovery_digest(code):
    return salted_hmac("ctf-recovery", code, algorithm="sha256").hexdigest()


def issue_recovery(profile):
    code = secrets.token_urlsafe(24)
    profile.recovery_digest = recovery_digest(code)
    profile.save(update_fields=["recovery_digest"])
    return code


def start_session(request, user):
    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session["ctf_profile_key"] = secrets.token_urlsafe(24)


def account_form(request, title, form, status=200):
    form.label_suffix = ""
    return render(request, "account.html", {"title": title, "form": form}, status=status)


@never_cache
@require_http_methods(["GET", "POST"])
def account(request):
    if request.user.is_authenticated:
        return render(request, "account.html", {
            "title": "Player Profile", "decks": request.user.playerprofile.decks.all(),
        })
    form = SignInForm(request.POST if request.method == "POST" else None)
    if request.method == "POST":
        if not consume_attempt(request, "sign-in", 15, 10):
            form.add_error(None, "Too many sign-in attempts. Try again in a few minutes.")
            return account_form(request, "Sign in", form, 429)
        if form.is_valid():
            user = authenticate(request, **form.cleaned_data)
            if user is not None:
                start_session(request, user)
                return redirect("account")
            form.add_error(None, "Check your username and password and try again.")
    return account_form(request, "Sign in", form)


@never_cache
@require_http_methods(["GET", "POST"])
def create_account(request):
    if request.user.is_authenticated:
        return redirect("account")
    if not registration_is_open():
        return render(request, "account.html", {"title": "Create account"}, status=403)
    form = SignUpForm(request.POST if request.method == "POST" else None)
    if request.method == "POST":
        if not consume_attempt(request, "create-account", 6, 60):
            form.add_error(None, "Too many registration attempts. Try again later.")
            return account_form(request, "Create account", form, 429)
        if form.is_valid():
            try:
                with transaction.atomic():
                    if not registration_is_open():
                        return redirect("account")
                    user = form.save()
                    profile = PlayerProfile.objects.create(user=user)
                    code = issue_recovery(profile)
            except IntegrityError:
                form.add_error("username", "That username is taken.")
            else:
                start_session(request, user)
                return render(request, "account.html", {"title": "Save your recovery code", "code": code}, status=201)
    return account_form(request, "Create account", form)


@never_cache
@require_http_methods(["GET", "POST"])
def recover_account(request):
    if request.user.is_authenticated:
        return redirect("account")
    form = RecoveryForm(request.POST if request.method == "POST" else None)
    if request.method == "POST":
        if not consume_attempt(request, "recover-account", 10, 15):
            form.add_error(None, "Too many recovery attempts. Try again later.")
            return account_form(request, "Recover account", form, 429)
        if form.is_valid():
            data = form.cleaned_data
            profile = PlayerProfile.objects.select_related("user").filter(
                user__username=data["username"], user__is_active=True,
                recovery_digest=recovery_digest(data["code"].strip()),
            ).first()
            if profile is None:
                form.add_error(None, "Check your username and recovery code and try again.")
            else:
                try:
                    validate_password(data["password"], profile.user)
                except ValidationError as error:
                    form.add_error("password", error)
                else:
                    with transaction.atomic():
                        current = PlayerProfile.objects.filter(
                            pk=profile.pk, recovery_digest=profile.recovery_digest, user__is_active=True,
                        ).first()
                        if current is not None:
                            profile.user.set_password(data["password"])
                            profile.user.save(update_fields=["password"])
                            code = issue_recovery(current)
                    if current is not None:
                        start_session(request, profile.user)
                        return render(request, "account.html", {"title": "Save your new recovery code", "code": code})
                    form.add_error(None, "That recovery code is no longer active.")
    return account_form(request, "Recover account", form)


@never_cache
@login_required
@require_http_methods(["GET", "POST"])
def security(request):
    change = ChangePasswordForm(request.user, prefix="change", label_suffix="")
    confirm = ConfirmPasswordForm(prefix="confirm", label_suffix="")
    if request.method == "POST":
        action = request.POST.get("action")
        if action == "change":
            change = ChangePasswordForm(request.user, request.POST, prefix="change", label_suffix="")
            if change.is_valid():
                user = change.save()
                update_session_auth_hash(request, user)
                return redirect("account")
        elif action in {"recovery", "delete"}:
            confirm = ConfirmPasswordForm(request.POST, prefix="confirm", label_suffix="")
            if confirm.is_valid():
                if not request.user.check_password(confirm.cleaned_data["password"]):
                    confirm.add_error("password", "Enter your current password.")
                elif action == "recovery":
                    code = issue_recovery(request.user.playerprofile)
                    return render(request, "account.html", {"title": "Save your new recovery code", "code": code})
                elif request.user.is_superuser:
                    confirm.add_error(None, "The lead admin account cannot be deleted here.")
                elif request.POST.get("delete_confirm") == "yes":
                    with transaction.atomic():
                        removed, _ = get_user_model().objects.filter(
                            pk=request.user.pk, is_superuser=False,
                        ).delete()
                    if not removed:
                        confirm.add_error(None, "The lead admin account cannot be deleted here.")
                        return render(request, "security.html", {
                            "title": "Account security", "change": change, "confirm": confirm,
                        })
                    logout(request)
                    return redirect("account")
                else:
                    confirm.add_error(None, "Confirm that you want to delete your account and its saves.")
    return render(request, "security.html", {"title": "Account security", "change": change, "confirm": confirm})


@never_cache
@require_POST
def sign_out(request):
    logout(request)
    return redirect("account")


def profile_data(profile):
    return {"decks": [deck.as_dict() for deck in profile.decks.all()], "settings": profile.preferences}


@never_cache
@login_required
@require_GET
def export_profile(request):
    response = JsonResponse({"version": 1, **profile_data(request.user.playerprofile)})
    response["Content-Disposition"] = 'attachment; filename="ctf-profile.json"'
    return response


def valid_settings(patch):
    if not isinstance(patch, dict):
        return False
    return all(
        type(value) is bool if key in BOOLEAN_PREFS else
        key in NUMERIC_PREFS and type(value) is int and value in NUMERIC_PREFS[key]
        for key, value in patch.items()
    )


def clean_deck(data):
    if not isinstance(data, dict) or set(data) != {"name", *SECTION_LIMITS}:
        return None
    name = data["name"]
    if not isinstance(name, str):
        return None
    name = unicodedata.normalize("NFC", name.strip())
    if not 1 <= len(name) <= 80 or any(unicodedata.category(letter) == "Cc" for letter in name):
        return None
    for section, limit in SECTION_LIMITS.items():
        cards = data[section]
        if (not isinstance(cards, list) or len(cards) > limit or
                any(not isinstance(card, str) or CARD_ID.fullmatch(card) is None for card in cards)):
            return None
    return {**data, "name": name, "name_key": name.casefold()}


def error(message, status):
    return JsonResponse({"error": message}, status=status)


def save_deck(profile, data, deck_id):
    with transaction.atomic():
        decks = profile.decks
        if deck_id is not None:
            deck = decks.filter(pk=deck_id).first()
            if deck is None:
                return error("This saved deck could not be found.", 404)
            for key, value in data.items():
                setattr(deck, key, value)
            deck.save()
        else:
            if decks.count() >= MAX_DECKS:
                return error("Remove a saved deck before adding more than 24.", 409)
            deck = decks.create(**data)
    return JsonResponse({"deck": deck.as_dict()})


@never_cache
@require_http_methods(["GET", "POST"])
def profile_api(request):
    if not request.user.is_authenticated:
        if request.method == "GET":
            return JsonResponse({"signedIn": False})
        return error("Sign in to save to your profile.", 401)
    profile = request.user.playerprofile
    key = request.session.get("ctf_profile_key", "")
    if request.method == "GET":
        return JsonResponse({"signedIn": True, "key": key, "csrfToken": get_token(request), **profile_data(profile)})
    if not key or not constant_time_compare(request.headers.get("X-CTF-Profile", ""), key):
        return error("Your sign-in changed. Reload the page before saving.", 409)
    if request.content_type != "application/json" or len(request.body) > MAX_JSON_BYTES:
        return error("Check the deck name, card counts, or settings and try again.", 400)
    try:
        command = json.loads(request.body)
        if not isinstance(command, dict):
            raise ValueError
        action = command["action"]
        if action == "saveSettings" and set(command) == {"action", "settings"}:
            patch = command["settings"]
            if not valid_settings(patch):
                raise ValueError
            with transaction.atomic():
                profile.refresh_from_db(fields=["preferences"])
                profile.preferences.update(patch)
                profile.save(update_fields=["preferences"])
            return JsonResponse({"settings": profile.preferences})
        if action == "deleteDeck" and set(command) == {"action", "id"}:
            deleted, _ = profile.decks.filter(pk=uuid.UUID(command["id"])).delete()
            return JsonResponse({"ok": True}) if deleted else error("This saved deck could not be found.", 404)
        if action == "saveDeck" and set(command) in ({"action", "deck"}, {"action", "deck", "id"}):
            deck = clean_deck(command["deck"])
            if deck is None:
                raise ValueError
            deck_id = uuid.UUID(command["id"]) if "id" in command else None
            return save_deck(profile, deck, deck_id)
    except IntegrityError:
        return error("Use a different deck name or reload your deck list before saving.", 409)
    except (AttributeError, KeyError, TypeError, ValueError):
        pass
    return error("Check the deck name, card counts, or settings and try again.", 400)


@never_cache
@require_GET
def health(request):
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1 FROM ctf_accounts_playerprofile LIMIT 1")
    except DatabaseError:
        return JsonResponse({"ok": False}, status=503)
    return JsonResponse({"ok": True})


@require_GET
def game_files(request, resource="index.html"):
    parts = resource.split("/")
    if any(part in {"", ".", ".."} or part.startswith(".") for part in parts):
        raise Http404
    if len(parts) == 1:
        if resource not in PUBLIC_ROOT_FILES and not resource.endswith(".html"):
            raise Http404
    elif parts[0] not in PUBLIC_DIRECTORIES:
        raise Http404
    return static.serve(request, resource, document_root=settings.CTF_SITE_ROOT)
