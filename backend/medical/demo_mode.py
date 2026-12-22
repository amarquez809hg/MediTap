"""
Demo mode for the separate demo backend (MEDITAP_DEMO_MODE=1, own SQLite DB).

Loaded ONLY when settings.MEDITAP_DEMO_MODE is true (settings appends the middleware).
Production never imports this module, so its sign-in rules are untouched.

Flow
----
* ``POST /api/demo/login/`` {username, password}: the credentials must match one of the
  seeded template accounts (``demo.user`` / ``demo.admin``, see seed_demo_accounts).
  A fresh ephemeral user is cloned from the template for every visitor
  (``demo.user-3fa9c1``), so concurrent prospects never share a chart.
* Every row in the ``medical`` app created while that ephemeral user is signed in is
  recorded in a per-session ledger file.
* ``POST /api/demo/logout/`` deletes the ledger rows, the user's own chart (with files),
  tokens and the user itself.
* Sessions that never log out are purged after MEDITAP_DEMO_SESSION_MAX_HOURS on the next
  demo login.

Edits to pre-existing showcase patients (updates, not creations) are not reverted here;
``scripts/demo-reset.sh`` restores the clean snapshot for that.
"""

from __future__ import annotations

import fcntl
import json
import logging
import secrets
import threading
from datetime import timedelta
from pathlib import Path

from django.apps import apps
from django.conf import settings
from django.contrib.admin.models import LogEntry
from django.contrib.auth import authenticate
from django.contrib.auth.models import Group, User, update_last_login
from django.db import models as dj_models
from django.db import transaction
from django.db.models.signals import post_save
from django.http import JsonResponse
from django.utils import timezone

logger = logging.getLogger(__name__)

DEMO_SESSION_GROUP = "meditap-demo-session"
DEMO_TEMPLATE_USERNAMES = ("demo.user", "demo.admin")
DEMO_EMAIL_DOMAIN = "demo.meditap.ai"
LOGIN_PATH = "/api/demo/login/"
LOGOUT_PATH = "/api/demo/logout/"

# Append-only / audit trails are left alone; they only reference ids as text.
_UNTRACKED_MODELS = {"AdminActivityEvent", "PhiAccessAuditEvent"}

_state = threading.local()


def _ledger_dir() -> Path:
    path = Path(getattr(settings, "MEDITAP_DEMO_STATE_DIR", settings.BASE_DIR / "demo_sessions"))
    path.mkdir(parents=True, exist_ok=True)
    return path


def _ledger_path(user_id: int) -> Path:
    return _ledger_dir() / f"session-{int(user_id)}.jsonl"


def _record_created(model_label: str, pk) -> None:
    user_id = getattr(_state, "demo_user_id", None)
    if not user_id:
        return
    line = json.dumps({"model": model_label, "pk": str(pk)}) + "\n"
    with open(_ledger_path(user_id), "a", encoding="utf-8") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        fh.write(line)
        fcntl.flock(fh, fcntl.LOCK_UN)


def _read_ledger(user_id: int) -> list[tuple[str, str]]:
    path = _ledger_path(user_id)
    if not path.exists():
        return []
    out: list[tuple[str, str]] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(raw)
            out.append((row["model"], row["pk"]))
        except (ValueError, KeyError):
            continue
    return out


def _on_post_save(sender, instance, created, **kwargs):
    if not created or getattr(_state, "demo_user_id", None) is None:
        return
    meta = sender._meta
    if meta.app_label != "medical" or meta.object_name in _UNTRACKED_MODELS:
        return
    _record_created(meta.label, instance.pk)


def is_demo_session_user(user) -> bool:
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    return user.groups.filter(name=DEMO_SESSION_GROUP).exists()


def _delete_files(instance) -> None:
    for field in instance._meta.get_fields():
        if isinstance(field, dj_models.FileField):
            f = getattr(instance, field.name, None)
            if f and getattr(f, "name", ""):
                try:
                    f.delete(save=False)
                except Exception:  # pragma: no cover - storage errors must not block cleanup
                    logger.warning("demo cleanup: could not delete file %s", f.name)


def _delete_patient_with_files(patient) -> None:
    for doc in patient.documents.all():
        _delete_files(doc)
    patient.delete()


def wipe_demo_session_user(user: User) -> None:
    """Delete everything created by one ephemeral demo session, then the user."""
    from medical.models import HospitalUser, Incident, Patient

    if not is_demo_session_user(user):
        raise ValueError("Refusing to wipe a non-demo user.")

    user_id = user.pk
    with transaction.atomic():
        for label, pk in reversed(_read_ledger(user_id)):
            try:
                model = apps.get_model(label)
            except LookupError:
                continue
            obj = model.objects.filter(pk=pk).first()
            if obj is None:
                continue
            try:
                with transaction.atomic():
                    if model.__name__ == "Patient":
                        _delete_patient_with_files(obj)
                    else:
                        _delete_files(obj)
                        obj.delete()
            except Exception:
                logger.warning("demo cleanup: could not delete %s %s", label, pk)

        try:
            from rest_framework_simplejwt.token_blacklist.models import (
                BlacklistedToken,
                OutstandingToken,
            )

            tokens = OutstandingToken.objects.filter(user=user)
            BlacklistedToken.objects.filter(token__in=tokens).delete()
            tokens.delete()
        except Exception:  # pragma: no cover
            pass

        LogEntry.objects.filter(user=user).delete()
        Incident.objects.filter(created_by_user=user).delete()
        own_chart = Patient.objects.filter(portal_user=user).first()
        if own_chart is not None:
            _delete_patient_with_files(own_chart)
        HospitalUser.objects.filter(user=user).delete()
        user.delete()

    _ledger_path(user_id).unlink(missing_ok=True)


