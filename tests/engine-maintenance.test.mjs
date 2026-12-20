import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelToolHost } from '../skill/backend/model-tool-host.mjs';
import { createSourceAdapter } from '../skill/backend/source-adapter.mjs';
import { deckFingerprint } from '../skill/backend/deck-learning.mjs';
import { MAX_AUTOMATIC_CHECKPOINTS } from '../skill/runtime/src/tools/checkpoint-tools.js';
import { validateVerifiedRouteReport } from '../skill/runtime/src/tools/route-validation.js';

const deckOf = (...main) => ({ main, extra: [], side: [] });
const report = '路线报告：引擎实测。';
class YGOProMsgSelectIdleCmd {}
class YGOProMsgSelectCard {}

test('route reports only count successful legacy results and honor actual decisions', () => {
  const session = { metadata: {}, runner: {
    playerDeck: deckOf(1),
    currentDecision: { message: new YGOProMsgSelectIdleCmd(), actions: [{ kind: 'summon' }] },
  } };
  const validate = () => validateVerifiedRouteReport(session, report);
  const history = (content, isError = false) => [
    { content: [{ type: 'tool_use', id: 'step', name: 'executeAction' }] },
    { content: [{ type: 'tool_result', tool_use_id: 'step', content, is_error: isError }] },
  ];
  for (const invalid of [history('bad json'), history('{}'), history('{"ok":false}'), history('{"ok":true}', true)]) {
    session.conversationHistory = invalid;
    assert.equal(validate().ok, false);
  }
  session.conversationHistory = history([{ type: 'text', text: '{"ok":true}' }]);
  assert.equal(validate().ok, true);
  session.runner.currentDecision.message = new YGOProMsgSelectCard();
  assert.match(validate().error, /YGOProMsgSelectCard/);
  session.runner.duelBackend = 'ygopro2-ai-server';
  session.runner.decisionReady = false;
  assert.equal(validate().ok, true);
  session.runner.decisionReady = true;
  assert.match(validate().error, /YGOProMsgSelectCard/);
});

test('route membership uses the active deck and exact unambiguous references to own deck cards', () => {
  const known = [
    { id: 1, name: 'Same name' }, { id: 2, name: 'Same name' },
    { id: 3, name: 'Absent card' }, { id: 4, name: 'Token card', type: 0x4000 },
    { id: 5, name: 'Migrated card' },
  ];
  const cardsDb = { getById() {}, getByName() {}, findExactNameMatches: name => known.filter(card => card.name === name) };
  const activeDeck = deckOf(1, 6);
  const session = {
    metadata: { currentDeck: deckOf(3) },
    runner: { playerDeck: activeDeck, resourceVersion: 1 },
    duelEvidence: { generation: 1, branch: 0, resourceVersion: 1, deckId: deckFingerprint(activeDeck), committed: 1, cards: [] },
  };
  const context = { session, cardsDb, resourceVersion: 1, cardIdMigrations: new Map([[6, { newId: 5 }]]) };
  const validate = text => validateVerifiedRouteReport(context, report + '\n' + text);
  assert.equal(validate('从我方卡组检索「Same name」。').ok, true);
  assert.equal(validate('从我方卡组检索「Migrated card」。').ok, true);
  assert.equal(validate('特召「Token card」衍生物。').ok, true);
  assert.equal(validate('对手从他的卡组检索「Absent card」。').ok, true);
  assert.match(validate('从我方卡组检索「Absent card」。').error, /unavailable card/);
  context.resourceVersion++;
  assert.equal(validate('从我方卡组检索「Absent card」。').ok, true, 'do not check old names against the refreshed DB');
  session.duelEvidence.cards.push({ id: 3, source: 'playerDeck' });
  assert.match(validate('').error, /outside the active player deck/);
});

function checkpointRunner() {
  const good = { message: new YGOProMsgSelectIdleCmd(), actions: [{ label: 'Commit', kind: 'summon' }] };
  return {
    playerDeck: deckOf(1), resourceVersion: 3, currentDecision: good, actionHistory: [], snapshots: 0,
    captureSnapshot() { return { player: {}, opponent: {} }; },
    saveState() { this.snapshots++; return { history: this.actionHistory.slice() }; },
    restoreState(state) { this.actionHistory = state.history.slice(); this.currentDecision = good; },
    step(action) {
      this.actionHistory.push(action.label);
      if (this.reject) this.currentDecision = { terminal: true, reason: this.reject, actions: [] };
    },
  };
}

