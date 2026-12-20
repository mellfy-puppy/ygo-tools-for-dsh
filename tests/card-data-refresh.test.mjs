import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { getYgoproDataPaths, refreshCardDataSources } from '../skill/runtime/src/database/card-data-updater.js';
import { createSourceAdapter } from '../skill/backend/source-adapter.mjs';
import { openCardsDatabase } from '../skill/runtime/src/database/cards-db.js';
import { validateVerifiedRouteReport } from '../skill/runtime/src/tools/route-validation.js';

const require = createRequire(import.meta.url);
const { requireSkillDependency } = require('../skill/runtime/src/vendor-require.cjs');
const JSZip = requireSkillDependency('jszip');
const SQL = await requireSkillDependency('sql.js')();

function database(cards, padding = false) {
  const db = new SQL.Database();
  try {
    db.run('CREATE TABLE datas (id INTEGER PRIMARY KEY, ot INTEGER, alias INTEGER, setcode INTEGER, type INTEGER, atk INTEGER, def INTEGER, level INTEGER, race INTEGER, attribute INTEGER, category INTEGER)');
    db.run('CREATE TABLE texts (id INTEGER PRIMARY KEY, name TEXT, desc TEXT, ' + Array.from({ length: 16 }, (_, i) => `str${i + 1} TEXT`).join(', ') + ')');
    for (const [id, name, atk = 1000, missing] of cards) {
      if (missing !== 'data') db.run('INSERT INTO datas VALUES (?, 3, 0, 0, 17, ?, 1000, 4, 1, 1, 0)', [id, atk]);
      if (missing !== 'text') db.run('INSERT INTO texts (id, name, desc) VALUES (?, ?, ?)', [id, name, 'Original effect text']);
    }
    if (padding) db.exec('CREATE TABLE unrelated (payload BLOB); INSERT INTO unrelated VALUES (zeroblob(128000))');
    return Buffer.from(db.export());
  } finally { db.close(); }
}

