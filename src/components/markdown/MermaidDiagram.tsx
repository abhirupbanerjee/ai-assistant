'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Ellipsis, FileText, Maximize2, PanelRightOpen } from 'lucide-react';
import { sanitizeMermaidCode } from '@/lib/diagram-gen/sanitize';
import { diagramTitle } from '@/lib/diagram-gen/chat';
import { prepareDrawing } from '@/lib/diagram-gen/drawing';
import DiagramSurface, { type Drawing } from './DiagramSurface';
import { renderDiagram } from './diagram-render';

const SaveToCloudButtons = dynamic(
  () => import('../chat/SaveToDriveButton').then((m) => m.SaveToCloudButtons),
  { ssr: false },
);

interface MermaidDiagramProps {
  code: string;
  title?: string;
  className?: string;
  onOpenCanvas?: () => void;
  openCanvasLabel?: string;
  canvas?: boolean;
  preserveDirection?: boolean;
}

/**
 * Convert Mermaid code to a structured text fallback when rendering fails.
 * Extracts nodes, labels, edges, and structure from the raw Mermaid source
 * and produces readable plain text — no LLM call needed.
 */
function mermaidToTextFallback(code: string): string {
  const lines = code.trim().split('\n');
  const firstLine = lines[0]?.trim() ?? '';

  // Detect diagram type from the first line
  let diagramType = 'Diagram';
  if (/^flowchart|^graph\b/i.test(firstLine)) diagramType = 'Flowchart';
  else if (/^sequenceDiagram/i.test(firstLine)) diagramType = 'Sequence Diagram';
  else if (/^mindmap/i.test(firstLine)) diagramType = 'Mind Map';
  else if (/^gantt/i.test(firstLine)) diagramType = 'Gantt Chart';
  else if (/^classDiagram/i.test(firstLine)) diagramType = 'Class Diagram';
  else if (/^stateDiagram/i.test(firstLine)) diagramType = 'State Diagram';
  else if (/^erDiagram/i.test(firstLine)) diagramType = 'ER Diagram';
  else if (/^pie/i.test(firstLine)) diagramType = 'Pie Chart';
  else if (/^journey/i.test(firstLine)) diagramType = 'User Journey';
  else if (/^timeline/i.test(firstLine)) diagramType = 'Timeline';
  else if (/^block/i.test(firstLine)) diagramType = 'Block Diagram';
  else if (/^quadrantChart/i.test(firstLine)) diagramType = 'Quadrant Chart';
  else if (/^architecture/i.test(firstLine)) diagramType = 'Architecture Diagram';
  else if (/^C4Context/i.test(firstLine)) diagramType = 'C4 Context Diagram';
  else if (/^C4Container/i.test(firstLine)) diagramType = 'C4 Container Diagram';
  else if (/^C4Component/i.test(firstLine)) diagramType = 'C4 Component Diagram';
  else if (/^C4Dynamic/i.test(firstLine)) diagramType = 'C4 Dynamic Diagram';
  else if (/^C4Deployment/i.test(firstLine)) diagramType = 'C4 Deployment Diagram';

  else if (/^swimlane\b/i.test(firstLine)) diagramType = 'Swimlane';
  else if (/^kanban\b/i.test(firstLine)) diagramType = 'Kanban board';

  // Extract title if present
  const titleMatch = code.match(/^\s*title\s+(.+)$/m);
  const title = titleMatch?.[1]?.trim();

  const result: string[] = [];
  result.push(`=== ${title || diagramType} ===`);
  result.push('');

  if (/^(?:swimlane|kanban)\b/i.test(firstLine)) {
    return result.concat(lines.slice(1)).join('\n');
  }

  // Build a label map: id → label (for resolving references in edges)
  const labelMap = new Map<string, string>();

  // --- Flowchart / Graph ---
  if (/^flowchart|^graph\b/i.test(firstLine)) {
    const edges: string[] = [];
    const statements = lines.slice(1).map((line) =>
      line.replace(
        /([\w-]+)\s*(?:\[([^\]]+)\]|\{([^}]+)\}|\(\(([^)]+)\)\)|\(([^)]+)\))/g,
        (_, id, box, decision, circle, rounded) => {
          const label = (box || decision || circle || rounded)
            .replace(/^"|"$/g, '')
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
          labelMap.set(id, label);
          return id;
        },
      ),
    );
    for (const statement of statements) {
      if (statement.trimStart().startsWith('%%')) continue;
      for (const m of statement.matchAll(
        /([\w-]+?)\s*(?:-->|---|==>|-\.->)\s*(?:\|([^|]*)\|\s*)?(?=([\w-]+))/g,
      )) {
        edges.push(
          `  ${labelMap.get(m[1]) || m[1]}${m[2] ? ' [' + m[2] + ']' : ''} → ${labelMap.get(m[3]) || m[3]}`,
        );
      }
    }

    // List unique nodes
    if (labelMap.size > 0) {
      result.push('Components:');
      for (const [id, label] of labelMap) {
        result.push(`  * ${label} (${id})`);
      }
      result.push('');
    }
    if (edges.length > 0) {
      result.push('Flow:');
      edges.forEach((e) => result.push(e));
    }
  }

  // --- Sequence Diagram ---
  else if (/^sequenceDiagram/i.test(firstLine)) {
    const participants: string[] = [];
    const messages: string[] = [];

    for (const line of lines.slice(1)) {
      const t = line.trim();
      if (!t || t.startsWith('%%')) continue;

      const partMatch = t.match(/^participant\s+(\S+)(?:\s+as\s+(.+))?$/);
      if (partMatch) {
        participants.push(partMatch[2] || partMatch[1]);
        continue;
      }
      const msgMatch = t.match(/^(.+?)\s*(->>|-->>|->|-->)\s*(.+?):\s*(.+)$/);
      if (msgMatch) {
        messages.push(`  ${msgMatch[1]} -> ${msgMatch[3]}: ${msgMatch[4]}`);
      }
    }

    if (participants.length > 0) {
      result.push('Participants:');
      participants.forEach((p) => result.push(`  * ${p}`));
      result.push('');
    }
    if (messages.length > 0) {
      result.push('Messages:');
      messages.forEach((m) => result.push(m));
    }
  }

  // --- C4 Diagrams ---
  else if (/^C4/i.test(firstLine)) {
    const elements: string[] = [];
    const relationships: string[] = [];

    for (const line of lines.slice(1)) {
      const t = line.trim();
      if (!t || t.startsWith('%%')) continue;

      // Elements: Person(id, "Name", "Desc"), System(id, "Name", "Desc"), Container(...), etc.
      const elMatch = t.match(
        /^(Person|System|Container|Component|Deployment_Node|Person_Ext|System_Ext|Container_Ext|Component_Ext|SystemDb|ContainerDb|ContainerQueue|ComponentDb)\s*\(\s*(\w+)\s*,\s*"([^"]+)"(?:\s*,\s*"([^"]*)")?(?:\s*,\s*"([^"]*)")?\)/i,
      );
      if (elMatch) {
        const type = elMatch[1];
        const label = elMatch[3];
        const tech = elMatch[4] ? ` [${elMatch[4]}]` : '';
        const desc = elMatch[5] ? ` - ${elMatch[5]}` : '';
        elements.push(`  * ${label}${tech}${desc} (${type})`);
        labelMap.set(elMatch[2], label);
        continue;
      }
      // Relationships: Rel(from, to, "label") or BiRel(...)
      const relMatch = t.match(
        /^(?:Rel|BiRel|RelIndex)\s*\(\s*(?:"[^"]*"\s*,\s*)?(\w+)\s*,\s*(\w+)\s*,\s*"([^"]+)"/i,
      );
      if (relMatch) {
        const from = labelMap.get(relMatch[1]) || relMatch[1];
        const to = labelMap.get(relMatch[2]) || relMatch[2];
        relationships.push(`  ${from} -> ${to}: ${relMatch[3]}`);
        continue;
      }
      // Boundaries
      const boundMatch = t.match(
        /^(System_Boundary|Container_Boundary|Enterprise_Boundary)\s*\(\s*\w+\s*,\s*"([^"]+)"\)/i,
      );
      if (boundMatch) {
        elements.push(`  [Boundary] ${boundMatch[2]}`);
      }
    }

    if (elements.length > 0) {
      result.push('Elements:');
      elements.forEach((e) => result.push(e));
      result.push('');
    }
    if (relationships.length > 0) {
      result.push('Relationships:');
      relationships.forEach((r) => result.push(r));
    }
  }

  // --- Architecture-beta ---
  else if (/^architecture/i.test(firstLine)) {
    const services: string[] = [];
    const groups: string[] = [];
    const connections: string[] = [];

    for (const line of lines.slice(1)) {
      const t = line.trim();
      if (!t || t.startsWith('%%')) continue;

      const svcMatch = t.match(/^service\s+(\S+)(?:\([^)]*\))?\s*(?:\[([^\]]+)\])?(?:\s+in\s+(\S+))?/);
      if (svcMatch) {
        const label = svcMatch[2] || svcMatch[1];
        const parent = svcMatch[3] ? ` (in ${svcMatch[3]})` : '';
        services.push(`  * ${label}${parent}`);
        labelMap.set(svcMatch[1], label);
        continue;
      }
      const grpMatch = t.match(/^group\s+(\S+)(?:\([^)]*\))?\s*(?:\[([^\]]+)\])?/);
      if (grpMatch) {
        const label = grpMatch[2] || grpMatch[1];
        groups.push(`  * ${label}`);
        labelMap.set(grpMatch[1], label);
        continue;
      }
      // Edges: id:Dir -- Dir:id or id:Dir -[Label]- Dir:id
      const edgeMatch = t.match(/^(\S+?)(?::.)?\s*(?:--|-\[([^\]]*)\]-)\s*(?:.:\s*)?(\S+)/);
      if (edgeMatch && t.includes('--')) {
        const fromId = edgeMatch[1].replace(/:.$/, '');
        const edgeLabel = edgeMatch[2] ? ` [${edgeMatch[2]}]` : '';
        const toId = edgeMatch[3].replace(/^.:/, '');
        const from = labelMap.get(fromId) || fromId;
        const to = labelMap.get(toId) || toId;
        connections.push(`  ${from} <-->${edgeLabel} ${to}`);
      }
    }

    if (groups.length > 0) {
      result.push('Groups:');
      groups.forEach((g) => result.push(g));
      result.push('');
    }
    if (services.length > 0) {
      result.push('Services:');
      services.forEach((s) => result.push(s));
      result.push('');
    }
    if (connections.length > 0) {
      result.push('Connections:');
      connections.forEach((c) => result.push(c));
    }
  }

  // --- Generic fallback for all other types ---
  else {
    // Extract meaningful lines (skip the header, empty lines, and comment lines)
    const meaningful = lines
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('%%'));

    if (meaningful.length > 0) {
      result.push('Content:');
      meaningful.forEach((l) => result.push(`  ${l}`));
    }
  }

  // If we extracted nothing meaningful, just show the raw code as-is
  if (result.length <= 2) {
    return code;
  }

  return result.join('\n');
}

