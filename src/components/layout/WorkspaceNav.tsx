import Link from 'next/link';
import { destinations } from './destinations';

export default function WorkspaceNav({pathname, thread, compact = false}: {pathname: string; thread?: string; compact?: boolean}) {
  return (
    <nav className={compact ? 'grid shrink-0 gap-1.5' : 'grid grid-cols-4 gap-1.5 p-2 md:grid-cols-1 md:gap-2.5 md:p-0'} aria-label="Workspace">
      {destinations.map(({path,name,icon:Icon,color,active})=><Link key={path}
        href={path==='/champ' && thread ? '/champ?thread='+encodeURIComponent(thread) : path}
        aria-current={pathname===path?'page':undefined}
        title={compact ? name : undefined}
        className={'flex h-11 items-center justify-center gap-1 rounded-xl border text-sm '+
          (compact ? '' : 'md:h-12 md:justify-start md:gap-3 md:px-4 md:text-base ')+
          (pathname===path?'font-semibold '+active:'border-slate-200 bg-white hover:border-slate-400')}>
        <Icon className={color+' hidden min-[375px]:block'} size={compact ? 20 : 17}/><span className={compact ? 'sr-only' : undefined}>{name}</span>
      </Link>)}
    </nav>
  );
}
