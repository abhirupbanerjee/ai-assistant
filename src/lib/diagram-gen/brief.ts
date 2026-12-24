import { diagramHeaders } from './catalog';

// A pasted example is content, not part of the document brief. Plain text
// exports separate examples with blank lines, often without Markdown fences.
const header = new RegExp(
  '^(?:' +
    diagramHeaders.join('|') +
    '|graph|swimlane)(?:\\s+(?:TD|TB|BT|RL|LR|showData))?(?:\\s+title\\s+.+)?$',
  'i',
);

export function diagramBrief(request: string) {
  const prose = request.replace(/^[ \t]*\x60{3,}mermaid\b[\s\S]*?^[ \t]*\x60{3,}[ \t]*\r?$/gim, '');
  let source = false;
  return prose
    .split(/\r?\n/)
    .filter((line) => {
      const text = line.trim();
      if (!text) source = false;
      else if (header.test(text)) source = true;
      return !source;
    })
    .join('\n');
}

export function diagramGallery(brief: string) {
  return (
    /\b(?:examples?|samples?|gallery|test cases?|fixtures?|syntax|validation)\b/i.test(brief) &&
    /\b(?:diagrams?|mermaid|flowcharts?|swimlanes?|kanban)\b/i.test(brief)
  );
}
