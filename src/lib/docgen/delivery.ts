import { readFile } from 'node:fs/promises';

interface Output {
  id: number;
  thread_id: string;
  filepath: string;
  file_type: string;
  file_size: number;
  filename: string;
}

// Verify the new INSERT against the current generation, including the exact bytes
// that the download route will serve. A prior attachment cannot satisfy this check.
export async function verifyPdfDelivery(row: Output | undefined, expected: {
  id: number; thread: string; path: string; filename: string; bytes: Buffer;
}) {
  const invalid = () => new Error('PDF delivery could not be verified. Please retry.');
  if (!row || !Number.isSafeInteger(Number(expected.id)) || Number(expected.id) <= 0 ||
      row.id !== expected.id || row.thread_id !== expected.thread || row.file_type !== 'pdf' ||
      row.filename !== expected.filename || row.filepath !== expected.path ||
      Number(row.file_size) !== expected.bytes.length ||
      expected.bytes.subarray(0, 5).toString() !== '%PDF-' ||
      !expected.bytes.subarray(-64).toString().trimEnd().endsWith('%%EOF')) throw invalid();
  const bytes = await readFile(row.filepath).catch(() => null);
  if (!bytes?.equals(expected.bytes)) throw invalid();
}

export function directPdfRequest(message: string) {
  // Only force direct exports. Multi-step jobs must gather their evidence first.
  return /^\s*(?:please\s+)?(?:create|generate|make|export|prepare|produce)\b[^.!?\n]{0,100}\bpdf\b/i.test(message) &&
    !/https?:|\b(?:search|browse|research|visit|open|website|compare|fetch|read|extract|instead|without|do not|don't|how to|pptx|xlsx|docx)\b/i.test(message);
}

export function validDocumentReceipt(doc: unknown, expected?: string): boolean {
  if (!doc || typeof doc !== 'object') return false;
  const d = doc as Record<string,unknown>;
  const id = String(d.id);
  const type = d.fileType ?? (expected === 'xlsx' || expected === 'pptx' ? expected : undefined);
  return /^[1-9]\d*$/.test(id) && typeof d.filename === 'string' && (!expected || type === expected) &&
    ['pdf','docx','md','html','xlsx','pptx'].includes(String(type)) &&
    d.filename.toLowerCase().endsWith('.' + type) &&
    Number.isSafeInteger(d.fileSize) && Number(d.fileSize) > 0 &&
    (d.downloadUrl === '/api/documents/' + id + '/download' ||
     d.downloadUrl === '/api/workspace-documents/' + id + '/download');
}
