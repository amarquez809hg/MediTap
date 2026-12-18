/**
 * NextGen Healthcare — "Progress Note" encounter PDF dialect.
 *
 * Trained on `test-fixtures/dummyPDFs/nextgen_delacruz_progress_note.pdf` (synthetic).
 * These PDFs do NOT carry the word "NextGen"; they are recognised by NextGen's own
 * chart labels: `Person Nbr`, `Med Rec Nbr` and `Enc Date` in the demographics banner.
 *
 * Layout facts the parser relies on (observed from the text layer):
 *   - Every page repeats a header line: `<banner> | Last, First M DOB mm/dd/yyyy
 *     Person Nbr XXX Page N` — it must be stripped or it lands inside the previous
 *     section (page 2 header sits inside the Lab Results block).
 *   - Section titles are glued to the next text with no space (`Illness77 y/o`,
 *     `ExamGeneral:`, `PlanIncrease`, `SpO2128/70`).
 *   - Tables (Medications / Allergies / Vital Signs / Lab Results / ICD-10) arrive as a
 *     flat run of tokens, with the header row first and rows ending in a status /
 *     severity / flag token. The BP cell can wrap across lines (`128/70 (standing`
 *     newline `112/64)`).
 *   - Name is `Last, First MI` and the clinic phone / address are the CLINIC's, never
 *     the patient's.
 *
 * Section order is NOT assumed: headers are located by position and sorted, so a
 * template that omits or reorders sections still splits correctly.
 */

import { tryParseDateToIso } from './intakeDateParse';
import { collapseWs, splitPersonName } from './intakeFieldLabels';
import { withSanitizedPatientFieldWarnings } from './intakeFieldWarnings';
import type {
  Tab14AllergyRow,
  Tab14ChronicRow,
  Tab14HospitalFields,
  Tab14InsuranceRow,
  Tab14IntakeParseResult,
  Tab14LabComponent,
  Tab14LabPanel,
  Tab14MedicationRow,
  Tab14PatientFields,
  Tab14VitalReading,
} from './tab14IntakeTypes';
import { emptyInsuranceRow } from './tab14IntakeTypes';
import type { Tab14ClinicalEntry } from './tab14PortabilitySections';
import { emptyClinicalEntry, emptyExtendedSections } from './tab14PortabilitySections';

/* ------------------------------------------------------------------ */
/* Detection                                                          */
/* ------------------------------------------------------------------ */

/**
 * NextGen EHR chart labels. `Person Nbr` is the NextGen person identifier; it is
 * paired with `Med Rec Nbr` or `Enc Date` so a stray "Person Nbr" elsewhere is not enough.
 */
export function isNextGenProgressNoteDocument(text: string): boolean {
  const flat = collapseWs(text);
  if (!/\bPerson\s+Nbr\b/i.test(flat)) return false;
  return /\bMed\s+Rec\s+Nbr\b/i.test(flat) || /\bEnc(?:ounter)?\s+Date\b/i.test(flat);
}

/* ------------------------------------------------------------------ */
/* Preprocess + section split                                         */
/* ------------------------------------------------------------------ */

const SECTION_TITLES = [
  'Chief Complaint',
  'History of Present Illness',
  'Past Medical History',
  'Past Surgical History',
  'Family History',
  'Social History',
  'Medications',
  'Allergies',
  'Vital Signs',
  'Review of Systems',
  'Physical Exam',
  'Lab Results',
  'Assessment',
  'Plan',
] as const;

type SectionTitle = (typeof SECTION_TITLES)[number];

const SIGNATURE_RE = /Electronically\s+signed\s+by\s+(.+?)\s+on\s+(\d{1,2}\/\d{1,2}\/\d{4})/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type PageHeader = { name: string };

/**
 * Remove the repeated per-page header and return the flattened single-spaced text.
 * Anchored to a line start so it can never swallow a trailing lab flag ("... 136-145 L").
 */
export function preprocessNextGenText(raw: string): { flat: string; pageHeaders: PageHeader[] } {
  const pageHeaders: PageHeader[] = [];
  const headerRe =
    /(?:^|\n)[ \t]*(?:[^|\n]{0,80}\|[ \t]*)?([^|\n]{2,60}?)[ \t]+DOB[ \t]+\d{1,2}\/\d{1,2}\/\d{4}[ \t]+Person[ \t]+Nbr[ \t]+[\w-]+[ \t]+Page[ \t]+\d+/gi;
  let text = raw.replace(/\r\n/g, '\n').replace(headerRe, (_m, name: string) => {
    pageHeaders.push({ name: collapseWs(name) });
    return '\n';
  });

  // Glued section titles / table tails: "Illness77", "ExamGeneral", "PlanIncrease", "SpO2128/70".
  for (const title of SECTION_TITLES) {
    text = text.replace(new RegExp(`\\b(${escapeRe(title)})(?=[A-Z0-9])`, 'g'), '$1 ');
  }
  text = text.replace(/\b(SpO2)(?=\d)/g, '$1 ');

  return { flat: collapseWs(text), pageHeaders };
}

