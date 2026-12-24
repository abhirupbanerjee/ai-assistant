/**
 * Site Generator Tool Definition
 *
 * Generates multi-page themed websites from user requirements.
 * Features:
 * - 10 purpose-based themes (portfolio, product, company, blog, docs, dashboard, store, event, nonprofit, education)
 * - 15 page type templates (landing, article, dashboard, data-table, chart, form, list-grid, detail,
 *   diagram, playbook, timeline, faq, comparison, settings, gallery)
 * - Auto-selection of theme based on keyword matching
 * - LLM fallback for page types not available in the selected theme
 * - Context-aware sample data generation
 * - Multi-page assembly with navigation, footer, and cross-links
 * - Zip packaging for download
 * - DTCG design tokens compiled to CSS via Style Dictionary v4
 * - Dark mode CSS overrides (toggle UI deferred to v2)
 *
 * This tool is distinct from html_gen:
 * - html_gen -> single-page LLM-authored HTML artifacts (dashboards, books, reports)
 * - site_gen -> multi-page themed website generation with pre-built templates
 */

import type { ToolDefinition, ValidationResult } from '../tools';
import { numInRange } from '../tools';
import { getToolConfig, TOOL_DEFAULTS } from '../db/compat/tool-config';
import { getRequestContext } from '../request-context';
import {
  getThreadContext,
  addThreadOutput,
  addWorkspaceOutput,
} from '@/lib/db/compat';

// ============ Types ============

/** All 10 supported theme IDs */
export type ThemeId =
  | 'portfolio'
  | 'product'
  | 'company'
  | 'blog'
  | 'documentation'
  | 'dashboard'
  | 'store'
  | 'event'
  | 'nonprofit'
  | 'education';

/** All 15 supported page type IDs */
export type PageTypeId =
  | 'landing'
  | 'article'
  | 'dashboard'
  | 'data-table'
  | 'chart'
  | 'form'
  | 'list-grid'
  | 'detail'
  | 'diagram'
  | 'playbook'
  | 'timeline'
  | 'faq'
  | 'comparison'
  | 'settings'
  | 'gallery';

export interface SiteGenConfig {
  enabled: boolean;
  /** "auto" lets the LLM pick the theme via the theme argument / keyword detection;
   *  a concrete ThemeId is used as the low-confidence fallback. */
  defaultTheme: ThemeId | 'auto';
  maxPagesPerSite: number;
  maxRetriesFallback: number;
  imagePlaceholderService: string;
  outputFormat: 'zip' | 'folder';
  includeReadme: boolean;
  includeSourceMaps: boolean;
  responsiveBreakpoints: number[];
  fontProvider: 'google-cdn';
  fontDisplayStrategy: 'swap';
  /** Flattened dark-mode behavior. Internally mapped to {cssOverrides, toggleUi}. */
  darkMode: 'off' | 'css-only' | 'css-with-toggle';
}

/** Internal representation derived from the darkMode enum. */
export interface DarkModeSettings {
  cssOverrides: boolean;
  toggleUi: boolean;
}

export interface SiteGenArgs {
  /** The user's requirement description (used for theme selection and page planning) */
  requirement: string;
  /** Optional explicit theme override (bypasses auto-detection) */
  theme?: ThemeId;
  /** Optional explicit page types to generate (bypasses planner) */
  pages?: string[];
  /** Site name for the generated website */
  page_content?: { title: string; paragraphs: string[] }[];
  site_name?: string;
}

// ============ Config Schema ============

