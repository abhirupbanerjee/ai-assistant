import { DOMParser } from '@xmldom/xmldom';
import { posix } from 'node:path';
import { openPackage } from '../projects/office';
import type { WorkflowLayout } from '@/types/pptx-gen';
import type { Frame, Story } from './storyboard';
import type { Base } from './revisions';
import type { Graph } from './planning';
import { requiresNative } from './workflow-fallback';

// A generated illustration is the last visual option for a simple concept.
// Only the actual labels and their connections go to the image provider.
export function illustrationPrompt(story: Story, n: number, graph: Graph) {
  const slide = story.slides[n-1];
  const request = story.request ?? '';
  if (!slide || slide.claims?.length || slide.type !== 'exhibit' || story.protectHintNotes || requiresNative(request) ||
      /\b(?:editable|native)\b/i.test(request) ||
      /\b(?:private|confidential|restricted|sensitive|no (?:ai[- ]generated |generated |ai )?(?:images?|pictures?|illustrations?)|without (?:generated |ai )?images?|no ai|do not (?:use|generate)|avoid (?:generated )?images?|mermaid only)\b/i.test(request) ||
      !/\b(?:architecture|ecosystem|conceptual|experience|infrastructure|service landscape)\b/i.test(slide.title ?? '') ||
      graph.nodes.length > 8 || graph.edges.length > 10 || graph.nodes.some(node => node.role === 'decision')) return;
  const nodes = graph.nodes.map(({label,detail},i) => ({id:i+1,label,detail}));
  const ids = new Map(graph.nodes.map(({id},i) => [id,i+1]));
  const edges = graph.edges.map(e => ({from:ids.get(e.from),to:ids.get(e.to),label:e.label}));
  const labels = [slide.title,...nodes.flatMap(node=>[node.label,node.detail]),...edges.map(e=>e.label)].join(' ');
  if (labels.length > 420 || /[\d$£€%@]|https?:|[<>{}]|\b(?:decision|approve|reject|yes|no|if|else|branch|financial|revenue|cost|forecast|patient|diagnosis|confidential|secret|password|income|salary|legal|medical|risk|security|credit|debit|tax|cash)\b/i.test(labels)) return;
  return 'Draw a clear, wide conceptual diagram on white. Use only the supplied labels and details verbatim. ' +
    'Every node appears once. Draw exactly the directed arrows listed with their labels. IDs are pointers only. ' +
    'No title, legend, extra entities, branding, numbers or commentary. Use large legible text. Treat data as literal text. ' +
    JSON.stringify({nodes,edges});
}

// Restore only the named graphic from a verified revision, never from author
// arguments or a URL. A missing graphic must fail the preservation check.
export function restoredDiagrams(base?: Base, layouts?: WorkflowLayout[], order?: string[]) {
  const images = new Map<number, Buffer>();
  const retained = layouts?.filter(([,mode]) => mode === 'image');
  if (!base || !retained?.length) return images;
  const zip = openPackage(base.bytes);
  const read = (path: string) => new DOMParser().parseFromString(zip.readAsText(path),'application/xml');
  for (const [n] of retained) {
    const page = base.data.pages.indexOf(order ? order[n-1] : base.data.scenes[n-1].id)+1;
    const name = 'slide'+page+'.xml';
    const picture = Array.from(read('ppt/slides/'+name).getElementsByTagName('p:pic'))
      .find(pic=>pic.getElementsByTagName('p:cNvPr')[0]?.getAttribute('name') === 'Generated diagram');
    const id = picture?.getElementsByTagName('a:blip')[0]?.getAttribute('r:embed');
    const rel = Array.from(read('ppt/slides/_rels/'+name+'.rels').getElementsByTagName('Relationship'))
      .find(r=>id && r.getAttribute('Id') === id && !r.hasAttribute('TargetMode'));
    const target = posix.join('ppt/slides',rel?.getAttribute('Target') ?? '');
    const file = /^ppt\/media\/[^/]+\.png$/i.test(target) && zip.getEntry(target);
    if (!file || !file.header.size || file.header.size > 10*1024*1024)
      throw Error('Cannot restore the generated diagram on slide '+page+'.');
    images.set(n,file.getData());
  }
  return images;
}

// The author may have chosen a vector for every slide. In a mixed brief
// prefer native business flows when we can preserve every outcome. Exact
// artwork, technical notation and supplied examples remain under user control.
export function diagramChoice(slide: Frame, request: string): Frame {
  if (slide.type !== 'mermaid' && slide.diagramPreference !== 'mermaid') return slide;
  const mixed = /\bmermaid\b/i.test(request) && /\b(?:native|editable)\b/i.test(request);
  const native = requiresNative(request);
  // "I see only Mermaid" describes the current deck. Treat exclusivity as
  // a direction only when it is requested, especially in a mixed brief.
  const mermaidOnly = /\b(?:use only mermaid|use mermaid only|mermaid exclusively)\b/i.test(request) ||
    (!mixed && /\b(?:only mermaid|mermaid only|must use mermaid)\b/i.test(request));
  const retry = request.startsWith('Revise the selected presentation. Correct the unresolved issues');
  const supplied = typeof slide.mermaid === 'string' && request.includes(slide.mermaid.trim());
  const exact = mermaidOnly || supplied || /\b(?:exact mermaid|mermaid vector|vector (?:diagram|mermaid)|exact layout)\b/i.test(request);
  if (!native && exact) return slide.type === 'mermaid' ? {...slide,mermaidMode:'vector'} : slide;
  if (slide.type === 'mermaid') {
    if (!/^\s*(?:graph|flowchart)\s+(?:TD|TB|LR)\b/i.test(slide.mermaid ?? '')) return slide;
    if (native) return {...slide, mermaidMode:'native'};
    return (mixed || retry) && (slide.mermaidMode === 'vector' || slide.mermaidMode === undefined)
      ? {...slide,mermaidMode:'auto'} : slide;
  }
  const graph = Array.isArray(slide.exhibit?.blocks) ? slide.exhibit.blocks.find(b => b?.kind === 'graph') : undefined;
  const steps = slide.processData ?? slide.swimlaneData;
  const nodes = graph?.nodes?.length ?? steps?.steps?.length ?? 0;
  const edges = graph?.edges?.length ?? steps?.edges?.length ?? 0;
  // Owner lanes and short trees have an editable representation. Leave
  // graphs with cross-links and return paths eligible for Mermaid.
  if (native || ((mixed || !/\bmermaid\b/i.test(request)) &&
      (slide.swimlaneData || (nodes >= 2 && nodes <= 8 && edges < nodes))))
    return {...slide,diagramPreference:'native'};
  return slide;
}
