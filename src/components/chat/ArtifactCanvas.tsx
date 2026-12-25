'use client';
import {chooseDeck} from './PresentationTarget';

import { useDesktopChat } from '@/components/chat/DesktopChat';
import { useEffect, useRef, useState, useCallback } from 'react';
import { useIsMobile } from '@/hooks/useMediaQuery';
import type { ArtifactCanvasItem, ArtifactComment, ArtifactPreviewReady } from '@/types';
import { useArtifactComments } from '@/hooks/useArtifactComments';
import { useTextSelection } from '@/hooks/useTextSelection';
import type { TextSelection } from '@/hooks/useTextSelection';
import {ReviewSummary} from '@/components/reviews/Chat';
import dynamic from 'next/dynamic';
import type { ReaderPosition } from '@/components/mobile/PhoneReader';
import { MessageSquarePlus, MessageSquare } from 'lucide-react';
import CanvasToolbar from './CanvasToolbar';
import HtmlViewer from './viewers/HtmlViewer';
import DocumentViewer from './viewers/DocumentViewer';
import ImageViewer from './viewers/ImageViewer';
import DiagramViewer from './viewers/DiagramViewer';
import ChartViewer from './viewers/ChartViewer';
import PodcastViewer from './viewers/PodcastViewer';
import PdfViewer from './viewers/PdfViewer';
import ZipViewer from './viewers/ZipViewer';
import CommentSidebar from './CommentSidebar';
import CommentInputBox from './CommentInputBox';
import MobileArtifactComments from '@/components/mobile/MobileArtifactComments';

const PhoneReaderHeader = dynamic(() => import('@/components/mobile/PhoneReader').then(m=>m.PhoneReaderHeader), {ssr:false});

interface ArtifactCanvasProps {
  positions?: Map<string, ReaderPosition>;
  onSwitchFile?: () => void;
  artifact: ArtifactCanvasItem;
  onClose: () => void;
  threadId: string | null;
  /** Ordered list of viewable artifacts for prev/next navigation. */
  siblings?: ArtifactCanvasItem[];
  /** Navigate to a sibling by absolute index. */
  onNavigate?: (index: number) => void;
  /** Called when the user clicks "Send All" so the parent can attach comments to the composer. */
  onDetachComment?: (id: string) => void;
  onSendComments?: (comments: ArtifactComment[]) => void;
}

const TEXT_SELECTABLE_TYPES: ArtifactCanvasItem['artifactType'][] = ['md', 'pdf', 'docx', 'html', 'pptx', 'xlsx'];

function ArtifactViewer({
  position, sourceVersion, artifact,
  onReady,
  onPage,
  containerRef,
  onAddImageComment,
}: {
  position?: ReaderPosition;
  sourceVersion?: string;
  artifact: ArtifactCanvasItem;
  onReady: (preview: ArtifactPreviewReady) => void;
  onPage: (page: number) => void;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onAddImageComment?: () => void;
}) {
  switch (artifact.artifactType) {
    case 'html':
      return (
        <div ref={containerRef} className="w-full h-full">
          <HtmlViewer artifact={artifact} containerRef={containerRef as React.RefObject<HTMLElement | null>} />
        </div>
      );
    case 'docx':
    case 'md':
      return (
        <div ref={containerRef} className="w-full h-full">
          <DocumentViewer position={position} sourceVersion={sourceVersion}
            key={`${artifact.artifactType}:${artifact.artifactId}:${artifact.downloadUrl}`}
            artifact={artifact}
          />
        </div>
      );
    case 'pdf':
    case 'pptx':
    case 'xlsx':
      return <div ref={containerRef} className="w-full h-full"><PdfViewer position={position} artifact={artifact} onReady={onReady} onPage={onPage}/></div>;
    case 'image':
      return <ImageViewer artifact={artifact} onAddImageComment={onAddImageComment} />;
    case 'diagram':
      return (
        <div ref={containerRef} className="w-full h-full">
          <DiagramViewer artifact={artifact} />
        </div>
      );
    case 'chart':
      return <ChartViewer artifact={artifact} />;
    case 'podcast':
      return <PodcastViewer artifact={artifact} />;
    case 'zip':
      return <ZipViewer artifact={artifact} />;
    default:
      return (
        <div className="flex items-center justify-center h-full text-gray-500">
          <p className="text-sm">Unsupported artifact type</p>
        </div>
      );
  }
}

