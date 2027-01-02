import { Mistral } from '@mistralai/mistralai';
import type { OCRRequest } from '@mistralai/mistralai/models/components/ocrrequest';
import { resolveProviderCredentialForRequest } from '@/lib/provider-credential';

/**
 * Reset the Mistral client (call when API key changes).
 * Mistral SDK clients are constructed per call; nothing module-scoped to reset.
 * Retained for API compatibility with admin settings routes.
 */
export function resetMistralOcrClient(): void {}

/**
 * Get or create Mistral client for OCR
 *
 * Org-aware resolution (AI & API Setup Redesign): a BYOK organization uses
 * only its own `mistral` credential and fails closed when it is missing —
 * never silently falling back to the platform key. PLATFORM_MANAGED / legacy
 * orgs preserve the pre-Phase-D priority (OCR settings → LLM provider key).
 */
async function getMistralClient(): Promise<Mistral> {
  const cred = await resolveProviderCredentialForRequest('mistral');

  if (!cred.apiKey) {
    throw new Error('Mistral API key not configured. Configure Mistral under LLM > Providers.');
  }
  return new Mistral({ apiKey: cred.apiKey });
}

export interface MistralPageText {
  pageNumber: number;
  text: string;
}

// The extractor reads only page.markdown. Keep tables, headers and footers
// inline instead of requesting separate fields that would be discarded.
export function mistralOcrRequest(buffer: Buffer, mimeType: string): OCRRequest {
  const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
  const isImage = mimeType.startsWith('image/');
  return {
    model: 'mistral-ocr-latest',
    document: isImage
      ? { type: 'image_url', imageUrl: dataUrl }
      : { type: 'document_url', documentUrl: dataUrl },
    includeImageBase64: isImage || undefined,
  };
}

/**
 * Extract text using Mistral OCR
 *
 * Supports OCR 4 with:
 * - PDF, DOC, PPT, ODF documents (type: document_url)
 * - Images: PNG, JPG, WEBP, GIF (type: image_url)
 */
export async function extractTextWithMistral(
  buffer: Buffer,
  mimeType: string = 'application/pdf'
): Promise<{ text: string; numPages: number; pages: MistralPageText[] }> {
  const client = await getMistralClient();

  const response = await client.ocr.process(mistralOcrRequest(buffer, mimeType));

  // Extract text from each page
  const pages: MistralPageText[] = response.pages.map((page, index) => ({
    pageNumber: index + 1,
    text: page.markdown || '', // Mistral returns markdown format
  }));

  // Combine all pages
  const fullText = pages.map(p => p.text).join('\n\n');

  return {
    text: fullText,
    numPages: pages.length,
    pages,
  };
}
