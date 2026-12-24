import type { ChartBlockConfig, ContentSegment } from '../types';

// Some models emit Chart.js rather than the dashboard row schema. Import
// categorical data only. Never copy model-provided plugins, callbacks or HTML.
export function dashboardChart(value: ChartBlockConfig): ChartBlockConfig {
  if (Array.isArray(value?.data)) return value;
  const raw = value as unknown as {type?:string;data?:{labels?:unknown[];datasets?:{data?:unknown[];label?:string}[]}};
  const labels = raw?.data?.labels;
  const sets = raw?.data?.datasets;
  if (!Array.isArray(labels) || !labels.length || !Array.isArray(sets) || !sets.length ||
      labels.some(l => typeof l !== 'string' && typeof l !== 'number') ||
      sets.some(s => !Array.isArray(s?.data) || s.data.length !== labels.length || !s.data.every(Number.isFinite)) ||
      !['bar','line','pie','doughnut','radar','polarArea'].includes(raw.type ?? '')) return value;
  const fields = sets.map((s,i) => s.label || 'Series ' + (i+1));
  if (new Set(fields).size !== fields.length || fields.some(f=>typeof f !== 'string' ||
      ['Category','__proto__','constructor','prototype'].includes(f))) return value;
  return {
    x_field:'Category', y_fields:fields, recommended_chart:raw.type,
    data:labels.map((Category,i) => ({Category,...Object.fromEntries(sets.map((s,j)=>[fields[j],s.data![i]]))})),
  };
}

// Preserve table values exactly. Never manufacture a count or infer a ratio.
export function prepareDashboard(segments: ContentSegment[], request = '') {
  const labels = new Set(segments.flatMap(s => s.type === 'kpi' ? [s.config.label.trim().toLowerCase()] : []));
  const count = request.match(/\b(one|two|three|four|five|six|\d+)\s+kpi(?:s|\s+tiles?)?\b/i)?.[1]?.toLowerCase();
  const target = count ? Number(count) || ['','one','two','three','four','five','six'].indexOf(count) : 0;
  for (const s of [...segments]) {
    if (s.type !== 'markdown') continue;
    if (/^\s*\x60{2,}\s*(?:kpi|chart)\b/im.test(s.content))
      throw Error('Invalid dashboard data. Provide numeric chart rows and complete KPI blocks.');
    s.content = s.content
      .replace(/^#{1,6}\s+notes\s*$/gim, '')
      .replace(/^\s*(?:render responsively:|do not display empty filters|ensure responsive mobile sizing).*$/gim,'');
    if (!target || labels.size >= target) continue;
    const rows = s.content.split('\n').map(line=>line.trim()).filter(line=>line.startsWith('|') && line.endsWith('|'))
      .map(line=>line.slice(1,-1).split('|').map(v=>v.trim().replace(/\*\*/g,'')));
    if (!rows[1]?.every(v=>/^:?-+:?$/.test(v))) continue;
    const pairs = rows.length === 3 && rows[0].length >= target
      ? rows[0].map((k,i)=>[k,rows[2][i]]) : rows[0].length === 2 ? rows.slice(2) : [];
    for (const [label,value] of pairs) {
      if (labels.size >= target || !label || !value || labels.has(label.toLowerCase()) ||
          !/^[-+$€£]?\s*\d[\d.,]*\s*%?$/.test(value)) continue;
      segments.push({type:'kpi',config:{label,value}});
      labels.add(label.toLowerCase());
    }
  }
  const charts = segments.filter(s=>s.type==='chart' && s.config.panel !== 'kpi');
  if (target > 6 || labels.size < target || (/\b(?:bar|pie|line|doughnut) chart\b/i.test(request) && !charts.length))
    throw Error('Incomplete dashboard. Include every requested KPI and chart as separate fenced data blocks.');
}
