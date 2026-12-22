'use client';

import { createContext, useContext } from 'react';

type DesktopChat = { brand: string; icon: string };
export const DesktopChatContext = createContext<DesktopChat | null>(null);
export const useDesktopChat = () => useContext(DesktopChatContext);
