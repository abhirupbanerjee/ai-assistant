// One shared budget per user message, including retries and specialist visits.
export const searchFields = {
  quick: 'searchQuickLimit',
  standard: 'searchStandardLimit',
  comparative: 'searchComparativeLimit',
} as const;
export const searchDefaults = {
  searchQuickLimit: 10,
  searchStandardLimit: 15,
  searchComparativeLimit: 25,
};
export const maxSearchLimit = 50;
export const chatSearchCeiling = 100;
export type SearchSettings = Partial<typeof searchDefaults> & { searchTurnLimit?: number; allowSearchExtensions?: boolean };

// Preserve custom hard limits unless the administrator explicitly enables extensions.
export function searchExtensions(settings: SearchSettings) {
  if (settings.allowSearchExtensions !== undefined) return settings.allowSearchExtensions === true;
  const limits = searchLimits(settings);
  return Object.values(searchFields).every(field => limits[field] === searchDefaults[field]);
}

export function searchLimits(config: SearchSettings) {
  // The old maximum (12) was the shipped default. Preserve tighter legacy policies
  // until the corresponding profile is explicitly set by an administrator.
  const old = config.searchTurnLimit;
  const legacy = old && Number.isInteger(old) && old > 0 && old < 12 ? old : undefined;
  const read = (key: keyof typeof searchDefaults, previous: number) => {
    const value = config[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxSearchLimit)
      return value;
    return legacy ? Math.min(previous, legacy) : searchDefaults[key];
  };
  return {
    ...(typeof config.allowSearchExtensions === 'boolean' ? { allowSearchExtensions: config.allowSearchExtensions } : {}),
    searchQuickLimit: read('searchQuickLimit', 3),
    searchStandardLimit: read('searchStandardLimit', 7),
    searchComparativeLimit: read('searchComparativeLimit', 12),
  };
}

export type SearchStage = { revision: number; maxRevisions: number };

// Keep a sixth for final verification, and one sixth per remaining revision.
// Later passes inherit all unused searches. Always allow the first lookup.
export function stageCeiling(limit: number, stage?: SearchStage) {
  if (!stage) return limit;
  const share = Math.max(1, Math.floor(limit / 6));
  const revisions = Math.max(0, stage.maxRevisions - stage.revision);
  return Math.max(1, limit - Math.min(limit - 1, share * (1 + revisions)));
}
