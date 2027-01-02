import assert from 'node:assert/strict';
import test from 'node:test';
import { ocrRequestToJSON } from '@mistralai/mistralai/models/components/ocrrequest';
import { mistralOcrRequest } from './mistral-ocr';

test('Mistral document OCR keeps the inline Markdown request after SDK serialization', () => {
  const request = mistralOcrRequest(Buffer.from('pdf'), 'application/pdf');
  assert.deepEqual(JSON.parse(ocrRequestToJSON(request)), {
    model: 'mistral-ocr-latest',
    document: { type: 'document_url', document_url: 'data:application/pdf;base64,cGRm' },
  });
});

test('Mistral image OCR uses image_url and preserves the base64 option', () => {
  const request = mistralOcrRequest(Buffer.from('png'), 'image/png');
  assert.deepEqual(JSON.parse(ocrRequestToJSON(request)), {
    model: 'mistral-ocr-latest',
    document: { type: 'image_url', image_url: 'data:image/png;base64,cG5n' },
    include_image_base64: true,
  });
});
