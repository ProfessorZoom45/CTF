import logging

from django.contrib.auth import get_user_model
from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.db.models import Q
from django.http import JsonResponse
from django.shortcuts import redirect
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_POST, require_safe

from .models import SiteControl


logger = logging.getLogger(__name__)
SITE_CONTROL_ID = 1
NOTICE_KEY = "ctf_site_controls_notice"


def get_site_controls():
    return SiteControl.objects.filter(pk=SITE_CONTROL_ID).first() or SiteControl()


def registration_is_open():
    return get_site_controls().registration_open


def site_controls_context(request):
    controls = get_site_controls()
    return {
        "ctf_registration_open": controls.registration_open,
        "ctf_site_announcement": controls.announcement,
        "site_notice": request.session.pop(NOTICE_KEY, "")
        if getattr(request.resolver_match, "url_name", "") == "admin_dashboard" else "",
    }


@never_cache
@require_safe
def site_status(request):
    controls = get_site_controls()
    return JsonResponse({"announcement": controls.announcement, "registrationOpen": controls.registration_open})


@never_cache
@require_POST
def change_site_controls(request):
    if not request.user.is_authenticated or not request.user.is_active:
        return redirect("account")
    if not (request.user.is_staff or request.user.is_superuser):
        raise PermissionDenied
    announcement = request.POST.get("announcement", "").strip()
    if len(announcement) > SiteControl._meta.get_field("announcement").max_length:
        request.session[NOTICE_KEY] = "Use 280 characters or fewer for the announcement."
        return redirect("admin_dashboard")
    registration_open = request.POST.get("registration_open") == "yes"
    with transaction.atomic():
        is_admin = get_user_model().objects.select_for_update().filter(
            pk=request.user.pk, is_active=True,
        ).filter(Q(is_staff=True) | Q(is_superuser=True)).exists()
        if not is_admin:
            raise PermissionDenied
        SiteControl.objects.update_or_create(pk=SITE_CONTROL_ID, defaults={
            "registration_open": registration_open,
            "announcement": announcement,
        })
        transaction.on_commit(lambda: logger.warning(
            "CTF site controls changed by account %s (registration_open=%s)",
            request.user.pk, registration_open,
        ))
    request.session[NOTICE_KEY] = "Site controls saved."
    return redirect("admin_dashboard")
