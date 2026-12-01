import logging
from datetime import timedelta
from urllib.parse import urlencode

from django import forms
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.core.paginator import Paginator
from django.db import transaction
from django.db.models import Count, Q
from django.http import HttpResponseForbidden
from django.shortcuts import redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_GET, require_POST

from .models import Deck, PlayerProfile
from .site_controls import get_site_controls


logger = logging.getLogger(__name__)
NOTICE_KEY = "ctf_admin_notice"
ROLE_PAGE_SIZE = 30


class AdminRoleForm(forms.Form):
    user_id = forms.IntegerField(min_value=1, max_value=2**63 - 1)
    action = forms.ChoiceField(choices=[("grant", "Grant admin"), ("revoke", "Revoke admin")])


def community_overview():
    now = timezone.now()
    accounts = PlayerProfile.objects.aggregate(
        total=Count("pk"),
        new=Count("pk", filter=Q(user__date_joined__gte=now - timedelta(days=7))),
        recent=Count("pk", filter=Q(user__last_login__gte=now - timedelta(days=30))),
    )
    decks = Deck.objects.aggregate(total=Count("pk"), builders=Count("profile_id", distinct=True))
    admins = (
        get_user_model().objects.filter(is_active=True)
        .filter(Q(is_staff=True) | Q(is_superuser=True))
        .count()
    )
    stats = [
        ("Player accounts", accounts["total"], "Registered CTF profiles"),
        ("New accounts", accounts["new"], "Created in the past 7 days"),
        ("Players signed in", accounts["recent"], "Unique players in the past 30 days"),
        ("Saved decks", decks["total"], "Decks stored in player profiles"),
        ("Deck builders", decks["builders"], "Players with at least one saved deck"),
        ("Site admins", admins, "Active lead and delegated admins"),
    ]
    milestones = [
        ("First player joined", accounts["total"], 1),
        ("Ten players joined", accounts["total"], 10),
        ("First deck saved", decks["total"], 1),
        ("Twenty-five decks saved", decks["total"], 25),
    ]
    return (
        [{"label": label, "value": value, "description": description} for label, value, description in stats],
        [{"title": title, "current": current, "goal": goal, "reached": current >= goal}
         for title, current, goal in milestones],
    )


@never_cache
@login_required
@require_GET
def dashboard(request):
    user = request.user
    if not user.is_active or not (user.is_staff or user.is_superuser):
        return HttpResponseForbidden("Administrator access is required.")

    stats, accomplishments = community_overview()
    notice = request.session.pop(NOTICE_KEY, None)
    context = {
        "title": "Admin dashboard",
        "stats": stats,
        "accomplishments": accomplishments,
        "site_controls": get_site_controls(),
        "is_lead_admin": user.is_superuser,
        "notice": notice["message"] if notice else "",
        "notice_error": notice["error"] if notice else False,
    }
    if user.is_superuser:
        query = request.GET.get("q", "").strip()[:32]
        role_accounts = (
            get_user_model().objects.filter(playerprofile__isnull=False)
            .only("id", "username", "is_staff", "is_superuser", "is_active")
            .order_by("username", "id")
        )
        if query:
            role_accounts = role_accounts.filter(username__icontains=query)
        context["role_accounts"] = Paginator(role_accounts, ROLE_PAGE_SIZE).get_page(request.GET.get("page"))
        context["role_query"] = query

    return render(request, "admin_dashboard.html", context)


def role_result(request, message, *, error=False):
    request.session[NOTICE_KEY] = {"message": message, "error": error}
    query = request.POST.get("q", "").strip()[:32]
    page = request.POST.get("page", "").strip()[:10]
    params = {name: value for name, value in {"q": query, "page": page}.items() if value}
    location = reverse("admin_dashboard")
    return redirect(f"{location}?{urlencode(params)}" if params else location)


@never_cache
@login_required
@require_POST
@csrf_protect
def change_admin_role(request):
    if not request.user.is_active or not request.user.is_superuser:
        return HttpResponseForbidden("Lead administrator access is required.")

    form = AdminRoleForm(request.POST)
    if not form.is_valid():
        return role_result(request, "Choose a player account and an admin action.", error=True)

    user_model = get_user_model()
    target_id = form.cleaned_data["user_id"]
    grant = form.cleaned_data["action"] == "grant"
    with transaction.atomic():
        # Lock and recheck the acting lead in the write transaction. SQLite starts
        # this transaction with IMMEDIATE mode, so concurrent role writes serialize.
        lead = (
            user_model.objects.select_for_update().filter(
                pk=request.user.pk, is_active=True, is_superuser=True,
            ).only("id").first()
        )
        if lead is None:
            return HttpResponseForbidden("Lead administrator access is required.")

        target = (
            user_model.objects.select_for_update().filter(pk=target_id, playerprofile__isnull=False)
            .only("id", "username", "is_staff", "is_superuser", "is_active").first()
        )
        if target is None:
            return role_result(request, "That player account could not be found.", error=True)
        if target.pk == lead.pk or target.is_superuser:
            return role_result(request, "Lead administrator access is managed separately.", error=True)
        if grant and not target.is_active:
            return role_result(request, "Only active player accounts can receive admin access.", error=True)
        if target.is_staff == grant:
            role = "already has" if grant else "already lacks"
            return role_result(request, f"{target.username} {role} admin access.")
        target.is_staff = grant
        target.save(update_fields=["is_staff"])

    action = "granted" if grant else "revoked"
    logger.warning("CTF admin access %s by account_id=%s for account_id=%s", action, lead.pk, target.pk)
    return role_result(request, f"Admin access {action} for {target.username}.")
