import sharp from 'sharp';
import { imageMime } from './catalog';
import { svgPng } from './svg';

// Use the existing download route and expiry checks for every format.
// A raster is never relabelled as an editable vector.
export async function imageDownload(source: Buffer, filename: string, requested: string) {
  const original = imageMime(source);
  const format = requested === 'jpeg' ? 'jpg' : requested;
  if (!original || !['svg', 'png', 'jpg', 'webp'].includes(format)) return;
  const target = format === 'svg' ? 'image/svg+xml' : format === 'jpg' ? 'image/jpeg' : 'image/' + format;
  const name = filename.replace(/\.[^.]+$/, '') + '.' + format;
  if (original === target) return { bytes: source, filename: name, mime: target };
  if (format === 'svg' || format === 'webp') return;
  const pixels = original === 'image/svg+xml' ? await svgPng(source, 8192) : source;
  const renderer = sharp(pixels, { limitInputPixels: 36000000, failOn: 'warning' }).rotate();
  const bytes =
    format === 'jpg'
      ? await renderer
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
          .toBuffer()
      : original === 'image/svg+xml'
        ? pixels
        : await renderer.png().toBuffer();
  return { bytes, filename: name, mime: target };
}

// Download copies are transient. They have no independent URL, retention or storage record.
export async function imageDownloadResponse(source: Buffer, filename: string, format: string) {
  const converted = await imageDownload(source, filename, format).catch(() => undefined);
  if (!converted) return new Response(null, { status: 415 });
  return new Response(new Uint8Array(converted.bytes), {
    headers: {
      'Content-Type': converted.mime,
      'Content-Disposition': 'attachment; filename="' + encodeURIComponent(converted.filename) + '"',
      'Content-Length': String(converted.bytes.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    },
  });
}