function splitSections(flat: string): { head: string; sections: Partial<Record<SectionTitle, string>>; signature: string } {
  const sig = flat.match(SIGNATURE_RE);
  const sigIndex = sig?.index ?? flat.length;
  const body = flat.slice(0, sigIndex);

  const firstTitle = body.search(/\bChief Complaint\b/);
  const searchFrom = firstTitle >= 0 ? firstTitle : 0;

  const hits: Array<{ title: SectionTitle; start: number; end: number }> = [];
  for (const title of SECTION_TITLES) {
    const re = new RegExp(`\\b${escapeRe(title)}(?![A-Za-z])`);
    const m = re.exec(body.slice(searchFrom));
    if (!m) continue;
    const start = searchFrom + m.index;
    hits.push({ title, start, end: start + title.length });
  }
  hits.sort((a, b) => a.start - b.start);

  const sections: Partial<Record<SectionTitle, string>> = {};
  for (let i = 0; i < hits.length; i += 1) {
    const h = hits[i]!;
    const next = hits[i + 1];
    sections[h.title] = collapseWs(body.slice(h.end, next ? next.start : body.length));
  }

  const head = collapseWs(body.slice(0, hits[0]?.start ?? body.length));
  return { head, sections, signature: sig ? sig[0] : '' };
}

/* ------------------------------------------------------------------ */
/* Demographics banner                                                */
/* ------------------------------------------------------------------ */

const BANNER_LABELS =
  'Patient|Person Nbr|Enc Date|Encounter Date|DOB|Med Rec Nbr|Provider|Sex|Language|Insurance|Marital Status|Race|Ethnicity|Phone|Address|Email';

function bannerField(head: string, label: string): string {
  const re = new RegExp(
    `\\b${escapeRe(label)}:\\s*(.+?)(?=\\s+(?:${BANNER_LABELS}):|\\s*$)`,
    'i'
  );
  return collapseWs(head.match(re)?.[1] ?? '');
}

type Banner = {
  clinicName: string;
  clinicAddress: string;
  clinicPhone: string;
  noteTitle: string;
  patientName: string;
  personNbr: string;
  medRecNbr: string;
  encDateIso: string;
  encDateRaw: string;
  dobIso: string;
  provider: string;
  sex: string;
  language: string;
  insurance: string;
  maritalStatus: string;
  race: string;
  ethnicity: string;
  email: string;
  phone: string;
  address: string;
};

function parseBanner(head: string, fallbackName: string): Banner {
  const clinicLine = head.match(
    /^\s*([^|]{3,90}?)\s*\|\s*([^|]{3,140}?)\s*\|\s*(\(?\d{3}\)?[\s.-]?\d{3}[-.\s]\d{4})\s+(.+?)\s+Patient:/i
  );
  const encDateRaw = bannerField(head, 'Enc Date') || bannerField(head, 'Encounter Date');
  const dobRaw = bannerField(head, 'DOB');
  const dobDate = dobRaw.match(/\d{1,2}\/\d{1,2}\/\d{4}/)?.[0] ?? dobRaw;

  return {
    clinicName: clinicLine ? collapseWs(clinicLine[1]!) : '',
    clinicAddress: clinicLine ? collapseWs(clinicLine[2]!) : '',
    clinicPhone: clinicLine ? collapseWs(clinicLine[3]!) : '',
    noteTitle: clinicLine ? collapseWs(clinicLine[4]!) : '',
    patientName: bannerField(head, 'Patient') || fallbackName,
    personNbr: bannerField(head, 'Person Nbr'),
    medRecNbr: bannerField(head, 'Med Rec Nbr'),
    encDateRaw,
    encDateIso: tryParseDateToIso(encDateRaw) ?? '',
    dobIso: tryParseDateToIso(dobDate) ?? '',
    provider: bannerField(head, 'Provider'),
    sex: bannerField(head, 'Sex'),
    language: bannerField(head, 'Language'),
    insurance: bannerField(head, 'Insurance'),
    maritalStatus: bannerField(head, 'Marital Status'),
    race: bannerField(head, 'Race'),
    ethnicity: bannerField(head, 'Ethnicity'),
    email: bannerField(head, 'Email'),
    phone: bannerField(head, 'Phone'),
    address: bannerField(head, 'Address'),
  };
}

/** NextGen prints `Last, First MI`. */
export function splitNextGenPatientName(full: string): { given?: string; family?: string } {
  const name = collapseWs(full);
  if (!name) return {};
  const comma = name.indexOf(',');
  if (comma > 0) {
    const family = collapseWs(name.slice(0, comma));
    const given = collapseWs(name.slice(comma + 1));
    return { given: given || undefined, family: family || undefined };
  }
  return splitPersonName(name);
}

function sexLabel(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === 'f' || s === 'female') return 'Female';
  if (s === 'm' || s === 'male') return 'Male';
  return raw.trim();
}

/* ------------------------------------------------------------------ */
/* Vitals (column-aware; BP may carry a second posture reading)       */
/* ------------------------------------------------------------------ */

