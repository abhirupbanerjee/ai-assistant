'use client';

import { useSyncExternalStore } from 'react';

export function subscribeToOnlineStatus(refresh: () => void) {
  // A suspended tab can miss a network change. Read the current value on return.
  const events = ['online', 'offline', 'pageshow', 'focus'];
  for (const event of events) window.addEventListener(event, refresh);
  window.document.addEventListener('visibilitychange', refresh);

  return () => {
    for (const event of events) window.removeEventListener(event, refresh);
    window.document.removeEventListener('visibilitychange', refresh);
  };
}

export function getOnlineStatus() {
  return window.navigator.onLine !== false;
}

// The server cannot know the device's connection. Hydrate with the same
// banner-free snapshot, then let React read the browser's current status.
function getServerStatus() {
  return true;
}

export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribeToOnlineStatus, getOnlineStatus, getServerStatus);
}
