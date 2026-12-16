'use client';

import type { StarterPrompt } from '@/types';
import StarterButtons from './StarterButtons';
import SuggestionGrid from './SuggestionGrid';

interface ChatWelcomeProps {
  title: string;
  message: string;
  starterPrompts: StarterPrompt[];
  globalStarterPrompts: StarterPrompt[];
  loadingStarters: boolean;
  loading: boolean;
  onStarterSelect: (prompt: string) => void;
}

export default function ChatWelcome({
  title,
  message,
  starterPrompts,
  globalStarterPrompts,
  loadingStarters,
  loading,
  onStarterSelect,
}: ChatWelcomeProps) {
  const prompts = starterPrompts.length ? starterPrompts : globalStarterPrompts;
  return (
    <div className="mb-2 mt-5 space-y-4">
      <div className="flex flex-wrap gap-2">
        {(prompts.length ? prompts.slice(0,3) : [
          {label:'Review a document', prompt:'Review the attached document and summarize the key decisions.'},
          {label:'Research a topic', prompt:'Research and compare the following topic: '},
          {label:'Create something', prompt:'Help me create '},
        ]).map(({label,prompt},index)=><button key={index}
          className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm text-slate-800 hover:border-blue-400 hover:bg-blue-50"
          disabled={loading || loadingStarters} onClick={()=>onStarterSelect(prompt)}>{label}</button>)}
      </div>
      <details>
        <summary className="cursor-pointer text-sm text-slate-600 hover:text-blue-700">More ideas and guidance</summary>
        <div className="my-4 space-y-2 text-sm text-slate-600">
          <p className="font-semibold">{title}</p>
          <p>{message}</p>
        </div>
        {starterPrompts.length ? <StarterButtons starters={starterPrompts.slice(3)} onSelect={onStarterSelect} disabled={loading || loadingStarters}/>
          : (!globalStarterPrompts.length || globalStarterPrompts.length>3) && <SuggestionGrid starters={globalStarterPrompts.slice(3)} onSelect={onStarterSelect} disabled={loading}/>}
      </details>
    </div>
  );
}
