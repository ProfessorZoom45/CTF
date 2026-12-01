from io import BytesIO
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import Client, TestCase, override_settings
from django.urls import reverse

from .github_auth import SESSION_ATTEMPT
from .models import GitHubIdentity, PlayerProfile, SiteControl


@override_settings(
    DEBUG=False,
    GITHUB_OAUTH_CLIENT_ID="test-id",
    GITHUB_OAUTH_CLIENT_SECRET="test-secret",
    GITHUB_OAUTH_REDIRECT_URI="https://testserver/account/github/callback/",
)
class GitHubAccountTests(TestCase):
    def start(self, **fields):
        response = self.client.post(reverse("github_start"), fields or {"intent": "signin"}, secure=True)
        self.assertEqual(response.status_code, 302)
        redirect = urlsplit(response["Location"])
        params = parse_qs(redirect.query, keep_blank_values=True)
        self.assertEqual(redirect.netloc, "github.com")
        self.assertEqual(params["code_challenge_method"], ["S256"])
        self.assertEqual(params["scope"], [""])
        self.assertNotIn("client_secret", params)
        return params["state"][0]

    def callback(self, state, identity=(18342, "GitHub-Player")):
        with patch("ctf_accounts.github_auth.verified_identity", return_value=identity) as verify:
            response = self.client.get(reverse("github_callback"), {"state": state, "code": "fixture"}, secure=True)
        return response, verify

    def test_signup_signout_and_returning_identity(self):
        state = self.start()
        response, verify = self.callback(state)
        self.assertContains(response, "Save your recovery code", status_code=201)
        self.assertTrue(verify.called)
        identity = GitHubIdentity.objects.get()
        self.assertFalse(identity.user.is_staff)
        self.assertTrue(PlayerProfile.objects.filter(user=identity.user).exists())
        self.client.post(reverse("sign_out"), secure=True)
        self.assertEqual(self.client.get("/api/profile", secure=True).json(), {"signedIn": False})
        response, _ = self.callback(self.start(), identity=(18342, "Renamed-Login"))
        self.assertRedirects(response, reverse("account"), fetch_redirect_response=False)
        self.assertEqual(get_user_model().objects.count(), 1)
        identity.refresh_from_db()
        self.assertEqual(identity.login, "Renamed-Login")

    @patch("ctf_accounts.github_auth.build_opener")
    def test_callback_exchanges_code_and_keeps_credentials_out_of_session(self, build_opener):
        open_request = build_opener.return_value.open
        open_request.side_effect = [
            BytesIO(b'{"access_token":"fixture-bearer-token","token_type":"bearer","scope":""}'),
            BytesIO(b'{"id":18342,"login":"GitHub-Player"}'),
        ]
        state = self.start()
        verifier = self.client.session[SESSION_ATTEMPT]["verifier"]
        self.assertNotIn("test-secret", repr(dict(self.client.session)))

        response = self.client.get(reverse("github_callback"), {
            "state": state, "code": "fixture-authorization-code",
        }, secure=True)

        self.assertContains(response, "Save your recovery code", status_code=201)
        self.assertEqual(open_request.call_count, 2)
        token_request = open_request.call_args_list[0].args[0]
        self.assertEqual(token_request.full_url, "https://github.com/login/oauth/access_token")
        self.assertEqual(token_request.get_method(), "POST")
        self.assertEqual(parse_qs(token_request.data.decode("ascii")), {
            "client_id": ["test-id"],
            "client_secret": ["test-secret"],
            "code": ["fixture-authorization-code"],
            "code_verifier": [verifier],
            "redirect_uri": ["https://testserver/account/github/callback/"],
        })
        identity_request = open_request.call_args_list[1].args[0]
        self.assertEqual(identity_request.full_url, "https://api.github.com/user")
        self.assertEqual(identity_request.get_method(), "GET")
        self.assertEqual(identity_request.get_header("Authorization"), "Bearer fixture-bearer-token")
        self.assertEqual(GitHubIdentity.objects.get(github_id=18342).user.username, "github-player")
        session = dict(self.client.session)
        self.assertNotIn(SESSION_ATTEMPT, session)
        self.assertNotIn("test-secret", repr(session))
        self.assertNotIn("fixture-bearer-token", repr(session))
        self.assertNotIn("fixture-authorization-code", repr(session))

    @patch("ctf_accounts.github_auth.build_opener")
    def test_callback_rejects_a_token_with_additional_scopes(self, build_opener):
        open_request = build_opener.return_value.open
        open_request.return_value = BytesIO(
            b'{"access_token":"fixture-bearer-token","token_type":"bearer","scope":"repo"}',
        )
        callback = reverse("github_callback")
        params = {"state": self.start(), "code": "fixture"}

        response = self.client.get(callback, params, secure=True)

        self.assertContains(response, "GitHub could not verify your account.", status_code=502)
        replay = self.client.get(callback, params, secure=True)
        self.assertContains(replay, "This GitHub sign-in expired.", status_code=400)
        open_request.assert_called_once()
        self.assertFalse(GitHubIdentity.objects.exists())
        self.assertNotIn(SESSION_ATTEMPT, self.client.session)

    def test_state_mismatch_and_replay_never_exchange_code(self):
        state = self.start()
        failure, verify = self.callback("invalid-state")
        self.assertEqual(failure.status_code, 400)
        verify.assert_not_called()
        room, verify = self.callback(state)
        self.assertEqual(room.status_code, 201)
        verify.assert_called_once()
        failure, verify = self.callback(state)
        self.assertEqual(failure.status_code, 400)
        verify.assert_not_called()

    def test_existing_account_link_requires_its_password(self):
        user = get_user_model().objects.create_user("existing", password="long-local-password-314")
        PlayerProfile.objects.create(user=user, preferences={"motion": True})
        self.client.force_login(user)
        failure = self.client.post(
            reverse("github_start"), {"intent": "link", "password": "wrong"}, secure=True,
        )
        self.assertEqual(failure.status_code, 400)
        response, _ = self.callback(self.start(intent="link", password="long-local-password-314"))
        self.assertRedirects(response, reverse("account_security"), fetch_redirect_response=False)
        self.assertEqual(GitHubIdentity.objects.get().user_id, user.pk)
        self.assertEqual(user.playerprofile.preferences, {"motion": True})

    def test_paused_signup_allows_linked_players(self):
        user = get_user_model().objects.create_user("existing")
        PlayerProfile.objects.create(user=user)
        GitHubIdentity.objects.create(github_id=18342, user=user, login="GitHub-Player")
        SiteControl.objects.create(pk=1, registration_open=False)
        response, _ = self.callback(self.start(), identity=(987, "NewPlayer"))
        self.assertContains(response, "Player registration is paused.", status_code=403)
        response, _ = self.callback(self.start())
        self.assertRedirects(response, reverse("account"), fetch_redirect_response=False)
        self.assertEqual(GitHubIdentity.objects.count(), 1)


class SiteControlTests(TestCase):
    def test_admin_can_pause_registration_and_post_public_notice(self):
        admin = get_user_model().objects.create_user("staff", is_staff=True)
        PlayerProfile.objects.create(user=admin)
        self.client.force_login(admin)
        response = self.client.post(reverse("admin_site_controls"), {"announcement": "<b>Update</b>"})
        self.assertEqual(response.status_code, 302)
        player = Client()
        self.assertEqual(player.get(reverse("create_account")).status_code, 403)
        self.assertEqual(player.get("/api/site-status").json(), {
            "announcement": "<b>Update</b>", "registrationOpen": False,
        })
        account = player.get(reverse("account"))
        self.assertContains(account, "&lt;b&gt;Update&lt;/b&gt;")
        self.assertNotContains(account, "Site statistics")

    def test_player_cannot_change_site_controls(self):
        member = get_user_model().objects.create_user("player")
        PlayerProfile.objects.create(user=member)
        self.client.force_login(member)
        response = self.client.post(reverse("admin_site_controls"), {"announcement": "attempt"})
        self.assertEqual(response.status_code, 403)
        self.assertFalse(SiteControl.objects.exists())
