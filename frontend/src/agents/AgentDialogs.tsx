import { useEffect, useId, useState, type FormEvent } from 'react';
import { Check, Copy, Eye } from 'lucide-react';
import { useLocal, useOnline } from '../store';
import Modal from '../ui/Modal';
import type { Choice } from './access';
import { about, appPermissions, groups, isPartly, isUnusual, permissions, usualAppPermissions, usualPermissions, type AppPermission, type Permission } from './permissions';
import { accessCode, type AgentAccess } from './secret';

type Row<P> = { label: string; detail: string; permissions: P[]; disabled?: boolean };
const single = <P extends Permission | AppPermission>(name: P): Row<P> => ({ ...about[name], permissions: [name] });
const detailedRows = permissions.map(single);

// A switch is on if anything it covers is allowed, so that nothing allowed looks as if it were off.
function Switches<P extends Permission | AppPermission>({ rows, allowed, onChange }: { rows: Row<P>[]; allowed: P[]; onChange: (allowed: P[]) => void }) {
  const id = useId();
  return <>{rows.map(({ label, detail, permissions: covered, disabled }, index) => {
    const on = covered.filter(p => allowed.includes(p)), isOn = on.length > 0, key = `${id}${index}`;
    const warnings = on.flatMap(p => about[p].warning ?? []);
    return <div key={covered[0]}>
      <div className="setting">
        <span className="setting-copy"><b id={key}>{label}</b><small id={`${key}-detail`}>{isOn && on.length < covered.length ? `Only: ${on.map(p => about[p].label.toLowerCase()).join(', ')}` : detail}</small></span>
        <button type="button" className="switch" role="switch" aria-checked={isOn} aria-labelledby={key} aria-describedby={`${key}-detail`} disabled={disabled} onClick={() => onChange([...allowed.filter(p => !covered.includes(p)), ...(isOn ? [] : covered)])}><i/></button>
      </div>
      {warnings.map(warning => <div className="modal-notice" role="note" key={warning}>{warning}</div>)}
    </div>;
  })}</>;
}

// Four switches at first, or one for each permission.
function Permissions({ allowed, onChange }: { allowed: Permission[]; onChange: (allowed: Permission[]) => void }) {
  const [isDetailed, setDetailed] = useState(() => groups.some(g => isPartly(g.permissions, allowed)));
  return <>
    <Switches rows={isDetailed ? detailedRows : groups} allowed={allowed} onChange={next => onChange(permissions.filter(p => next.includes(p)))}/>
    <div><button type="button" className="text-btn" onClick={() => setDetailed(!isDetailed)}>{isDetailed ? 'Show fewer switches' : 'Fine-tune'}</button></div>
  </>;
}

