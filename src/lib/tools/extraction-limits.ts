// Shared by the admin form, both settings adapters and the request budget.
export const extractionFields = {
  quick: 'extractQuickLimit',
  standard: 'extractStandardLimit',
  comparative: 'extractComparativeLimit',
} as const;

export const extractionDefaults = {
  extractQuickLimit: 3,
  extractStandardLimit: 6,
  extractComparativeLimit: 12,
};
export const maxExtractionLimit = 50;
export type ExtractionSettings = Partial<typeof extractionDefaults>;

export function extractionLimits(config: ExtractionSettings) {
  const read = (key: keyof ExtractionSettings) => {
    const value = config[key];
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxExtractionLimit
      ? value : extractionDefaults[key];
  };
  return {
    extractQuickLimit: read('extractQuickLimit'),
    extractStandardLimit: read('extractStandardLimit'),
    extractComparativeLimit: read('extractComparativeLimit'),
  };
}
