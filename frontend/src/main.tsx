import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import { restoreSignIn } from './account/auth';
import { startAgents } from './agents/agents';
import { resumeIntent } from './account/intent';
import { readKeyLink } from './encryption/keyLink';
import { startKeyChanges } from './encryption/rotation';
import { readInviteLink } from './sharing/invite';
import { startSync } from './sync/syncSession';
import { applyTheme, initialTheme } from './app/theme';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/source-sans-3';
import './ui/cheblab-app.css';
import './app/app.css';

applyTheme(initialTheme());
readInviteLink();
readKeyLink();
resumeIntent();
startSync();
startKeyChanges();
startAgents();
void restoreSignIn();

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);

// Lets the app open without a connection (sw.js). Only the build has it. After
// loading, so that saving the files does not slow down the first visit.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* the app then needs a connection to open */ }); });
}