const siteGenConfigSchema = {
  type: 'object',
  properties: {
    defaultTheme: {
      type: 'string',
      title: 'Default Theme',
      description: 'Theme to use when auto-detection has low confidence. "auto" lets the LLM choose via the theme argument and keyword detection.',
      enum: [
        'auto', 'portfolio', 'product', 'company', 'blog', 'documentation',
        'dashboard', 'store', 'event', 'nonprofit', 'education',
      ],
      default: 'auto',
    },
    maxPagesPerSite: {
      type: 'number',
      title: 'Max Pages Per Site',
      description: 'Maximum number of pages to generate per website',
      minimum: 1,
      maximum: 20,
      default: 10,
    },
    maxRetriesFallback: {
      type: 'number',
      title: 'Max LLM Fallback Retries',
      description: 'Maximum retries when LLM-generated fallback HTML fails validation',
      minimum: 0,
      maximum: 5,
      default: 2,
    },
    outputFormat: {
      type: 'string',
      title: 'Output Format',
      description: 'Output format for generated website',
      enum: ['zip', 'folder'],
      default: 'zip',
    },
    includeReadme: {
      type: 'boolean',
      title: 'Include README',
      description: 'Generate a README.md with project summary',
      default: true,
    },
    darkMode: {
      type: 'string',
      title: 'Dark Mode',
      description: 'Dark mode behavior: "off" disables dark styles, "css-only" generates dark CSS overrides, "css-with-toggle" adds a dark/light toggle UI.',
      enum: ['off', 'css-only', 'css-with-toggle'],
      default: 'css-only',
    },
  },
};

// ============ Validation ============

function validateSiteGenConfig(config: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  const validThemes = [
    'auto', 'portfolio', 'product', 'company', 'blog', 'documentation',
    'dashboard', 'store', 'event', 'nonprofit', 'education',
  ];

  if (config.defaultTheme && !validThemes.includes(config.defaultTheme as string)) {
    errors.push(`defaultTheme must be one of: ${validThemes.join(', ')}`);
  }

  // Accept the legacy nested-object shape {cssOverrides, toggleUi} for backward compat,
  // but the canonical form is now the enum string.
  const validDarkModes = ['off', 'css-only', 'css-with-toggle'];
  if (config.darkMode !== undefined) {
    if (typeof config.darkMode === 'string') {
      if (!validDarkModes.includes(config.darkMode)) {
        errors.push(`darkMode must be one of: ${validDarkModes.join(', ')}`);
      }
    } else if (typeof config.darkMode === 'object' && config.darkMode !== null) {
      const dm = config.darkMode as Record<string, unknown>;
      if (typeof dm.cssOverrides !== 'boolean') {
        errors.push('darkMode.cssOverrides must be a boolean');
      }
      if (typeof dm.toggleUi !== 'boolean') {
        errors.push('darkMode.toggleUi must be a boolean');
      }
    } else {
      errors.push('darkMode must be a string enum or an object with cssOverrides and toggleUi');
    }
  }

  if (config.maxPagesPerSite !== undefined) {
    if (!numInRange(config.maxPagesPerSite, 1, 20)) {
      errors.push('maxPagesPerSite must be between 1 and 20');
    }
  }

  if (config.maxRetriesFallback !== undefined) {
    if (!numInRange(config.maxRetriesFallback, 0, 5)) {
      errors.push('maxRetriesFallback must be between 0 and 5');
    }
  }

  if (config.outputFormat && !['zip', 'folder'].includes(config.outputFormat as string)) {
    errors.push('outputFormat must be "zip" or "folder"');
  }

  return { valid: errors.length === 0, errors };
}

// ============ Tool Definition ============

