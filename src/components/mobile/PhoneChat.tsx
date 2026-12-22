'use client';

import { MOBILE_CHAT_V2 } from '@/lib/feature-flags';
import { createContext, useContext, useEffect, useState } from 'react';

type PhoneChat = { brand: string; icon: string; openWorkspace: () => void };
export const PhoneChatContext = createContext<PhoneChat | null>(null);
export const usePhoneChat = () => useContext(PhoneChatContext);

// Check the viewport, never a resized chat pane. Keep the old layout on
// narrow desktop windows and hybrid devices where a mouse is available.
export function usePhoneLayout(chat: boolean) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (!chat || !MOBILE_CHAT_V2) return;
    const screen = window.matchMedia('(max-width: 767px) and (pointer: coarse) and (hover: none)');
    const mouse = window.matchMedia('(any-pointer: fine)');
    const update = () => setMatches(screen.matches && !mouse.matches);
    update();
    screen.addEventListener('change', update);
    mouse.addEventListener('change', update);
    return () => {
      screen.removeEventListener('change', update);
      mouse.removeEventListener('change', update);
    };
  }, [chat]);
  return chat && matches;
}
