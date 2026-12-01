import re

from django import forms
from django.contrib.auth import get_user_model
from django.contrib.auth.forms import PasswordChangeForm, UserCreationForm


def clean_player_name(value):
    name = value.strip().lower()
    if not re.fullmatch(r"[a-z0-9_.-]{3,32}", name):
        raise forms.ValidationError("Use 3 to 32 letters, numbers, periods, underscores, or hyphens.")
    return name


def password_field(label, autocomplete):
    return forms.CharField(label=label, max_length=128, strip=False, widget=forms.PasswordInput(
        attrs={"autocomplete": autocomplete},
    ))


class SignInForm(forms.Form):
    username = forms.CharField(label="Username", max_length=32, widget=forms.TextInput(
        attrs={"autocomplete": "username", "autocapitalize": "none"},
    ))
    password = password_field("Password", "current-password")

    def clean_username(self):
        return clean_player_name(self.cleaned_data["username"])


class SignUpForm(UserCreationForm):
    username = SignInForm.base_fields["username"]
    password1 = password_field("Password", "new-password")
    password2 = password_field("Confirm password", "new-password")

    class Meta:
        model = get_user_model()
        fields = ["username"]

    def clean_username(self):
        return clean_player_name(self.cleaned_data["username"])


class RecoveryForm(forms.Form):
    username = SignInForm.base_fields["username"]
    code = forms.CharField(label="Recovery code", max_length=80, widget=forms.PasswordInput(
        attrs={"autocomplete": "off"},
    ))
    password = password_field("New password", "new-password")

    def clean_username(self):
        return clean_player_name(self.cleaned_data["username"])


class ConfirmPasswordForm(forms.Form):
    password = password_field("Current password", "current-password")


class ChangePasswordForm(PasswordChangeForm):
    old_password = password_field("Current password", "current-password")
    new_password1 = password_field("New password", "new-password")
    new_password2 = password_field("Confirm new password", "new-password")
