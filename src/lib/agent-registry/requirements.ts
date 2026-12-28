// Only the user's brief defines hard requirements. Specialist prose is evidence.
import type { PresentationReview } from '@/types/pptx-gen';

const topics = {
  architecture: /\b(?:architectures?|system design|platform design)\b/i,
  deployment: /\b(?:deploy(?:ment|ing)?|hosting|infrastructure topology)\b/i,
  onboarding: /\bon[- ]?board(?:ing)?\b/i,
  workflow: /\b(?:workflow|process flow|swimlane)s?\b/i,
  timeline: /\b(?:time[- ]?line|road[- ]?map)s?\b/i,
};
export type Topic = keyof typeof topics;
export const matches = (topic: Topic, value: string) => topics[topic].test(value);
const visual = /\b(?:diagrams?|flowcharts?|schematics?|visuali[sz]e|draw|map out)\b/i;
const negative = /\b(?:omit|exclude|skip|without|no|avoid|do not|don't|never)\b/i;
export function requestedDiagrams(task: string): Topic[] {
  const result = new Set<Topic>();
  // Support a heading followed by a short numbered list, and coordinated lists.
  let list = 0;
  for (const line of task.split(/[\n;]+|(?<!\d)[.!?]\s+/)) {
    if (!line.trim()) continue;
    if (negative.test(line)) {
      list = 0;
      continue;
    }
    const item = /^\s*(?:[-*•]|\d+[.)])\s*/.test(line);
    if (!item) list = 0;
    if (/\bdiagrams?\b.{0,25}:\s*$/i.test(line)) list = 8;
    if (!visual.test(line) && !(list && item)) continue;
    if (item && list) list--;
    for (const topic of Object.keys(topics) as Topic[]) {
      if (!matches(topic, line)) continue;
      if (topic === 'workflow' && matches('onboarding', line) && !/separate workflow/i.test(line)) continue;
      result.add(topic);
    }
  }
  return [...result];
}

const placeholder =
  /(?:^|\n)\s*verification required\s*(?:$|\n)|\b(?:use the steps and connections in the speaker notes|review the (?:original details|values) in the speaker notes|(?:layout|diagram|content) placeholder|insert (?:the |a )?(?:diagram|chart|figure) here)\b/i;
const diagramText = /(?:--?>|→|⇒|↓|│|└|├|\b(?:flowchart|sequenceDiagram|architecture-beta)\b)/i;
export function textIssues(required: Topic[], text: string) {
  const issues: string[] = [];
  if (placeholder.test(text)) issues.push('Replace the unfinished content placeholder.');
  const parts = text.split(/(?=^#{1,6}\s)/m);
  for (const topic of required) {
    if (
      !parts.some((part) =>
        part
          .split('\n')
          .some(
            (line, i, lines) => matches(topic, line) && diagramText.test(lines.slice(i, i + 12).join('\n')),
          ),
      )
    )
      issues.push('Could not verify the requested ' + topic + ' diagram in the document.');
  }
  return issues;
}

// Read visible slide bodies from the final package. Speaker notes, captions on
// text-only slides and a diagram elsewhere in the deck are not sufficient.
export function deckChecks(
  required: Topic[],
  pages: { text: string }[],
  review: PresentationReview,
  authored: { title: string }[],
) {
  const issues: string[] = [];
  const coverage: Partial<Record<Topic, number>> = {};
  const candidates = pages.map(({ text }, index) => {
    const visible = text;
    const page = review.manifest?.[index];
    // A recovered table or summary is useful, but cannot satisfy a required diagram.
    if (review.issues.some(s => s.startsWith('Page ' + (index + 1) + ' uses a fallback.'))) return;
    if (
      placeholder.test(visible) ||
      review.issues.some((s) => s.startsWith('Page ' + (index + 1) + ' uses a text hint'))
    ) {
      issues.push('Page ' + (index + 1) + ' contains a layout placeholder. Restore the required content.');
      return;
    }
    if (!page || page.page !== index + 1) return;
    const kinds = page.objects.map((o) => o.kind);
    const connected = kinds.includes('connector') || kinds.includes('freeform');
    const graphic =
      connected ||
      (page.workflowFallback === 'image' && !!page.workflowSourceDigest &&
        review.finalReview?.status === 'passed' && review.finalReview.digest === review.digest &&
        review.finalReview.checkedPages?.includes(page.page) &&
        page.objects.some(o=>o.kind === 'image' && o.name === 'Generated diagram')) ||
      (['mermaid', 'image'].includes(page.layout) && kinds.some((k) => k === 'svg' || k === 'image')) ||
      (['timeline', 'process', 'swimlane'].includes(page.layout) &&
        kinds.filter((k) => k === 'shape').length >= 2);
    const title = authored[page.source - 1]?.title;
    const normalize = (s: string) => s.toLowerCase().replace(/\s/g, '');
    if (graphic && title && normalize(visible).includes(normalize(title))) return title;
  });
  const used = new Set<number>();
  for (const topic of required) {
    const index = candidates.findIndex((label, i) => !!label && !used.has(i) && matches(topic, label));
    if (index < 0) issues.push('Missing required ' + topic + ' diagram on a dedicated visible slide.');
    else {
      used.add(index);
      coverage[topic] = index + 1;
    }
  }
  return { issues, coverage };
}
