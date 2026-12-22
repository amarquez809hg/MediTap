"""
Create or refresh the two demo template accounts on the demo environment.

Refuses to run unless MEDITAP_DEMO_MODE=1, so it can never touch production users.

Accounts (see medapp.portal_identity for roles):
  demo.user   -> patient   (user portal)            password: MEDITAP_DEMO_USER_PASSWORD
  demo.admin  -> org_admin (admin portal, superuser) password: MEDITAP_DEMO_ADMIN_PASSWORD

Visitors never sign in as these accounts directly: /api/demo/login/ checks the credentials
against them and clones a throwaway session user (medical/demo_mode.py).

Usage::

    python manage.py seed_demo_accounts
"""

from __future__ import annotations

import os
from datetime import date

from django.conf import settings
from django.contrib.auth.models import Group, User
from django.core.management.base import BaseCommand, CommandError

from medical.demo_mode import DEMO_EMAIL_DOMAIN
from medical.models import Patient

DEFAULT_USER_PASSWORD = "meditap.demo.user809"
DEFAULT_ADMIN_PASSWORD = "meditap.demo.admin809"

# Fictional charts the admin demo can browse (only added when no unlinked charts exist).
SAMPLE_PATIENTS = (
    {"given_name": "Maria", "family_name": "Sample", "date_of_birth": date(1975, 3, 8),
     "sex_at_birth": "Female", "blood_type": "A+", "preferred_language": "Spanish",
     "systolic_bp": 132, "diastolic_bp": 84, "heart_rate_bpm": 78},
    {"given_name": "James", "family_name": "Example", "date_of_birth": date(1962, 11, 21),
     "sex_at_birth": "Male", "blood_type": "O-", "preferred_language": "English",
     "systolic_bp": 141, "diastolic_bp": 90, "heart_rate_bpm": 70},
    {"given_name": "Lin", "family_name": "Placeholder", "date_of_birth": date(1994, 7, 2),
     "sex_at_birth": "Female", "blood_type": "B+", "preferred_language": "Chinese",
     "systolic_bp": 112, "diastolic_bp": 72, "heart_rate_bpm": 66},
)


def demo_accounts() -> tuple[dict, ...]:
    return (
        {
            "username": "demo.user",
            "first_name": "Paula",
            "last_name": "Demo",
            "role": "patient",
            "password": os.getenv("MEDITAP_DEMO_USER_PASSWORD") or DEFAULT_USER_PASSWORD,
        },
        {
            "username": "demo.admin",
            "first_name": "Alex",
            "last_name": "Demo",
            "role": "admin",
            "password": os.getenv("MEDITAP_DEMO_ADMIN_PASSWORD") or DEFAULT_ADMIN_PASSWORD,
        },
    )


def _editor_group_name() -> str:
    return (getattr(settings, "MEDITAP_RECORD_EDITOR_ROLE", "") or "").strip() or (
        "meditap-record-editor"
    )


class Command(BaseCommand):
    help = "Create/refresh demo.user and demo.admin (demo environment only)."

    def handle(self, *args, **options):
        if not getattr(settings, "MEDITAP_DEMO_MODE", False):
            raise CommandError(
                "Refusing to run: MEDITAP_DEMO_MODE is not enabled (this is not the demo environment)."
            )

        editor_group, _ = Group.objects.get_or_create(name=_editor_group_name())

        for spec in demo_accounts():
            user, created = User.objects.get_or_create(username=spec["username"])
            user.first_name = spec["first_name"]
            user.last_name = spec["last_name"]
            user.email = f"{spec['username']}@{DEMO_EMAIL_DOMAIN}"
            user.is_active = True
            user.is_staff = spec["role"] == "admin"
            user.is_superuser = spec["role"] == "admin"
            user.set_password(spec["password"])
            user.save()
            if spec["role"] == "admin":
                user.groups.add(editor_group)
            else:
                user.groups.remove(editor_group)
            verb = "Created" if created else "Refreshed"
            self.stdout.write(self.style.SUCCESS(f"{verb} {spec['username']} ({spec['role']})."))

        if not Patient.objects.filter(portal_user__isnull=True).exists():
            for row in SAMPLE_PATIENTS:
                Patient.objects.create(**row)
            self.stdout.write(self.style.SUCCESS(f"Added {len(SAMPLE_PATIENTS)} fictional showcase patients."))
