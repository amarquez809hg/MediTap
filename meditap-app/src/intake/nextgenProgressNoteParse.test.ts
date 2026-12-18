import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isNextGenProgressNoteDocument,
  parseNextGenAllergies,
  parseNextGenAssessment,
  parseNextGenLabComponents,
  parseNextGenMedications,
  parseNextGenProgressNote,
  splitNextGenPatientName,
  splitSentences,
} from './nextgenProgressNoteParse';
import { isNextGenHealthcareDocument } from './nextgenHealthcareParse';
import { parseTab14IntakeDocument } from './tab14DocumentParse';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
/** Text exactly as the app's PDF extractor emits it (see snapshot generation in the PR notes). */
const SNAPSHOT = readFileSync(
  join(root, 'test-fixtures/dummyPDFs/nextgen_delacruz_progress_note.snapshot.txt'),
  'utf8'
);

describe('NextGen Progress Note — detection', () => {
  it('recognises the unbranded dialect by its chart labels', () => {
    expect(isNextGenProgressNoteDocument(SNAPSHOT)).toBe(true);
    expect(isNextGenHealthcareDocument(SNAPSHOT)).toBe(true);
  });

  it('does not fire on other EHR text or lone labels', () => {
    expect(isNextGenProgressNoteDocument('Random clinic summary')).toBe(false);
    expect(isNextGenProgressNoteDocument('Person Nbr: 12 only')).toBe(false);
    expect(isNextGenProgressNoteDocument('Patient Health Summary, generated on Aug. 07, 2026')).toBe(false);
  });
});

