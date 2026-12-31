// Decode only the alternate wire representation. Schema, graph and revision
// checks still run on every slide. Never echo provider data in diagnostics.
export const deckBytes = 5 * 1024 * 1024;
export function slideInput(args: { slides?: unknown }) {
  const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  let slides = args?.slides;
  if (Buffer.byteLength(JSON.stringify(args ?? null)) > deckBytes)
    return { error: 'Presentation payload exceeds 5 MB.', oversized: true };
  if (typeof slides === 'string') {
    try {
      slides = JSON.parse(slides);
    } catch {
      return { error: 'slides expected a JSON array of objects, received malformed string.' };
    }
  }
  if (!Array.isArray(slides) || !slides.length)
    return {
      error:
        'slides expected a non-empty array of objects, received ' +
        (Array.isArray(slides) ? 'empty array' : kind(slides)) +
        '.',
    };
  const i = slides.findIndex((s) => kind(s) !== 'object');
  if (i >= 0)
    return { error: 'slides[' + i + '] expected an object, received ' + kind(slides[i]) + '.', slide: i + 1 };
  return { slides };
}
