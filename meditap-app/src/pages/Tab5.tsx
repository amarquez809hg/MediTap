import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import './Tab5.css';
import { GlassDateInput } from '../components/GlassDatePicker';
import HeaderLanguagePicker from '../components/HeaderLanguagePicker';
import GoBackButton from '../components/GoBackButton';
import { chartPageGoBackFallback } from '../navigation/portalGoBack';
import { useAuth } from '../contexts/AuthContext';
import { confirmUnlessDemo } from '../demo/confirmUnlessDemo';
import { getMeditapRecordEditorRole } from '../config/meditap-roles';
import { getAccessTokenPayload } from '../auth/accessTokenClaims';
import { consumeOpenAddEntry } from '../auth/openAddEntry';
import {
  clearMeditapIntakeElevation,
  isMeditapIntakeElevationValidForPatient,
  setMeditapIntakeElevationToken,
} from '../auth/staffElevationStorage';
import { staffElevateErrorMessage } from '../auth/staffElevateErrorMessage';
import {
  deleteTab5ChronicDisease,
  fetchTab5ChronicConditions,
  requestPatientIntakeStaffElevation,
  saveTab5ChronicCondition,
  type Tab5ChronicCondition,
  type Tab5ChronicHospitalization,
} from '../api';
import ConditionCard from '../chronic/ConditionCard';
import {
  ANTONIO_DISPLAY_BANNER,
  DEMO_PROBLEMS,
  fillIfEmpty,
  shouldUseDashboardDemo,
} from '../dashboard/antonioDisplayFixtures';
import StaffPresetField from '../components/StaffPresetField';
import {
  CHRONIC_CONDITION_NAME_OPTIONS,
  CHRONIC_ICD10_OPTIONS,
  CHRONIC_SEVERITY_OPTIONS,
  CHRONIC_TREATMENT_PRESETS,
  findChronicConditionPreset,
  HOSPITALIZATION_FACILITY_PRESETS,
  HOSPITALIZATION_PHYSICIAN_PRESETS,
  HOSPITALIZATION_REASON_PRESETS,
} from '../chronic/chronicFieldLibrary';

const emptyHospitalization = (): Tab5ChronicHospitalization => ({
  admissionDate: '',
  dischargeDate: '',
  reason: '',
  facility: '',
  physician: '',
});

const emptyConditionDraft = (): Tab5ChronicCondition => ({
  apiId: null,
  diseaseId: '',
  name: '',
  icdCode: '',
  diagnosisDate: '',
  severity: '',
  preExisting: false,
  currentTreatment: '',
  hospitalizations: [],
});

