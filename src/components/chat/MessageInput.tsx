'use client';
import {editRequest} from '@/lib/pptxgen/selection';

import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, memo } from 'react';

import { useDesktopChat } from './DesktopChat';
import { usePhoneChat } from '@/components/mobile/PhoneChat';
import MobileMenuDrawer from '@/components/ui/MobileMenuDrawer';
import Portal from '@/components/ui/Portal';
import { Plus, Lightbulb, ArrowUp, SlidersHorizontal, Loader2, Square, Bot, Globe, Paperclip, Brain, BookOpen, MessageSquareQuote } from 'lucide-react';
import { requestedDesktopOrigin } from '@/lib/browser/routing';
import BrowserControls, { DesktopApproval, requestDesktopPair, useDesktopShare } from './BrowserControls';
import VoiceInput from './VoiceInput';
import PlusMenu from './PlusMenu';
import FileUpload from './FileUpload';
import SlashCommandMenu from './SlashCommandMenu';
import {pendingPrompt,forgetPrompt} from '@/lib/chat-runs/draft';
import {useSpecialists,CommandChips,commandKeys} from '@/components/chat/SpecialistPicker';
import AgentMentionMenu from './AgentMentionMenu';
import ModelSelector from './ModelSelector';
import InlineModeChips from './InlineModeChips';
import InlineLanguageToneChips from './InlineLanguageToneChips';
import ChipSheet, { type ActiveFeatureBadge } from './ChipSheet';
import ArtifactContextChip from './ArtifactContextChip';

import { ChatMode } from './ModeToggle';
import { useToast } from '@/contexts/ToastContext';
import type { ChatPreferences } from '@/types/stream';
import type { Verbosity } from '@/lib/response-style';
import type { ArtifactComment, ThreadUploadItem } from '@/types';

import { buildSubmitPayload } from '@/lib/message-input-parser';
import { type TriggerSpan } from '@/lib/trigger-span';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { useDraftPersistence } from '@/hooks/useDraftPersistence';
import { useInputState } from '@/hooks/useInputState';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { readEffort, effortModes, resolveEffort } from '@/lib/effort';

interface UrlSourceInfo {
  filename: string;
  originalUrl: string;
  sourceType: 'web' | 'youtube';
  title?: string;
}

interface MessageInputProps {
  onPresentationIntent?:(editing:boolean)=>void;
  requireDeckChoice?:boolean;
  visible: boolean;
  draftScope: string;
  starter?: { prompt: string };
  phoneIdeas?: React.ReactNode;
  desktopIdeas?: React.ReactNode;
  categoryName?: string;
  welcome: boolean;
  sourceControls: React.ReactNode;
  requireSources: boolean;
  onStartThread: () => Promise<{id: string} | null>;
  onOpenBrowser?: (sessionId:string) => void;
  onSend: (message: string, mode?: ChatMode, preferences?: ChatPreferences, options?: { artifactComments?: ArtifactComment[] }) => Promise<void>;
  disabled?: boolean;
  threadId: string | null;
  currentUploads: string[];
  onUploadComplete: (result: { filename: string; item?: ThreadUploadItem }) => void;
  onUrlSourceAdded?: (source: UrlSourceInfo) => void;
  // Chat preferences
  preferences: ChatPreferences;
  onPreferencesChange: (preferences: ChatPreferences) => void;
  // Autonomous mode admin control
  autonomousAdminDisabled?: boolean;
  // Sources display admin control
  adminSourcesDisabled?: boolean;
  adminCitationTrajectoryDisabled?: boolean;
  // Model readiness — false when no valid model is available for the active route
  modelReady?: boolean;
  pendingModelId?: string | null;
  onPendingModelChange?: (modelId: string | null) => void;
  onModelStatusChange?: (ready: boolean) => void;
  // Streaming state
  isStreaming?: boolean;
  onAbort?: () => void;
  // Focus callbacks for sidebar hiding (mobile)
  onFocus?: () => void;
  onBlur?: () => void;
  // Chip slots for CategoryChip and AttachmentChipsRow
  categoryChipSlot?: React.ReactNode;
  attachmentChipsSlot?: React.ReactNode;
  // Auto model selection — last picked model display name
  lastAutoPick?: string | null;
  // Share-target prefill (Phase 2.3) — seeds the composer once on mount
  // when the app is opened via the Android share sheet. Cleared after first
  // use so it does not re-apply on subsequent re-renders.
  initialDraft?: string;
  // Artifact comments attached to the pending message (Phase 2a Path A).
  artifactComments?: ArtifactComment[];
  onRemoveArtifactComment?: (commentId: string) => void;
  // Optional send-time options consumed by the parent ChatWindow.
  onSendOptions?: { artifactComments?: ArtifactComment[] };
}

interface CurrentModelInfo {
  id: string;
  thinkingCapable: boolean;
}

/** Replace a partial trigger token in the textarea with the full mention text. */
function replaceTriggerToken(
  currentValue: string,
  triggerStart: number,
  cursorPos: number,
  replacement: string
): string {
  return currentValue.slice(0, triggerStart) + replacement + currentValue.slice(cursorPos);
}

