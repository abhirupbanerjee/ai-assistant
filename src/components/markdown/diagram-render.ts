import { diagramTheme } from '@/lib/diagram-gen/mermaid-config';

// Mermaid is a singleton across chat and Canvas.
let library: Promise<typeof import('mermaid')> | undefined;
function loadMermaid() {
  return (library ??= import('mermaid').then((m) => {
    m.default.initialize(diagramTheme);
    return m;
  }));
}

export async function renderDiagram(code: string, id: string, signal: AbortSignal): Promise<string> {
  if (/%%\s*\{|^\s*---|^\s*click\b/im.test(code))
    throw Error('Remove configuration directives and click actions from this diagram.');
  try {
    const { default: mermaid } = await loadMermaid();
    signal.throwIfAborted();
    await mermaid.parse(code);
    signal.throwIfAborted();
    const { svg } = await mermaid.render(id, code);
    return svg;
  } catch (error) {
    signal.throwIfAborted();
    const response = await fetch('/api/diagram/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      signal,
    });
    const data = response.ok ? await response.json() : null;
    if (typeof data?.svg !== 'string') throw error;
    return data.svg;
  }
}
