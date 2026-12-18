import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { athenaCompletenessFromParseResult } from './athenaPortabilityCompleteness';
import { extractTextFromPdfContentItems } from './documentTextExtraction';
import { isNextGenHealthcareDocument } from './nextgenHealthcareParse';
import { NEXTGEN_FIXTURE_CORPUS } from './nextgenFixtureCorpus';
import { isNextGenProgressNoteDocument } from './nextgenProgressNoteParse';
import { isAthenaPortabilityDocument, parseTab14IntakeDocument } from './tab14DocumentParse';
import { isMeditechCcdDocument } from './meditechCcdParse';
import { isEpicHealthSummaryDocument } from './epicHealthSummaryParse';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

async function extractPdfText(pdfPath: string): Promise<string> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(readFileSync(pdfPath));
  const pdf = await pdfjsLib.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise;
  let text = '';
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += `${extractTextFromPdfContentItems(content.items)}\n`;
  }
  return text;
}

describe('NextGen fixture corpus (training registry)', () => {
  it('lists the De la Cruz progress note fixture', () => {
    expect(NEXTGEN_FIXTURE_CORPUS.map((f) => f.id)).toContain('delacruz-nextgen-progress-note');
  });

  for (const fixture of NEXTGEN_FIXTURE_CORPUS) {
    it(`locks ${fixture.id} section completeness from the real PDF`, async () => {
      const text = await extractPdfText(join(root, fixture.pdfPath));

      // Only NextGen claims it — no other dialect may steal this file under Auto-detect.
      expect(isNextGenProgressNoteDocument(text)).toBe(true);
      expect(isNextGenHealthcareDocument(text)).toBe(true);
      expect(isAthenaPortabilityDocument(text)).toBe(false);
      expect(isMeditechCcdDocument(text)).toBe(false);
      expect(isEpicHealthSummaryDocument(text)).toBe(false);

      for (const preferredVendor of ['nextgen', 'auto'] as const) {
        const parsed = parseTab14IntakeDocument(text, { preferredVendor });
        expect(parsed.patientFields.givenName, preferredVendor).toBe(fixture.patient.givenName);
        expect(parsed.patientFields.familyName, preferredVendor).toBe(fixture.patient.familyName);

        const score = athenaCompletenessFromParseResult(parsed);
        expect(
          score.scorePercent,
          `${fixture.id}/${preferredVendor} score ${score.scorePercent}; gaps: ${score.gapLabels.join(', ')}`
        ).toBeGreaterThanOrEqual(fixture.minScorePercent);

        for (const id of fixture.mustBeFilled) {
          const section = score.sections.find((s) => s.id === id);
          expect(section, `${fixture.id} missing section id ${id}`).toBeTruthy();
          expect(
            section!.status,
            `${fixture.id}/${preferredVendor} ${id} status=${section!.status} (${section!.detail})`
          ).toBe('filled');
        }

        // Every remaining gap must be a section this document type does not carry.
        const unexpectedGaps = score.sections
          .filter((s) => s.status === 'missing' || s.status === 'thin')
          .filter((s) => !fixture.notInDocument.includes(s.id))
          .map((s) => s.id);
        expect(unexpectedGaps, `${fixture.id}/${preferredVendor} unexpected gaps`).toEqual([]);
      }
    });
  }

  it('does not run for another vendor selection or Generic', async () => {
    const fixture = NEXTGEN_FIXTURE_CORPUS[0]!;
    const text = await extractPdfText(join(root, fixture.pdfPath));
    for (const preferredVendor of ['athena', 'meditech', 'epic', 'generic'] as const) {
      const parsed = parseTab14IntakeDocument(text, { preferredVendor });
      expect(parsed.extendedSections?.assessment ?? [], preferredVendor).toHaveLength(0);
    }
  });
});
