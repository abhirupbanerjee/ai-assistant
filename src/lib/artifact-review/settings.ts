import { z } from 'zod';

export const formats = ['pptx', 'xlsx', 'docx', 'pdf', 'md', 'html', 'image', 'diagram', 'chart'] as const;
export type Format = (typeof formats)[number];
export const formatNames: Record<Format, string> = {
  pptx: 'PowerPoint',
  xlsx: 'Excel',
  docx: 'Word',
  pdf: 'PDF',
  md: 'Markdown',
  html: 'HTML',
  image: 'Images',
  diagram: 'Mermaid diagrams',
  chart: 'Interactive charts',
};
export const policySchema = z
  .object({
    enabled: z.boolean().default(true),
    autoCorrect: z.boolean().default(true),
    backupPinned: z.boolean().default(false),
    crossFile: z.boolean().default(true),
    cycles: z.number().int().min(0).max(2).default(2),
    imageRetries: z.number().int().min(0).max(1).default(1),
    // Empty keeps the author selected for this request.
    pptxAuthor: z.string().max(256).refine((s) => s === s.trim()).default(''),
    reviewers: z
      .partialRecord(
        z.enum(formats),
        z
          .string()
          .max(256)
          .refine((s) => s === s.trim()),
      )
      .default({}),
  })
  .strict();
export type Policy = z.infer<typeof policySchema>;
export interface Summary {
  disposition?: import('@/types/pptx-gen').PresentationDisposition;
  reviewedPages?:number;
  pages?:number;
  hints?:number;
  rejected?:number;
  renderer?: {queueMs:number; submissions:number; failure?:string};
  verificationFailure?:string;
  at: string;
  format: Format;
  author?: string;
  editor?: string;
  requestedAuthor?: string;
  requestedReviewer?: string;
  digest?: string;
  image?: { generationId?:string; firstRule?:string; generationStatus?:'first pass'|'recovered'|'failed'|'review retry'; generationMs?:number; retryTokens?:number; retryEstimateUsd?:number; textChecked?:boolean; dimensions:string; resolution?:string; requestedModel?:string; modelVersion?:string;
    style?:string; attempts:number; provider?:string; svgAuthor?:string; svgEstimateUsd?:number; svgTokens?:number; inputEstimateUsd?:number; additionalCost?:string; outputEstimateUsd?:number; tokens?:number };
  reviewer?: string;
  passed: boolean;
  calls: number;
  tokens: number;
  durationMs: number;
  edits: number;
  minorCount?: number;
  correctedCount?: number;
  unresolvedCount?: number;
  checks: number;
  peers: number;
  backup?: string;
  costCeiling?: number;
}
