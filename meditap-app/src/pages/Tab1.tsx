import React from 'react';
import { IonAlert } from '@ionic/react';
import { useTranslation } from 'react-i18next';
import './Tab1.css';
import { useAuth } from '../contexts/AuthContext';
import { isDemoSession } from '../demo/demoSession';
import { queueOpenAddEntry, type OpenAddEntryPath } from '../auth/openAddEntry';
import { navigatePortal } from '../navigation/portalGoBack';
import PortalNavLink from '../components/PortalNavLink';
import DashboardConsultSheet from '../components/DashboardConsultSheet';
import DashboardNextSteps from '../components/DashboardNextSteps';
import DashboardSectionActions from '../components/DashboardSectionActions';
import OnboardingBanner from '../components/OnboardingBanner';
import HeaderLanguagePicker from '../components/HeaderLanguagePicker';
import StaffElevationModal from '../components/StaffElevationModal';
import { useStaffElevationGate } from '../hooks/useStaffElevationGate';
import {
  buildNextSteps,
  countLabAttention,
  greetingForDisplayName,
  trimNextStepsForDashboard,
  welcomeContextLine,
} from '../dashboard/nextSteps';
import {
  loadOnboarding,
  shouldShowDashboardOnboardingBanner,
  skipOnboarding,
} from '../onboarding/onboardingStorage';
import {
  fetchDashboardDetail,
  fetchIntakeSnapshotSurfaces,
  fetchPatientLabPanels,
  fetchTab5ChronicConditions,
  fetchTab6Data,
  formatSessionOrTokenErrorForUi,
  mapIncidentApiToTab6Record,
  type DashboardDetail,
  type PatientLabPanelApi,
  type Tab5ChronicCondition,
} from '../api';
import DashboardRecordCard from '../components/DashboardRecordCard';
import type { IncidentRecord } from '../incidents/incidentModel';
import {
    mapPatientLabPanelToRow,
    mapTab14LabPanelToApi,
    mapTab14LabPanelToRow,
    type LabResultRow,
} from '../labResults/labResultModel';
import { snapshotHospitalVisits } from '../intake/restoreParseSnapshot';
import { usePatientAppointments } from '../appointments/usePatientAppointments';
import {
  DEMO_ALLERGIES,
  DEMO_APPOINTMENTS,
  DEMO_ENCOUNTERS,
  DEMO_LABS,
  DEMO_MEDICATIONS,
  DEMO_PROBLEMS,
  fillIfEmpty,
  overlayDemoHealth,
  overlayDemoProfile,
  shouldUseDashboardDemo,
} from '../dashboard/dashboardDemoFixtures';
import { ANTONIO_DISPLAY_BANNER } from '../dashboard/antonioDisplayFixtures';

const defaultUserProfile = {
  name: 'Patient',
  id: '—',
  email: '—',
  avatarUrl: 'https://placehold.co/100x100/1C6EA8/FFFFFF?text=PT',
  healthSummary: {
    bmi: 'N/A' as string | number,
    bmiCategory: 'Not recorded',
    heightDisplay: '—',
    weightDisplay: '—',
    bloodPressure: '—',
    heartRate: '—',
    lmd: '—',
    lastVisit: '—',
    allergies: 0,
    medications: 0,
  },
};

const DASHBOARD_PREVIEW_LIMIT = 4;

interface MetricTileProps {
  iconClass: string;
  title: string;
  value: string | number;
}

const MetricTile: React.FC<MetricTileProps> = ({ iconClass, title, value }) => (
  <div className="metric-tile" role="listitem">
    <i className={iconClass} aria-hidden />
    <div className="metric-details">
      <p className="metric-value">{value}</p>
      <p className="metric-title">{title}</p>
    </div>
  </div>
);

function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'PT';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

/** Auto-created patient rows use this until Tab 14 is completed. */
function isGenericPatientRecordName(name: string): boolean {
  const t = name.trim().toLowerCase();
  return t === 'patient user' || t === 'patient';
}

/** e.g. JoseHernandez → Jose Hernandez + JH; jose@x.com → Jose + JO from local part. */
function splitLoginIntoWords(raw: string): string[] {
  const beforeAt = raw.includes('@') ? (raw.split('@')[0] || raw) : raw;
  const spaced = beforeAt.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.split(/[\s._+-]+/).filter(Boolean);
}