// Which projects agents may use and what they may do in them, before connecting one or later.
export function ChooseProjects({ access, onSave, onClose }: { access?: AgentAccess; onSave: (choice: Choice) => void; onClose: () => void }) {
  const { data } = useLocal(), online = useOnline();
  const own = new Set(data.projects.map(p => p.id));
  const projects = [...data.projects.map(p => ({ id: p.id, name: p.name, online: false })), ...online.projects.filter(p => !own.has(p.id)).map(p => ({ id: p.id, name: p.name, online: true }))];
  const listed = new Set(projects.map(p => p.id));
  const personal = projects.filter(p => !p.online), others = projects.filter(p => p.online);
  // When connecting, a summary comes first: all personal projects, and the shared ones only if wanted.
  const [startsAsList] = useState(!!access || !personal.length);
  const [isList, setList] = useState(startsAsList);
  const [withShared, setWithShared] = useState(false), sharedId = useId();
  const [selected, setSelected] = useState(() => new Set(access?.projects.map(p => p.id)));
  const [allowed, setAllowed] = useState(access?.allowed ?? usualPermissions);
  const [app, setApp] = useState(access?.app ?? usualAppPermissions);
  const notes = app.includes('work_on_notes');
  // Notes cannot be deleted by an agent that may not read them.
  const changeApp = (next: AppPermission[]) => setApp(appPermissions.filter(p => next.includes(p) && (p !== 'delete_notes' || next.includes('work_on_notes'))));
  // The projects with permissions of their own.
  const [separate, setSeparate] = useState(() => new Map(access?.projects.flatMap(p => p.allowed ? [[p.id, p.allowed] as const] : [])));
  const [startsOpen] = useState(separate.size > 0 || app.includes('add_projects'));
  // Shared projects that cannot be shown now, for example because nobody is signed in. They stay chosen.
  const hidden = online.status === 'ready' ? [] : access?.projects.filter(p => p.online && !listed.has(p.id)) ?? [];
  const chosen = projects.filter(p => isList ? selected.has(p.id) : !p.online || withShared);
  const shared = [...chosen.filter(p => p.online).map(p => separate.get(p.id)), ...hidden.map(p => p.allowed)];
  const toggle = (id: string) => setSelected(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  const showList = () => { setSelected(new Set(chosen.map(p => p.id))); setList(true); };
  const set = (id: string, own?: Permission[]) => setSeparate(current => { const next = new Map(current); if (own) next.set(id, own); else next.delete(id); return next; });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave({ allowed, app, projects: [...chosen.map(({ id, online }) => { const own = separate.get(id); return { id, online, ...(own ? { allowed: own } : {}) }; }), ...hidden] });
  };
  const title = access ? 'Manage agent permissions' : 'Connect an agent';
  return <Modal label={title} onClose={onClose}>
    <form onSubmit={submit}>
      <h2>{title}</h2>
      <p className="modal-copy">While SoloBoard is open, your agent can read the projects you choose{notes && ' and your notes'}, and do what you allow.</p>
      <p className="modal-copy">What it reads passes through our server and goes to the company that runs your agent’s model. We do not store it. Your agent cannot read your other projects{!notes && ' or your notes'}.</p>
      <fieldset className="agent-projects">
        <legend className="input-label">Projects your agent can read</legend>
        {!isList && <>
          <div className="setting"><span className="setting-copy"><b>{personal.length === 1 ? '1 personal project' : `All ${personal.length} personal projects`}</b><small>{personal.map(p => p.name).join(', ')}</small></span>
            <button type="button" className="outline-btn" onClick={showList}>Choose projects</button></div>
          {others.length > 0 && <div className="setting"><span className="setting-copy"><b id={sharedId}>Include shared projects</b><small id={`${sharedId}-detail`}>{others.map(p => p.name).join(', ')}</small></span>
            <button type="button" className="switch" role="switch" aria-checked={withShared} aria-labelledby={sharedId} aria-describedby={`${sharedId}-detail`} onClick={() => setWithShared(!withShared)}><i/></button></div>}
        </>}
        {isList && projects.map((p, index) => <label className="check-row" key={p.id}><input type="checkbox" autoFocus={!startsAsList && index === 0} checked={selected.has(p.id)} onChange={() => toggle(p.id)}/><span><b>{p.name}</b>{p.online && <small>Online</small>}</span></label>)}
      </fieldset>
      {hidden.length > 0 && <p className="modal-copy">{hidden.length === 1 ? 'One shared project is' : `${hidden.length} shared projects are`} also chosen, but cannot be shown until you are online and signed in.</p>}
      {shared.length > 0 && <div className="modal-notice" role="note">The other members’ tasks can be read by your agent too. Make sure they are fine with that.{(app.length > 0 || shared.some(own => isUnusual(own ?? allowed))) && ' Their text can also contain instructions for your agent, which could make it do things you did not ask for.'}</div>}
      <fieldset className="agent-permissions">
        <legend className="input-label">What your agent can do in them</legend>
        <Permissions allowed={allowed} onChange={setAllowed}/>
      </fieldset>
      <fieldset className="agent-permissions">
        <legend className="input-label">What your agent can do with your notes</legend>
        <Switches rows={[single('work_on_notes'), { ...single('delete_notes'), disabled: !notes }]} allowed={app} onChange={changeApp}/>
      </fieldset>
      <details className="agent-more" open={startsOpen}>
        <summary>More permissions</summary>
        <div className="agent-permissions" role="group" aria-label="Not tied to a project"><Switches rows={[single('add_projects')]} allowed={app} onChange={changeApp}/></div>
        {!chosen.length && <p className="modal-copy">Choose a project first, to give it permissions of its own.</p>}
        {chosen.map(p => { const own = separate.get(p.id); return <div className="agent-permissions" role="group" aria-label={p.name} key={p.id}>
          <div className="setting"><span className="setting-copy"><b>{p.name}</b><small>{own ? 'Has permissions of its own' : 'Uses the common permissions'}</small></span>
            <button type="button" className="text-btn" onClick={() => set(p.id, own ? undefined : allowed)}>{own ? 'Use the common permissions' : 'Set separately'}</button></div>
          {own && <Permissions allowed={own} onChange={next => set(p.id, next)}/>}
        </div>; })}
      </details>
      <div className="modal-footer"><button type="button" className="outline-btn" onClick={onClose}>Cancel</button><button className="primary-btn" disabled={!chosen.length && !hidden.length}>{access ? 'Save' : 'Continue'}</button></div>
    </form>
  </Modal>;
}

