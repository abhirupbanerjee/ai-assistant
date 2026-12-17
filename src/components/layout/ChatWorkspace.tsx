'use client';

import { useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { History, Plus } from 'lucide-react';
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle, type ImperativePanelGroupHandle } from 'react-resizable-panels';
import Portal from '@/components/ui/Portal';
import MobileMenuDrawer from '@/components/ui/MobileMenuDrawer';
import ChatCleanup from '@/components/chat/ChatCleanup';
import ChatWindow, { type ChatWindowRef } from '@/components/chat/ChatWindow';
import ThreadSidebar from '@/components/layout/ThreadSidebar';

import ArtifactsPanel from '@/components/chat/ArtifactsPanel';
import {ReviewAccess} from '@/components/reviews/Chat';
import ArtifactCanvas from '@/components/chat/ArtifactCanvas';
import BrowserSessionViewer from '@/components/chat/viewers/BrowserSessionViewer';
import MobileArtifactCanvas from '@/components/mobile/MobileArtifactCanvas';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { useSwipeGesture } from '@/hooks/useSwipeGesture';
import { useCanvasState } from '@/hooks/useCanvasState';
import { MobileMenuProvider, useMobileMenuOptional } from '@/contexts/MobileMenuContext';
import MobileArtifactsMenu from '@/components/mobile/MobileArtifactsMenu';
import type { Thread, UserSubscription, GeneratedDocumentInfo, GeneratedImageInfo, UrlSource, PodcastHint, DiagramHint, StarterPrompt, ArtifactCanvasItem, ArtifactComment, ThreadUploadItem } from '@/types';
import { buildDocCanvasItem, buildImageCanvasItem, buildPodcastCanvasItem, buildDiagramCanvasItem, buildUploadCanvasItem, getExpirationVariant } from '@/lib/artifact-builders';

const COLLAPSED_PANEL_WIDTH_PX = 56;

interface WelcomeConfig {
  title?: string;
  message?: string;
}

// Inner component that uses the mobile menu context
type Props = { scope: string; visible: boolean; onThreadChange: (id?: string) => void };

