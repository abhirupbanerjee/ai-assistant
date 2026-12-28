import { fit, lines } from './measure';
import { dataNotice, noticeColor } from './data-warning';

// All deck layouts share a fixed top-left anchor. Wrapping changes only the
// height. Reserve a separate strip above the title for branding and links.
export function titleArea(width: number, height: number) {
  return { x: width * 0.05, y: height * 0.06, w: width * 0.9 };
}

type FooterItem = {
  role: 'name' | 'page' | 'source' | 'data review warning';
  label: string;
  x: number; y: number; w: number; h: number;
  color: string;
  size: number;
  bold?: boolean;
  right?: boolean;
};

// The main headline is always complete. Only the repeated running name may
// be shortened. Never truncate the source or the review warning to fit it.
function runningName(deck: string, title: string, font: string, width: number) {
  const name = (title || deck).replace(/\s+/g, ' ').trim();
  const both = deck && deck !== name ? deck.replace(/\s+/g, ' ') + '  ·  ' + name : name;
  const fits = (s: string) => lines(s, font, 10, width)?.length === 1;
  if (fits(both)) return both;
  if (fits(name)) return name;
  const chars = Array.from(name);
  let lo = 0, hi = chars.length;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(chars.slice(0, mid).join('') + '…')) lo = mid;
    else hi = mid;
  }
  return chars.slice(0, lo).join('').trimEnd() + '…';
}

export function footerItems(
  deck: string, title: string, n: number, count: number, font: string,
  margin: number, width: number, height: number, muted: string, dark: boolean,
  source?: string, warning?: boolean, callout = false,
) {
  const u = height / 7.5;
  const items: FooterItem[] = [];
  const number = (v: number) => String(v).padStart(2, '0');
  const pageW = Math.max(1, 1.2 * u);
  const left = width - pageW - 0.15;
  const offset = callout && (source || warning) ? 0.27 : 0.42;
  const row = { x: margin, y: height - (offset + 0.25) * u, w: width, h: 0.24 * u };
  const bottom = { y: height - offset * u, h: 0.24 * u };
  let nameW = left;
  if (warning) {
    const warningW = Math.min(left * 0.65, Math.max(3.45, 4.35 * u));
    // A long source can use the entire first line while the review warning
    // shares the second with the running title and page number.
    const separate = source && !fit(source, font, width - warningW - 0.16, row.h, 11, 10);
    const position = separate
      ? { ...bottom, x: margin + left - warningW, w: warningW }
      : { ...row, w: source ? warningW : width };
    if (separate) nameW -= warningW + 0.12;
    else if (source) {
      row.x += warningW + 0.16;
      row.w -= warningW + 0.16;
    }
    items.push({ ...position, role: 'data review warning', label: dataNotice,
      color: noticeColor(dark), size: 13, bold: true });
  }
  if (source) items.push({ ...row, role: 'source', label: source, color: muted, size: 11 });
  items.push({ ...bottom, role: 'name', label: runningName(deck, title, font, nameW),
    x: margin, w: nameW, color: muted, size: 11 });
  items.push({ ...bottom, role: 'page', label: number(n) + ' / ' + number(count),
    x: margin + width - pageW, w: pageW, color: muted, size: 11, right: true });
  return items;
}
