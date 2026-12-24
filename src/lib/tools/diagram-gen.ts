import { diagramTypes, diagramGuide, directions } from '../diagram-gen/catalog';
import { inReviewTurn } from '../artifact-review/turn';
/**
 * Diagram Generation Tool Definition
 *
 * Generates Mermaid diagrams via LLM for deterministic, high-quality output.
 * Uses the system default LLM configuration.
 */

import type { ToolDefinition, ValidationResult } from '../tools';
import { numInRange } from '../tools';
import { getToolConfig } from '../db/compat/tool-config';
import { generateMermaidDiagram, getDiagramGenConfig, DIAGRAM_GEN_DEFAULTS } from '../diagram-gen/generator';
import { DIAGRAM_TEMPLATES } from '../diagram-gen/templates';
import type { DiagramGenToolArgs, DiagramGenResponse, MermaidDiagramType } from '@/types/diagram-gen';

// ===== Configuration Schema for Admin UI =====

const diagramGenConfigSchema = {
  type: 'object',
  properties: {
    temperature: {
      type: 'number',
      title: 'Temperature',
      description: 'Lower = more deterministic (0.0 - 1.0)',
      minimum: 0,
      maximum: 1,
      default: 0.3,
    },
    maxTokens: {
      type: 'number',
      title: 'Max Tokens',
      description: 'Maximum tokens for generated diagram',
      minimum: 500,
      maximum: 4000,
      default: 1500,
    },
    validateSyntax: {
      type: 'boolean',
      title: 'Validate Syntax',
      description: 'Validate Mermaid syntax before returning',
      default: true,
    },
    maxRetries: {
      type: 'number',
      title: 'Max Retries',
      description: 'Retry attempts on validation failure',
      minimum: 0,
      maximum: 5,
      default: 2,
    },
    debugMode: {
      type: 'boolean',
      title: 'Debug Mode',
      description: 'Enable detailed logging',
      default: false,
    },
  },
};

// ===== Validation =====

