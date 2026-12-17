import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
export function fontFor(font?: string) {
  return (
    [font, 'Liberation Sans', 'Arial', 'DejaVu Sans'].find(
      (f) => f && /^[a-zA-Z0-9 -]{1,60}$/.test(f) && GlobalFonts.has(f),
    ) || 'Arial'
  );
}
const ctx = createCanvas(1, 1).getContext('2d');
export function lines(text: string, font: string, size: number, width: number, bold = false) {
  ctx.font = (bold ? 'bold ' : '') + size + 'px "' + font + '"';
  const max = width * 72 * 0.94;
  const output: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      const candidate = line ? line + ' ' + word : word;
      if (ctx.measureText(candidate).width > max) {
        if (line) output.push(line);
        if (ctx.measureText(word).width > max) return null;
        line = word;
      } else line = candidate;
    }
    output.push(line);
  }
  return output;
}
export function fit(
  text: string,
  font: string,
  width: number,
  height: number,
  size: number,
  min: number,
  bold = false,
) {
  for (let pt = size; pt >= min; pt--) {
    const wrapped = lines(text, font, pt, width, bold);
    if (wrapped && wrapped.length * pt * 1.24 <= height * 72) return { size: pt, text: wrapped.join('\n') };
  }
  return null;
}

// Keep two-line headers aligned. Only reserve extra space when wrapping
// requires a third line at the smallest readable heading size.
export function headerExtra(title: string, font: string) {
  return fit(title, font, 9, 0.86, 26, 19, true) ? 0 : 0.22;
}
