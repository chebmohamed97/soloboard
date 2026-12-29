import { Bot, Check, Columns3, FileDown, HardDrive, Heart, KeyRound, ListChecks, Lock, Moon, NotebookPen, PanelsTopLeft, RefreshCw, Server, Users, CalendarClock } from 'lucide-react';
import { supportUrl } from './support';

// The task below as SoloBoard really encrypted it (encryption/), cut short.
const keyId = '97f548c2226c2eed';
const cipher = '53424531db830c66d0fd5ab5166d7647e735af9a2a17e9be78dec9a1c675c83949f91136c1b810bcf898f8b9fe6d0e93dfca535e82fddf5fb3c286bd79885541fafe3f2032b36f615fe89da9330470ab41d783dcc79e7ccf0e75b6198773b906029efdaa742597f4ad4234edba1a55f567dd99f1402b657d3beb51b62fc6c8530654847254b4ff49051447ab2cfb7a72e530dec88f37ea87f723cd2169e4751519de2dfada49a9771be727943a0b96cff300e08817871743640b6c0b4c3038d2998414a5dea3fc2e01ae6a4eba862840162f';
const Mark = ({ children }: { children: string }) => <mark>{children}</mark>;

// Only a picture of a task: inert, so it cannot be focused or clicked.
function ExampleCard() {
  return <div className="about-example" inert>
    <div className="board-column color-gray">
      <div className="column-heading"><i className="status-dot"/><h2>To do</h2><span className="count">1</span></div>
      <div className="task-card">
        <div className="task-card-head"><span className="done-toggle"/><span className="task-title">Ask for a raise</span></div>
        <span className="task-description">Aim for 10%. Mention the other offer.</span>
        <ul className="card-steps"><li><label className="done"><input type="checkbox" checked readOnly/><span>List what went well this year</span></label></li><li><label><input type="checkbox" readOnly/><span>Book a meeting with Dana</span></label></li></ul>
        <span className="task-meta"><span className="due"><CalendarClock size={13}/>8 Jan</span><span className="step-progress"><ListChecks size={13}/>1/2</span></span>
      </div>
    </div>
  </div>;
}

