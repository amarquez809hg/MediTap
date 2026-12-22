import shutil
import tempfile
from datetime import timedelta
from io import StringIO
from pathlib import Path

from django.conf import settings
from django.contrib.auth.models import User
from django.core.management import call_command
from django.db.models.signals import post_save
from django.test import TestCase, override_settings
from django.utils import timezone

from medical.demo_mode import DEMO_SESSION_GROUP, purge_stale_demo_sessions
from medical.models import Patient

DEMO_MIDDLEWARE = [*settings.MIDDLEWARE, "medical.demo_mode.DemoModeMiddleware"]


class DemoModeTests(TestCase):
    def setUp(self):
        self.state_dir = Path(tempfile.mkdtemp())
        self.override = override_settings(
            MEDITAP_DEMO_MODE=True,
            MIDDLEWARE=DEMO_MIDDLEWARE,
            MEDITAP_DEMO_STATE_DIR=self.state_dir,
        )
        self.override.enable()
        call_command("seed_demo_accounts", stdout=StringIO())

    def tearDown(self):
        self.override.disable()
        post_save.disconnect(dispatch_uid="meditap-demo-ledger")
        shutil.rmtree(self.state_dir, ignore_errors=True)

    def _login(self, username, password):
        return self.client.post(
            "/api/demo/login/",
            {"username": username, "password": password},
            content_type="application/json",
        )

    def _auth(self, access):
        return {"HTTP_AUTHORIZATION": f"Bearer {access}"}

    def test_wrong_password_rejected(self):
        res = self._login("demo.user", "wrong")
        self.assertEqual(res.status_code, 401)

    def test_non_demo_account_rejected_even_with_valid_password(self):
        User.objects.create_user("real.admin", password="real-pass-123", is_superuser=True)
        res = self._login("real.admin", "real-pass-123")
        self.assertEqual(res.status_code, 401)

    def test_login_creates_isolated_session_user(self):
        res = self._login("demo.admin", "meditap.demo.admin809")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["portal_home"], "admin")
        session = User.objects.get(username=body["username"])
        self.assertTrue(session.username.startswith("demo.admin-"))
        self.assertTrue(session.groups.filter(name=DEMO_SESSION_GROUP).exists())
        self.assertFalse(session.has_usable_password())
        self.assertTrue(session.is_superuser)

    def test_patient_session_gets_starter_chart_removed_at_logout(self):
        body = self._login("demo.user", "meditap.demo.user809").json()
        self.assertEqual(body["portal_home"], "user")
        session = User.objects.get(username=body["username"])
        self.assertTrue(Patient.objects.filter(portal_user=session).exists())

        res = self.client.post("/api/demo/logout/", **self._auth(body["access"]))
        self.assertEqual(res.status_code, 200)
        self.assertFalse(User.objects.filter(pk=session.pk).exists())
        self.assertFalse(Patient.objects.filter(portal_user_id=session.pk).exists())

    def test_rows_created_during_session_are_deleted_at_logout(self):
        baseline = Patient.objects.create(
            given_name="Base", family_name="Line", date_of_birth="1970-01-01"
        )
        body = self._login("demo.admin", "meditap.demo.admin809").json()
        res = self.client.post(
            "/api/patients/",
            {"given_name": "Pro", "family_name": "Spect", "date_of_birth": "1990-02-03"},
            content_type="application/json",
            **self._auth(body["access"]),
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(Patient.objects.filter(family_name="Spect").exists())

        self.client.post("/api/demo/logout/", **self._auth(body["access"]))
        self.assertFalse(Patient.objects.filter(family_name="Spect").exists())
        self.assertTrue(Patient.objects.filter(pk=baseline.pk).exists())
        self.assertTrue(User.objects.filter(username="demo.admin").exists())

    def test_logout_refuses_non_demo_users(self):
        from rest_framework_simplejwt.tokens import RefreshToken

        real = User.objects.create_user("real.user", password="real-pass-123")
        token = str(RefreshToken.for_user(real).access_token)
        res = self.client.post("/api/demo/logout/", **self._auth(token))
        self.assertEqual(res.status_code, 403)
        self.assertTrue(User.objects.filter(pk=real.pk).exists())

    def test_stale_sessions_are_purged(self):
        body = self._login("demo.user", "meditap.demo.user809").json()
        User.objects.filter(username=body["username"]).update(
            date_joined=timezone.now() - timedelta(hours=24)
        )
        self.assertEqual(purge_stale_demo_sessions(), 1)
        self.assertFalse(User.objects.filter(username=body["username"]).exists())


class DemoEndpointsAbsentInProductionTests(TestCase):
    def test_demo_login_not_served_without_demo_mode(self):
        res = self.client.post(
            "/api/demo/login/",
            {"username": "demo.user", "password": "meditap.demo.user809"},
            content_type="application/json",
        )
        self.assertIn(res.status_code, (404, 405))
