/**
 * NextGen Healthcare fixture corpus — training registry for NextGen PDFs.
 * Same completeness scorer as Athena / MEDITECH (left-menu sections).
 *
 * A Progress Note is a single-encounter document, so it can only ever fill the
 * encounter-level sections. Sections a progress note does not contain (immunizations,
 * family history, advance directives…) are intentionally NOT in `mustBeFilled`; the
 * minimum score reflects that ceiling rather than hiding gaps.
 */

export type NextGenFixtureExpectation = {
  /** Relative to meditap-app/ */
  pdfPath: string;
  id: string;
  /** Dialect this fixture trains. */
  dialect: 'progress-note';
  patient: { givenName: string; familyName: string };
  minScorePercent: number;
  mustBeFilled: string[];
  /** Sections the document type simply does not contain. */
  notInDocument: string[];
};

export const NEXTGEN_FIXTURE_CORPUS: NextGenFixtureExpectation[] = [
  {
    id: 'delacruz-nextgen-progress-note',
    dialect: 'progress-note',
    pdfPath: 'test-fixtures/dummyPDFs/nextgen_delacruz_progress_note.pdf',
    patient: { givenName: 'Guadalupe R', familyName: 'De la Cruz' },
    minScorePercent: 45,
    mustBeFilled: [
      'demographics',
      'careTeamMembers',
      'assessment',
      'planOfTreatment',
      'results',
      'problems',
      'surgicalHistory',
      'allergies',
      'medications',
      'vitals',
      'mentalStatus',
      'pastEncounters',
      'payers',
      'notes',
    ],
    notInDocument: [
      'relatedPerson',
      'patientInstructions',
      'reasonForReferral',
      'procedures',
      'imagingResults',
      'procedureNotes',
      'medicalEquipment',
      'socialHistory',
      'functionalStatus',
      'familyHistory',
      'medicalHistory',
      'obstetricsHistory',
      'immunizations',
      'goals',
      'healthConcerns',
      'advanceDirectives',
      'careTeam',
    ],
  },
];
