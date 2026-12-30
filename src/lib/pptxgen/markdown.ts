import type { SlideDefinition } from '@/types/pptx-gen';
import type { Block } from './planning';
// A loose list does not imply a process or a dependency. Leave ambiguous
// Markdown, code and mixed prose on the existing text path.
export function structuredSection(title: string, source: string[]): SlideDefinition | undefined {
  const lines = source.map((s) => s.trim()).filter(Boolean);
  if (
    !title ||
    lines.length < 2 ||
    lines.some((s) => s.length > 800 || s.includes('~~~') || s.includes('```'))
  )
    return;
  let block: Block;
  if (
    lines.length >= 3 &&
    lines.length <= 161 &&
    lines.every((s) => s.startsWith('|') && s.endsWith('|') && !s.includes('\\|'))
  ) {
    const [headers, separator, ...rows] = lines.map((s) =>
      s
        .slice(1, -1)
        .split('|')
        .map((s) => s.trim()),
    );
    if (
      headers.length > 12 ||
      headers.some((s) => !s) ||
      separator.length !== headers.length ||
      separator.some((s) => !/^:?-{3,}:?$/.test(s)) ||
      rows.some((r) => r.length !== headers.length)
    )
      return;
    block = { kind: 'table', headers, rows };
  } else if (lines.length <= 6 && lines.every((s) => /^[-*+]\s+\S/.test(s))) {
    block = { kind: 'list', items: lines.map((s) => ({ label: s.slice(1).trim() })) };
  } else if (lines.length <= 5 && lines.every((s, i) => s.startsWith(i + 1 + '. '))) {
    block = { kind: 'steps', items: lines.map((s) => ({ label: s.slice(3).trim() })) };
  } else return;
  return { type: 'exhibit', title, exhibit: { version: 1, blocks: [block] } };
}

export function parseMarkdownToSlides(content: string): SlideDefinition[] {
  const slides: SlideDefinition[] = [];
  const lines = content.split('\n');
  let currentTitle = '';
  let currentContent: string[] = [];
  let inCodeBlock = false;

  function flushSlide() {
    if (currentTitle || currentContent.length > 0) {
      const structured=structuredSection(currentTitle,currentContent)
      if(structured)slides.push(structured)
      else if (slides.length === 0 && currentTitle) {
        // First slide is title slide
        slides.push({
          type: 'title',
          title: currentTitle,
          content: currentContent.join('\n').trim() || undefined,
        });
      } else {
        slides.push({
          type: 'content',
          title: currentTitle || 'Slide',
          content: currentContent.join('\n').trim() || undefined,
        });
      }
    }
    currentTitle = '';
    currentContent = [];
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      currentContent.push(line);
      continue;
    }

    if (!inCodeBlock) {
      const h1Match = line.match(/^#\s+(.+)$/);
      const h2Match = line.match(/^##\s+(.+)$/);
      if (h1Match || h2Match) {
        flushSlide();
        currentTitle = (h1Match || h2Match)![1].trim();
        continue;
      }
    }

    currentContent.push(line);
  }

  flushSlide();

  // If no slides parsed, create a single content slide
  if (slides.length === 0) {
    slides.push({
      type: 'content',
      title: 'Presentation',
      content: content.trim(),
    });
  }

  return slides;
}
