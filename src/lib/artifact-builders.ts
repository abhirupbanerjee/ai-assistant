/**
 * Shared builders that convert domain types into {@link ArtifactCanvasItem}
 * objects for the Artifact Canvas.
 *
 * These were previously duplicated in `ArtifactsPanel.tsx` and
 * `MobileArtifactsMenu.tsx`. Centralising them here lets the chat feed
 * (`DocumentResultCard`) build the same item the sidebar produces, so opening
 * an artifact from the chat card lands on the exact same canvas entry used by
 * the sidebar navigation siblings list.
 */

import type {
  ArtifactCanvasItem,
  DiagramHint,
  GeneratedDocumentInfo,
  GeneratedImageInfo,
  MessageVisualization,
  PodcastHint,
  ThreadUploadItem,
} from '@/types';

/**
 * Determine the expiration variant for an artifact.
 *
 * Returns `'expired'` when the expiry date has passed, `'warning'` when it is
 * within 10 days, and `'none'` otherwise (including when no expiry is set).
 */
export function getExpirationVariant(expiresAt: string | null): 'expired' | 'warning' | 'none' {
  if (!expiresAt) return 'none';
  const now = new Date();
  const exp = new Date(expiresAt);
  const daysLeft = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  if (daysLeft <= 0) return 'expired';
  if (daysLeft <= 10) return 'warning';
  return 'none';
}

export function buildDocCanvasItem(doc: GeneratedDocumentInfo): ArtifactCanvasItem {
  const format = doc.filename.split('.').pop()?.toLowerCase();
  // Older generated-document metadata can carry a tool/content type instead of
  // the file extension. Select modern Office viewers from the filename; the
  // private PDF/Office endpoint independently validates stored source bytes.
  // Legacy binary Office files must not be sent to OOXML/PDF viewers.
  const artifactType: ArtifactCanvasItem['artifactType'] = format && ['doc', 'ppt', 'xls'].includes(format)
    ? 'unsupported'
    : format && ['pdf', 'pptx', 'xlsx', 'docx'].includes(format)
      ? format as ArtifactCanvasItem['artifactType']
      : doc.fileType as ArtifactCanvasItem['artifactType'];
  return {
    source: /^[1-9]\d*$/.test(String(doc.id)) ? { kind: 'output', id: String(doc.id) } : undefined,
    format,
    artifactId: doc.id,
    presentation:doc.presentation,
    artifactType,
    title: doc.filename,
    downloadUrl: doc.downloadUrl,
  };
}

export function buildImageCanvasItem(img: GeneratedImageInfo): ArtifactCanvasItem {
  return {
    artifactId: img.id,
    format: img.format,
    artifactType: 'image',
    title: img.alt || 'Generated image',
    downloadUrl: img.url,
  };
}

export function buildPodcastCanvasItem(podcast: PodcastHint): ArtifactCanvasItem {
  return {
    artifactId: podcast.id,
    artifactType: 'podcast',
    title: podcast.filename,
    downloadUrl: podcast.downloadUrl,
  };
}

export function buildDiagramCanvasItem(
  diagram: DiagramHint,
  index: number,
  scope?: string
): ArtifactCanvasItem {
  const safeScope = scope?.replace(/[^a-zA-Z0-9_-]/g, '-');
  return {
    // Stable, index-based ID so the siblings list and the click handler
    // produce identical artifactIds (Date.now() would differ between calls
    // and break the currentIndex lookup in the canvas navigation).
    artifactId: `diagram-${safeScope ? `${safeScope}-` : ''}${index}-${diagram.title || 'diagram'}`,
    artifactType: 'diagram',
    title: diagram.title || 'Diagram',
    downloadUrl: '',
    mermaidCode: diagram.code,
    diagramDirection: diagram.direction,
  };
}

export function buildChartCanvasItem(
  viz: MessageVisualization,
  messageId: string,
  index: number
): ArtifactCanvasItem {
  return {
    artifactId: `chart-${messageId}-${index}`,
    artifactType: 'chart',
    title: viz.title || `Chart ${index + 1}`,
    downloadUrl: '',
    chartData: viz.data,
    chartType: viz.chartType,
  };
}

function mapUploadArtifactType(fileType: string, filename?: string): ArtifactCanvasItem['artifactType'] {
  const ext = filename?.split('.').pop()?.toLowerCase();
  if (ext && ['doc', 'ppt', 'xls'].includes(ext)) return 'unsupported';
  // Some uploads arrive with a generic MIME type. The private preview endpoint
  // still checks the stored source and actual bytes before rendering Office/PDF.
  if ((fileType === 'application/octet-stream' || !fileType) && ext && ['pdf', 'pptx', 'xlsx', 'docx'].includes(ext)) {
    return ext as ArtifactCanvasItem['artifactType'];
  }
  if (fileType.startsWith('image/')) return 'image';
  if (fileType === 'application/pdf') return 'pdf';
  if (fileType === 'text/html') return 'html';
  if (
    fileType.startsWith('text/') ||
    fileType === 'application/json' ||
    fileType === 'application/csv' ||
    fileType === 'text/csv' ||
    fileType === 'text/markdown'
  ) return 'md';
  if (
    fileType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    fileType === 'application/msword'
  ) return 'docx';
  if (
    fileType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    fileType === 'application/vnd.ms-excel'
  ) return 'xlsx';
  if (
    fileType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    fileType === 'application/vnd.ms-powerpoint'
  ) return 'pptx';
  if (filename) {
    if (ext && ['txt', 'md', 'csv', 'json', 'log', 'tsv', 'yaml', 'yml', 'xml', 'js', 'ts', 'jsx', 'tsx', 'py', 'sh', 'sql', 'css'].includes(ext)) {
      return 'md';
    }
    if (ext === 'html' || ext === 'htm') return 'html';
  }
  return 'unsupported';
}

export function buildUploadCanvasItem(upload: ThreadUploadItem): ArtifactCanvasItem {
  const format = upload.filename.split('.').pop()?.toLowerCase();
  const artifactType = mapUploadArtifactType(upload.fileType, upload.filename);
  return {
    source: { kind: 'upload', id: String(upload.id) },
    format,
    artifactId: `upload-${upload.id}`,
    artifactType,
    title: upload.filename,
    downloadUrl: `/api/threads/${upload.threadId}/uploads/${encodeURIComponent(upload.filename)}/download`,
  };
}
