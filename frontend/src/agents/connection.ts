import type { SyncEnvironment } from '../sync/engine';
import { tooLate, type ToolAnswer } from './tools';

// Waits for calls from agents while one is connected. One tab does it for all of them.

export type AgentCall = { id: string; tool: string; arguments: string };
export type AgentTransport = {
  // Waits until a call comes. Returns nothing if none does within about 25 seconds.
  wait: (secret: string, signal: AbortSignal) => Promise<AgentCall | undefined>;
  answer: (secret: string, callId: string, answer: ToolAnswer) => Promise<void>;
};
export type ConnectionState = 'connecting' | 'connected' | 'unreachable';
export type ConnectionOptions = Pick<SyncEnvironment, 'signals' | 'timers' | 'now' | 'channel'> & {
  // The browser secret, or undefined while no agent is connected.
  secret: () => string | undefined;
  onSecret: (listener: () => void) => void;
  // Runs while no other tab does the same, until the signal ends it.
  alone: (signal: AbortSignal, run: () => Promise<void>) => Promise<unknown>;
  transport: AgentTransport;
  run: (call: AgentCall) => Promise<ToolAnswer>;
};

// A server that cannot be reached says so sooner than this.
export const settledAfter = 2_000;
// An empty answer before this means that another tab has taken over.
const tooSoon = 5_000;
const firstPause = 1_000, longestPause = 60_000;
// Less than agentWaitForAnswer in backend/limits.go.
const patience = 25_000;

export function createConnection({ secret, onSecret, alone, transport, run, signals, timers, now, channel }: ConnectionOptions) {
  let state: ConnectionState = 'connecting';
  const listeners = new Set<() => void>();
  const set = (next: ConnectionState) => { if (next !== state) { state = next; listeners.forEach(listener => listener()); } };

  let holding = false;
  const post = () => channel?.post({ type: 'state', state });
  const report = (next: ConnectionState) => { if (next !== state) { set(next); post(); } };

  let wake = () => {};
  let drop = () => {};
  const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
    const end = () => { timers.clear(timer); signal.removeEventListener('abort', end); wake = () => {}; resolve(); };
    const timer = timers.set(end, ms);
    wake = end;
    signal.addEventListener('abort', end);
    if (signal.aborted) end();
  });
  const inTime = (tool: string, answer: Promise<ToolAnswer>) => new Promise<ToolAnswer>((resolve, reject) => {
    const timer = timers.set(() => resolve(tooLate(tool)), patience);
    answer.then(resolve, reject).finally(() => timers.clear(timer));
  });

  async function wait(current: string, signal: AbortSignal) {
    const attempt = new AbortController();
    const end = () => attempt.abort();
    signal.addEventListener('abort', end);
    drop = end;
    const settled = timers.set(() => report('connected'), settledAfter);
    try { return await transport.wait(current, attempt.signal); }
    finally { timers.clear(settled); signal.removeEventListener('abort', end); drop = () => {}; }
  }

  async function serve(current: string, signal: AbortSignal) {
    holding = true;
    post();
    let failures = 0;
    while (!signal.aborted) {
      if (signals.online()) {
        const started = now().getTime();
        try {
          const call = await wait(current, signal);
          if (signal.aborted) break;
          report('connected');
          if (call) {
            const answer = await inTime(call.tool, run(call));
            // Whoever had the old code gets nothing more.
            if (signal.aborted) break;
            // If the answer is lost, the agent is told to try again.
            await transport.answer(current, call.id, answer).catch(() => undefined);
          }
          if (call || now().getTime() - started >= tooSoon) { failures = 0; continue; }
        } catch { if (signal.aborted) break; report('unreachable'); }
      } else report('unreachable');
      await pause(Math.min(firstPause * 2 ** failures++, longestPause), signal);
    }
    holding = false;
  }

  let current: string | undefined;
  let stop = () => {};
  function follow() {
    const next = secret();
    if (next === current) return;
    stop();
    current = next;
    set('connecting');
    if (!next) { stop = () => {}; return; }
    const controller = new AbortController();
    stop = () => controller.abort();
    // Rejects only when it is stopped while another tab has its turn.
    void alone(controller.signal, () => serve(next, controller.signal)).catch(() => undefined);
  }

  return {
    state: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start: () => {
      channel?.listen(message => {
        const { type, state: shared } = message as { type?: string; state?: ConnectionState };
        if (type === 'hello' && holding) post();
        if (type === 'state' && !holding && shared) set(shared);
      });
      signals.subscribe(signal => { if (signal === 'offline') drop(); else if (signal !== 'hidden') wake(); });
      onSecret(follow);
      follow();
      channel?.post({ type: 'hello' });
    },
  };
}