describe('NextGen Progress Note — De la Cruz fixture', () => {
  const r = parseNextGenProgressNote(SNAPSHOT);

  it('reads Last, First MI and keeps the compound surname whole', () => {
    expect(r.patientFields.familyName).toBe('De la Cruz');
    expect(r.patientFields.givenName).toBe('Guadalupe R');
    expect(r.patientFields.dateOfBirth).toBe('1949-02-08');
    expect(r.patientFields.sexAtBirth).toBe('Female');
    expect(r.patientFields.preferredLanguage).toBe('Spanish');
  });

  it('never uses the CLINIC phone or address as the patient contact', () => {
    expect(r.patientFields.phoneNumber).toBeUndefined();
    expect(r.patientFields.address).toBeUndefined();
    expect(JSON.stringify(r.patientFields)).not.toMatch(/555-0100|Example Way/);
  });

  it('keeps NextGen identifiers for chart matching', () => {
    expect(r.patientFields.otherNotes).toContain('SYN-100235');
    expect(r.patientFields.otherNotes).toContain('000455');
  });

  it('captures the encounter with clinic, provider, date and diagnoses', () => {
    const v = r.hospitalVisits?.[0];
    expect(v?.facilityName).toMatch(/^Sun Valley Family Medicine/);
    expect(v?.attendingPhysician).toBe('Daniel Ortega, MD');
    expect(v?.visitDate).toBe('2026-11-04');
    expect(v?.visitType).toBe('Progress Note');
    expect(v?.reason).toMatch(/memory problems and a fall/i);
    expect(v?.icd10).toBe('R41.81, W18.30XA, E03.9, E53.8, I95.1');
  });

  it('parses all four medications with strength, route, frequency and PRN reason', () => {
    expect(r.medications.map((m) => m.genericName)).toEqual([
      'Levothyroxine',
      'Alendronate',
      'Hydrochlorothiazide',
      'Acetaminophen',
    ]);
    const levo = r.medications[0]!;
    expect(levo.dosage).toBe('75 mcg');
    expect(levo.route).toBe('Oral');
    expect(levo.frequency).toBe('daily');
    expect(levo.sig).toBe('1 tab PO daily before breakfast');
    expect(levo.status).toBe('Active');
    expect(r.medications[1]!.frequency).toBe('weekly');
    const apap = r.medications[3]!;
    expect(apap.dosage).toBe('500 mg');
    expect(apap.frequency).toBe('TID PRN');
    expect(apap.purpose).toBe('pain');
  });

  it('parses the allergy table (drug allergy with reaction + severity)', () => {
    expect(r.noKnownDrugAllergies).toBe(false);
    expect(r.allergies).toHaveLength(1);
    expect(r.allergies[0]).toMatchObject({
      allergyName: 'Codeine',
      allergyType: 'Drug',
      reactionNotes: 'Nausea/vomiting',
      severity: 'Moderate',
    });
  });

  it('reads vitals across the wrapped BP cell and converts height', () => {
    expect(r.patientFields).toMatchObject({
      systolicBp: '128',
      diastolicBp: '70',
      heartRate: '68',
      temperatureF: '97.9',
      respiratoryRate: '16',
      heightInches: '60',
      weightLbs: '121',
      bodyMassIndex: '23.6',
      oxygenSaturation: '97',
    });
    expect(r.vitalsHistory).toHaveLength(2);
    expect(r.vitalsHistory?.[0]).toMatchObject({ recordedDate: '2026-11-04', systolicBp: '128' });
    // "(standing 112/64)" is a second posture reading, not a heart rate or lost data.
    expect(r.vitalsHistory?.[1]).toMatchObject({
      systolicBp: '112',
      diastolicBp: '64',
      recordedTime: 'Standing BP',
    });
  });

  it('parses labs with units, ranges and H/L flags — last flag survives the page break', () => {
    const panel = r.labPanels[0]!;
    expect(panel.date).toBe('2026-11-04');
    expect(panel.components).toEqual([
      expect.objectContaining({ name: 'TSH', value: 6.8, unit: 'uIU/mL', range: '0.4-4.5', interpretation: 'High', critical: true }),
      expect.objectContaining({ name: 'Vitamin B12', value: 210, unit: 'pg/mL', range: '232-1245', interpretation: 'Low' }),
      expect.objectContaining({ name: 'Sodium', value: 133, unit: 'mmol/L', range: '136-145', interpretation: 'Low' }),
    ]);
  });

  it('builds the assessment from ICD-10 rows and does not mistake "B group" for a code', () => {
    const dx = r.extendedSections!.assessment;
    expect(dx.map((d) => d.icd10)).toEqual(['R41.81', 'W18.30XA', 'E03.9', 'E53.8', 'I95.1']);
    expect(dx[3]!.title).toBe('Deficiency of other specified B group vitamins');
    expect(dx[1]!.title).toBe('Fall on same level, unspecified, initial encounter');
    expect(dx[0]).toMatchObject({ codeSystem: 'ICD-10-CM', recordedBy: 'Daniel Ortega, MD' });
  });

  it('merges PMH with assessed ICD-10 and keeps the injury external-cause code out of Problems', () => {
    const byName = Object.fromEntries(r.chronicConditions.map((c) => [c.conditionName, c]));
    expect(byName['Hypothyroidism']).toMatchObject({ icdCode: 'E03.9', prexisting: 'Yes', status: 'Active' });
    expect(byName['Osteoporosis']).toMatchObject({ icdCode: '', prexisting: 'Yes', status: 'History' });
    expect(byName['Osteoarthritis, both knees']).toBeTruthy();
    expect(byName['Orthostatic hypotension']).toMatchObject({ icdCode: 'I95.1', prexisting: 'No' });
    expect(r.chronicConditions.some((c) => c.icdCode === 'W18.30XA')).toBe(false);
    // Hypothyroidism must not be duplicated by the assessment row.
    expect(r.chronicConditions.filter((c) => /hypothyroid/i.test(c.conditionName))).toHaveLength(1);
  });

  it('splits surgical history into procedure, laterality and year', () => {
    const sx = r.extendedSections!.surgicalHistory;
    expect(sx).toHaveLength(2);
    expect(sx[0]).toMatchObject({ title: 'Total abdominal hysterectomy', date: '1990' });
    expect(sx[1]).toMatchObject({ title: 'Cataract extraction', date: '2019', laterality: 'Right' });
  });

  it('turns the plan into discrete, categorised orders', () => {
    const plan = r.extendedSections!.planOfTreatment;
    expect(plan.length).toBeGreaterThanOrEqual(6);
    expect(plan[0]).toMatchObject({
      detail: 'Increase levothyroxine to 88 mcg daily.',
      category: 'Medication order',
    });
    expect(plan.find((p) => /MRI/.test(p.detail))?.category).toBe('Imaging');
    expect(plan.find((p) => /Repeat TSH/.test(p.detail))?.category).toBe('Lab');
  });

  it('keeps narrative sections as notes and the e-signature with its own date', () => {
    const titles = r.extendedSections!.notes.map((n) => n.title);
    expect(titles).toEqual([
      'Chief Complaint',
      'History of Present Illness',
      'Review of Systems',
      'Physical Exam',
      'Electronic signature',
    ]);
    const hpi = r.extendedSections!.notes[1]!;
    // Glued "Illness77" must be split so the narrative starts cleanly.
    expect(hpi.detail).toMatch(/^77 y\/o female brought by daughter/);
    expect(r.extendedSections!.notes.at(-1)).toMatchObject({
      recordedBy: 'Daniel Ortega, MD',
      date: '2026-11-04',
    });
  });

  it('records the explicit MoCA score as a mental-status entry', () => {
    expect(r.extendedSections!.mentalStatus[0]).toMatchObject({ title: 'MoCA', score: '19/30' });
  });

  it('captures payer and encounter provider as care team', () => {
    expect(r.insurances[0]?.providerName).toBe('Sample Medicare Advantage');
    expect(r.extendedSections!.careTeamMembers[0]).toMatchObject({
      title: 'Daniel Ortega, MD',
      role: 'Encounter provider',
    });
  });
});