const programs = ['Claude Code', 'Codex', 'Grok Build'] as const;
type Program = typeof programs[number];
const setups: Record<Program, { where: string; text: (address: string, code: string) => string }> = {
  'Claude Code': { where: 'Run this in a terminal:', text: (address, code) => `claude mcp add --scope user --transport http soloboard ${address} --header "Authorization: Bearer ${code}"` },
  Codex: { where: 'Add this to ~/.codex/config.toml:', text: (address, code) => `[mcp_servers.soloboard]\nurl = "${address}"\nhttp_headers = { "Authorization" = "Bearer ${code}" }` },
  // Cursor until November 2026. It still reads the file under its old name.
  'Grok Build': { where: 'Add this to ~/.cursor/mcp.json:', text: (address, code) => JSON.stringify({ mcpServers: { soloboard: { url: address, headers: { Authorization: `Bearer ${code}` } } } }, null, 2) },
};

function CopyButton({ value, label, onProblem }: { value: string; label: string; onProblem: (failed: boolean) => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); onProblem(false); } catch { setCopied(false); onProblem(true); } };
  return <button type="button" className="outline-btn" aria-label={copied ? `${label}: copied` : label} onClick={() => void copy()}>{copied ? <Check size={15}/> : <Copy size={15}/>}{copied ? 'Copied' : 'Copy'}</button>;
}

export function ConnectionDetails({ secret, app, onClose }: Pick<AgentAccess, 'secret' | 'app'> & { onClose: () => void }) {
  const [code, setCode] = useState('');
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const [program, setProgram] = useState<Program>('Claude Code');
  useEffect(() => { let current = true; void accessCode(secret).then(value => { if (current) setCode(value); }); return () => { current = false; }; }, [secret]);
  const address = `${window.location.origin}/mcp`, shown = visible ? code : '•'.repeat(16), setup = setups[program];
  return <Modal label="Connection details" onClose={onClose}>
    <h2>Connection details</h2>
    <p className="modal-copy">Add SoloBoard to your agent’s MCP settings. Nothing has to be installed.</p>
    <p className="input-label">Set up</p>
    <div className="segmented agent-programs" role="radiogroup" aria-label="Agent">{programs.map(name => <label key={name}><input type="radio" name="agent" checked={program === name} onChange={() => { setProgram(name); setFailed(false); }}/><span>{name}</span></label>)}</div>
    <p className="modal-copy">{setup.where}</p>
    <pre className="agent-setup" aria-label="Setup">{setup.text(address, shown)}</pre>
    {code && <div className="data-actions"><CopyButton key={program} value={setup.text(address, code)} label="Copy setup" onProblem={setFailed}/></div>}
    <p className="input-label">For other agents</p>
    <div className="setting"><span className="setting-copy"><small>Address</small><b>{address}</b></span><CopyButton value={address} label="Copy address" onProblem={setFailed}/></div>
    <div className="setting"><span className="setting-copy"><small>Access code, sent as a bearer token</small><b aria-label="Access code">{shown}</b></span>
      {!visible && <button type="button" className="outline-btn" disabled={!code} onClick={() => setVisible(true)}><Eye size={15}/>Show</button>}
      {code && <CopyButton value={code} label="Copy access code" onProblem={setFailed}/>}</div>
    {failed && <p className="field-error" role="alert">It could not be copied. Select Show, then copy it yourself.</p>}
    <div className="modal-notice" role="note">Treat the access code like a password. Anybody who has it can read the chosen projects{app.includes('work_on_notes') && ' and your notes'} while SoloBoard is open, and do what you allowed.</div>
    <div className="modal-footer"><button className="primary-btn" data-autofocus onClick={onClose}>Done</button></div>
  </Modal>;
}
