import { ZodError } from 'zod/v4';

// Only use schema paths, counts and authored slide numbers in public diagnostics.
// Never send a parser message, rejected text or model-supplied ID to the logs.
export class SlideProblem extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'SLIDE_LAYOUT',
    readonly slide: number | undefined,
    readonly field: string,
    readonly advice: string,
    readonly phase: 'plan' | 'render' = 'plan',
    readonly affected = slide ? [slide] : [],
  ) {
    super((slide ? 'Slide ' + slide + ' · ' : '') + field + '. ' + advice);
  }
}

export function planFailure(error: unknown, slide?: number, root = slide ? 'exhibit' : 'evidenceMap') {
  if (error instanceof SlideProblem) return error;
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    const field = root +
      issue.path.map(k => typeof k === 'number' ? '[' + k + ']' : '.' + String(k)).join('');
    const advice = field === 'exhibit.version'
      ? 'Set exhibit.version to the number 1 on this slide.'
      : field.endsWith('.kind')
      ? 'Use graph, layers, table, chart, statement, list, steps, metrics, screen, phone or equation.'
      : issue.code === 'invalid_type' ? 'Supply a valid ' + issue.expected + ' value.' :
      issue.code === 'unrecognized_keys' ? 'Remove unsupported fields.' :
      issue.code === 'too_small' ? 'Check the minimum length or positive value.' :
      'Check this field against the declared schema (' + issue.code + ').';
    return new SlideProblem('INVALID_INPUT', slide, field, advice);
  }
  const message = error instanceof Error ? error.message : '';
  if (/^(Split large swimlanes|Branch label needs more room)/.test(message))
    return new SlideProblem('SLIDE_LAYOUT', slide, 'workflow', 'Shorten labels or split the workflow.');
  if (/^(Each workflow step|Use distinct lane|Each step must belong|Explicit workflow|Duplicate workflow|Invalid workflow|Missing branch|Give each decision|Missing incoming|Supply only one workflow|A swimlane needs)/.test(message))
    return new SlideProblem('INVALID_INPUT', slide, 'workflow', message);
  if (/^(Invalid chart series|Chart series|Use one series)/.test(message))
    return new SlideProblem('INVALID_INPUT', slide, 'chart.series',
      'Match each series to all categories with finite numbers. Pie and doughnut charts require one series and at most six categories.');
  if (/^(Invalid table dimensions|Table cells|Provide a complete)/.test(message))
    return new SlideProblem('INVALID_INPUT', slide, 'table.rows',
      'Match every row and column width to the header count. Check the highlighted row index.');
  if (/^Shorten chart category/.test(message))
    return new SlideProblem('SLIDE_LAYOUT', slide, 'chart.categories', 'Shorten category labels without changing values.');
  const evidence = message.match(/^(Missing visible evidence|Missing evidence|Duplicate evidence|Missing or incomparable evidence|Incorrect calculation|Display disagrees)/);
  if (evidence)
    return new SlideProblem('INVALID_INPUT', slide, 'evidenceMap',
      evidence[0] + '. Check references, displayed values and calculations.');
  if (/^(Duplicate region|Duplicate, missing|Detached node|Give decision|Move exhibit|Use type exhibit)/.test(message))
    return new SlideProblem('INVALID_INPUT', slide, 'exhibit.blocks', 'Check unique IDs, valid links, labeled branches and block types.');
  return slide && error instanceof Error ? Error('Slide ' + slide + ' · ' + message) : error;
}