type Disclaimer = { fullText: string; fontSize: number; color: string };

let disclaimerRequest: Promise<Disclaimer | null> | undefined;

function download(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
}

// Serialize at the intrinsic size, independent of pane width and zoom. A
// separate footer keeps a configured disclaimer away from the diagram.
function exportSvg(drawing: Drawing, disclaimer: Disclaimer | null) {
  const svg = new DOMParser().parseFromString(drawing.svg, 'text/html').querySelector('svg')!;
  const box = svg.viewBox.baseVal;
  if (disclaimer) {
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.textContent = disclaimer.fullText;
    const size = Number(disclaimer.fontSize) || 12;
    text.setAttribute('x', String(box.x + box.width / 2));
    text.setAttribute('y', String(box.y + box.height + size));
    text.setAttribute('text-anchor', 'middle');
    text.style.fontSize = size + 'px';
    text.style.fill = disclaimer.color;
    text.style.fontStyle = 'italic';
    if (disclaimer.fullText.length * size * 0.6 > box.width) {
      text.setAttribute('textLength', String(box.width * 0.94));
      text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
    svg.append(text);
    box.height += size + 8;
  }
  svg.style.removeProperty('max-width');
  svg.setAttribute('width', String(Math.ceil(box.width)));
  svg.setAttribute('height', String(Math.ceil(box.height)));
  const xml = new XMLSerializer().serializeToString(svg);
  return {
    url: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(xml))),
    width: box.width,
    height: box.height,
  };
}

