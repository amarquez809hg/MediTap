import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import './Tab3.css';
import bgImage from './MediTapBG.jpg';
import HeaderLanguagePicker from '../components/HeaderLanguagePicker';
import { DEMO_ACCOUNTS, loginDemo } from '../demo/demoSession';
import { resolvePostLoginPath } from '../portals/portalPaths';

type DemoKind = keyof typeof DEMO_ACCOUNTS;

/**
 * Sign-in door for the public demo. Only accepts the demo accounts and only talks to the
 * demo backend (/demo-api); the regular sign-in pages are unchanged.
 */
const DemoLoginPage: React.FC = () => {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async (u: string, p: string) => {
    setError(null);
    if (!u.trim() || !p) {
      setError(t('login.credentialsRequired'));
      return;
    }
    setSubmitting(true);
    try {
      const home = await loginDemo(u, p);
      window.location.assign(`${window.location.origin}${resolvePostLoginPath(home)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('demo.failed'));
      setSubmitting(false);
    }
  };

  const quick = (kind: DemoKind) => {
    const acct = DEMO_ACCOUNTS[kind];
    setUsername(acct.username);
    setPassword(acct.password);
    void signIn(acct.username, acct.password);
  };

  return (
    <div className="login-container" style={{ backgroundImage: `url(${bgImage})` }}>
      <header className="header">
        <Link to="/tab3" className="logo" style={{ textDecoration: 'none', color: 'inherit' }}>
          MediTap
        </Link>
        <nav className="nav" aria-label="Site">
          <HeaderLanguagePicker tone="nav" />
          <Link to="/tab3">{t('demo.backHome')}</Link>
        </nav>
      </header>

      <main className="main-content">
        <div className="overlay">
          <div className="text-section">
            <div className="slogan">{t('demo.heroTitle')}</div>
            <ul className="hero-proof-points">
              <li>{t('demo.heroPoint1')}</li>
              <li>{t('demo.heroPoint2')}</li>
              <li>{t('demo.heroPoint3')}</li>
            </ul>
          </div>

          <aside className="login-card" aria-labelledby="demo-card-title">
            <div className="login-card__accent" aria-hidden="true" />
            <div className="login-card__header">
              <span className="login-card__badge">{t('demo.badge')}</span>
              <h2 id="demo-card-title" className="login-card__title">
                {t('demo.title')}
              </h2>
              <p className="login-card__subtitle">{t('demo.subtitle')}</p>
            </div>

            {error && (
              <div className="login-card__alert" role="alert">
                <span className="login-card__alert-icon" aria-hidden="true">
                  !
                </span>
                <div className="login-card__alert-body">
                  <strong>{t('login.loginProblem')}</strong>
                  <p>{error}</p>
                </div>
              </div>
            )}

            <div className="demo-accounts">
              {(Object.keys(DEMO_ACCOUNTS) as DemoKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className="demo-account"
                  onClick={() => quick(kind)}
                  disabled={submitting}
                >
                  <span className="demo-account__role">
                    {kind === 'admin' ? t('demo.adminRole') : t('demo.userRole')}
                  </span>
                  <span className="demo-account__cred">
                    {t('login.usernameOrEmail')}: <code>{DEMO_ACCOUNTS[kind].username}</code>
                  </span>
                  <span className="demo-account__cred">
                    {t('login.password')}: <code>{DEMO_ACCOUNTS[kind].password}</code>
                  </span>
                  <span className="demo-account__go">{t('demo.enterAs')}</span>
                </button>
              ))}
            </div>

            <form
              className="login-card__actions"
              onSubmit={(e) => {
                e.preventDefault();
                void signIn(username, password);
              }}
            >
              <label className="login-card__field">
                <span className="login-card__field-label">{t('login.usernameOrEmail')}</span>
                <input
                  className="login-card__input"
                  name="demo-username"
                  autoComplete="off"
                  placeholder="demo.user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={submitting}
                />
              </label>
              <label className="login-card__field">
                <span className="login-card__field-label">{t('login.password')}</span>
                <input
                  className="login-card__input"
                  name="demo-password"
                  type="text"
                  autoComplete="off"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                />
              </label>
              <button
                type="submit"
                className="login-card__btn login-card__btn--primary"
                disabled={submitting}
              >
                <span className="login-card__btn-label">
                  {submitting ? t('login.loggingIn') : t('demo.signIn')}
                </span>
              </button>
            </form>

            <p className="login-card__terms">{t('demo.wipeNotice')}</p>
          </aside>
        </div>
      </main>
    </div>
  );
};

export default DemoLoginPage;
