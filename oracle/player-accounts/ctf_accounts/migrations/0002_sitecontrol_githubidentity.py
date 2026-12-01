import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('ctf_accounts', '0001_initial'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='SiteControl',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('registration_open', models.BooleanField(default=True)),
                ('announcement', models.CharField(blank=True, max_length=280)),
            ],
        ),
        migrations.CreateModel(
            name='GitHubIdentity',
            fields=[
                ('github_id', models.PositiveBigIntegerField(primary_key=True, serialize=False)),
                ('login', models.CharField(max_length=39)),
                ('user', models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name='github_identity', to=settings.AUTH_USER_MODEL)),
            ],
        ),
    ]