function displayNameAndInitialsFromLogin(username: string | null): {
  displayName: string;
  initials: string;
} {
  if (!username?.trim()) {
    return { displayName: 'Patient', initials: 'PT' };
  }
  const words = splitLoginIntoWords(username.trim());
  if (words.length === 0) {
    return { displayName: 'Patient', initials: 'PT' };
  }
  const title = (w: string) =>
    (w[0]?.toUpperCase() ?? '') + w.slice(1).toLowerCase();
  if (words.length >= 2) {
    const displayName = words.map(title).join(' ');
    const initials = `${words[0][0] ?? ''}${
      words[words.length - 1][0] ?? ''
    }`.toUpperCase();
    return { displayName, initials };
  }
  const w = words[0];
  return {
    displayName: title(w),
    initials: w.slice(0, 2).toUpperCase(),
  };
}

function healthSummaryNeedsSetup(hs: typeof defaultUserProfile.healthSummary): boolean {
  return (
    hs.bmi === 'N/A' &&
    hs.lastVisit === '—' &&
    hs.allergies === 0 &&
    hs.medications === 0
  );
}

function sidebarIdentityFromDashboard(
  apiPatientName: string,
  loginUsername: string | null
): { displayName: string; initials: string } {
  if (isGenericPatientRecordName(apiPatientName)) {
    return displayNameAndInitialsFromLogin(loginUsername);
  }
  const displayName = apiPatientName.trim() || 'Patient';
  return {
    displayName,
    initials: initialsFromName(displayName),
  };
}