function HomeContent({scope, visible, onThreadChange}: Props) {
  const chatWindowRef = useRef<ChatWindowRef>(null);
  const chatMainPanelRef = useRef<ImperativePanelHandle>(null);
  const artifactsPanelRef = useRef<ImperativePanelHandle>(null);
  const panelGroupRef = useRef<ImperativePanelGroupHandle>(null);
  const desktopLayoutRef = useRef<HTMLDivElement>(null);

  // Phase 2.3: read a shared payload from the Android share sheet
  // (redirected here by /api/share-target). Memoize so the value is stable
  // across re-renders; the MessageInput only consumes it once.
  const searchParams = useSearchParams();
  // The reviewed prompt stays in this tab. Only a disposable lookup key
  // travels in the URL. The composer still requires the user to send it.
  const [siteDraft, setSiteDraft] = useState<string>();
  useEffect(() => {
    const key = searchParams.get('siteEdit');
    if (!key || !/^[a-f0-9-]{36}$/.test(key)) return;
    const draft = sessionStorage.getItem('site-edit:' + key);
    if (draft) {
      sessionStorage.removeItem('site-edit:' + key);
      setSiteDraft(draft);
      window.history.replaceState(window.history.state, '', '/chat');
    }
  }, [searchParams]);
  const shareDraft = useMemo(
    () => {
      const raw = searchParams.get('share');
      return raw && raw.trim().length > 0 ? raw.trim() : undefined;
    },
    [searchParams]
  );
  const [activeThread, setActiveThread] = useState<Thread | null>(null);
  const [userSubscriptions, setUserSubscriptions] = useState<UserSubscription[]>([]);
  const [brandingName, setBrandingName] = useState<string>('AI Assistant');
  const [brandingSubtitle, setBrandingSubtitle] = useState<string>('Ask questions about policy documents');
  const [globalWelcome, setGlobalWelcome] = useState<WelcomeConfig>({});
  const [globalStarterPrompts, setGlobalStarterPrompts] = useState<StarterPrompt[]>([]);
  // The home view has no artifact to display, so start with the artifact rail
  // collapsed. Opening an artifact or browser session expands it as needed.
  const [isArtifactsPanelCollapsed, setIsArtifactsPanelCollapsed] = useState(true);
  const [collapsedPanelSize, setCollapsedPanelSize] = useState(3);
  const isMobile = useIsMobile();
  const mobileMenu = useMobileMenuOptional();
  const canvasState = useCanvasState();
  // Destructure openCanvas for a stable dependency in handleOpenCanvas below.
  // Depending on the whole canvasState object (a fresh literal every render)
  // would recreate handleOpenCanvas each render and break MessageBubble's
  // memoization. openCanvas is individually stable (useCallback with []).
  const { openCanvas } = canvasState;
  useEffect(()=>{
    const id=searchParams.get('devReview'),record=Number(searchParams.get('record'));
    if(!visible || !id || !/^[0-9a-f-]{36}$/i.test(id) || !Number.isSafeInteger(record) || record<1)return;
    openCanvas({artifactType:'unsupported',artifactId:'dev-'+id,review:{id,version:record},title:'Dev review',downloadUrl:''},[]);
    window.history.replaceState(null,'','/chat');
  },[visible,searchParams,openCanvas]);

  const [pendingArtifactComments, setPendingArtifactComments] = useState<ArtifactComment[]>([]);

  // react-resizable-panels uses percentages. Convert the fixed icon-rail width
  // to a responsive percentage so both collapsed panels remain about 56px.
  useEffect(() => {
    const layout = desktopLayoutRef.current;
    if (!layout || isMobile) return;

    const updateCollapsedSize = () => {
      const width = layout.getBoundingClientRect().width;
      if (width <= 0) return;

      setCollapsedPanelSize((current) => {
        const next = (COLLAPSED_PANEL_WIDTH_PX / width) * 100;
        return Math.abs(current - next) > 0.01 ? next : current;
      });
    };

    updateCollapsedSize();
    const resizeObserver = new ResizeObserver(updateCollapsedSize);
    resizeObserver.observe(layout);
    return () => resizeObserver.disconnect();
  }, [isMobile]);

  // Re-apply collapse when the viewport changes so the percentage continues
  // to resolve to the fixed-width icon rail.
  useEffect(() => {
    if (isArtifactsPanelCollapsed) artifactsPanelRef.current?.collapse();
  }, [collapsedPanelSize, isArtifactsPanelCollapsed]);

  const logPanelCollapseResult = useCallback((
    panel: 'threads' | 'artifacts',
    collapsed: boolean,
    panelRef: React.RefObject<ImperativePanelHandle | null>
  ) => {
    if (process.env.NODE_ENV === 'production') return;

    window.requestAnimationFrame(() => {
      console.debug('[ChatLayout] collapse result', {
        panel,
        collapsed,
        targetWidthPx: COLLAPSED_PANEL_WIDTH_PX,
        actualPanelSizePercent: panelRef.current?.getSize(),
      });
    });
  }, []);

  const handleArtifactsPanelCollapseChange = useCallback((collapsed: boolean) => {
    if (collapsed) {
      artifactsPanelRef.current?.collapse();
    } else {
      artifactsPanelRef.current?.expand();
    }
  }, []);

  const handleArtifactsPanelCollapsed = useCallback(() => {
    setIsArtifactsPanelCollapsed(true);
    logPanelCollapseResult('artifacts', true, artifactsPanelRef);
  }, [logPanelCollapseResult]);

  const handleArtifactsPanelExpanded = useCallback(() => {
    setIsArtifactsPanelCollapsed(false);
    logPanelCollapseResult('artifacts', false, artifactsPanelRef);
  }, [logPanelCollapseResult]);

  // Keep the user's split through browser, document and normal view transitions.
  const previousLayout = useRef<number[] | null>(null);
  const { closeBrowserSession } = canvasState;
  const previousThread = useRef(activeThread?.id);
  useEffect(() => {
    if (previousThread.current !== activeThread?.id && canvasState.mode === 'browser') closeBrowserSession();
    previousThread.current = activeThread?.id;
  }, [activeThread?.id, canvasState.mode, closeBrowserSession]);

  // Imperatively collapse/expand panels when canvas mode changes
  useEffect(() => {
    if (isMobile) return;

    const panels = panelGroupRef.current;
    if (!panels) return;
    if (canvasState.mode === 'browser' || canvasState.mode === 'canvas') {
      const layout = panels.getLayout();
      if (layout.length === 2) previousLayout.current ??= layout;
      artifactsPanelRef.current?.resize(canvasState.mode === 'browser' ? 60 : 66);
    } else if (previousLayout.current) {
      panels.setLayout(previousLayout.current);
      previousLayout.current = null;
    }
  }, [canvasState.mode, isMobile]);

  // Swipe gestures for mobile navigation
  useSwipeGesture({
    onSwipeLeft: () => {
      // Left swipe → open artifacts menu (right edge)
      mobileMenu?.openArtifactsMenu();
    },
    onSwipeRight: () => {
      // Right swipe → open threads menu (left edge)
      mobileMenu?.openThreadsMenu();
    },
    rightEdgeOnly: false, // Allow swipes from anywhere
    disabled: !visible || (mobileMenu?.isThreadsMenuOpen || mobileMenu?.isArtifactsMenuOpen) || !isMobile || canvasState.mode === 'canvas',
  });

  // Artifacts state (lifted from ChatWindow)
  const [artifactsData, setArtifactsData] = useState<{
    threadId: string | null;
    uploads: ThreadUploadItem[];
    generatedDocs: GeneratedDocumentInfo[];
    generatedImages: GeneratedImageInfo[];
    generatedPodcasts: PodcastHint[];
    generatedDiagrams: DiagramHint[];
    urlSources: UrlSource[];
  }>({
    threadId: null,
    uploads: [],
    generatedDocs: [],
    generatedImages: [],
    generatedPodcasts: [],
    generatedDiagrams: [],
    urlSources: [],
  });

  // Load user subscriptions and branding on mount
  useEffect(() => {
    const loadData = async () => {
      try {
        // Load user subscriptions
        const subsResponse = await fetch('/api/user/subscriptions');
        if (subsResponse.ok) {
          const subsData = await subsResponse.json();
          setUserSubscriptions(subsData.subscriptions || []);
        }

        // Load full branding data
        const brandingResponse = await fetch('/api/branding');
        if (brandingResponse.ok) {
          const brandingData = await brandingResponse.json();
          setBrandingName(brandingData.botName || 'AI Assistant');
          setBrandingSubtitle(brandingData.subtitle || 'Ask questions about policy documents');
          setGlobalWelcome({
            title: brandingData.welcomeTitle || undefined,
            message: brandingData.welcomeMessage || undefined,
          });
          setGlobalStarterPrompts(brandingData.starterPrompts || []);
        }

      } catch (err) {
        console.error('Failed to load user data:', err);
      }
    };
    loadData();
  }, []);

  const hideArtifacts = !activeThread && canvasState.mode !== 'canvas' && canvasState.mode !== 'browser';
  const [chooseFiles, setChooseFiles] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const closeThreads = mobileMenu?.closeThreadsMenu;
  const closeHistory = useCallback(() => {
    setChooseFiles(false);
    closeThreads?.();
  }, [closeThreads]);
  const handleThreadSelect = useCallback((thread: Thread | null) => {
    if (chooseFiles && thread) setShowFiles(true);
    setActiveThread(thread);
    closeHistory();
  }, [chooseFiles, closeHistory]);

  useEffect(() => {
    onThreadChange?.(activeThread?.id);
  }, [activeThread?.id, onThreadChange]);

  const requestedThread = searchParams.get('thread');
  useEffect(() => {
    if (!visible || !requestedThread) return;
    const controller = new AbortController();
    fetch('/api/threads/'+encodeURIComponent(requestedThread), { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error();
        const next = await response.json();
        if (controller.signal.aborted || next.id !== requestedThread) return;
        setActiveThread(next);
        window.history.replaceState(null, '', '/chat');
      })
      .catch(() => { if (!controller.signal.aborted) window.alert('This conversation is unavailable.'); });
    return () => controller.abort();
  }, [visible, requestedThread]);

  const filesRequested = searchParams.get('files') === '1';
  const openThreads = mobileMenu?.openThreadsMenu;
  useEffect(() => {
    if (!visible || !filesRequested) return;
    if (activeThread) setShowFiles(true);
    else {
      setChooseFiles(true);
      openThreads?.();
    }
    window.history.replaceState(null, '', '/chat');
  }, [visible, filesRequested, openThreads, activeThread]);

  useEffect(() => {
    if (!showFiles || !visible || !activeThread || artifactsData.threadId !== activeThread.id) return;
    if (canvasState.mode === 'canvas') canvasState.closeCanvas();
    else if (canvasState.mode === 'browser') closeBrowserSession();
    else {
      if (isMobile) mobileMenu?.openArtifactsMenu();
      else artifactsPanelRef.current?.resize(32);
      setShowFiles(false);
    }
  }, [showFiles, visible, activeThread, artifactsData.threadId, isMobile, mobileMenu, canvasState, closeBrowserSession]);

  const handleArtifactsChange = useCallback((data: {
    threadId: string | null;
    uploads: ThreadUploadItem[];
    generatedDocs: GeneratedDocumentInfo[];
    generatedImages: GeneratedImageInfo[];
    generatedPodcasts: PodcastHint[];
    generatedDiagrams: DiagramHint[];
    urlSources: UrlSource[];
  }) => {
    setArtifactsData(data);
  }, []);

  // Viewable artifacts for canvas navigation siblings — built from the
  // page-level artifactsData (docs → images → podcasts, excluding expired).
  // Diagrams/charts live per-message inside ChatWindow and are not included
  // here, but docs/images/podcasts cover the common cases opened from chat.
  const viewableCanvasSiblings = useMemo<ArtifactCanvasItem[]>(() => {
    const items: ArtifactCanvasItem[] = [];
    for (const doc of artifactsData.generatedDocs) {
      if (getExpirationVariant(doc.expiresAt) !== 'expired') items.push(buildDocCanvasItem(doc));
    }
    for (const img of artifactsData.generatedImages) {
      if (getExpirationVariant(img.expiresAt) !== 'expired') items.push(buildImageCanvasItem(img));
    }
    for (const podcast of artifactsData.generatedPodcasts) {
      if (getExpirationVariant(podcast.expiresAt) !== 'expired') items.push(buildPodcastCanvasItem(podcast));
    }
    artifactsData.generatedDiagrams.forEach((diagram, idx) => {
      items.push(buildDiagramCanvasItem(diagram, idx));
    });
    for (const upload of artifactsData.uploads) {
      items.push(buildUploadCanvasItem(upload));
    }
    return items;
  }, [artifactsData.generatedDocs, artifactsData.generatedImages, artifactsData.generatedPodcasts, artifactsData.generatedDiagrams, artifactsData.uploads]);

  // Keep a ref to the latest siblings so handleOpenCanvas identity stays stable
  // and MessageBubble memoization isn't invalidated every time a new artifact is generated.
  const viewableCanvasSiblingsRef = useRef(viewableCanvasSiblings);
  useEffect(() => {
    viewableCanvasSiblingsRef.current = viewableCanvasSiblings;
  }, [viewableCanvasSiblings]);

  // Open a chat artifact in the Canvas side panel. Diagram cards provide their
  // message-local siblings; other artifact cards use the page-level list.
  const handleOpenCanvas = useCallback((item: ArtifactCanvasItem, siblings?: ArtifactCanvasItem[]) => {
    const requestedSiblings = siblings?.length ? siblings : viewableCanvasSiblingsRef.current;
    const canvasSiblings = requestedSiblings.some((sibling) => sibling.artifactId === item.artifactId)
      ? requestedSiblings
      : [...requestedSiblings, item];
    openCanvas(item, canvasSiblings);
  }, [openCanvas]);

  const handleSendComments = useCallback((comments: ArtifactComment[]) => {
    setPendingArtifactComments(prev => [...prev, ...comments.filter(comment => !prev.some(existing => existing.commentId === comment.commentId))]);
  }, []);

  const handleRemoveArtifactComment = useCallback((commentId: string) => {
    setPendingArtifactComments(prev => prev.filter(c => c.commentId !== commentId));
  }, []);

  const handleClearArtifactComments = useCallback(() => {
    setPendingArtifactComments([]);
  }, []);

  // Clear pending comments once the user sends a message.
  useEffect(() => {
    if (pendingArtifactComments.length === 0) return;
    // We only know the message was sent if the canvas closes (comments were
    // attached). For simplicity, rely on the send path clearing via ChatWindow
    // sending artifactComments. As a safety net, clear when thread changes.
    return () => {
      setPendingArtifactComments([]);
    };
  }, [activeThread?.id]);

  const handleRemoveUpload = useCallback(async (filename: string) => {
    if (!artifactsData.threadId) return;

    try {
      const response = await fetch(
        `/api/threads/${artifactsData.threadId}/upload?filename=${encodeURIComponent(filename)}`,
        { method: 'DELETE' }
      );

      if (response.ok) {
        chatWindowRef.current?.removeUpload(filename);
        setArtifactsData(prev => ({
          ...prev,
          uploads: prev.uploads.filter(f => f.filename !== filename),
        }));
      } else {
        const error = await response.json();
        console.error('Failed to delete upload:', error);
      }
    } catch (err) {
      console.error('Failed to delete upload:', err);
    }
  }, [artifactsData.threadId]);

  const handleRemoveUrlSource = useCallback(async (filename: string) => {
    if (!artifactsData.threadId) return;

    try {
      const response = await fetch(
        `/api/threads/${artifactsData.threadId}/upload?filename=${encodeURIComponent(filename)}`,
        { method: 'DELETE' }
      );

      if (response.ok) {
        chatWindowRef.current?.removeUrlSource(filename);
        setArtifactsData(prev => ({
          ...prev,
          urlSources: prev.urlSources.filter(s => s.filename !== filename),
        }));
      } else {
        const error = await response.json();
        console.error('Failed to delete URL source:', error);
      }
    } catch (err) {
      console.error('Failed to delete URL source:', err);
    }
  }, [artifactsData.threadId]);

  // Input focus handlers - update mobile menu context
  const handleInputFocus = useCallback(() => {
    mobileMenu?.setInputExpanded(true);
  }, [mobileMenu]);

  const handleInputBlur = useCallback(() => {
    mobileMenu?.setInputExpanded(false);
  }, [mobileMenu]);

  return (
    <div className="flex h-[calc(100dvh-7.25rem-env(safe-area-inset-top))] min-h-0 flex-col bg-white md:h-[calc(100dvh-4rem-env(safe-area-inset-top))]">
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 px-4 text-sm text-slate-600 md:px-7 md:pt-3">
        <button type="button" onClick={()=>handleThreadSelect(null)} className="flex min-h-11 items-center gap-1 hover:text-blue-700">
          <Plus size={16}/> New chat
        </button>
        <span className="hidden min-w-0 truncate font-medium md:block">{activeThread?.title}</span>
        <button type="button" className="flex min-h-11 items-center gap-2 hover:text-blue-700" onClick={mobileMenu?.openThreadsMenu}>
          <History size={16}/> Recent chats
        </button>
      </div>
      {visible && <ChatCleanup noticeOnly current={activeThread?.id} onDeleted={()=>handleThreadSelect(null)}/>}
      {mobileMenu?.isThreadsMenuOpen && visible && <Portal><MobileMenuDrawer isOpen historyDrawer onClose={closeHistory} title={chooseFiles?"Choose a chat to see its files":"Recent chats"} side="left">
        <ThreadSidebar historyOnly onThreadSelect={handleThreadSelect} selectedThreadId={activeThread?.id}/>
      </MobileMenuDrawer></Portal>}
      {/* Content area */}
      <div ref={desktopLayoutRef} className="flex flex-1 min-h-0 overflow-hidden">
        <PanelGroup
          direction="horizontal"
          autoSaveId="workspace-chat-layout"
          ref={panelGroupRef}
          className="flex-1"
        >
          <Panel
            ref={chatMainPanelRef}
            id="chat-main"
            defaultSize={isMobile ? 100 : 100 - collapsedPanelSize}
            minSize={25}
          >
            <main className="flex flex-col min-h-0 h-full overflow-hidden bg-white">
              <ReviewAccess><ErrorBoundary moduleName="ChatWindow">
                <ChatWindow
                  ref={chatWindowRef}
                  activeThread={activeThread}
                  onThreadCreated={handleThreadSelect}
                  draftScope={scope}
                  visible={visible}
                  userSubscriptions={userSubscriptions}
                  brandingName={brandingName}
                  brandingSubtitle={brandingSubtitle}
                  globalWelcome={globalWelcome}
                  globalStarterPrompts={globalStarterPrompts}
                  onArtifactsChange={handleArtifactsChange}
                  onInputFocus={handleInputFocus}
                  onInputBlur={handleInputBlur}
                  initialDraft={siteDraft ?? shareDraft}
                  onOpenCanvas={handleOpenCanvas}
                  artifactComments={pendingArtifactComments}
                  onRemoveArtifactComment={handleRemoveArtifactComment}
                  onClearArtifactComments={handleClearArtifactComments}
                  browserSessionId={canvasState.browserSessionId}
                  onBrowserSessionStarted={canvasState.openBrowserSession}
                />
              </ErrorBoundary></ReviewAccess>
            </main>
          </Panel>

          {!isMobile && (
            <>
              <PanelResizeHandle
                disabled={hideArtifacts}
                className={!hideArtifacts ? 'group relative w-1.5 bg-gray-200 hover:bg-blue-500 active:bg-blue-600 transition-colors cursor-col-resize hidden md:flex items-center justify-center z-10' : 'hidden'}
                onDoubleClick={() => panelGroupRef.current?.setLayout([70, 30])}
              >
                <div className="w-0.5 h-6 bg-gray-400/60 rounded-full group-hover:bg-white/80 pointer-events-none" />
              </PanelResizeHandle>
              <Panel
                className={hideArtifacts ? 'hidden' : ''}
                ref={artifactsPanelRef}
                id="artifacts-panel"
                defaultSize={collapsedPanelSize}
                minSize={15}
                maxSize={75}
                collapsible
                collapsedSize={collapsedPanelSize}
                onCollapse={handleArtifactsPanelCollapsed}
                onExpand={handleArtifactsPanelExpanded}
              >
                {canvasState.mode === 'canvas' && canvasState.artifact ? (
                  <ArtifactCanvas
                    artifact={canvasState.artifact}
                    onClose={canvasState.closeCanvas}
                    threadId={artifactsData.threadId}
                    siblings={canvasState.siblings}
                    onNavigate={canvasState.navigateTo}
                    onSendComments={handleSendComments}
                  />
                ) : canvasState.mode === 'browser' && canvasState.browserSessionId ? (
                  <BrowserSessionViewer
                    key={canvasState.browserSessionId}
                    onResume={(thread, session) => chatWindowRef.current?.resumeBrowser(thread, session) ?? false}
                    sessionId={canvasState.browserSessionId}
                    onClose={canvasState.closeBrowserSession}
                  />
                ) : (
                  <ArtifactsPanel
                    threadId={artifactsData.threadId}
                    uploads={artifactsData.uploads}
                    generatedDocs={artifactsData.generatedDocs}
                    generatedImages={artifactsData.generatedImages}
                    generatedPodcasts={artifactsData.generatedPodcasts}
                    generatedDiagrams={artifactsData.generatedDiagrams}
                    urlSources={artifactsData.urlSources}
                    onRemoveUpload={handleRemoveUpload}
                    onRemoveUrlSource={handleRemoveUrlSource}
                    onArtifactClick={(item: ArtifactCanvasItem, siblings: ArtifactCanvasItem[]) =>
                      canvasState.openCanvas(item, siblings)
                    }
                    collapsed={isArtifactsPanelCollapsed}
                    onCollapseChange={handleArtifactsPanelCollapseChange}
                  />
                )}
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>

      {/* Mobile-only: FABs and full-page menus */}
      {isMobile && (
        <>
          {canvasState.mode === 'browser' && canvasState.browserSessionId ? (
            <div className="fixed inset-0 z-50 bg-gray-900">
              <BrowserSessionViewer
                key={canvasState.browserSessionId}
                onResume={(thread, session) => chatWindowRef.current?.resumeBrowser(thread, session) ?? false}
                sessionId={canvasState.browserSessionId}
                onClose={canvasState.closeBrowserSession}
              />
            </div>
          ) : canvasState.mode === 'canvas' && canvasState.artifact ? (
            <MobileArtifactCanvas
              artifact={canvasState.artifact}
              onClose={canvasState.closeCanvas}
              threadId={artifactsData.threadId}
              siblings={canvasState.siblings}
              onNavigate={canvasState.navigateTo}
              onSendComments={handleSendComments}
            />
          ) : (
            <MobileArtifactsMenu
              threadId={artifactsData.threadId}
              uploads={artifactsData.uploads}
              generatedDocs={artifactsData.generatedDocs}
              generatedImages={artifactsData.generatedImages}
              generatedPodcasts={artifactsData.generatedPodcasts}
              urlSources={artifactsData.urlSources}
              onRemoveUpload={handleRemoveUpload}
              onRemoveUrlSource={handleRemoveUrlSource}
              onArtifactClick={(item: ArtifactCanvasItem, siblings: ArtifactCanvasItem[]) =>
                canvasState.openCanvas(item, siblings)
              }
            />
          )}
        </>
      )}

    </div>
  );
}

// Main export wraps content in MobileMenuProvider + Suspense.
// Suspense is required by Next.js App Router because HomeContent now calls
// useSearchParams() (Phase 2.3 share-target prefill).
export default function ChatWorkspace(props: Props) {
  return (
    <MobileMenuProvider>
      <Suspense fallback={null}>
        <HomeContent {...props} />
      </Suspense>
    </MobileMenuProvider>
  );
}
