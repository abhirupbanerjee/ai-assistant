import { DEFAULT_ACCENT_COLOR, DARK_ACCENT_COLOR, hex, paletteColors } from './themes';
import type { Story } from './storyboard';

type Style = Pick<Story, 'theme' | 'accentColor' | 'palette' | 'legacyStyle' | 'styleVersion'>;

// Midtones keep thin data lines distinguishable on white. Text and large
// background fills have separate roles so neither needs to use a line color.
const mutedSeries = [
  '547F9F', 'AD8053', '528D7C', '8A74A7', 'AC687C', '888D51',
  '6566AC', '938376', '359599', 'B45F51', '777F90', '70905A',
];

const neutral = {
  light: [DEFAULT_ACCENT_COLOR, '897965', '687E96', '252529', '5B837A', '756880', '925F60', '244E55', '675646', '585A60', '495477', '56583B'],
  dark: [DARK_ACCENT_COLOR, 'BAA587', '819BB7', 'F5F5F4', '95B7AD', 'BAA7CE', 'DBBEB7', '757C87', 'ECE0C4', 'AAAAAA', 'A1A7DB', 'A7B591'],
};

const rgb = (s: string) => [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16));
const lum = (s: string) => rgb(s).reduce((v, n, i) =>
  v + [0.2126, 0.7152, 0.0722][i] * (n / 255 <= 0.04045 ? n / 3294.6 : ((n / 255 + 0.055) / 1.055) ** 2.4), 0);
export function contrast(a: string, b: string) {
  const ratio = (lum(a) + 0.05) / (lum(b) + 0.05);
  return Math.max(ratio, 1 / ratio);
}
export function mix(a: string, b: string, weight: number) {
  const end = rgb(b);
  return rgb(a).map((v, i) => Math.round((1 - weight) * v + weight * end[i]).toString(16).padStart(2, '0')).join('');
}

// Preserve the requested hue where possible, including bright brand colors on white.
function readable(color: string, bg: string, min: number) {
  for (let step = 0; step < 20; step++) {
    const adjusted = step ? mix(color, bg === 'FFFFFF' ? '000000' : 'FFFFFF', step / 20).toUpperCase() : color;
    if (contrast(adjusted, bg) >= min) return adjusted;
  }
  return bg === 'FFFFFF' ? '000000' : 'FFFFFF';
}

export function normalizeAccent(raw: string | undefined, dark: boolean, legacy = false) {
  const background = dark ? (legacy ? '102C3B' : '191E25') : 'FFFFFF';
  const ink = dark ? 'FFFFFF' : (legacy ? '102C3B' : '1D252F');
  const requested = hex(raw);
  const accent = legacy
    ? (requested && contrast(requested, background) >= 4.5 ? requested : dark ? 'FFCD75' : '075662')
    : readable(requested ?? (dark ? DARK_ACCENT_COLOR : DEFAULT_ACCENT_COLOR), background, 4.5);
  const muted = legacy ? (dark ? 'D2E5EF' : '415967') : (dark ? 'CFD4DB' : '515C69');
  return { background, ink, accent, tint: mix(background, accent, 0.1), muted };
}

export function deckColors(style: Style, legacyCover = false, legacyDiagram = false) {
  const dark = style.theme === 'dark' || (!!style.legacyStyle && legacyCover);
  const palette = paletteColors(style.palette);
  const requested = hex(style.accentColor) ?? palette[0] ?? (style.legacyStyle && legacyDiagram ? '007368' : undefined);
  const colors = normalizeAccent(requested, dark, style.legacyStyle);
  // Regenerate older styles exactly when verifying unaffected slides in a scoped edit.
  const soft = !dark && !style.legacyStyle && (style.styleVersion ?? 4) >= 4;
  const useDefault = soft && colors.accent === DEFAULT_ACCENT_COLOR && !palette.length;
  const extra = soft ? mutedSeries : neutral[dark ? 'dark' : 'light'];
  const series = [useDefault ? mutedSeries[0] : colors.accent];
  for (const raw of [...palette, ...extra]) {
    if (raw === requested) continue;
    const candidate = readable(raw, colors.background, 3);
    const components = rgb(candidate);
    if (series.every(other => Math.hypot(...rgb(other).map((v,i) => v - components[i])) >= 24)) series.push(candidate);
  }
  const { background, accent, ink } = colors;
  const toned = (neutralColor: string, weight: number) =>
    useDefault ? neutralColor : mix(background, accent, weight).toUpperCase();
  return {
    ...colors, dark, series, soft, useDefault,
    tint: soft ? toned('F2F6F9', 0.055) : colors.tint,
    band: soft ? toned('DEEAF2', 0.15) : accent,
    onBand: soft ? ink : background,
    outline: soft ? toned('A4B9C9', 0.46) : accent,
    connector: soft ? readable(toned('637F94', 0.76), background, 3) : accent,
  };
}

export function chartColors(colors: ReturnType<typeof deckColors>, chart: {
  series: unknown[]; categories: unknown[]; chartType: string;
}, legacy?: 'standard' | 'exhibit' | 'mermaid') {
  const { accent, dark, series } = colors;
  // Scoped revisions compare unselected pages, including chart XML, byte for byte.
  if (legacy === 'mermaid') return ['95B7E9', '88CFB4', 'F5C68A', 'C1AFF1', '95D4DF', 'EAA9B1', 'A7D37F', 'DBAF82'];
  if (legacy === 'exhibit') return [accent, dark ? '69E2D2' : '3462AA', 'C46B2C', '8557A1', '9F465B',
    '477151', dark ? 'FFC96F' : '99771D', dark ? '7DD5FF' : '227694', 'A56186', '797567'];
  if (legacy) return [accent, dark ? 'FFC96F' : 'AB4C12', '6576BB', '58955D', '986D96', '8C8370',
    dark ? 'F38A9C' : 'B82D52', dark ? '7DD5FF' : '2376A0', 'A28732', '7552A0'];
  // PptxGenJS varies single-series bars by category and randomizes overflow colors.
  const n = ['pie', 'doughnut'].includes(chart.chartType) ? chart.categories.length : chart.series.length;
  if (colors.useDefault && n === 1 && chart.chartType === 'bar') return ['7894AA'];
  return Array.from({ length: n }, (_, i) => series[i % series.length]);
}

export function plotStyle(colors: ReturnType<typeof deckColors>, type: string) {
  if (!colors.soft) return {};
  return {
    catAxisLineColor: colors.outline, catAxisLineSize: 0.65,
    valAxisLineColor: colors.outline, valAxisLineSize: 0.65,
    valGridLine: { color: 'E4EBF0', size: 0.6 },
    ...(type === 'line' ? {
      lineSize: 1.8, lineDataSymbol: 'circle' as const,
      lineDataSymbolSize: 4, lineDataSymbolLineSize: 0.5,
    } : {}),
  };
}
