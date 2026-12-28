/**
 * PPTX Theme Definitions
 *
 * Two universal themes: Light (white background) and Dark (charcoal background).
 * Each accepts a configurable accent color for highlights, chart fills, and stat numbers.
 */

import type { ThemeName, ThemeConfig } from '@/types/pptx-gen';

// ============ Base Theme Definitions (without accent color) ============

interface BaseTheme {
  background: string;
  textColor: string;
  bodyTextColor: string;
  borderColor: string;
  headerFont: string;
  bodyFont: string;
}

const BASE_THEMES: Record<ThemeName, BaseTheme> = {
  light: {
    background: 'FFFFFF',
    textColor: '1D252F',
    bodyTextColor: '515C69',
    borderColor: 'E5E5E5',
    headerFont: 'Arial',
    bodyFont: 'Arial',
  },
  dark: {
    background: '191E25',
    textColor: 'FFFFFF',
    bodyTextColor: 'CFD4DB',
    borderColor: '333333',
    headerFont: 'Arial',
    bodyFont: 'Arial',
  },
};

export const DEFAULT_ACCENT_COLOR = '37475A';
export const DARK_ACCENT_COLOR = 'CBD5E1';

export function hex(input: unknown) {
  if (typeof input !== 'string') return;
  const raw = input.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(raw)) return raw;
  if (/^[0-9A-F]{3}$/.test(raw)) return raw.replace(/./g, '$&$&');
}

export function paletteColors(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.slice(0, 12).map(hex).filter((v): v is string => !!v))];
}

// ============ Theme Utilities ============

/**
 * Get theme configuration by name, with optional accent color override.
 * Falls back to light theme if the name is unrecognized.
 */
export function getTheme(name: ThemeName, accentColor?: string): ThemeConfig {
  const base = BASE_THEMES[name] || BASE_THEMES.light;
  return {
    ...base,
    accentColor: hex(accentColor) ?? (name === 'dark' ? DARK_ACCENT_COLOR : DEFAULT_ACCENT_COLOR),
  };
}

/**
 * Get all available theme names.
 */
export function getAvailableThemes(): ThemeName[] {
  return Object.keys(BASE_THEMES) as ThemeName[];
}

/**
 * Map legacy theme names to the new light/dark system.
 * Used for backward compatibility when old configs reference
 * 'corporate', 'modern', 'minimal', or 'bold'.
 */
export function mapLegacyTheme(legacyName?: string): { theme: ThemeName; accentColor: string } {
  switch (legacyName) {
    case 'dark':
      return { theme: 'dark', accentColor: DARK_ACCENT_COLOR };
    case 'corporate':
      return { theme: 'light', accentColor: '1E2761' }; // Navy
    case 'modern':
      return { theme: 'light', accentColor: '065A82' }; // Deep blue
    case 'minimal':
      return { theme: 'light', accentColor: '36454F' }; // Charcoal
    case 'bold':
      return { theme: 'dark', accentColor: 'F96167' }; // Coral
    default:
      return { theme: 'light', accentColor: DEFAULT_ACCENT_COLOR };
  }
}
