// Lossless subset used for editable slides and local HTML card moves.
// The HTML viewer embeds the function, so it must have no external dependencies.
export function readBoard(source: string) {
  const [header, ...lines] = source.trim().split(/\r?\n/);
  if (header !== 'kanban') return;
  const columns: { title: string; raw: string; cards: { title: string; raw: string; detail: string }[] }[] =
    [];
  const ids = new Set<string>();
  let base: number | undefined, child: number | undefined;
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = /^( *)([a-zA-Z_][\w-]*)\[([^\[\]<>"]+)\](?:@\{([^{}]+)\})?\s*$/.exec(line);
    if (!m || ids.has(m[2]) || !m[3].trim()) return;
    ids.add(m[2]);
    const indent = m[1].length;
    base ??= indent;
    const title = m[3].trim();
    if (indent === base && !m[4]) {
      columns.push({ title, raw: line, cards: [] });
      continue;
    }
    child ??= indent;
    if (indent <= base || indent !== child || !columns.length) return;
    const info = new Map<string, string>();
    if (m[4]) {
      for (const field of m[4].split(',')) {
        const part = /^\s*(assigned|ticket|priority)\s*:\s*(?:'([^'<>]+)'|"([^"<>]+)"|([\w.-]+))\s*$/.exec(
          field,
        );
        if (!part || info.has(part[1])) return;
        info.set(part[1], part[2] ?? part[3] ?? part[4]);
      }
    }
    const detail = [
      info.get('ticket'),
      info.get('assigned'),
      info.get('priority') && info.get('priority') + ' priority',
    ]
      .filter(Boolean)
      .join(' · ');
    columns[columns.length - 1].cards.push({ title, raw: line, detail });
  }
  if (columns.some((c) => c.cards.length)) return columns;
}