async function archive(files) {
  const zip = new JSZip();
  for (const [name, bytes] of Object.entries(files)) zip.file(name, bytes);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ygo-refresh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const active = join(root, 'lib');
  const cardsPath = join(root, 'overridden.cdb');
  const paths = getYgoproDataPaths({ cardsPath, activeDataDir: active, scriptsDir: join(active, 'ygopro-scripts') });
  await mkdir(join(paths.scriptsDir, 'patches'), { recursive: true });
  await mkdir(paths.prereleaseDir, { recursive: true });
  await writeFile(cardsPath, database([[42, 'Old name'], [44, 'Partial data', 1000, 'text'], [47, 'Unchanged'], [90, 'Local only']]));
  await writeFile(paths.prereleaseReleaseDbPath, database([[44, 'Partial text', 1000, 'data'], [46, 'Pre-release copy']]));
  await writeFile(paths.prereleaseUpdateDbPath, database([[43, 'Old prerelease', 200]]));
  await writeFile(paths.lflistPath, '!2026.10 OCG\n42 0\n90 1\n\n!Local format\n90 2\n');
  await writeFile(join(paths.scriptsDir, 'patches', 'entry.lua'), '-- old patch');
  await writeFile(join(paths.scriptsDir, 'c42.lua'), '-- keep this card script');
  await writeFile(join(active, 'id-migrations.json'), JSON.stringify({ migrations: [{ oldId: 40, newId: 42 }] }));
  const files = {
    cards: database([[42, 'Fresh name', 1600], [44, 'Repaired'], [46, 'Formal card'], [47, 'Unchanged']], true),
    lflist: Buffer.from('!2027.1 TCG\n42 0\n!2026.7\n42 0\n!2026.10   ＯＣＧ\n42 1\n'),
    strings: Buffer.from('!system 1 fixture'),
    scripts: await archive({ 'patches/entry.lua': '-- new patch', 'c42.lua': '-- upstream card', 'c44.lua': '-- new card' }),
    ypk: await archive({
      'test-release.cdb': database([[45, 'New prerelease']]),
      'test-update.cdb': database([[43, 'Updated prerelease', 850]]),
      'test-strings.conf': '!system 2 fixture',
    }),
    catalog: Buffer.from(JSON.stringify([{ id: 43, name: 'Catalog name' }, { id: 99, name: 'Catalog only' }])),
  };
  const calls = [];
  const options = { ...paths, activeDataDir: active, dataDir: join(root, 'cache'), retryCount: 0 };
  for (const [key, file] of Object.entries({
    cardsUrl: 'cards', lflistUrl: 'lflist', stringsUrl: 'strings', scriptArchiveUrl: 'scripts',
    prereleaseYpkUrl: 'ypk', prereleaseCatalogUrl: 'catalog',
  })) options[key] = 'https://fixture/' + file;
  options.fetchImpl = async (url, init) => {
    const name = new URL(url).pathname.slice(1);
    const body = files[name];
    assert.ok(body, 'fixture must handle every request');
    const range = init.headers.Range;
    calls.push({ name, range, ifRange: init.headers['If-Range'] });
    if (!range) {
      assert.ok(!['cards', 'scripts', 'ypk'].includes(name), 'large resources require Range');
      return new Response(body);
    }
    const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = from === '' ? Math.max(0, body.length - Number(to)) : Number(from);
    const end = from === '' ? body.length - 1 : Number(to);
    return new Response(body.subarray(start, end + 1), {
      status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${body.length}`, ETag: `"${name}-v1"` },
    });
  };
  return { root, files, calls, options, paths };
}

test('Range refresh pairs rows by layer, promotes cards, replaces banlists and invalidates both caches', async t => {
  const { root, files, calls, options, paths } = await fixture(t);
  const adapter = createSourceAdapter({
    env: { YGO_RESOURCE_ROOT: root, YGO_CARDS_DB: paths.cardsPath },
    cardDataRefresh: options,
  });
  const session = adapter.createSession();
  const run = (name, input = {}) => adapter.executeTool(name, { session }, input);
  assert.equal((await run('getCardEffect', { id: 42 })).data.name, 'Old name');
  const validationContext = { dbPaths: paths.cardDbPaths, metadata: { currentDeck: { main: [90], extra: [], side: [] } } };
  const report = '路线报告：从我方卡组检索「Fresh name」。';
  assert.equal(validateVerifiedRouteReport(validationContext, report).ok, true);
  const migrations = await readFile(join(root, 'lib', 'id-migrations.json'));
  const result = await run('refreshCardDataSources', { allowNetworkUpdate: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.paths.cardsPath, paths.cardsPath);
  assert.ok(calls.filter(call => call.name === 'cards').every(call => call.range));
  assert.ok(result.data.transfer.resources[options.cardsUrl] < files.cards.length);
  assert.ok(calls.some(call => call.name === 'cards' && call.ifRange === '"cards-v1"'));
  assert.deepEqual(result.data.pendingCatalogCards, [{ id: 99, name: 'Catalog only' }]);
  assert.deepEqual(result.data.promotedCards.sort(), [44, 46]);
  assert.equal((await run('getCardEffect', { id: 42 })).data.name, 'Fresh name');
  assert.equal((await run('getCardEffect', { id: 42 })).data.banlistStatus.quantity, 1);
  assert.equal(validateVerifiedRouteReport(validationContext, report).ok, false);
  const official = openCardsDatabase({ dbPath: paths.cardsPath });
  const layered = openCardsDatabase({ dbPaths: paths.cardDbPaths });
  try {
    assert.equal(official.getById(42).atk, 1600);
    assert.equal(official.getById(44).name, 'Repaired');
    assert.equal(official.getById(90).name, 'Local only');
    assert.equal(layered.getById(43).name, 'Catalog name');
    assert.equal(layered.getById(43).atk, 850);
    assert.equal(layered.getById(46).name, 'Formal card');
  } finally { official.close(); layered.close(); }
  const current = (await run('getBanlistContext', { id: 90 })).data;
  assert.equal(current.currentList.name, '2026.10   ＯＣＧ');
  assert.equal(current.currentList.counts.totalListed, 1);
  assert.equal(current.queriedCard.quantity, 3);
  assert.equal((await run('getBanlistContext', { listIndex: 0 })).data.currentList.name, '2027.1 TCG');
  assert.equal((await run('getBanlistContext', { listName: 'local format', id: 90 })).data.queriedCard.quantity, 2);
  assert.equal((await run('inspectCardDataSources')).data.activeCardsPath, paths.cardsPath);
  assert.equal(await readFile(join(paths.scriptsDir, 'patches', 'entry.lua'), 'utf8'), '-- new patch');
  assert.equal(await readFile(join(paths.scriptsDir, 'c42.lua'), 'utf8'), '-- keep this card script');
  assert.deepEqual(await readFile(join(root, 'lib', 'id-migrations.json')), migrations);
  const again = await run('refreshCardDataSources', { allowNetworkUpdate: true });
  assert.deepEqual(again.data.updatedCards, []);
  assert.deepEqual(again.data.scripts, []);
});

test('invalid ZIP EOCD, changed Range validator, or invalid banlist aborts before writing', async t => {
  const { files, options, paths } = await fixture(t);
  const before = await readFile(paths.cardsPath);
  const zip = files.scripts;
  for (const change of [
    bytes => bytes.subarray(0, -22),
    bytes => { const copy = Buffer.from(bytes); copy.writeUInt32LE(0xffffffff, copy.length - 6); return copy; },
  ]) {
    files.scripts = change(zip);
    await assert.rejects(refreshCardDataSources(options), /ZIP EOCD/);
    assert.deepEqual(await readFile(paths.cardsPath), before);
  }
  files.scripts = zip;
  const fetchImpl = options.fetchImpl;
  await assert.rejects(refreshCardDataSources({ ...options, fetchImpl: async (url, init) => {
    const response = await fetchImpl(url, init);
    if (url === options.cardsUrl && init.headers['If-Range']) response.headers.set('etag', '"new-version"');
    return response;
  } }), /resource version changed/);
  files.lflist = Buffer.from('!2026.10\n42 9\n');
  await assert.rejects(refreshCardDataSources(options), /Invalid remote banlist/);
  assert.deepEqual(await readFile(paths.cardsPath), before);
  assert.equal(await readFile(join(paths.scriptsDir, 'patches', 'entry.lua'), 'utf8'), '-- old patch');
});

test('only transient HTTP responses are retried and full Range responses are refused', async t => {
  const { options } = await fixture(t);
  const fetchImpl = options.fetchImpl;
  let catalogRequests = 0;
  const result = await refreshCardDataSources({ ...options, retryCount: 1, fetchImpl: (url, init) => {
    if (url === options.prereleaseCatalogUrl && catalogRequests++ === 0) {
      return new Response(null, { status: 503, headers: { 'Retry-After': '0' } });
    }
    return fetchImpl(url, init);
  } });
  assert.equal(result.ok, true);
  assert.equal(catalogRequests, 2);
  for (const status of [200, 404]) {
    let cardRequests = 0;
    await assert.rejects(refreshCardDataSources({ ...options, retryCount: 2, fetchImpl: (url, init) => {
      if (url === options.cardsUrl) { cardRequests++; return new Response(null, { status }); }
      return fetchImpl(url, init);
    } }), new RegExp(`HTTP ${status}`));
    assert.equal(cardRequests, 1);
  }
});

test('failure after the first rename rolls back the staged resource set', async t => {
  const { paths, options } = await fixture(t);
  const before = await readFile(paths.prereleaseUpdateDbPath);
  let writes = 0;
  await assert.rejects(refreshCardDataSources({ ...options, onResourceWrite() {
    writes++;
    throw new Error('interrupted commit');
  } }), /interrupted commit/);
  assert.equal(writes, 1);
  assert.deepEqual(await readFile(paths.prereleaseUpdateDbPath), before);
  assert.equal(await readFile(join(paths.scriptsDir, 'patches', 'entry.lua'), 'utf8'), '-- old patch');
  assert.equal((await refreshCardDataSources(options)).ok, true);
});

test('Windows curl honors transient status retries, range validators and the configured timeout', {
  skip: process.platform !== 'win32',
}, async t => {
  const { files, options } = await fixture(t);
  let catalogRequests = 0;
  let rangeValidator;
  const server = createServer((request, response) => {
    const name = request.url.slice(1);
    if (name === 'slow') return;
    if (name === 'catalog' && catalogRequests++ === 0) {
      response.writeHead(429, { 'Retry-After': '0' }).end();
      return;
    }
    const body = files[name];
    const range = request.headers.range;
    if (!range) {
      response.end(body);
      return;
    }
    const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = from === '' ? Math.max(0, body.length - Number(to)) : Number(from);
    const end = from === '' ? body.length - 1 : Number(to);
    if (name === 'cards') rangeValidator ??= request.headers['if-range'];
    response.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${body.length}`, ETag: '"fixture-v1"' });
    response.end(body.subarray(start, end + 1));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const curlOptions = { ...options, fetchImpl: undefined, retryCount: 1, timeoutMs: 3000 };
  for (const key of Object.keys(options).filter(key => key.endsWith('Url'))) {
    curlOptions[key] = base + options[key].split('/').at(-1);
  }
  const result = await refreshCardDataSources(curlOptions);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(catalogRequests, 2);
  assert.equal(rangeValidator, '"fixture-v1"');
  await assert.rejects(refreshCardDataSources({
    ...curlOptions, prereleaseCatalogUrl: base + 'slow', timeoutMs: 120,
  }), /timed out|Timeout/i);
});

