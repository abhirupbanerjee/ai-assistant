/**
 * Document Download API
 *
 * GET /api/documents/[docId]/download
 * Download a generated document by ID
 */

import { NextRequest, NextResponse } from 'next/server';
import * as fs from 'fs';
import {imageMime} from '@/lib/image-gen/catalog';
import { getCurrentUser } from '@/lib/auth';
import {
  getDocument,
  incrementDownloadCount,
} from '@/lib/docgen/document-generator';

interface RouteParams {
  params: Promise<{ docId: string }>;
}

/**
 * GET /api/documents/[docId]/download
 * Download a generated document
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { docId } = await params;
    const docIdNum = parseInt(docId, 10);

    if (isNaN(docIdNum)) {
      return NextResponse.json({ error: 'Invalid document ID' }, { status: 400 });
    }

    // Verify user is authenticated
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Get document metadata
    const doc = await getDocument(docIdNum);
    if (!doc) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 });
    }

    const isImage = String(doc.fileType) === 'image';
    if (isImage) {
      const { getUserId } = await import('@/lib/users');
      const { userOwnsThread } = await import('@/lib/db/compat/threads');
      const owner = await getUserId(user.id);
      if (!owner || !doc.threadId || !await userOwnsThread(owner, doc.threadId)) {
        return new Response(null, { status: 404 });
      }
    }

    // Check if document has expired
    if (doc.expiresAt) {
      const expiryDate = new Date(doc.expiresAt);
      if (expiryDate < new Date()) {
        return NextResponse.json(
          { error: 'Document has expired', expiredAt: doc.expiresAt },
          { status: 410 }
        );
      }
    }

    const listEntries = request.nextUrl.searchParams.get('entries') === '1';
    if (listEntries) {
      const { getThread } = await import('@/lib/threads');
      if (String(doc.fileType) !== 'zip' || !doc.threadId || !await getThread(user.id, doc.threadId)) {
        return new Response(null, { status: 404 });
      }
    }

    // Check if file exists on disk
    if (!fs.existsSync(doc.filepath)) {
      return NextResponse.json(
        { error: 'Document file not found on server' },
        { status: 404 }
      );
    }

    // Read file contents
    const thumbnail = isImage && request.nextUrl.searchParams.get('thumbnail')==='true';
    const preview = doc.filepath.replace(/\.(?:png|jpe?g|webp|svg)$/i,'_thumb.webp');
    const servePreview = thumbnail && preview!==doc.filepath && fs.existsSync(preview);
    const fileBuffer = fs.readFileSync(servePreview ? preview : doc.filepath);

    if (listEntries) {
      const {default: Zip} = await import('adm-zip');
      const entries = new Zip(fileBuffer).getEntries().filter(e => !e.isDirectory)
        .map(e => ({name: e.entryName, size: e.header.size}));
      return NextResponse.json({entries}, {headers:{'Cache-Control':'private, no-store'}});
    }

    const format = request.nextUrl.searchParams.get('format');
    if (format !== null && isImage) {
      if (thumbnail) return new Response(null, { status: 400 });
      const { imageDownloadResponse } = await import('@/lib/image-gen/download');
      const response = await imageDownloadResponse(fileBuffer, doc.filename, format);
      if (response.ok) await incrementDownloadCount(docIdNum);
      return response;
    }

    // Increment download count
    await incrementDownloadCount(docIdNum);

    // Determine content type
    const fileType = doc.fileType as string;
    const contentType = isImage ? imageMime(fileBuffer) : getContentType(fileType);
    if (!contentType) return new Response(null,{status:415});

    // Use inline disposition for HTML and audio; attachment for downloads
    const disposition = request.nextUrl.searchParams.get('attachment') !== '1' && (fileType === 'mp3' || fileType === 'wav' || fileType === 'html') ? 'inline' : 'attachment';

    // Create response with file
    const response = new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        ...(contentType==='image/svg+xml'?{'Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff'}:{}),
        'Content-Type': contentType,
        'Content-Disposition': `${disposition}; filename="${encodeURIComponent(servePreview?'thumbnail.webp':doc.filename)}"`,
        'Content-Length': fileBuffer.length.toString(),
        'Cache-Control': 'private, no-cache',
      },
    });

    return response;
  } catch (error) {
    console.error('Document download error:', error);
    return NextResponse.json(
      { error: 'Failed to download document' },
      { status: 500 }
    );
  }
}

/**
 * Get content type for file type
 */
function getContentType(fileType: string): string {
  const contentTypes: Record<string, string> = {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    md: 'text/markdown',
    html: 'text/html; charset=utf-8',
    zip: 'application/zip',
    wav: 'audio/wav',
    mp3: 'audio/mpeg', // Generated podcasts
  };

  return contentTypes[fileType] || 'application/octet-stream';
}
