export function normalizeAccent(raw: string | undefined, dark: boolean) {
  const background = dark ? '102C3B' : 'FFFFFF',
    ink = dark ? 'FFFFFF' : '102C3B';
  const requested = raw?.replace(/^#/, '') ?? '';
  const rgb = (s: string) => [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
  const lum = (s: string) =>
    rgb(s).reduce(
      (v, n, i) =>
        v +
        [0.2126, 0.7152, 0.0722][i] * (n / 255 <= 0.04045 ? n / 3294.6 : ((n / 255 + 0.055) / 1.055) ** 2.4),
      0,
    );
  const ratio = (lum(requested) + 0.05) / (lum(background) + 0.05);
  const accent =
    /^[a-f\d]{6}$/i.test(requested) && Math.max(ratio, 1 / ratio) >= 4.5
      ? requested
      : dark
        ? 'FFCD75'
        : '075662';
  const tint = rgb(background)
    .map((x, i) =>
      Math.round(0.9 * x + 0.1 * rgb(accent)[i])
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
  return { background, ink, accent, tint, muted: dark ? 'D2E5EF' : '415967' };
}