test('an active duel pins data and scripts while refresh and the next reset serialize', async t => {
  const { root, options, paths } = await fixture(t);
  const bundledScripts = fileURLToPath(new URL('../skill/resources/lib/ygopro-scripts/', import.meta.url));
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const adapter = createSourceAdapter({
    env: {
      YGO_RESOURCE_ROOT: root,
      YGO_CARDS_DB: paths.cardsPath,
      YGO_SCRIPT_DIRS: [...paths.scriptDirs, bundledScripts].join(';'),
    },
    cardDataRefresh: { ...options, async fetchImpl(url, init) {
      if (url === options.prereleaseCatalogUrl) {
        entered.resolve();
        await resume.promise;
      }
      return options.fetchImpl(url, init);
    } },
  });
  const session = adapter.createSession();
  const run = (name, input = {}) => adapter.executeTool(name, { session }, input);
  const deck = { main: Array(8).fill(42), extra: [], side: [] };
  const reset = await run('resetGame', { playerDeck: deck, seed: 10 });
  assert.equal(reset.ok, true, reset.error);
  t.after(() => session.runner.dispose());
  const first = session.runner;
  const script = runner => runner.wrapper.scriptReaders[0]('./script/patches/entry.lua').toString();
  assert.equal(first.cardText.getName(42), 'Old name');
  assert.equal(script(first), '-- old patch');
  const checkpoint = (await run('saveCheckpoint', { name: 'before refresh' })).data.checkpoint;

  const refresh = run('refreshCardDataSources', { allowNetworkUpdate: true });
  await entered.promise;
  const nextSession = adapter.createSession();
  let resetFinished = false;
  const nextReset = adapter.executeTool('resetGame', { session: nextSession }, { playerDeck: deck, seed: 11 })
    .then(result => { resetFinished = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(resetFinished, false);
  resume.resolve();
  assert.equal((await refresh).ok, true);
  const refreshedReset = await nextReset;
  assert.equal(refreshedReset.ok, true, refreshedReset.error);
  t.after(() => nextSession.runner.dispose());
  assert.equal(first.cardText.getName(42), 'Old name');
  assert.equal(script(first), '-- old patch');
  assert.equal((await run('restoreCheckpoint', { id: checkpoint.id })).ok, true);
  assert.equal(nextSession.runner.cardText.getName(42), 'Fresh name');
  assert.equal(script(nextSession.runner), '-- new patch');
  assert.equal(nextSession.runner.resourceVersion, checkpoint.resourceVersion + 1);
});

