from datetime import timedelta
from io import StringIO

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import Client, TestCase
from django.urls import reverse
from django.utils import timezone

from .models import Deck, PlayerProfile


def create_player(username, **fields):
    user = get_user_model().objects.create_user(username, **fields)
    PlayerProfile.objects.create(user=user)
    return user


class DashboardAccessTests(TestCase):
    def setUp(self):
        self.lead = create_player("lead", is_staff=True, is_superuser=True)
        self.staff = create_player("delegate", is_staff=True)
        self.player = create_player("member")
        self.dashboard_url = reverse("admin_dashboard")
        self.roles_url = reverse("admin_role")

    def test_public_and_player_cannot_access_dashboard_or_offer_admin(self):
        response = self.client.get(self.dashboard_url)
        self.assertRedirects(response, f"{reverse('account')}?next={self.dashboard_url}")
        self.client.force_login(self.player)
        self.assertEqual(self.client.get(self.dashboard_url).status_code, 403)
        self.assertEqual(self.client.post(self.roles_url, {
            "action": "grant", "user_id": self.player.pk,
        }).status_code, 403)
        self.player.refresh_from_db()
        self.assertFalse(self.player.is_staff)

    def test_delegated_admin_sees_aggregate_data_only(self):
        self.staff.date_joined = timezone.now() - timedelta(days=40)
        self.staff.save(update_fields=["date_joined"])
        Deck.objects.create(profile=self.player.playerprofile, name="Secret deck name", name_key="secret",
                            main=["private-card-id"])
        Deck.objects.create(profile=self.player.playerprofile, name="Other deck", name_key="other")
        self.client.force_login(self.staff)

        response = self.client.get(self.dashboard_url, {"q": "member"})
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.headers["Cache-Control"])
        self.assertIn("private", response.headers["Cache-Control"])
        self.assertFalse(response.context["is_lead_admin"])
        self.assertIsNone(response.context.get("role_accounts"))
        self.assertNotContains(response, "Secret deck name")
        self.assertNotContains(response, "private-card-id")
        self.assertNotContains(response, reverse("admin_role"))
        stats = {metric["label"]: metric["value"] for metric in response.context["stats"]}
        self.assertEqual(stats, {
            "Player accounts": 3, "New accounts": 2, "Players signed in": 1,
            "Saved decks": 2, "Deck builders": 1, "Site admins": 2,
        })
        self.assertEqual([item["reached"] for item in response.context["accomplishments"]],
                         [True, False, True, False])
        self.assertEqual(self.client.post(self.roles_url, {
            "action": "grant", "user_id": self.player.pk,
        }).status_code, 403)

    def test_lead_can_grant_and_revoke_admin_without_relogin(self):
        admin = Client(enforce_csrf_checks=True)
        admin.force_login(self.lead)
        player = Client()
        player.force_login(self.player)
        self.assertEqual(player.get(self.dashboard_url).status_code, 403)

        contents = {"action": "grant", "user_id": self.player.pk, "q": "MEM", "page": 1}
        self.assertEqual(admin.get(self.roles_url, contents).status_code, 405)
        self.assertEqual(admin.post(self.roles_url, contents).status_code, 403)
        admin.get(reverse("account"))
        csrf = admin.cookies[settings.CSRF_COOKIE_NAME].value
        with self.assertLogs("ctf_accounts.admin_dashboard", level="WARNING") as audit:
            response = admin.post(self.roles_url, {**contents, "csrfmiddlewaretoken": csrf}, follow=True)
        self.assertIn("granted", audit.output[0])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.context["role_query"], "MEM")
        self.assertEqual([entry.username for entry in response.context["role_accounts"]], ["member"])
        self.assertIn("granted", response.context["notice"])
        self.assertFalse(response.context["notice_error"])
        self.player.refresh_from_db()
        self.assertTrue(self.player.is_staff)
        self.assertFalse(self.player.is_superuser)
        self.assertEqual(player.get(self.dashboard_url).status_code, 200)

        csrf = admin.cookies[settings.CSRF_COOKIE_NAME].value
        with self.assertLogs("ctf_accounts.admin_dashboard", level="WARNING") as audit:
            response = admin.post(self.roles_url, {
                "action": "revoke", "user_id": self.player.pk, "csrfmiddlewaretoken": csrf,
            }, follow=True)
        self.assertIn("revoked", audit.output[0])
        self.assertIn("revoked", response.context["notice"])
        self.assertEqual(player.get(self.dashboard_url).status_code, 403)

    def test_lead_role_and_inactive_accounts_are_protected(self):
        inactive = create_player("inactive-player", is_active=False)
        secondary_lead = create_player("other-lead", is_superuser=True, is_staff=True)
        self.client.force_login(self.lead)
        for user, action in [(self.lead, "revoke"), (secondary_lead, "revoke"), (inactive, "grant")]:
            with self.subTest(user=user.username):
                initial_staff_status = user.is_staff
                response = self.client.post(self.roles_url, {"action": action, "user_id": user.pk}, follow=True)
                self.assertEqual(response.status_code, 200)
                self.assertTrue(response.context["notice_error"])
                user.refresh_from_db()
                self.assertEqual(user.is_staff, initial_staff_status)


class LeadAdministratorBootstrapTests(TestCase):
    def test_bootstrap_requires_existing_active_player_and_preserves_current_lead(self):
        member = create_player("member")
        second = create_player("second")
        create_player("inactive", is_active=False)
        for username in ["missing", "inactive"]:
            with self.assertRaises(CommandError):
                call_command("set_lead_admin", username, stdout=StringIO())
        call_command("set_lead_admin", member.username, stdout=StringIO())
        member.refresh_from_db()
        self.assertTrue(member.is_staff and member.is_superuser)
        call_command("set_lead_admin", member.username, stdout=StringIO())
        with self.assertRaises(CommandError):
            call_command("set_lead_admin", second.username, stdout=StringIO())
        second.refresh_from_db()
        self.assertFalse(second.is_staff or second.is_superuser)
