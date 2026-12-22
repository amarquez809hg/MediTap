import { requestPatientIntakeStaffElevation } from '../api';
import { getSessionPatientSub } from '../auth/accessTokenClaims';
import {
  getMeditapIntakeElevationToken,
  isMeditapIntakeElevationValidForPatient,
  setMeditapIntakeElevationToken,
} from '../auth/staffElevationStorage';
import { getStoredAccessToken, resolvePortalTokenSlot } from '../auth/tokenStorage';
import { DEMO_ACCOUNTS, isDemoSession } from './demoSession';

const RENEW_BEFORE_SECONDS = 60 * 60;

function secondsLeft(token: string | null): number {
  if (!token) return 0;
  try {
    const part = token.split('.')[1] ?? '';
    const p = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return Number(p.exp ?? 0) - Date.now() / 1000;
  } catch {
    return 0;
  }
}

/**
 * Demo patient sessions skip the staff sign-in prompt: the demo admin credentials are
 * submitted automatically. No-op outside demo mode, so real sessions always prompt.
 */
export async function ensureDemoElevation(): Promise<boolean> {
  if (!isDemoSession()) return false;
  if (resolvePortalTokenSlot() !== 'user' || !getStoredAccessToken('user')) return false;
  const current = getMeditapIntakeElevationToken();
  if (
    isMeditapIntakeElevationValidForPatient(getSessionPatientSub()) &&
    secondsLeft(current) > RENEW_BEFORE_SECONDS
  ) {
    return true;
  }
  try {
    const res = await requestPatientIntakeStaffElevation(
      DEMO_ACCOUNTS.admin.username,
      DEMO_ACCOUNTS.admin.password
    );
    setMeditapIntakeElevationToken(res.elevation_token);
    return true;
  } catch {
    return false;
  }
}
