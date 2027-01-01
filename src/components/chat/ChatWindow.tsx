'use client';
import {PresentationTarget} from './PresentationTarget';
import {type DeckLabel} from '@/lib/pptxgen/selection';
import {useChatRun,rememberThread} from '@/hooks/useChatRun';
import {keepPrompt,forgetPrompt} from '@/lib/chat-runs/draft';
import { readEffort } from '@/lib/effort';

import { Fragment, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import dynamic from 'next/dynamic';
import { RefreshCw } from 'lucide-react';
import type { Message, MessageMetadata, Thread, UserSubscription, Source, MessageVisualization, GeneratedDocumentInfo, GeneratedImageInfo, UrlSource, ChatPreferences, DiagramHint, PodcastHint, StarterPrompt, AgentResponseInfo, ArtifactCanvasItem, ArtifactComment, ThreadUploadItem } from '@/types';
import { DEFAULT_CHAT_PREFERENCES } from '@/types/stream';
import { resolveCssLengthToPixels, MOBILE_TOP_CLEARANCE } from '@/lib/mobile-layout';
import { resolveChatCategoryId } from '@/lib/chat-category';
import { EDGE_TO_EDGE_MOBILE_HEADER } from '@/lib/feature-flags';
import MessageBubble from './MessageBubble';
import SkeletonMessage, { CompactSkeletonMessage } from './SkeletonMessage';
import MessageInput from './MessageInput';
import type { ChatMode } from './ModeToggle';
import { PendingFile } from '@/components/mobile/PhoneFileRow';
import BotIcon from '@/components/ui/BotIcon';
import { useDesktopChat } from './DesktopChat';
import { usePhoneChat } from '@/components/mobile/PhoneChat';
import CategoryChip from './CategoryChip';
import AttachmentChipsRow from './AttachmentChipsRow';

import ProcessingIndicator from './ProcessingIndicator';

import { useStreamingChat } from '@/hooks/useStreamingChat';
import { useThreadSources } from '@/hooks/useThreadSources';
import SourcePolicyControls from './SourcePolicyControls';
import { useScrollHide } from '@/hooks/useScrollHide';
import { useScrollMemory } from '@/hooks/useScrollMemory';
import { useChatArtifacts } from '@/hooks/useChatArtifacts';
import { useThreadOutputs } from '@/hooks/useThreadOutputs';
import { useIsTouchDevice } from '@/hooks/useIsTouchDevice';
import { useMobileMenuOptional } from '@/contexts/MobileMenuContext';
import ErrorBoundary from '@/components/ErrorBoundary';
import ChatSummaryBanner from './ChatSummaryBanner';
import ChatWelcome from './ChatWelcome';
import ScrollNavButtons from './ScrollNavButtons';

// Lazy-load heavy conditional components that only render during specific streaming states
const SubagentPanel = dynamic(() => import('./SubagentPanel'), { ssr: false, loading: () => <div className="h-24 animate-pulse bg-gray-100 rounded-lg mb-3" /> });
const HitlClarificationCard = dynamic(() => import('./HitlClarificationCard'), { ssr: false, loading: () => <div className="h-32 animate-pulse bg-gray-100 rounded-lg mb-3" /> });
const PlanApprovalCard = dynamic(() => import('./PlanApprovalCard'), { ssr: false, loading: () => <div className="h-40 animate-pulse bg-gray-100 rounded-lg mb-3" /> });
const SubagentApprovalCard = dynamic(() => import('./SubagentApprovalCard'), { ssr: false, loading: () => <div className="h-32 animate-pulse bg-gray-100 rounded-lg mb-3" /> });


interface WelcomeConfig {
  title?: string;
  message?: string;
}

interface ChatWindowProps {
  visible: boolean;
  draftScope: string;
  activeThread?: Thread | null;
  onThreadCreated?: (thread: Thread) => void;
  userSubscriptions?: UserSubscription[];
  brandingName?: string;
  brandingSubtitle?: string;
  globalWelcome?: WelcomeConfig;
  categoryWelcome?: WelcomeConfig;
  globalStarterPrompts?: StarterPrompt[];
  onPendingFile?: (kind?: string) => void;
  // Callbacks for artifacts data
  onArtifactsChange?: (data: {
    threadId: string | null;
    uploads: ThreadUploadItem[];
    generatedDocs: GeneratedDocumentInfo[];
    generatedImages: GeneratedImageInfo[];
    generatedPodcasts: PodcastHint[];
    generatedDiagrams: DiagramHint[];
    urlSources: UrlSource[];
  }) => void;
  // Callbacks for input focus (mobile sidebar hiding)
  onInputFocus?: () => void;
  onInputBlur?: () => void;
  // Share-target prefill (Phase 2.3) — seeds the composer from the Android
  // share sheet. Passed through to MessageInput.initialDraft.
  initialDraft?: string;
  /**
   * Open a chat artifact in the Artifact Canvas side panel. Threaded down to
   * MessageBubble for document actions and rendered diagram-body activation.
   * Diagram callers may provide message-local siblings for Canvas navigation.
   */
  onOpenCanvas?: (item: ArtifactCanvasItem, siblings?: ArtifactCanvasItem[]) => void;
  /** Artifact comments attached to the pending message (Phase 2a Path A). */
  artifactComments?: ArtifactComment[];
  onRemoveArtifactComment?: (commentId: string) => void;
  /** Called after a message is sent so the parent can clear pending comments. */
  onClearArtifactComments?: () => void;
  browserSessionId?: string | null;
  /** Called when a remote browser session starts — the parent opens the browser panel. */
  onBrowserSessionStarted?: (sessionId: string) => void;
}

// Ref interface for external control
export interface ChatWindowRef {
  resumeBrowser: (ownerThread: string, sessionId: string) => boolean;
  removeUpload: (filename: string) => void;
  removeUrlSource: (filename: string) => void;
}

interface ThreadSummary {
  summary: string;
  messagesSummarized: number;
  createdAt: string;
}

// Fallback UI for MessageInput when it crashes — defined outside component
// so React does not unmount/remount it on every parent render.
function InputFallback() {
  return (
    <div className="p-4 bg-gray-50 border-t border-gray-200 text-center">
      <p className="text-sm text-gray-500 mb-2">Input unavailable — please refresh the page</p>
      <button
        onClick={() => window.location.reload()}
        className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors"
      >
        Refresh
      </button>
    </div>
  );
}

const ChatWindow = forwardRef<ChatWindowRef, ChatWindowProps>(function ChatWindow({
  activeThread,
  visible,
  draftScope,
  onThreadCreated,
  userSubscriptions = [],
  brandingName = 'AI Assistant',
  brandingSubtitle,
  globalWelcome,
  categoryWelcome,
  globalStarterPrompts,
  onArtifactsChange,
  onPendingFile,
  onInputFocus,
  onInputBlur,
  initialDraft,
  onOpenCanvas,
  artifactComments = [],
  onRemoveArtifactComment,
  onClearArtifactComments,
  browserSessionId,
  onBrowserSessionStarted,
}, ref) {
  const phone = usePhoneChat();
  const desktop = useDesktopChat();
  const identity = phone || desktop;
  const [htmlResume, setHtmlResume] = useState<{
    messageId:string; kind:'book'|'report'|'artifact'; label?:string; completed:number; total:number; model:string; busy:boolean
  } | null>(null);
  const [deckChoice,chooseDeck]=useState<DeckLabel>();
  const [deckIntent,setDeckIntent]=useState(false);
  const [deckRefresh,refreshDecks]=useState(0);
  const submittedDeck=useRef<DeckLabel|undefined>(undefined);
  const [messages, setMessages] = useState<Message[]>([]);
  const [uploads, setUploads] = useState<ThreadUploadItem[]>([]);
  const [pendingUploads, setPendingUploads] = useState<string[]>([]);
  const [urlSources, setUrlSources] = useState<UrlSource[]>([]);
  const [pendingUrlSources, setPendingUrlSources] = useState<UrlSource[]>([]);
  const [showSummaryDetails, setShowSummaryDetails] = useState(false);
  const [summaryData, setSummaryData] = useState<ThreadSummary | null>(null);
  const [archivedMessages, setArchivedMessages] = useState<Message[]>([]);
  const [starterPrompts, setStarterPrompts] = useState<StarterPrompt[]>([]);
  const [loadingStarters, setLoadingStarters] = useState(false);
  const [fetchedCategoryWelcome, setFetchedCategoryWelcome] = useState<WelcomeConfig | null>(null);

  // Load chat preferences from localStorage on mount, with validation
  const [chatPreferences, setChatPreferencesState] = useState<ChatPreferences>(() => {
    if (typeof window === 'undefined') return DEFAULT_CHAT_PREFERENCES;
    try {
      const saved = localStorage.getItem('policybot:pref:chatSettings');
      if (saved) {
        const parsed = JSON.parse(saved);
        // Validate and merge with defaults
        return {
          browserMode: ['desktop','cloud','off'].includes(parsed.browserMode) ? parsed.browserMode : 'auto',
          webSearchEnabled: typeof parsed.webSearchEnabled === 'boolean' ? parsed.webSearchEnabled : DEFAULT_CHAT_PREFERENCES.webSearchEnabled,
          targetLanguage: typeof parsed.targetLanguage === 'string' ? parsed.targetLanguage : DEFAULT_CHAT_PREFERENCES.targetLanguage,
          responseTone: typeof parsed.responseTone === 'string' ? parsed.responseTone : DEFAULT_CHAT_PREFERENCES.responseTone,
          verbosity: parsed.verbosity === 'brief' || parsed.verbosity === 'detailed' ? parsed.verbosity : DEFAULT_CHAT_PREFERENCES.verbosity,
          customToneName: typeof parsed.customToneName === 'string' ? parsed.customToneName : undefined,
          customToneInstruction: typeof parsed.customToneInstruction === 'string' ? parsed.customToneInstruction : undefined,
          showSources: typeof parsed.showSources === 'boolean' ? parsed.showSources : DEFAULT_CHAT_PREFERENCES.showSources,
          showCitationTrajectory: typeof parsed.showCitationTrajectory === 'boolean' ? parsed.showCitationTrajectory : DEFAULT_CHAT_PREFERENCES.showCitationTrajectory,
          effortMode: readEffort(parsed.effortMode, parsed.thinkingEnabled),
          thinkingEnabled: typeof parsed.thinkingEnabled === 'boolean' ? parsed.thinkingEnabled : DEFAULT_CHAT_PREFERENCES.thinkingEnabled,
        };
      }
    } catch {
      // Invalid JSON, fall back to defaults
    }
    return DEFAULT_CHAT_PREFERENCES;
  });

  // Persist chat preferences to localStorage on change
  const setChatPreferences = useCallback((prefs: ChatPreferences | ((prev: ChatPreferences) => ChatPreferences)) => {
    setChatPreferencesState(prev => {
      const rawPrefs = typeof prefs === 'function' ? prefs(prev) : prefs;
      // Source policy is thread-owned, never part of cross-thread browser preferences.
      const { sourcePolicy: transientSourcePolicy, sourcePolicyRevision: _revision, ...cleanPrefs } = rawPrefs;
      const newPrefs = { ...cleanPrefs, webSearchEnabled: transientSourcePolicy?.mode === 'selected' ? prev.webSearchEnabled : cleanPrefs.webSearchEnabled };
      try {
        localStorage.setItem('policybot:pref:chatSettings', JSON.stringify({...newPrefs,desktopGrant:undefined}));
      } catch {
        // localStorage may be unavailable or full
      }
      return newPrefs;
    });
  }, []);
  const [autonomousAdminDisabled, setAutonomousAdminDisabled] = useState(false);
  const [displaySettings, setDisplaySettings] = useState({ sourcesEnabled: true, citationTrajectoryEnabled: true });
  const [pendingCategoryId, setPendingCategoryId] = useState<number | null>(null);
  const [pendingModelId, setPendingModelId] = useState<string | null>(null);
  const [lastAutoPick, setLastAutoPick] = useState<string | null>(null);

  // Compute dynamic header based on subscriptions
  const getHeaderInfo = () => {
    const activeSubscriptions = userSubscriptions.filter(s => s.isActive);

    if (activeSubscriptions.length === 0) {
      return {
        title: brandingName,
        subtitle: brandingSubtitle || `Ask questions about policy documents`,
      };
    } else if (activeSubscriptions.length === 1) {
      const categoryName = activeSubscriptions[0].categoryName;
      return {
        title: `${categoryName} Assistant`,
        subtitle: brandingSubtitle || `Ask questions about ${categoryName}`,
      };
    } else {
      return {
        title: brandingName,
        subtitle: brandingSubtitle || 'Ask a question or choose a category.',
      };
    }
  };

  const headerInfo = getHeaderInfo();

  // Compute welcome screen content
  const getWelcomeContent = () => {
    if (fetchedCategoryWelcome?.title || fetchedCategoryWelcome?.message) {
      return {
        title: fetchedCategoryWelcome.title || `Welcome to ${headerInfo.title}`,
        message: fetchedCategoryWelcome.message || headerInfo.subtitle,
      };
    }
    if (categoryWelcome?.title || categoryWelcome?.message) {
      return {
        title: categoryWelcome.title || `Welcome to ${headerInfo.title}`,
        message: categoryWelcome.message || headerInfo.subtitle,
      };
    }
    if (globalWelcome?.title || globalWelcome?.message) {
      return {
        title: globalWelcome.title || `Welcome to ${headerInfo.title}`,
        message: globalWelcome.message || headerInfo.subtitle,
      };
    }
    return {
      title: `Welcome to ${headerInfo.title}`,
      message: headerInfo.subtitle,
    };
  };

  const welcomeContent = getWelcomeContent();
  const [loading, setLoading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null);
  useEffect(() => {
    setChatPreferencesState(prev => prev.desktopGrant ? {...prev, desktopGrant: undefined, browserMode:'off'} : prev);
  }, [threadId]);

  const [isScrolledUp, setIsScrolledUp] = useState(false);
  // Height of the bottom spacer that keeps the new user message pinned to the
  // top of the viewport during streaming. Collapses automatically once the
  // streaming response grows past the visible area.
  const [bottomSpacerHeight, setBottomSpacerHeight] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  // Anchor placed just before the streaming content — scrolled to top on send
  const newTurnAnchorRef = useRef<HTMLDivElement>(null);
  // Ref on the .streaming-live div — measured to decide when to collapse spacer
  const streamingLiveRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  // Latch: once the user scrolls up during streaming, pause auto-scroll for the
  // rest of that turn. Reset on every new send.
  const streamScrollPausedRef = useRef(false);
  // Guard: true while we are programmatically setting scrollTop. Prevents the
  // scroll handler from treating our own scroll as a "user scrolled up" event
  // and fighting it (infinite-scroll / jump-to-top bug).
  const programmaticScrollRef = useRef(false);

  // Mobile scroll-based hiding
  const { isHidden: isScrollingDown, onScroll: onScrollHide } = useScrollHide();
  const mobileMenu = useMobileMenuOptional();
  const isTouchDevice = useIsTouchDevice();

  // Scroll position tracking for ScrollNavButtons
  const [scrollPos, setScrollPos] = useState({ top: 0, height: 0, clientHeight: 0 });
  // Unread turn counter — increments when streaming content arrives while the
  // user is scrolled up; resets to 0 once they scroll back to the bottom.
  const [unreadTurns, setUnreadTurns] = useState(0);
  const prevMessageCountRef = useRef(0);

  // Per-thread scroll position memory
  const { saveScroll, restoreScroll, confirmRestore, cancelRestore } = useScrollMemory(messagesContainerRef, draftScope);

  // Sync scroll state to mobile menu context
  useEffect(() => {
    mobileMenu?.setScrollingDown(isScrollingDown);
  }, [isScrollingDown, mobileMenu]);


  // Streaming chat hook
  const handleStreamComplete = useCallback((
    messageId: string,
    content: string,
    sources: Source[],
    visualizations: MessageVisualization[],
    documents: GeneratedDocumentInfo[],
    images: GeneratedImageInfo[],
    _diagrams: DiagramHint[],
    podcasts: PodcastHint[],
    metadata?: MessageMetadata,
    thinkingContent?: string,
    agentResponses?: AgentResponseInfo[],
    userMessageId?: string
  ) => {
    acknowledgePrompt();
    clearRun();
    if(documents.some(doc=>doc.fileType==='pptx')){
      const submitted=submittedDeck.current;
      chooseDeck(old=>old===submitted?undefined:old);
      refreshDecks(n=>n+1);
    }
    const assistantMessage: Message = {
      id: messageId,
      role: 'assistant',
      content,
      sources: sources.length > 0 ? sources : undefined,
      visualizations: visualizations.length > 0 ? visualizations : undefined,
      generatedDocuments: documents.length > 0 ? documents : undefined,
      generatedImages: images.length > 0 ? images : undefined,
      generatedDiagrams: _diagrams.length > 0 ? _diagrams : undefined,
      generatedPodcasts: podcasts.length > 0 ? podcasts : undefined,
      agentResponses: agentResponses && agentResponses.length > 0 ? agentResponses : undefined,
      timestamp: new Date(),
      metadata,
      thinkingContent,
    };
    setMessages(prev => {
      // Guard against race condition where loadThread already added this message
      if (prev.some(m => m.id === messageId)) return prev;
      let base = prev;
      // Reconcile the locally-generated user message id (user-<ts>) with the
      // server-persisted id so regenerate/edit truncation can target a real
      // DB row on subsequent turns.
      if (userMessageId) {
        for (let i = base.length - 1; i >= 0; i--) {
          const m = base[i];
          if (m.role === 'user' && m.id.startsWith('user-')) {
            if (m.id !== userMessageId) {
              base = base.map((msg, idx) => idx === i ? { ...msg, id: userMessageId } : msg);
            }
            break;
          }
        }
      }
      return [...base, assistantMessage];
    });
    setLoading(false);
  }, []);

  const handleStreamError = useCallback((code: string, message: string) => {
    if ((code==='FETCH_ERROR' || code==='ALREADY_SUBMITTED') && reconnect()) {
      setLoading(false);
      return;
    }
    clearRun();
    setError(message);
    setLoading(false);
  }, []);

  // Swap the optimistic user-<ts> id of the latest user message for the real
  // DB id as soon as the server persists it (user_message_saved event). Runs
  // before generation starts, so stop/error paths are covered too — the 'done'
  // reconciliation in handleStreamComplete then becomes a no-op backup.
  const handleUserMessageSaved = useCallback((serverMessageId: string) => {
    acknowledgePrompt();
    setMessages(prev => {
      for (let i = prev.length - 1; i >= 0; i--) {
        const m = prev[i];
        if (m.role === 'user' && m.id.startsWith('user-')) {
          if (m.id === serverMessageId) return prev;
          // Completed strict-turn replay can name a user message already loaded.
          if (prev.some(existing => existing.id === serverMessageId)) return prev.filter((_, idx) => idx !== i);
          return prev.map((msg, idx) => idx === i ? { ...msg, id: serverMessageId } : msg);
        }
      }
      return prev;
    });
  }, []);

  const handleModelSwitch = useCallback((originalModel: string, newModel: string, _reason: string, message: string) => {
    // When Auto mode picks a model, store the display name for the selector subtitle
    if (originalModel === 'auto') {
      // Extract display name from the SSE message: "Auto-selected GPT-4o (tool preference)"
      const match = message.match(/^Auto-selected\s+(.+?)\s*\(/);
      setLastAutoPick(match ? match[1] : newModel);
    }
  }, []);

  const {
    state: streamingState,
    sendMessage: sendStreamingMessage,
    toggleProcessingDetails,
    reset: resetStreaming,
    stopGeneration,
    restoreProgress,
    flushNow,
    isStreamAlive,
    pausePlan,
    resumePlan,
    stopPlan,
    skipTask,
    approveSubagentTool,
  } = useStreamingChat({
    onComplete: handleStreamComplete,
    onError: handleStreamError,
    onModelSwitch: handleModelSwitch,
    onUserMessageSaved: handleUserMessageSaved,
    onBrowserSessionStarted,
  });

  // Always-current streaming flag for scroll handler (avoids recreating callback)
  const isStreamingRef = useRef(streamingState.isStreaming);
  isStreamingRef.current = streamingState.isStreaming;

  // Determine if we're in autonomous mode
  const runningFileTool = identity && streamingState.isStreaming
    ? streamingState.processingDetails.toolsExecuted.find(tool =>
        tool.status === 'running' && (phone ? ['pptx_gen','doc_gen','xlsx_gen'] : ['pptx_gen','doc_gen']).includes(tool.name))
    : undefined;
  const pendingFile = !runningFileTool ? undefined : runningFileTool.name === 'pptx_gen'
    ? 'presentation' : runningFileTool.name === 'xlsx_gen' ? 'spreadsheet' : 'document';
  useEffect(() => { onPendingFile?.(pendingFile); }, [onPendingFile, pendingFile]);

  const isAutonomousMode = Boolean(streamingState.autonomousPlan);

  // Fetch thread outputs from durable storage (survives summarization)
  const { outputs: threadOutputs } = useThreadOutputs(threadId, (htmlResume?.completed??0)+deckRefresh);
  const deckOutputs=threadOutputs.filter(o=>o.threadId===threadId&&o.fileType==='pptx');
  const [cleared,setCleared]=useState(false);
  const currentChoice=deckChoice??(deckIntent&&!cleared&&deckOutputs.length===1&&deckOutputs[0].presentation?.editable?deckOutputs[0].presentation:undefined);
  const invalidChoice=currentChoice&&!deckOutputs.some(o=>o.presentation?.editable&&o.presentation.revision===currentChoice.revision&&o.presentation.head===currentChoice.head);
  useEffect(()=>{chooseDeck(undefined);setCleared(false);setDeckIntent(false);submittedDeck.current=undefined;},[threadId]);
  useEffect(()=>{
    function select(e:Event){
      const {thread,output,repair}=(e as CustomEvent).detail;
      if(thread!==threadId)return;
      const row=threadOutputs.find(o=>o.threadId===threadId&&o.id===output);
      if(row?.presentation?.editable) {
        if(Array.isArray(repair)) {
          const event = new CustomEvent('chat:prepare-corrections', {
            cancelable:true, detail:{thread, pages:repair}
          });
          if(window.dispatchEvent(event)) return;
        }
        chooseDeck(row.presentation);
      }
      else setError('This presentation has no editable history. Reload the chat or request a new copy.');
    }
    window.addEventListener('chat:revise-presentation',select);
    return ()=>window.removeEventListener('chat:revise-presentation',select);
  },[threadId,threadOutputs]);
  const draftIntent=useCallback((yes:boolean)=>{
    setDeckIntent(yes);
    if(!yes)setCleared(false);
  },[]);

  // Compute aggregated artifacts (docs, images, podcasts) from messages + streaming state + thread outputs
  const { generatedDocs, generatedImages, generatedPodcasts } = useChatArtifacts({
    threadId,
    messages,
    uploads,
    urlSources,
    streamingState,
    threadOutputs,
    onArtifactsChange,
  });

  // Bring saved format and expiry back to older messages as well as the Files panel.
  const imagesByUrl = useMemo(() => new Map(generatedImages.map(image => [image.url, image])), [generatedImages]);
  const withImageMetadata = (message: Message) => message.generatedImages?.length ? {
    ...message,
    generatedImages: message.generatedImages.map(image => imagesByUrl.get(image.url) ?? image),
  } : message;

  // Fetch autonomous mode admin setting on mount
  useEffect(() => {
    fetch('/api/settings/autonomous')
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (data && typeof data.enabled === 'boolean') {
          setAutonomousAdminDisabled(!data.enabled);
        }
      })
      .catch(() => { /* default to enabled */ });

    // Fetch display settings (sources + citation trajectory)
    fetch('/api/settings/display')
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (data) {
          setDisplaySettings({
            sourcesEnabled: data.sourcesEnabled ?? true,
            citationTrajectoryEnabled: data.citationTrajectoryEnabled ?? true,
          });
        }
      })
      .catch(() => { /* default to enabled */ });
  }, []);

  // Effective display flags (admin override AND-gated with user preference)
  const effectiveShowSources = displaySettings.sourcesEnabled && chatPreferences.showSources;
  const sourceControls = useThreadSources(threadId, chatPreferences.webSearchEnabled);
  const effectiveShowCitationTrajectory = displaySettings.citationTrajectoryEnabled && chatPreferences.showCitationTrajectory;

  // Ref to track if a send is in progress (prevents race condition with activeThread change)
  const isSendingRef = useRef(false);

  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const loadVersion = useRef(0);
  const {view:runView,follow,restore,clear:clearRun,reconnect,current:watched}=useChatRun({
    scope:draftScope, thread:threadId, visible, flush:flushNow, alive:isStreamAlive,
    onAccepted:handleUserMessageSaved,
    onProgress:restoreProgress,
    onFinished(data,run) {
      loadVersion.current++;
      isSendingRef.current=false;
      resetStreaming();
      setLoading(false);
      setMessages(data.messages.map(m=>({...m,timestamp:new Date(m.timestamp)})));
      setHtmlResume(data.htmlResume??null);
      refreshDecks(n=>n+1);
      setError(run.state==='completed'?null:run.status);
    },
    onLost(reason) {
      isSendingRef.current=false;
      resetStreaming();
      setLoading(false);
      setError(reason);
    },
  });
  function acknowledgePrompt() {
    const target=watched.current;
    if(target) forgetPrompt(draftScope,target.threadId,target.submissionId);
  }

  const loadThread = useCallback(async (id: string, initial?:import('@/types').ThreadWithMessages) => {
    const version=++loadVersion.current;
    const current=()=>loadVersion.current===version && (initial?.id===id || threadIdRef.current===id);
    try {
      let data=initial;
      if (!data) {
        const response = await fetch('/api/threads/'+encodeURIComponent(id),{cache:'no-store'});
        if (!response.ok) throw Error();
        data = await response.json() as import('@/types').ThreadWithMessages;
      }
      if (!current()) return;
      setHtmlResume(data.htmlResume ?? null);
      setMessages(data.messages.map((m: Message) => ({...m,timestamp:new Date(m.timestamp)})));
      prevMessageCountRef.current = data.messages.length;
      setUnreadTurns(0);
      setUploads(Array.isArray(data.uploads) ? data.uploads : []);
      setError(null);
      restore(id,data);
    } catch {
      if(current()) setError('Could not load this conversation. Check your connection.');
    }
  }, [restore]);

  // Load thread messages when active thread changes
  useEffect(() => {
    // Creating the current thread also fires this effect. Detach the
    // reader only on a real navigation. The server continues independently.
    if (isSendingRef.current && !threadId && activeThread) return;

    // Guard: skip the re-run triggered by setThreadId() below. When threadId
    // already matches activeThread.id, the effect has already done its work.
    // Without this, the second run calls saveScroll() with the NEW threadId
    // but the OLD messages still in the DOM, corrupting the saved position.
    if (activeThread && threadId === activeThread.id) return;

    // Save scroll position of current thread before switching (only if different)
    if (threadId && threadId !== activeThread?.id) {
      saveScroll(threadId);
    }

    loadVersion.current++;
    isSendingRef.current=false;
    clearRun(false);
    setLoading(false);
    setError(null);
    resetStreaming();
    // Reset scroll-up flag so auto-scroll isn't skipped on the new thread
    setIsScrolledUp(false);

    // Reset pending uploads/sources and auto-pick when switching threads
    setPendingUploads([]);
    setPendingUrlSources([]);
    setLastAutoPick(null);

    if (activeThread) {
      setPendingModelId(null);
      setMessages([]);
      setThreadId(activeThread.id);
      // The cold-return lookup already loaded this thread, including messages.
      const initial = 'chatRun' in activeThread && 'messages' in activeThread
        ? activeThread as import('@/types').ThreadWithMessages : undefined;
      loadThread(activeThread.id,initial).then(() => {
        if(threadIdRef.current!==activeThread.id) return;
        // After messages load, scroll to the END (bottom) of the thread by default.
        // restoreScroll() will override with a saved position if one exists.
        const container = messagesContainerRef.current;
        if (container) {
          programmaticScrollRef.current = true;
          container.scrollTop = container.scrollHeight;
        }
        // Restore saved scroll position (overrides scroll-to-bottom if saved)
        restoreScroll(activeThread.id);
        // Reset guard after scroll events from both scrolls have settled
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            programmaticScrollRef.current = false;
          });
        });
      });
      if (activeThread.isSummarized) {
        loadSummaryData(activeThread.id);
      } else {
        setSummaryData(null);
        setArchivedMessages([]);
      }
    } else {
      setPendingModelId(null);
      setThreadId(null);
      setMessages([]);
      setUploads([]);
      setSummaryData(null);
      setArchivedMessages([]);
    }
  }, [activeThread, resetStreaming, loadThread, saveScroll, restoreScroll, threadId,clearRun]);

  // Load starter prompts and category welcome for single-category threads
  useEffect(() => {
    const loadCategoryData = async () => {
      if (!activeThread || messages.length > 0) {
        setStarterPrompts([]);
        setFetchedCategoryWelcome(null);
        return;
      }

      const categories = activeThread.categories || [];
      if (categories.length !== 1) {
        setStarterPrompts([]);
        setFetchedCategoryWelcome(null);
        return;
      }

      setLoadingStarters(true);
      try {
        const response = await fetch(`/api/categories/${categories[0].id}/prompt`);
        if (response.ok) {
          const data = await response.json();
          setStarterPrompts(data.starterPrompts || []);
          if (data.welcomeTitle || data.welcomeMessage) {
            setFetchedCategoryWelcome({
              title: data.welcomeTitle || undefined,
              message: data.welcomeMessage || undefined,
            });
          } else {
            setFetchedCategoryWelcome(null);
          }
        }
      } catch (err) {
        console.error('Failed to load category data:', err);
      } finally {
        setLoadingStarters(false);
      }
    };

    loadCategoryData();
  }, [activeThread, messages.length]);

  // Clear starters when messages are sent
  useEffect(() => {
    if (messages.length > 0) {
      setStarterPrompts([]);
    }
  }, [messages.length]);

  const loadSummaryData = async (id: string) => {
    try {
      const [summaryRes, archivedRes] = await Promise.all([
        fetch(`/api/threads/${id}/summary`),
        fetch(`/api/threads/${id}/archived`),
      ]);
      if (summaryRes.ok) {
        const data = await summaryRes.json();
        if (data.hasSummary && data.summary) {
          setSummaryData({
            summary: data.summary.summary,
            messagesSummarized: data.summary.messagesSummarized,
            createdAt: data.summary.createdAt,
          });
        }
      }
      if (archivedRes.ok) {
        const data = await archivedRes.json();
        if (data.messages?.length > 0) {
          setArchivedMessages(data.messages.map((m: { id: string; role: string; content: string; sourcesJson?: string | null; createdAt: string }) => ({
            id: m.id,
            role: m.role as Message['role'],
            content: m.content,
            sources: m.sourcesJson ? JSON.parse(m.sourcesJson) : undefined,
            timestamp: new Date(m.createdAt),
          })));
        }
      }
    } catch (err) {
      console.error('Failed to load summary:', err);
    }
  };

  // ── Anchor-to-top: pin new user message at viewport top on send ─────────
  // useLayoutEffect runs after DOM mutations but before paint, so the scroll
  // happens before the user sees the frame — eliminating the flash-to-bottom.
  useLayoutEffect(() => {
    if (!loading) return;
    const container = messagesContainerRef.current;
    const anchor = newTurnAnchorRef.current;
    if (!container || !anchor) return;
    // Manual scroll calculation avoids iOS Safari scrollIntoView quirks
    container.scrollTop = anchor.offsetTop;
  }, [loading]);

  // ── Spacer collapse: remove reserved space once response fills the screen ─
  // Measured on every streamed chunk. Once the streaming content div is tall
  // enough that a spacer is no longer needed, collapse it so there's no
  // visible gap after a short response.
  useEffect(() => {
    if (!streamingState.isStreaming || bottomSpacerHeight === 0) return;
    const streamingDiv = streamingLiveRef.current;
    const container = messagesContainerRef.current;
    if (!streamingDiv || !container) return;
    // Collapse when streaming content height exceeds 55% of container height —
    // at that point the viewport is filled and the spacer causes no benefit.
    if (streamingDiv.scrollHeight > container.clientHeight * 0.55) {
      setBottomSpacerHeight(0);
    }
  }, [streamingState.currentContent, streamingState.currentThinkingContent, streamingState.isStreaming, bottomSpacerHeight]);

  // Reset spacer when the turn completes or is aborted
  useEffect(() => {
    if (!streamingState.isStreaming && !loading) {
      setBottomSpacerHeight(0);
    }
  }, [streamingState.isStreaming, loading]);

  // Auto-scroll to bottom (only when user hasn't scrolled up).
  // Depends on streaming content chunks so the main container follows the live
  // response token-by-token — same single-container model used by Claude / ChatGPT.
  // When the spacer is still active (user message pinned at top), skip
  // bottom-follow — the anchor-to-top scroll already placed us correctly.
  useEffect(() => {
    if (!isScrolledUp) {
      if (streamingState.isStreaming) {
        // While the spacer is active, the user message is pinned — don't scroll
        if (bottomSpacerHeight > 0) return;
        // If the user manually scrolled up during this streaming turn, stay paused
        if (streamScrollPausedRef.current) return;
        // Spacer collapsed: resume normal bottom-follow with reflow guard
        const container = messagesContainerRef.current;
        if (container) {
          const distanceFromBottom =
            container.scrollHeight - container.scrollTop - container.clientHeight;
          if (distanceFromBottom > 8) {
            programmaticScrollRef.current = true;
            container.scrollTop = container.scrollHeight;
          }
        }
      } else {
        // Smooth scroll for new messages (non-streaming)
        programmaticScrollRef.current = true;
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }
    }

    // Confirm restored scroll position after messages have rendered
    if (threadId && !streamingState.isStreaming) {
      confirmRestore(threadId);
    }
    // Reset guard after the scroll events from this effect have fired
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, [messages.length, isScrolledUp, streamingState.isStreaming, streamingState.currentContent, streamingState.currentThinkingContent, threadId, confirmRestore, bottomSpacerHeight]);

  // Unread-turn tracking: increment when new messages are committed while the
  // user is scrolled up (e.g. a background assistant turn finishes). Reset
  // happens in scrollToBottom / handleMessagesScroll when the user returns to
  // the bottom, and on new send / thread load.
  useEffect(() => {
    const prevCount = prevMessageCountRef.current;
    const currentCount = messages.length;
    if (currentCount > prevCount && isScrolledUp) {
      setUnreadTurns(prev => prev + (currentCount - prevCount));
    }
    prevMessageCountRef.current = currentCount;
  }, [messages.length, isScrolledUp]);

  const handleMessagesScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    // Ignore scroll events triggered by our own programmatic scrolling
    if (programmaticScrollRef.current) return;

    const container = messagesContainerRef.current;
    if (!container) return;
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 100;
    setIsScrolledUp(!atBottom);
    if (atBottom) {
      // User returned to the bottom — clear the unread badge
      setUnreadTurns(0);
    }
    // Track scroll position for ScrollNavButtons
    setScrollPos({ top: container.scrollTop, height: container.scrollHeight, clientHeight: container.clientHeight });
    // If user scrolls up while streaming, latch the pause so auto-scroll stays off
    // for the rest of this streaming turn (resets on next send). Also seed the
    // unread badge so the scroll-down button is visible during streaming.
    if (isStreamingRef.current && !atBottom) {
      streamScrollPausedRef.current = true;
      setUnreadTurns(prev => (prev === 0 ? 1 : prev));
    }
    // Cancel any pending scroll-position restore — the user is manually scrolling
    cancelRestore();
    // Also update mobile scroll-hide state
    onScrollHide(e);
  }, [onScrollHide, cancelRestore]);

  const scrollToBottom = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    // Set guard so the scroll handler doesn't treat this as a user scroll
    programmaticScrollRef.current = true;
    container.scrollTop = container.scrollHeight;
    setIsScrolledUp(false);
    setUnreadTurns(0);
    // Retry after a frame: lazy-rendered content near the bottom may change
    // scrollHeight after the first scroll, requiring a second scroll to reach
    // the true end (fixes the "stops midway" bug).
    requestAnimationFrame(() => {
      const c = messagesContainerRef.current;
      if (c) c.scrollTop = c.scrollHeight;
      // Reset guard after the second scroll event has fired
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
  }, []);

  const scrollToTop = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    programmaticScrollRef.current = true;
    // When the edge-to-edge header is enabled, scroll to the first message
    // instead of 0 so the mobile scroll-start spacer remains hidden.
    if (EDGE_TO_EDGE_MOBILE_HEADER) {
      const firstMessage = container.querySelector('[data-message]') as HTMLElement | null;
      if (firstMessage) {
        container.scrollTo({ top: firstMessage.offsetTop, behavior: 'smooth' });
      } else {
        container.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else {
      container.scrollTo({ top: 0, behavior: 'smooth' });
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
  }, []);

  const createThread = useCallback(async (): Promise<Thread | null> => {
    try {
      const body: { categoryIds?: number[]; selectedModel?: string } = {};
      if (pendingCategoryId) {
        body.categoryIds = [pendingCategoryId];
      }
      if (pendingModelId) {
        body.selectedModel = pendingModelId;
      }

      const response = await fetch('/api/threads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (response.ok) {
        const thread = await response.json() as Thread;
        setThreadId(thread.id);
        onThreadCreated?.(thread);
        return thread;
      }
    } catch (err) {
      console.error('Failed to create thread:', err);
    }
    return null;
  }, [onThreadCreated, pendingCategoryId, pendingModelId]);

  const retryTurn = useRef<{threadId:string;content:string} | null>(null);
  const sendMessage = useCallback(async (content: string, mode?: ChatMode, preferences?: ChatPreferences, options?: { resumeHtmlMessageId?: string; truncateFromMessageId?: string; artifactComments?: ArtifactComment[] }) => {
    setError(null);
    if (sourceControls.blocked) { setError('Select valid sources and wait for this conversation’s source settings to finish loading.'); return; }
    if(watched.current||isSendingRef.current) return;
    const submissionId=crypto.randomUUID();
    const pending={id:submissionId,text:content,specialist:preferences?.specialist};
    if(!options?.resumeHtmlMessageId) keepPrompt(draftScope,{...pending,thread:threadId});
    const sendVersion=++loadVersion.current;
    // Snapshot before thread creation can trigger a parent thread switch.
    const prepareSources = sourceControls.prepareSubmission;

    // Set sending flag BEFORE createThread (which may trigger onThreadCreated → activeThread change)
    isSendingRef.current = true;
    setPreparing(true);

    let currentThreadId = threadId;
    let createdThread: Thread | null = null;
    if (!currentThreadId) {
      createdThread = await createThread();
      if (!createdThread) {
        isSendingRef.current = false;
        setPreparing(false);
        setError('Failed to create conversation');
        return;
      }
      currentThreadId = createdThread.id;
      rememberThread(draftScope,currentThreadId);
      if(keepPrompt(draftScope,{...pending,thread:currentThreadId})) forgetPrompt(draftScope,null,submissionId);
    }

    let sourceSubmission;
    try { sourceSubmission = await prepareSources(currentThreadId); }
    catch (e) { isSendingRef.current = false; setError(e instanceof Error ? e.message : 'Source settings failed'); return; }
    finally { setPreparing(false); }

    if(sendVersion!==loadVersion.current) return;
    const userMessage: Message = {
      id: `user-${Date.now()}`,
      role: 'user',
      content,
      timestamp: new Date(),
      metadata: options?.artifactComments?.length
        ? { artifactComments: options.artifactComments }
        : undefined,
    };

    // Pre-measure spacer so the auto-scroll effect sees bottomSpacerHeight > 0 on the first render.
    // When the edge-to-edge header is enabled, subtract the mobile top clearance so the new user
    // message pins at the same visual position as before the root padding was removed.
    const container = messagesContainerRef.current;
    if (container) {
      const topClearancePx = EDGE_TO_EDGE_MOBILE_HEADER ? resolveCssLengthToPixels(MOBILE_TOP_CLEARANCE) : 0;
      setBottomSpacerHeight(Math.max(0, container.clientHeight - topClearancePx));
    }
    // Reset the streaming scroll-pause latch for the new turn
    streamScrollPausedRef.current = false;
    // User is actively sending — they're at the bottom, clear unread badge
    setUnreadTurns(0);

    if (!options?.resumeHtmlMessageId) setMessages((prev) => [...prev, userMessage]);
    setLoading(true);

    // Use provided preferences or fall back to current state
    // Include activeCategoryId derived from the thread's first category for memory isolation
    const prefsToUse = {
      ...(preferences || chatPreferences),
      sourcePolicy: sourceSubmission.sourcePolicy,
      sourcePolicyRevision: sourceSubmission.sourcePolicyRevision,
      webSearchEnabled: sourceSubmission.sourcePolicy?.mode === 'selected' ? false : (preferences || chatPreferences).webSearchEnabled,
      activeCategoryId: resolveChatCategoryId(createdThread, activeThread),
    };
    submittedDeck.current=currentChoice;
    const sendOptions = {
      submissionId,
      presentationTarget:currentChoice?{output:currentChoice.output,digest:currentChoice.digest,revision:currentChoice.revision,head:currentChoice.head}:undefined,
      browserSessionId: prefsToUse.browserMode === 'off' ? undefined : browserSessionId ?? undefined,
      resumeHtmlMessageId: options?.resumeHtmlMessageId,
      truncateFromMessageId: options?.truncateFromMessageId,
      artifactComments: options?.artifactComments?.length ? options.artifactComments : artifactComments,
    };
    retryTurn.current = !options?.resumeHtmlMessageId && mode !== 'autonomous' && !pendingUploads.length && !pendingUrlSources.length &&
      !sendOptions.artifactComments?.length && !prefsToUse.desktopGrant && !prefsToUse.specialist ? {threadId:currentThreadId,content} : null;
    // Consume only the context for this turn. Comments added during the
    // response belong to the next draft and must survive completion.
    setPendingUploads([]);
    setPendingUrlSources([]);
    onClearArtifactComments?.();
    try {
      follow({threadId:currentThreadId,submissionId});
      await sendStreamingMessage(content, currentThreadId, mode, prefsToUse, sendOptions);
    } finally {
      if (sendVersion===loadVersion.current) isSendingRef.current = false;
    }
  }, [draftScope,follow,watched,currentChoice,browserSessionId, threadId, createThread, sendStreamingMessage, chatPreferences, activeThread, artifactComments, onClearArtifactComments, sourceControls, pendingUploads.length, pendingUrlSources.length]);




  const lastTurn = messages.at(-1);
  const pendingExport = !runView && htmlResume && lastTurn?.role === 'user' && lastTurn.id === htmlResume.messageId ? htmlResume : null;
  useEffect(() => {
    if (!pendingExport?.busy || !threadId || loading || streamingState.isStreaming) return;
    const timer = setTimeout(() => { void loadThread(threadId); }, 5000);
    return () => clearTimeout(timer);
  }, [pendingExport,threadId,loading,loadThread,streamingState.isStreaming]);
  // Never replay an approval, a write, an autonomous run or an upload.
  // Only replace the failed user turn while it is still the latest message.
  const retryable = !!streamingState.error && lastTurn?.role === 'user' &&
    retryTurn.current?.threadId === threadId && retryTurn.current.content === lastTurn.content &&
    !lastTurn.metadata?.artifactComments?.length && !streamingState.currentContent &&
    !streamingState.documents.length && !streamingState.images.length &&
    !streamingState.processingDetails.toolsExecuted.some(tool =>
      !['web_search','web_extract','kb_search','kb_read','kb_summary'].includes(tool.name)) &&
    !pendingUploads.length && !pendingUrlSources.length && !artifactComments?.length;
  const retry = () => {
    if (!retryable || !lastTurn || !threadId || isSendingRef.current || isStreamingRef.current ||
        sourceControls.blocked || !modelReady) return;
    setMessages(prev => prev.at(-1)?.id === lastTurn.id ? prev.slice(0,-1) : prev);
    resetStreaming();
    void sendMessage(lastTurn.content, undefined, undefined, {
      truncateFromMessageId: lastTurn.id.startsWith('user-') ? undefined : lastTurn.id,
    });
  };

  // Expose methods to parent via ref
  useImperativeHandle(ref, () => ({
    resumeBrowser: (ownerThread, sessionId) => {
      if (ownerThread !== threadId || sessionId !== browserSessionId || isStreamingRef.current || isSendingRef.current || loading ||
          pendingUploads.length || pendingUrlSources.length || artifactComments?.length || sourceControls.blocked) return false;
      void sendMessage('Continue the active browser session. Observe the current page first. Include the page link and briefly describe the visible layout if available. I returned control without authorizing any final action.');
      return true;
    },
    removeUpload: (filename: string) => {
      setUploads(prev => prev.filter(f => f.filename !== filename));
      setPendingUploads(prev => prev.filter(f => f !== filename));
    },
    removeUrlSource: (filename: string) => {
      setUrlSources(prev => prev.filter(s => s.filename !== filename));
      setPendingUrlSources(prev => prev.filter(s => s.filename !== filename));
    },
  }), [threadId, loading, pendingUploads, pendingUrlSources, artifactComments, sourceControls.blocked, sendMessage]);

  // Combined error from local state or streaming state
  const displayError = error || (!runView && streamingState.error);

  const [starter, setStarter] = useState<{ prompt: string }>();

  const handleRegenerate = useCallback((messageId: string) => {
    if (watched.current || streamingState.isStreaming) return;
    const currentMessages = messagesRef.current;
    const index = currentMessages.findIndex(m => m.id === messageId);
    if (index < 0) return;
    const message = currentMessages[index];
    if (message.role !== 'assistant') return;
    const userIndex = (() => {
      for (let i = index - 1; i >= 0; i--) {
        if (currentMessages[i].role === 'user') return i;
      }
      return -1;
    })();
    if (userIndex < 0) return;
    const precedingUserMsg = currentMessages[userIndex];
    // Truncate from the USER message (not just the assistant reply) so the
    // re-sent turn replaces the old one; the server deletes from the same
    // point via truncateFromMessageId, keeping DB history consistent.
    // DEBUG: session-only anchor ids predict a server-side no-op (hypothesis-1);
    // the count lets us compare against the server log to detect created_at
    // tie over-deletion (hypothesis-2).
    if (precedingUserMsg.id.startsWith('user-') || precedingUserMsg.id.startsWith('stopped-')) {
      console.warn(`[Chat] Regenerate anchor is session-only (${precedingUserMsg.id}) — server truncation will no-op`);
    }
    console.log(`[Chat] Regenerate: client truncating ${currentMessages.length - userIndex} message(s) from ${precedingUserMsg.id}`);
    setMessages(prev => prev.slice(0, userIndex));
    sendMessage(precedingUserMsg.content, undefined, undefined, { truncateFromMessageId: precedingUserMsg.id });
  }, [streamingState.isStreaming, sendMessage]);

  // Edit a user message in-place and re-run from that point.
  // Truncates the message list to just before the edited message (removing
  // the original user message and all subsequent assistant replies), then
  // sends the edited content as a new message — same pattern as handleRegenerate.
  const handleEditMessage = useCallback((messageId: string, newContent: string) => {
    if (watched.current || streamingState.isStreaming) return;
    const currentMessages = messagesRef.current;
    const index = currentMessages.findIndex(m => m.id === messageId);
    if (index < 0) return;
    // Slice off the edited message and everything after it; the server
    // deletes from the same point so the edited turn replaces the original.
    if (messageId.startsWith('user-') || messageId.startsWith('stopped-')) {
      console.warn(`[Chat] Edit anchor is session-only (${messageId}) — server truncation will no-op`);
    }
    console.log(`[Chat] Edit: client truncating ${currentMessages.length - index} message(s) from ${messageId}`);
    setMessages(prev => prev.slice(0, index));
    sendMessage(newContent, undefined, undefined, { truncateFromMessageId: messageId });
  }, [streamingState.isStreaming, sendMessage]);

  // Regenerate with a different model (ChatGPT-style): persist the model
  // choice on the thread first — the stream route resolves the effective
  // model per request — then run the normal regenerate flow.
  const handleRegenerateWithModel = useCallback(async (messageId: string, modelId: string) => {
    if (streamingState.isStreaming || !threadId) return;
    try {
      const res = await fetch(`/api/threads/${threadId}/model`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
      });
      if (!res.ok) {
        console.error('Failed to switch model:', await res.text());
        return;
      }
    } catch (err) {
      console.error('Failed to switch model:', err);
      return;
    }
    handleRegenerate(messageId);
  }, [streamingState.isStreaming, threadId, handleRegenerate]);

  // Fork the conversation into a new thread containing all messages up to
  // and including the given message, then navigate to it.
  const handleFork = useCallback(async (messageId: string) => {
    if (streamingState.isStreaming || !threadId) return;
    try {
      const res = await fetch(`/api/threads/${threadId}/fork`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId }),
      });
      if (res.ok) {
        const data = await res.json();
        onThreadCreated?.(data.thread);
      } else {
        console.error('Fork failed:', await res.text());
      }
    } catch (err) {
      console.error('Fork failed:', err);
    }
  }, [streamingState.isStreaming, threadId, onThreadCreated]);

  const handleUploadComplete = useCallback((result: { filename: string; item?: ThreadUploadItem }) => {
    if (result.item) {
      setUploads((prev) => [...prev, result.item!]);
    }
    setPendingUploads((prev) => [...prev, result.filename]);
  }, []);

  const handleUrlSourceAdded = useCallback((source: {
    filename: string;
    originalUrl: string;
    sourceType: 'web' | 'youtube';
    title?: string;
  }) => {
    const enriched = { ...source, extractedAt: new Date().toISOString() };
    setUrlSources((prev) => [...prev, enriched]);
    setPendingUrlSources((prev) => [...prev, enriched]);
  }, []);

  const handleRemoveUpload = useCallback((filename: string) => {
    setPendingUploads(prev => prev.filter(f => f !== filename));
    setUploads(prev => prev.filter(f => f.filename !== filename));
  }, []);

  const handleRemoveUrlSource = useCallback((filename: string) => {
    setPendingUrlSources(prev => prev.filter(s => s.filename !== filename));
    setUrlSources(prev => prev.filter(s => s.filename !== filename));
  }, []);

  const handleAbort = useCallback(() => {
    // Capture partial content BEFORE aborting so it isn't lost when streaming
    // state resets. Matches Claude's behaviour: Stop keeps what was streamed.
    const partialContent = streamingState.currentContent;
    const partialThinking = streamingState.currentThinkingContent;
    const partialSources = streamingState.sources;
    const partialDocuments = streamingState.documents;
    const partialImages = streamingState.images;

    const stoppedThread = threadId;
    const target=watched.current;
    void stopGeneration(target??undefined).then(async accepted => {
      if (!stoppedThread || threadIdRef.current !== stoppedThread || watched.current!==target) return;
      if (accepted==='delivered' && reconnect()) return;
      if (!accepted) {
        setError('Could not confirm Stop. Generation may still be running. Reopen the conversation to check.');
        return;
      }
      if(target && watched.current===target) {
        clearRun();
        setError('Stopped');
      }
      // Preserve a partial text reply unless the server has a resumable plan.
      const res = await fetch('/api/threads/' + stoppedThread).catch(() => null);
      if (!res?.ok) return;
      const data = await res.json();
      if (threadIdRef.current === stoppedThread && !isStreamingRef.current &&
          (data.htmlResume || data.messages?.at(-1)?.role === 'assistant')) {
        await loadThread(stoppedThread);
      }
    }).catch(() => setError('Reopen the conversation to check saved work.'));
    setLoading(false);

    if (partialContent || partialThinking) {
      const stoppedMessage: Message = {
        id: `stopped-${Date.now()}`,
        role: 'assistant',
        content: partialContent || '',
        sources: partialSources.length > 0 ? partialSources : undefined,
        generatedDocuments: partialDocuments.length > 0 ? partialDocuments : undefined,
        generatedImages: partialImages.length > 0 ? partialImages : undefined,
        agentResponses: streamingState.agentResponses.length > 0 ? streamingState.agentResponses : undefined,
        timestamp: new Date(),
        thinkingContent: partialThinking || undefined,
        // Tag so the bubble can optionally show a "Stopped" indicator
        metadata: { stopped: true } as Message['metadata'],
      };
      setMessages(prev => [...prev, stoppedMessage]);
    }
  }, [stopGeneration, streamingState, threadId, loadThread,watched,clearRun,reconnect]);

  const categoryChipSlot = useMemo(() => {
    if (threadId) {
      const names = activeThread?.categories?.map(category => category.name).join(', ');
      return names ? <span className="max-w-full truncate rounded-full border border-slate-200 px-3 py-2 text-sm text-slate-600" title={names}>
        Category · {names}
      </span> : null;
    }
    return (
      <CategoryChip
        subscriptions={userSubscriptions}
        selectedCategoryId={pendingCategoryId}
        onSelect={setPendingCategoryId}
      />
    );
  }, [threadId, userSubscriptions, pendingCategoryId, activeThread?.categories]);

  const attachmentChipsSlot = useMemo(() => (
    <AttachmentChipsRow
      uploads={uploads}
      urlSources={urlSources}
      pendingUploads={pendingUploads}
      pendingUrlSources={pendingUrlSources}
      onRemoveUpload={handleRemoveUpload}
      onRemoveUrlSource={handleRemoveUrlSource}
    />
  ), [uploads, urlSources, pendingUploads, pendingUrlSources, handleRemoveUpload, handleRemoveUrlSource]);

  const responding = !!runView || loading || streamingState.isStreaming;
  // Select a whole version of the panel. Appending snapshots would duplicate
  // tool calls on every poll. Expansion stays local across disconnects.
  const snapshot = runView?.snapshot;
  const recovered = snapshot?.state === 'running' &&
    (snapshot.version > streamingState.progressVersion ||
      (!streamingState.isStreaming && snapshot.version === streamingState.progressVersion))
    ? snapshot : undefined;
  const liveDetails = streamingState.processingDetails;
  const panelDetails = recovered?.activity
    ? { ...liveDetails, ...recovered.activity, handover: recovered.activity.handover }
    : recovered ? { ...liveDetails, handover: undefined } : liveDetails;
  const showPanel = streamingState.isStreaming || snapshot?.state === 'running' ||
    (loading && liveDetails.phase !== 'complete');
  const hasFirstContent = !!(runView || preparing || messages.length || archivedMessages.length || loading || displayError || streamingState.isStreaming);
  const ideas = <ChatWelcome
         title={welcomeContent.title} message={welcomeContent.message}
         starterPrompts={starterPrompts} globalStarterPrompts={globalStarterPrompts || []}
         loadingStarters={loadingStarters} loading={loading}
         onStarterSelect={prompt=>setStarter({prompt})}
       />;
  const categoryName = threadId
    ? activeThread?.categories?.map(c => c.name).join(', ')
    : userSubscriptions.find(c => c.categoryId === pendingCategoryId)?.categoryName;
  const requireSources = !!(sourceControls.blocked || sourceControls.error || sourceControls.loadError || sourceControls.selection.policy.mode === 'selected');

  return (

    <div className={'flex min-h-0 min-w-0 flex-1 flex-col '+(hasFirstContent?'':'overflow-y-auto')}>
      {identity && !hasFirstContent && <div className="flex flex-[4_0_auto] items-end justify-center px-5 pb-5 pt-4 [@media(max-height:380px)]:hidden">
        <h1 className="flex min-w-0 items-center gap-2 text-[42px] font-bold leading-tight tracking-tight text-slate-900">
          <BotIcon iconKey={identity.icon} size={46} className="shrink-0 text-blue-600"/>
          <span className="truncate">{identity.brand}</span>
        </h1>
      </div>}
      {!identity && !hasFirstContent && <div className="mx-auto w-full max-w-4xl px-4 pb-5 pt-5 md:px-9 md:pt-9">
        <h1 className="text-balance text-3xl font-bold tracking-tight text-slate-900 lg:text-4xl">
          {fetchedCategoryWelcome?.title || categoryWelcome?.title || 'What would you like to work on?'}
        </h1>
        <p className="mt-2 text-base text-slate-600">{fetchedCategoryWelcome?.message || categoryWelcome?.message || 'Ask, explore, write, and create with Chat.'}</p>
      </div>}
      {/* Summarization Banner — reserve only the device status-bar/notch inset;
          the fixed FABs intentionally overlay this scrollable content. */}
      <ChatSummaryBanner
        isSummarized={activeThread?.isSummarized ?? false}
        summaryData={summaryData}
        showSummaryDetails={showSummaryDetails}
        onToggleDetails={() => setShowSummaryDetails(!showSummaryDetails)}
        className={EDGE_TO_EDGE_MOBILE_HEADER ? 'mt-[var(--mobile-top-clearance)] md:mt-0' : ''}
      />

      {/* Messages */}
      <div
        ref={messagesContainerRef}
        onScroll={handleMessagesScroll}
        className={`${desktop ? "mx-auto w-full max-w-[800px] " : ""}${hasFirstContent ? "flex-1 overflow-y-auto p-4" : "hidden"} min-h-0 scroll-container relative group${streamingState.isStreaming ? ' is-streaming' : ''}`}
      >
        {/* Mobile scroll-start clearance reserves only the device status-bar/notch
            inset. Messages intentionally scroll underneath the fixed FABs. */}
        {EDGE_TO_EDGE_MOBILE_HEADER && hasFirstContent && (
          <div
            className="md:hidden"
            style={{ height: 'var(--mobile-top-clearance)' }}
            aria-hidden="true"
          />
        )}

        {/* Archived messages (from before summarization) */}
        {archivedMessages.map((message, idx) => (
          <MessageBubble
            key={`archived-${message.id}`}
            query={archivedMessages[idx - 1]?.role === 'user' ? archivedMessages[idx - 1].content : undefined}
            message={withImageMetadata(message)}
            threadId={threadId}
            showSources={effectiveShowSources}
            showCitationTrajectory={effectiveShowCitationTrajectory}
            onOpenCanvas={onOpenCanvas}
          />
        ))}

        {/* Summarization divider */}
        {archivedMessages.length > 0 && summaryData && (
          <div className="flex items-center gap-3 my-4 px-2">
            <div className="flex-1 border-t" style={{ borderColor: 'var(--accent-border)' }} />
            <span className="text-xs text-gray-400 whitespace-nowrap">
              Summarized for AI context
            </span>
            <div className="flex-1 border-t" style={{ borderColor: 'var(--accent-border)' }} />
          </div>
        )}

        {messages.map((message, idx) => {
          // Derive the query for feedback: preceding user message's content
          const query = idx > 0 && messages[idx - 1].role === 'user'
            ? messages[idx - 1].content
            : undefined;

          return (
          <Fragment key={message.id}>
            {idx === messages.length - 1 && (loading || streamingState.isStreaming) && (
              <div ref={newTurnAnchorRef} aria-hidden="true" />
            )}
            <MessageBubble
              message={withImageMetadata(message)}
              threadId={threadId}
              showSources={effectiveShowSources}
              showCitationTrajectory={effectiveShowCitationTrajectory}
              onRegenerate={!responding && message.role === 'assistant' ? handleRegenerate : undefined}
              onEdit={!responding && message.role === 'user' ? handleEditMessage : undefined}
              onFork={message.role === 'assistant' && threadId ? handleFork : undefined}
              onRegenerateWithModel={!responding && message.role === 'assistant' && threadId ? handleRegenerateWithModel : undefined}
              query={query}
              onOpenCanvas={onOpenCanvas}
            />
          </Fragment>
          );
        })}

        {/* Skeleton placeholder — shown while loading but no streaming content yet */}
        {loading && !streamingState.isStreaming && !streamingState.currentContent && !streamingState.currentThinkingContent && (
          <SkeletonMessage />
        )}

        {/* Compact skeleton — shown while streaming has started but first tokens haven't arrived */}
        {streamingState.isStreaming && !streamingState.currentContent && !streamingState.currentThinkingContent && !(identity && (pendingFile || streamingState.documents.length)) && (
          <CompactSkeletonMessage />
        )}

        {/* Streaming Content — rendered inside the same scroll container as settled messages
            so the user can scroll freely while the response grows (single-container model).
            .streaming-live overrides contain-intrinsic-size so the growing bubble
            doesn't get a fixed 200px placeholder that causes scroll-anchor micro-jitter. */}
        {streamingState.isStreaming && (streamingState.currentContent || streamingState.currentThinkingContent || streamingState.diagrams.length > 0 || (identity && streamingState.documents.length > 0)) && (
          <div className="streaming-live" ref={streamingLiveRef}>
            <MessageBubble
              message={{
                id: 'streaming',
                role: 'assistant',
                content: streamingState.currentContent,
                sources: streamingState.sources,
                visualizations: streamingState.visualizations,
                generatedDocuments: streamingState.documents,
                generatedImages: streamingState.images,
                generatedDiagrams: streamingState.diagrams,
                agentResponses: streamingState.agentResponses.length > 0 ? streamingState.agentResponses : undefined,
                timestamp: new Date(),
                thinkingContent: streamingState.currentThinkingContent || undefined,
              }}
              isStreaming={true}
              query={messages.at(-1)?.role === 'user' ? messages.at(-1)?.content : undefined}
              threadId={threadId}
              showSources={effectiveShowSources}
              showCitationTrajectory={effectiveShowCitationTrajectory}
              onOpenCanvas={onOpenCanvas}
            />
          </div>
        )}

        {pendingExport && !responding && (
          <div className="mx-auto mb-4 max-w-2xl rounded-lg border p-4 text-sm" role="status">
            <p>{pendingExport.kind === 'artifact'
              ? pendingExport.completed === pendingExport.total
                ? 'Saved output ready to attach'
                : pendingExport.total > 1 ? `${pendingExport.completed} of ${pendingExport.total} outputs saved` : 'Export instructions saved'
              : `${pendingExport.completed} of ${pendingExport.total} chapters saved`} · {pendingExport.model}</p>
            {pendingExport.busy ? <p>Checking whether the export is still running…</p> :
              <button type="button" className="mt-2 font-semibold underline"
                disabled={!threadId || !modelReady || sourceControls.blocked || !!pendingUploads.length || !!pendingUrlSources.length || !!artifactComments?.length}
                onClick={() => {
                  if (!lastTurn || isSendingRef.current || isStreamingRef.current) return;
                  resetStreaming();
                  void sendMessage(lastTurn.content, 'normal', undefined, {resumeHtmlMessageId:pendingExport.messageId});
                }}>Resume {pendingExport.kind === 'artifact' ? pendingExport.label : pendingExport.kind === 'book' ? 'ebook' : 'report'}</button>}
          </div>
        )}
        {pendingFile && <PendingFile kind={pendingFile}/>}
        {displayError && (
          <div className="flex justify-center mb-4">
            <div className="bg-red-50 text-red-600 rounded-lg px-4 py-3 flex items-center gap-3">
              <span>{displayError}</span>
              {retryable && <button
                disabled={!threadId || !modelReady || sourceControls.blocked || loading}
                onClick={retry}
                className="flex items-center gap-1 text-sm font-medium hover:underline"
              >
                <RefreshCw size={14} />
                Retry
              </button>}
              <button type="button" className="text-sm underline" onClick={()=>{
                setError(null);
                if (streamingState.error) resetStreaming();
              }}>Dismiss</button>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />

        {/* Bottom spacer — keeps the new user message pinned to the top of
            the viewport while the response streams. Height is set on send and
            collapses automatically once the streaming content fills the screen,
            then zeroed on completion. Transition smooths the collapse. */}
        {bottomSpacerHeight > 0 && (
          <div
            style={{ minHeight: bottomSpacerHeight, transition: 'min-height 0.2s ease' }}
            aria-hidden="true"
          />
        )}

        {/* Scroll navigation buttons (scroll-up + scroll-down) */}
        <ScrollNavButtons
          containerRef={messagesContainerRef}
          scrollTop={scrollPos.top}
          scrollHeight={scrollPos.height}
          clientHeight={scrollPos.clientHeight}
          isStreaming={streamingState.isStreaming}
          isTouchDevice={isTouchDevice}
          unreadCount={unreadTurns}
        />
      </div>

      {/* Ephemeral processing/control strip — sits above the input bar, never scrolls.
          Contains only status indicators and approval cards, NOT the live response text.
          The live response is now rendered inside the main scroll container above
          so the user can scroll freely during streaming (single-container model). */}
      <div className="mx-auto max-h-[45%] w-full max-w-5xl shrink-0 overflow-y-auto px-2 md:px-4">
        {/* Processing Indicator - shows detailed status during all phases */}
        {runView && (runView.notice || !showPanel) && (
          <div className="flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-900" role="status" aria-live="polite">
            <RefreshCw className="size-4 shrink-0 motion-safe:animate-spin" />
            <span>{runView.notice ?? 'Checking progress…'}
              {runView.notice && snapshot?.state==='running' &&
                <span className="block text-xs">Last update · {new Date(snapshot.updatedAt).toLocaleTimeString()}</span>}
            </span>
          </div>
        )}
        {showPanel && (
          <ProcessingIndicator
            details={panelDetails}
            serverStatus={recovered?.status}
            onToggleExpand={toggleProcessingDetails}
            isAutonomous={isAutonomousMode}
            isPaused={streamingState.isPaused}
            isStopped={streamingState.isStopped}
            onPause={pausePlan}
            onResume={resumePlan}
            onStop={stopPlan}
            autonomousPlan={streamingState.autonomousPlan}
            onSkipTask={skipTask}
          />
        )}

        {/* Subagent Panel — card-based task visualization (autonomous mode) */}
        {isAutonomousMode && streamingState.autonomousPlan && (
          <SubagentPanel
            plan={streamingState.autonomousPlan}
            totalCost={streamingState.totalCost}
            isPaused={streamingState.isPaused}
            isStopped={streamingState.isStopped}
            onSkipTask={skipTask}
          />
        )}

        {/* Subagent Tool Approval Card */}
        {streamingState.subagentApprovalEvent && (
          <SubagentApprovalCard
            taskId={streamingState.subagentApprovalEvent.taskId}
            toolName={streamingState.subagentApprovalEvent.toolName}
            args={streamingState.subagentApprovalEvent.args}
            reasoning={streamingState.subagentApprovalEvent.reasoning}
            riskLevel={streamingState.subagentApprovalEvent.riskLevel}
            onApprove={(taskId) => approveSubagentTool(taskId, streamingState.subagentApprovalEvent!.planId, 'approve')}
            onDeny={(taskId) => approveSubagentTool(taskId, streamingState.subagentApprovalEvent!.planId, 'deny')}
            onModify={(taskId, modifiedArgs) => approveSubagentTool(taskId, streamingState.subagentApprovalEvent!.planId, 'modify', modifiedArgs)}
          />
        )}

        {/* Plan Approval Card (autonomous mode HITL) */}
        {streamingState.planApprovalEvent && (
          <PlanApprovalCard
            event={streamingState.planApprovalEvent}
            onApprove={async (feedback) => {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 10000);
              try {
                const res = await fetch(`/api/autonomous/${streamingState.planApprovalEvent!.planId}/approve`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ approved: true, feedback }),
                  signal: controller.signal,
                });
                clearTimeout(timeoutId);
                if (!res.ok) throw new Error(`Server error: ${res.status}`);
              } catch (e) {
                clearTimeout(timeoutId);
                console.error('[PlanApproval] Approve error:', e);
                setError(e instanceof Error && e.name === 'AbortError'
                  ? 'Approval submission timed out.'
                  : 'Failed to submit plan approval.');
              }
            }}
            onReject={async () => {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 10000);
              try {
                const res = await fetch(`/api/autonomous/${streamingState.planApprovalEvent!.planId}/approve`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ approved: false }),
                  signal: controller.signal,
                });
                clearTimeout(timeoutId);
                if (!res.ok) throw new Error(`Server error: ${res.status}`);
              } catch (e) {
                clearTimeout(timeoutId);
                console.error('[PlanApproval] Reject error:', e);
                setError(e instanceof Error && e.name === 'AbortError'
                  ? 'Rejection submission timed out.'
                  : 'Failed to submit plan rejection.');
              }
            }}
          />
        )}

        {/* Pre-flight HITL Clarification Card */}
        {streamingState.preflightEvent && (
          <HitlClarificationCard
            event={streamingState.preflightEvent}
            mode="preflight"
            onSubmit={async (responses, freeTextInputs) => {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 10000);
              try {
                const res = await fetch('/api/chat/preflight', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    messageId: streamingState.preflightEvent!.messageId,
                    responses,
                    freeTextInputs,
                  }),
                  signal: controller.signal,
                });
                clearTimeout(timeoutId);
                if (!res.ok) throw new Error(`Server error: ${res.status}`);
                const data = await res.json();
                if (!data.resolved) {
                  setError('Clarification session expired. Please send your message again.');
                }
              } catch (e) {
                clearTimeout(timeoutId);
                console.error('[HITL Preflight] Submit error:', e);
                setError(e instanceof Error && e.name === 'AbortError'
                  ? 'Clarification submission timed out.'
                  : 'Failed to submit clarification.');
              }
            }}
            onFallback={async (action) => {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 10000);
              try {
                const res = await fetch('/api/chat/preflight', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    messageId: streamingState.preflightEvent!.messageId,
                    fallbackAction: action,
                  }),
                  signal: controller.signal,
                });
                clearTimeout(timeoutId);
                if (!res.ok) throw new Error(`Server error: ${res.status}`);
                const data = await res.json();
                if (!data.resolved) {
                  setError('Clarification session expired. Please send your message again.');
                }
              } catch (e) {
                clearTimeout(timeoutId);
                console.error('[HITL Preflight] Fallback error:', e);
                setError(e instanceof Error && e.name === 'AbortError'
                  ? 'Clarification submission timed out.'
                  : 'Failed to submit clarification.');
              }
            }}
          />
        )}

        {/* Post-response HITL Clarification Card */}
        {streamingState.hitlEvent && (
          <HitlClarificationCard
            event={streamingState.hitlEvent}
            mode="post-response"
            onSubmit={async (responses, freeTextInputs) => {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 10000);
              try {
                const res = await fetch('/api/chat/hitl', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    messageId: streamingState.hitlEvent!.messageId,
                    responses,
                    freeTextInputs,
                  }),
                  signal: controller.signal,
                });
                clearTimeout(timeoutId);
                if (!res.ok) throw new Error(`Server error: ${res.status}`);
              } catch (e) {
                clearTimeout(timeoutId);
                console.error('[HITL] Submit error:', e);
                setError(e instanceof Error && e.name === 'AbortError'
                  ? 'Clarification submission timed out.'
                  : 'Failed to submit clarification.');
              }
            }}
            onFallback={async (action) => {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 10000);
              try {
                const res = await fetch('/api/chat/hitl', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    messageId: streamingState.hitlEvent!.messageId,
                    fallbackAction: action,
                  }),
                  signal: controller.signal,
                });
                clearTimeout(timeoutId);
                if (!res.ok) throw new Error(`Server error: ${res.status}`);
              } catch (e) {
                clearTimeout(timeoutId);
                console.error('[HITL] Fallback error:', e);
                setError(e instanceof Error && e.name === 'AbortError'
                  ? 'Clarification submission timed out.'
                  : 'Failed to submit clarification.');
              }
            }}
          />
        )}
      </div>

       {/* Input (wrapped in ErrorBoundary for resilience) */}
       <div className={desktop && hasFirstContent ? 'mx-auto w-full max-w-[792px] shrink-0 px-3 pb-3' : desktop ? 'mx-auto w-full max-w-[728px] shrink-0 px-6 pb-3' : phone ? 'mx-auto w-full max-w-lg shrink-0 px-4 pb-3' : 'mx-auto w-full shrink-0 '+(hasFirstContent?'max-w-5xl px-2 md:px-4 has-[details[open]]:max-h-[65%] has-[details[open]]:overflow-y-auto':'max-w-4xl px-4 md:px-9')}>
       <PresentationTarget outputs={deckOutputs} selected={currentChoice} required={deckIntent} onChange={value=>{chooseDeck(value);setCleared(!value)}}/>
       <ErrorBoundary moduleName="MessageInput" fallback={<InputFallback />}>
         <MessageInput onPresentationIntent={draftIntent}
           requireDeckChoice={!!invalidChoice||(deckIntent&&deckOutputs.some(o=>o.presentation?.editable)&&!currentChoice)}
           onOpenBrowser={onBrowserSessionStarted}
           visible={visible}
           draftScope={draftScope}
           starter={starter}
           phoneIdeas={phone ? ideas : undefined}
           desktopIdeas={desktop ? ideas : undefined}
           categoryName={categoryName}
           welcome={!hasFirstContent}
           onStartThread={createThread}
           requireSources={requireSources}
           sourceControls={<SourcePolicyControls controls={sourceControls} disabled={loading} categoryId={threadId ? resolveChatCategoryId(null, activeThread) ?? null : pendingCategoryId} />}
           onSend={sendMessage}
           disabled={preparing || responding || sourceControls.blocked}
           isStreaming={responding}
           onAbort={handleAbort}
           modelReady={modelReady}
           pendingModelId={pendingModelId}
           onPendingModelChange={setPendingModelId}
           onModelStatusChange={setModelReady}
           threadId={threadId}
           currentUploads={pendingUploads}
           onUploadComplete={handleUploadComplete}
           onUrlSourceAdded={handleUrlSourceAdded}
           preferences={sourceControls.selection.policy.mode === 'selected' ? { ...chatPreferences, webSearchEnabled: false, sourcePolicy: sourceControls.selection.policy } : chatPreferences}
           onPreferencesChange={setChatPreferences}
           autonomousAdminDisabled={autonomousAdminDisabled}
           adminSourcesDisabled={!displaySettings.sourcesEnabled}
           adminCitationTrajectoryDisabled={!displaySettings.citationTrajectoryEnabled}
           onFocus={onInputFocus}
           onBlur={onInputBlur}
           categoryChipSlot={categoryChipSlot}
           attachmentChipsSlot={attachmentChipsSlot}
           lastAutoPick={lastAutoPick}
           initialDraft={initialDraft}
           artifactComments={artifactComments}
           onRemoveArtifactComment={onRemoveArtifactComment}
           onSendOptions={
             artifactComments.length > 0
               ? { artifactComments }
               : undefined
           }
         />
       </ErrorBoundary>
       {!identity && !hasFirstContent && ideas}
       {!identity && !responding && <p className="pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 text-xs text-slate-500">Check important information. &nbsp; / tools &nbsp; · &nbsp; @ agents</p>}
       </div>
       {identity && !hasFirstContent && <div className="flex-[6_0_0%]"/>}
    </div>
  );
});

export default ChatWindow;
