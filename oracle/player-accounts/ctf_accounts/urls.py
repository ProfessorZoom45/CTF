from django.conf import settings
from django.urls import path

from . import admin_dashboard, github_auth, site_controls, views


urlpatterns = [
    path("account/", views.account, name="account"),
    path("account/create/", views.create_account, name="create_account"),
    path("account/recover/", views.recover_account, name="recover_account"),
    path("account/security/", views.security, name="account_security"),
    path("account/sign-out/", views.sign_out, name="sign_out"),
    path("account/export/", views.export_profile, name="export_profile"),
    path("account/github/start/", github_auth.github_start, name="github_start"),
    path("account/github/callback/", github_auth.github_callback, name="github_callback"),
    path("account/admin/", admin_dashboard.dashboard, name="admin_dashboard"),
    path("account/admin/role/", admin_dashboard.change_admin_role, name="admin_role"),
    path("account/admin/site-controls/", site_controls.change_site_controls, name="admin_site_controls"),
    path("api/profile", views.profile_api),
    path("api/accounts/health", views.health),
    path("api/site-status", site_controls.site_status),
]

if settings.DEBUG:
    urlpatterns += [path("", views.game_files), path("<path:resource>", views.game_files)]
