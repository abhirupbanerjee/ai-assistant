'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import ImageDownload from './ImageDownload';
import { BadgeCheck, Eye, ImageIcon, Maximize2, X } from 'lucide-react';
import type { ArtifactCanvasItem, GeneratedImageInfo } from '@/types';
import { buildImageCanvasItem } from '@/lib/artifact-builders';
import { models, openAIModels, resolveImageModel } from '@/lib/image-gen/catalog';
import ImageViewer from './viewers/ImageViewer';

const SaveToCloudButtons = dynamic(() => import('./SaveToDriveButton').then((m) => m.SaveToCloudButtons), {
  ssr: false,
});

interface ImageDisplayProps {
  image: GeneratedImageInfo;
  onOpenCanvas?: (item: ArtifactCanvasItem) => void;
}

function modelLabel(id?: string) {
  if (!id) return '';
  const gemini = resolveImageModel(id);
  if (gemini) return models[gemini];
  return Object.hasOwn(openAIModels, id) ? openAIModels[id as keyof typeof openAIModels] : id;
}

function downloadName(image: GeneratedImageInfo) {
  const name = (image.view || image.alt || '')
    .replace(/^Generated [^:]+:\s*/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .slice(0, 64)
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return (name || 'generated-image') + '.' + (image.format ?? 'png');
}

function ExpandedImage({ image, close }: { image: GeneratedImageInfo; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = dialog.current!;
    current.showModal();
    return () => current.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label="Full size image"
      onCancel={close}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none bg-gray-100 p-0 backdrop:bg-black/75"
    >
      <div className="flex h-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="flex shrink-0 items-center gap-2 border-b bg-white px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-800">
            {image.alt || 'Image'}
          </span>
          <ImageDownload url={image.url} format={image.format} variant="viewer" />
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-gray-100"
            aria-label="Close image"
            onClick={close}
          >
            <X size={21} />
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <ImageViewer artifact={buildImageCanvasItem(image)} />
        </div>
      </div>
    </dialog>
  );
}

export default function ImageDisplay({ image, onOpenCanvas }: ImageDisplayProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const fullUrl = image.url;
  // Render vectors in an image context, never as inline markup. A 400px
  // thumbnail loses small labels on high-density screens.
  const sources = image.format === 'svg' ? [fullUrl, image.thumbnailUrl] : [image.thumbnailUrl, fullUrl];
  const previewUrl = sources.find((url) => url && !failedUrls.includes(url));
  const provider =
    image.provider === 'gemini' ? 'Gemini' : image.provider === 'openai' ? 'OpenAI' : image.provider;
  const model = modelLabel(image.model);
  const format = image.format;
  const stored = !format && fullUrl.match(/^\/api\/(workspace-)?documents\/(\d+)\/download$/);
  const draft = image.reviewStatus === 'Draft';

  // Lazy byte capture for Save-to-Drive — only fetches when the user saves.
  const fetchImageBase64 = useCallback(async (): Promise<string | null> => {
    try {
      const res = await fetch(fullUrl, { credentials: 'same-origin' });
      if (!res.ok) return null;
      const blob = await res.blob();
      return await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          resolve((reader.result as string | undefined)?.split(',')[1] || null);
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }, [fullUrl]);

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setIsExpanded(true)}
        aria-label="Enlarge image"
        className="relative block w-full overflow-hidden bg-gray-50 focus-visible:outline-offset-[-3px]"
      >
        {!previewUrl ? (
          <span className="flex min-h-32 items-center justify-center gap-2 text-sm text-gray-500">
            <ImageIcon size={20} /> Image unavailable
          </span>
        ) : (
          <Image
            src={previewUrl}
            alt={image.alt}
            width={image.width || 400}
            height={image.height || 225}
            className="mx-auto h-auto max-h-[55dvh] w-full object-contain"
            unoptimized
            onError={() => setFailedUrls((prev) => [...prev, previewUrl])}
          />
        )}
      </button>

      <div className="space-y-3 border-t border-gray-100 p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-gray-600">
          {image.reviewStatus && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-1 font-medium ${
                draft ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800'
              }`}
            >
              {!draft && <BadgeCheck size={14} />} {image.reviewStatus}
            </span>
          )}
          {image.textChecked && image.format === 'svg' && <span>Editable text checked</span>}
          {image.view && !/^image$/i.test(image.view) && (
            <span className="min-w-0 capitalize [overflow-wrap:anywhere]">{image.view}</span>
          )}
          {(provider || model) && (
            <span className="min-w-0 [overflow-wrap:anywhere]" title={image.model}>
              {[provider, model].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 [&>div:empty]:hidden [&>div]:flex-wrap [&>div_button]:min-h-11">
          <button
            type="button"
            onClick={() => setIsExpanded(true)}
            className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-medium text-white hover:bg-blue-700"
          >
            <Maximize2 size={16} /> Enlarge
          </button>
          {onOpenCanvas && (
            <button
              type="button"
              onClick={() => onOpenCanvas(buildImageCanvasItem(image))}
              aria-label="Open in canvas"
              title="Open in canvas"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-gray-200 px-3 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              <Eye size={17} /> Canvas
            </button>
          )}
          <ImageDownload url={image.url} format={image.format} variant="card" />
          {stored ? (
            <SaveToCloudButtons outputId={Number(stored[2])} context={stored[1] ? 'workspace' : 'thread'} />
          ) : (
            format && (
              <SaveToCloudButtons
                filename={downloadName(image)}
                mimeType={format === 'svg' ? 'image/svg+xml' : 'image/' + format}
                getContentBase64={fetchImageBase64}
              />
            )
          )}
        </div>
      </div>
      {isExpanded && <ExpandedImage image={image} close={() => setIsExpanded(false)} />}
    </div>
  );
}
