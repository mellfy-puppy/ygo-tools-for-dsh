// Hosted-room watcher: a DSH background job that settles once the hosted duel
// needs the model. DSH turns that settlement into a wake-up for an idle session.

const DUEL_WATCH_INTERVAL_MS = 2000;
const activeWatchers = new WeakMap();

export function cancelDuelWatcher(jobs, sessionId, roomId) {
  const watcher = activeWatchers.get(jobs)?.get(sessionId);
  if (!watcher || (roomId != null && roomId !== watcher.roomId)) return false;
  watcher.cancel();
  return true;
}

export function cancelAllDuelWatchers(jobs) {
  for (const watcher of activeWatchers.get(jobs)?.values() ?? []) watcher.cancel();
}

// Settles when the opponent starts the duel, a decision or chat is waiting,
// the duel ends, or the room fails. Returns null when no job registry exists.
export function startDuelWatcher(jobs, engineClient, exec, sessionId, options = {}) {
  if (!jobs || typeof jobs.start !== 'function') return null;
  const { roomId, intervalMs = DUEL_WATCH_INTERVAL_MS } = typeof options === 'number' ? { intervalMs: options } : options;
  cancelDuelWatcher(jobs, sessionId);
  const sessions = activeWatchers.get(jobs) ?? new Map();
  activeWatchers.set(jobs, sessions);
  const watcher = { roomId, stopped: false, finish: null, cancel() {
    this.stopped = true;
    this.finish?.({ status: 'killed' });
    if (sessions.get(sessionId) === this) sessions.delete(sessionId);
  } };
  sessions.set(sessionId, watcher);
  try {
    const toolCall = toolCallOf(exec);
    const id = jobs.start({
      kind: 'ygoduel',
      label: 'Waiting for the YGOPro2 opponent to start the duel',
      // DSH resolves the owner as a session id to its live Agent.
      ...(ownerOf(exec) ? { owner: ownerOf(exec) } : {}),
      ...(toolCall ? { toolCall } : {}),
      run: (job) => {
        let settled = false;
        let timer;
        let settle;
        const done = new Promise((resolvePromise) => { settle = resolvePromise; });
        const finish = (outcome) => {
          if (settled) return;
          settled = true;
          watcher.stopped = true;
          if (sessions.get(sessionId) === watcher) sessions.delete(sessionId);
          clearTimeout(timer);
          settle(outcome);
        };
        watcher.finish = finish;
        const poll = async () => {
          if (watcher.stopped) return;
          try {
            const response = await engineClient.execute(
              { name: 'manageYgoPro2', input: { action: 'status' } },
              { sessionId, timeoutMs: 10000 },
            );
            if (watcher.stopped || sessions.get(sessionId) !== watcher) return;
            if (response?.result?.ok === false) throw new Error(response.result.error ?? 'Engine status request failed.');
            const bridge = response?.result?.data ?? {};
            if (roomId != null && ((bridge.roomId ?? bridge.room?.roomId) !== roomId || bridge.running === false)) {
              watcher.cancel();
              return;
            }
            if (bridge.mode !== 'host' || bridge.running === false) {
              finish({ status: 'completed', detail: 'room closed', result: 'The YGOPro2 room is no longer running.' });
              return;
            }
            const started = Boolean(bridge.room?.duelStartedAt);
            if (started || bridge.hostEventPending || bridge.hostError || bridge.terminalResult) {
              const what = bridge.hostError ? `room error: ${bridge.hostError}`
                : bridge.terminalResult ? `duel ended: ${bridge.terminalResult}`
                  : started ? 'opponent started the duel' : 'opponent sent chat';
              job.append(`${what}\n`);
              finish({
                status: 'completed',
                detail: what,
                result: `${what}. Call manageYgoPro2 action:"wait" now and keep playing: act with executeAction on each "decision", reply to "chat" with action:"chat", and call wait again on "timeout" until the duel ends.`,
              });
              return;
            }
            job.updateProgress(bridge.room?.opponentConnected ? 'opponent in room, not started' : 'waiting for opponent');
          } catch (error) {
            if (!watcher.stopped) job.updateProgress(`status check failed: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (!watcher.stopped) timer = setTimeout(poll, intervalMs);
        };
        if (watcher.stopped) finish({ status: 'killed' });
        else timer = setTimeout(poll, intervalMs);
        return {
          done,
          cancel: (reason) => finish({ status: 'killed', ...(reason ? { detail: reason } : {}) }),
        };
      },
    });
    return { jobId: id };
  } catch (error) {
    watcher.cancel();
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function ownerOf(exec) {
  const id = exec?.agent?.session?.id ?? exec?.agent?.id;
  return typeof id === 'string' && id ? id : undefined;
}

function toolCallOf(exec) {
  const callId = exec?.callId;
  if (typeof callId !== 'string' || !callId) return undefined;
  const rootCallId = typeof exec?.rootCallId === 'string' && exec.rootCallId ? exec.rootCallId : callId;
  return { callId, rootCallId };
}

export function attachDuelWatcher(result, watcher) {
  if (!watcher) return;
  const target = result.result && typeof result.result === 'object' ? result.result : result;
  target.data = { ...(target.data ?? {}), duelWatcher: watcher };
}
