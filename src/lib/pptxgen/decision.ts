import { balanceIssues } from './balance';
import { illustrativeOnly } from './turn';
import { planFailure } from './problem';
import { reference, slideSource } from './evidence';
import { z } from 'zod';
import type { Frame, Story } from './storyboard';
import { icons } from './icons';

const positive = z.number().finite().positive();
const note = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((v) => !/__preview=|https?:\/\/preview--/i.test(v));
export const decisionSchema = z
  .object({
    owner: note,
    approver: note,
    action: note,
    spendingCap: note.optional(),
    fundingRequested: z.boolean().optional(),
    capacity: z.object({
      unitsPerRun: positive,
      targetPerDay: positive,
      loadPercent: positive.max(100),
      runsPerDay: positive.int().optional(),
      minutesPerRun: positive.optional(),
      minutesPerDay: positive.optional(),
      unit: note,
    }),
  })
  .partial()
  .strict();
export const claimSchema = z
  .object({
    label: note,
    period: note,
    unit: note,
    status: z.enum(['observed', 'calculated', 'assumption', 'unknown']),
    value: z.number().finite().optional(),
    source: note.optional(),
    operation: z.enum(['sum', 'difference', 'percentChange', 'ratio']).optional(),
    inputs: z.array(z.number().finite()).min(1).max(200).optional(),
    decimals: z.number().int().min(0).max(8).optional(),
  })
  .strict();
export type Decision = z.infer<typeof decisionSchema>;
export type Claim = z.infer<typeof claimSchema>;

const percentUnit = (unit: string) => /%|\b(?:percent(?:age)?|per cent|pct)\b/i.test(unit);

export function claimValue(c: Claim) {
  const a = c.inputs;
  if (!a?.length || !c.operation) return;
  if (c.operation === 'sum') return a.reduce((v, i) => v + i, 0);
  if (a.length !== 2) return;
  if (c.operation === 'difference') return a[1] - a[0];
  if (c.operation === 'ratio') return a[1] === 0 ? undefined : (a[0] / a[1]) * (percentUnit(c.unit) ? 100 : 1);
  return a[0] === 0 ? undefined : (100 * (a[1] - a[0])) / a[0];
}

export function chooseIcons(s: Frame) {
  const used = new Set<string>();
  const rules: [RegExp, string][] = [
    [/vehicle|transport|shuttle|car\b|bus\b/i, 'transport'],
    [/place|where|location|route|corridor/i, 'location'],
    [/intent|survey|feedback|question/i, 'survey'],
    [/people|guest|staff|owner|team/i, 'owner'],
    [/measure|count|visit|trend|volume/i, 'measure'],
    [/cost|budget|price|money/i, 'cost'],
    [/time|date|when|schedule/i, 'deadline'],
    [/source|record|document/i, 'source'],
    [/check|verify|review/i, 'verify'],
    [/risk|alert|limit/i, 'alert'],
  ];
  return s.iconGridData!.items.map((v) => {
    const candidates = [
      ...(v.icon === 'idea' ? [] : [v.icon]),
      ...rules.filter(([r]) => r.test(v.title)).map(([, k]) => k),
      ...rules.filter(([r]) => r.test(v.desc)).map(([, k]) => k),
      v.icon,
    ];
    const key = candidates.find((k) => Object.hasOwn(icons, k) && !used.has(k)) || '';
    if (key) used.add(key);
    return { ...v, icon: key };
  });
}

