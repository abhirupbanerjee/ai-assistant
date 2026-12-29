// Serializable subset shared with the composer. No paths or plaintext slide bodies.
export type DeckTarget = { output: number; revision: string; digest: string; head: string };
export type DeckLabel = DeckTarget & {
  ordinal: number;
  disposition: string;
  editable: boolean;
  series: string;
};
export const editRequest = (q: string) =>
  !/\b(?:create|generate|make|prepare|produce|build|design|deliver)\b[^.!?;\n]{0,120}\b(?:powerpoint|pptx|deck|presentation|slides?)\b/i.test(
    q,
  ) &&
  !/(?:new (?:deck|powerpoint|presentation|copy)|outline only|no (?:file|slides)|how (?:can|do) I)/i.test(
    q,
  ) &&
  /\b(?:revise|update|redesign|modify|fix|change|improve|edit|remove|replace|insert|add|move|rewrite|correct|rework|expand|simplify|reorder|rearrange|delete|redo)\b/i.test(
    q,
  ) &&
  /\b(?:pptx|powerpoint|presentation|deck|slides?|pages?\s+#?\d+|(?:first|last) page)\b/i.test(q);
// Keep exclusions separate. A request such as "update the deck except
// slides 2–4" has no positive range, but is still a scoped edit.
export function pageSelection(task: string, count?: number) {
  const requested = new Set<number>(),
    excluded = new Set<number>();
  const prefix =
    /\b(?:except(?: for)?|excluding|exclude|preserve|leave|keep|without (?:changing|touching)|do not (?:change|edit|touch)|don['’]t (?:change|edit|touch))\s+(?:the\s+)?$/i;
  const reference =
    /\b(?:using|based on|refer(?:ring)? to|like|as (?:in|on)|consistent with|to match)\s+(?:the\s+)?$/i;
  const ranges =
    /\b(?:(first|last)\s+(?:slide|page)\b|(?:slides?|pages?)\s*#?\s*(\d+(?:\s*(?:,\s*(?:and\s+)?|[-–—&]|to|through|and)\s*#?\s*\d+)*))/gi;
  let lastEnd = 0;
  let pages: Set<number> | undefined;
  for (const m of task.matchAll(ranges)) {
    const before = task.slice(lastEnd, m.index);
    // A repeated noun in a list inherits its scope, as in "except slide 2 and slide 4".
    if (!lastEnd || !/^\s*(?:,\s*(?:and\s+)?|&|and)\s*(?:the\s+)?$/i.test(before))
      pages = reference.test(before) ? undefined : prefix.test(before) ? excluded : requested;
    lastEnd = m.index + m[0].length;
    if (!pages) continue;
    if (m[1]) {
      if (count) pages.add(m[1].toLowerCase() === 'first' ? 1 : count);
      continue;
    }
    for (const p of m[2].replace(/#/g, '').split(/\s*(?:,\s*(?:and\s+)?|&|and)\s*/i)) {
      const [a, b = a] = p.split(/\s*(?:-|–|—|to|through)\s*/i).map(Number);
      if (!a || b < a || b > 100) throw Error('Invalid slide range');
      for (let n = a; n <= b; n++) pages.add(n);
    }
  }
  return { requested: [...requested].sort((a, b) => a - b), excluded: [...excluded] };
}

export function selectedPages(task: string) {
  return pageSelection(task).requested;
}

// Review findings reference physical pages. Replacements operate on an entire
// authored slide, including its continuations. Preserve unknown pages for the
// normal validation path rather than silently dropping an invalid selection.
export function completeExhibits<T extends string | number>(selected: number[], sources: T[]) {
  const ids = new Set(selected.map((p) => sources[p - 1]).filter((id) => id != null));
  return [...new Set([...selected, ...sources.flatMap((id, i) => (ids.has(id) ? [i + 1] : []))])].sort(
    (a, b) => a - b,
  );
}

export function correctionPrompt(pages: number[]) {
  return (
    'Revise the selected presentation. Correct the unresolved issues' +
    (pages.length ? ' on slides ' + pages.join(', ') : '') +
    '. Reuse the existing research and sources. Preserve unaffected slides and verify the result.'
  );
}