const MessageInput = memo(function MessageInput({
  onPresentationIntent,requireDeckChoice,visible, draftScope, starter, welcome, phoneIdeas, desktopIdeas, categoryName, sourceControls, requireSources, onStartThread,
  onOpenBrowser,
  onSend,
  disabled,
  threadId,
  currentUploads,
  onUploadComplete,
  onUrlSourceAdded,
  preferences,
  onPreferencesChange,
  autonomousAdminDisabled,
  adminSourcesDisabled,
  adminCitationTrajectoryDisabled,
  modelReady = true,
  pendingModelId,
  onPendingModelChange,
  onModelStatusChange,
  isStreaming = false,
  onAbort,
  onFocus,
  onBlur,
  categoryChipSlot,
  attachmentChipsSlot,
  lastAutoPick,
  initialDraft,
  artifactComments = [],
  onRemoveArtifactComment,
  onSendOptions,
}: MessageInputProps) {
  const [message, setMessage] = useState('');
  const revising=editRequest(message);
  useEffect(()=>onPresentationIntent?.(revising),[revising,onPresentationIntent]);
  const startingThread = useRef(false);
  const [creating,setCreating] = useState(false);
  // Mode defaults to normal on every page load.
  // We intentionally do NOT restore autonomous mode from localStorage,
  // because it causes unexpected autonomous executions when users
  // forget they had it enabled in a previous session.
  const [mode, setMode] = useState<ChatMode>('normal');
  const [isUploading, setIsUploading] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [chipSheetOpen, setChipSheetOpen] = useState(false);
  const [currentModelInfo, setCurrentModelInfo] = useState<CurrentModelInfo | null>(null);
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const MAX_SLASH_COMMANDS = 3;
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  // Phase 5: pipeline orchestration
  const specialists=useSpecialists(message,threadId,preferences.activeCategoryId,mode!=='normal'||!!preferences.desktopGrant||preferences.sourcePolicy?.mode==='selected',setMessage);
  const [knownCommandKeys, setKnownCommandKeys] = useState<Set<string>>(new Set());
  const activeSlashCommands=commandKeys(message,knownCommandKeys,MAX_SLASH_COMMANDS);

  const triggerSpanRef = useRef<TriggerSpan | null>(null);
  const { addToast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const prepare = (event:Event) => {
      const {thread,pages} = (event as CustomEvent).detail;
      if(thread !== threadId || !Array.isArray(pages)) return;
      if(message.trim() || mode !== 'normal' || specialists.chosen) {
        addToast('Use an empty normal chat draft with no agent selected to retry corrections.', 'error');
        return;
      }
      const selected = pages.filter(p => Number.isSafeInteger(p) && p>0);
      setMessage('Revise the selected presentation. Correct the unresolved issues' +
        (selected.length ? ' on slides ' + selected.join(', ') : '') +
        '. Reuse the existing research and sources. Preserve unaffected slides and verify the result.');
      event.preventDefault();
      textareaRef.current?.focus();
    };
    window.addEventListener('chat:prepare-corrections',prepare);
    return () => window.removeEventListener('chat:prepare-corrections',prepare);
  }, [threadId, message, mode, specialists.chosen, addToast, setMessage]);
  const composerRef = useRef<HTMLDivElement>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMobile = useIsMobile();
  const phone = !!usePhoneChat();
  const desktop = !!useDesktopChat();
  const streamlined = phone || desktop;
  const uploadTrigger = useRef<HTMLButtonElement>(null);
  const [pinned, setPinned] = useState(false);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const pinKey = 'desktop-chat-tools:' + draftScope;
  useEffect(() => {
    if (!desktop) return;
    try { setPinned(localStorage.getItem(pinKey) === 'true'); } catch { setPinned(false); }
  }, [desktop, pinKey]);
  function togglePin() {
    try { localStorage.setItem(pinKey, String(!pinned)); } catch { /* Session only. */ }
    setPinned(!pinned);
    setOptions(false);
  }
  const [options, setOptions] = useState(false);
  const closeOptions = useCallback(() => setOptions(false), []);
  useEffect(() => {
    // A phone upload can create a thread while its options sheet is open.
    if (!phone || !visible || starter) setOptions(false);
    setIdeasOpen(false);
  }, [phone, desktop, visible, starter, threadId]);

  const [unsent,setUnsent]=useState<ReturnType<typeof pendingPrompt>>();
  useEffect(()=>{
    if(disabled||isStreaming) {setUnsent(undefined);return;}
    setUnsent(pendingPrompt(draftScope,threadId));
  },[threadId,disabled,isStreaming,draftScope]);
  // Draft persistence
  const { clearDraft, restoredEvent, dismissRestoredEvent, draftSaveError, clearDraftSaveError } = useDraftPersistence(threadId, message, setMessage, { scope: draftScope, creating: startingThread,specialist:specialists.chosen,restoreSpecialist:specialists.restore });
  useEffect(() => {
    if (!starter) return;
    setMessage(prev => prev ? prev + ' ' + starter.prompt : starter.prompt);
    textareaRef.current?.focus();
  }, [starter]);

  // Phase 2.3: seed the composer once with a shared payload (Android share
  // sheet). Declared AFTER useDraftPersistence so this effect runs after the
  // localStorage draft-restore effect on mount — otherwise a stale saved
  // draft for the 'new' thread would clobber the incoming share. The ref
  // guard ensures it applies only on the first mount that receives a draft.
  const draftAppliedRef = useRef(false);
  useEffect(() => {
    if (initialDraft && !draftAppliedRef.current) {
      draftAppliedRef.current = true;
      specialists.restore(undefined);
      setMessage(initialDraft);
    }
  }, [initialDraft, setMessage,specialists.restore]);

  // Resolve typed commands against the enabled command list.
  useEffect(() => {
    fetch('/api/chat/slash-commands')
      .then((r) => r.json())
      .then((d) =>
        setKnownCommandKeys(
          new Set((d.commands as Array<{ commandKey: string }>).map((c) => c.commandKey))
        )
      )
      .catch(() => { /* non-critical */ });
  }, []);

  // Fire toast when draft is restored or when draft save fails
  useEffect(() => {
    if (restoredEvent) {
      addToast('Draft restored', 'info', 4000);
      dismissRestoredEvent();
    }
  }, [restoredEvent, addToast, dismissRestoredEvent]);

  // Fire toast for draft save errors
  useEffect(() => {
    if (draftSaveError) {
      addToast(draftSaveError.message, 'error', 5000);
      clearDraftSaveError();
    }
  }, [draftSaveError, addToast, clearDraftSaveError]);


  // Input state management (COMPACT/EXPANDED/FOCUSED-WRITE)
  const { state: adaptiveState } = useInputState({
    value: message,
    isFocused,
    attachmentCount: currentUploads.length,
  });

  // Keep one real textarea mounted throughout the turn, including when
  // Enter leaves it focused. Only the optional tools fold away.
  const [showStreamTools, setShowStreamTools] = useState(false);
  useEffect(() => { if (!isStreaming) setShowStreamTools(false); }, [isStreaming]);
  const canFold = !welcome && !requireSources && !preferences.desktopGrant && !artifactComments.length && !isUploading;
  const compact = canFold && (isStreaming ? !showStreamTools : !isFocused && !message && !currentUploads.length);
  const inputState = desktop ? (options || pinned ? 'expanded' : 'compact') : compact ? 'compact' : adaptiveState === 'focused-write' ? 'focused-write' : 'expanded';

  const sharing = useDesktopShare(threadId, preferences.desktopGrant);
  const shareLabel = preferences.desktopGrant && sharing.label + ' · Public search paused';
  const waitingForShare = !!preferences.desktopGrant && sharing.current?.phase !== 'active';
  const webSearchRestriction = preferences.sourcePolicy?.mode === 'selected'
    ? 'Selected sources only. Switch to automatic sources to enable web search.'
    : preferences.desktopGrant ? 'Disconnect Desktop sharing to resume public search.' : undefined;
  const showWebSearch = preferences.webSearchEnabled && !webSearchRestriction;

  // Compute active feature badges for ChipSheet collapsed pill
  const activeFeatures = useMemo<ActiveFeatureBadge[]>(() => {
    const features: ActiveFeatureBadge[] = [];
    if (mode === 'autonomous') {
      features.push({ icon: <Bot size={12} />, label: 'Autonomous' });
    }
    if (showWebSearch) {
      features.push({ icon: <Globe size={12} />, label: 'Tavily search' });
    }
    if (preferences.effortMode && preferences.effortMode !== 'auto') {
      features.push({ icon: <Brain size={12} />, label: 'Effort · ' + (preferences.effortMode === 'off' ? 'minimum' : preferences.effortMode) });
    }
    if (preferences.targetLanguage !== 'en') {
      features.push({
        icon: <span className="text-[10px] font-bold">{preferences.targetLanguage.toUpperCase()}</span>,
        label: preferences.targetLanguage,
      });
    }
    if (preferences.showSources) {
      features.push({ icon: <BookOpen size={12} />, label: 'Sources' });
    }
    if (currentUploads.length > 0) {
      features.push({
        icon: <Paperclip size={12} />,
        label: `${currentUploads.length} file${currentUploads.length !== 1 ? 's' : ''}`,
      });
    }
    if (artifactComments.length > 0) {
      features.push({
        icon: <MessageSquareQuote size={12} />,
        label: `${artifactComments.length} comment${artifactComments.length !== 1 ? 's' : ''}`,
      });
    }
    return features;
  }, [mode, showWebSearch, preferences.effortMode, preferences.targetLanguage, preferences.showSources, currentUploads.length, currentModelInfo?.thinkingCapable, artifactComments.length]);


  // aria-live state announcements — announce input state transitions to screen readers
  const prevInputState = useRef(inputState);
  const [stateAnnouncement, setStateAnnouncement] = useState('');
  useEffect(() => {
    if (prevInputState.current !== inputState) {
      prevInputState.current = inputState;
      const labels: Record<string, string> = {
        compact: 'Compact input mode',
        expanded: 'Expanded input mode with options',
        'focused-write': 'Focused input mode',
      };
      setStateAnnouncement(labels[inputState] || '');
    }
  }, [inputState]);


  // Re-wrap when a divider moves or the welcome screen gives way to chat.
  // Only observe width changes so setting the height cannot create a resize loop.
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field) return;
    let width = 0;
    const resize = () => {
      if (!field.clientWidth || field.clientWidth === width) return;
      width = field.clientWidth;
      const limit = isMobile ? 84 : 150;
      field.style.height = 'auto';
      field.style.height = Math.min(field.scrollHeight, limit) + 'px';
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(field);
    return () => observer.disconnect();
  }, [message, isMobile, welcome, compact]);

  const isSubmitDisabled = disabled || isStreaming || !modelReady || waitingForShare;

  // Preference change handlers
  const handleWebSearchToggle = useCallback((enabled: boolean) => {
    if (preferences.sourcePolicy?.mode === 'selected') return;
    onPreferencesChange({ ...preferences, webSearchEnabled: enabled });
  }, [preferences, onPreferencesChange]);

  const handleLanguageChange = useCallback((languageCode: string) => {
    onPreferencesChange({ ...preferences, targetLanguage: languageCode });
  }, [preferences, onPreferencesChange]);

  const handleToneChange = useCallback((tone: string) => {
    onPreferencesChange({ ...preferences, responseTone: tone });
  }, [preferences, onPreferencesChange]);

  const handleVerbosityChange = useCallback((verbosity: Verbosity) => {
    onPreferencesChange({ ...preferences, verbosity });
  }, [preferences, onPreferencesChange]);

  const handleCustomToneChange = useCallback((custom: { name: string | null; instruction: string | null }) => {
    onPreferencesChange({
      ...preferences,
      customToneName: custom.name ?? undefined,
      customToneInstruction: custom.instruction ?? undefined,
    });
  }, [preferences, onPreferencesChange]);

  const handleCitationTrajectoryToggle = useCallback((enabled: boolean) => {
    onPreferencesChange({ ...preferences, showCitationTrajectory: enabled });
  }, [preferences, onPreferencesChange]);

  const handleSourcesToggle = useCallback((enabled: boolean) => {
    onPreferencesChange({ ...preferences, showSources: enabled });
  }, [preferences, onPreferencesChange]);

  const handleModelInfoChange = useCallback((model: { id: string; thinkingCapable?: boolean } | null, ready: boolean) => {
    setCurrentModelInfo(model && ready ? {id:model.id, thinkingCapable:Boolean(model.thinkingCapable)} : null);
  }, []);
  const effort = resolveEffort(currentModelInfo?.id ?? '', {mode: preferences.effortMode ?? 'auto', task:message});
  const effortHint = effort.supported
    ? 'Reasoning effort • ' + effort.tier + ' → ' + String(effort.value) + '. Minimum turns thinking off where supported.'
    : 'Reasoning effort depends on the selected model. Unknown models keep provider defaults.';

  const connecting = useRef(false);
  const currentThread = useRef(threadId);
  const resume = useRef<{id:string; threadId:string; origin:string; message:string} | null>(null);
  useLayoutEffect(()=>{ currentThread.current=threadId; },[threadId]);
  const handleSubmit = useCallback(() => {
    if (!message.trim() || isSubmitDisabled || startingThread.current) return;

    if (connecting.current) return;
    const target = !preferences.desktopGrant && preferences.sourcePolicy?.mode!=='selected' &&
      preferences.sourcePolicy?.webEnabled!==false && requestedDesktopOrigin(message, preferences.browserMode);
    if (target) {
      connecting.current=true;
      setCreating(true);
      void (async()=>{
        try {
          if (!threadId) startingThread.current=true;
          const owner=threadId || (await onStartThread())?.id;
          if (!owner) throw Error('Could not start a conversation for this request.');
          const pair=await requestDesktopPair(owner,target);
          if (currentThread.current!==owner) return;
          resume.current={id:pair.id,threadId:owner,message,origin:target};
          sharing.setShare(pair);
          onPreferencesChange({...preferences,desktopGrant:pair.id});
          if (streamlined) setOptions(false);
        } catch (error) {
          addToast(error instanceof Error ? error.message : 'Desktop access unavailable.', 'error');
        } finally {
          startingThread.current=false;
          connecting.current=false;
          setCreating(false);
        }
      })();
      return;
    }
    resume.current=null;

    if(requireDeckChoice){addToast('Choose a presentation to revise first.', 'error');return;}
    if(specialists.problem)return;
    const {finalMessage:output,toolHints}=buildSubmitPayload({
      message,activeAgentMentions:[],activeSlashCommands:[],knownAgentIds:new Set(),knownCommandKeys,
      pipelineModeState:'strict',maxSlashCommands:MAX_SLASH_COMMANDS,
    });
    const specialist=specialists.selection;
    specialists.clear();
    // Carry any immediately typed follow-up through the new thread ID handoff.
    if (!threadId) startingThread.current = true;
    void onSend(output||message.trim(), mode, { ...preferences, toolHints, specialist }, onSendOptions)
      .finally(() => { startingThread.current = false; });
    setMessage('');
    if (desktop) {
      setOptions(false);
      setIdeasOpen(false);
    }
    setIsFocused(false);
    clearDraft();
    // Reset mode to normal after sending
    setMode('normal');
  }, [
    message,
    isSubmitDisabled,
    desktop,
    threadId,
    onSend,
    mode,
    preferences,
    activeSlashCommands,
    clearDraft,
    specialists,
    knownCommandKeys,
    requireDeckChoice,revising,onSendOptions,
    sharing.setShare, onPreferencesChange, onStartThread, addToast, streamlined,
  ]);

  // Only resume the exact send that requested this origin. Never send a new
  // draft or a message from another conversation in response to a late grant.
  useEffect(()=>{
    const queued=resume.current;
    if (!queued) return;
    if (queued.threadId!==threadId || queued.message!==message || queued.id!==preferences.desktopGrant ||
        sharing.current?.phase==='stopped' || preferences.sourcePolicy?.mode==='selected' ||
        preferences.sourcePolicy?.webEnabled===false) {
      resume.current=null;
      return;
    }
    if (!isSubmitDisabled && sharing.current?.phase==='active' && queued.origin===sharing.current.origin) {
      resume.current=null;
      handleSubmit();
    }
  },[handleSubmit,isSubmitDisabled,message,preferences,sharing.current,threadId]);

  const artifactCommentsSlot = useMemo(() => {
    if (artifactComments.length === 0) return null;
    return (
      <div className="mb-2 flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {artifactComments.map((comment, idx) => (
          <ArtifactContextChip
            key={comment.commentId}
            comment={comment}
            index={idx}
            total={artifactComments.length}
            onRemove={onRemoveArtifactComment}
          />
        ))}
      </div>
    );
  }, [artifactComments, onRemoveArtifactComment]);

  // Memoized keyboard shortcut callbacks to prevent listener re-binding
  const focusTextarea = useCallback(() => {
    textareaRef.current?.focus();
  }, []);

  const blurTextarea = useCallback(() => {
    textareaRef.current?.blur();
  }, []);

  // Keyboard shortcuts (desktop only)
  useKeyboardShortcuts({
    onFocus: focusTextarea,
    onBlur: blurTextarea,
    onSend: handleSubmit,
    onTogglePlusMenu: undefined,
    textareaRef: textareaRef as React.RefObject<HTMLTextAreaElement>,
    disabled: isMobile || !visible,
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      // When a trigger menu is open, Enter/Tab selects the highlighted item via
      // the menu's window-level keydown listener (which calls preventDefault,
      // so no newline is inserted). Submitting here would fire before that
      // listener and send the raw partial trigger token.
      if (mentionMenuOpen || slashMenuOpen) return;
      // On mobile, Enter always inserts a new line (submit via button only)
      if (isMobile) return;
      // Shift+Enter or Ctrl/Cmd+Enter = new line
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        return; // Allow default new line behavior
      }
      // Enter alone = submit
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleVoiceTranscript = (text: string) => {
    setMessage((prev) => prev + (prev ? ' ' : '') + text);
    textareaRef.current?.focus();
  };

  useEffect(() => () => {
    if (blurTimerRef.current !== null) {
      clearTimeout(blurTimerRef.current);
    }
  }, []);

  const handleFocus = () => {
    if (blurTimerRef.current !== null) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    setIsFocused(true);
    onFocus?.();
  };

  const handleBlur = () => {
    // A category trigger is rendered only while the adaptive composer is
    // expanded. Browser event order fires textarea blur before the trigger's
    // click; collapsing synchronously therefore unmounted the trigger before
    // its click could open the dropdown. Defer the decision until focus has
    // settled, and treat the portalled category dropdown as part of the
    // composer even though it lives under document.body.
    if (blurTimerRef.current !== null) {
      clearTimeout(blurTimerRef.current);
    }
    blurTimerRef.current = setTimeout(() => {
      blurTimerRef.current = null;
      const activeElement = document.activeElement;
      const focusRemainsInComposer = activeElement instanceof Node
        && composerRef.current?.contains(activeElement);
      const focusMovedToCategoryDropdown = activeElement instanceof Element
        && activeElement.closest('[data-category-dropdown="true"]');

      if (focusRemainsInComposer || focusMovedToCategoryDropdown) return;

      setIsFocused(false);
      setShowStreamTools(false);
      onBlur?.();
    }, 0);
  };

  // Upload a single file
  const uploadFile = useCallback(async (file: File) => {
    if (!threadId) return;

    setIsUploading(true);

    try {
      const formData = new FormData();
      formData.append('file', file);

      const response = await fetch(`/api/threads/${threadId}/upload`, {
        method: 'POST',
        body: formData,
      });

      if (response.ok) {
        const data = await response.json();
        const threadUploadItem: ThreadUploadItem | undefined =
          typeof data.id === 'number' && typeof data.size === 'number'
            ? {
                id: data.id as number,
                threadId,
                filename: data.filename as string,
                fileType: data.fileType as string,
                fileSize: data.size as number,
                uploadedAt: new Date().toISOString(),
              }
            : undefined;
        onUploadComplete({ filename: data.filename as string, item: threadUploadItem });
      } else {
        const errorData = await response.json();
        const errorMsg = errorData.error || 'Failed to upload file';
        addToast(errorMsg, 'error', 5000);
      }
    } catch (error) {
      addToast('Failed to upload file. Please try again.', 'error', 5000);
    } finally {
      setIsUploading(false);
    }
  }, [threadId, onUploadComplete, addToast]);

  // Handle paste event for file uploads
  const handlePaste = useCallback(async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items || !threadId) return;

    // Extract files from clipboard
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          files.push(file);
        }
      }
    }

    // If no files, let default paste behavior handle it (text paste)
    if (files.length === 0) return;

    // Prevent default paste for file uploads
    e.preventDefault();

    // Upload each file
    for (const file of files) {
      await uploadFile(file);
    }
  }, [threadId, uploadFile]);

  // Keep the selectors mounted even when options are closed. The model
  // selector owns readiness checks and the uploader can start a new thread.
  const upload = (
            <FileUpload triggerRef={desktop ? uploadTrigger : undefined} threadId={threadId} currentUploads={currentUploads} onUploadComplete={onUploadComplete}
              onUrlSourceAdded={onUrlSourceAdded} disabled={creating || disabled || preferences.sourcePolicy?.mode==='selected'}
              onPrepare={async()=>{
                if (startingThread.current) return false;
                startingThread.current=true;
                setCreating(true);
                try {
                  const thread=await onStartThread();
                  if (!thread) {
                    startingThread.current=false;
                    addToast('Could not start a chat. Check the category and try again.', 'error');
                  }
                  return !!thread;
                } finally { setCreating(false); }
              }}/>
  );
  const controls = <>
            {(streamlined || inputState!=='focused-write') && categoryChipSlot}
            {currentModelInfo && (
              <label className="inline-flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300" title={effortHint}>
                <Brain size={16} />{phone && 'Effort'}
                <select aria-label="Reasoning effort" className="max-w-24 bg-transparent py-1"
                  disabled={disabled || !modelReady} value={preferences.effortMode ?? 'auto'}
                  onChange={e => onPreferencesChange({ ...preferences, effortMode: readEffort(e.target.value), thinkingEnabled: e.target.value !== 'off' })}>
                  {effortModes.map(mode => <option key={mode} value={mode}>{mode === 'off' ? 'Minimum' : mode[0].toUpperCase()+mode.slice(1)}</option>)}
                </select>
              </label>
            )}
  </>;
  const model = (
            <ModelSelector compactDisplay={desktop}
              threadId={threadId}
              pendingModelId={pendingModelId}
              onPendingModelChange={onPendingModelChange}
              onModelStatusChange={onModelStatusChange}
              onModelInfoChange={handleModelInfoChange}
              lastAutoPick={lastAutoPick}
              requireStrictSourceModel={preferences.sourcePolicy?.mode === 'selected'}
            />

  );
  const selectors = <>{upload}{!desktop && controls}{model}</>;
  const tools = (
        <div className={streamlined ? 'relative space-y-2' : compact ? 'hidden' : 'relative mt-1'}>
          <span className="block text-xs text-slate-600 empty:hidden">
            {preferences.sourcePolicy?.mode === 'selected'
              ? 'Selected sources only · Web search off'
              : preferences.desktopGrant
                ? shareLabel
                : preferences.webSearchEnabled ? 'Web search · Tavily' : 'Web search off'}
            {showWebSearch && preferences.browserMode && preferences.browserMode !== 'auto' &&
              ' · Interactive browser ' + preferences.browserMode}
            {mode==='autonomous' && ' · Advanced mode'}
          </span>
          <div className={streamlined ? 'float-right [&>button>span]:inline' : 'float-right'}>
            <PlusMenu
              mode={mode}
              onModeChange={setMode}
              autonomousAdminDisabled={autonomousAdminDisabled}
              webSearchEnabled={preferences.webSearchEnabled}
              webSearchRestriction={webSearchRestriction}
              onWebSearchToggle={handleWebSearchToggle}
              selectedLanguage={preferences.targetLanguage}
              onLanguageChange={handleLanguageChange}
              selectedTone={preferences.responseTone}
              onToneChange={handleToneChange}
              selectedVerbosity={preferences.verbosity}
              onVerbosityChange={handleVerbosityChange}
              customToneName={preferences.customToneName}
              customToneInstruction={preferences.customToneInstruction}
              onCustomToneChange={handleCustomToneChange}
              showCitationTrajectory={preferences.showCitationTrajectory}
              onCitationTrajectoryToggle={handleCitationTrajectoryToggle}
              showSources={preferences.showSources}
              onSourcesToggle={handleSourcesToggle}
              adminSourcesDisabled={adminSourcesDisabled}
              adminCitationTrajectoryDisabled={adminCitationTrajectoryDisabled}
            />
          </div>
        <details open={requireSources || !!preferences.desktopGrant || undefined}
          className="max-w-full text-sm open:pb-1">
          <summary className="w-fit cursor-pointer py-2 text-sm font-medium text-slate-600 hover:text-blue-700">Tools &amp; sources</summary>
          <div className="mt-2 max-h-[32dvh] space-y-2 overflow-y-auto rounded-xl bg-slate-50 p-2">
            {sourceControls}
            <BrowserControls sharing={sharing} onOpen={onOpenBrowser} key={threadId ?? 'new'} threadId={threadId} disabled={!!disabled}
              preferences={preferences} change={onPreferencesChange} />
          </div>
        </details>
        </div>
  );

  // Unified layout for both mobile and desktop
  return (
    <div ref={composerRef} data-desktop-composer={desktop ? 'true' : undefined}
      className={streamlined ? 'bg-white pt-2' : isStreaming ? 'bg-white pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]' : 'bg-white pt-2'}
      onBlur={handleBlur} data-state={inputState}>
      {sharing.current?.phase==='pending' && <DesktopApproval key={sharing.current.id} sharing={sharing} cancel={()=>{
        resume.current=null;
        sharing.setShare(undefined);
        onPreferencesChange({...preferences,desktopGrant:undefined});
      }}/>}
      {unsent && unsent.thread===threadId && !disabled && !isStreaming &&
        <div className="flex items-center gap-3 px-2 pb-1 text-xs text-slate-700">
          <span>Unconfirmed prompt</span>
          <button type="button" disabled={!!message.trim()} className="underline disabled:opacity-50" onClick={()=>{
            setMessage(unsent.text);
            specialists.restore(unsent.specialist);
            forgetPrompt(draftScope,threadId,unsent.id);
            setUnsent(undefined);
          }}>Restore draft</button>
          <button type="button" className="underline" onClick={()=>{
            forgetPrompt(draftScope,threadId,unsent.id);setUnsent(undefined);
          }}>Dismiss</button>
        </div>}
      {/* Screen reader state announcements */}
      <span role="status" aria-live="polite" className="sr-only">
        {stateAnnouncement}
      </span>
      {desktop && <div className="mb-1 flex max-h-[22dvh] flex-wrap items-center gap-2 overflow-y-auto text-xs empty:hidden">
        {categoryName && !pinned && <button type="button" className="max-w-full truncate rounded-full bg-blue-50 px-3 py-1.5 text-blue-800"
          onClick={()=>setOptions(true)}>{categoryName}</button>}
        {(requireSources || preferences.desktopGrant || !preferences.webSearchEnabled || mode==='autonomous' ||
          (preferences.browserMode && preferences.browserMode!=='auto') || (preferences.effortMode && preferences.effortMode!=='auto')) &&
          <button type="button" onClick={()=>setOptions(true)} className="rounded-lg bg-slate-100 px-2 py-1.5 text-left text-slate-800">
            {[
              shareLabel,
              requireSources && (preferences.sourcePolicy?.mode==='selected' ? 'Selected sources only · Web search off' : 'Check sources'),
              !requireSources && !preferences.webSearchEnabled && 'Web search off',
              preferences.browserMode && preferences.browserMode!=='auto' && 'Interactive browser '+preferences.browserMode,
              mode==='autonomous' && 'Advanced mode',
              preferences.effortMode && preferences.effortMode!=='auto' && 'Effort · '+preferences.effortMode,
            ].filter(Boolean).join(' · ')}
          </button>}
        {attachmentChipsSlot}
        {artifactCommentsSlot}
      </div>}
      {phone && <>
        <Portal>
          <MobileMenuDrawer sheet side="right" title="Chat options" isOpen={options} onClose={closeOptions}>
            <div className="space-y-4 px-5 py-4">
              <div className="flex flex-wrap items-center gap-3 [&_button]:min-h-11 [&_select]:min-h-11">{selectors}</div>
              {tools}
              <details>
                <summary className="cursor-pointer py-2 text-sm font-medium text-slate-700">
                  <Lightbulb className="mx-1 inline" size={17}/> Prompt ideas
                </summary>
                {phoneIdeas}
              </details>
            </div>
          </MobileMenuDrawer>
        </Portal>
        <div className="flex max-h-[23dvh] flex-wrap items-center gap-1 overflow-auto pb-1 text-xs empty:hidden">
          {categoryName && <button className="max-w-full truncate rounded-full bg-blue-50 px-3 py-2 text-blue-800" onClick={()=>setOptions(true)}>{categoryName}</button>}
          {(requireSources || preferences.desktopGrant || !modelReady || mode==='autonomous' || !preferences.webSearchEnabled) &&
            <button className="rounded-lg bg-slate-100 px-2 py-2 text-left text-slate-800" onClick={()=>setOptions(true)}>
              {shareLabel && shareLabel + ' · '}
              {requireSources && (preferences.sourcePolicy?.mode==='selected' ? 'Selected sources only · ' : 'Check sources · ')}
              {!modelReady && 'Check model · '}
              {mode==='autonomous' && 'Advanced mode · '}
              {!preferences.webSearchEnabled && 'Web search off · '}
              Settings
            </button>}
          {attachmentChipsSlot}
          {artifactCommentsSlot}
        </div>
      </>}
      {(!(compact||phone||isStreaming)||specialists.expanded)&&specialists.picker}
      <CommandChips commands={activeSlashCommands} message={message} edit={setMessage}/>
      <div className={desktop
        ? 'desktop-prompt relative flex flex-wrap items-center gap-1 rounded-[32px] border border-slate-200 bg-white px-3 py-2 shadow-[0_5px_22px_rgba(30,55,90,0.08)] focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-50'
        : phone
        ? 'relative flex items-center gap-1 rounded-[30px] border border-slate-200 bg-white p-1.5 shadow-[0_4px_22px_rgba(30,55,90,0.08)] focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-50'
        : `relative rounded-2xl border border-slate-200 bg-white shadow-[0_4px_22px_rgba(30,55,90,0.06)] focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-50 ${
        compact ? 'flex items-center gap-1 py-1.5 pl-3 pr-2' : welcome ? 'p-3 md:p-4' : 'p-3'
      }`}>

        {/* Chip slots: CategoryChip + AttachmentChipsRow + ArtifactComments (visible in EXPANDED state) */}
        {/* On mobile FOCUSED-WRITE, chips are shown in the ChipSheet instead */}
        {!streamlined && (categoryChipSlot || attachmentChipsSlot || artifactCommentsSlot) && (!compact || artifactComments.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {/* On mobile focused-write, show ChipSheet collapsed pill instead of inline chips */}
            {isMobile && inputState === 'focused-write' ? (
              <ChipSheet
                isOpen={chipSheetOpen}
                onClose={() => setChipSheetOpen(false)}
                activeFeatures={activeFeatures}
                categoryChipSlot={categoryChipSlot}
                attachmentChipsSlot={attachmentChipsSlot}
                artifactCommentsSlot={artifactCommentsSlot}
                modeChips={
                  <InlineModeChips
                    mode={mode}
                    onModeChange={setMode}
                    webSearchEnabled={showWebSearch}
                    webSearchRestricted={!!webSearchRestriction}
                    onWebSearchToggle={handleWebSearchToggle}
                    autonomousAdminDisabled={autonomousAdminDisabled}
                    disabled={disabled}
                  />
                }
                languageToneChips={
                  <InlineLanguageToneChips
                    selectedLanguage={preferences.targetLanguage}
                    onLanguageChange={handleLanguageChange}
                    selectedTone={preferences.responseTone}
                    onToneChange={handleToneChange}
                    selectedVerbosity={preferences.verbosity}
                    onVerbosityChange={handleVerbosityChange}
                    customToneName={preferences.customToneName}
                    customToneInstruction={preferences.customToneInstruction}
                    onCustomToneChange={handleCustomToneChange}
                    disabled={disabled}
                  />
                }
              />
            ) : (
              <>
                {attachmentChipsSlot}
                {artifactCommentsSlot}
              </>
            )}
          </div>
        )}

        {/* Uploading Indicator - kept inline as it's transient but active */}
        {isUploading && (
          <div className="mb-2 p-2 bg-blue-50 text-blue-600 rounded-lg text-sm flex items-center gap-2">
            <Loader2 size={14} className="animate-spin" />
            Uploading file...
          </div>
        )}

        {/* Agent mention menu */}
        {mentionMenuOpen && preferences.sourcePolicy?.mode!=='selected' && mode==='normal' && !preferences.desktopGrant && (
          <AgentMentionMenu {...specialists.menu}
            query={mentionQuery}
            onSelect={(option) => {
              const span = triggerSpanRef.current;
              if (!span || span.kind!=='at') return;
              // A selection lives in the chip. Keep the prompt and any /commands intact.
              const end = span.start + 1 + mentionQuery.length;
              specialists.pick(option);
              setMessage(prev => replaceTriggerToken(prev, span.start, end, ''));
              requestAnimationFrame(() => textareaRef.current?.setSelectionRange(span.start, span.start));
              setMentionMenuOpen(false);
              setMentionQuery('');
              triggerSpanRef.current = null;
              textareaRef.current?.focus();
            }}
            onDismiss={() => {
              setMentionMenuOpen(false);
              setMentionQuery('');
              triggerSpanRef.current = null;
            }}
          />
        )}

        {/* Slash command menu */}
        {slashMenuOpen && (
          <SlashCommandMenu
            query={slashQuery}
            onSelect={(commandKey) => {
              const span = triggerSpanRef.current;
              const end = textareaRef.current?.selectionStart ?? message.length;
              const replacement = `/${commandKey} `;
              if (activeSlashCommands.length < MAX_SLASH_COMMANDS) {
                // Replace the partial /query with the full /commandKey token.
                if (span) {
                  const newCursorPos = span.start + replacement.length;
                  setMessage((prev) =>
                    replaceTriggerToken(prev, span.start, end, replacement)
                  );
                  setTimeout(() => {
                    textareaRef.current?.setSelectionRange(newCursorPos, newCursorPos);
                  }, 0);
                } else {
                  setMessage((prev) =>
                    prev.replace(/(?:^|\s)\/\S+/, ` ${replacement}`.trimStart())
                  );
                }
                setKnownCommandKeys(prev=>new Set([...prev,commandKey.toLowerCase()]));
              }
              setSlashMenuOpen(false);
              setSlashQuery('');
              triggerSpanRef.current = null;
              textareaRef.current?.focus();
            }}
            onDismiss={() => {
              setSlashMenuOpen(false);
              setSlashQuery('');
              triggerSpanRef.current = null;
            }}
          />
        )}

        {streamlined && <button type="button" aria-label="Chat options" aria-haspopup={phone ? 'dialog' : undefined} aria-expanded={options}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700" onClick={()=>desktop ? setOptions(current=>!current) : setOptions(true)}>
          <Plus size={22}/>
        </button>}
        {(compact||phone||isStreaming)&&specialists.trigger}
        {/* Textarea - responsive sizing */}
        <textarea
          ref={textareaRef}
          value={message}
          onChange={(e) => {
            const val = e.target.value;
            const cursorPos = e.target.selectionStart ?? val.length;
            setMessage(val);

            // Match @ and / at the caret, including inside a longer draft.
            const textBeforeCursor = val.slice(0, cursorPos);
            const atMatch = textBeforeCursor.match(/(?:^|\s)(@)([a-z0-9_-]*)$/i);
            const slashMatch = textBeforeCursor.match(/(?:^|\s)(\/)([a-z0-9_-]*)$/);

            if (atMatch && preferences.sourcePolicy?.mode!=='selected' && mode==='normal' && !preferences.desktopGrant) {
              triggerSpanRef.current = { start: cursorPos - 1 - atMatch[2].length, kind: 'at' };
              setMentionQuery(atMatch[2]);
              setMentionMenuOpen(true);
              setSlashMenuOpen(false);
              setSlashQuery('');
            } else if (slashMatch && activeSlashCommands.length < MAX_SLASH_COMMANDS) {
              triggerSpanRef.current = { start: cursorPos - 1 - slashMatch[2].length, kind: 'slash' };
              setSlashQuery(slashMatch[2]);
              setSlashMenuOpen(true);
              setMentionMenuOpen(false);
              setMentionQuery('');
            } else {
              triggerSpanRef.current = null;
              setSlashMenuOpen(false);
              setMentionMenuOpen(false);
              setSlashQuery('');
              setMentionQuery('');
            }
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onFocus={handleFocus}
          onClick={() => { if (!isFocused) handleFocus(); }}
          aria-label="Message"
          placeholder={streamlined ? (isStreaming ? 'Draft a reply' : welcome ? 'Ask anything' : 'Ask a follow-up') : isStreaming ? 'Draft a follow-up…' : compact ? 'Message…' : 'Ask a question or describe what you need…'}
          disabled={isUploading}
          rows={1}
          enterKeyHint={isMobile || isStreaming ? 'enter' : 'send'}
          className={`block min-w-0 w-full bg-transparent resize-none focus:outline-none text-gray-900 placeholder-slate-500 ${
            streamlined ? 'min-h-11 flex-1 px-1 py-2.5 text-base leading-6' : compact ? 'flex-1 leading-7 max-h-[30dvh]' : welcome ? 'min-h-[72px] text-base md:min-h-[92px] md:text-lg' : isMobile ? 'min-h-[28px] max-h-[84px] leading-7' : 'min-h-[28px] leading-7 max-h-[30dvh]'
          }`}
        />

        <div className={streamlined || compact ? 'contents' : 'mt-2 flex flex-wrap items-center gap-2'}>
          <div className={!desktop && compact ? 'hidden' : 'contents'}>
            {!phone && selectors}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {!streamlined && (compact || (canFold && isStreaming)) && <button type="button" title="Message options" aria-label="Message options"
              aria-expanded={!compact}
              className="rounded-full p-2 text-slate-500 hover:bg-slate-100"
              onClick={() => {
                if (isStreaming) setShowStreamTools(current => !current);
                else setIsFocused(true);
                textareaRef.current?.focus();
              }}>
              <SlidersHorizontal size={18} />
            </button>}
            {streamlined ? <div className={message.trim() || isStreaming ? '[&>button[title]]:hidden' : '[&>button]:min-h-11 [&>button]:min-w-11 [&>button]:text-blue-600'}>
              <VoiceInput onTranscript={handleVoiceTranscript}/>
            </div> : <VoiceInput onTranscript={handleVoiceTranscript}/>}
            {/* Right action: Send or Stop (during streaming) */}
            {isStreaming ? (
              <button
                onClick={onAbort}
                className={streamlined ? 'grid size-11 place-items-center rounded-full bg-slate-900 text-white' : 'p-2.5 rounded-full text-white transition-all bg-red-500 hover:bg-red-600 flex-shrink-0'}
                title="Stop generation"
                aria-label="Stop generation"
              >
                <Square size={18} fill="currentColor" />
              </button>
            ) : streamlined && !message.trim() ? null : (
              <button
                onClick={handleSubmit}
                disabled={creating || isSubmitDisabled || !message.trim()}
                className={(streamlined ? 'grid size-11 place-items-center ' : '')+'p-2.5 rounded-full text-white transition-all disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0'}
                style={{
                  backgroundColor: 'var(--accent-color)',
                }}
                onMouseEnter={(e) => {
                  if (!isSubmitDisabled && message.trim()) {
                    e.currentTarget.style.backgroundColor = 'var(--accent-hover)';
                  }
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = 'var(--accent-color)';
                }}
                title={waitingForShare ? 'Approve the tab or disconnect to send' : 'Send message'}
                aria-label="Send message"
              >
                <ArrowUp size={18} strokeWidth={2.5} />
              </button>
            )}
          </div>
        </div>
        {!streamlined && tools}
      </div>
      {desktop && <>
        <div hidden={!options && !pinned} className="mt-2 max-h-[35dvh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3 text-sm text-slate-700"
          onKeyDown={event=>{
            if (event.key==='Escape' && !document.querySelector('[data-category-dropdown],[data-modal-root]')) {
              setOptions(false);
              textareaRef.current?.focus();
            }
          }}>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {options && <button type="button" className="flex items-center gap-1 rounded-lg px-2 py-2 hover:bg-slate-50 disabled:opacity-50"
              disabled={creating || disabled || preferences.sourcePolicy?.mode==='selected'} onClick={()=>uploadTrigger.current?.click()}>
              <Paperclip size={16}/> Attach
            </button>}
            {controls}
            <button type="button" className="ml-auto rounded-lg px-2 py-2 text-xs text-blue-700 hover:bg-blue-50"
              aria-pressed={pinned} onClick={togglePin}>{pinned ? 'Unpin tools' : 'Always show tools'}</button>
          </div>
          {tools}
          {options && !welcome && <>
            <button type="button" className="mt-2 text-sm" aria-expanded={ideasOpen} onClick={()=>setIdeasOpen(!ideasOpen)}>Prompt ideas</button>
            {ideasOpen && desktopIdeas}
          </>}
        </div>
        {welcome && <div className="mt-2 flex justify-center">
          <button type="button" aria-expanded={ideasOpen} onClick={()=>setIdeasOpen(!ideasOpen)}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"><Lightbulb size={15}/> Prompt ideas</button>
        </div>}
        {welcome && ideasOpen && desktopIdeas}
      </>}
    </div>
  );
});
export default MessageInput;
