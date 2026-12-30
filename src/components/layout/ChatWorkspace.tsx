'use client';
import {rememberThread,returningThread} from '@/hooks/useChatRun';
import {Layout as SiteLayout} from '@/app/sites/VisualReview';

import { useDesktopChat } from '@/components/chat/DesktopChat';
import { useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import type { ReaderPosition } from '@/components/mobile/PhoneReader';
import { usePhoneChat } from '@/components/mobile/PhoneChat';
import { Files, ChevronDown, History, Plus, SquarePen } from 'lucide-react';
import ChatSplitter, { clampWidth, DIVIDER, MIN_ARTIFACTS, MIN_CHAT, useLayoutWidth, usePanelPreference } from './ChatSplitter';
import Portal from '@/components/ui/Portal';
import MobileMenuDrawer from '@/components/ui/MobileMenuDrawer';
import ChatCleanup from '@/components/chat/ChatCleanup';
import ChatWindow, { type ChatWindowRef } from '@/components/chat/ChatWindow';
import ThreadSidebar from '@/components/layout/ThreadSidebar';

import ArtifactsPanel from '@/components/chat/ArtifactsPanel';
import {ReviewAccess} from '@/components/reviews/Chat';
import ArtifactCanvas from '@/components/chat/ArtifactCanvas';
import BrowserSessionViewer from '@/components/chat/viewers/BrowserSessionViewer';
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
type Props = { defaultPanelArea?: number; scope: string; visible: boolean; onThreadChange: (id?: string) => void };

function HomeContent({scope, visible, onThreadChange, defaultPanelArea}: Props) {
  const chatWindowRef = useRef<ChatWindowRef>(null);
  const [desktopLayoutRef, layoutWidth] = useLayoutWidth();
  const files = usePanelPreference('artifacts');
  const viewer = usePanelPreference('viewer');

  // Phase 2.3: read a shared payload from the Android share sheet
  // (redirected here by /api/share-target). Memoize so the value is stable
  // across re-renders; the MessageInput only consumes it once.
  const searchParams = useSearchParams();
  // The reviewed prompt stays in this tab. Only a disposable lookup key
  // travels in the URL. The composer still requires the user to send it.
  const [siteReview,setSiteReview]=useState<{id:string;version:number;revision:string}>();
  const [siteDraft, setSiteDraft] = useState<string>();
  useEffect(() => {
    const key = searchParams.get('siteEdit');
    if (!key || !/^[a-f0-9-]{36}$/.test(key)) return;
    const draft = sessionStorage.getItem('site-edit:' + key);
    if (draft) {
      sessionStorage.removeItem('site-edit:' + key);
      setSiteDraft(draft);
      const preview=sessionStorage.getItem('site-preview:'+key);
      sessionStorage.removeItem('site-preview:'+key);
      if(preview)try{setSiteReview(JSON.parse(preview));}catch{/* Ignore malformed handoffs. */}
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
  const positions = useMemo(() => new Map<string, ReaderPosition>(), [activeThread?.id]);
  const [userSubscriptions, setUserSubscriptions] = useState<UserSubscription[]>([]);
  const [brandingName, setBrandingName] = useState<string>('AI Assistant');
  const [brandingSubtitle, setBrandingSubtitle] = useState<string>('Ask questions about policy documents');
  const [globalWelcome, setGlobalWelcome] = useState<WelcomeConfig>({});
  const [globalStarterPrompts, setGlobalStarterPrompts] = useState<StarterPrompt[]>([]);
  const phone = usePhoneChat();
  const desktop = !!useDesktopChat();
  const isMobile = useIsMobile();
  const mobileMenu = useMobileMenuOptional();
  const closeMenus = mobileMenu?.closeAllMenus;
  const phoneActive = !!phone;
  useEffect(() => () => { if (phoneActive) closeMenus?.(); }, [phoneActive, closeMenus]);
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
  // A draft comment can remain attached while the viewport changes. Keep
  // ownership with that thread until sent or removed, even after rotation.
  const [commentThread, setCommentThread] = useState<string>();

  // A preview has its own size. Closing it returns to the exact list or rail the user left.
  const viewing = !!siteReview || canvasState.mode === 'browser' || canvasState.mode === 'canvas';
  const panel = viewing ? viewer : files;
  const maxRight = Math.max(MIN_ARTIFACTS, layoutWidth - MIN_CHAT - DIVIDER);
  // Base the default on the window, so dragging navigation only moves the left divider.
  const fraction = canvasState.mode === 'browser' ? 0.60 : viewing ? 0.66 : 0.32;
  const panelWidth = panel.collapsed ? COLLAPSED_PANEL_WIDTH_PX
    : clampWidth(panel.width ?? (defaultPanelArea ?? layoutWidth) * fraction, MIN_ARTIFACTS, maxRight);

  const { closeBrowserSession } = canvasState;
  const previousThread = useRef(activeThread?.id);
  useEffect(() => {
    if (previousThread.current !== activeThread?.id && canvasState.mode === 'browser') closeBrowserSession();
    if (desktop && previousThread.current !== activeThread?.id && canvasState.mode === 'canvas'
        && ['docx','pptx'].includes(canvasState.artifact?.artifactType ?? '')) canvasState.closeCanvas();
    if(previousThread.current && previousThread.current!==activeThread?.id)setSiteReview(undefined);
    previousThread.current = activeThread?.id;
  }, [activeThread?.id, desktop, canvasState.mode, canvasState.artifact, canvasState.closeCanvas, closeBrowserSession]);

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
  const [pendingFile, setPendingFile] = useState<string>();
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

  const hideArtifacts = !activeThread && !viewing;
  const [chooseFiles, setChooseFiles] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const closeThreads = mobileMenu?.closeThreadsMenu;
  const closeHistory = useCallback(() => {
    setChooseFiles(false);
    closeThreads?.();
  }, [closeThreads]);
  const [restoring,setRestoring]=useState<string>();
  const navigation=useRef(0);
  const handleThreadSelect = useCallback((thread: Thread | null) => {
    navigation.current++;
    setRestoring(undefined);
    rememberThread(scope,thread?.id??null);
    if (chooseFiles && thread) setShowFiles(true);
    setActiveThread(thread);
    closeHistory();
  }, [chooseFiles, closeHistory,scope]);

  useEffect(() => {
    onThreadChange?.(activeThread?.id);
  }, [activeThread?.id, onThreadChange]);

  const requestedThread = searchParams.get('thread');
  const opened = useRef(false);
  const specialLink=!!(shareDraft || searchParams.get('siteEdit') || searchParams.get('devReview') || searchParams.get('files'));
  useEffect(()=>{
    if (!visible || opened.current) return;
    opened.current=true;
    if (!requestedThread && !specialLink) setRestoring(returningThread(scope)??undefined);
  },[visible,requestedThread,specialLink,scope]);

  useEffect(() => {
    if (requestedThread && new URL(window.location.href).searchParams.get('thread')!==requestedThread) return;
    const id=requestedThread || restoring;
    if (!visible || !id || id===activeThread?.id) return;
    const epoch=navigation.current;
    let pending=false;
    let controller:AbortController|undefined;
    let retry: ReturnType<typeof setTimeout>;
    let disposed=false;
    const current=()=>!disposed && epoch===navigation.current;
    const load=async()=>{
      if(!current()||pending)return;
      pending=true;
      clearTimeout(retry);
      controller=new AbortController();
      const timeout=setTimeout(()=>controller?.abort(),8000);
      try {
        const response=await fetch('/api/threads/'+encodeURIComponent(id),{signal:controller.signal,cache:'no-store'});
        if(!current())return;
        if(response.redirected || response.status===401) {
          window.location.assign('/auth/signin?callbackUrl='+encodeURIComponent('/chat?thread='+encodeURIComponent(id)));
          return;
        }
        if([403,404].includes(response.status)) {
          rememberThread(scope,null);
          setRestoring(undefined);
          if(requestedThread)window.alert('This conversation is unavailable.');
          return;
        }
        if(!response.ok)throw Error();
        const next=await response.json();
        if(!current()||next.id!==id)return;
        navigation.current++;
        setActiveThread(next);
        setRestoring(undefined);
        rememberThread(scope,id);
        if(requestedThread && next.chatRun?.state!=='running')window.history.replaceState(window.history.state,'','/chat');
      } catch {
        if(current())retry=setTimeout(load,3000);
      } finally { clearTimeout(timeout);pending=false; }
    };
    void load();
    window.addEventListener('online',load);
    return () => { disposed=true;controller?.abort();clearTimeout(retry);window.removeEventListener('online',load); };
  }, [visible, requestedThread, restoring,scope,activeThread?.id]);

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
      else files.change(files.width);
      setShowFiles(false);
    }
  }, [showFiles, visible, activeThread, artifactsData.threadId, isMobile, mobileMenu, canvasState, closeBrowserSession, files]);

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

  // Update the picker as files arrive without replacing the open reader.
  const current = canvasState.artifact;
  const liveFiles = desktop && current && ['docx', 'pptx'].includes(current.artifactType)
    && viewableCanvasSiblings.some(item => item.artifactId === current.artifactId && item.source?.kind === current.source?.kind);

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
    if (phoneActive || desktop) setCommentThread(activeThread?.id);
    setPendingArtifactComments(prev => [...prev, ...comments.filter(comment => !prev.some(existing => existing.commentId === comment.commentId))]);
  }, [phoneActive, desktop, activeThread?.id]);

  const handleRemoveArtifactComment = useCallback((commentId: string) => {
    setPendingArtifactComments(prev => prev.filter(c => c.commentId !== commentId));
  }, []);

  const handleClearArtifactComments = useCallback(() => {
    setCommentThread(undefined);
    setPendingArtifactComments([]);
  }, []);

  useEffect(() => {
    if (commentThread && commentThread !== activeThread?.id) handleClearArtifactComments();
  }, [activeThread?.id, commentThread, handleClearArtifactComments]);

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
    <div data-phone-chat={phone ? 'true' : undefined} className={phone
      ? 'flex h-dvh min-h-0 flex-col bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
      : 'flex h-[calc(100dvh-7.25rem-env(safe-area-inset-top))] min-h-0 flex-col bg-white md:h-[calc(100dvh-4rem-env(safe-area-inset-top))]'}>
      {phone ? <header className={'flex items-center px-3 py-1.5 text-slate-700 shrink-0 ' + (activeThread ? 'border-b border-slate-100' : '')}>
        <button aria-label="Chat, open workspace menu" aria-haspopup="dialog" onClick={phone.openWorkspace}
          className="flex min-h-11 items-center gap-1 px-2 text-lg font-semibold text-slate-900">
          Chat <ChevronDown size={17}/>
        </button>
        <div className="ml-auto flex items-center">
          {activeThread && activeThread.id === artifactsData.threadId &&
            (pendingFile || artifactsData.generatedDocs.length > 0 || viewableCanvasSiblings.length > 0 || artifactsData.urlSources.length > 0) &&
            <button type="button" onClick={mobileMenu?.openArtifactsMenu}
              className="flex min-h-11 items-center gap-1 px-2 text-sm font-semibold text-blue-700">
              <Files size={18}/> Files
            </button>}
          <button aria-label="Recent chats" onClick={mobileMenu?.openThreadsMenu}
            className="flex min-h-11 min-w-11 items-center justify-center gap-2 px-2 text-sm">
            <History size={19}/>{!activeThread && 'Recent chats'}
          </button>
          {activeThread && <button aria-label="New chat" className="grid size-11 place-items-center" onClick={()=>handleThreadSelect(null)}>
            <SquarePen size={19}/>
          </button>}
        </div>
      </header> :
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 px-4 text-sm text-slate-600 md:px-7 md:pt-3">
        <button type="button" onClick={()=>handleThreadSelect(null)} className="flex min-h-11 items-center gap-1 hover:text-blue-700">
          <Plus size={16}/> New chat
        </button>
        <span className="hidden min-w-0 truncate font-medium md:block">{activeThread?.title}</span>
        <button type="button" className="flex min-h-11 items-center gap-2 hover:text-blue-700" onClick={mobileMenu?.openThreadsMenu}>
          <History size={16}/> Recent chats
        </button>
      </div>}
      {!phone && visible && <ChatCleanup noticeOnly current={activeThread?.id} onDeleted={()=>handleThreadSelect(null)}/>}
      {mobileMenu?.isThreadsMenuOpen && visible && <Portal><MobileMenuDrawer isOpen historyDrawer onClose={closeHistory} title={chooseFiles?"Choose a chat to see its files":"Recent chats"} side="left">
        <ThreadSidebar historyOnly onThreadSelect={handleThreadSelect} selectedThreadId={activeThread?.id}
          onThreadEdited={chat => setActiveThread(current => current?.id === chat.id ? { ...current, ...chat } : current)} />
      </MobileMenuDrawer></Portal>}
      {/* Content area */}
      <div ref={desktopLayoutRef} className="flex flex-1 min-h-0 overflow-hidden">
        <main data-panel-id="chat-main" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          {restoring && !activeThread && <p role="status" className="px-4 py-2 text-sm text-blue-700">Checking progress…</p>}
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
              onPendingFile={phone ? setPendingFile : undefined}
              onInputFocus={handleInputFocus}
              onInputBlur={handleInputBlur}
              initialDraft={siteDraft ?? shareDraft}
              onOpenCanvas={handleOpenCanvas}
              artifactComments={commentThread && commentThread !== activeThread?.id ? [] : pendingArtifactComments}
              onRemoveArtifactComment={handleRemoveArtifactComment}
              onClearArtifactComments={handleClearArtifactComments}
              browserSessionId={canvasState.browserSessionId}
              onBrowserSessionStarted={canvasState.openBrowserSession}
            />
          </ErrorBoundary></ReviewAccess>
        </main>
        {/* Keep the same viewer mounted when the side panel becomes a full-screen overlay. */}
        {(!isMobile || viewing) && (
          <>
            {!isMobile && !hideArtifacts && (
              <ChatSplitter side="right" label="Resize artifacts" controls="artifacts-panel"
                width={panelWidth} min={MIN_ARTIFACTS} max={maxRight} onResize={panel.change}
                onCollapse={viewing ? undefined : () => files.change(files.width, true)} />
            )}
            <div id="artifacts-panel" data-panel-id="artifacts-panel" style={isMobile ? undefined : { width: panelWidth }}
              className={isMobile
                ? 'fixed inset-0 z-50 h-dvh w-screen overflow-hidden bg-white'
                : hideArtifacts ? 'hidden' : 'min-w-0 shrink-0 overflow-hidden'}>
              {siteReview&&canvasState.mode!=='canvas'&&canvasState.mode!=='browser'?(
                <section className="h-full overflow-auto bg-white p-4 text-slate-800">
                  <button type="button" className="float-right rounded border px-3 py-2" onClick={()=>setSiteReview(undefined)}>Close preview</button>
                  <h2 className="font-bold">Private draft layout</h2>
                  <p className="mb-4 break-all text-xs">{siteReview.revision}</p>
                  <SiteLayout project={siteReview} revision={siteReview.revision} path="index.html" device={isMobile?'Mobile':'Desktop'}/>
                </section>
              ):canvasState.mode === 'canvas' && canvasState.artifact ? (
                <ArtifactCanvas
                  artifact={canvasState.artifact}
                  onClose={canvasState.closeCanvas}
                  positions={phone || desktop ? positions : undefined}
                  onSwitchFile={phone ? () => {
                    canvasState.closeCanvas();
                    mobileMenu?.openArtifactsMenu();
                  } : undefined}
                  threadId={artifactsData.threadId}
                  siblings={liveFiles ? viewableCanvasSiblings : canvasState.siblings}
                  onNavigate={liveFiles ? i => handleOpenCanvas(viewableCanvasSiblings[i]) : canvasState.navigateTo}
                  onSendComments={handleSendComments}
                  onDetachComment={desktop ? handleRemoveArtifactComment : undefined}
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
                  collapsed={files.collapsed}
                  onCollapseChange={collapsed => files.change(files.width, collapsed)}
                />
              )}
            </div>
          </>
        )}
      </div>

      {isMobile && !viewing && (
        <MobileArtifactsMenu
          pendingFile={pendingFile}
          diagrams={artifactsData.generatedDiagrams}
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
