from io import StringIO

from django.contrib.auth.models import User
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings

from medapp.portal_identity import ROLE_ORG_ADMIN, ROLE_PATIENT, resolve_portal_identity


class SeedDemoAccountsTests(TestCase):
    @override_settings(MEDITAP_DEMO_MODE=False)
    def test_refuses_outside_demo_mode(self):
        with self.assertRaisesMessage(CommandError, "MEDITAP_DEMO_MODE is not enabled"):
            call_command("seed_demo_accounts", stdout=StringIO())
        self.assertFalse(User.objects.filter(username__startswith="demo.").exists())

    @override_settings(MEDITAP_DEMO_MODE=True)
    def test_creates_user_and_admin_with_requested_passwords(self):
        call_command("seed_demo_accounts", stdout=StringIO())
        demo_user = User.objects.get(username="demo.user")
        demo_admin = User.objects.get(username="demo.admin")
        self.assertEqual(resolve_portal_identity(demo_user)["role"], ROLE_PATIENT)
        self.assertEqual(resolve_portal_identity(demo_admin)["role"], ROLE_ORG_ADMIN)
        self.assertTrue(demo_user.check_password("meditap.demo.user809"))
        self.assertTrue(demo_admin.check_password("meditap.demo.admin809"))

    @override_settings(MEDITAP_DEMO_MODE=True)
    def test_rerun_resets_password_and_roles(self):
        call_command("seed_demo_accounts", stdout=StringIO())
        patient = User.objects.get(username="demo.user")
        patient.is_superuser = True
        patient.set_password("changed-by-prospect")
        patient.save()

        call_command("seed_demo_accounts", stdout=StringIO())
        patient.refresh_from_db()
        self.assertFalse(patient.is_superuser)
        self.assertTrue(patient.check_password("meditap.demo.user809"))
        self.assertEqual(User.objects.filter(username__startswith="demo.").count(), 2)
