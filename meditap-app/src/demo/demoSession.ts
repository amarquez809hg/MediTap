import { getApiBase, getRealApiBase, refreshApiBase } from '../config/api';
import { clearMediTapWorkflowLocalState } from '../auth/clearWorkflowLocalState';
import { clearStoredTokens, setStoredTokens } from '../auth/tokenStorage';
import type { PortalHome } from '../portals/portalPaths';
import { DEMO_CHANGE_EVENT, DEMO_SESSION_KEY, readDemoFlag } from './demoFlag';

/** Public demo accounts (shown on the /demo page). They only exist on the demo backend. */
export const DEMO_ACCOUNTS = {
  user: { username: 'demo.user', password: 'meditap.demo.user809' },
  admin: { username: 'demo.admin', password: 'meditap.demo.admin809' },
} as const;

export function isDemoSession(): boolean {
  return readDemoFlag();
}

function setFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(DEMO_SESSION_KEY, '1');
    else localStorage.removeItem(DEMO_SESSION_KEY);
  } catch {
    /* private mode */
  }
  refreshApiBase();
  try {
    window.dispatchEvent(new Event(DEMO_CHANGE_EVENT));
  } catch {
    /* ignore */
  }
}

export function endDemoSession(): void {
  if (readDemoFlag()) setFlag(false);
}

function demoApiBase(): string {
  const override = (import.meta.env.VITE_DEMO_API_BASE || '').trim();
  if (override) return override.replace(/\/$/, '');
  const real = getRealApiBase();
  return real ? `${real}/demo-api` : '';
}

/**
 * Sign in to the demo backend. Any real session in this browser is cleared first so real
 * tokens are never sent to the demo API (and demo tokens never reach production).
 */
export async function loginDemo(username: string, password: string): Promise<PortalHome> {
  const base = demoApiBase();
  if (!base) throw new Error('API base URL is not configured.');

  const r = await fetch(`${base}/api/demo/login/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: username.trim().toLowerCase(), password }),
  });
  if (!r.ok) {
    let detail = `The demo service is unavailable right now (HTTP ${r.status}). Please try again later.`;
    try {
      const j = (await r.json()) as { detail?: unknown };
      if (typeof j.detail === 'string') detail = j.detail;
    } catch {
      /* non-JSON: nginx/static fallback, so the demo backend did not answer */
    }
    throw new Error(detail);
  }
  const data = (await r.json()) as {
    access: string;
    refresh: string;
    portal_home: PortalHome;
    username: string;
  };

  clearStoredTokens('all');
  clearMediTapWorkflowLocalState();
  try {
    sessionStorage.setItem('meditap_last_username', data.username.toLowerCase());
  } catch {
    /* ignore */
  }
  const home: PortalHome = data.portal_home === 'admin' ? 'admin' : 'user';
  setStoredTokens(data.access, data.refresh, home);
  setFlag(true);
  return home;
}

/** Ask the demo backend to delete everything this session created. Best effort. */
export async function deleteDemoSessionData(access: string | null): Promise<void> {
  if (!access || !readDemoFlag()) return;
  const base = getApiBase();
  if (!base) return;
  try {
    await fetch(`${base}/api/demo/logout/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}` },
      keepalive: true,
    });
  } catch {
    /* stale sessions are purged server-side */
  }
}
