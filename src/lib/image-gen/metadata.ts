import type { GeneratedImageInfo, ThreadOutputItem } from '@/types';

type Details = Pick<
  GeneratedImageInfo,
  'format' | 'provider' | 'model' | 'view' | 'reviewStatus' | 'textChecked'
>;

export function imageDetails(
  metadata?: {
    provider?: string;
    model?: string;
    view?: string;
    diagnostics?: Record<string, unknown>;
  },
  review?: { passed?: boolean; verified?: string },
): Details {
  const format = metadata?.diagnostics?.format;
  return {
    ...(format === 'svg' || format === 'webp' || format === 'png' || format === 'jpeg' ? { format } : {}),
    ...(typeof metadata?.provider === 'string' ? { provider: metadata.provider } : {}),
    ...(typeof metadata?.model === 'string' ? { model: metadata.model } : {}),
    ...(typeof metadata?.view === 'string' ? { view: metadata.view } : {}),
    ...(typeof review?.passed === 'boolean'
      ? { reviewStatus: review.passed && review.verified === 'render' ? 'Verified' : 'Draft' }
      : {}),
    ...(metadata?.diagnostics?.textChecked === true ? { textChecked: true } : {}),
  };
}

// Only send display fields to Files. Never expose provider prompts or diagnostics.
export function storedImageDetails(filename: string, raw?: string | null) {
  let meta;
  try {
    meta = JSON.parse(raw || '{}');
  } catch {
    meta = {};
  }
  const ext = filename.split('.').pop()?.toLowerCase();
  return {
    ...imageDetails(
      {
        ...meta,
        diagnostics: {
          format:
            ext === 'jpg' ? 'jpeg' : ['svg', 'webp', 'jpeg', 'png'].includes(ext ?? '') ? ext : meta?.format,
          textChecked: meta?.diagnostics?.textChecked,
        },
      },
      meta?.review,
    ),
    width: Number.isSafeInteger(meta?.width) ? meta.width : 0,
    height: Number.isSafeInteger(meta?.height) ? meta.height : 0,
    hasThumbnail: !!meta?.thumbnailFilename,
  };
}

export function mergeImages(
  outputs: ThreadOutputItem[],
  messages: GeneratedImageInfo[],
  streaming: GeneratedImageInfo[],
) {
  const merged = new Map<string, GeneratedImageInfo>();
  const saved = new Set<string>();
  // The authenticated download URL identifies the output across numeric IDs,
  // generated UUIDs and restored messages. Keep server expiry authoritative.
  for (const item of outputs) {
    if (item.fileType !== 'image') continue;
    const { hasThumbnail, ...details } = item.image ?? storedImageDetails(item.filename);
    const id = item.filename.match(/^([0-9a-f]{8}-[0-9a-f-]{27})\./i)?.[1] ?? String(item.id);
    saved.add(item.downloadUrl);
    merged.set(item.downloadUrl, {
      ...details,
      id,
      url: item.downloadUrl,
      alt: item.filename,
      expiresAt: item.expiresAt,
      ...(hasThumbnail ? { thumbnailUrl: item.downloadUrl + '?thumbnail=true' } : {}),
    });
  }
  for (const image of [...messages, ...streaming]) {
    const previous = merged.get(image.url);
    if (!previous) {
      merged.set(image.url, image);
      continue;
    }
    const present = Object.fromEntries(
      Object.entries(image).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    );
    merged.set(image.url, {
      ...previous,
      ...present,
      id: previous.id,
      width: previous.width || image.width,
      height: previous.height || image.height,
      format: previous.format ?? image.format,
      expiresAt: saved.has(image.url) ? previous.expiresAt : (image.expiresAt ?? previous.expiresAt),
      reviewStatus: previous.reviewStatus ?? image.reviewStatus,
    });
  }
  return [...merged.values()];
}
