import json
import re

from django.contrib.auth import get_user_model
from django.test import Client, TestCase

from .models import PlayerProfile


PASSWORD = "river-test-Starfall-17"
NEW_PASSWORD = "basil-test-Heron-73"
DECK = {"name": "Practice", "main": ["zf1-001-dr-zoom"], "fusion": [], "side": []}


class AccountsTest(TestCase):
    def register(self, username, client=None):
        client = client or Client(enforce_csrf_checks=True)
        client.get("/account/create/")
        response = client.post("/account/create/", {
            "username": username,
            "password1": PASSWORD,
            "password2": PASSWORD,
            "csrfmiddlewaretoken": client.cookies["ctf_csrf"].value,
        })
        self.assertEqual(response.status_code, 201)
        code = re.search(r'<code id="recovery-code">([^<]+)</code>', response.content.decode())[1]
        self.assertNotIn(code, PlayerProfile.objects.get(user__username=username.lower()).recovery_digest)
        return client, code

    def sign_in(self, username, password=PASSWORD):
        client = Client(enforce_csrf_checks=True)
        client.get("/account/")
        response = client.post("/account/", {
            "username": username, "password": password,
            "csrfmiddlewaretoken": client.cookies["ctf_csrf"].value,
        })
        self.assertRedirects(response, "/account/")
        return client

    def profile(self, client):
        response = client.get("/api/profile")
        self.assertIn("no-store", response["Cache-Control"])
        return response.json()

    def write(self, client, command, key=None, csrf=None, **options):
        state = self.profile(client)
        return client.post(
            "/api/profile", json.dumps(command), content_type="application/json",
            HTTP_X_CTF_PROFILE=state.get("key", "") if key is None else key,
            HTTP_X_CSRFTOKEN=state.get("csrfToken", "") if csrf is None else csrf, **options,
        )

    def recover(self, code, password=NEW_PASSWORD):
        client = Client(enforce_csrf_checks=True)
        client.get("/account/recover/")
        response = client.post("/account/recover/", {
            "username": "flamebearer",
            "code": code,
            "password": password,
            "csrfmiddlewaretoken": client.cookies["ctf_csrf"].value,
        })
        return client, response

    def test_profile_and_deck_persist_across_separate_sessions(self):
        first, _ = self.register("Flamebearer")
        saved = self.write(first, {"action": "saveDeck", "deck": DECK}).json()["deck"]
        self.assertEqual(self.write(first, {"action": "saveSettings", "settings": {"motion": True}}).status_code, 200)
        second = self.sign_in("flamebearer")
        self.assertNotEqual(self.profile(first)["key"], self.profile(second)["key"])
        self.assertEqual(self.profile(second)["decks"], [saved])
        self.assertEqual(self.profile(second)["settings"], {"motion": True})
        edited = self.write(second, {"action": "saveDeck", "id": saved["id"], "deck": {
            **DECK, "name": "Renamed",
        }}).json()["deck"]
        self.assertEqual(edited["id"], saved["id"])
        self.assertEqual(self.profile(first)["decks"], [edited])
        self.assertEqual(self.write(second, {"action": "saveSettings", "settings": {"scale": 115}}).json(), {
            "settings": {"motion": True, "scale": 115},
        })
        self.assertEqual(second.get("/account/export/").json()["decks"], [edited])
        self.assertEqual(self.write(first, {"action": "deleteDeck", "id": saved["id"]}).status_code, 200)
        self.assertEqual(self.profile(second)["decks"], [])

    def test_guest_and_other_account_cannot_access_decks(self):
        first, _ = self.register("first-player")
        deck_id = self.write(first, {"action": "saveDeck", "deck": DECK}).json()["deck"]["id"]
        other, _ = self.register("other-player")
        guest = Client()
        self.assertEqual(self.profile(guest), {"signedIn": False})
        self.assertEqual(self.write(guest, {"action": "saveDeck", "deck": DECK}).status_code, 401)
        self.assertEqual(self.profile(other)["decks"], [])
        self.assertEqual(self.write(other, {"action": "deleteDeck", "id": deck_id}).status_code, 404)
        self.assertEqual(self.write(other, {"action": "saveDeck", "id": deck_id, "deck": DECK}).status_code, 404)
        self.assertEqual(self.profile(first)["decks"][0]["id"], deck_id)

    def test_validates_session_origin_csrf_and_payload(self):
        client, _ = self.register("flamebearer")
        command = {"action": "saveSettings", "settings": {"contrast": True}}
        self.assertEqual(self.write(client, command, csrf="").status_code, 403)
        self.assertEqual(self.write(client, command, HTTP_ORIGIN="https://unrelated.example").status_code, 403)
        self.assertEqual(self.write(client, command, key="old-tab").status_code, 409)
        for bad in [[], {"scale": True}, {"scale": 77}, {"watchMode": 1}, {"unrecognized": False}]:
            response = self.write(client, {"action": "saveSettings", "settings": bad})
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.write(client, {"action": "saveDeck", "deck": {
            **DECK, "main": ["invalid identifier"],
        }}).status_code, 400)
        self.assertEqual(self.profile(client)["settings"], {})

    def test_deck_name_unique_per_account(self):
        client, _ = self.register("flamebearer")
        self.assertEqual(self.write(client, {"action": "saveDeck", "deck": DECK}).status_code, 200)
        self.assertEqual(self.write(client, {"action": "saveDeck", "deck": {
            **DECK, "name": "practice",
        }}).status_code, 409)

    def test_recovery_is_single_use_and_ends_older_sessions(self):
        old, code = self.register("flamebearer")
        saved_id = self.write(old, {"action": "saveDeck", "deck": DECK}).json()["deck"]["id"]
        recovered, response = self.recover(code)
        self.assertContains(response, "Save your new recovery code")
        self.assertEqual(self.profile(recovered)["decks"][0]["id"], saved_id)
        self.assertEqual(self.profile(old), {"signedIn": False})
        repeated, response = self.recover(code, "test-Different-Fox-89")
        self.assertContains(response, "Check your username and recovery code")
        self.assertEqual(self.profile(repeated), {"signedIn": False})
        self.assertTrue(self.profile(self.sign_in("flamebearer", NEW_PASSWORD))["signedIn"])

    def test_password_change_signout_and_delete(self):
        first, _ = self.register("flamebearer")
        second = self.sign_in("flamebearer")
        response = first.post("/account/security/", {
            "action": "change", "change-old_password": PASSWORD,
            "change-new_password1": NEW_PASSWORD, "change-new_password2": NEW_PASSWORD,
            "csrfmiddlewaretoken": first.cookies["ctf_csrf"].value,
        })
        self.assertRedirects(response, "/account/")
        self.assertTrue(self.profile(first)["signedIn"])
        self.assertEqual(self.profile(second), {"signedIn": False})
        self.assertEqual(first.get("/account/sign-out/").status_code, 405)
        response = first.post("/account/sign-out/", {"csrfmiddlewaretoken": first.cookies["ctf_csrf"].value})
        self.assertRedirects(response, "/account/")
        self.assertEqual(self.profile(first), {"signedIn": False})
        third = self.sign_in("flamebearer", NEW_PASSWORD)
        response = third.post("/account/security/", {
            "action": "delete", "delete_confirm": "yes", "confirm-password": NEW_PASSWORD,
            "csrfmiddlewaretoken": third.cookies["ctf_csrf"].value,
        })
        self.assertRedirects(response, "/account/")
        self.assertFalse(get_user_model().objects.filter(username="flamebearer").exists())
        self.assertFalse(PlayerProfile.objects.exists())

    def test_invalid_sign_in_is_rate_limited(self):
        client = Client()
        for _ in range(15):
            response = client.post("/account/", {"username": "missing", "password": "wrong"})
            self.assertEqual(response.status_code, 200)
        response = client.post("/account/", {"username": "missing", "password": "wrong"})
        self.assertEqual(response.status_code, 429)