function ArtifactCanvasContent({
  artifact,
  onClose,
  threadId,
  siblings,
  onNavigate,
  onSendComments, positions, onSwitchFile, onDetachComment,
}: ArtifactCanvasProps) {
  const remember = !!positions && (artifact.artifactType === 'docx' || artifact.artifactType === 'pptx');
  const desktopOffice = !!useDesktopChat() && remember;
  const phoneOffice = remember && !desktopOffice;
  const hasNav = Boolean(siblings && siblings.length > 1 && onNavigate);
  const currentIndex = siblings && siblings.length > 0
    ? siblings.findIndex((s) => s.artifactId === artifact.artifactId && (!desktopOffice || s.source?.kind === artifact.source?.kind))
    : -1;
  const safeIndex = currentIndex >= 0 ? currentIndex : 0;
  const indexText = hasNav && siblings ? `${safeIndex + 1} / ${siblings.length}` : undefined;
  const hasPrev = hasNav && safeIndex > 0;
  const hasNext = hasNav && siblings ? safeIndex < siblings.length - 1 : false;

  const positionKey = JSON.stringify([threadId, artifact.source?.kind, artifact.source?.id, artifact.artifactId]);
  const [localPosition] = useState<ReaderPosition>(()=>positions?.get(positionKey) ?? {});
  useEffect(() => {
    if (remember && positions) positions.set(positionKey, localPosition);
  }, [remember, positions, positionKey, localPosition]);

  const [preview, setPreview] = useState<ArtifactPreviewReady>();
  const [currentPage, setCurrentPage] = useState(1);
  const [pageComment, setPageComment] = useState<number>();
  const { comments, addTextComment, addImageComment, removeComment, commentCount, error, loading, saving, sourceVersion } =
    useArtifactComments(artifact, preview);

  const isMobile = useIsMobile();
  const [commentInputOpen, setCommentInputOpen] = useState(false);
  const [commentInputPosition, setCommentInputPosition] = useState<{ x: number; y: number } | undefined>(undefined);
  const [flipCommentInput, setFlipCommentInput] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);

  const mobileComments = isMobile && commentsOpen;

  const containerRef = useRef<HTMLDivElement>(null);
  const isTextSelectable = TEXT_SELECTABLE_TYPES.includes(artifact.artifactType);
  const isDiagram = artifact.artifactType === 'diagram';
  const { selection, showButton, clearSelection, captureSelection } = useTextSelection(
    containerRef as React.RefObject<HTMLElement>
  );

  const handlePrev = () => {
    if (hasPrev && onNavigate) onNavigate(safeIndex - 1);
  };
  const handleNext = () => {
    if (hasNext && onNavigate) onNavigate(safeIndex + 1);
  };

  // Close on Escape + arrow navigation (when focus is not in a text input).
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (remember && document.querySelector('[role="dialog"][aria-modal="true"]:not([aria-hidden="true"])'))) return;
      const target = e.target as HTMLElement | null;
      if (e.key === 'Escape') {
        if (commentInputOpen) {
          setPendingSelection(null);
          setCommentInputOpen(false);
        } else if (commentsOpen) setCommentsOpen(false);
        else if (!target?.closest('textarea')) onClose();
        return;
      }
      const isTypingTarget =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.tagName === 'SELECT');
      if (isTypingTarget || phoneOffice) return;
      if (e.key === 'ArrowLeft' && hasPrev) {
        e.preventDefault();
        handlePrev();
      } else if (e.key === 'ArrowRight' && hasNext) {
        e.preventDefault();
        handleNext();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, hasPrev, hasNext, safeIndex, siblings, onNavigate, commentsOpen, commentInputOpen, phoneOffice, remember]);

  const [pendingSelection, setPendingSelection] = useState<TextSelection | null>(null);

  const handleAddTextCommentClick = useCallback(() => {
    // Capture selection synchronously at click time so debounced
    // selectionchange events don't wipe it before the comment is saved.
    const captured = captureSelection();
    if (!captured) return;
    // If the selection is near the top of the viewer, render the comment box
    // below the selection so the user can see both the selected text and input.
    setFlipCommentInput(captured.position.y < 205);
    setCommentsOpen(false);
    setPendingSelection(captured);
    setPageComment(undefined);
    setCommentInputPosition(captured.position);
    setCommentInputOpen(true);
  }, [captureSelection]);

  const handleAddImageComment = useCallback(() => {
    setCommentsOpen(false);
    setPageComment(undefined);
    setPendingSelection(null);
    setFlipCommentInput(false);
    setCommentInputPosition(undefined);
    setCommentInputOpen(true);
  }, []);

  const handleSaveTextComment = useCallback(
    async (commentText: string) => {
      const source = pendingSelection ?? selection;
      if (!source) return;
      const saved = await addTextComment({
        selectedText: source.selectedText,
        surroundingContext: source.surroundingContext,
        commentText,
        pageNumber: source.pageNumber,
      });
      if (!saved) return;
      if (phoneOffice && onSendComments) { onSendComments([saved]); onClose(); return; }
      setPendingSelection(null);
      clearSelection();
      setCommentInputOpen(false);
      if (desktopOffice && onSendComments) onSendComments([saved]);
      else if (!isMobile) setCommentsOpen(true);
    },
    [pendingSelection, selection, addTextComment, clearSelection, isMobile, phoneOffice, desktopOffice, onSendComments, onClose]
  );


  const handleSaveImageComment = useCallback(
    async (commentText: string) => {
      const saved = await addImageComment({ commentText, pageNumber: pageComment });
      if (!saved) return;
      if (phoneOffice && onSendComments) { onSendComments([saved]); onClose(); return; }
      setCommentInputOpen(false);
      if (desktopOffice && onSendComments) onSendComments([saved]);
      else if (!isMobile) setCommentsOpen(true);
    },
    [addImageComment, isMobile, pageComment, phoneOffice, desktopOffice, onSendComments, onClose]
  );

  const handleCancelComment = useCallback(() => {
    setPendingSelection(null);
    setCommentInputOpen(false);
  }, []);

  const handleSendAll = useCallback(() => {
    if (comments.length === 0) return;
    onSendComments?.(comments);
    if (desktopOffice) setCommentsOpen(false);
    else onClose();
  }, [comments, onSendComments, onClose, desktopOffice]);

  const anchorPage = pageComment ?? pendingSelection?.pageNumber;
  const attachLabel = desktopOffice && onSendComments
    ? artifact.title + (anchorPage ? ' · ' + (artifact.artifactType === 'pptx' ? 'Slide ' : 'Page ') + anchorPage : '')
    : undefined;

  // A text selection cannot be captured from Drive's iframe previews, so offer
  // an explicit mobile comment action for spreadsheet and presentation files.
  const needsGeneralCommentAction = artifact.artifactType !== 'image';

  const reader = (
    <div ref={containerRef} className="flex-1 min-w-0 min-h-0 relative">
      <ArtifactViewer
        position={remember ? localPosition : undefined}
        sourceVersion={sourceVersion}
        artifact={artifact}
        onReady={setPreview}
        onPage={setCurrentPage}
        containerRef={containerRef}
        onAddImageComment={handleAddImageComment}
      />

      {showButton && selection && (isTextSelectable || isDiagram) && !commentInputOpen && (
        <button
          onMouseDown={e => e.preventDefault()}
          onClick={handleAddTextCommentClick}
          className="absolute z-40 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-full shadow-lg transition-colors"
          style={{
            left: `clamp(56px, ${selection.position.x}px, 100% - 56px)`,
            top: `clamp(34px, ${selection.position.y}px, 100%)`,
            transform: 'translate(-50%, -100%)',
          }}
        >
          Add comment
        </button>
      )}

      {commentInputOpen && (
        <CommentInputBox
          attachLabel={phoneOffice ? artifact.title + (pageComment ? ' · Slide '+pageComment : '') : attachLabel}
          position={commentInputPosition}
          flipBelow={commentInputPosition ? flipCommentInput : false}
          onSave={commentInputPosition ? handleSaveTextComment : handleSaveImageComment}
          onCancel={handleCancelComment}
          placeholder={commentInputPosition ? 'Comment on selected text…' : 'Add a comment…'}
          mobile={isMobile}
          saving={saving}
        />
      )}
    </div>
  );

  return (
    <div className={'artifact-canvas flex flex-col h-full min-h-0 bg-white'+(phoneOffice ? ' pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]' : '')}>
      {(loading || saving || error) && <p role={error ? 'alert' : 'status'} className="p-2 text-sm border-b">{error || (saving ? 'Saving comment…' : 'Loading saved comments…')}</p>}
      {!mobileComments&&artifact.presentation?.editable&&<button type="button" className="min-h-9 bg-blue-50 text-sm text-blue-800" onClick={()=>{chooseDeck(threadId,artifact.artifactId);onClose()}}>Revise this presentation · v{artifact.presentation.ordinal}</button>}
      {mobileComments ? (
        <MobileArtifactComments
          phoneFile={phoneOffice ? (artifact.artifactType==='pptx' ? 'pptx' : 'docx') : undefined}
          comments={comments}
          onRemove={removeComment}
          onBackToDocument={() => setCommentsOpen(false)}
          onSendAll={handleSendAll}
        />
      ) : phoneOffice && onSwitchFile ? (
        <>
          <PhoneReaderHeader file={artifact} close={onClose} files={onSwitchFile}
            comments={()=>setCommentsOpen(true)} count={commentCount} general={handleAddImageComment}/>
          {preview && comments.some(c=>c.renderVersion && c.renderVersion!==preview.renderVersion) &&
            <p className="px-3 py-1 text-xs text-amber-800">Some comments refer to an earlier preview.</p>}
        </>
      ) : (
        <>
          <CanvasToolbar
            title={artifact.title}
            downloadUrl={artifact.artifactType === 'html' && /^\/api\/documents\/\d+\/download$/.test(artifact.downloadUrl)
              ? artifact.downloadUrl + '?attachment=1' : artifact.downloadUrl || undefined}
            onClose={onClose}
            artifact={artifact}
            hasPrev={hasPrev}
            hasNext={hasNext}
            indexText={desktopOffice ? undefined : indexText}
            filePicker={desktopOffice && hasNav && siblings && onNavigate
              ? {items: siblings, index: safeIndex, navigate: onNavigate} : undefined}
            onPrev={handlePrev}
            onNext={handleNext}
            commentCount={commentCount}
            commentsOpen={commentsOpen}
            onOpenComments={() => setCommentsOpen(open => !open)}
            onAddComment={needsGeneralCommentAction ? handleAddImageComment : undefined}
            showAddCommentButton={needsGeneralCommentAction}
            onAddImageComment={artifact.artifactType === 'image' ? handleAddImageComment : undefined}
            showImageCommentButton={artifact.artifactType === 'image'}
          />
          {preview && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b bg-slate-50 px-3 py-1 text-xs text-slate-600">
              <span title={preview.converted ? 'The original file is unchanged' : undefined}>
                {preview.converted ? <>Converted preview<span className="artifact-action-label"> · Original unchanged</span></> : 'Original PDF'}
              </span>
              <button className="min-h-7 font-medium text-blue-700 hover:underline"
                onClick={() => { handleAddImageComment(); setPageComment(currentPage); }}>
                Comment on {desktopOffice ? 'slide' : 'page'} {currentPage}
              </button>
              {comments.some(c => c.renderVersion && c.renderVersion !== preview.renderVersion) &&
                <span>Some saved anchors belong to a previous preview. Page numbers have not been remapped.</span>}
            </div>
          )}
        </>
      )}
      {/* Hide the PDF reader during mobile review so page, zoom and scroll position survive. */}
      <div className={mobileComments ? 'hidden' : 'artifact-reader flex min-h-0 flex-1 flex-col overflow-hidden'}>
        {(!mobileComments || preview || phoneOffice) && reader}
        {!isMobile && commentsOpen && (
          <CommentSidebar
            slides={desktopOffice && artifact.artifactType === 'pptx'}
            comments={comments}
            onRemove={desktopOffice ? async id => {
              if (await removeComment(id)) onDetachComment?.(id);
            } : removeComment}
            onSendAll={handleSendAll}
            onClose={() => setCommentsOpen(false)}
          />
        )}
      </div>
      {phoneOffice && !mobileComments && !commentInputOpen &&
        <div className="flex shrink-0 gap-2 border-t border-slate-100 px-4 py-2">
          <button type="button" className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-blue-50 text-sm font-semibold text-blue-700 disabled:opacity-50"
            disabled={loading || saving || (artifact.artifactType==='pptx' && !preview)}
            onClick={()=>{ handleAddImageComment(); if (preview) setPageComment(currentPage); }}>
            <MessageSquarePlus size={18}/> {artifact.artifactType==='pptx' ? 'Comment on slide '+currentPage : 'Comment on document'}
          </button>
          {commentCount > 0 && <button className="flex min-h-11 items-center gap-1 px-2" aria-label="Review comments"
            onClick={()=>setCommentsOpen(true)}><MessageSquare size={17}/>{commentCount}</button>}
        </div>}
    </div>
  );
}

// A source/thread transition remounts drafts, async generations, page state and
// selections together. Late responses cannot enter a different artifact pane.
export default function ArtifactCanvas(props: ArtifactCanvasProps) {
  const review=props.artifact.review;
  if(review)return <ReviewSummary key={review.id+':'+review.version} {...review} close={props.onClose}/>;
  return <ArtifactCanvasContent key={`${props.threadId}:${props.artifact.source?.kind}:${props.artifact.source?.id}:${props.artifact.artifactId}`} {...props}/>;
}
