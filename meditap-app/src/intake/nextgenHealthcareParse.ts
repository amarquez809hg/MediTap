/**
 * NextGen Healthcare detectors.
 *
 * Dialects:
 *   - Progress Note encounter PDF → `nextgenProgressNoteParse.ts` (trained, fixture-locked).
 *   - Portal / CCD-style exports branded "NextGen …" → detector only; general extract
 *     until a sample is analysed (same training loop as Athena / MEDITECH).
 */

import { collapseWs } from './intakeFieldLabels';
import { isNextGenProgressNoteDocument } from './nextgenProgressNoteParse';

/**
 * True for NextGen-branded continuity / patient summary PDFs, or for the
 * (unbranded) NextGen Progress Note dialect recognised by its chart labels.
 */
export function isNextGenHealthcareDocument(text: string): boolean {
  if (isNextGenProgressNoteDocument(text)) return true;
  const flat = collapseWs(text);
  if (!/NextGen/i.test(flat)) return false;
  return /NextGen\s+Healthcare|NextGen\s+Enterprise|NextGen\s+Office|NextGen\s+Patient\s+Portal/i.test(
    flat
  );
}