export default function MermaidDiagram({
  code,
  className = '',
  title = diagramTitle(code),
  canvas = false,
  preserveDirection = false,
  onOpenCanvas,
  openCanvasLabel = 'Open diagram in canvas',
}: MermaidDiagramProps) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '-');
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [raw, setRaw] = useState<{ source:string; svg:string } | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [more, setMore] = useState(false);
  const [source, setSource] = useState(false);
  const [original, setOriginal] = useState(false);
  const [disclaimer, setDisclaimer] = useState<Disclaimer | null>(null);
  const textFallback = useMemo(() => mermaidToTextFallback(code), [code]);
  const clean = useMemo(() => sanitizeMermaidCode(code), [code]);
  const fixed=preserveDirection || /^\s*%%\s+layout\s+(fixed|original)\s*$/im.test(clean);
  const simpleLR =
    /^(?:flowchart|graph)\s+LR\b/i.test(clean) && !/^\s*(?:direction|subgraph)\b/im.test(clean);
  const [naturalWidth, setNaturalWidth] = useState(0);
  const vertical = simpleLR && !original && !fixed && width > 0 && width < naturalWidth * 0.875;
  const displayed = vertical ? clean.replace(/^((?:flowchart|graph)\s+)LR\b/i, '$1TD') : clean;

  const flow = /^(?:flowchart|graph)\s/i.test(clean);
  const pane = flow ? Math.round((expanded ? window.innerWidth - 32 : width) || 1100) : 1100;
  const drawing = useMemo(() => {
    if (!raw || raw.source !== displayed) return null;
    return prepareDrawing(raw.svg, fixed ? displayed + '\n%% layout fixed' : displayed, original ? 0 : pane);
  }, [raw, displayed, fixed, original, pane]);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    disclaimerRequest ??= fetch('/api/config/disclaimer')
      .then((response) => response.json())
      .then((data) => (data.enabled && data.config ? data.config : null))
      .catch(() => null)
      .finally(() => {
        disclaimerRequest = undefined;
      });
    disclaimerRequest.then((value) => {
      if (active) setDisclaimer(value);
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    setError('');

    const diagramId = `mermaid-${canvas ? 'canvas-' : ''}${id}-${Date.now()}`;
    renderDiagram(displayed, diagramId, abort.signal)
      .then((result) => {
        if (abort.signal.aborted) return;
        // Validate dimensions here so malformed responses reach the source fallback.
        const initial = prepareDrawing(result, displayed);
        if (!vertical && simpleLR) setNaturalWidth(initial.width);
        setRaw({source:displayed,svg:result});
      })
      .catch((err) => {
        if (!abort.signal.aborted) setError(err instanceof Error ? err.message : 'Diagram unavailable');
      });
    return () => abort.abort();
  }, [displayed, canvas, id, vertical, simpleLR]);

  async function save(format: 'svg' | 'png') {
    if (!drawing) return;
    try {
      const { url, width, height } = exportSvg(drawing, disclaimer);
      if (format === 'svg') {
        download(url, 'diagram.svg');
        return;
      }
      const img = new Image();
      img.src = url;
      await img.decode();
      const raster = document.createElement('canvas');
      const ratio = Math.min(2, 8192 / Math.max(width, height), Math.sqrt(16000000 / (width * height)));
      raster.width = Math.ceil(width * ratio);
      raster.height = Math.ceil(height * ratio);
      const ctx = raster.getContext('2d');
      if (!ctx) throw Error();
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, raster.width, raster.height);
      ctx.drawImage(img, 0, 0, raster.width, raster.height);
      download(raster.toDataURL('image/png'), 'diagram.png');
    } catch {
      setFeedback('Download failed. Try saving the source.');
    }
  }
  if (error) {
    return (
      <div className={`bg-amber-50 rounded-lg border border-amber-200 my-4 overflow-hidden ${className}`}>
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-2 bg-amber-100 border-b border-amber-200">
          <FileText className="w-4 h-4 text-amber-700" />
          <span className="text-sm font-medium text-amber-800">
            Diagram (text view — interactive render unavailable)
          </span>
        </div>
        {/* Text fallback content */}
        <pre className="px-4 py-3 text-sm text-gray-800 whitespace-pre-wrap font-mono leading-relaxed overflow-x-auto">
          {textFallback}
        </pre>
        {/* Collapsed error details */}
        <div className="px-4 pb-3">
          <details className="text-xs text-amber-700">
            <summary className="cursor-pointer hover:text-amber-900">Render error details</summary>
            <p className="mt-1 text-red-600">{error}</p>
            <details className="mt-1">
              <summary className="cursor-pointer hover:text-amber-900">Raw Mermaid code</summary>
              <pre className="mt-1 p-2 bg-amber-100 rounded text-xs overflow-x-auto">{code}</pre>
            </details>
          </details>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={container}
      data-diagram={title}
      className={`min-w-0 bg-white text-slate-800 ${canvas ? 'flex min-h-0 h-full flex-col' : 'my-3 rounded-xl border border-slate-200 px-2 pb-2'} ${className}`}
    >
      <div className="flex shrink-0 items-center gap-1 px-1">
        <span title={title} className="min-w-0 flex-1 truncate pl-1 text-sm font-semibold">
          {canvas ? '' : title}
        </span>
        {onOpenCanvas && (
          <button
            type="button"
            onClick={onOpenCanvas}
            title="Open in canvas"
            aria-label="Open in canvas"
            className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
          >
            <PanelRightOpen size={17} />
          </button>
        )}
        <button
          type="button"
          onClick={() => setExpanded(true)}
          disabled={!drawing}
          title="Expand diagram"
          aria-label="Expand diagram"
          className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
        >
          <Maximize2 size={17} />
        </button>
        <button
          type="button"
          title="Diagram options"
          aria-label="Diagram options"
          aria-expanded={more}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
          onClick={() => {
            setMore(!more);
            setFeedback('');
          }}
        >
          <Ellipsis size={19} />
        </button>
      </div>
      {more && (
        <div className="shrink-0 max-h-[35dvh] overflow-auto border-y border-slate-100 py-1">
          <div className="diagram-actions flex flex-wrap items-center gap-1 text-sm [&>button]:rounded-lg [&>button]:px-3 [&>button:hover]:bg-slate-100">
            {!canvas && (
              <button type="button" aria-expanded={source} onClick={() => setSource(!source)}>
                {source ? 'Hide source' : 'View source'}
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(code);
                  setFeedback('Source copied');
                } catch {
                  setFeedback('Copy unavailable. Select the source manually.');
                }
              }}
            >
              Copy source
            </button>
            {flow && !fixed && (
              <button type="button" aria-pressed={original} onClick={() => setOriginal(!original)}>
                {original ? 'Auto layout' : 'Original layout'}
              </button>
            )}
            {drawing && (
              <>
                <button type="button" title="Download SVG" onClick={() => save('svg')}>
                  Download SVG
                </button>
                <button type="button" title="Download PNG" onClick={() => save('png')}>
                  Download PNG
                </button>
                <SaveToCloudButtons
                  filename="diagram.svg"
                  mimeType="image/svg+xml"
                  label="Drive"
                  tooltip="Save diagram SVG to Google Drive"
                  getContentBase64={async () => exportSvg(drawing, disclaimer).url.split(',')[1]}
                />
              </>
            )}
          </div>
          <div role="status" className="text-xs text-slate-600">
            {feedback}
          </div>
          {source && <pre className="overflow-auto p-3 text-xs">{code}</pre>}
        </div>
      )}
      {drawing ? (
        <DiagramSurface
          key={clean}
          drawing={drawing}
          title={title}
          canvas={canvas}
          onOpenCanvas={onOpenCanvas}
          openCanvasLabel={openCanvasLabel}
          expanded={expanded}
          onClose={() => setExpanded(false)}
          description={textFallback}
        />
      ) : (
        <div className="p-6 text-center text-sm text-slate-500" role="status">
          Rendering diagram…
        </div>
      )}
      {!canvas && (
        <details className="px-2 text-xs text-slate-500">
          <summary className="cursor-pointer py-2">Text alternative</summary>
          <pre className="overflow-x-auto whitespace-pre-wrap">{textFallback}</pre>
        </details>
      )}
    </div>
  );
}

/**
 * Check if a code block contains Mermaid diagram syntax
 */
export function isMermaidCode(code: string): boolean {
  const trimmed = code.trim();
  const mermaidKeywords = [
    'swimlane-beta',
    'swimlane',
    'kanban',
    'mindmap',
    'flowchart',
    'graph ',
    'graph\n',
    'sequenceDiagram',
    'classDiagram',
    'stateDiagram',
    'erDiagram',
    'gantt',
    'pie',
    'journey',
    'gitGraph',
    'C4Context',
    'C4Container',
    'C4Component',
    'C4Dynamic',
    'C4Deployment',
    'sankey',
    'timeline',
    'zenuml',
    'block-beta',
    'packet-beta',
    'architecture-beta',
  ];

  return mermaidKeywords.some(
    (keyword) => trimmed.startsWith(keyword) || trimmed.startsWith(`%%{`), // Mermaid directives
  );
}