const Tab5: React.FC = () => {
  const { t } = useTranslation();
  const { username, hasRealmRole, isStaff, isSuperuser } = useAuth();
  const recordEditorRole = getMeditapRecordEditorRole();
  const hasEditorRealmRole = hasRealmRole(recordEditorRole);

  const [conditions, setConditions] = useState<Tab5ChronicCondition[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const useDemo = shouldUseDashboardDemo();
  const displayConditions = fillIfEmpty(conditions, useDemo ? DEMO_PROBLEMS : []);

  const [draft, setDraft] = useState<Tab5ChronicCondition | null>(null);
  const [isNewCondition, setIsNewCondition] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [staffUsername, setStaffUsername] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [staffSubmitting, setStaffSubmitting] = useState(false);
  const [staffModalError, setStaffModalError] = useState<string | null>(null);
  const [elevationNonce, setElevationNonce] = useState(0);
  const [pendingAfterStaff, setPendingAfterStaff] = useState<'add' | null>(null);
  const [deferOpenNewAfterStaff, setDeferOpenNewAfterStaff] = useState(false);

  const kcParsedTab5 = getAccessTokenPayload() ?? undefined;
  const patientSub =
    typeof kcParsedTab5?.sub === 'string' ? kcParsedTab5.sub : undefined;

  const canEdit =
    isStaff ||
    isSuperuser ||
    hasEditorRealmRole ||
    isMeditapIntakeElevationValidForPatient(patientSub);

  const loadConditions = useCallback(async () => {
    setListError(null);
    setLoading(true);
    try {
      const rows = await fetchTab5ChronicConditions(username);
      setConditions(rows);
    } catch (e) {
      setListError(
        e instanceof Error ? e.message : 'Could not load chronic conditions.'
      );
      setConditions([]);
    } finally {
      setLoading(false);
    }
  }, [username]);

  useEffect(() => {
    void loadConditions();
  }, [loadConditions]);

  const beginNewConditionDraft = useCallback(() => {
    setIsNewCondition(true);
    setModalError(null);
    setDraft(emptyConditionDraft());
  }, []);

  useEffect(() => {
    if (deferOpenNewAfterStaff && canEdit) {
      setDeferOpenNewAfterStaff(false);
      beginNewConditionDraft();
    }
  }, [deferOpenNewAfterStaff, canEdit, beginNewConditionDraft]);

  const openManage = (c: Tab5ChronicCondition) => {
    setIsNewCondition(false);
    setModalError(null);
    setDraft({
      ...c,
      hospitalizations: c.hospitalizations.map((h) => ({ ...h })),
    });
  };

  const closeModal = () => {
    setDraft(null);
    setIsNewCondition(false);
    setModalError(null);
  };

  const handleAddNewClick = () => {
    if (!canEdit) {
      setPendingAfterStaff('add');
      setStaffModalError(null);
      setStaffModalOpen(true);
      return;
    }
    beginNewConditionDraft();
  };

  useEffect(() => {
    if (!consumeOpenAddEntry('/tab5')) return;
    if (canEdit) beginNewConditionDraft();
    else handleAddNewClick();
  }, [canEdit, elevationNonce, beginNewConditionDraft]);

  const updateDraft = (patch: Partial<Tab5ChronicCondition>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const updateHosp = (index: number, patch: Partial<Tab5ChronicHospitalization>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = [...prev.hospitalizations];
      next[index] = { ...next[index], ...patch };
      return { ...prev, hospitalizations: next };
    });
  };

  const addHospRow = () => {
    setDraft((prev) =>
      prev
        ? { ...prev, hospitalizations: [...prev.hospitalizations, emptyHospitalization()] }
        : prev
    );
  };

  const removeHospRow = (index: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = prev.hospitalizations.filter((_, i) => i !== index);
      return { ...prev, hospitalizations: next };
    });
  };

  const submitStaffModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setStaffModalError(null);
    setStaffSubmitting(true);
    try {
      const res = await requestPatientIntakeStaffElevation(
        staffUsername.trim(),
        staffPassword
      );
      setMeditapIntakeElevationToken(res.elevation_token);
      setStaffPassword('');
      setStaffModalOpen(false);
      setElevationNonce((n) => n + 1);
      if (pendingAfterStaff === 'add') {
        setPendingAfterStaff(null);
        setDeferOpenNewAfterStaff(true);
      }
    } catch (err) {
      setStaffModalError(staffElevateErrorMessage(err));
    } finally {
      setStaffSubmitting(false);
    }
  };

  const saveDraft = async () => {
    if (!draft || !canEdit) return;
    if (!(draft.name || '').trim()) {
      setModalError(t('chronic.nameRequired'));
      return;
    }
    setModalError(null);
    setSaving(true);
    try {
      await saveTab5ChronicCondition(username, draft, isNewCondition);
      await loadConditions();
      closeModal();
    } catch (e) {
      setModalError(
        e instanceof Error ? e.message : 'Could not save chronic condition.'
      );
    } finally {
      setSaving(false);
    }
  };

  const removeCondition = async () => {
    if (!draft?.apiId || !canEdit) return;
    if (
      !confirmUnlessDemo(
        t('chronic.deleteConfirm')
      )
    ) {
      return;
    }
    setModalError(null);
    setSaving(true);
    try {
      await deleteTab5ChronicDisease(draft.apiId);
      await loadConditions();
      closeModal();
    } catch (e) {
      setModalError(
        e instanceof Error ? e.message : 'Could not delete chronic condition.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="chronic-conditions-container">
      <header className="chronic-conditions-header meditap-glass-header">
        <div className="chronic-conditions-header__title-block">
          <h1>
            <i className="fas fa-notes-medical" aria-hidden /> {t('chronic.title')}
          </h1>
          {!canEdit && (
            <p className="record-tab-readonly-hint">
              {t('chronic.readonlyHint')}
            </p>
          )}
        </div>
        <div className="chronic-conditions-header__actions">
          <button
            type="button"
            className="book-btn chronic-conditions-header__action-btn"
            onClick={handleAddNewClick}
          >
            <i className="fas fa-plus" aria-hidden />
            {t('chronic.addNew')}
          </button>
          <HeaderLanguagePicker className="chronic-conditions-header__action-btn" />
          <GoBackButton
            fallback={chartPageGoBackFallback()}
            className="chronic-conditions-header__action-btn"
          />
        </div>
      </header>

      <main className="chronic-conditions-main">
        {listError && (
          <p className="tab5-inline-error" role="alert">
            {listError}
          </p>
        )}
        {useDemo && (
          <p className="meditap-demo-banner" role="status">
            {ANTONIO_DISPLAY_BANNER}
          </p>
        )}
        {loading ? (
          <p className="tab5-loading">{t('chronic.loading')}</p>
        ) : displayConditions.length > 0 ? (
          <div className="conditions-list">
            {displayConditions.map((condition) => (
              <ConditionCard
                key={condition.apiId ?? condition.diseaseId}
                condition={condition}
                onManage={openManage}
              />
            ))}
          </div>
        ) : (
          <div className="record-tab-empty">
            <p>{t('chronic.empty')}</p>
            <button
              type="button"
              className="book-btn record-tab-empty-cta"
              onClick={handleAddNewClick}
            >
              <i className="fas fa-plus" aria-hidden />
              {t('chronic.addNew')}
            </button>
          </div>
        )}
      </main>

      {draft && (
        <div
          className="cc-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cc-modal-title"
        >
          <button
            type="button"
            className="cc-modal__backdrop"
            aria-label={t('common.closeDialog')}
            onClick={closeModal}
          />
          <div className="cc-modal__panel">
            <div className="cc-modal__header">
              <h2 id="cc-modal-title">
                {isNewCondition ? t('chronic.addTitle') : t('chronic.manageTitle')}
              </h2>
              <button type="button" className="cc-modal__close" onClick={closeModal}>
                <i className="fas fa-times" aria-hidden />
              </button>
            </div>

            <p className="cc-modal__sub">
              {isNewCondition
                ? 'Enter clinical details. Staff access is required to save.'
                : 'Review and update this condition. Staff access is required to edit.'}
            </p>

            {!canEdit && (
              <div className="cc-modal__lock-banner">
                <p>View-only. Use staff sign-in to add or change records.</p>
                <button
                  type="button"
                  className="book-btn"
                  onClick={() => {
                    setPendingAfterStaff(null);
                    setDeferOpenNewAfterStaff(false);
                    setStaffModalError(null);
                    setStaffModalOpen(true);
                  }}
                >
                  {t('common.staffSignIn')}
                </button>
              </div>
            )}

            {canEdit && (
              <div className="cc-modal__lock-banner cc-modal__lock-banner--active">
                <p>{t('appointments.staffBanner')}</p>
                <button
                  type="button"
                  className="book-btn"
                  onClick={() => {
                    clearMeditapIntakeElevation();
                    setElevationNonce((n) => n + 1);
                  }}
                >
                  {t('common.endStaffMode')}
                </button>
              </div>
            )}

            {modalError && (
              <p className="tab5-inline-error" role="alert">
                {modalError}
              </p>
            )}

            <div className="cc-modal__form-grid">
              <StaffPresetField
                className="cc-modal__field-wide"
                label="Condition name"
                value={draft.name}
                options={CHRONIC_CONDITION_NAME_OPTIONS}
                onChange={(v) => updateDraft({ name: v })}
                onLibraryPick={(name) => {
                  const preset = findChronicConditionPreset(name);
                  if (preset) {
                    updateDraft({ name: preset.name, icdCode: preset.icdCode });
                  } else {
                    updateDraft({ name });
                  }
                }}
                disabled={!canEdit}
                inputPlaceholder="e.g. Type 2 Diabetes Mellitus"
              />
              <StaffPresetField
                label="ICD-10 code"
                value={draft.icdCode}
                options={CHRONIC_ICD10_OPTIONS}
                onChange={(v) => updateDraft({ icdCode: v })}
                disabled={!canEdit}
                inputPlaceholder="e.g. E11.9"
              />
              <div className="form-field">
                <label>Diagnosis date</label>
                <GlassDateInput
                  value={draft.diagnosisDate}
                  onChange={(iso) => updateDraft({ diagnosisDate: iso })}
                  max={new Date().toISOString().split('T')[0]}
                  disabled={!canEdit}
                />
              </div>
              <div className="form-field">
                <label>Severity</label>
                <select
                  value={draft.severity}
                  onChange={(e) => updateDraft({ severity: e.target.value })}
                  disabled={!canEdit}
                >
                  {CHRONIC_SEVERITY_OPTIONS.map((opt) => (
                    <option key={opt.value || 'x'} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label>Pre-existing</label>
                <select
                  value={draft.preExisting ? 'yes' : 'no'}
                  onChange={(e) =>
                    updateDraft({ preExisting: e.target.value === 'yes' })
                  }
                  disabled={!canEdit}
                >
                  <option value="no">No</option>
                  <option value="yes">Yes</option>
                </select>
              </div>
              <StaffPresetField
                className="cc-modal__field-wide"
                label="Current treatment"
                value={draft.currentTreatment}
                options={CHRONIC_TREATMENT_PRESETS}
                onChange={(v) => updateDraft({ currentTreatment: v })}
                disabled={!canEdit}
                multiline
                inputPlaceholder="Medications, lifestyle, monitoring…"
              />
            </div>

            <h3 className="cc-modal__section-title">Hospitalization history</h3>
            <p className="cc-modal__hint">
              Stored with this condition for display; backend uses the patient
              chronic-disease record&apos;s notes field (JSON block).
            </p>
            {draft.hospitalizations.map((h, index) => (
              <div key={index} className="cc-modal__hosp-block">
                <div className="cc-modal__form-grid">
                  <div className="form-field">
                    <label>Admission</label>
                    <GlassDateInput
                      value={h.admissionDate}
                      onChange={(iso) => updateHosp(index, { admissionDate: iso })}
                      max={new Date().toISOString().split('T')[0]}
                      disabled={!canEdit}
                    />
                  </div>
                  <div className="form-field">
                    <label>Discharge</label>
                    <GlassDateInput
                      value={h.dischargeDate}
                      onChange={(iso) => updateHosp(index, { dischargeDate: iso })}
                      disabled={!canEdit}
                    />
                  </div>
                  <StaffPresetField
                    className="cc-modal__field-wide"
                    label="Reason"
                    value={h.reason}
                    options={HOSPITALIZATION_REASON_PRESETS}
                    onChange={(v) => updateHosp(index, { reason: v })}
                    disabled={!canEdit}
                    inputPlaceholder="Admission reason"
                  />
                  <StaffPresetField
                    label="Facility"
                    value={h.facility}
                    options={HOSPITALIZATION_FACILITY_PRESETS}
                    onChange={(v) => updateHosp(index, { facility: v })}
                    disabled={!canEdit}
                    inputPlaceholder="Hospital or facility name"
                  />
                  <StaffPresetField
                    label="Physician"
                    value={h.physician}
                    options={HOSPITALIZATION_PHYSICIAN_PRESETS}
                    onChange={(v) => updateHosp(index, { physician: v })}
                    disabled={!canEdit}
                    inputPlaceholder="Attending or admitting physician"
                  />
                </div>
                {canEdit && draft.hospitalizations.length > 0 && (
                  <button
                    type="button"
                    className="cc-modal__remove-hosp"
                    onClick={() => removeHospRow(index)}
                  >
                    Remove admission
                  </button>
                )}
              </div>
            ))}
            {canEdit && (
              <button
                type="button"
                className="cc-modal__add-hosp"
                onClick={addHospRow}
              >
                + Add hospitalization
              </button>
            )}

            <div className="cc-modal__actions">
              <button
                type="button"
                className="clear-button"
                onClick={closeModal}
                disabled={saving}
              >
                {t('common.close')}
              </button>
              {!isNewCondition && draft.apiId != null && (
                <button
                  type="button"
                  className="clear-button"
                  onClick={() => void removeCondition()}
                  disabled={!canEdit || saving}
                >
                  {t('common.delete')}
                </button>
              )}
              <button
                type="button"
                className="save-button"
                disabled={!canEdit || saving}
                onClick={() => void saveDraft()}
              >
                {saving
                  ? t('common.saving')
                  : isNewCondition
                    ? t('chronic.createCondition')
                    : t('chronic.saveChanges')}
              </button>
            </div>
          </div>
        </div>
      )}

      {staffModalOpen && (
        <div
          className="tab14-staff-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tab5-staff-modal-title"
        >
          <button
            type="button"
            className="tab14-staff-modal__backdrop"
            aria-label={t('common.closeDialog')}
            disabled={staffSubmitting}
            onClick={() => {
              if (!staffSubmitting) {
                setStaffModalOpen(false);
                setPendingAfterStaff(null);
                setDeferOpenNewAfterStaff(false);
              }
            }}
          />
          <div className="tab14-staff-modal__panel">
            <h2 id="tab5-staff-modal-title">{t('common.staffSignIn')}</h2>
            <p className="tab14-staff-modal__hint">
              {t('chronic.staffHint')}
            </p>
            <form onSubmit={(e) => void submitStaffModal(e)}>
              <div className="form-field">
                <label htmlFor="tab5-staff-user">{t('common.staffUsername')}</label>
                <input
                  id="tab5-staff-user"
                  name="username"
                  autoComplete="username"
                  value={staffUsername}
                  onChange={(e) => setStaffUsername(e.target.value)}
                  disabled={staffSubmitting}
                />
              </div>
              <div className="form-field">
                <label htmlFor="tab5-staff-pass">{t('common.password')}</label>
                <input
                  id="tab5-staff-pass"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={staffPassword}
                  onChange={(e) => setStaffPassword(e.target.value)}
                  disabled={staffSubmitting}
                />
              </div>
              {staffModalError && (
                <p className="tab14-staff-modal__error">{staffModalError}</p>
              )}
              <div className="tab14-staff-modal__actions">
                <button
                  type="button"
                  className="tab14-staff-modal__btn tab14-staff-modal__btn--secondary"
                  disabled={staffSubmitting}
                  onClick={() => {
                    setStaffModalOpen(false);
                    setPendingAfterStaff(null);
                    setDeferOpenNewAfterStaff(false);
                  }}
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="tab14-staff-modal__btn tab14-staff-modal__btn--primary"
                  disabled={staffSubmitting}
                >
                  {staffSubmitting ? t('common.signingIn') : t('common.unlockAndContinue')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default Tab5;
