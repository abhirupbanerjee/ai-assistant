export const table = /^\s*\|.+\|/m;
// A fence or a Markdown table is atomic. Never treat its contents as headings.
export function blocks(text: string) {
  const list: { title: string; body: string }[] = [];
  let title = 'Overview',
    lines: string[] = [],
    fence = '',
    inTable = false,
    size = 0;
  function flush() {
    const body = lines.join('\n').trim();
    if (body) list.push({ title, body });
    lines = [];
    size = 0;
  }
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      lines.push(line);
      if (line.trim().startsWith(fence) && !line.trim().slice(fence.length).trim()) {
        fence = '';
        flush();
        title = 'Continuation';
      }
      continue;
    }
    const mark = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
    const heading = /^\s*(?:#{1,6}\s+|\*\*)(.{1,170}?)\s*(?:\*\*)?$/.exec(line);
    const row = table.test(line);
    if (row !== inTable || mark || heading || (!row && size > 1800 && (!line.trim() || size > 3500))) {
      flush();
      if (!mark && !row) title = 'Continuation';
    }
    inTable = row;
    if (heading) title = heading[1];
    if (mark) fence = mark[1];
    lines.push(line);
    size += line.length + 1;
  }
  flush();
  return list;
}

// No global registry. Only the owning request can mutate its current view.
export class SectionStore<T extends { key: string; version: number }> {
  readonly current = new Map<string, T>();
  readonly versions: T[] = [];
  private closed = false;
  write(section: T, previous = 0) {
    if (this.closed || section.version !== (this.current.get(section.key)?.version ?? previous) + 1)
      throw Error('Stale workspace section');
    this.current.set(section.key, section);
    this.versions.push(section);
  }
  close() {
    this.closed = true;
    this.current.clear();
    this.versions.length = 0;
  }
}
// Count quotes and escapes too. Never splice a fence, table or record.
export function offerRecord(arr: unknown[], entry: unknown, room: number, keep = 0) {
  const cost = JSON.stringify(entry).length + 1;
  if (cost + keep > room) return 0;
  arr.push(entry);
  return cost;
}
