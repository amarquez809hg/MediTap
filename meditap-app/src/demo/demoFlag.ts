/**
 * Demo-session marker. Kept dependency-free so config/api.ts can read it without import cycles.
 * Set ONLY by the /demo sign-in page after the demo backend accepted demo credentials;
 * cleared on logout, session expiry, or any real sign-in.
 */
export const DEMO_SESSION_KEY = 'meditap_demo_session';
export const DEMO_CHANGE_EVENT = 'meditap-demo-change';

export function readDemoFlag(): boolean {
  try {
    return localStorage.getItem(DEMO_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}