const Tab1: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { logout, username } = useAuth();
  const staffGate = useStaffElevationGate();
  const [user, setUser] = React.useState(defaultUserProfile);
  const [detail, setDetail] = React.useState<DashboardDetail | null>(null);
  const [loadingSummary, setLoadingSummary] = React.useState(true);
  const [summaryError, setSummaryError] = React.useState<string | null>(null);
  const [dashboardRefreshKey, setDashboardRefreshKey] = React.useState(0);
  const { appointments } = usePatientAppointments(username, dashboardRefreshKey);
  const [chronicConditions, setChronicConditions] = React.useState<
    Tab5ChronicCondition[]
  >([]);
  const [chronicLoading, setChronicLoading] = React.useState(true);
  const [chronicError, setChronicError] = React.useState<string | null>(null);

  const [labPanels, setLabPanels] = React.useState<PatientLabPanelApi[]>([]);
  const [labRows, setLabRows] = React.useState<LabResultRow[]>([]);
  const [labLoading, setLabLoading] = React.useState(true);
  const [labError, setLabError] = React.useState<string | null>(null);

  const [incidentRows, setIncidentRows] = React.useState<IncidentRecord[]>([]);
  const [incidentLoading, setIncidentLoading] = React.useState(true);
  const [incidentError, setIncidentError] = React.useState<string | null>(null);
  const [onboardingBannerKey, setOnboardingBannerKey] = React.useState(0);
  const [showLogoutAlert, setShowLogoutAlert] = React.useState(false);

  const onboardingRecord = React.useMemo(
    () => loadOnboarding(username),
    [username, onboardingBannerKey]
  );
  const showOnboardingBanner = shouldShowDashboardOnboardingBanner(username);
  const onboardingStepsDone = onboardingRecord
    ? [onboardingRecord.steps.profile, onboardingRecord.steps.upload].filter(Boolean).length
    : 0;

  React.useEffect(() => {
    const onFocus = () => setDashboardRefreshKey((k) => k + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setChronicLoading(true);
      setChronicError(null);
      try {
        const rows = await fetchTab5ChronicConditions(username);
        if (!cancelled) setChronicConditions(rows);
      } catch (e) {
        if (!cancelled) {
          setChronicError(
            e instanceof Error
              ? e.message
              : 'Could not load chronic conditions.'
          );
          setChronicConditions([]);
        }
      } finally {
        if (!cancelled) setChronicLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [username, dashboardRefreshKey]);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        setLoadingSummary(true);
        const d = await fetchDashboardDetail(username);
        if (cancelled) return;
        setDetail(d);
        const { displayName, initials } = sidebarIdentityFromDashboard(
          d.name,
          username
        );
        setUser((prev) => ({
          ...prev,
          name: displayName,
          id: d.id,
          email: d.email,
          healthSummary: d.healthSummary,
          avatarUrl: `https://placehold.co/100x100/1C6EA8/FFFFFF?text=${encodeURIComponent(
            initials
          )}`,
        }));
        setSummaryError(null);
      } catch (e) {
        if (cancelled) return;
        setDetail(null);
        setSummaryError(
          formatSessionOrTokenErrorForUi(
            e instanceof Error ? e.message : 'Could not load dashboard summary.'
          )
        );
      } finally {
        if (!cancelled) setLoadingSummary(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [username, dashboardRefreshKey]);

  React.useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLabLoading(true);
      setLabError(null);
      try {
        const { patientId, panels } = await fetchPatientLabPanels(username);
        if (!cancelled) {
          if (panels.length > 0) {
            setLabPanels(panels);
            setLabRows(panels.map(mapPatientLabPanelToRow));
          } else {
            const { snap } = await fetchIntakeSnapshotSurfaces(username);
            const fromPdf = snap?.labPanels ?? [];
            setLabPanels(
              fromPdf.map((p, i) => mapTab14LabPanelToApi(p, i, patientId || ''))
            );
            setLabRows(fromPdf.map((p, i) => mapTab14LabPanelToRow(p, i)));
          }
        }
      } catch (e) {
        if (!cancelled) {
          setLabError(
            e instanceof Error ? e.message : 'Could not load lab results.'
          );
          setLabPanels([]);
          setLabRows([]);
        }
      } finally {
        if (!cancelled) setLabLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [username, dashboardRefreshKey]);

  React.useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setIncidentLoading(true);
      setIncidentError(null);
      try {
        const { incidents } = await fetchTab6Data(username);
        if (!cancelled) {
          if (incidents.length > 0) {
            setIncidentRows(incidents.map(mapIncidentApiToTab6Record));
          } else {
            const { snap } = await fetchIntakeSnapshotSurfaces(username);
            setIncidentRows(
              snapshotHospitalVisits(snap).map((v, i) => ({
                id: (v.reportId || v.encounterId || `PDF-${i + 1}`).trim() || `PDF-${i + 1}`,
                type: v.visitType || 'Visit',
                date: v.visitDate || '—',
                severity: '—',
                location: v.facilityName || v.location || '—',
                outcome: v.dischargeDate ? `Discharge ${v.dischargeDate}` : '—',
                details: v.reason || v.diagnosisNote || '—',
              }))
            );
          }
        }
      } catch (e) {
        if (!cancelled) {
          setIncidentError(
            e instanceof Error ? e.message : 'Could not load incidents.'
          );
          setIncidentRows([]);
        }
      } finally {
        if (!cancelled) setIncidentLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [username, dashboardRefreshKey]);

  const useDemo = shouldUseDashboardDemo();
  const hs = useDemo ? overlayDemoHealth(user.healthSummary) : user.healthSummary;
  const allergyRows = fillIfEmpty(detail?.allergies ?? [], useDemo ? DEMO_ALLERGIES : []);
  const medicationRows = fillIfEmpty(detail?.medications ?? [], useDemo ? DEMO_MEDICATIONS : []);
  const displayAppointments = fillIfEmpty(appointments, useDemo ? DEMO_APPOINTMENTS : []);
  const displayLabs = fillIfEmpty(labRows, useDemo ? DEMO_LABS : []);
  const displayIncidents = fillIfEmpty(incidentRows, useDemo ? DEMO_ENCOUNTERS : []);
  const displayChronic = fillIfEmpty(chronicConditions, useDemo ? DEMO_PROBLEMS : []);
  const displayProfile = useDemo
    ? overlayDemoProfile(detail?.patientProfile)
    : detail?.patientProfile;
  const identityFact = (value?: string) => {
    const v = (value || '').trim();
    return v && v !== '—' ? v : '';
  };
  const identityDob = identityFact(displayProfile?.dateOfBirth);
  const identityBlood = identityFact(displayProfile?.bloodType);
  const identityPhone = identityFact(displayProfile?.phone);
  const identityEmail = identityFact(user.email);
  const identityContact = identityPhone || identityEmail;
  const allergyPreview = allergyRows.slice(0, DASHBOARD_PREVIEW_LIMIT);
  const medicationPreview = medicationRows.slice(0, DASHBOARD_PREVIEW_LIMIT);
  const labPreview = displayLabs.slice(0, DASHBOARD_PREVIEW_LIMIT);
  const incidentPreview = displayIncidents.slice(0, DASHBOARD_PREVIEW_LIMIT);
  const chronicPreview = displayChronic.slice(0, DASHBOARD_PREVIEW_LIMIT);
  const showingDemoFill =
    useDemo &&
    (appointments.length === 0 ||
      (detail?.allergies ?? []).length === 0 ||
      labRows.length === 0 ||
      incidentRows.length === 0 ||
      chronicConditions.length === 0);

  const labAttention = React.useMemo(() => countLabAttention(labPanels), [labPanels]);

  const dashboardNextSteps = React.useMemo(() => {
    if (loadingSummary) return [];
    return trimNextStepsForDashboard(
      buildNextSteps(
        detail,
        displayAppointments,
        labAttention.pending,
        labAttention.newPanels,
        { surface: 'dashboard', username },
        t
      ),
      4
    );
  }, [
    loadingSummary,
    detail,
    displayAppointments,
    labAttention.pending,
    labAttention.newPanels,
    username,
    t,
    i18n.language,
  ]);

  const welcomeGreeting = greetingForDisplayName(user.name, t);
  const welcomeContext = welcomeContextLine(
    displayAppointments,
    loadingSummary,
    Boolean(summaryError),
    t
  );

  const handleLogout = () => {
    void logout();
  };

  const requestAddEntry = (path: OpenAddEntryPath, hint: string) => {
    staffGate.gateEdit(() => {
      queueOpenAddEntry(path);
      navigatePortal(path);
    }, hint);
  };

  return (
    <div className="profile-container">
      <header className="profile-header meditap-glass-header">
        <h1 className="logo">{t('dashboard.title')}</h1>
        <div className="profile-header__right meditap-glass-header__actions">
          {username && (
            <span className="profile-header__username">{username}</span>
          )}
          <HeaderLanguagePicker />
          <button
            type="button"
            className="logout-btn"
            onClick={() => (isDemoSession() ? handleLogout() : setShowLogoutAlert(true))}
          >
            <i className="fas fa-sign-out-alt"></i> {t('common.logout')}
          </button>
        </div>
      </header>

      <IonAlert
        isOpen={showLogoutAlert}
        onDidDismiss={() => setShowLogoutAlert(false)}
        header={t('settings.confirmLogoutTitle')}
        message={t('settings.confirmLogoutMessage')}
        buttons={[
          { text: t('common.cancel'), role: 'cancel', cssClass: 'secondary' },
          { text: t('settings.confirmLogoutButton'), handler: handleLogout },
        ]}
      />


      <main className="profile-main">
        <aside className="profile-sidebar profile-sidebar--rail">
          <section className="user-card user-card--rail" aria-label={t('dashboard.patientSnapshot')}>
            <p className="user-card--rail__eyebrow">{t('dashboard.patientSnapshot')}</p>
            <div className="user-card--rail__identity">
              <img
                src={user.avatarUrl}
                alt=""
                className="user-avatar user-avatar--compact user-avatar--glass"
                onError={(e) => {
                  const target = e.target as HTMLImageElement;
                  target.onerror = null;
                  target.src =
                    'https://placehold.co/100x100/1C6EA8/FFFFFF?text=PT';
                }}
              />
              <div className="user-card--rail__meta">
                <h2 className="user-name">{user.name}</h2>
                <p className="user-id">{user.id}</p>
              </div>
            </div>
            {(identityDob || identityBlood || identityContact) && (
              <dl className="user-card--rail__facts">
                {identityDob ? (
                  <div>
                    <dt>{t('dashboard.dob')}</dt>
                    <dd>{identityDob}</dd>
                  </div>
                ) : null}
                {identityBlood ? (
                  <div>
                    <dt>{t('dashboard.blood')}</dt>
                    <dd>{identityBlood}</dd>
                  </div>
                ) : null}
                {identityContact ? (
                  <div className="user-card--rail__facts-wide">
                    <dt>{identityPhone ? t('dashboard.phone') : t('dashboard.email')}</dt>
                    <dd>{identityContact}</dd>
                  </div>
                ) : null}
              </dl>
            )}
            <PortalNavLink to="/app/intake?section=demographics" className="user-card__profile-link">
              {t('dashboard.updatePatientInfo')}
            </PortalNavLink>
          </section>

          <nav className="profile-nav profile-nav--static profile-nav--grouped" aria-label={t('nav.dashboard')}>
            <div className="profile-nav-group">
              <p className="profile-nav-group__label">{t('nav.groups.care')}</p>
              <PortalNavLink to="/app/dashboard" className="nav-item active" aria-current="page">
                <i className="fas fa-home"></i> {t('nav.dashboard')}
              </PortalNavLink>
              <PortalNavLink to="/app/intake?section=demographics" className="nav-item">
                <i className="fas fa-id-card"></i> {t('nav.patientInformation')}
              </PortalNavLink>
              <PortalNavLink to="/app/status" className="nav-item">
                <i className="fas fa-chart-line"></i> {t('nav.quickStatus')}
              </PortalNavLink>
              <PortalNavLink to="/app/appointments" className="nav-item">
                <i className="fas fa-calendar-check"></i> {t('nav.appointments')}
              </PortalNavLink>
            </div>
            <div className="profile-nav-group">
              <p className="profile-nav-group__label">{t('nav.groups.records')}</p>
              <PortalNavLink to="/app/labs" className="nav-item">
                <i className="fas fa-vial"></i> {t('nav.labResults')}
              </PortalNavLink>
              <PortalNavLink to="/app/incidents" className="nav-item">
                <i className="fas fa-clipboard-list"></i> {t('nav.incidentRecords')}
              </PortalNavLink>
              <PortalNavLink to="/app/conditions" className="nav-item">
                <i className="fas fa-notes-medical"></i> {t('nav.patientHistory')}
              </PortalNavLink>
              <PortalNavLink to="/app/insurance" className="nav-item">
                <i className="fas fa-id-card"></i> {t('nav.patientInsurance')}
              </PortalNavLink>
            </div>
            <div className="profile-nav-group">
              <p className="profile-nav-group__label">{t('nav.groups.account')}</p>
              <PortalNavLink to="/admin-portal/panel" className="nav-item">
                <i className="fas fa-user-shield"></i> {t('nav.adminPanel')}
              </PortalNavLink>
              <PortalNavLink to="/app/settings" className="nav-item">
                <i className="fas fa-cog"></i> {t('nav.settings')}
              </PortalNavLink>
            </div>
          </nav>
        </aside>

        <section className="dashboard-content">
          {showOnboardingBanner && (
            <OnboardingBanner
              completedSteps={onboardingStepsDone}
              totalSteps={2}
              onDismiss={() => {
                skipOnboarding(username);
                setOnboardingBannerKey((k) => k + 1);
              }}
            />
          )}

          <DashboardConsultSheet
            greeting={welcomeGreeting}
            contextLine={welcomeContext}
            patientName={user.name}
            profile={displayProfile}
            emailFallback={user.email}
            health={hs}
            appointments={displayAppointments}
            allergyNames={allergyPreview.map((row) => row.name).filter(Boolean)}
            medicationNames={medicationPreview.map((row) => row.genericName).filter(Boolean)}
            problemNames={chronicPreview.map((c) => c.name || c.diseaseId).filter(Boolean)}
            loading={loadingSummary}
          />

          {showingDemoFill && (
            <p className="dash-demo-banner" role="status">
              {ANTONIO_DISPLAY_BANNER}
            </p>
          )}

          <div className="dash-stack">
          <section className="dash-stack-block">
          <DashboardNextSteps steps={dashboardNextSteps} loading={loadingSummary} />

          {!loadingSummary && healthSummaryNeedsSetup(hs) && (
            <div className="dashboard-setup-strip" role="region" aria-label={t('dashboard.getStartedAria')}>
              <p>{t('dashboard.setupStrip')}</p>
              <PortalNavLink to="/app/intake" className="book-btn dashboard-setup-strip__btn">
                {t('dashboard.completeIntake')}
              </PortalNavLink>
            </div>
          )}
          </section>

          <section className="dash-stack-block">
          <header className="dashboard-tab-section">
            <div className="dashboard-tab-section__titles">
              <h2 className="dashboard-tab-section__title dashboard-tab-section__title--h2">
                <i className="fas fa-heartbeat"></i> {t('dashboard.healthMetrics')}
              </h2>
              <p className="dashboard-tab-section__subtitle">
                {t('dashboard.healthMetricsSubtitle')}
                {loadingSummary ? ` ${t('dashboard.healthMetricsSyncing')}` : ''}.
                {hs.bmi !== 'N/A' && hs.bmiCategory !== 'Not recorded'
                  ? ` ${t('dashboard.bmiRecorded', { bmi: hs.bmi, category: hs.bmiCategory })}`
                  : ` ${t('dashboard.bmiHint')}`}
                {' '}
                {t('dashboard.openOtherTabs')}
              </p>
            </div>
          </header>
          {summaryError && (
            <p className="tab1-api-warning" role="alert">
              {t('dashboard.summaryError', { error: summaryError })}
            </p>
          )}

          <div className="metrics-grid-scroll">
            <div className="metrics-grid metrics-grid--compact" role="list" aria-label={t('dashboard.metricsAria')}>
              <MetricTile iconClass="fas fa-heartbeat" title={t('dashboard.bmiScore')} value={hs.bmi} />
              <MetricTile
                iconClass="fas fa-tachometer-alt"
                title={t('dashboard.bpHeartRate')}
                value={
                  hs.bloodPressure !== '—'
                    ? hs.bloodPressure
                    : hs.heartRate !== '—'
                      ? hs.heartRate
                      : '—'
                }
              />
              <MetricTile iconClass="fas fa-calendar-alt" title={t('dashboard.lastVisit')} value={hs.lastVisit} />
            </div>
          </div>
          </section>

          <section className="dash-stack-block">
          <header className="dashboard-tab-section">
            <div className="dashboard-tab-section__titles">
              <h2 className="dashboard-tab-section__title dashboard-tab-section__title--h2">
                <i className="fas fa-calendar-check"></i> {t('dashboard.upcomingAppointments')}
              </h2>
              <p className="dashboard-tab-section__subtitle">
                {t('dashboard.appointmentsSubtitle')}
              </p>
            </div>
            <DashboardSectionActions
              viewHref="/app/appointments"
              viewLabel={t('dashboard.appointmentsTab')}
              addLabel={t('dashboard.addAppointment')}
              onAddEntry={() =>
                requestAddEntry('/tab4', t('dashboard.staffHintAppointments'))
              }
            />
          </header>

          {displayAppointments.length > 0 ? (
            <div className="dash-record-grid dashboard-appointments" role="list">
              {displayAppointments.map((appt) => (
                <DashboardRecordCard
                  key={appt.id}
                  title={appt.specialist}
                  badge={appt.status}
                  href="/app/appointments"
                  actionLabel={t('common.manage')}
                  fields={[
                    { label: t('dashboard.recordType'), value: appt.type },
                    { label: t('dashboard.recordDate'), value: `${appt.date} · ${appt.time}` },
                    { label: t('dashboard.recordDepartment'), value: appt.department },
                    { label: t('dashboard.recordLocation'), value: appt.location },
                  ]}
                />
              ))}
            </div>
          ) : (
            <div className="dashboard-empty-strip">
              <p>{t('dashboard.noAppointmentsExtended')}</p>
            </div>
          )}
          </section>

          <section className="dash-stack-block">
          <header className="dashboard-tab-section">
            <div className="dashboard-tab-section__titles">
              <h2 className="dashboard-tab-section__title dashboard-tab-section__title--h2">
                <i className="fas fa-allergies"></i> {t('dashboard.allergies')}
              </h2>
              <p className="dashboard-tab-section__subtitle">
                {t('dashboard.allergiesSubtitle')}
              </p>
            </div>
            <DashboardSectionActions
              viewHref="/app/intake?section=allergies"
              viewLabel={t('dashboard.allergiesTab')}
            />
          </header>
          {loadingSummary ? (
            <p className="content-subtitle dashboard-preview-block">
              {t('dashboard.loadingAllergies')}
            </p>
          ) : allergyPreview.length > 0 ? (
            <div className="dash-record-grid dashboard-preview-block" role="list">
              {allergyPreview.map((row, idx) => (
                <DashboardRecordCard
                  key={`allergy-${idx}-${row.name}`}
                  title={row.name || '—'}
                  badge={row.severity}
                  fields={[
                    { label: t('dashboard.allergyType'), value: row.typeLabel },
                    { label: t('dashboard.allergyReaction'), value: row.reaction },
                    { label: t('dashboard.allergyLastObserved'), value: row.lastObserved },
                  ]}
                />
              ))}
            </div>
          ) : (
            <div className="dashboard-empty-strip dashboard-preview-block">
              <p>{t('dashboard.noAllergiesExtended')}</p>
            </div>
          )}
          {!loadingSummary && allergyRows.length > DASHBOARD_PREVIEW_LIMIT && (
            <p className="dashboard-more-hint">
              {t('dashboard.showingPreview', {
                shown: DASHBOARD_PREVIEW_LIMIT,
                total: allergyRows.length,
              })}
            </p>
          )}
          </section>

          <section className="dash-stack-block">
          <header className="dashboard-tab-section">
            <div className="dashboard-tab-section__titles">
              <h2 className="dashboard-tab-section__title dashboard-tab-section__title--h2">
                <i className="fas fa-pills"></i> {t('dashboard.medications')}
              </h2>
              <p className="dashboard-tab-section__subtitle">
                {t('dashboard.medicationsSubtitle')}
              </p>
            </div>
            <DashboardSectionActions
              viewHref="/app/intake?section=medications"
              viewLabel={t('dashboard.medicationsTab')}
            />
          </header>
          {loadingSummary ? (
            <p className="content-subtitle dashboard-preview-block">
              {t('dashboard.loadingMedications')}
            </p>
          ) : medicationPreview.length > 0 ? (
            <div className="dash-record-grid dashboard-preview-block" role="list">
              {medicationPreview.map((row, idx) => (
                <DashboardRecordCard
                  key={`med-${idx}-${row.genericName}`}
                  title={row.genericName || '—'}
                  badge={row.dosage}
                  fields={[
                    { label: t('dashboard.medBrand'), value: row.brandName },
                    { label: t('dashboard.medFrequency'), value: row.frequency },
                    { label: t('dashboard.medPurpose'), value: row.purpose },
                    { label: t('dashboard.medPrescriber'), value: row.prescriber },
                  ]}
                />
              ))}
            </div>
          ) : (
            <div className="dashboard-empty-strip dashboard-preview-block">
              <p>{t('dashboard.noMedicationsExtended')}</p>
            </div>
          )}
          {!loadingSummary && medicationRows.length > DASHBOARD_PREVIEW_LIMIT && (
            <p className="dashboard-more-hint">
              {t('dashboard.showingPreview', {
                shown: DASHBOARD_PREVIEW_LIMIT,
                total: medicationRows.length,
              })}
            </p>
          )}
          </section>

          <section className="dash-stack-block">
          <header className="dashboard-tab-section">
            <div className="dashboard-tab-section__titles">
              <h2 className="dashboard-tab-section__title dashboard-tab-section__title--h2">
                <i className="fas fa-notes-medical"></i> {t('dashboard.problems')}
              </h2>
              <p className="dashboard-tab-section__subtitle">
                {t('dashboard.problemsSubtitle')}
              </p>
            </div>
            <DashboardSectionActions
              viewHref="/app/intake?section=problems"
              viewLabel={t('dashboard.problemsTab')}
              addLabel={t('dashboard.addCondition')}
              onAddEntry={() =>
                requestAddEntry('/tab5', t('dashboard.staffHintChronic'))
              }
            />
          </header>

          {chronicLoading && (
            <p className="content-subtitle dashboard-preview-block">
              {t('dashboard.loadingChronic')}
            </p>
          )}
          {chronicError && !chronicLoading && (
            <p
              className="content-subtitle dashboard-preview-block"
              style={{ color: '#ffcece' }}
            >
              {chronicError}
            </p>
          )}
          {!chronicLoading && !chronicError && chronicPreview.length > 0 && (
            <div className="dash-record-grid dashboard-preview-block" role="list">
              {chronicPreview.map((c, idx) => (
                <DashboardRecordCard
                  key={
                    c.apiId != null
                      ? `chronic-${c.apiId}`
                      : `chronic-draft-${idx}-${c.diseaseId}`
                  }
                  title={c.name || c.diseaseId}
                  badge={c.severity}
                  href="/app/conditions"
                  actionLabel={t('common.manage')}
                  fields={[
                    { label: t('dashboard.recordIcd'), value: c.icdCode },
                    { label: t('dashboard.recordDiagnosed'), value: c.diagnosisDate },
                    { label: t('dashboard.recordTreatment'), value: c.currentTreatment },
                  ]}
                />
              ))}
            </div>
          )}
          {!chronicLoading && !chronicError && displayChronic.length === 0 && (
            <div className="dashboard-empty-strip">
              <p>{t('dashboard.noProblemsExtended')}</p>
            </div>
          )}
          {!chronicLoading &&
            !chronicError &&
            displayChronic.length > DASHBOARD_PREVIEW_LIMIT && (
              <p className="dashboard-more-hint">
                {t('dashboard.showingPreview', {
                  shown: DASHBOARD_PREVIEW_LIMIT,
                  total: displayChronic.length,
                })}
              </p>
            )}
          </section>

          <section className="dash-stack-block">
          <header className="dashboard-tab-section">
            <div className="dashboard-tab-section__titles">
              <h2 className="dashboard-tab-section__title dashboard-tab-section__title--h2">
                <i className="fas fa-vial"></i> {t('dashboard.results')}
              </h2>
              <p className="dashboard-tab-section__subtitle">
                {t('dashboard.resultsSubtitle')}
              </p>
            </div>
            <DashboardSectionActions
              viewHref="/app/intake?section=results"
              viewLabel={t('dashboard.resultsTab')}
              addLabel={t('dashboard.addLabResult')}
              onAddEntry={() =>
                requestAddEntry('/tab7', t('dashboard.staffHintLabs'))
              }
            />
          </header>

          {labLoading && (
            <p className="content-subtitle dashboard-preview-block">
              {t('dashboard.loadingLabs')}
            </p>
          )}
          {labError && !labLoading && (
            <p
              className="content-subtitle dashboard-preview-block"
              style={{ color: '#ffcece' }}
            >
              {formatSessionOrTokenErrorForUi(labError)}
            </p>
          )}
          {!labLoading && !labError && labPreview.length > 0 && (
            <div className="dash-record-grid dashboard-preview-block" role="list">
              {labPreview.map((result) => (
                <DashboardRecordCard
                  key={result.id}
                  title={result.testName}
                  badge={result.status}
                  href="/app/labs"
                  actionLabel={t('common.manage')}
                  fields={[
                    { label: t('dashboard.recordCollected'), value: result.date },
                    {
                      label: t('dashboard.recordValues'),
                      value: result.results
                        .slice(0, 2)
                        .map((line) =>
                          `${line.name} ${line.textValue || line.value || ''} ${line.unit}`.trim()
                        )
                        .join(' · '),
                    },
                  ]}
                />
              ))}
            </div>
          )}
          {!labLoading && !labError && displayLabs.length === 0 && (
            <div className="dashboard-empty-strip dashboard-preview-block">
              <p>{t('dashboard.noResultsExtended')}</p>
            </div>
          )}
          {!labLoading && !labError && displayLabs.length > DASHBOARD_PREVIEW_LIMIT && (
            <p className="dashboard-more-hint">
              {t('dashboard.showingPreview', {
                shown: DASHBOARD_PREVIEW_LIMIT,
                total: displayLabs.length,
              })}
            </p>
          )}
          </section>

          <section className="dash-stack-block">
          <header className="dashboard-tab-section">
            <div className="dashboard-tab-section__titles">
              <h2 className="dashboard-tab-section__title dashboard-tab-section__title--h2">
                <i className="fas fa-clipboard-list"></i> {t('dashboard.pastEncounters')}
              </h2>
              <p className="dashboard-tab-section__subtitle">
                {t('dashboard.pastEncountersSubtitle')}
              </p>
            </div>
            <DashboardSectionActions
              viewHref="/app/intake?section=pastEncounters"
              viewLabel={t('dashboard.pastEncountersTab')}
              addLabel={t('dashboard.logIncident')}
              onAddEntry={() =>
                requestAddEntry('/tab6', t('dashboard.staffHintIncidents'))
              }
            />
          </header>

          {incidentLoading && (
            <p className="content-subtitle dashboard-preview-block">
              {t('dashboard.loadingIncidents')}
            </p>
          )}
          {incidentError && !incidentLoading && (
            <p
              className="content-subtitle dashboard-preview-block"
              style={{ color: '#ffcece' }}
            >
              {formatSessionOrTokenErrorForUi(incidentError)}
            </p>
          )}
          {!incidentLoading && !incidentError && incidentPreview.length > 0 && (
            <div className="dash-record-grid dashboard-preview-block" role="list">
              {incidentPreview.map((incident) => (
                <DashboardRecordCard
                  key={incident.id}
                  title={incident.type}
                  badge={incident.id}
                  href="/app/incidents"
                  actionLabel={t('common.manage')}
                  fields={[
                    { label: t('dashboard.recordDate'), value: incident.date },
                    { label: t('dashboard.recordLocation'), value: incident.location },
                    { label: t('dashboard.recordOutcome'), value: incident.outcome },
                    { label: t('dashboard.recordSummary'), value: incident.details },
                  ]}
                />
              ))}
            </div>
          )}
          {!incidentLoading && !incidentError && displayIncidents.length === 0 && (
            <div className="dashboard-empty-strip">
              <p>{t('dashboard.noPastEncountersExtended')}</p>
            </div>
          )}
          {!incidentLoading &&
            !incidentError &&
            displayIncidents.length > DASHBOARD_PREVIEW_LIMIT && (
              <p className="dashboard-more-hint">
                {t('dashboard.showingPreview', {
                  shown: DASHBOARD_PREVIEW_LIMIT,
                  total: displayIncidents.length,
                })}
              </p>
            )}
          </section>
          </div>
        </section>
      </main>

      <StaffElevationModal
        open={staffGate.staffModalOpen}
        titleId="dashboard-staff-modal-title"
        hint={staffGate.staffHint}
        username={staffGate.staffUsername}
        password={staffGate.staffPassword}
        submitting={staffGate.staffSubmitting}
        error={staffGate.staffModalError}
        onUsernameChange={staffGate.setStaffUsername}
        onPasswordChange={staffGate.setStaffPassword}
        onClose={staffGate.closeStaffModal}
        onSubmit={(e) => void staffGate.submitStaffModal(e)}
      />
    </div>
  );
};

export default Tab1;
