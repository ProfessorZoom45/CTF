import logging

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction


logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = "Designate an existing active CTF account as the initial lead administrator."

    def add_arguments(self, parser):
        parser.add_argument("username", help="Exact username of the existing CTF player account.")

    @transaction.atomic
    def handle(self, *args, **options):
        users = get_user_model().objects.select_for_update()
        player = users.filter(username=options["username"], playerprofile__isnull=False, is_active=True).first()
        if player is None:
            raise CommandError("An active CTF player account with that exact username is required.")
        if users.filter(is_superuser=True).exclude(pk=player.pk).exists():
            raise CommandError("A different lead administrator is already configured.")
        if player.is_superuser and player.is_staff:
            self.stdout.write("That CTF account already holds lead administrator access.")
            return
        player.is_superuser = True
        player.is_staff = True
        player.save(update_fields=["is_superuser", "is_staff"])
        transaction.on_commit(lambda: logger.warning("CTF lead administrator designated for account_id=%s", player.pk))
        self.stdout.write(self.style.SUCCESS(f"Lead administrator access granted to {player.username}."))
