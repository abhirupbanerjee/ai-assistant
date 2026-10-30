import type { Generated } from 'kysely';

export type DriveProvider = 'google_drive' | 'onedrive';
export interface DriveBinding {
  id: string;
  revision: number;
  provider: DriveProvider;
  categoryId: number;
  resourceIds: string[];
  accountId: string;
  accountFingerprint: string;
}
export type SaveDriveBindingInput = Pick<DriveBinding, 'provider' | 'categoryId' | 'accountId' | 'resourceIds'>;
/** Deliberately excludes tokens, scopes, expiry, errors and account fingerprints. */
export interface DriveBindingAccount { id: string; provider: DriveProvider; label: string }
export interface DriveBindingsTable {
  id: string;
  owner_id: number;
  organization_id: number;
  revision: number;
  provider: DriveProvider;
  category_id: number;
  resource_ids: string;
  account_id: string;
  account_fingerprint: string;
  created_at: Generated<string>;
  updated_at: Generated<string>;
}
