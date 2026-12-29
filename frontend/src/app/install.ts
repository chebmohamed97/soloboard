import { useSyncExternalStore } from 'react';

// Chromium offers to install the app with an event soon after the page loads,
// so it is kept from the start. Other browsers have no such event.
type InstallEvent = Event & { prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }> };
let offer: InstallEvent | 'installed' | null = null;
const listeners = new Set<() => void>();
const setOffer = (next: typeof offer) => { offer = next; listeners.forEach(listener => listener()); };
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); setOffer(event as InstallEvent); });
window.addEventListener('appinstalled', () => setOffer('installed'));
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useInstallOffer = () => useSyncExternalStore(subscribe, () => offer);

// The browser accepts each offer only once.
export const install = (event: InstallEvent) => event.prompt().then(({ outcome }) => outcome, () => 'dismissed')
  .then(outcome => setOffer(outcome === 'accepted' ? 'installed' : null));

// Whether this is the installed app, and not a tab.
export const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || !!(navigator as { standalone?: boolean }).standalone;