describe('NextGen Progress Note — routing through parseTab14IntakeDocument', () => {
  it('runs for the NextGen selection and for Auto-detect', () => {
    for (const preferredVendor of ['nextgen', 'auto', undefined] as const) {
      const out = parseTab14IntakeDocument(SNAPSHOT, { preferredVendor });
      expect(out.patientFields.familyName, String(preferredVendor)).toBe('De la Cruz');
      expect(out.medications).toHaveLength(4);
      expect(out.patientFields.phoneNumber).toBeUndefined();
    }
  });

  it('is skipped when another vendor or Generic is selected', () => {
    for (const preferredVendor of ['athena', 'meditech', 'epic', 'generic'] as const) {
      const out = parseTab14IntakeDocument(SNAPSHOT, { preferredVendor });
      expect(out.extendedSections?.assessment ?? [], preferredVendor).toHaveLength(0);
    }
  });

  it('falls back to general extract for a non-progress-note NextGen selection', () => {
    const out = parseTab14IntakeDocument('Patient: Jane Roe\nDOB: 03/15/1976\nLisinopril 10 mg oral daily', {
      preferredVendor: 'nextgen',
    });
    expect(out.extendedSections?.assessment ?? []).toHaveLength(0);
  });
});

describe('NextGen Progress Note — layout tolerance', () => {
  it('parses the same note when every field sits on its own line', () => {
    const multiline = SNAPSHOT.replace(
      /\s(Chief Complaint|History of Present Illness|Past Medical History|Past Surgical History|Medications|Allergies|Vital Signs|Review of Systems|Physical Exam|Lab Results|Assessment|Plan)(?=[\sA-Z0-9])/g,
      '\n$1\n'
    ).replace(/ (Patient:|Enc Date:|Med Rec Nbr:|Provider:|Sex:|Insurance:)/g, '\n$1');
    const r = parseNextGenProgressNote(multiline);
    expect(r.patientFields.familyName).toBe('De la Cruz');
    expect(r.medications).toHaveLength(4);
    expect(r.allergies).toHaveLength(1);
    expect(r.labPanels[0]!.components).toHaveLength(3);
    expect(r.extendedSections!.assessment).toHaveLength(5);
    expect(r.vitalsHistory?.[0]?.systolicBp).toBe('128');
  });

  it('does not require every section (no allergies/labs/plan)', () => {
    const slim = `Clinic One | 1 Main St, Austin, TX 78701 | (512) 555-0101 Progress Note Patient: Roe, Jane Person Nbr: P-1 Enc Date: 01/02/2026 DOB: 03/15/1976 (49 y) Med Rec Nbr: 9 Provider: Sam Lee, MD Sex: F Language: English Insurance: Acme Chief Complaint Cough. History of Present Illness Two days of cough. Medications Medication Sig Status Lisinopril 10 mg tablet 1 tab PO daily Active Electronically signed by Sam Lee, MD on 01/02/2026`;
    const r = parseNextGenProgressNote(slim);
    expect(r.patientFields).toMatchObject({ familyName: 'Roe', givenName: 'Jane', dateOfBirth: '1976-03-15' });
    expect(r.medications).toHaveLength(1);
    expect(r.allergies).toEqual([]);
    expect(r.labPanels).toEqual([]);
    expect(r.extendedSections!.assessment).toEqual([]);
  });

  it('flags NKDA instead of inventing an allergy row', () => {
    expect(parseNextGenAllergies('Allergen Reaction Severity NKDA')).toEqual({ rows: [], nkda: true });
  });
});

