/**
 * Markdown Builder - Generate Markdown documents
 *
 * Handles Markdown document generation with:
 * - Title as heading
 * - Content pass-through (already markdown)
 * - Metadata at the end (organization, title, author)
 *
 * Note: MD format does not support headers/footers or logos.
 * Branding info is placed as metadata at the end of the document.
 */

import { type BrandingConfig } from './branding';
import { type DisclaimerConfig } from '../disclaimer';

// ============ Types ============

export interface MdOptions {
  title: string;
  content: string;
  branding: BrandingConfig;
  disclaimerConfig?: DisclaimerConfig | null;
  metadata?: {
    author?: string;
    date?: string;
  };
}

export interface MdResult {
  buffer: Buffer;
  fileSize: number;
}

// ============ MD Builder ============

// Preserve authored headings and fenced examples while closing outline gaps.
export function normalizeMarkdown(title: string, content: string) {
  const source = content.replace(/^\uFEFF/, '');
  const first = /^(?:[ \t]*\r?\n)* {0,3}#[ \t]+([^\r\n]+)(?:\r?\n|$)/.exec(source);
  const heading = first?.[1].replace(/[ \t]+#+[ \t]*$/, '').trim() || title.trim();
  const body = first ? source.slice(first[0].length).replace(/^(?:[ \t]*\r?\n)+/, '') : source;
  let fence = '',
    leading = true;
  const stack: number[] = [];
  const out: string[] = [];
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  for (const line of body.split(/\r?\n/)) {
    if (fence) {
      if (new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(line)) fence = '';
      out.push(line);
      continue;
    }
    const mark = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
    if (mark) fence = mark[1];
    const m = /^( {0,3})(#{1,6})([ \t]+)(\S.*)$/.exec(line);
    if (!m) {
      if (leading && !line.trim()) continue;
      leading = false;
      out.push(line);
      continue;
    }
    if (leading && m[2] === '#' && m[4].trim().toLowerCase() === heading.toLowerCase()) continue;
    leading = false;
    // Preserve sibling depth after closing a gap (H1,H3,H4,H3 -> H1,H2,H3,H2).
    while (stack.length && stack[stack.length - 1] >= m[2].length) stack.pop();
    stack.push(m[2].length);
    out.push(m[1] + '#'.repeat(Math.min(6, 1 + stack.length)) + m[3] + m[4]);
  }
  return '# ' + heading + newline + newline + out.join(newline);
}

export async function generateMd(options: MdOptions): Promise<MdResult> {
  const { title, content, branding, disclaimerConfig, metadata } = options;
  const lines: string[] = [];

  // A file label may differ from the document's authored heading.
  lines.push(normalizeMarkdown(title, content));

  // Add metadata section at the end if branding is enabled
  if (branding.enabled) {
    const metadataLines: string[] = [];

    // Organization name
    if (branding.organizationName) {
      metadataLines.push(`**Organization:** ${branding.organizationName}`);
    }

    // Document title
    metadataLines.push(`**Document:** ${title}`);

    // Author/Publisher
    if (metadata?.author) {
      metadataLines.push(`**Author:** ${metadata.author}`);
    }

    // Date
    if (metadata?.date) {
      metadataLines.push(`**Date:** ${metadata.date}`);
    }

    // Add metadata section if we have any
    if (metadataLines.length > 0) {
      lines.push('');
      lines.push('---');
      lines.push('');
      lines.push('*Document Information:*');
      lines.push('');
      for (const line of metadataLines) {
        lines.push(line);
      }
    }
  }

  // Add AI disclaimer if enabled
  if (disclaimerConfig?.enabled) {
    lines.push('');
    lines.push('---');
    lines.push('');
    lines.push(`*${disclaimerConfig.fullText}*`);
  }

  // Ensure file ends with newline
  const text = lines.join('\n') + '\n';
  const buffer = Buffer.from(text, 'utf-8');

  return {
    buffer,
    fileSize: buffer.length,
  };
}

// ============ Convenience Class ============

export class MdBuilder {
  private options: MdOptions;

  constructor(options: MdOptions) {
    this.options = options;
  }

  async generate(): Promise<MdResult> {
    return generateMd(this.options);
  }
}
