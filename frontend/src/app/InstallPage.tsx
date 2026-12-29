import type { ReactNode } from 'react';
import { Check, Download, LogIn, RefreshCw, Share } from 'lucide-react';
import { retrySignIn, signIn, signInLabel, useAuth } from '../account/auth';
import { useLocal } from '../store';
import type { SyncSetup } from '../sync/SyncSetup';
import { useSyncStatus } from '../sync/syncSession';
import { install, isInstalled, useInstallOffer } from './install';
import { canInstall, isAppleMobile, placeOf, startsEmpty, type Place } from './place';

function Section({ id, title, intro, children }: { id: string; title: string; intro: string; children: ReactNode }) {
  return <section className="section data-section" aria-labelledby={id}>
    <div className="data-intro"><h2 id={id}>{title}</h2><p>{intro}</p></div>
    <div className="data-card">{children}</div>
  </section>;
}
const Done = ({ children }: { children: ReactNode }) => <p className="install-done"><Check size={16}/><span>{children}</span></p>;

// isFirst: the installed app starts empty, so this comes before installing it.
function SyncCard({ syncSetup, isFirst }: { syncSetup: SyncSetup; isFirst: boolean }) {
  const auth = useAuth(), { data, mode } = useLocal(), sync = useSyncStatus();
  const style = isFirst ? 'primary-btn' : 'outline-btn';
  if (auth.status === 'restoring') return <p role="status">Signing you in…</p>;
  if (auth.status === 'unavailable') return <><p role="alert">The sign-in service cannot be reached right now.</p><div className="data-actions"><button className="outline-btn" onClick={() => void retrySignIn()}>Try again</button></div></>;
  if (auth.status === 'signed-out' && data.sync) return <><p>You are signed out, so sync is paused.</p><div className="data-actions"><button className={style} onClick={() => void signIn()}><LogIn size={15}/>{signInLabel}</button></div></>;
  if (auth.status === 'signed-in' && data.sync?.account === auth.userId) return sync.phase === 'paused' ? <p>Sync is paused. The page “Your data” shows why.</p>
    : <Done><b>Sync is on.</b> {isFirst ? 'Have your encryption key at hand for the app. The page “Your data” shows it.' : 'Your tasks are backed up.'}</Done>;
  return <>
    <div className="data-actions"><button className={style} disabled={syncSetup.busy || mode !== 'stored'} onClick={syncSetup.start}>{auth.status === 'signed-in' ? <><RefreshCw size={15}/>Turn on sync</> : <><LogIn size={15}/>Sign in and turn on sync</>}</button></div>
    {isFirst && <p>Your tasks are encrypted. You get an encryption key, which you need again in the app.</p>}
  </>;
}

const ShareIcon = () => <Share size={16} aria-hidden="true"/>;
// The names of the buttons are those in the help pages of each browser.
function Steps({ place }: { place: Place }) {
  const { device, browser } = place;
  if (isAppleMobile(place)) return <ol className="steps">
    {browser === 'Safari' ? <li>Tap <b>Share</b> <ShareIcon/>. If you do not see it, tap the menu button next to the address first.</li>
      : browser === 'Chrome' ? <li>Tap <b>Share</b> <ShareIcon/> at the right of the address.</li>
      : <li>Open the menu of your browser and tap <b>Share</b> <ShareIcon/>.</li>}
    <li>Scroll down and tap <b>Add to Home Screen</b>.{browser !== 'Safari' && browser !== 'Chrome' && ' If it is not there, open this page in Safari.'}</li>
    <li>Tap <b>Add</b>. If you see <b>Open as Web App</b>, leave it on.</li>
  </ol>;
  if (device === 'Mac' && browser === 'Safari') return <ol className="steps">
    <li>In the menu bar, choose <b>File</b>, then <b>Add to Dock</b>.</li>
    <li>Click <b>Add</b>.</li>
  </ol>;
  if (!canInstall(place)) return <ol className="steps">
    <li>Open this page in <b>Chrome</b> or <b>Edge</b>{device === 'Mac' && <>, or in <b>Safari</b></>}.</li>
    <li>Follow the steps shown there.</li>
  </ol>;
  if (device === 'Android') return <ol className="steps">
    <li>Open the menu of your browser.</li>
    {browser === 'Chrome' ? <li>Tap <b>Install and create shortcut</b> or <b>Add to Home screen</b>.</li>
      : browser === 'Edge' ? <li>Tap <b>Add to phone</b>.</li>
      : <li>Tap <b>Install</b> or <b>Add to Home screen</b>.</li>}
    <li>Confirm with <b>Install</b> or <b>Add</b>.</li>
  </ol>;
  if (browser === 'Firefox') return <ol className="steps">
    <li>At the right of the address, click <b>Add tab to taskbar</b>.</li>
    <li>Confirm that SoloBoard may be pinned to the taskbar.</li>
    <li>If the button is not there, update Firefox, or use Chrome or Edge.</li>
  </ol>;
  return <ol className="steps">
    <li>Open the menu of your browser at the top right.</li>
    {browser === 'Edge' ? <li>Choose <b>More tools</b>, <b>Apps</b>, then <b>Install this site as an app</b>.</li>
      : <li>Choose <b>Cast, save, and share</b>, then <b>Install page as app</b>.</li>}
  </ol>;
}