function validateConfig(config: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  if (config.temperature !== undefined) {
    if (!numInRange(config.temperature, 0, 1)) {
      errors.push('Temperature must be between 0 and 1');
    }
  }

  if (config.maxTokens !== undefined) {
    if (!numInRange(config.maxTokens, 500, 4000)) {
      errors.push('Max tokens must be between 500 and 4000');
    }
  }

  if (config.maxRetries !== undefined) {
    if (!numInRange(config.maxRetries, 0, 5)) {
      errors.push('Max retries must be between 0 and 5');
    }
  }

  // Validate promptTemplates if present
  if (config.promptTemplates !== undefined) {
    const pt = config.promptTemplates as Record<string, unknown>;
    if (typeof pt !== 'object' || pt === null || Array.isArray(pt)) {
      errors.push('promptTemplates must be an object mapping diagram types to prompt strings');
    } else {
      const validDiagramTypes: string[] = diagramTypes;
      for (const key of Object.keys(pt)) {
        if (!validDiagramTypes.includes(key)) {
          errors.push(`promptTemplates: unknown diagram type "${key}"`);
        } else if (typeof pt[key] !== 'string') {
          errors.push(`promptTemplates.${key} must be a string`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

// ===== Check if Enabled =====

export async function isDiagramGenEnabled(): Promise<boolean> {
  const config = await getToolConfig('diagram_gen');
  return config?.isEnabled ?? false;
}

// ===== Tool Execution =====

async function executeDiagramGen(args: DiagramGenToolArgs): Promise<string> {
  const startTime = Date.now();
  const config = await getDiagramGenConfig();

  // Validate diagram type
  const validTypes = Object.keys(DIAGRAM_TEMPLATES) as MermaidDiagramType[];
  if (args.direction && (!['flowchart', 'swimlane'].includes(args.diagram_type) || !directions.includes(args.direction))) {
    return JSON.stringify({ success: false, error: { code: 'INVALID_DIRECTION', message: 'Use TD, LR, BT or RL only for flowcharts and swimlanes.' } });
  }
  if (!validTypes.includes(args.diagram_type)) {
    const response: DiagramGenResponse = {
      success: false,
      error: {
        code: 'INVALID_TYPE',
        message: `Invalid diagram type: ${args.diagram_type}`,
        details: `Valid types: ${validTypes.join(', ')}`,
      },
    };
    return JSON.stringify(response);
  }

  // Check if description provided
  if (!args.description || args.description.trim().length === 0) {
    const response: DiagramGenResponse = {
      success: false,
      error: {
        code: 'MISSING_DESCRIPTION',
        message: 'Description is required to generate a diagram',
      },
    };
    return JSON.stringify(response);
  }

  console.log(
    `[DiagramGen] Generating ${args.diagram_type} diagram: "${args.description.substring(0, 50)}..."`
  );

  // Generate the diagram
  const result = await generateMermaidDiagram(
    args.diagram_type,
    args.description,
    args.direction,
    args.title
  );

  const processingTimeMs = Date.now() - startTime;

  if (!result.success || !result.code) {
    const response: DiagramGenResponse = {
      success: false,
      message: result.error?.message ||
        'Diagram generation failed. FALLBACK INSTRUCTIONS (follow in order): ' +
        '(1) Call html_gen with a ```mermaid code block containing the diagram — ' +
        'it renders client-side and bypasses the server-side parser issue. ' +
        '(2) If html_gen also fails, output the diagram as ASCII art or a ' +
        'structured text outline directly in your response. ' +
        'Do NOT call image_gen as a substitute for a diagram.',
      error: result.error,
    };
    return JSON.stringify(response);
  }

  const {reviewDiagram}=await import('../artifact-review/media');
  const {candidate,review}=await reviewDiagram(result.code,args.description,result.model);
  // Success - return with diagramHint for frontend rendering
  const response: DiagramGenResponse = {
    success: true,
    review,digest:review.digest,
    message: !review.passed?"Draft diagram. Report remaining review issues.":`Generated ${args.diagram_type} diagram successfully`,
    diagramHint: {
      code: candidate.buffer.toString(),
      direction: args.direction,
      type: args.diagram_type,
      title: review.passed?args.title:"Draft · "+(args.title||"Diagram"),
    },
    metadata: {
      model: result.model??'system-default', // Model is determined at runtime
      diagramType: args.diagram_type,
      processingTimeMs,
      retryCount: result.retryCount ?? 0,
    },
  };

  console.log(`[DiagramGen] Completed in ${processingTimeMs}ms`);

  return JSON.stringify(response);
}

// ===== Tool Definition =====

export const diagramGenTool: ToolDefinition = {
  name: 'diagram_gen',
  displayName: 'Diagram Generator',
  description:
    'Generate interactive Mermaid diagrams. Types include ' + diagramTypes.join(', '),
  category: 'autonomous',

  definition: {
    type: 'function',
    function: {
      name: 'diagram_gen',
      description: 'Generate an interactive Mermaid diagram. Preserve an explicit type. Choose by purpose otherwise. Use chart_gen for numerical charts and image_gen for illustrations.\n' + diagramGuide,
      parameters: {
        type: 'object',
        properties: {
          diagram_type: {
            type: 'string',
            enum: diagramTypes,
            description: 'Select one Mermaid type.\n' + diagramGuide,
          },
          description: {
            type: 'string',
            description:
              'Detailed description of what the diagram should show. Include key elements, relationships, and any specific labels needed.',
          },
          direction: {
            type: 'string',
            enum: directions,
            description:
              'Only for flowcharts and swimlanes when the user requests a direction. TD (top-down), LR (left-right), BT (bottom-top), RL (right-left). Otherwise let the viewer adapt.',
          },
          title: {
            type: 'string',
            description: 'Optional title for the diagram',
          },
        },
        required: ['diagram_type', 'description'],
      },
    },
  },

  execute: async (args: DiagramGenToolArgs): Promise<string> => inReviewTurn(async () => {
    return executeDiagramGen(args);
  }),

  validateConfig,

  defaultConfig: DIAGRAM_GEN_DEFAULTS as unknown as Record<string, unknown>,

  configSchema: diagramGenConfigSchema,
};
