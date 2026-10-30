import test from 'node:test';
import assert from 'node:assert/strict';
import { providerBindingsFromRequest, selectedProviderBindings, storedProviderBindings } from './knowledge-policy';
import type { SourcePolicy } from '@/types/hosted-connectors';

const selected: SourcePolicy = { version: 1, mode: 'selected', sources: ['notion', 'google_drive', 'onedrive'], webEnabled: false };
test('provider maps round-trip independently with Notion-only legacy alias', () => {
  const map = { notion: 'notion-binding', google_drive: 'google-binding', onedrive: 'ms-binding' };
  assert.deepEqual(selectedProviderBindings(selected, map, 'notion-binding'), map);
  assert.deepEqual(storedProviderBindings(selected, JSON.stringify(map), 'notion-binding'), map);
  assert.deepEqual(providerBindingsFromRequest(undefined, 'legacy'), { notion: 'legacy' });
  assert.deepEqual(storedProviderBindings({ ...selected, sources: ['notion'] }, '{}', 'legacy'), { notion: 'legacy' });
  assert.deepEqual(storedProviderBindings({ ...selected, sources: ['google_drive'] }, '{"google_drive":"drive"}', null), { google_drive: 'drive' });
});
test('provider maps reject unknown providers, malformed IDs and conflicting legacy aliases', () => {
  for (const value of [null, [], 'binding', { google: 'x' }, { notion: '' }, { notion: ' x ' }, { notion: 123 }, JSON.parse('{"__proto__":"bad"}')]) {
    assert.throws(() => providerBindingsFromRequest(value), /INVALID_PROVIDER_BINDINGS/);
  }
  assert.throws(() => providerBindingsFromRequest({ notion: 'new' }, 'old'), /INVALID_PROVIDER_BINDINGS/);
  assert.throws(() => providerBindingsFromRequest(undefined, ' legacy '), /INVALID_PROVIDER_BINDINGS/);
  assert.throws(() => storedProviderBindings(selected, 'not json', null), /INVALID_PROVIDER_BINDINGS/);
});
test('selection requires exactly one binding per selected provider; Auto clears authority', () => {
  assert.throws(() => selectedProviderBindings(selected, { notion: 'x' }), /PROVIDER_BINDING_REQUIRED/);
  assert.throws(() => selectedProviderBindings({ ...selected, sources: ['google_drive'] }, { google_drive: 'x' }, 'notion'), /PROVIDER_BINDING_REQUIRED/);
  assert.deepEqual(selectedProviderBindings({ version: 1, mode: 'auto', webEnabled: true }, { google_drive: 'x' }, 'legacy'), {});
});
