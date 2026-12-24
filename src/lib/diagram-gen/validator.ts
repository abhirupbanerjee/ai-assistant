import { sourceType } from './catalog';
/**
 * Mermaid Syntax Validator
 *
 * Validates generated Mermaid code before returning to frontend.
 * Sanitization is handled by the shared sanitize.ts module.
 */

import type { MermaidDiagramType, DiagramValidationResult } from '@/types/diagram-gen';
import { COMPLEXITY_LIMITS, DIAGRAM_TEMPLATES } from './templates';

// Re-export from shared module so existing callers don't need to change
export { sanitizeMermaidCode } from './sanitize';

/**
 * Validate Mermaid syntax
 *
 * Performs basic structural validation without full parsing
 */
export function validateMermaidSyntax(
  code: string,
  expectedType: MermaidDiagramType
): DiagramValidationResult {
  const errors: string[] = [];
  const suggestions: string[] = [];

  const trimmed = code.trim();

  // Remove any markdown fences if present
  const cleanCode = trimmed
    .replace(/^```mermaid\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // Check if code is empty
  if (!cleanCode) {
    errors.push('Generated code is empty');
    return { valid: false, errors, suggestions };
  }

  // Check for correct diagram type prefix
  const template = DIAGRAM_TEMPLATES[expectedType];
  const actualType = sourceType(cleanCode);
  const codeFirstLine = cleanCode.split('\n')[0].toLowerCase().trim();

  if (actualType !== expectedType) {
    errors.push(
      `Expected ${expectedType} diagram but code starts with: ${codeFirstLine.substring(0, 30)}`
    );
    suggestions.push(`Code should start with: ${template.prefix}`);
  }

  // The real parser handles delimiters inside quoted labels and ER markers
  // such as ||--o{. Reject directives consistently with offline inspection.
  if (/%%\s*\{|^\s*---|^\s*click\b/im.test(cleanCode)) {
    errors.push('Remove frontmatter, init directives and click actions.');
  }

  // Mindmap-specific validation
  if (expectedType === 'mindmap') {
    if (!cleanCode.includes('root((') && !cleanCode.includes('root(')) {
      errors.push('Mindmap must have a root node: root((text)) or root(text)');
    }

    // Check for nested parentheses in root (common LLM error)
    const rootMatch = cleanCode.match(/root\(\(([^)]+)\)\)/);
    if (rootMatch && rootMatch[1].includes('(')) {
      errors.push('Root node contains nested parentheses which will cause parsing errors');
      suggestions.push('Remove parentheses from inside root((...)) text');
    }

    // Check for empty lines (break mindmap indentation parser)
    if (/^\s*$/m.test(cleanCode.replace(/^mindmap\s*\n/, ''))) {
      errors.push('Mindmap contains empty lines — remove all blank lines between nodes');
    }
  }

  if (expectedType === 'kanban') {
    const rows = cleanCode.split('\n').slice(1).filter(l=>l.trim() && !l.trimStart().startsWith('%%'));
    const indent = (s:string) => s.length - s.trimStart().length;
    const base = rows.length ? indent(rows[0]) : 0;
    const cards = rows.filter(l=>indent(l)>base);
    if (rows.some(l=>indent(l)<base) || !cards.length)
      errors.push('Indent task cards beneath their status columns.');
    if (cards.length > COMPLEXITY_LIMITS.kanban.maxNodes)
      errors.push('Split Kanban boards larger than 24 cards.');
    const ids = rows.map(l=>l.match(/^\s*([\w-]+)\[/)?.[1]).filter(Boolean);
    if (new Set(ids).size !== ids.length) errors.push('Each Kanban column and card needs a unique ID.');
  }

  // Flowchart-specific validation
  if (expectedType === 'flowchart' || expectedType === 'swimlane') {
    if (expectedType === 'flowchart' && !cleanCode.match(/flowchart\s+(TD|TB|LR|RL|BT)/i)) {
      suggestions.push('Flowchart should specify direction: flowchart TD, LR, BT, or RL');
    }
    // Count distinct references, including bare IDs in chains and fan-out.
    const ids = new Set<string>();
    const statements = cleanCode.replace(/"[^"\n]*"|\|[^|\n]*\||\[[^\]\n]*\]|\{[^}\n]*\}|\([^\)\n]*\)/g, ' ');
    for (const line of statements.split(/[;\n]/)) {
      if (/^\s*(?:flowchart|swimlane|graph|subgraph|direction|classDef|class|style|linkStyle|end|click|%%)\b/i.test(line)) continue;
      const edges = line.replace(/--\s+.+?\s+-->/g, '-->');
      for (const part of edges.split(/(?:<?[-=.]{2,}[>ox]?|&)/)) {
        const id = part.trim().match(/^[\w\u0080-\uffff]+(?:-[\w\u0080-\uffff]+)*/)?.[0];
        if (id) ids.add(id);
      }
    }
    const limit = COMPLEXITY_LIMITS[expectedType].maxNodes;
    if (ids.size > limit) errors.push(`${expectedType === 'swimlane' ? 'Swimlane' : 'Flowchart'} has ${ids.size} nodes — maximum is ${limit}. Split the flow into smaller diagrams.`);
    // Subgraph/end balance: every `subgraph` keyword must be closed by a
    // standalone `end` keyword. An imbalance is a HARD error — mermaid throws
    // "Expecting 'SEMI'/'NEWLINE'/'EOF'... got 'X'" when a subgraph is left
    // open (the most common symptom of LLM output truncation mid-subgraph).
    const subgraphCount = (cleanCode.match(/^\s*subgraph\b/gim) || []).length;
    const endCount = (cleanCode.match(/^\s*end\s*$/gim) || []).length;
    if (expectedType === 'swimlane' && !subgraphCount) errors.push('Declare owner lanes with subgraph and end.');
    if (subgraphCount !== endCount) {
      errors.push(
        `Unbalanced subgraph/end: ${subgraphCount} subgraph, ${endCount} end — ` +
        `every subgraph must be closed with end. This usually means the output was truncated.`
      );
    }
    // Truncation heuristic: catch LLM output cut off mid-line by maxTokens.
    // A node ID declared with NO following shape/label or edge on the same
    // line, and which is the LAST non-empty line, is almost always a truncated
    // subgraph/node declaration (e.g. "        Aggregator" with nothing after).
    // We only flag the final non-empty line to avoid false positives on valid
    // bare-ID edges like "A --> B".
    const nonEmptyLines = cleanCode.split('\n').filter(l => l.trim().length > 0);
    const lastLine = nonEmptyLines.length > 0 ? nonEmptyLines[nonEmptyLines.length - 1].trim() : '';
    // A bare identifier (letters/digits/underscore) with no trailing shape,
    // label, edge arrow, or keyword — i.e. not a complete statement.
    const looksTruncated =
      /^\w+$/.test(lastLine) &&                  // single bare token
      !/^(end|subgraph|direction|style|class|classDef|linkStyle|click)\b/i.test(lastLine) && // not a keyword-only line
      subgraphCount !== endCount;                // only treat as truncation when subgraphs are unbalanced
    if (looksTruncated) {
      errors.push(
        `Output appears truncated — last line "${lastLine.substring(0, 40)}" is an incomplete ` +
        `node/subgraph declaration. Complete it or increase the token budget.`
      );
    }
    // Subgraph direction validation (Phase 5). Per official mermaid docs, the
    // subgraph direction is declared on a separate `direction <DIR>` line INSIDE
    // the subgraph body (NOT `subgraph X [DIR]`, which parses `[DIR]` as a
    // label). Only TB/TD/BT/RL/LR are valid. An invalid direction is a HARD
    // error — mermaid.js silently mis-renders or throws; auto-fix cannot guess
    // the intended layout, so the LLM must fix it.
    const VALID_SUBGRAPH_DIRS = ['tb', 'td', 'bt', 'rl', 'lr'];
    const directionMatches = [...cleanCode.matchAll(/^\s*direction\s+(\S+)\s*$/gim)];
    for (const m of directionMatches) {
      const dir = m[1].trim().toLowerCase();
      if (dir && !VALID_SUBGRAPH_DIRS.includes(dir)) {
        errors.push(`Invalid subgraph direction "${m[1]}" — use one of TB, TD, BT, RL, LR`);
      }
    }
  }

  // Sequence diagram validation
  if (expectedType === 'sequence') {
    if (!cleanCode.toLowerCase().includes('sequencediagram')) {
      errors.push('Sequence diagram must start with: sequenceDiagram');
    }
  }

  // C4 diagram validation (Phase 5). sanitize.ts fixC4CamelCase auto-fixes the
  // known camelCase variants BEFORE this validator runs, so a surviving match
  // means an unknown/new variant — a HARD error the LLM must correct.
  const c4Types: MermaidDiagramType[] = [
    'c4-context', 'c4-container', 'c4-component', 'c4-dynamic', 'c4-deployment',
  ];
  if (c4Types.includes(expectedType)) {
    // Catch any remaining camelCase boundary/ext declarations not covered by fixC4CamelCase.
    const residualCamel = cleanCode.match(
      /\b(?:System|Container|Component|Person|Enterprise|Deployment)[A-Z][a-zA-Z]*(?:Ext|Boundary|Db|Queue)\b/g
    );
    if (residualCamel) {
      errors.push(`C4 uses camelCase keyword(s) not auto-corrected: ${[...new Set(residualCamel)].slice(0, 3).join(', ')} — use the underscore form (e.g. System_Ext, Container_Boundary)`);
    }
  }

  // Architecture-beta validation (strict parser — catch issues before client)
  if (expectedType === 'architecture') {
    // Labels must contain only [\w ] — flag dots, apostrophes, etc.
    const badLabels = cleanCode.match(/\[([^\]]*[^\w \]][^\]]*)\]/g);
    if (badLabels) {
      errors.push(`Architecture labels contain invalid characters: ${badLabels.slice(0, 3).join(', ')} — only letters, numbers, underscores, and spaces allowed`);
    }
    // Edges: `--` (undirected) is always valid for ungrouped nodes.
    // `-->` (arrow) is valid ONLY with ports (e.g. `db:R --> L:server`).
    // A bare `-->` without ports is invalid in architecture-beta.
    const bareArrowEdges = cleanCode.match(/^\s*\w+:\w+\s+-->\s+\w+:\w+\s*$/gm);
    // Match `-->` lines that do NOT contain a port (`:`) on both sides
    const noPortArrow = cleanCode.match(/^\s*\w+\s+-->\s+\w+\s*$/gm);
    if (noPortArrow && noPortArrow.length > 0) {
      errors.push(`Architecture bare --> edges without ports are invalid: ${noPortArrow.slice(0, 2).join(', ')} — use "--" (undirected) for ungrouped nodes, or "id:Dir --> Dir:id" with ports for grouped edges`);
    }
    void bareArrowEdges; // ported --> edges are valid; retained for future lint
    // Icon names: mermaid.js only accepts these five
    const VALID_ARCH_ICONS = ['cloud', 'database', 'disk', 'internet', 'server'];
    const iconMatches = [...cleanCode.matchAll(/\bservice\b[^\n]*\(([^)]+)\)/g)];
    const badIcons = iconMatches
      .map(m => m[1].trim().toLowerCase())
      .filter(icon => !VALID_ARCH_ICONS.includes(icon));
    if (badIcons.length > 0) {
      errors.push(
        `Architecture uses invalid icon(s): ${[...new Set(badIcons)].join(', ')} — only cloud, database, disk, internet, server are valid`
      );
    }
    // IDs with dots break the architecture-beta parser
    const dotIdMatch = cleanCode.match(/\b(?:service|group|junction)\s+([a-zA-Z0-9_-]*\.[a-zA-Z0-9._-]+)/);
    if (dotIdMatch) {
      errors.push(`Architecture ID "${dotIdMatch[1]}" contains a dot — use underscores instead (e.g. orchestrator_api)`);
    }
    // Max services: aligned with templates.ts COMPLEXITY_LIMITS.architecture.maxNodes (20).
    // architecture-beta is PREFERRED over C4 for nested boundaries (C4 is maintenance mode).
    const serviceCount = (cleanCode.match(/^\s*service\s+/gm) || []).length;
    if (serviceCount > COMPLEXITY_LIMITS.architecture.maxNodes) {
      errors.push(`Architecture diagram has ${serviceCount} services — maximum is 20. Split into multiple diagrams or simplify the group structure`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    suggestions: suggestions.length > 0 ? suggestions : undefined,
  };
}

/**
 * Extract diagram type from Mermaid code
 */
export function detectDiagramType(code: string): MermaidDiagramType | null {
  return sourceType(code);
}
