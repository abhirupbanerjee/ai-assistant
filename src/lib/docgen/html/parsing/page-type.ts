/**
 * Page type auto-detection.
 */
import type { ContentSegment, HtmlPageType, MarkdownSegment } from '../types';

// Use the brief before any example code. A tool may have chosen the plain
// Markdown website path solely because a report contains Mermaid fences.
function diagramReportRequest(request: string) {
  const brief = request.split(/^\s*\x60{3}/m, 1)[0];
  return /\breports?\b/i.test(brief) && !/\b(website|site mockup|landing page|homepage|dashboard|web app)\b/i.test(brief);
}

export function resolveDiagramPageType(
  selected: HtmlPageType | undefined, brief: string, content: string,
): HtmlPageType | undefined {
  if (selected && selected !== 'website') return selected;
  return /^\s*\x60{3,}mermaid\b/im.test(content) && diagramReportRequest(brief) ? 'report' : selected;
}

/**
 * Detect page type from content segments and title.
 */
export function detectPageType(segments: ContentSegment[], title: string): HtmlPageType {
  const chartCount = segments.filter(s => s.type === 'chart').length;
  const diagramCount = segments.filter(s => s.type === 'mermaid').length;
  const ganttCount = segments.filter(s => s.type === 'gantt').length;
  const roadmapCount = segments.filter(s => s.type === 'roadmap').length;
  const bookCount = segments.filter(s => s.type === 'book').length;
  const reportCount = segments.filter(s => s.type === 'report').length;
  const markdownSegments = segments.filter(s => s.type === 'markdown');

  // Count headings in markdown
  const headingCount = markdownSegments.reduce((count, seg) => {
    const matches = (seg as MarkdownSegment).content.match(/^#{2,3}\s/gm);
    return count + (matches?.length || 0);
  }, 0);

  const titleLower = title.toLowerCase();

  // Structured block types take priority
  if (bookCount > 0) return 'book';
  if (reportCount > 0) return 'report';
  if (roadmapCount > 0) return 'roadmap';

  // Gantt / Project Plan: presence of a gantt segment is definitive
  if (ganttCount > 0) {
    if (/project.?plan|work.?plan|schedule|wbs|work.?breakdown/i.test(titleLower)) return 'project_plan';
    return 'gantt';
  }

  if (diagramCount && diagramReportRequest(title)) return 'report';
  // A Mermaid Gantt or journey is already a complete figure. The structured
  // project-plan and roadmap layouts require separate JSON input.
  if (diagramCount && /gantt|project.?plan|work.?plan|wbs|roadmap|journey|implementation.?timeline|delivery.?timeline/i.test(titleLower))
    return 'website';

  // Title-based gantt/project-plan detection (no block yet, but explicit intent)
  if (/gantt|deployment.?roadmap|delivery.?timeline|implementation.?timeline/i.test(titleLower)) return 'gantt';
  if (/project.?plan|work.?plan|wbs|work.?breakdown/i.test(titleLower)) return 'project_plan';

  // Dashboard: multiple charts, few headings
  if (chartCount >= 2 && headingCount <= 3) return 'dashboard';

  // Chart: primarily charts
  if (chartCount >= 1 && diagramCount === 0 && headingCount <= 1) return 'chart';

  // Check title keywords
  if (/dashboard|analytics|metrics|kpi/i.test(titleLower)) return 'dashboard';
  if (/report|formal report|annual report|status report|assessment/i.test(titleLower)) return 'report';
  if (/book|ebook|chapter|volume/i.test(titleLower)) return 'book';
  if (/roadmap|transformation|journey|maturity/i.test(titleLower)) return 'roadmap';
  if (/playbook/i.test(titleLower)) return 'playbook';
  if (/website|landing.?page|homepage/i.test(titleLower)) return 'website';

  // Default: website layout (replaces old webpage/documentation fallback)
  return 'website';
}
