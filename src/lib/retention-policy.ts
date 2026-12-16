// Shared by the policy editor, API validation and scheduler.
export const defaults = {
  enabled: false, uncategorizedDays: 30, categorizedDays: 180,
  protectPinned: true, notify: true, warningDays: 7,
};
export type Policy = typeof defaults;
export type SavedPolicy = Policy & { revision: number; graceUntil: string | null };
export type Impact = { uncategorized: number; categorized: number; protected: number };
export type Workspace = { id: number; name: string };
export type Audit = { event: string; actor: string | null; created: string; deleted: number; details: string };
export type AdminView = { workspaces: Workspace[]; scope: number; policy: SavedPolicy; audit: Audit[] };
export type Expiring = { id: string; title: string; due: string; categorized: boolean };
export type PersonalView = {
  policy: SavedPolicy; scope: number; name: string; chats: Expiring[]; hasMore: boolean;
  canViewUnassigned: boolean; canManage: boolean;
};

export function validPolicy(input: unknown): input is Policy {
  if (!input || typeof input !== 'object') return false;
  const p = input as Policy;
  return Object.keys(input).length === Object.keys(defaults).length &&
    [p.enabled,p.protectPinned,p.notify].every(v=>typeof v==='boolean') &&
    [p.uncategorizedDays,p.categorizedDays,p.warningDays].every(n=>Number.isInteger(n) && n>=1 && n<=365);
}

export function needsGrace(old: Policy, next: Policy) {
  return next.enabled && (!old.enabled || next.uncategorizedDays < old.uncategorizedDays ||
    next.categorizedDays < old.categorizedDays || (old.protectPinned && !next.protectPinned));
}