def purge_stale_demo_sessions() -> int:
    hours = int(getattr(settings, "MEDITAP_DEMO_SESSION_MAX_HOURS", 8) or 8)
    cutoff = timezone.now() - timedelta(hours=hours)
    stale = User.objects.filter(groups__name=DEMO_SESSION_GROUP, date_joined__lt=cutoff)
    n = 0
    for user in stale:
        try:
            wipe_demo_session_user(user)
            n += 1
        except Exception:
            logger.warning("demo cleanup: stale session %s not purged", user.pk)
    return n


def create_demo_session_user(template: User) -> User:
    session_group, _ = Group.objects.get_or_create(name=DEMO_SESSION_GROUP)
    while True:
        username = f"{template.username}-{secrets.token_hex(3)}"
        if not User.objects.filter(username=username).exists():
            break
    user = User(
        username=username,
        first_name=template.first_name,
        last_name=template.last_name,
        email=f"{username}@{DEMO_EMAIL_DOMAIN}",
        is_active=True,
        is_staff=template.is_staff,
        is_superuser=template.is_superuser,
    )
    user.set_unusable_password()
    user.save()
    user.groups.set([*template.groups.exclude(name=DEMO_SESSION_GROUP), session_group])
    if not (user.is_staff or user.is_superuser):
        _create_starter_chart(user)
    return user


def _create_starter_chart(user: User) -> None:
    """Patient-role sessions get their own sample chart so the portal is not empty."""
    from datetime import date

    from medical.models import Patient

    Patient.objects.create(
        portal_user=user,
        given_name=user.first_name or "Paula",
        family_name=user.last_name or "Demo",
        date_of_birth=date(1988, 4, 12),
        sex_at_birth="Female",
        blood_type="O+",
        preferred_language="English",
        phone="(555) 010-0199",
        height_cm=165,
        weight_kg=63,
        systolic_bp=118,
        diastolic_bp=76,
        heart_rate_bpm=72,
        oxygen_saturation_pct=98,
        vitals_recorded_at=timezone.now(),
        other_notes="Demo chart - deleted automatically when you log out.",
    )


def _json_body(request) -> dict:
    try:
        data = json.loads(request.body or b"{}")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def demo_login_view(request) -> JsonResponse:
    if request.method != "POST":
        return JsonResponse({"detail": "Method not allowed."}, status=405)
    data = _json_body(request)
    username = str(data.get("username") or "").strip().lower()
    password = str(data.get("password") or "")

    if username not in DEMO_TEMPLATE_USERNAMES:
        return JsonResponse({"detail": "Invalid demo username or password."}, status=401)
    template = authenticate(request, username=username, password=password)
    if template is None or not template.is_active:
        return JsonResponse({"detail": "Invalid demo username or password."}, status=401)

    purge_stale_demo_sessions()
    user = create_demo_session_user(template)

    from medapp.native_auth_views import MediTapTokenObtainPairSerializer
    from medapp.portal_identity import resolve_portal_identity

    refresh = MediTapTokenObtainPairSerializer.get_token(user)
    update_last_login(None, user)
    portal = resolve_portal_identity(user)
    return JsonResponse(
        {
            "access": str(refresh.access_token),
            "refresh": str(refresh),
            "portal_home": portal["portal_home"],
            "role": portal["role"],
            "username": user.username,
        }
    )


def _user_from_jwt(request):
    try:
        from rest_framework_simplejwt.authentication import JWTAuthentication

        result = JWTAuthentication().authenticate(request)
    except Exception:
        return None
    return result[0] if result else None


def demo_logout_view(request) -> JsonResponse:
    if request.method != "POST":
        return JsonResponse({"detail": "Method not allowed."}, status=405)
    user = _user_from_jwt(request)
    if user is None:
        return JsonResponse({"detail": "Not signed in."}, status=401)
    if not is_demo_session_user(user):
        return JsonResponse({"detail": "Not a demo session."}, status=403)
    wipe_demo_session_user(user)
    return JsonResponse({"deleted": True})


class DemoModeMiddleware:
    """
    Serves the two demo endpoints and tags each request with the ephemeral demo user so
    rows it creates can be removed at logout. Only installed when MEDITAP_DEMO_MODE=1.
    """

    def __init__(self, get_response):
        if not getattr(settings, "MEDITAP_DEMO_MODE", False):
            raise RuntimeError("DemoModeMiddleware must only be installed when MEDITAP_DEMO_MODE=1.")
        self.get_response = get_response
        post_save.connect(_on_post_save, dispatch_uid="meditap-demo-ledger")

    def __call__(self, request):
        if request.path == LOGIN_PATH:
            return demo_login_view(request)
        if request.path == LOGOUT_PATH:
            return demo_logout_view(request)

        _state.demo_user_id = None
        if request.META.get("HTTP_AUTHORIZATION", "").startswith("Bearer "):
            user = _user_from_jwt(request)
            if is_demo_session_user(user):
                _state.demo_user_id = user.pk
        try:
            return self.get_response(request)
        finally:
            _state.demo_user_id = None