export const siteGenTool: ToolDefinition = {
  name: 'site_gen',
  displayName: 'Website Generator',
  description:
    'Generate multi-page themed websites from user requirements. Auto-selects a theme (portfolio, product, company, blog, documentation, dashboard, store, event, nonprofit, education) and generates themed pages with navigation, footer, and sample content. Outputs a downloadable zip file.',

  category: 'autonomous',

  definition: {
    type: 'function' as const,
    function: {
      name: 'site_gen',
      description: [
        'Generate a complete multi-page themed website based on user requirements.',
        '',
        'Use this tool when the user asks to:',
        '- Create a website, site, or web presence',
        '- Build a portfolio, company site, blog, or landing page',
        '- Generate a documentation site, dashboard, or storefront',
        '- Make an event page, nonprofit site, or educational platform',
        '',
        'Do NOT use for single HTML pages (use html_gen instead).',
        'Do NOT use for PDF or Word documents (use doc_gen instead).',
        '',
        'HOW IT WORKS:',
        '1. Auto-detects the best theme from 10 options based on keywords in the requirement',
        '2. Plans which page types are needed (landing, gallery, form, etc.)',
        '3. Generates each page using pre-built themed templates or LLM fallback',
        '4. Assembles pages with shared navigation, footer, and cross-links',
        '5. Packages everything into a downloadable zip file',
        '',
        'AVAILABLE THEMES:',
        '- portfolio: Personal/creative showcase (photographers, designers, developers)',
        '- product: SaaS/product marketing landing pages',
        '- company: Corporate/business presence sites',
        '- blog: Content publishing and article sites',
        '- documentation: Technical docs, API references, knowledge bases',
        '- dashboard: Data analytics and admin interfaces',
        '- store: E-commerce product listings and catalogs',
        '- event: Conference, meetup, and workshop sites',
        '- nonprofit: NGO, charity, and foundation sites',
        '- education: Course, LMS, and training platforms',
        '',
        'The generated website will include shared navigation, footer, themed CSS (with dark mode support),',
        'Google Fonts, and a README.md. Each page is a self-contained HTML file with proper semantic structure.',
        '',
        'IMPORTANT: After calling site_gen, do NOT call it again unless the user explicitly requests another website.',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          requirement: {
            type: 'string',
            description: 'The user\'s full requirement description. Used to auto-detect the best theme and plan which pages to generate. Include all relevant context the user provided about their desired website.',
          },
          theme: {
            type: 'string',
            enum: [
              'portfolio', 'product', 'company', 'blog', 'documentation',
              'dashboard', 'store', 'event', 'nonprofit', 'education',
            ],
            description: 'Optional: Explicitly specify a theme to override auto-detection. Only use if the user explicitly names a theme type.',
          },
          pages: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional: Explicit list of page types to generate. Only use if the user explicitly lists specific pages they want.',
          },
          page_content: {
            type: 'array',
            description: 'Write final page copy in pages order. Use supplied facts, numbers and steps exactly. For FAQ use paragraphs beginning with a question followed by the answer. No instructions, markup or invented examples.',
            items: {type:'object', properties: {title:{type:'string'}, paragraphs:{type:'array',items:{type:'string'}}}, required:['title','paragraphs']},
          },
          site_name: {
            type: 'string',
            description: 'Optional: The website/project name. If not provided, derived from the requirement.',
          },
        },
        required: ['requirement'],
      },
    },
  },

  validateConfig: validateSiteGenConfig,

  defaultConfig: {
    defaultTheme: 'company',
    maxPagesPerSite: 10,
    maxRetriesFallback: 2,
    imagePlaceholderService: 'https://placehold.co',
    outputFormat: 'zip',
    includeReadme: true,
    includeSourceMaps: false,
    responsiveBreakpoints: [768, 1024],
    fontProvider: 'google-cdn',
    fontDisplayStrategy: 'swap',
    darkMode: {
      cssOverrides: true,
      toggleUi: false,
    },
  },

  configSchema: siteGenConfigSchema,

  execute: async (args: SiteGenArgs): Promise<string> => {
    try {
      const context = getRequestContext();
      const { threadId } = context;

      if (!threadId) {
        return JSON.stringify({
          error: 'Website generation requires an active chat thread',
          errorCode: 'NO_CONTEXT',
        });
      }

      console.log(`[SiteGen] Starting website generation for thread ${threadId}: "${args.requirement?.slice(0, 80)}..."`);

      // Get tool configuration
      const toolConfig = await getToolConfig('site_gen');
      const config = (toolConfig?.config || {}) as Record<string, unknown>;

      if (!toolConfig?.isEnabled) {
        return JSON.stringify({
          error: 'Website generation is currently disabled',
          errorCode: 'TOOL_DISABLED',
        });
      }

      // Normalize darkMode: accept the new enum string or the legacy object shape.
      const rawDarkMode = config.darkMode as unknown;
      let darkMode: SiteGenConfig['darkMode'];
      if (typeof rawDarkMode === 'string') {
        darkMode = rawDarkMode as SiteGenConfig['darkMode'];
      } else if (rawDarkMode && typeof rawDarkMode === 'object') {
        // Legacy {cssOverrides, toggleUi} → map to the closest enum.
        const legacy = rawDarkMode as { cssOverrides?: boolean; toggleUi?: boolean };
        darkMode = !legacy.cssOverrides
          ? 'off'
          : legacy.toggleUi
            ? 'css-with-toggle'
            : 'css-only';
      } else {
        darkMode = 'css-only';
      }

      const siteGenConfig: SiteGenConfig = {
        enabled: toolConfig?.isEnabled ?? true,
        defaultTheme: (config.defaultTheme as SiteGenConfig['defaultTheme']) || 'auto',
        maxPagesPerSite: (config.maxPagesPerSite as number) || 10,
        maxRetriesFallback: (config.maxRetriesFallback as number) || 2,
        imagePlaceholderService: (config.imagePlaceholderService as string) || 'https://placehold.co',
        outputFormat: (config.outputFormat as 'zip' | 'folder') || 'zip',
        includeReadme: (config.includeReadme as boolean) ?? true,
        includeSourceMaps: (config.includeSourceMaps as boolean) ?? false,
        responsiveBreakpoints: (config.responsiveBreakpoints as number[]) || [768, 1024],
        fontProvider: (config.fontProvider as 'google-cdn') || 'google-cdn',
        fontDisplayStrategy: (config.fontDisplayStrategy as 'swap') || 'swap',
        darkMode,
      };

      // Validate thread context
      const threadContext = await getThreadContext(threadId);
      if (!threadContext.exists) {
        return JSON.stringify({
          error: 'Thread not found - cannot save generated website',
          errorCode: 'THREAD_NOT_FOUND',
        });
      }

      // Run the full site generation pipeline
      const { runPipeline } = await import('../site-gen/pipeline/orchestrator');
      console.log(`[SiteGen] Running pipeline: theme=${args.theme || 'auto'}, pages=${args.pages?.length || 'auto'}`);

      const result = await runPipeline({
        requirement: args.requirement,
        pageContent: args.page_content,
        explicitTheme: args.theme,
        explicitPages: args.pages,
        siteName: args.site_name,
        config: siteGenConfig,
      });

      console.log(`[SiteGen] Pipeline complete: ${result.pageCount} pages, theme=${result.themeId}, fallbacks=${result.fallbackCount}, zip=${result.zipBuffer.length} bytes`);

      // Save zip to disk
      const outputDir = (await import('../docgen/branding')).getOutputDirectory();
      const zipFilename = (await import('../site-gen/packager/zip')).getZipFilename(result.projectName);
      const { writeFileSync } = await import('fs');
      const { join } = await import('path');
      // A later export of the same site must not replace an earlier receipt.
      const filepath = join(outputDir, (await import('node:crypto')).randomUUID() + '-' + zipFilename);
      writeFileSync(filepath, result.zipBuffer, {flag:'wx'});

      console.log(`[SiteGen] Zip saved to disk: ${zipFilename} (${(result.zipBuffer.length / 1024).toFixed(1)} KB)`);

      // Save to thread/workspace output
      const generationConfig = JSON.stringify({
        theme: result.themeId,
        themeName: result.themeName,
        pages: result.pages,
        fallbackCount: result.fallbackCount,
      });

      let docId: number;
      let downloadUrlPrefix: string;

      if (threadContext.isWorkspace) {
        const wsResult = await addWorkspaceOutput(
          threadContext.workspaceId!,
          threadContext.sessionId!,
          threadContext.actualThreadId ?? null,
          zipFilename,
          filepath,
          'zip',
          result.zipBuffer.length,
          generationConfig,
          null
        );
        docId = wsResult.id;
        downloadUrlPrefix = '/api/workspace-documents';
      } else {
        const outputResult = await addThreadOutput(
          threadId,
          null,
          zipFilename,
          filepath,
          'zip',
          result.zipBuffer.length,
          generationConfig,
          null
        );
        docId = outputResult.id;
        downloadUrlPrefix = '/api/documents';
      }

      console.log(`[SiteGen] Output saved to DB: id=${docId}, fileType=zip, url=${downloadUrlPrefix}/${docId}/download`);

      const fileSizeMB = result.zipBuffer.length / (1024 * 1024);
      const themeDisplayName = result.themeName;
      const fileSizeFormatted = fileSizeMB >= 1
        ? `${fileSizeMB.toFixed(2)} MB`
        : `${(result.zipBuffer.length / 1024).toFixed(1)} KB`;
      const downloadUrl = `${downloadUrlPrefix}/${docId}/download`;

      return JSON.stringify({
        success: true,
        message: `Website generated successfully using the ${themeDisplayName} theme with ${result.pageCount} pages. Do NOT call site_gen again unless the user explicitly requests another website.`,
        // `document` key mirrors doc_gen's return shape so openai.ts processToolResult
        // fires the onArtifact('document') streaming callback for real-time UI display.
        // Without this, the zip only appears after a page refresh fetches threadOutputs.
        document: {
          id: docId,
          filename: zipFilename,
          fileType: 'zip',
          fileSize: result.zipBuffer.length,
          fileSizeFormatted,
          downloadUrl,
        },
        website: {
          id: docId,
          filename: zipFilename,
          fileSize: result.zipBuffer.length,
          fileSizeFormatted,
          downloadUrl,
          theme: result.themeId,
          themeName: themeDisplayName,
          pages: result.pages,
          pageCount: result.pageCount,
          fallbackCount: result.fallbackCount,
        },
      });
    } catch (error) {
      console.error('[SiteGen] Generation error:', error);
      return JSON.stringify({
        error: error instanceof Error ? error.message : 'Unknown error during website generation',
        errorCode: 'GENERATION_ERROR',
      });
    }
  },
};

