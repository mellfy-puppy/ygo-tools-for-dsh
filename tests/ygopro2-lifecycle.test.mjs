import assert from 'node:assert/strict';
import test from 'node:test';
import net from 'node:net';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModelToolHost } from '../skill/backend/model-tool-host.mjs';
import { createPersistentEngineServer } from '../skill/backend/persistent-engine-server.mjs';
import { discoverYgoPro2 } from '../skill/backend/ygopro2-discovery.mjs';
import { launchYgoPro2Client, syncBundledClientCardData, waitForYgoPro2HostEvent, YgoPro2DuelRunner } from '../skill/backend/ygopro2-duel.mjs';
import { prepareYgoPro2ScriptRoot } from '../skill/runtime/src/replay/yrp-route-engine.js';

const createRoom = hostPort => new YgoPro2DuelRunner({
  mode: 'host', hostPort,
  playerDeck: { main: Array(40).fill(1), extra: [], side: [] },
  externalPolicyClient: { verified: true, executable: 'fixture-windbot' },
});

test('close interrupts a waiting request and releases the room, policy socket, child and temp files', async t => {
  const room = createRoom(0);
  t.after(() => room.dispose());
  await room.startPublicServer();
  await room.startPolicyServer();
  const port = room.hostPort;
  const policy = net.connect(room.policyPort, '127.0.0.1');
  await once(policy, 'connect');
  const socketClosed = once(policy, 'close');
  const child = room.spawnProcess('fixture', process.execPath, ['-e', 'setInterval(() => {}, 1000)'], process.cwd());
  await once(child.child, 'spawn');
  room.tempDirectory = await mkdtemp(join(tmpdir(), 'ygo-room-lifecycle-'));
  const host = createModelToolHost();
  host.createSession('room-test', { runner: room, metadata: { duelBackend: room.duelBackend } });
  const run = (name, input) => host.execute({ name, input }, { sessionId: 'room-test' });
  const status = await run('manageYgoPro2', { action: 'status' });
  const roomId = status.result.data.roomId;
  assert.equal(roomId, room.getRoomInfo().roomId);
  const pending = run('manageYgoPro2', { action: 'wait', waitMs: 10000 });
  const closed = await run('manageYgoPro2', { action: 'close' });
  assert.equal(closed.ok, true);
  assert.equal(closed.result.data.room.roomId, roomId);
  assert.equal(room.destroyDuel(), room.dispose(), 'concurrent/repeated disposal has one Promise');
  assert.equal((await pending).result.code, 'YGOPRO2_ROOM_CLOSED');
  await socketClosed;
  assert.ok(child.child.exitCode !== null || child.child.signalCode !== null);
  await assert.rejects(access(room.tempDirectory), { code: 'ENOENT' });
  const sessionStatus = (await run('manageEngineSession', { action: 'status' })).result.data;
  assert.equal(sessionStatus.duelBackend, null);
  assert.equal(sessionStatus.roomId, null);
  const reopened = createRoom(port);
  t.after(() => reopened.dispose());
  await reopened.startPublicServer();
  assert.equal(reopened.hostPort, port);
  assert.notEqual(reopened.getRoomInfo().roomId, roomId);
});

