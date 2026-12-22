import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApiBase } from '../config/api';
import { getStoredAccessToken, setStoredTokens } from '../auth/tokenStorage';
import { confirmUnlessDemo } from './confirmUnlessDemo';
import { endDemoSession, isDemoSession, loginDemo } from './demoSession';

function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '');
  return `${b64({ alg: 'none' })}.${b64(payload)}.sig`;
}

describe('demo session isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    endDemoSession();
  });

  it('uses the real API base unless a demo session is active', () => {
    const real = getApiBase();
    expect(real).not.toContain('/demo-api');
    localStorage.setItem('meditap_demo_session', '1');
    expect(getApiBase()).toBe(`${real}/demo-api`);
  });

  it('demo login posts to the demo API and replaces any real tokens', async () => {
    setStoredTokens('real-access', 'real-refresh', 'admin');
    const access = fakeJwt({ portal_home: 'user' });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ access, refresh: 'r', portal_home: 'user', username: 'demo.user-abc123' }),
        { status: 200 }
      )
    );

    const home = await loginDemo('demo.user', 'meditap.demo.user809');

    expect(home).toBe('user');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/demo-api/api/demo/login/');
    expect(getStoredAccessToken('admin')).toBeNull();
    expect(getStoredAccessToken('user')).toBe(access);
    expect(isDemoSession()).toBe(true);
    expect(getApiBase()).toContain('/demo-api');
  });

  it('failed demo login leaves real sessions untouched and demo mode off', async () => {
    setStoredTokens('real-access', 'real-refresh', 'user');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ detail: 'Invalid demo username or password.' }), {
        status: 401,
      })
    );
    await expect(loginDemo('demo.user', 'wrong')).rejects.toThrow('Invalid demo');
    expect(getStoredAccessToken('user')).toBe('real-access');
    expect(isDemoSession()).toBe(false);
  });

  it('skips confirmations only in demo mode', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(confirmUnlessDemo('Delete?')).toBe(false);
    localStorage.setItem('meditap_demo_session', '1');
    expect(confirmUnlessDemo('Delete?')).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