describe('NextGen Progress Note — helpers', () => {
  it('splits names with and without a comma', () => {
    expect(splitNextGenPatientName('De la Cruz, Guadalupe R')).toEqual({ family: 'De la Cruz', given: 'Guadalupe R' });
    expect(splitNextGenPatientName('Jane Roe')).toEqual({ given: 'Jane', family: 'Roe' });
  });

  it('keeps multi-word allergens and handles several rows', () => {
    const { rows } = parseNextGenAllergies(
      'Allergen Reaction Severity Sulfa drugs Hives Moderate Cat dander Sneezing Mild Penicillin Anaphylaxis Severe'
    );
    expect(rows.map((a) => [a.allergyName, a.reactionNotes, a.severity])).toEqual([
      ['Sulfa drugs', 'Hives', 'Moderate'],
      ['Cat dander', 'Sneezing', 'Mild'],
      ['Penicillin', 'Anaphylaxis', 'Severe'],
    ]);
  });

  it('handles a medication with no strength and unknown status gracefully', () => {
    expect(parseNextGenMedications('Medication Sig Status Oxygen 2 L/min NC Active')).toHaveLength(1);
    expect(parseNextGenMedications('Medication Sig Status')).toEqual([]);
  });

  it('parses labs that have no unit, comparator ranges and unflagged rows', () => {
    const c = parseNextGenLabComponents('Test Result Ref Range Flag pH 7.4 7.35-7.45 LDL 160 mg/dL <100 H Lipase 40 U/L 13-60');
    expect(c.map((x) => [x.name, x.unit, x.range, x.interpretation])).toEqual([
      ['pH', '', '7.35-7.45', ''],
      ['LDL', 'mg/dL', '<100', 'High'],
      ['Lipase', 'U/L', '13-60', ''],
    ]);
  });

  it('only treats a code as ICD-10 when a capitalised description follows', () => {
    expect(
      parseNextGenAssessment('ICD-10 Diagnosis E53.8 Vitamin B12 deficiency without anemia D51.9 Anemia').map((d) => d.code)
    ).toEqual(['E53.8', 'D51.9']);
  });

  it('splits sentences without breaking decimals or abbreviations', () => {
    expect(splitSentences('Give 0.5 mg now. Consult Dr. Lee tomorrow. Done.')).toEqual([
      'Give 0.5 mg now.',
      'Consult Dr. Lee tomorrow.',
      'Done.',
    ]);
  });
});
