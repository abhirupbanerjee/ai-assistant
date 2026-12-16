'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { ArrowRight, ArrowUpRight, ShieldCheck } from 'lucide-react';
import BotIcon from '@/components/ui/BotIcon';
import Modal from '@/components/ui/Modal';
import { destinations } from '@/components/layout/destinations';

const examples = {
  Chat: {
    title: 'Ask and create',
    personal: ['Turn my meeting notes into a follow-up email.', 'Thanks for meeting today. I’ll send the revised outline on Tuesday. Could you confirm the launch date by Friday?'],
    team: ['Compare two policy drafts and summarize what changed.', 'The revised draft adds a quarterly review and assigns each department a policy owner. The reporting deadline stays the same.'],
  },
  Champ: {
    title: 'Monitor and report',
    personal: ['Check a grants page every Friday for new opportunities.', 'Weekly brief · Two new grants appeared on the page. The first application deadline is May 14.'],
    team: ['Check a regulator’s notices each morning and prepare a brief.', 'Morning brief · One new consultation appeared today. Review the notice before the comment period closes.'],
  },
  Dev: {
    title: 'Technical design and review',
    personal: ['Review my app’s code and cyber risks before launch.', 'Design review · Map where the form sends data. Check the code change and record who can access submissions in the cyber review.'],
    team: ['Review our dashboard code and assess cyber risks.', 'Design review · Trace both data sources to the dashboard. Assign a code reviewer and request access-control evidence for the cyber review.'],
  },
  Sites: {
    title: 'Build and publish',
    personal: ['Build a portfolio website and preview it privately.', 'Private preview · Your portfolio includes a gallery, an introduction and a contact page. You decide when to publish.'],
    team: ['Update our services website and preview it before release.', 'Draft · The services page now groups forms by department. The published version is unchanged.'],
  },
};

type Destination = typeof destinations[number];
const signIn = (path: Destination['path']) => '/auth/signin?callbackUrl=' + encodeURIComponent(path);
const primary = 'inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700';

export default function LandingPage() {
  const { status } = useSession();
  const router = useRouter();
  const [brand, setBrand] = useState({ botName: 'AI Assistant', botIcon: 'ai-neural' });
  const [audience, setAudience] = useState<'personal' | 'team'>('personal');
  const [preview, setPreview] = useState<Destination>();
  useEffect(() => {
    if (status === 'authenticated') router.replace('/chat');
  }, [status, router]);
  useEffect(() => {
    fetch('/api/branding').then(res => res.ok ? res.json() : null).then(data => {
      if (data?.botName) setBrand({ botName: data.botName, botIcon: data.botIcon || 'ai-neural' });
    }).catch(() => {});
  }, []);

  return <div className="min-h-dvh bg-white text-slate-900">
    <header className="border-b border-slate-200 pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 md:px-10">
        <div className="flex min-w-0 items-center gap-2 text-xl font-bold tracking-tight">
          <BotIcon iconKey={brand.botIcon} size={26} className="shrink-0 text-blue-600"/>
          <span className="truncate">{brand.botName}</span>
        </div>
        <Link href={signIn('/chat')} className={primary+' shrink-0'}>Sign in <ArrowUpRight size={16}/></Link>
      </div>
    </header>
    <main className="mx-auto max-w-6xl px-5 pb-6 pt-9 text-center md:px-10 md:pt-14">
      <h1 className="text-4xl font-bold leading-tight tracking-tight sm:text-5xl lg:text-6xl">
        AI for your work.<br/><span className="text-blue-600">On your terms.</span>
      </h1>
      <p className="mx-auto mb-6 mt-4 max-w-xl text-balance text-base text-slate-600 md:text-lg">
        Ask questions, monitor changes, design systems and publish websites in one workspace you can host yourself.
      </p>
      <div role="group" aria-label="Show examples for" className="inline-flex rounded-2xl border border-slate-200 bg-slate-50 p-1">
        {(['personal','team'] as const).map(value => <button key={value} aria-pressed={value===audience}
          onClick={()=>setAudience(value)} className={'min-h-11 rounded-xl px-3 text-sm sm:px-5 '+(value===audience?'bg-white font-semibold shadow-sm':'text-slate-600 hover:text-blue-700')}>
          {value==='personal'?'For me':'For my organization'}
        </button>)}
      </div>
      <div aria-live="polite" className="my-6 grid gap-4 text-left sm:grid-cols-2 lg:grid-cols-4">
        {destinations.map(item => {
          const { name, icon: Icon, color, tint } = item;
          return <button key={name} onClick={()=>setPreview(item)} aria-haspopup="dialog"
            className={'group flex flex-col items-start rounded-2xl border border-slate-200 bg-gradient-to-br to-white p-5 text-left transition-shadow hover:shadow-md xl:p-6 '+tint}>
            <span className={'flex items-center gap-2 text-2xl font-bold tracking-tight '+color}><Icon size={24}/>{name}</span>
            <strong className="mb-1 mt-3 text-lg font-semibold">{examples[name].title}</strong>
            <span className="mb-5 text-[15px] leading-relaxed text-slate-600">{examples[name][audience][0]}</span>
            <span className={'mt-auto flex items-center gap-2 text-sm font-semibold group-hover:underline '+color}>Explore {name} <ArrowRight size={16}/></span>
          </button>;
        })}
      </div>
      <section className="flex gap-3 rounded-2xl bg-slate-50 p-5 text-left md:p-7">
        <ShieldCheck size={24} className="mt-0.5 hidden shrink-0 text-teal-700 sm:block"/>
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Data sovereignty starts with where you host</h2>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600 md:text-base">{audience==='personal'
            ? 'Self-host to keep your files and chat history on a server you choose. Run a local model or connect a cloud provider.'
            : 'Host files and chat history on infrastructure your organization manages. Set team access and choose which local or cloud models to enable.'}</p>
          <details className="mt-2 max-w-3xl text-sm">
            <summary className="cursor-pointer py-2 font-semibold text-blue-700">What can leave the workspace?</summary>
            <p className="leading-relaxed text-slate-600">Cloud models can receive prompts and relevant document excerpts. Web searches, monitoring and connected tools can also send requests to outside services. Your workspace configuration determines which services are used.</p>
          </details>
        </div>
      </section>
      <p className="mt-5 text-sm text-slate-600">Available features depend on your workspace and permissions.</p>
    </main>
    <footer className="flex flex-wrap justify-center gap-5 px-4 pb-8 text-sm text-slate-600">
      <Link className="hover:underline" href="/privacy-policy">Privacy policy</Link>
      <Link className="hover:underline" href="/service-terms">Terms of service</Link>
    </footer>
    {preview && <Modal isOpen onClose={()=>setPreview(undefined)} title={preview.name+' example'}>
      <div className="space-y-5">
        <p className="ml-6 rounded-2xl bg-slate-100 p-4">{examples[preview.name][audience][0]}</p>
        <p className={'font-semibold '+preview.color}>{preview.name}</p>
        <p>{examples[preview.name][audience][1]}</p>
        <Link href={signIn(preview.path)} className={primary}>Sign in to {preview.name} <ArrowRight size={16}/></Link>
      </div>
    </Modal>}
  </div>;
}
