export type CanvasMode = 'normal' | 'canvas' | 'browser';

export interface ArtifactCanvasItem {
  presentation?:import('../lib/pptxgen/selection').DeckLabel;
  review?: {id:string;version:number};
  source?: { kind: 'upload' | 'output'; id: string };
  format?: string;
  artifactId: string;
  artifactType: 'html' | 'docx' | 'md' | 'pdf' | 'pptx' | 'xlsx' | 'image' | 'diagram' | 'chart' | 'podcast' | 'zip' | 'unsupported';
  title: string;
  downloadUrl: string;
  // For Drive-embedded artifacts:
  embedUrl?: string;
  driveFileId?: string;
  // For Mermaid diagrams (source of truth = DiagramHint source):
  mermaidCode?: string;
  diagramDirection?: import('./diagram-gen').FlowDirection;
  // For charts (synthetic artifactId from MessageVisualization):
  chartData?: Record<string, unknown>[];
  chartType?: string;
  // For ZIP files shown as a simple file list / download-only viewer:
  zipEntries?: { name: string; size?: number }[];
}

/** A single comment attached to an artifact (Phase 2a Path A). */
export interface ArtifactComment {
  persisted?: boolean;
  source?: { kind: 'upload' | 'output'; id: string };
  sourceVersion?: string;
  renderVersion?: string | null;
  kind?: 'general' | 'page' | 'selection';
  commentId: string;
  artifactId: string;
  artifactType: string;
  artifactTitle: string;
  commentText: string;

  // Path A text selection fields:
  selectedText?: string;
  surroundingContext?: string;
  pageNumber?: number;

  // Image-only field:
  imageUrl?: string;

  createdAt: number;
}

export interface ArtifactPreviewReady {
  sourceVersion: string;
  renderVersion: string;
  pageCount: number;
  pdfUrl: string;
  converted: boolean;
  state: 'ready';
}

export interface ArtifactCommentContext {
  comments: ArtifactComment[];
}

export interface ArtifactContext {
  artifactId: string;
  artifactType: string;
  artifactTitle: string;
  // Path A:
  textContent?: string;
  selectedText?: string;
  // Path B:
  screenshotBase64?: string;
  // Always:
  userQuestion: string;
}
