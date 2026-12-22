// Display user-scoped review details as plain text, never as links or instructions.
function plain(value: string) {
  return value
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/([\\\x60*_[\]<>|~])/g, '\\$1')
    .replace(/https?:\/\//gi, 'URL ');
}

export function reviewNotices(passed: boolean, issues: string[], corrected: string[], notes: string[]) {
  const lines: string[] = [];
  function list(title: string, items: string[]) {
    if (items.length) lines.push(title, ...[...new Set(items)].map((s) => '- ' + plain(s)));
  }
  if (!passed) list('Unresolved findings and checks', issues);
  list(passed ? 'Verified corrections and checks' : 'Changes in this draft requiring verification', corrected);
  if (passed && notes.length) {
    const unique = [...new Set(notes)];
    list('Optional formatting notes', unique.slice(0, 3));
    if (unique.length > 3) lines.push('Additional cosmetic differences do not affect approval.');
  }
  return lines.join('\n');
}
