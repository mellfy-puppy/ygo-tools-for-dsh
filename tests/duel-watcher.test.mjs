import assert from 'node:assert/strict';
import test from 'node:test';
import { attachDuelWatcher, cancelAllDuelWatchers, cancelDuelWatcher, startDuelWatcher } from '../lib/duel-watcher.js';

// A minimal job registry: runs the producer and exposes its settlement.
function fakeJobs() {
  const jobs = { started: [], start(spec) {
    const job = { id: `${spec.kind}-1`, appended: [], progress: [] };
    const handle = { id: job.id, append: (text) => job.appended.push(text), updateProgress: (line) => job.progress.push(line) };
    job.spec = spec;
    job.hooks = spec.run(handle);
    jobs.started.push(job);
    return job.id;
  } };
  return jobs;
}

// Engine stub whose status changes over successive polls.
function engineWith(statuses) {
  let call = 0;
  return { execute: async () => ({ result: { ok: true, data: statuses[Math.min(call++, statuses.length - 1)] } }) };
}

const waiting = { mode: 'host', running: true, room: { opponentConnected: false, duelStartedAt: null } };
const inRoom = { mode: 'host', running: true, room: { opponentConnected: true, duelStartedAt: null } };
const started = { mode: 'host', running: true, room: { opponentConnected: true, duelStartedAt: '2026-10-08T00:00:00Z' } };

test('watcher keeps waiting until the duel starts, then completes with instructions', async () => {
  const jobs = fakeJobs();
  const watcher = startDuelWatcher(jobs, engineWith([waiting, inRoom, started]), { agent: { id: 'agent-1' } }, 'dsh-1', 5);
  assert.deepEqual(watcher, { jobId: 'ygoduel-1' });
  const job = jobs.started[0];
  assert.equal(job.spec.owner, 'agent-1');
  const outcome = await job.hooks.done;
  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.detail, 'opponent started the duel');
  assert.match(outcome.result, /action:"wait"/);
  assert.deepEqual(job.progress, ['waiting for opponent', 'opponent in room, not started']);
});

test('watcher owner is the agent session id that DSH resolves to a live agent, and forwards toolCall', () => {
  const jobs = fakeJobs();
  startDuelWatcher(
    jobs,
    engineWith([waiting]),
    { callId: 'call-2', rootCallId: 'call-1', agent: { id: 'agent-1', session: { id: 'session-1' } } },
    'dsh-1',
    5,
  );
  assert.equal(jobs.started[0].spec.owner, 'session-1');
  assert.deepEqual(jobs.started[0].spec.toolCall, { callId: 'call-2', rootCallId: 'call-1' });
  jobs.started[0].hooks.cancel();
});

test('watcher settles when the room closes or errors, and can be cancelled', async () => {
  const closed = fakeJobs();
  startDuelWatcher(closed, engineWith([{ running: false }]), {}, 'dsh-1', 5);
  assert.equal((await closed.started[0].hooks.done).detail, 'room closed');

  const failed = fakeJobs();
  startDuelWatcher(failed, engineWith([{ ...inRoom, hostError: 'AI.Server exited' }]), {}, 'dsh-1', 5);
  assert.equal((await failed.started[0].hooks.done).detail, 'room error: AI.Server exited');

  const cancelled = fakeJobs();
  startDuelWatcher(cancelled, engineWith([waiting]), {}, 'dsh-1', 5);
  cancelled.started[0].hooks.cancel('user stop');
  assert.deepEqual(await cancelled.started[0].hooks.done, { status: 'killed', detail: 'user stop' });
});

test('no job registry means no watcher, and the job id is attached to the host result', () => {
  assert.equal(startDuelWatcher(undefined, engineWith([waiting]), {}, 'dsh-1'), null);
  const result = { ok: true, result: { ok: true, data: { room: {} } } };
  attachDuelWatcher(result, { jobId: 'ygoduel-1' });
  assert.deepEqual(result.result.data.duelWatcher, { jobId: 'ygoduel-1' });
  attachDuelWatcher(result, null);
  assert.deepEqual(result.result.data.duelWatcher, { jobId: 'ygoduel-1' });
});

test('reopening silently kills the old watcher even with a status poll already in flight', async () => {
  const jobs = fakeJobs();
  const polling = Promise.withResolvers();
  const response = Promise.withResolvers();
  const engine = { execute() { polling.resolve(); return response.promise; } };
  startDuelWatcher(jobs, engine, {}, 'dsh-1', { roomId: 'room-a', intervalMs: 1 });
  await polling.promise;
  const nextStatus = { ...started, roomId: 'room-b' };
  startDuelWatcher(jobs, engineWith([nextStatus]), {}, 'dsh-1', { roomId: 'room-b', intervalMs: 1 });
  assert.equal(cancelDuelWatcher(jobs, 'dsh-1', 'room-a'), false);
  response.resolve({ result: { ok: true, data: { ...started, roomId: 'room-a' } } });
  const [old, next] = jobs.started;
  assert.deepEqual(await old.hooks.done, { status: 'killed' });
  assert.equal((await next.hooks.done).status, 'completed');
  assert.deepEqual(old.appended, []);
  assert.deepEqual(old.progress, []);
});

test('watcher ignores status for a different room and can cancel every remaining session', async () => {
  const jobs = fakeJobs();
  startDuelWatcher(jobs, engineWith([{ ...started, roomId: 'new' }]), {}, 'dsh-1', { roomId: 'old', intervalMs: 1 });
  startDuelWatcher(jobs, engineWith([waiting]), {}, 'dsh-2', { roomId: 'other', intervalMs: 500 });
  assert.deepEqual(await jobs.started[0].hooks.done, { status: 'killed' });
  cancelAllDuelWatchers(jobs);
  assert.deepEqual(await jobs.started[1].hooks.done, { status: 'killed' });
});
