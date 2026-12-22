'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { SlidersHorizontal } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import ModeToggle, { ChatMode } from './ModeToggle';
import WebSearchToggle from './WebSearchToggle';
import CitationTrajectoryToggle from './CitationTrajectoryToggle';
import SourcesToggle from './SourcesToggle';
import VerbositySelector from './VerbositySelector';
import SaveToneToProfileButton from './SaveToneToProfileButton';
import type { Verbosity } from '@/lib/response-style';

// Lazy-load LanguageSelector and ToneSelector (rarely used on first interaction)
const DynamicLanguageSelector = dynamic(() => import('./LanguageSelector'), { ssr: false });
const DynamicToneSelector = dynamic(() => import('./ToneSelector'), { ssr: false });


interface PlusMenuProps {
  // ModeToggle props
  mode: ChatMode;
  onModeChange: (mode: ChatMode) => void;
  autonomousAdminDisabled?: boolean;
  // WebSearchToggle props
  webSearchEnabled: boolean;
  webSearchRestriction?: string;
  onWebSearchToggle: (enabled: boolean) => void;
  // LanguageSelector props
  selectedLanguage: string;
  onLanguageChange: (languageCode: string) => void;
  // ToneSelector props
  selectedTone: string;
  onToneChange: (tone: string) => void;
  // VerbositySelector props
  selectedVerbosity: string;
  onVerbosityChange: (verbosity: Verbosity) => void;
  // Transient custom persona props
  customToneName?: string | null;
  customToneInstruction?: string | null;
  onCustomToneChange?: (custom: { name: string | null; instruction: string | null }) => void;
  // CitationTrajectoryToggle props
  showCitationTrajectory: boolean;
  onCitationTrajectoryToggle: (enabled: boolean) => void;
  // SourcesToggle props
  showSources: boolean;
  onSourcesToggle: (enabled: boolean) => void;
  adminSourcesDisabled?: boolean;
  // CitationTrajectoryToggle admin control
  adminCitationTrajectoryDisabled?: boolean;
  // General
  disabled?: boolean;
}

export default function PlusMenu({
  mode,
  onModeChange,
  autonomousAdminDisabled,
  webSearchEnabled,
  webSearchRestriction,
  onWebSearchToggle,
  selectedLanguage,
  onLanguageChange,
  selectedTone,
  onToneChange,
  selectedVerbosity,
  onVerbosityChange,
  customToneName,
  customToneInstruction,
  onCustomToneChange,
  showCitationTrajectory,
  onCitationTrajectoryToggle,
  showSources,
  onSourcesToggle,
  adminSourcesDisabled,
  adminCitationTrajectoryDisabled,
  disabled,
}: PlusMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label="Chat settings" title="Chat settings" onClick={()=>setIsOpen(true)}
        className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm text-slate-600 hover:bg-slate-100">
        <SlidersHorizontal size={17}/><span className="hidden lg:inline">Settings</span>
      </button>
      <Modal isOpen={isOpen} onClose={()=>setIsOpen(false)} title="Chat settings">
           {/* Capabilities Section */}
           <div className="border-t border-gray-100 pt-2">
             <div className="text-xs uppercase text-gray-500 font-medium mb-2">Capabilities</div>
             <div className="flex items-center gap-2">
               <ModeToggle mode={mode} onModeChange={onModeChange} disabled={disabled} adminDisabled={autonomousAdminDisabled} />
               <WebSearchToggle
                 enabled={webSearchEnabled && !webSearchRestriction}
                 onToggle={onWebSearchToggle}
                 disabled={disabled || !!webSearchRestriction}
               />
                <CitationTrajectoryToggle
                  enabled={showCitationTrajectory}
                  onToggle={onCitationTrajectoryToggle}
                  disabled={disabled}
                  adminDisabled={adminCitationTrajectoryDisabled}
                />
               <SourcesToggle
                 enabled={showSources}
                 onToggle={onSourcesToggle}
                 disabled={disabled}
                 adminDisabled={adminSourcesDisabled}
               />
             </div>
           </div>

           <p className="mt-2 text-xs text-slate-600" role="status">
             {webSearchRestriction ?? (webSearchEnabled
               ? 'Tavily is the default for public research with any interactive browser setting.'
               : 'Web search is off. Turn on the globe for public research.')}
           </p>

           {/* Language & Tone Section */}
           <div className="border-t border-gray-100 pt-2 mt-2">
             <div className="text-xs uppercase text-gray-500 font-medium mb-2">Language & Tone</div>
             <div className="space-y-2">
               <DynamicLanguageSelector
                 selectedLanguage={selectedLanguage}
                 onLanguageChange={onLanguageChange}
                 disabled={disabled}
               />
               <DynamicToneSelector
                 selectedTone={selectedTone}
                 onToneChange={onToneChange}
                 customToneName={customToneName}
                 customToneInstruction={customToneInstruction}
                 onCustomToneChange={onCustomToneChange}
                 disabled={disabled}
               />
               <div className="flex items-center justify-between pt-1">
                 <span className="text-sm text-gray-700">Length</span>
                 <VerbositySelector
                   selectedVerbosity={selectedVerbosity}
                   onVerbosityChange={onVerbosityChange}
                   disabled={disabled}
                 />
               </div>
               <SaveToneToProfileButton
                 tone={selectedTone}
                 verbosity={selectedVerbosity}
                 customToneName={customToneName}
                 customToneInstruction={customToneInstruction}
                 disabled={disabled}
               />
             </div>
           </div>

      </Modal>
    </>
  );
}
