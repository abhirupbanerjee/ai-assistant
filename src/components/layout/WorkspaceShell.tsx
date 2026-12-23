'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { useEffect, useState, type ReactNode } from 'react';
import { Files, FolderOpen, HelpCircle, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Settings, User, X } from 'lucide-react';
import BotIcon from '@/components/ui/BotIcon';
import TaskCenter from '@/components/chat/TaskCenter';
import ChatSplitter, { clampWidth, DIVIDER, MIN_ARTIFACTS, MIN_CHAT, useLayoutWidth, usePanelPreference } from './ChatSplitter';
import { PhoneChatContext, usePhoneLayout } from '@/components/mobile/PhoneChat';
import MobileMenuDrawer from '@/components/ui/MobileMenuDrawer';
import { DesktopChatContext } from '@/components/chat/DesktopChat';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { DESKTOP_CHAT_V2 } from '@/lib/feature-flags';
import WorkspaceNav from './WorkspaceNav';

const ChatWorkspace = dynamic(() => import('./ChatWorkspace'));
const RAIL_WIDTH = 72;
const item = 'flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-slate-700 hover:bg-white hover:text-blue-700';

type Props = {scope:string; email:string; organization?:string; brand:string; icon:string; children:ReactNode};

export default function WorkspaceShell({scope,email,organization,brand,icon,children}:Props) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session, status } = useSession();
  const [menu, setMenu] = useState(false);
  const [thread, setThread] = useState<string>();
  const chat = pathname === '/chat';
  const phone = usePhoneLayout(chat);
  const desktop = useMediaQuery('(min-width: 768px)');
  const [layoutRef, width] = useLayoutWidth();
  const navigation = usePanelPreference('navigation');
  const maxNavigation = Math.max(168, Math.min(352, width - MIN_CHAT - MIN_ARTIFACTS - 2 * DIVIDER));
  const defaultNavigation = clampWidth(width * 0.21, 192, 272);
  const navWidth = clampWidth(navigation.width ?? defaultNavigation, 168, maxNavigation);
  const navCollapsed = chat && navigation.collapsed && desktop;
  const rail = DESKTOP_CHAT_V2 && navCollapsed;
  const toggleLabel = DESKTOP_CHAT_V2
    ? (navCollapsed ? 'Expand navigation' : 'Collapse navigation')
    : (navCollapsed ? 'Show navigation' : 'Hide navigation');
  const actionClass = rail ? item + ' justify-center' : item;
  const [visited, setVisited] = useState(chat);
  const role = (session?.user as {role?:string})?.role;
  const admin = role === 'admin' || role === 'super_admin';
  const changed = status === 'authenticated' && session.user?.email !== email;

  useEffect(() => {
    if (status === 'unauthenticated') router.replace('/auth/signin');
    else if (changed) router.refresh();
  }, [status, changed, router]);

  useEffect(() => {
    if (chat) setVisited(true);
    setMenu(false);
  }, [chat, pathname, phone]);

  if (changed || status !== 'authenticated') return <p className="p-6" role="status">Opening workspace…</p>;

  const manageLabel = admin ? 'Admin dashboard' : 'Manage';
  const actions = <>
        <WorkspaceNav pathname={pathname} thread={thread} compact={rail}/>
        <div id="workspace-actions" className={phone ? 'flex flex-col px-4 pb-4' : (menu?'flex':'hidden')+' absolute inset-x-0 top-[calc(7.25rem+env(safe-area-inset-top))] max-h-[65dvh] flex-1 flex-col overflow-y-auto border-b bg-slate-50 px-4 pb-3 shadow-md md:static md:flex md:max-h-none md:overflow-visible md:border-0 md:p-0 md:shadow-none'}>
          {rail ? <hr className="my-3 border-slate-200"/> :
            <p className="mb-1 mt-5 px-2 text-xs font-medium uppercase tracking-widest text-slate-500 md:mt-8">Shared workspace</p>}
          <Link className={actionClass} title={rail ? 'Private projects' : undefined} onClick={()=>setMenu(false)} href={thread && chat ? '/projects?thread='+encodeURIComponent(thread) : '/projects'}>
            <FolderOpen size={rail ? 20 : 17}/><span className={rail ? 'sr-only' : undefined}>Private projects</span>
          </Link>
          <TaskCenter compact={rail}/>
          <Link className={actionClass} title={rail ? 'Files & outputs' : undefined} onClick={()=>setMenu(false)} href="/chat?files=1">
            <Files size={rail ? 20 : 17}/><span className={rail ? 'sr-only' : undefined}>Files & outputs</span>
          </Link>
          <div className="mt-auto pt-6">
            <Link href="/help" className={actionClass} title={rail ? 'Help' : undefined}>
              <HelpCircle size={rail ? 20 : 17}/><span className={rail ? 'sr-only' : undefined}>Help</span>
            </Link>
            {(admin || role==='superuser') && <Link className={actionClass} title={rail ? manageLabel : undefined} href={admin?'/admin':'/superuser'}>
              <Settings size={rail ? 20 : 17}/><span className={rail ? 'sr-only' : undefined}>{manageLabel}</span>
            </Link>}
            <div className={'flex items-center border-t border-slate-200 pt-2'+(rail?' flex-col':'')}>
              <Link className={actionClass+' min-w-0'} href="/profile" title={rail ? 'Profile & settings' : undefined}>
                <User className="shrink-0" size={rail ? 20 : 17}/>
                {rail ? <span className="sr-only">Profile &amp; settings</span> :
                  <span className="min-w-0"><span className="block truncate font-semibold">{session.user?.name || email}</span>Profile &amp; settings</span>}
              </Link>
              <button className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-white" title="Sign out" aria-label="Sign out" onClick={()=>signOut({callbackUrl:'/auth/signin'})}><LogOut size={rail ? 20 : 16}/></button>
            </div>
          </div>
        </div>
  </>;

  return <PhoneChatContext.Provider value={phone ? { brand, icon, openWorkspace: () => setMenu(true) } : null}>
    <div className="min-h-dvh bg-white text-slate-900" onClickCapture={event=>{
    // Client-side navigation bypasses the browser's beforeunload warning.
    if (event.target instanceof Element && event.target.closest('a[href]') &&
        document.querySelector('[data-unsaved-dev-draft]') &&
        !window.confirm('Leave this draft? Download it first to keep your edits.')) event.preventDefault();
  }}>
    {!phone && <header className="pt-[env(safe-area-inset-top)] sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="flex h-[55px] items-center gap-4 px-4 md:h-[63px] md:px-6">
        {chat && <button type="button" aria-controls="workspace-navigation" aria-expanded={!navCollapsed}
          aria-label={toggleLabel} title={toggleLabel}
          className="hidden size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 md:grid"
          onClick={() => navigation.change(navigation.width, !navCollapsed)}>
          {navCollapsed ? <PanelLeftOpen size={19}/> : <PanelLeftClose size={19}/>}
        </button>}
        <Link href="/chat" className="flex min-w-0 items-center gap-2 text-lg font-bold tracking-tight">
          <BotIcon iconKey={icon} size={24} className="shrink-0 text-blue-600"/>
          <span className="truncate">{brand}</span>
        </Link>
        <span className="min-w-0 truncate text-sm text-slate-600">{organization ? 'Workspace · '+organization : 'My workspace'}</span>
        <button aria-controls="workspace-actions" aria-expanded={menu} aria-label="Workspace menu"
          onClick={()=>setMenu(!menu)} className="ml-auto grid size-11 shrink-0 place-items-center md:hidden">
          {menu?<X size={19}/>:<Menu size={19}/>}
        </button>
      </div>
    </header>}
    {phone && menu && <MobileMenuDrawer isOpen sheet side="left" title={organization || 'My workspace'} onClose={() => setMenu(false)}>
      <div onClick={event => { if ((event.target as Element).closest('a')) setMenu(false); }}>{actions}</div>
    </MobileMenuDrawer>}
    <div ref={layoutRef} className="flex min-w-0 flex-col md:flex-row">
      <aside id="workspace-navigation" style={phone ? {display:'none'} : chat && width >= 768 ? {width:rail ? RAIL_WIDTH : navWidth, display:navCollapsed && !rail ? 'none' : undefined} : undefined}
        className={'z-20 flex shrink-0 flex-col border-slate-200 bg-slate-50 md:sticky md:top-[calc(4rem+env(safe-area-inset-top))] md:h-[calc(100dvh-4rem-env(safe-area-inset-top))] md:w-[clamp(12rem,21vw,17rem)] md:overflow-y-auto md:border-r '+(rail ? 'md:px-2 md:py-3' : 'md:p-4')}>
        {!phone && actions}
      </aside>
      {chat && !navCollapsed && <ChatSplitter side="left" label="Resize navigation" controls="workspace-navigation"
        width={navWidth} min={168} max={maxNavigation} onResize={navigation.change} />}
      <div className="min-w-0 flex-1">
        {/* Keep the thread, streaming response and canvas alive across workspace routes. */}
        {(visited || chat) && <div hidden={!chat}>
          <DesktopChatContext.Provider value={DESKTOP_CHAT_V2 && desktop && chat ? { brand, icon } : null}>
            <ChatWorkspace scope={scope} visible={chat} onThreadChange={setThread}
              defaultPanelArea={width - (navCollapsed ? (rail ? RAIL_WIDTH : 0) : defaultNavigation + DIVIDER)}/>
          </DesktopChatContext.Provider>
        </div>}
        {children}
      </div>
    </div>
  </div></PhoneChatContext.Provider>;
}