test('hosting wait propagates a bridge failure and client spawn errors are reported', async t => {
  const room = createRoom(0);
  t.after(() => room.dispose());
  room.hostError = 'AI.Server failed';
  const waited = await waitForYgoPro2HostEvent(room);
  assert.equal(waited.ok, false);
  assert.equal(waited.data.event, 'error');
  assert.equal(waited.error, 'AI.Server failed');
  const root = await mkdtemp(join(tmpdir(), 'ygo-no-client-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = await launchYgoPro2Client(room, join(root, 'does-not-exist.exe'));
  assert.equal(client.launched, false);
  assert.match(client.reason, /ENOENT/);
});

test('persistent engine shutdown waits for session disposal before closing the server', { timeout: 5000 }, async t => {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const engine = createPersistentEngineServer({ port });
  await engine.start();
  t.after(() => engine.close());
  const start = Promise.withResolvers();
  const release = Promise.withResolvers();
  engine.host.createSession('closing', { runner: {
    destroyDuel() { start.resolve(); return release.promise; },
  } });
  const request = engine.host.execute({ name: 'manageEngineSession', input: { action: 'shutdown', confirm: true } });
  await start.promise;
  assert.equal(engine.server.listening, true);
  assert.equal(engine.host.hasSession('closing'), true);
  release.resolve();
  assert.equal((await request).ok, true);
  assert.equal(engine.host.hasSession('closing'), false);
  await engine.close();
  assert.equal(engine.server.listening, false);
});

test('explicit discovery stays in the requested root and requires scripts and archive', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ygo-discover-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ['AI.Server.exe', 'WindBot.exe', 'cards.cdb']) await writeFile(join(root, file), '');
  const run = () => discoverYgoPro2({ ygoPro2Root: root, scan: false }, {});
  const first = (await run()).data;
  assert.deepEqual(first.searchedRoots.map(entry => entry.root), [root]);
  assert.equal(first.diagnostics.length, 0);
  assert.equal(first.selected.capabilities.bridgeLaunchReady, false);
  await mkdir(join(root, 'script'));
  assert.equal((await run()).data.selected.capabilities.bridgeLaunchReady, false);
  await mkdir(join(root, 'data'));
  await writeFile(join(root, 'data', 'script.zip'), '');
  assert.equal((await run()).data.selected.capabilities.bridgeLaunchReady, true);
});

test('YRP compatibility script cache distinguishes source installs and changed archives', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ygo-replay-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const require = createRequire(import.meta.url);
  const { requireSkillDependency } = require('../skill/runtime/src/vendor-require.cjs');
  const JSZip = requireSkillDependency('jszip');
  const cache = join(root, 'cache');
  async function archive(install, constant) {
    const scriptZipPath = join(root, install, 'data', 'script.zip');
    const zip = new JSZip();
    zip.file('script/constant.lua', constant);
    await mkdir(dirname(scriptZipPath), { recursive: true });
    await writeFile(scriptZipPath, await zip.generateAsync({ type: 'nodebuffer' }));
    return { scriptZipPath };
  }
  const a = await archive('first', 'VERSION = 1');
  const [first, duplicate] = await Promise.all([
    prepareYgoPro2ScriptRoot(a, cache), prepareYgoPro2ScriptRoot(a, cache),
  ]);
  assert.equal(first, duplicate);
  const b = await archive('second', 'VERSION = 1');
  assert.notEqual(await prepareYgoPro2ScriptRoot(b, cache), first);
  await archive('first', 'VERSION = 2');
  const changed = await prepareYgoPro2ScriptRoot(a, cache);
  assert.notEqual(changed, first);
  assert.equal(await readFile(join(changed, 'script', 'constant.lua'), 'utf8'), 'VERSION = 2');
  assert.equal(await readFile(join(first, 'script', 'constant.lua'), 'utf8'), 'VERSION = 1');
});

test('the bundled client receives base and prerelease string tables', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ygo-client-strings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stringsPath = join(root, 'strings.conf');
  const prereleaseStringsPath = join(root, 'test-strings.conf');
  await writeFile(stringsPath, '!system 1 base');
  await writeFile(prereleaseStringsPath, '!system 2 prerelease');
  const client = join(root, 'client', 'YGOPro2.exe');
  assert.deepEqual(await syncBundledClientCardData(client, { stringsPath, prereleaseStringsPath }), ['strings.conf', 'test-strings.conf']);
  assert.equal(await readFile(join(root, 'client', 'config', 'strings.conf'), 'utf8'), '!system 1 base');
  assert.equal(await readFile(join(root, 'client', 'expansions', 'test-strings.conf'), 'utf8'), '!system 2 prerelease');
});