export default function AboutPage({ onNavigate }: { onNavigate: (page: string) => void }) {
  return <section className="page page-narrow about">
    <header className="about-hero">
      <div>
        <h1>A project board that keeps your tasks to yourself</h1>
        <p>SoloBoard helps one person keep several projects moving. Your tasks are stored in your own browser, so the board is quick, works without an account, and is private from the start.</p>
        <button className="primary-btn" onClick={() => onNavigate('home')}>Open my board</button>
      </div>
      <ExampleCard/>
    </header>

    <section className="about-part">
      <h2>Fast, because your tasks are already here</h2>
      <p>When you add, move or finish a personal task, it is saved in this browser first. You never wait for a server. After your first visit, SoloBoard also opens and works without a connection.</p>
    </section>

    <section className="about-part">
      <h2>What you store, and what we get</h2>
      <p>Sync is off until you turn it on. Then your browser encrypts everything with a key that only your devices have, and uploads the result. This is the task from above in both places.</p>
      <div className="about-compare">
        <figure>
          <figcaption><HardDrive size={17}/><span><b>In your browser</b><small>localStorage, readable on your device</small></span></figcaption>
          <pre tabIndex={0}>{'{\n  "title": "'}<Mark>Ask for a raise</Mark>{'",\n  "description": "'}<Mark>Aim for 10%. Mention the other offer.</Mark>{'",\n  "due": "'}<Mark>2027-01-08</Mark>{'",\n  "status": "todo",\n  "subtasks": [\n    { "title": "'}<Mark>List what went well this year</Mark>{'",\n      "done": true },\n    { "title": "'}<Mark>Book a meeting with Dana</Mark>{'",\n      "done": false }\n  ]\n}'}</pre>
        </figure>
        <figure className="is-server">
          <figcaption><Server size={17}/><span><b>In our database</b><small>synced_copies, encrypted with AES-256</small></span></figcaption>
          <pre tabIndex={0}>{`revision  1\nkey_id    ${keyId}\ndocument  `}<span className="about-cipher">\x{cipher}…</span></pre>
        </figure>
      </div>
      <p className="about-note">Real output of SoloBoard, shortened. We can also see your name and email address, and when and how much you upload. The key is yours to keep: if you lose it and all your devices, nobody can recover your online tasks.</p>

      <h3>Who can read your tasks</h3>
      <dl className="about-readers">
        <div><dt>Only in this browser</dt><dd><Lock size={16}/>Only you</dd></div>
        <div><dt>With sync</dt><dd><Lock size={16}/>Only you. We hold a copy that we cannot read</dd></div>
        <div><dt>In a project you share</dt><dd><Users size={16}/>You and its members. We store it encrypted and do not have the key. We can see who is in it, and how many tasks are in each column</dd></div>
        <div><dt>In projects and notes you open to an agent</dt><dd><Bot size={16}/>Also the agent and its AI provider. What it reads passes through our server, which does not store it</dd></div>
      </dl>
    </section>

    <section className="about-part">
      <h2>Your AI agent can help, through your open tab</h2>
      <p>Claude Code, Codex and other agents connect over MCP. Our server only passes their calls to the SoloBoard tab in your browser, and the tab does the work. Close SoloBoard, and agents can reach nothing.</p>
      <ol className="about-path">
        <li><Bot size={20}/><b>Your agent</b><small>“What is due this week?”</small></li>
        <li><Server size={20}/><b>Our MCP proxy</b><small>Passes it on, stores nothing</small></li>
        <li className="is-tab"><PanelsTopLeft size={20}/><b>Your open tab</b><small>Checks what you allowed</small></li>
        <li><HardDrive size={20}/><b>Your tasks</b><small>In your browser</small></li>
      </ol>
      <ul className="about-rules">
        <li><Check size={16}/>You choose which projects an agent can see, and whether it can use your notes.</li>
        <li><Check size={16}/>Deleting and removing people are off until you allow them. Agents can never invite anyone.</li>
        <li><Check size={16}/>Agents can never see your encryption key or the key of a shared project.</li>
      </ul>
    </section>

    <section className="about-part">
      <h2>And the board itself</h2>
      <dl className="about-features">
        <div><dt><Columns3 size={17}/>Your own columns</dt><dd>Name, colour and order them for each project.</dd></div>
        <div><dt><CalendarClock size={17}/>Up next</dt><dd>What is late or due this week, across all projects.</dd></div>
        <div><dt><NotebookPen size={17}/>Private notes</dt><dd>Keep ideas and links next to your projects. They are never shared.</dd></div>
        <div><dt><RefreshCw size={17}/>All your devices</dt><dd>Add your phone by scanning a QR code.</dd></div>
        <div><dt><Users size={17}/>Shared projects</dt><dd>Invite people with a link of their own, to edit or only to view.</dd></div>
        <div><dt><FileDown size={17}/>Free to leave</dt><dd>Export your personal projects as a readable file.</dd></div>
        <div><dt><Moon size={17}/>Light and dark</dt><dd>Switch with the lamp at the top.</dd></div>
      </dl>
    </section>

    {supportUrl && <section className="about-part">
      <h2>Help keep SoloBoard running</h2>
      <p>SoloBoard is free. If it is useful to you, you can help pay for its server. Supporting is optional.</p>
      <div className="about-support"><a className="outline-btn" href={supportUrl} target="_blank" rel="noopener noreferrer"><Heart size={16}/>Support SoloBoard</a><small>Opens our donation page in a new tab.</small></div>
    </section>}

    <footer className="about-end"><KeyRound size={18}/><p>See where your tasks are kept, and turn on sync or agents.</p><button className="outline-btn" onClick={() => onNavigate('data')}>Your data</button></footer>
  </section>;
}