type VitalCol = 'bp' | 'pulse' | 'temp' | 'resp' | 'ht' | 'wt' | 'bmi' | 'spo2';

const VITAL_HEADER_TOKENS: Array<[RegExp, VitalCol]> = [
  [/^BP\b/i, 'bp'],
  [/^(?:Pulse|HR|Heart\s+Rate)\b/i, 'pulse'],
  [/^Temp(?:erature)?\b/i, 'temp'],
  [/^(?:Resp(?:irations?)?|RR)\b/i, 'resp'],
  [/^(?:Ht|Height)\b/i, 'ht'],
  [/^(?:Wt|Weight)\b/i, 'wt'],
  [/^BMI\b/i, 'bmi'],
  [/^(?:SpO2|O2\s*Sat)\b/i, 'spo2'],
];

type ParsedVitals = {
  primary: Partial<Tab14VitalReading>;
  posture?: { label: string; systolic: string; diastolic: string };
  any: boolean;
};

function parseVitals(block: string): ParsedVitals {
  let rest = block.trim();
  const cols: VitalCol[] = [];
  for (;;) {
    let matched = false;
    for (const [re, col] of VITAL_HEADER_TOKENS) {
      const m = rest.match(re);
      if (m) {
        cols.push(col);
        rest = rest.slice(m[0].length).trimStart();
        matched = true;
        break;
      }
    }
    if (!matched) break;
  }

  const primary: Partial<Tab14VitalReading> = {};
  let posture: ParsedVitals['posture'];
  let any = false;

  for (const col of cols) {
    rest = rest.trimStart();
    let m: RegExpMatchArray | null;
    switch (col) {
      case 'bp': {
        m = rest.match(
          /^(\d{2,3})\s*\/\s*(\d{2,3})(?:\s*\(\s*([A-Za-z]+)\s+(\d{2,3})\s*\/\s*(\d{2,3})\s*\))?/
        );
        if (m) {
          primary.systolicBp = m[1];
          primary.diastolicBp = m[2];
          if (m[3]) posture = { label: m[3], systolic: m[4]!, diastolic: m[5]! };
        }
        break;
      }
      case 'pulse':
        m = rest.match(/^(\d{2,3})\b/);
        if (m) primary.heartRate = m[1];
        break;
      case 'temp':
        m = rest.match(/^(\d{2,3}(?:\.\d+)?)\s*°?\s*([FC])\b/i);
        if (m) {
          if (m[2]!.toUpperCase() === 'F') primary.temperatureF = m[1];
          else primary.temperatureC = m[1];
        }
        break;
      case 'resp':
        m = rest.match(/^(\d{1,2})\b/);
        if (m) primary.respiratoryRate = m[1];
        break;
      case 'ht': {
        m = rest.match(/^(\d+)\s*'\s*(\d+)?\s*"?/);
        if (m) {
          primary.heightInches = String(Number(m[1]) * 12 + Number(m[2] ?? 0));
        } else {
          m = rest.match(/^(\d+(?:\.\d+)?)\s*(in|cm)\b/i);
          if (m) {
            primary.heightInches =
              m[2]!.toLowerCase() === 'cm'
                ? String(Math.round((Number(m[1]) / 2.54) * 10) / 10)
                : m[1];
          }
        }
        break;
      }
      case 'wt':
        m = rest.match(/^(\d+(?:\.\d+)?)\s*(lbs?|kg)\b/i);
        if (m) {
          primary.weightLbs =
            m[2]!.toLowerCase() === 'kg'
              ? String(Math.round(Number(m[1]) * 2.20462 * 10) / 10)
              : m[1];
        }
        break;
      case 'bmi':
        m = rest.match(/^(\d{1,2}(?:\.\d+)?)\b/);
        if (m) primary.bodyMassIndex = m[1];
        break;
      case 'spo2':
        m = rest.match(/^(\d{2,3})\s*%?/);
        if (m) primary.oxygenSaturation = m[1];
        break;
      default:
        m = null;
    }
    if (!m) break;
    any = true;
    rest = rest.slice(m[0].length);
  }

  return { primary, posture, any };
}

/* ------------------------------------------------------------------ */
/* Medications                                                        */
/* ------------------------------------------------------------------ */

const MED_STATUS = 'Active|Inactive|Discontinued|Completed|Stopped|On Hold|Held|Expired';

const ROUTE_MAP: Array<[RegExp, string]> = [
  [/\bPO\b|\bby mouth\b|\boral(?:ly)?\b/i, 'Oral'],
  [/\bIV\b|\bintravenous\b/i, 'Intravenous'],
  [/\bIM\b|\bintramuscular\b/i, 'Intramuscular'],
  [/\bSC\b|\bSQ\b|\bSUBQ\b|\bsubcutaneous\b/i, 'Subcutaneous'],
  [/\bSL\b|\bsublingual\b/i, 'Sublingual'],
  [/\bPR\b|\brectal(?:ly)?\b/i, 'Rectal'],
  [/\btopical(?:ly)?\b|\bTOP\b/i, 'Topical'],
  [/\binhal(?:e|ed|ation)\b|\bINH\b/i, 'Inhalation'],
];

const FREQUENCY_RE =
  /\b(once daily|twice daily|daily|weekly|monthly|BID|TID|QID|QD|QHS|QAM|QPM|q\s?\d+(?:-\d+)?\s?h(?:ours?)?|every\s+\d+(?:-\d+)?\s+(?:hours?|days?|weeks?|months?)|nightly|at bedtime)\b(\s+PRN)?/i;

function parseMedicationRow(rowText: string, status: string): Tab14MedicationRow | null {
  const row = collapseWs(rowText);
  if (row.length < 3) return null;

  const m = row.match(
    /^(.+?)\s+(\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?\s*(?:mcg|mg|g|gm|mEq|units?|IU|mL|ml|%)(?:\/\s*(?:mL|ml|g|hr|h|actuation|spray))?)\s+(?:(?:tablets?|tabs?|capsules?|caps?|solution|suspension|cream|ointment|patch(?:es)?|inhaler|injection|syrup|drops?|spray|gel|lozenge|suppository|elixir|powder|film|pen|kit)\b\s*)?(.*)$/i
  );
  const name = m ? collapseWs(m[1]!) : row;
  const strength = m ? collapseWs(m[2]!) : '';
  const sig = m ? collapseWs(m[3] ?? '') : '';

  if (!name || /^(medication|sig|status)$/i.test(name)) return null;

  let route = '';
  for (const [re, label] of ROUTE_MAP) {
    if (re.test(sig)) {
      route = label;
      break;
    }
  }

  const freqM = sig.match(FREQUENCY_RE);
  let frequency = '';
  if (freqM) {
    const base = freqM[1]!;
    frequency = /^[A-Za-z]{2,4}$/.test(base) && base === base.toUpperCase() ? base : base.toLowerCase();
    if (freqM[2]) frequency = `${frequency} PRN`;
  }

  const prnReason = sig.match(/\bPRN\s+(?:for\s+)?(.+)$/i)?.[1];

  return {
    genericName: name,
    brandName: '',
    dosage: strength,
    route,
    frequency,
    startDate: '',
    endDate: '',
    purpose: prnReason ? collapseWs(prnReason) : '',
    prescribingPhysician: '',
    notesMedication: sig,
    sig,
    status: status.replace(/^./, (c) => c.toUpperCase()),
    authoredOn: '',
    fillQuantity: '',
    recordedBy: '',
    organization: '',
    recordedTime: '',
  };
}

export function parseNextGenMedications(block: string): Tab14MedicationRow[] {
  const body = collapseWs(block).replace(
    /^(?:(?:Medication|Sig|Status|Start Date|Prescriber|Dose|Route|Frequency)\s+)+/i,
    ''
  );
  if (!body || /^(?:none|no\s+(?:known\s+)?medications?)\b/i.test(body)) return [];

  const rows: Tab14MedicationRow[] = [];
  const re = new RegExp(`(\\S[\\s\\S]*?)\\s+(${MED_STATUS})(?=\\s+\\S|\\s*$)`, 'gi');
  for (const m of body.matchAll(re)) {
    const row = parseMedicationRow(m[1]!, m[2]!);
    if (row) rows.push(row);
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Allergies                                                          */
/* ------------------------------------------------------------------ */

const ALLERGY_SEVERITY =
  'Mild|Moderate|Severe|Life[- ]?threatening|Intolerance|Unknown|Not\\s+available';

/** Second tokens that extend a one-word allergen ("Sulfa drugs", "Cat dander"). */
const ALLERGEN_CONTINUATION = new Set([
  'antibiotic',
  'antibiotics',
  'drug',
  'drugs',
  'dander',
  'products',
  'product',
  'nuts',
  'nut',
  'oil',
  'pollen',
  'mites',
  'mite',
  'extract',
  'venom',
  'contrast',
  'dye',
  'medications',
  'inhibitors',
  'blockers',
  'nsaids',
  'sulfate',
  'sodium',
  'acid',
]);

const DRUG_ALLERGEN_RE =
  /(cillin|mycin|cycline|floxacin|sulfa|sulfon|codeine|morphine|opioid|nsaid|aspirin|ibuprofen|naproxen|statin|pril\b|sartan|\bcef|ceph|azole|vancomycin|insulin|contrast|iodine|heparin|tramadol|hydrocodone|oxycodone|lidocaine|antibiotic|drug)/i;
const FOOD_ALLERGEN_RE =
  /(peanut|tree nut|\bnuts?\b|shellfish|shrimp|\bfish\b|\begg|\bmilk\b|dairy|wheat|gluten|\bsoy|sesame|strawberr|fruit)/i;
const ENV_ALLERGEN_RE = /(dander|pollen|\bdust|\bmold|\bmites?\b|grass|ragweed|\bcat\b|\bdog\b|\bbee\b|wasp|venom|latex)/i;

function allergenType(name: string): string {
  if (DRUG_ALLERGEN_RE.test(name)) return 'Drug';
  if (FOOD_ALLERGEN_RE.test(name)) return 'Food';
  if (ENV_ALLERGEN_RE.test(name)) return 'Environmental';
  return '';
}

export function parseNextGenAllergies(block: string): { rows: Tab14AllergyRow[]; nkda: boolean } {
  const body = collapseWs(block).replace(/^(?:(?:Allergen|Reaction|Severity|Onset)\s+)+/i, '');
  if (!body) return { rows: [], nkda: false };
  if (/^(?:NKDA|NKA|No\s+known(?:\s+drug)?\s+allergies|None(?:\s+(?:known|reported|recorded))?)\b/i.test(body)) {
    return { rows: [], nkda: true };
  }

  const rows: Tab14AllergyRow[] = [];
  const re = new RegExp(`(\\S[\\s\\S]*?)\\s+(${ALLERGY_SEVERITY})(?=\\s+\\S|\\s*$)`, 'gi');
  for (const m of body.matchAll(re)) {
    const tokens = collapseWs(m[1]!).split(' ');
    let n = 1;
    while (n < tokens.length - 1 && ALLERGEN_CONTINUATION.has(tokens[n]!.toLowerCase())) n += 1;
    const allergen = tokens.slice(0, n).join(' ');
    const reaction = tokens.slice(n).join(' ');
    if (!allergen) continue;
    const type = allergenType(allergen);
    rows.push({
      allergyName: allergen,
      allergyType: type,
      allergyTypeOther: '',
      severity: m[2]!.replace(/^./, (c) => c.toUpperCase()),
      reactionNotes: reaction,
      lastObserved: '',
      allergenId: '',
      category: type.toLowerCase(),
      criticality: '',
      code: '',
      codeSystem: '',
      recordedBy: '',
      organization: '',
      recordedTime: '',
    });
  }
  return { rows, nkda: false };
}

/* ------------------------------------------------------------------ */
/* Labs                                                               */
/* ------------------------------------------------------------------ */

const LAB_FLAG_LABEL: Record<string, string> = {
  H: 'High',
  L: 'Low',
  HH: 'Critical high',
  LL: 'Critical low',
  A: 'Abnormal',
  AA: 'Critical abnormal',
  N: 'Normal',
};

export function parseNextGenLabComponents(block: string): Tab14LabComponent[] {
  const body = collapseWs(block).replace(/^(?:(?:Test|Result|Ref Range|Reference Range|Flag|Units?)\s+)+/i, '');
  if (!body) return [];

  const components: Tab14LabComponent[] = [];
  const re =
    /([A-Za-z][A-Za-z0-9 ()/,'.%-]*?)\s+([<>]=?\s*)?(-?\d+(?:\.\d+)?)\s+(?:([A-Za-z%µμ][^\s]*)\s+)?(\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?|[<>]=?\s*\d+(?:\.\d+)?)(?:\s+(HH|LL|AA|H|L|A|N)(?=\s|$))?(?=\s+\S|\s*$)/g;
  for (const m of body.matchAll(re)) {
    const name = collapseWs(m[1]!);
    if (name.length < 2) continue;
    const flag = (m[6] ?? '').toUpperCase();
    const comparator = collapseWs(m[2] ?? '');
    const numeric = Number(m[3]);
    components.push({
      name,
      value: comparator ? undefined : Number.isFinite(numeric) ? numeric : undefined,
      textValue: comparator ? `${comparator}${m[3]}` : undefined,
      unit: m[4] ?? '',
      range: collapseWs(m[5] ?? '').replace(/\s*-\s*/, '-'),
      critical: Boolean(flag) && flag !== 'N',
      interpretation: flag ? (LAB_FLAG_LABEL[flag] ?? flag) : '',
    });
  }
  return components;
}

/* ------------------------------------------------------------------ */
/* ICD-10 assessment                                                  */
/* ------------------------------------------------------------------ */

export type NextGenDiagnosis = { code: string; description: string };

export function parseNextGenAssessment(block: string): NextGenDiagnosis[] {
  const body = collapseWs(block).replace(/^(?:(?:ICD-?10|Diagnosis|Code|Description)\s+)+/i, '');
  if (!body) return [];

  // A code only counts when the next word is capitalised (a description) — this keeps
  // "Vitamin B12 deficiency" from being read as a B12 code.
  const codeRe = /(?:^|\s)([A-Z]\d{2}(?:\.[0-9A-Z]{1,4})?)(?=\s+[A-Z])/g;
  const marks: Array<{ code: string; descStart: number; start: number }> = [];
  for (const m of body.matchAll(codeRe)) {
    const start = (m.index ?? 0) + (m[0].startsWith(' ') ? 1 : 0);
    marks.push({ code: m[1]!, start, descStart: start + m[1]!.length });
  }
  const out: NextGenDiagnosis[] = [];
  for (let i = 0; i < marks.length; i += 1) {
    const cur = marks[i]!;
    const next = marks[i + 1];
    const description = collapseWs(body.slice(cur.descStart, next ? next.start : body.length));
    if (description) out.push({ code: cur.code, description });
  }
  return out;
}

/** External-cause codes (V/W/X/Y) describe how an injury happened, not a chronic problem. */
function isExternalCauseCode(code: string): boolean {
  return /^[VWXY]/i.test(code);
}

/* ------------------------------------------------------------------ */
/* History lists                                                      */
/* ------------------------------------------------------------------ */

function splitList(block: string): string[] {
  return collapseWs(block)
    .split(/\s*;\s*|\s+•\s+/)
    .map((s) => collapseWs(s))
    .filter((s) => s && !/^(?:none|no\s+(?:significant\s+)?(?:past\s+)?(?:medical|surgical)\s+history|n\/a)\.?$/i.test(s));
}

function parseSurgicalHistory(block: string, enc: Banner): Tab14ClinicalEntry[] {
  return splitList(block).map((item) => {
    const yearM = item.match(/^(.*?)(?:,\s*((?:\d{1,2}\/\d{1,2}\/)?\d{4}))?\.?$/);
    const head = collapseWs(yearM?.[1] ?? item);
    const when = yearM?.[2] ?? '';
    const comma = head.indexOf(',');
    const title = comma > 0 ? collapseWs(head.slice(0, comma)) : head;
    const qualifier = comma > 0 ? collapseWs(head.slice(comma + 1)) : '';
    const lat = qualifier.match(/\b(right|left|bilateral|both)\b/i)?.[1];
    return {
      ...emptyClinicalEntry(),
      title,
      detail: qualifier || item,
      date: when.includes('/') ? (tryParseDateToIso(when) ?? when) : when,
      laterality: lat ? lat.replace(/^./, (c) => c.toUpperCase()) : '',
      place: enc.clinicName,
      notes: 'Past Surgical History',
    };
  });
}

function parsePastMedicalHistory(block: string): Tab14ChronicRow[] {
  return splitList(block).map((name) => ({
    conditionName: name.replace(/\.$/, ''),
    icdCode: '',
    diagnosisDate: '',
    severity: '',
    prexisting: 'Yes',
    notesChronicConditions: 'Past Medical History',
    status: 'History',
  }));
}

/* ------------------------------------------------------------------ */
/* Plan                                                               */
/* ------------------------------------------------------------------ */

const ABBREVIATION_TAIL = /\b(?:Dr|Mr|Mrs|Ms|vs|approx|e\.g|i\.e|No)\.$/;

export function splitSentences(text: string): string[] {
  const pieces = (text.match(/(?:[^.!?]|[.!?](?=\S))+[.!?]?/g) ?? []).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const piece of pieces) {
    const prev = out[out.length - 1];
    if (prev && ABBREVIATION_TAIL.test(prev)) out[out.length - 1] = `${prev} ${piece}`;
    else out.push(piece);
  }
  return out;
}

function planCategory(sentence: string): string {
  if (/^(?:increase|decrease|start|stop|continue|resume|hold|discontinue|begin|titrate|taper|switch)\b/i.test(sentence)) {
    return 'Medication order';
  }
  if (/\b(?:MRI|CT|x-?ray|ultrasound|echo(?:cardiogram)?|mammogram|DEXA)\b/i.test(sentence)) return 'Imaging';
  if (/\breferral\b/i.test(sentence)) return 'Referral';
  if (/^(?:repeat|recheck|check|order)\b.*\b(?:TSH|BMP|CMP|CBC|A1c|labs?|panel|level)\b/i.test(sentence)) return 'Lab';
  return '';
}

/* ------------------------------------------------------------------ */
/* Screeners mentioned as explicit scores in the narrative            */
/* ------------------------------------------------------------------ */

function parseScreeners(narrative: string, enc: Banner): Tab14ClinicalEntry[] {
  const out: Tab14ClinicalEntry[] = [];
  const re = /\b(MoCA|MMSE|Mini-?Cog|PHQ-?9|PHQ-?2|GAD-?7|SLUMS)\b\s*(?:score\s*)?[:=]?\s*(\d{1,2}(?:\s*\/\s*\d{1,2})?)/gi;
  const seen = new Set<string>();
  for (const m of narrative.matchAll(re)) {
    const tool = m[1]!.replace(/-/g, '').toUpperCase().replace('MINICOG', 'Mini-Cog').replace('MOCA', 'MoCA');
    if (seen.has(tool)) continue;
    seen.add(tool);
    const score = collapseWs(m[2]!).replace(/\s*\/\s*/, '/');
    out.push({
      ...emptyClinicalEntry(),
      title: tool,
      detail: `${tool} ${score}`,
      score,
      date: enc.encDateIso,
      recordedBy: enc.provider,
      place: enc.clinicName,
      notes: 'Score stated in History of Present Illness',
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Orchestrator                                                       */
/* ------------------------------------------------------------------ */

function noteEntry(
  title: string,
  detail: string,
  enc: Banner,
  noteType: string
): Tab14ClinicalEntry {
  return {
    ...emptyClinicalEntry(),
    title,
    detail,
    date: enc.encDateIso,
    recordedBy: enc.provider,
    place: enc.clinicName,
    noteType,
  };
}

export function parseNextGenProgressNote(raw: string): Tab14IntakeParseResult {
  const { flat, pageHeaders } = preprocessNextGenText(raw);
  const { head, sections, signature } = splitSections(flat);
  const enc = parseBanner(head, pageHeaders[0]?.name ?? '');
  const noteType = enc.noteTitle || 'Progress Note';

  /* patient ----------------------------------------------------- */
  const name = splitNextGenPatientName(enc.patientName);
  const patientFields: Tab14PatientFields = {};
  if (name.given) patientFields.givenName = name.given;
  if (name.family) patientFields.familyName = name.family;
  if (enc.dobIso) patientFields.dateOfBirth = enc.dobIso;
  if (enc.sex) {
    const sex = sexLabel(enc.sex);
    patientFields.sexAtBirth = sex;
    patientFields.legalSex = sex;
  }
  if (enc.language) patientFields.preferredLanguage = enc.language;
  if (enc.maritalStatus) patientFields.maritalStatus = enc.maritalStatus;
  if (enc.race) patientFields.race = enc.race;
  if (enc.ethnicity) patientFields.ethnicity = enc.ethnicity;
  // Banner phone/address/email are patient-level only when explicitly labelled;
  // the clinic header phone/address are never copied here.
  if (enc.phone) patientFields.phoneNumber = enc.phone;
  if (enc.address) patientFields.address = enc.address;
  if (enc.email) patientFields.email = enc.email;
  const ids: string[] = [];
  if (enc.personNbr) ids.push(`NextGen Person Nbr: ${enc.personNbr}`);
  if (enc.medRecNbr) ids.push(`Med Rec Nbr: ${enc.medRecNbr}`);
  if (ids.length) patientFields.otherNotes = ids.join(' · ');

  /* vitals ------------------------------------------------------ */
  const vitals = parseVitals(sections['Vital Signs'] ?? '');
  const vitalsHistory: Tab14VitalReading[] = [];
  if (vitals.any) {
    const p = vitals.primary;
    const base: Tab14VitalReading = {
      recordedDate: enc.encDateIso,
      heightInches: p.heightInches ?? '',
      weightLbs: p.weightLbs ?? '',
      systolicBp: p.systolicBp ?? '',
      diastolicBp: p.diastolicBp ?? '',
      heartRate: p.heartRate ?? '',
      bodyMassIndex: p.bodyMassIndex ?? '',
      temperatureF: p.temperatureF ?? '',
      temperatureC: p.temperatureC ?? '',
      respiratoryRate: p.respiratoryRate ?? '',
      oxygenSaturation: p.oxygenSaturation ?? '',
      recordedBy: enc.provider,
      organization: enc.clinicName,
    };
    vitalsHistory.push(base);
    if (vitals.posture) {
      const label = vitals.posture.label.replace(/^./, (c) => c.toUpperCase());
      vitalsHistory.push({
        recordedDate: enc.encDateIso,
        heightInches: '',
        weightLbs: '',
        systolicBp: vitals.posture.systolic,
        diastolicBp: vitals.posture.diastolic,
        heartRate: '',
        bodyMassIndex: '',
        recordedBy: enc.provider,
        organization: enc.clinicName,
        recordedTime: `${label} BP`,
      });
    }
    if (base.heightInches) patientFields.heightInches = base.heightInches;
    if (base.weightLbs) patientFields.weightLbs = base.weightLbs;
    if (base.systolicBp) patientFields.systolicBp = base.systolicBp;
    if (base.diastolicBp) patientFields.diastolicBp = base.diastolicBp;
    if (base.heartRate) patientFields.heartRate = base.heartRate;
    if (base.bodyMassIndex) patientFields.bodyMassIndex = base.bodyMassIndex;
    if (base.temperatureF) patientFields.temperatureF = base.temperatureF;
    if (base.temperatureC) patientFields.temperatureC = base.temperatureC;
    if (base.respiratoryRate) patientFields.respiratoryRate = base.respiratoryRate;
    if (base.oxygenSaturation) patientFields.oxygenSaturation = base.oxygenSaturation;
  }

  /* lists / tables --------------------------------------------- */
  const medications = parseNextGenMedications(sections['Medications'] ?? '');
  const { rows: allergies, nkda } = parseNextGenAllergies(sections['Allergies'] ?? '');
  const diagnoses = parseNextGenAssessment(sections['Assessment'] ?? '');
  const components = parseNextGenLabComponents(sections['Lab Results'] ?? '');

  /* problems = PMH + assessed diagnoses (PMH rows get the matching ICD-10) */
  const chronicConditions = parsePastMedicalHistory(sections['Past Medical History'] ?? '');
  for (const dx of diagnoses) {
    if (isExternalCauseCode(dx.code)) continue;
    const dxLower = dx.description.toLowerCase();
    const existing = chronicConditions.find((c) => {
      const pmh = c.conditionName.toLowerCase();
      return pmh && (dxLower === pmh || dxLower.startsWith(`${pmh},`) || dxLower.startsWith(`${pmh} `));
    });
    if (existing) {
      existing.icdCode = dx.code;
      existing.status = 'Active';
      existing.diagnosisDate = enc.encDateIso;
      existing.notesChronicConditions = `Past Medical History · assessed ${enc.encDateRaw || 'at encounter'}`;
    } else {
      chronicConditions.push({
        conditionName: dx.description,
        icdCode: dx.code,
        diagnosisDate: enc.encDateIso,
        severity: '',
        prexisting: 'No',
        notesChronicConditions: `Assessed ${enc.encDateRaw || 'at encounter'}`,
        status: 'Active',
      });
    }
  }

  /* labs --------------------------------------------------------- */
  const sig = flat.match(SIGNATURE_RE);
  const signedBy = sig ? collapseWs(sig[1]!) : enc.provider;
  const labPanels: Tab14LabPanel[] = components.length
    ? [
        {
          testName: 'Lab Results',
          date: enc.encDateIso,
          status: 'Final',
          isNew: true,
          category: 'lab',
          notes: `${noteType} — ${enc.clinicName}`.replace(/\s+—\s*$/, ''),
          signedBy,
          recordedBy: enc.provider,
          components,
        },
      ]
    : [];

  /* insurance ---------------------------------------------------- */
  const insurances: Tab14InsuranceRow[] = enc.insurance
    ? [{ ...emptyInsuranceRow(), providerName: enc.insurance, memberName: enc.patientName }]
    : [];

  /* encounter ---------------------------------------------------- */
  const hospitalVisit: Tab14HospitalFields = {
    facilityName: enc.clinicName,
    visitType: noteType,
    reason: sections['Chief Complaint'] ?? '',
    visitDate: enc.encDateIso,
    attendingPhysician: enc.provider,
    location: [enc.clinicAddress, enc.clinicPhone].filter(Boolean).join(' · '),
    icd10: diagnoses.map((d) => d.code).join(', '),
    diagnosisNote: diagnoses.map((d) => d.description).join('; '),
  };
  const hasEncounter = Object.values(hospitalVisit).some((v) => Boolean(v));

  /* extended sections ------------------------------------------- */
  const ext = emptyExtendedSections();

  ext.assessment = diagnoses.map((dx) => ({
    ...emptyClinicalEntry(),
    title: dx.description,
    detail: `${dx.code} ${dx.description}`,
    date: enc.encDateIso,
    recordedBy: enc.provider,
    place: enc.clinicName,
    code: dx.code,
    icd10: dx.code,
    codeSystem: 'ICD-10-CM',
    status: 'Active',
  }));

  ext.planOfTreatment = splitSentences(sections['Plan'] ?? '').map((sentence) => ({
    ...emptyClinicalEntry(),
    title: sentence.length > 70 ? `${sentence.slice(0, 67).trimEnd()}…` : sentence,
    detail: sentence,
    date: enc.encDateIso,
    recordedBy: enc.provider,
    place: enc.clinicName,
    category: planCategory(sentence),
    status: 'Planned',
  }));

  ext.surgicalHistory = parseSurgicalHistory(sections['Past Surgical History'] ?? '', enc);

  if (enc.provider) {
    ext.careTeamMembers = [
      {
        ...emptyClinicalEntry(),
        title: enc.provider,
        detail: `Provider for ${noteType} on ${enc.encDateRaw || 'encounter date'}`,
        role: 'Encounter provider',
        place: enc.clinicName,
        phone: enc.clinicPhone,
        address: enc.clinicAddress,
        date: enc.encDateIso,
      },
    ];
  }

  const narrative = sections['History of Present Illness'] ?? '';
  ext.mentalStatus = parseScreeners(narrative, enc);

  const notes: Tab14ClinicalEntry[] = [];
  const pushNote = (title: SectionTitle, label: string) => {
    const detail = sections[title];
    if (detail) notes.push(noteEntry(label, detail, enc, noteType));
  };
  pushNote('Chief Complaint', 'Chief Complaint');
  pushNote('History of Present Illness', 'History of Present Illness');
  pushNote('Review of Systems', 'Review of Systems');
  pushNote('Physical Exam', 'Physical Exam');
  pushNote('Family History', 'Family History');
  pushNote('Social History', 'Social History');
  if (sig) {
    notes.push({
      ...noteEntry('Electronic signature', collapseWs(sig[0]), enc, noteType),
      recordedBy: signedBy,
      date: tryParseDateToIso(sig[2]!) ?? enc.encDateIso,
    });
  }
  ext.notes = notes;

  return withSanitizedPatientFieldWarnings({
    patientFields,
    noKnownDrugAllergies: nkda,
    noKnownProblems: false,
    insurances,
    allergies,
    medications,
    chronicConditions,
    hospitalVisit: hasEncounter ? hospitalVisit : {},
    hospitalVisits: hasEncounter ? [hospitalVisit] : [],
    labPanels,
    vitalsHistory,
    extendedSections: ext,
  });
}