test('host saves one snapshot per legal action and rolls back engine rejections and evidence', async () => {
  const adapter = createSourceAdapter();
  const runner = checkpointRunner();
  const session = adapter.createSession({ runner });
  const run = (name, input = {}) => adapter.executeTool(name, { session }, input);
  const manual = (await run('saveCheckpoint', { name: 'begin' })).data.checkpoint;
  assert.equal((await run('executeAction', { actionIndex: 3 })).ok, false);
  assert.equal(runner.snapshots, 1, 'invalid action did not take a snapshot');
  for (const reason of ['MSG_RETRY', 'MSG_RETRY_RAW', 'STATUS_END']) {
    runner.reject = reason;
    const failed = await run('executeAction', { actionIndex: 0 });
    assert.equal(failed.ok, false);
    assert.equal(failed.restored, true);
    assert.equal(runner.actionHistory.length, 0);
    assert.equal(session.duelEvidence.committed, 0);
    assert.equal(session.metadata.exploreCheckpoints.length, 1);
  }
  runner.reject = null;
  const simulated = await run('simulateActions', { actionLabels: [0] });
  assert.equal(simulated.ok, true);
  assert.equal(session.duelEvidence.simulated, 1);
  assert.equal(validateVerifiedRouteReport({ session }, report).ok, false);
  const priorSnapshots = runner.snapshots;
  for (let i = 0; i <= MAX_AUTOMATIC_CHECKPOINTS; i++) {
    const result = await run('executeAction', { actionIndex: 0 });
    assert.equal(result.ok, true);
    assert.equal(result.data.automaticCheckpoint.historyLength, i);
  }
  assert.equal(runner.snapshots, priorSnapshots + MAX_AUTOMATIC_CHECKPOINTS + 1);
  assert.equal(session.duelEvidence.committed, MAX_AUTOMATIC_CHECKPOINTS + 1);
  assert.equal(session.metadata.exploreCheckpoints.length, MAX_AUTOMATIC_CHECKPOINTS + 1);
  assert.equal(session.metadata.exploreCheckpoints[0].id, manual.id);
  assert.equal(session.metadata.exploreCheckpoints[1].historyLength, 1);
  assert.equal(validateVerifiedRouteReport({ session }, report).ok, true);
  assert.equal((await run('restoreCheckpoint', { id: manual.id })).ok, true);
  assert.equal(session.duelEvidence.branch, 1);
  assert.equal(session.duelEvidence.committed, 0);
  assert.equal(session.duelEvidence.simulated, 0);
  assert.equal(validateVerifiedRouteReport({ session }, report).ok, false);
  runner.reject = 'MSG_WIN';
  assert.equal((await run('executeAction', { actionIndex: 0 })).ok, true);
  assert.equal(session.duelEvidence.committed, 1, 'a genuine duel ending is not an engine error');
  runner.resourceVersion++;
  assert.equal((await run('restoreCheckpoint', { id: manual.id })).code, 'INCOMPATIBLE_CHECKPOINT');
});

test('public reset commits fixed opening and deck together; a failed reset preserves the existing duel', async t => {
  const host = createModelToolHost();
  t.after(() => host.clearSessions());
  const run = async (name, input) => (await host.execute({ name, input })).result;
  const originalDeck = deckOf(73642296, 73642296, 73642296, 73642296, 73642296);
  const nextDeck = deckOf(14558127, 14558127, 14558127, 14558127, 14558127);
  const first = await run('resetGame', { playerDeck: originalDeck, fixedOpening: [73642296], seed: 100 });
  assert.equal(first.ok, true, first.error);
  const session = host.getSession();
  const original = session.runner;
  const saved = (await run('manageCheckpoint', { action: 'save', name: 'old duel' })).data.checkpoint;
  const failed = await run('resetGame', { playerDeck: nextDeck, fixedOpening: [73642296] });
  assert.equal(failed.code, 'RESET_OPENING_NOT_IN_DECK');
  assert.equal(session.runner, original);
  assert.deepEqual(session.metadata.currentDeck, originalDeck);
  assert.deepEqual(session.metadata.fixedOpeningCards, [73642296]);
  assert.equal((await run('manageCheckpoint', { action: 'restore', id: saved.id })).ok, true);
  const second = await run('resetGame', { playerDeck: nextDeck, fixedOpening: [14558127] });
  assert.equal(second.ok, true, second.error);
  assert.equal(original.disposed, true);
  assert.deepEqual(session.metadata.currentDeck, nextDeck);
  assert.deepEqual(session.metadata.fixedOpeningCards, [14558127]);
  assert.deepEqual(session.runner.playerOpening.opening, [14558127]);
  assert.equal(second.data.context.deckSkills.deckFingerprint, deckFingerprint(nextDeck));
  assert.equal((await run('manageCheckpoint', { action: 'restore', id: saved.id })).code, 'INCOMPATIBLE_CHECKPOINT');
});

test('concurrent first runner requests share a session runner without changing cwd or console', async t => {
  const adapter = createSourceAdapter();
  const other = createSourceAdapter();
  const session = adapter.createSession();
  const separate = other.createSession();
  const cwd = process.cwd();
  const log = console.log;
  const instances = await Promise.all([
    adapter.ensureRunner({ session }, { seed: 42 }), adapter.ensureRunner({ session }, { seed: 43 }),
    other.ensureRunner({ session: separate }, { seed: 44 }),
    new Promise(resolve => setImmediate(() => {
      assert.equal(process.cwd(), cwd);
      assert.equal(console.log, log);
      resolve();
    })),
  ]);
  t.after(() => Promise.all([session.runner.dispose(), separate.runner.dispose()]));
  assert.equal(instances[0], instances[1]);
  assert.notEqual(instances[0], instances[2]);
  assert.equal(instances[0].seed, 42);
  assert.equal(instances[2].seed, 44);
  assert.equal(process.cwd(), cwd);
});

test('deck export rejects directory traversal and still saves a verified path inside its configured directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ygo-export-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const adapter = createSourceAdapter({ deckDir: join(root, 'decks') });
  const session = adapter.createSession({ metadata: { currentDeck: deckOf(73642296) } });
  const run = file => adapter.executeTool('exportSessionDeck', { session }, { file });
  assert.match((await run('../outer.ydk')).error, /outside the configured deck output directory/);
  const legal = await run('subdir/inner.ydk');
  assert.equal(legal.ok, true, legal.error);
  assert.match(await readFile(legal.data.savedPath, 'utf8'), /73642296/);
});