// In these places the installed app has its own, empty storage.
function StartsEmpty({ place, syncSetup }: { place: Place; syncSetup: SyncSetup }) {
  const isMobile = isAppleMobile(place), tap = isMobile ? 'Tap' : 'Click';
  const elsewhere = !canInstall(place);
  const why = isMobile ? `an ${place.device} keeps its tasks apart from this browser` : elsewhere ? 'another browser does not have the tasks of this one' : 'a Mac keeps its tasks apart from Safari';
  return <>
    <Section id="install-sync" title="1. Sign in and sync" intro={`Recommended. The installed app starts empty, because ${why}. With sync, your tasks are in both.`}><SyncCard syncSetup={syncSetup} isFirst/></Section>
    <Section id="install-add" title={isMobile ? '2. Add it to your home screen' : elsewhere ? '2. Use another browser' : '2. Add it to your Dock'} intro={elsewhere ? 'This browser cannot install SoloBoard.' : `These are the steps in ${place.browser === 'other' ? 'this browser' : place.browser}.`}><Steps place={place}/></Section>
    <Section id="install-tasks" title="3. Get your tasks in the app" intro="Your tasks in this browser stay where they are.">
      <ol className="steps">
        <li>Open SoloBoard{isMobile ? ' from your home screen' : elsewhere ? ' there' : ' from your Dock'}.</li>
        <li>{tap} <b>Sign in to get my tasks</b> and use the same account.</li>
        <li>{tap} <b>Sync and back up</b> and enter your encryption key.</li>
      </ol>
      <p>Without an account, export a backup on the page “Your data” and import it in the app.</p>
    </Section>
  </>;
}

export default function InstallPage({ syncSetup }: { syncSetup: SyncSetup }) {
  const offer = useInstallOffer(), place = placeOf(navigator);
  return <section className="page page-narrow">
    <header className="page-head"><div><h1>Install SoloBoard</h1><p>Opens in its own window and works without a connection.</p></div></header>
    {isInstalled() ? <div className="section data-card"><Done><b>SoloBoard is installed.</b> You are using the app now.</Done></div>
      : !offer && startsEmpty(place) ? <StartsEmpty place={place} syncSetup={syncSetup}/>
      : <>
        <Section id="install-add" title="Install" intro="It uses the same tasks as this browser.">
          {offer === 'installed' ? <Done><b>SoloBoard is installed.</b> Open it like your other apps.</Done>
            : offer ? <div className="data-actions"><button className="primary-btn" onClick={() => void install(offer)}><Download size={15}/>Install</button></div>
            : <><Steps place={place}/><p>If the browser does not offer this, SoloBoard may be installed already.</p></>}
        </Section>
        <Section id="install-sync" title="Sign in and sync" intro="Recommended. Your tasks are then backed up, and the same on your phone and other devices."><SyncCard syncSetup={syncSetup} isFirst={false}/></Section>
      </>}
  </section>;
}
