import React, { useEffect, useState } from 'react';
import { DEMO_CHANGE_EVENT } from './demoFlag';
import { ensureDemoElevation } from './demoElevation';
import { isDemoSession } from './demoSession';
import './demoBanner.css';

const TITLE_PREFIX = '[DEMO] ';
const RENEW_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Fixed pill shown only while a demo session is active. Bilingual on purpose: it must read
 * correctly before the user picks a language. pointer-events: none so it never blocks UI.
 */
const DemoBanner: React.FC = () => {
  const [active, setActive] = useState(isDemoSession);

  useEffect(() => {
    const sync = () => setActive(isDemoSession());
    window.addEventListener(DEMO_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(DEMO_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    if (active) {
      if (!document.title.startsWith(TITLE_PREFIX)) document.title = TITLE_PREFIX + document.title;
      const id = window.setInterval(() => void ensureDemoElevation(), RENEW_INTERVAL_MS);
      return () => window.clearInterval(id);
    }
    if (document.title.startsWith(TITLE_PREFIX)) {
      document.title = document.title.slice(TITLE_PREFIX.length);
    }
    return undefined;
  }, [active]);

  if (!active) return null;
  return (
    <div className="meditap-demo-banner" role="status" aria-live="polite">
      DEMO · Datos ficticios, se borran al cerrar sesión · Fictitious data, deleted when you log out
    </div>
  );
};

export default DemoBanner;
