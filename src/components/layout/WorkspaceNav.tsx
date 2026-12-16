import Link from 'next/link';
import { destinations } from './destinations';

export default function WorkspaceNav({pathname, thread}: {pathname: string; thread?: string}) {
  return (
    <nav className="grid grid-cols-4 gap-1.5 p-2 md:grid-cols-1 md:gap-2.5 md:p-0" aria-label="Workspace">
      {destinations.map(({path,name,icon:Icon,color,active})=><Link key={path}
        href={path==='/champ' && thread ? '/champ?thread='+encodeURIComponent(thread) : path}
        aria-current={pathname===path?'page':undefined}
        className={'flex h-11 items-center justify-center gap-1 rounded-xl border text-sm md:h-12 md:justify-start md:gap-3 md:px-4 md:text-base '+
          (pathname===path?'font-semibold '+active:'border-slate-200 bg-white hover:border-slate-400')}>
        <Icon className={color+' hidden min-[375px]:block'} size={17}/>{name}
      </Link>)}
    </nav>
  );
}