// Final review uses the paginated outline. Calculations can only validate
// supplied inputs. They cannot establish whether a web source is true.
export function reviewDecision(story: Story, pages: Frame[]) {
  const issues: string[] = [],
    warnings: string[] = [],
    dataChecks: string[] = [];
  const seen = new Map<string, number>();
  // A synthetic example is its own provenance only when both the request and
  // this page say so. Never manufacture a source for a real or mixed brief.
  const example = illustrativeOnly(story.request ?? '') && !story.evidenceMap?.length &&
    !/\b(?:attached|uploaded|attachment|spreadsheet|workbook|document|dataset|provided|historical)\b/i.test(story.request ?? '');
  const decision = decisionSchema.optional().safeParse(story.decisionData);
  if (!decision.success) throw planFailure(decision.error, undefined, 'decisionData');
  const d = decision.data;
  const visibleCopy = (p:Frame) =>
    [
      p.title,
      p.description,
      p.content,
      p.leftContent,
      p.rightContent,
      p.exhibit?.callout,
      ...(p.tableData ? [...p.tableData.headers, ...p.tableData.rows.flat()] : []),
      ...(p.exhibit?.blocks.flatMap((b) => [
        b.title,
        ...(b.kind === 'statement'
          ? [b.text, b.detail]
          : b.kind === 'table'
            ? [...b.headers, ...b.rows.flat()]
            : b.kind === 'chart'
              ? b.categories
              : b.kind === 'graph'
                ? b.nodes.flatMap((n) => [n.label, n.detail])
                : b.kind === 'layers'
                  ? b.rows.flatMap((r) => [r.label, ...r.items])
                  : b.items.flatMap((i) => [i.label, i.detail, i.value])),
      ]) ?? []),
      ...(p.stats ?? []).flatMap((v) => [v.label, v.value, v.caption]),
    ]
      .filter(Boolean)
      .join(' ');
  const content=pages.map(visibleCopy);
  const copy = content.map((text, i) => [text, pages[i].speakerNotes].join(' '));
  // Validate whole authored tables and charts. A continuation page may
  // contain a grand total for rows on several different physical pages.
  issues.push(...balanceIssues(story.slides,story.slides.map(visibleCopy)));
  const caps = new Set<number>();
  for (const text of copy) {
    const match = text.match(/\b(?:cap|limit|maximum|max)\b[^.\n]{0,35}?\bdiscounts?\b[^\d.\n]{0,14}(\d+(?:\.\d+)?)\s*%/i);
    if (match && Number(match[1]) <= 100) caps.add(Number(match[1]));
  }
  for (const [index, page] of pages.entries()) {
    if (/\b(?:revenue|sales|income)\s+(?:per trial|for the (?:whole )?trial)\b\s*[:.–—-]?\s*average (?:across|per|over)\b/i.test(copy[index]))
      issues.push('Clarify the trial total versus the per-event average on slide ' + (index + 1) + '.');
    if (caps.size !== 1) continue;
    const [limit] = caps;
    const charts = [page.chartData, ...(page.exhibit?.blocks ?? []).flatMap(b => b.kind === 'chart' ? [b] : [])];
    for (const chart of charts) {
      if (!chart || chart.categories.length !== 2) continue;
      const full = chart.categories.findIndex(c => /^(full|list|regular|original) price$/i.test(c.trim()));
      if (full < 0 || !/\b(?:price|offer|discounted)\b/i.test(chart.categories[1 - full])) continue;
      for (const series of chart.series) {
        const base = series.values[full], price = series.values[1 - full];
        if (base > 0 && price >= 0 && (base - price) * 100 > limit * base + 1e-8)
          issues.push('Pricing on slide ' + (index + 1) + ' implies a ' +
            ((base - price) * 100 / base).toFixed(2) + '% discount above the ' + limit +
            '% cap. Check the offer and the applicable policy.');
      }
    }
  }
  const narrative = content.join(' ');
  const decisionBrief = d || story.brief?.purpose === 'pitch';
  if (decisionBrief) {
    if (
      !/\b(approve|authorize|reject|decide|recommend|defer|pause|fund|test|pilot|consider|should|select|choose|start|hold|vote)\b/i.test(
        content[0],
      )
    )
      warnings.push('Open with the decision or recommendation.');
    if (!d?.owner || !d.approver || !d.action)
      warnings.push('Name the operating owner, decision-maker and final action.');
    const closing = (phrase:string)=>{
      const terms=(s:string)=>s.toLowerCase().match(/[\p{L}\d]{4,}/gu)?.filter(t=>!['this','that','with','from','will','would','should','please','proposed'].includes(t))??[];
      const words=terms(phrase), text=terms([content.at(-1),pages.at(-1)?.speakerNotes].join(' '));
      return content.at(-1)?.toLowerCase().includes(phrase.toLowerCase())||
        (words.length>0&&words.filter(w=>text.some(t=>t.slice(0,5)===w.slice(0,5))).length>=Math.ceil(words.length*.6));
    };
    if (d?.approver && !closing(d.approver))
      warnings.push('Identify the final approver in the closing slide.');
    if (d?.action && !closing(d.action))
      warnings.push('Reconcile the closing request with the planned action.');
    const limit = content.findIndex((v) => /\b(cannot|uncertainty|limitations?|unknowns?)\b/i.test(v));
    const workflow = pages.findIndex((p) => p.type === 'process' || p.type === 'swimlane');
    if (limit > workflow && workflow >= 0)
      warnings.push('Explain the limits of the evidence before the operating workflow.');
  }
  if (
    (d?.fundingRequested || /\b(?:approve|authorize)\s+(?:a\s+)?capped\b/i.test(narrative)) &&
    !/\d/.test(d?.spendingCap ?? '') &&
    !/\b(?:limit|cap|up to|maximum|not to exceed)\b.{0,22}[$£€]\s*\d/i.test(narrative)
  )
    issues.push('Define a spending cap or limit the decision to obtaining estimates.');
  const scope = [d?.action, story.brief?.decision, content[0], content.at(-1)].join(' ');
  const planningOnly =
    !d?.fundingRequested &&
    /\b(?:planning only|(?:authorize|approve) (?:the )?(?:planning|research|estimates|quotes|a demand test)|(?:defer|postpone) (?:the )?launch|(?:separate|later) (?:funding and )?launch vote)\b/i.test(
      scope,
    ) &&
    !/\b(?:approve|authorize) (?:the )?(?:funding|launch|spending)\b/i.test(
      d?.action ?? content.at(-1) ?? '',
    );
  const scheduleGap = (message: string) =>
    (planningOnly ? warnings : issues).push((planningOnly ? 'Before launch approval, ' : '') + message);
  const c = d?.capacity;
  if (c) {
    const runs = Math.ceil(c.targetPerDay / ((c.unitsPerRun * c.loadPercent) / 100));
    const detail =
      'At ' +
      c.loadPercent +
      '% utilization, ' +
      c.targetPerDay +
      ' ' +
      c.unit +
      ' per day requires ' +
      runs +
      ' runs at the assumed load.';
    if (
      c.runsPerDay &&
      ((c.minutesPerRun && c.minutesPerDay && c.runsPerDay * c.minutesPerRun > c.minutesPerDay) ||
        c.targetPerDay > c.unitsPerRun * c.runsPerDay)
    )
      issues.push('Infeasible schedule. ' + detail);
    else if (c.runsPerDay && c.runsPerDay < runs)
      issues.push(detail + ' The proposed frequency needs higher utilization.');
    else {
      const missing = [
        !c.runsPerDay && 'departure frequency',
        !c.minutesPerRun && 'cycle time',
        !c.minutesPerDay && 'available operating minutes',
      ].filter(Boolean);
      if (missing.length) scheduleGap('check ' + missing.join(', ') + '. ' + detail);
    }
  } else {
    const data = pages
      .flatMap((p) => [
        p.speakerNotes,
        ...(p.stats ?? []).map((v) => v.caption),
        p.tableData?.headers.join(' '),
        ...(p.tableData?.rows ?? []).map((row) => row.join(' ')),
        ...(p.claims ?? []).map((v) => v.label + ' ' + v.value),
      ])
      .join(' ');
    const facts = narrative + ' ' + data;
    if (
      /\d[\d,]*[ -](?:seat|unit)s?\b/i.test(facts) &&
      /\d[\d,]* (?:riders?|boardings?|units?) (?:a|per) (?:operating )?day/i.test(facts)
    ) {
      const calculated =
        /\b(?:occupancy|utili[sz]ation|load factor)\b/i.test(facts) &&
        /\d+(?:\.\d+)?\s*%/.test(facts) &&
        /(?:\d+(?:\.\d+)?\s+(?:runs?|trips?|departures?)\s+(?:a|per|each)\s+day|(?:runs?|trips?|departures?) (?:needed )?per day(?: implied)?\s*[:~≈]?\s*\d+)/i.test(
          facts,
        );
      if (calculated)
        scheduleGap('verify the calculated departures against cycle time and available operating minutes.');
      else issues.push('Supply a capacity calculation with utilization and a schedule for the daily target.');
    }
  }
  for (const [index, p] of pages.entries()) {
    const at = 'Page ' + (index + 1) + ' · ';
    const source = slideSource(p);
    const labeledExample = example && /\b(?:illustrative|fictional|synthetic|simulated|hypothetical|invented|mock)\b/i
      .test([copy[index], p.exhibit?.section, p.chartData?.series.map(s => s.name).join(' ')].join(' '));
    const claims = z.array(claimSchema).max(60).safeParse(p.claims ?? []);
    if (!claims.success) throw planFailure(claims.error, (p.sourceIndex ?? index) + 1, 'claims');
    for (const claim of claims.data) {
      const id = [claim.label, claim.unit, claim.period, claim.status].join('|').toLowerCase();
      const prefix = at + claim.label + ' · ';
      if (claim.status === 'unknown') {
        if (claim.value !== undefined) issues.push(prefix + 'Unknown values must remain unset.');
        continue;
      }
      if (claim.value === undefined) issues.push(prefix + 'Missing value.');
      else {
        if (seen.has(id) && seen.get(id) !== claim.value)
          issues.push(prefix + 'Conflicting figures for the same unit and period.');
        seen.set(id, claim.value);
      }
      if (['observed', 'calculated'].includes(claim.status) && !reference(claim.source) && !source && !labeledExample)
        issues.push(prefix + 'Missing source.');
      if (claim.status === 'calculated') {
        const v = claimValue(claim);
        // Percentage values are in display units. Infer omitted precision only
        // for a ratio actually displayed with a percent sign on this page.
        const shown = claim.operation === 'ratio' && percentUnit(claim.unit)
          ? [...content[index].matchAll(/(?<![\d.−-])(-?\d+(?:\.(\d+))?)\s*%/g)]
              .find(m => Number(m[1]) === claim.value)
          : undefined;
        const decimals = claim.decimals ?? (shown ? (shown[2]?.length ?? 0) : 6);
        if (
          v === undefined ||
          !Number.isFinite(v) ||
          claim.value === undefined ||
          Math.abs(v - claim.value) > 0.5 * 10 ** -decimals + 1e-10
        )
          issues.push(prefix + (v === undefined || !Number.isFinite(v)
            ? 'Calculation disagrees with its inputs or cannot be verified. Check the operation, input count and divisor.'
            : 'Calculation disagrees with its inputs. Check units, order and rounding.'));
      }
    }
    if (p.chartData && /\b(latest|most recent|last summer)\b/i.test(content[index])) {
      const years = p.chartData.series.map((s) => Number(s.name)).filter((y) => y >= 1900 && y < 3000);
      if (years.length && Math.max(...years) < new Date().getUTCFullYear())
        dataChecks.push(at + 'Check the recency claim against the published periods.');
    }
    if (
      p.chartData &&
      /\bmonth[- ]on[- ]month\b/i.test(p.speakerNotes || '') &&
      p.chartData.series.filter((s) => /^20\d\d$/.test(s.name)).length > 1
    )
      dataChecks.push(at + 'Check whether this comparison is year over year.');
  }
  return { issues: [...new Set(issues)], warnings: [...new Set(warnings)], dataChecks };
}
