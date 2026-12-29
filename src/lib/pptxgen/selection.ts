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
  /\b(?:pptx|powerpoint|presentation|deck|slides?|pages?\s+\d+)\b/i.test(q);
export function selectedPages(task: string) {
  const pages = new Set<number>();
  task = task.replace(
    /\b(?:preserve|leave|keep|without (?:changing|touching)|do not (?:change|edit|touch)|don't (?:change|edit|touch))\s+(?:the )?(?:slides?|pages?)\s*#?\s*\d+(?:(?:\s*(?:,|–|-|to|through|&|and)\s*)\d+)*/gi,
    '',
  );
  task = task.split(
    /\b(?:using|based on|refer(?:ring)? to|like|as (?:in|on)|consistent with|to match)\s+(?:the )?(?:slides?|pages?)\s*#?\d/i,
    1,
  )[0];
  for (const m of task.matchAll(
    /\b(?:slides?|pages?)\s*#?\s*(\d+(?:(?:\s*(?:,|–|-|to|through|&|and)\s*)\d+)*)/gi,
  )) {
    for (const p of m[1].split(/\s*(?:,|&|and)\s*/i)) {
      const [a, b = a] = p.split(/\s*(?:-|–|to|through)\s*/i).map(Number);
      if (!a || b < a || b > 100) throw Error('Invalid slide range');
      for (let n = a; n <= b; n++) pages.add(n);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

// Review findings reference physical pages. Replacements operate on an entire
// authored slide, including its continuations. Preserve unknown pages for the
// normal validation path rather than silently dropping an invalid selection.
export function completeExhibits<T extends string | number>(selected: number[], sources: T[]) {
  const ids = new Set(selected.map(p => sources[p - 1]).filter(id => id != null));
  return [...new Set([...selected, ...sources.flatMap((id,i) => ids.has(id) ? [i+1] : [])])].sort((a,b) => a-b);
}

export function correctionPrompt(pages: number[]) {
  return 'Revise the selected presentation. Correct the unresolved issues' +
    (pages.length ? ' on slides ' + pages.join(', ') : '') +
    '. Reuse the existing research and sources. Preserve unaffected slides and verify the result.';
}
