import uuid

from django.conf import settings
from django.db import models


class PlayerProfile(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    preferences = models.JSONField(default=dict)
    recovery_digest = models.CharField(max_length=64, unique=True, null=True)


class Deck(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    profile = models.ForeignKey(PlayerProfile, on_delete=models.CASCADE, related_name="decks")
    name = models.CharField(max_length=80)
    name_key = models.CharField(max_length=240)
    main = models.JSONField(default=list)
    fusion = models.JSONField(default=list)
    side = models.JSONField(default=list)
    updated = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-updated", "id"]
        constraints = [models.UniqueConstraint(fields=["profile", "name_key"], name="unique_player_deck_name")]

    def as_dict(self):
        return {
            "id": str(self.id), "name": self.name, "main": self.main,
            "fusion": self.fusion, "side": self.side, "updatedAt": self.updated.isoformat(),
        }


class RequestLimit(models.Model):
    key = models.CharField(max_length=64, primary_key=True)
    expires = models.DateTimeField(db_index=True)
    count = models.PositiveIntegerField(default=0)


class GitHubIdentity(models.Model):
    github_id = models.PositiveBigIntegerField(primary_key=True)
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="github_identity")
    login = models.CharField(max_length=39)


class SiteControl(models.Model):
    registration_open = models.BooleanField(default=True)
    announcement = models.CharField(max_length=280, blank=True)
