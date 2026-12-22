import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import DemoBanner from './demo/DemoBanner';
import { ensureDemoElevation } from './demo/demoElevation';
import { isDemoSession } from './demo/demoSession';
import './i18n';
import { applyMediTapLocale, readMediTapLocale } from './i18n/localeSync';
import { applyMediTapDarkMode, readMediTapDarkMode } from './theme/darkModeSync';

/* Settings locale + dark mode before paint (ion-app patched after mount in App) */
try {
  applyMediTapLocale(readMediTapLocale());
  applyMediTapDarkMode(readMediTapDarkMode());
} catch {
  /* ignore */
}

function render() {
  const container = document.getElementById('root');
  const root = createRoot(container!);
  root.render(
    <React.StrictMode>
      <App />
      <DemoBanner />
    </React.StrictMode>
  );
}

if (isDemoSession()) {
  // Demo patient sessions are pre-unlocked for editing before pages read the elevation.
  const timeout = new Promise((resolve) => setTimeout(resolve, 4000));
  void Promise.race([ensureDemoElevation(), timeout]).finally(render);
} else {
  render();
}