// ============ Convenience Functions ============

export async function getSiteGenConfig(): Promise<SiteGenConfig> {
  const toolConfig = await getToolConfig('site_gen');
  const config = (toolConfig?.config || {}) as Record<string, unknown>;

  return {
    enabled: toolConfig?.isEnabled ?? true,
    defaultTheme: (config.defaultTheme as ThemeId) || 'company',
    maxPagesPerSite: (config.maxPagesPerSite as number) || 10,
    maxRetriesFallback: (config.maxRetriesFallback as number) || 2,
    imagePlaceholderService: (config.imagePlaceholderService as string) || 'https://placehold.co',
    outputFormat: (config.outputFormat as 'zip' | 'folder') || 'zip',
    includeReadme: (config.includeReadme as boolean) ?? true,
    includeSourceMaps: (config.includeSourceMaps as boolean) ?? false,
    responsiveBreakpoints: (config.responsiveBreakpoints as number[]) || [768, 1024],
    fontProvider: (config.fontProvider as 'google-cdn') || 'google-cdn',
    fontDisplayStrategy: (config.fontDisplayStrategy as 'swap') || 'swap',
    darkMode: (config.darkMode as SiteGenConfig['darkMode']) || {
      cssOverrides: true,
      toggleUi: false,
    },
  };
}

export async function isSiteGenEnabled(): Promise<boolean> {
  const toolConfig = await getToolConfig('site_gen');
  return toolConfig?.isEnabled ?? true;
}
