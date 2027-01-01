import { architectureIssues } from '../image-gen/delivery';
import type { ImageBufferResult } from '../image-gen/provider-factory';
import type { ImageGenToolArgs } from '@/types/image-gen';
import type { ChartGenToolArgs } from '@/types/chart-gen';
import type { ChartType } from '@/types/data-sources';
import { getRequestContext } from '../request-context';
import { review } from './agent';
import { browserView } from './render';

export async function imageInspection(item: ImageBufferResult, args: ImageGenToolArgs, embedded = false) {
  const sharp = (await import('sharp')).default;
  const image = sharp(item.buffer, { limitInputPixels: 36000000, failOn: 'warning' });
  const { width, height } = await image.metadata();
  if (!height || !width) throw Error();
  const issues: string[] = [];
  if (width !== item.metadata.width || height !== item.metadata.height)
    issues.push('Image dimensions do not match metadata.');
  if (item.provider === 'ascii') issues.push('Placeholder only. Requested image was unavailable.');
  if (args.aspectRatio) {
    const [x, y] = args.aspectRatio.split(':').map(Number);
    if (Math.abs(width / height / (x / y) - 1) > 0.04) issues.push('Incorrect aspect ratio.');
  }
  const preview = await image
    .rotate()
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer();
  return {
    text: width + ' × ' + height,
    // A slide image has its own brief. For a standalone image the request
    // is already in the review envelope. Do not promote generator defaults
    // (e.g. print resolution or border treatments) to acceptance criteria.
    source: getRequestContext().imageBrief
      ? JSON.stringify({ ...getRequestContext().imageBrief, brief: args.prompt })
      : !embedded && getRequestContext().userMessage?.trim()
        ? undefined
        : JSON.stringify({
            prompt: args.prompt,
            style: args.style,
            aspectRatio: args.aspectRatio,
            resolution: args.resolution,
          }),
    issues,
    images: [preview.toString('base64')],
  };
}
export function imageAttemptMetrics(attempts: ImageBufferResult['diagnostics'][]) {
  const authors = attempts.map(
    (a) => a?.svgUsage as { model: string; total?: number; estimateUsd?: number } | undefined,
  );
  const svgCosts = authors.map((a) => a?.estimateUsd);
  const svgCounts = authors.map((a) => a?.total);
  const inputs = attempts.map((a) => a?.inputEstimateUsd);
  const estimates = attempts.map((a) => a?.outputEstimateUsd);
  const tokens = attempts.map((a) => (a?.usage as { totalTokenCount?: number })?.totalTokenCount);
  return {
    generationId: typeof attempts[0]?.generationId === 'string' ? attempts[0].generationId : undefined,
    attempts: attempts.length,
    firstRule: (attempts[0]?.svgValidation as { rule?: string } | undefined)?.rule,
    generationMs: attempts.reduce((ms, a) => ms + Number(a?.durationMs ?? 0), 0),
    retryTokens: tokens[1],
    retryEstimateUsd:
      typeof inputs[1] === 'number' &&
      typeof estimates[1] === 'number' &&
      (!authors[1] || typeof svgCosts[1] === 'number')
        ? inputs[1] + estimates[1] + (svgCosts[1] ?? 0)
        : undefined,
    svgAuthor: [...new Set(authors.map((a) => a?.model).filter(Boolean))].join(', ') || undefined,
    svgEstimateUsd: svgCosts.every((v) => typeof v === 'number')
      ? svgCosts.reduce((a, b) => a + b, 0)
      : undefined,
    svgTokens: svgCounts.every((v) => typeof v === 'number')
      ? svgCounts.reduce((a, b) => a + b, 0)
      : undefined,
    additionalCost: attempts.map((a) => a?.additionalCost).find((v): v is string => typeof v === 'string'),
    inputEstimateUsd: inputs.every((v) => typeof v === 'number')
      ? inputs.reduce((a, b) => a + b, 0)
      : undefined,
    outputEstimateUsd: estimates.every((v) => typeof v === 'number')
      ? estimates.reduce((a, b) => a + b, 0)
      : undefined,
    tokens: tokens.every((v) => typeof v === 'number') ? tokens.reduce((a, b) => a + b, 0) : undefined,
  };
}

