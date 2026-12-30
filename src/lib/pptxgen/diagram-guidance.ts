import { workflowGuide } from './workflow-consistency';
import { diagramBrief, diagramGallery } from '../diagram-gen/brief';
import type { SlideDefinition } from '@/types/pptx-gen';

// Both the outline critic and the rendered reviewer need the same contract.
// These are fixed instructions. The user's source stays in the data payload.
export function diagramReviewGuide(request: string, slides: SlideDefinition[]) {
  const imageCheck = slides.some(
    (s) => s.type === 'image' || s.exhibit?.blocks.some((b) => b.kind === 'phone' || b.kind === 'screen'),
  )
    ? 'Distinguish illustrative mockups from verified screenshots. Flag a picture substituted for required editable data or steps. A photo can illustrate a setting.'
    : '';
  if (
    !slides.some(
      (s) =>
        s.mermaid ||
        s.processData ||
        s.swimlaneData ||
        s.kanbanData ||
        s.exhibit?.blocks.some((b) => b.kind === 'graph'),
    )
  )
    return imageCheck;
  const brief = diagramBrief(request);
  const guide = [
    workflowGuide,
    imageCheck,
    'Check branch label size and trace each required exception to its destination or return. A note alone cannot replace a required edge. Accept a readable Mermaid sequence. Do not demand a format quota.',
    'This renderer supports swimlane-beta, kanban and architecture-beta. Check owners, card states, port directions, labels and return paths against the source. A supported header alone is never an error.',
    'Auto mode may turn Mermaid into editable native objects. Respect explicit vector or native requests. Check actual semantics, clipping and connectivity. Generated Git commit IDs are normal unless specifically forbidden.',
    'Infer no dependencies from Kanban column order. Flag conflicts with explicit dependencies or supplied task states.',
  ];
  if (diagramGallery(brief))
    guide.push(
      'For a diagram gallery compare each exhibit to its own supplied example. Do not infer a shared project, chronology or system boundary across independent examples. Do not demand an additional solution architecture slide unless requested. The suppliedExample flag means the slide contains the exact source from the request. Accept it as the source for illustrative values. Mermaid quadrant coordinates use a normalized zero-to-one scale and need no additional units for qualitative axes. Check any explicitly shared facts and real claims.',
    );
  return guide.filter(Boolean).join(' ');
}

export function suppliedExample(request: string, source: string) {
  // Require the actual supplied values. Generated numbers in a gallery
  // still need their normal checks.
  const brief = diagramBrief(request);
  if (
    !source.trim() ||
    !diagramGallery(brief) ||
    /\b(?:cite|citations?|verify|fact[- ]check|real[- ]world)\b/i.test(brief)
  )
    return false;
  const normalize = (text: string) => text.trim().replace(/[ \t]*\r?\n[ \t]*/g, '\n');
  const expected = normalize(source);
  return request.split(/(?:\r?\n[ \t]*){2,}|^[ \t]*\x60{3,}(?:mermaid)?[ \t]*\r?$/gim).some((block) => {
    const text = normalize(block);
    return text === expected || text.endsWith('\n' + expected);
  });
}
