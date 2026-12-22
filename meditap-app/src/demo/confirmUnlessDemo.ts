import { isDemoSession } from './demoSession';

/** `window.confirm` that auto-accepts in demo sessions only. */
export function confirmUnlessDemo(message: string): boolean {
  if (isDemoSession()) return true;
  return window.confirm(message);
}