export async function reviewImage(
  original: ImageBufferResult,
  args: ImageGenToolArgs,
  generate: (a: ImageGenToolArgs) => Promise<ImageBufferResult>,
  embedded = false,
  allowRepair = true,
  priorAttempts: ImageBufferResult['diagnostics'][] = [],
) {
  const attempts = [...priorAttempts, original.diagnostics];
  return review({
    format: 'image',
    diagnostics: (item) => {
      const d = item.diagnostics;
      if (!d) return;
      return {
        ...imageAttemptMetrics(attempts),
        generationStatus: priorAttempts.length
          ? 'recovered'
          : attempts.length > 1
            ? 'review retry'
            : 'first pass',
        textChecked: d.textChecked === true,
        dimensions:
          d.originalWidth + '×' + d.originalHeight + ' → ' + item.metadata.width + '×' + item.metadata.height,
        resolution: String(d.resolution),
        requestedModel: String(d.requestedModel),
        style: String(d.style),
        modelVersion: typeof d.modelVersion === 'string' ? d.modelVersion : undefined,
        provider: item.provider,
      };
    },
    original,
    author: original.model,
    title: getRequestContext().imageBrief?.key ?? 'Generated image',
    verifyVisible: (lines, related) => {
      const brief = getRequestContext().imageBrief;
      return brief
        ? architectureIssues(
            brief,
            lines,
            related.filter((f) => f.format === 'image').map((f) => f.excerpt),
          )
        : [];
    },
    inspect: (item) => imageInspection(item, args, embedded),
    repair: !allowRepair
      ? undefined
      : async (_, edits, signal) => {
          if (edits.length !== 1 || edits[0].op !== 'regenerate' || original.provider === 'ascii')
            throw Error();
          const instruction = edits[0].instruction;
          if (/https?:|data:|[\x00-\x1f]/i.test(instruction)) throw Error();
          signal.throwIfAborted();
          const result = await generate({
            ...args,
            provider: original.provider,
            prompt: args.prompt + '\nPreserve the original brief. Visual correction: ' + instruction,
          });
          attempts.push(result.diagnostics);
          if (!result.success || result.error || result.provider !== original.provider) throw Error();
          return result;
        },
  });
}
export async function reviewDiagram(code: string, title: string, author?: string) {
  return review({
    format: 'diagram',
    title,
    author,
    original: { buffer: Buffer.from(code) },
    inspect: async ({ buffer }, signal) => {
      const view = await browserView(buffer, true, signal);
      const source = buffer.toString();
      if (/^\s*(?:flowchart|graph)\s+/m.test(source) && !/(-->|---|==>|-\.->|--[^\n]+-->)/.test(source))
        view.issues.push('No flowchart connectors found.');
      return { ...view, source };
    },
    repair: async ({ buffer }, edits) => {
      if (edits.length !== 1 || edits[0].op !== 'direction') throw Error();
      return {
        buffer: Buffer.from(
          buffer
            .toString()
            .replace(
              /^(\s*(?:graph|flowchart|swimlane-beta)\s+)(?:TB|TD|LR|RL|BT)\b/,
              '$1' + edits[0].direction,
            ),
        ),
      };
    },
  });
}
export async function reviewChart(
  args: ChartGenToolArgs,
  type: ChartType,
  enabled: ChartType[],
  warnings: string[],
) {
  const build = (type: ChartType) => ({
    type,
    buffer: Buffer.from(JSON.stringify({ ...args, recommended_chart: type })),
  });
  return review({
    format: 'chart',
    title: args.title,
    original: build(type),
    inspect: async (item) => {
      const issues = [...warnings];
      if (
        args.data.some(
          (d) =>
            d[args.x_field] == null ||
            args.y_fields.some(
              (y) => !Object.hasOwn(d, y) || (item.type !== 'table' && !Number.isFinite(d[y])),
            ),
        )
      )
        issues.push('Chart contains missing labels or nonnumeric series.');
      if (
        item.type === 'pie' &&
        (args.y_fields.length !== 1 || args.data.some((d) => Number(d[args.y_fields[0]]) < 0))
      )
        issues.push('Pie chart requires one nonnegative series.');
      return {
        text: args.data
          .map((d) => [d[args.x_field], ...args.y_fields.map((y) => d[y])].join('\t'))
          .join('\n'),
        source: item.buffer.toString(),
        images: [],
        issues,
      };
    },
    repair: async (_, edits) => {
      if (edits.length !== 1 || edits[0].op !== 'chart' || !enabled.includes(edits[0].type)) throw Error();
      return build(edits[0].type);
    },
  });
}
