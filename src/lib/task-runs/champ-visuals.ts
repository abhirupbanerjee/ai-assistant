import type { Report } from './champ-read';

export const outputLabels = {
  report:'Written brief', xlsx:'Spreadsheet', slides:'Slides', podcast:'Podcast',
  mermaid:'Mermaid diagram', infographic:'Infographic',
} as const;

const statuses = {
  changed: ['Changed', '#a34b10'], new: ['New', '#2059a6'], missing: ['Missing', '#b52c44'],
  baseline: ['Baseline', '#475878'], unchanged: ['Unchanged', '#126b60'], ok: ['Checked', '#126b60'],
} as const;

export function visualRows(report: Report) {
  return report.sources.map(({evidence:e},i) => {
    const status = e.status === 'missing' ? 'missing' : e.comparison && Object.hasOwn(statuses,e.comparison)
      ? e.comparison as keyof typeof statuses : 'ok';
    const [label,color] = statuses[status];
    return {number:i+1, status, label, color, title:e.title || e.heading || new URL(e.url).hostname, e};
  });
}

// Keep user and page content out of Mermaid syntax, directives and HTML.
const label = (text:string, width:number) => {
  const clean = text.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} .,!?-]+/gu,' ').replace(/\s+/g,' ').trim();
  return clean.length > width ? clean.slice(0,width-1)+'…' : clean;
};
export function mermaidReport(report: Report) {
  const lines = ['flowchart LR', '  brief["'+(label(report.brief.objective,64)||'CHAMP')+'"]',
    '  style brief fill:#14344b,color:#ffffff,stroke:#14344b'];
  const rows = visualRows(report);
  for (const [key,[name,color]] of Object.entries(statuses)) {
    const group = rows.filter(row=>row.status===key);
    if (!group.length) continue;
    const id = 'group_'+key;
    lines.push('  brief --> '+id+'["'+name+' · '+group.length+'"]',
      '  style '+id+' fill:'+color+',color:#ffffff,stroke:'+color);
    for (const row of group) {
      const title=label(row.title,54);
      lines.push('  '+id+' --> page'+row.number+'["'+row.number+'. '+(title||'Source')+'"]');
    }
  }
  return lines.join('\n')+'\n';
}
