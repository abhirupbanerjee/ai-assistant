import test from 'node:test';
import assert from 'node:assert/strict';
import { encrypt } from '@/lib/encryption';
import type { DriveBinding } from '@/lib/db/drive-bindings-types';
import { driveAccountFingerprint, driveAccountProvider, ownedDriveAccount, publicDriveAccount,
  resolveDriveBindingToken, type DriveAccountRow, type DriveTokenBridge } from './drive-accounts';

const key = 'ab'.repeat(32);
const now = Date.parse('2026-10-25T12:00:00Z');
function withKey(fn: () => void | Promise<void>) {
  return async () => {
    const previous = process.env.DATA_SOURCE_ENCRYPTION_KEY;
    process.env.DATA_SOURCE_ENCRYPTION_KEY = key;
    try { await fn(); }
    finally {
      if (previous === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
      else process.env.DATA_SOURCE_ENCRYPTION_KEY = previous;
    }
  };
}
function row(overrides: Partial<DriveAccountRow> = {}): DriveAccountRow {
  return { id: 'stable-account', provider: 'google', user_email: 'owner@example.test', display_name: 'My files',
    access_token: encrypt('mock-access'), refresh_token: encrypt('mock-refresh'), scopes: 'drive.file',
    token_expiry: new Date(now + 3_600_000).toISOString(), revoked: false,
    created_at: '2026-10-24T12:00:00Z', updated_at: '2026-10-25T11:00:00Z', ...overrides };
}
function binding(account: DriveAccountRow): DriveBinding {
  return { id: 'binding', revision: 1, provider: account.provider === 'google' ? 'google_drive' : 'onedrive',
    categoryId: 12, resourceIds: ['mock-file-id'], accountId: account.id, accountFingerprint: driveAccountFingerprint(account) };
}

test('provider mapping is explicit; no arbitrary connected-account provider accepted', () => {
  assert.equal(driveAccountProvider('google_drive'), 'google');
  assert.equal(driveAccountProvider('onedrive'), 'microsoft');
  assert.throws(() => driveAccountProvider('notion' as never), /DRIVE_INVALID_PROVIDER/);
});
test('owned account checks stable ID, exact current email, provider and revocation before decrypting', withKey(() => {
  const account = row();
  assert.equal(ownedDriveAccount(account, account.user_email, 'google_drive', account.id).accessToken, 'mock-access');
  assert.equal(ownedDriveAccount(row({ provider: 'microsoft' }), account.user_email, 'onedrive', account.id).provider, 'microsoft');
  for (const [candidate, email, provider, id] of [
    [undefined, account.user_email, 'google_drive', account.id],
    [account, 'other@example.test', 'google_drive', account.id],
    [account, account.user_email.toUpperCase(), 'google_drive', account.id],
    [account, account.user_email, 'onedrive', account.id],
    [account, account.user_email, 'google_drive', 'recreated-account'],
  ] as const) assert.throws(() => ownedDriveAccount(candidate, email, provider, id), /DRIVE_ACCOUNT_NOT_FOUND/);
  assert.throws(() => ownedDriveAccount({ ...account, revoked: true }, account.user_email, 'google_drive', account.id), /DRIVE_RECONNECT_REQUIRED/);
}));
test('encryption fails closed, including production plaintext, malformed ciphertext, wrong and missing keys', withKey(() => {
  const account = row();
  for (const change of [{ access_token: 'plaintext-token' }, { refresh_token: 'plaintext-refresh' },
    { access_token: 'bad:bad:bad' }, { access_token: null }, { updated_at: 'invalid' }, { revoked: null as never }]) {
    assert.throws(() => ownedDriveAccount({ ...account, ...change }, account.user_email, 'google_drive', account.id), /DRIVE_RECONNECT_REQUIRED/);
  }
  process.env.DATA_SOURCE_ENCRYPTION_KEY = 'cd'.repeat(32);
  assert.throws(() => ownedDriveAccount(account, account.user_email, 'google_drive', account.id), /DRIVE_RECONNECT_REQUIRED/);
  for (const invalid of ['', 'g'.repeat(64), 'ab']) {
    process.env.DATA_SOURCE_ENCRYPTION_KEY = invalid;
    assert.throws(() => ownedDriveAccount(account, account.user_email, 'google_drive', account.id), /ENCRYPTION_REQUIRED/);
  }
}));
test('fingerprint covers encrypted tokens, ID, ownership, provider, updated_at, revoked, expiry and scopes', withKey(() => {
  const account = row();
  const fingerprint = driveAccountFingerprint(account);
  assert.match(fingerprint, /^[a-f\d]{64}$/);
  assert.equal(driveAccountFingerprint({ ...account }), fingerprint);
  for (const change of [{ id: 'new-id' }, { user_email: 'other@example.test' }, { provider: 'microsoft' },
    { access_token: encrypt('mock-access') }, { refresh_token: encrypt('mock-refresh') },
    { updated_at: '2026-10-25T11:00:01Z' }, { revoked: true }, { token_expiry: null }, { scopes: 'new-scope' }]) {
    assert.notEqual(driveAccountFingerprint({ ...account, ...change }), fingerprint);
  }
  assert.equal(driveAccountFingerprint({ ...account, display_name: 'renamed' }), fingerprint);
}));
test('public account views contain IDs, Drive provider and labels only', withKey(() => {
  const account = row();
  assert.deepEqual(publicDriveAccount(account), { id: account.id, provider: 'google_drive', label: 'My files' });
  assert.deepEqual(publicDriveAccount({ ...account, provider: 'microsoft', display_name: null }),
    { id: account.id, provider: 'onedrive', label: 'OneDrive' });
  assert(!JSON.stringify(publicDriveAccount(account)).includes('token'));
  assert.throws(() => publicDriveAccount({ ...account, provider: 'notion' }), /DRIVE_INVALID_PROVIDER/);
}));
test('fresh token uses authoritative reads and never refreshes or caches', withKey(async () => {
  const account = row(); let reads = 0; let refreshes = 0;
  const bridge: DriveTokenBridge = { current: async () => { reads++; return { row: account, ownerEmail: account.user_email }; },
    refresh: async () => { refreshes++; }, now: () => now };
  assert.equal(await resolveDriveBindingToken(binding(account), bridge), 'mock-access');
  assert.equal(await resolveDriveBindingToken(binding(account), bridge), 'mock-access');
  assert.equal(reads, 4); assert.equal(refreshes, 0);
}));
test('stale fingerprint cannot trigger refresh or return token', withKey(async () => {
  const account = row(); let refreshes = 0;
  await assert.rejects(resolveDriveBindingToken({ ...binding(account), accountFingerprint: '0'.repeat(64) }, {
    current: async () => ({ row: account, ownerEmail: account.user_email }),
    refresh: async () => { refreshes++; }, now: () => now }), /DRIVE_REBIND_REQUIRED/);
  assert.equal(refreshes, 0);
}));
test('expired and expiring tokens refresh the current owned account, then require explicit rebind', withKey(async () => {
  for (const expiry of [now - 1000, now + 30_000]) {
    let account = row({ token_expiry: new Date(expiry).toISOString() });
    const original = binding(account); let reads = 0; let refreshes = 0;
    const bridge: DriveTokenBridge = {
      current: async () => { reads++; return { row: account, ownerEmail: account.user_email }; }, now: () => now,
      refresh: async (owned, before) => {
        refreshes++; assert.equal(owned.id, account.id); assert.equal(owned.userEmail, account.user_email);
        assert.equal(owned.refreshToken, 'mock-refresh'); assert.equal(before, account);
        account = { ...account, access_token: encrypt('rotated-access'), refresh_token: encrypt('rotated-refresh'),
          token_expiry: new Date(now + 3_600_000).toISOString(), updated_at: new Date(now).toISOString() };
      },
    };
    await assert.rejects(resolveDriveBindingToken(original, bridge), /DRIVE_REBIND_REQUIRED/);
    assert.equal(reads, 2); assert.equal(refreshes, 1);
    await assert.rejects(resolveDriveBindingToken(original, bridge), /DRIVE_REBIND_REQUIRED/);
    assert.equal(await resolveDriveBindingToken({ ...binding(account), revision: 2 }, bridge), 'rotated-access');
    assert.equal(refreshes, 1);
  }
}));
test('revocation, replacement and authority loss during a read never expose a token', withKey(async () => {
  for (const change of ['revoked', 'owner', 'provider', 'id', 'fingerprint', 'membership', 'category', 'disabled', 'revision']) {
    const account = row(); let reads = 0;
    await assert.rejects(resolveDriveBindingToken(binding(account), { now: () => now, refresh: async () => { assert.fail('must not refresh'); },
      current: async () => {
        if (++reads === 1) return { row: account, ownerEmail: account.user_email };
        if (['membership', 'category', 'disabled', 'revision'].includes(change)) throw new Error(`denied-${change}`);
        return { ownerEmail: account.user_email, row: { ...account,
          ...(change === 'revoked' ? { revoked: true } : change === 'owner' ? { user_email: 'other@example.test' } :
            change === 'provider' ? { provider: 'microsoft' } : change === 'id' ? { id: 'replacement' } : { updated_at: 'changed' }) } };
      } }), /DRIVE_|denied-/);
  }
}));
test('unknown expiry and absent refresh tokens reject; refresh errors are sanitized and still re-read', withKey(async () => {
  for (const change of [{ token_expiry: null }, { token_expiry: 'invalid' },
    { token_expiry: new Date(now - 1).toISOString(), refresh_token: null }]) {
    const account = row(change);
    await assert.rejects(resolveDriveBindingToken(binding(account), {
      current: async () => ({ row: account, ownerEmail: account.user_email }), now: () => now,
      refresh: async () => { assert.fail('must not refresh'); } }), /DRIVE_RECONNECT_REQUIRED/);
  }
  const account = row({ token_expiry: new Date(now - 1).toISOString() }); let reads = 0;
  await assert.rejects(resolveDriveBindingToken(binding(account), { now: () => now,
    current: async () => { reads++; return { row: account, ownerEmail: account.user_email }; },
    refresh: async () => { throw new Error('secret-provider-error-mock-token'); } }), /^Error: DRIVE_RECONNECT_REQUIRED$/);
  assert.equal(reads, 2);
}));
