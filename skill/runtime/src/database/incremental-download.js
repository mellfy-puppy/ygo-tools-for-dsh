import { readFile, writeFile, mkdir, readdir, rename, rm, copyFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { inflateRawSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const { requireSkillDependency } = require('../vendor-require.cjs');
const SQL = await requireSkillDependency('sql.js')();
const CORE = 'https://cdn01.moestart.com/koishipro/';
const PRE = 'https://cdn02.moecube.com:444/ygopro-super-pre/';
const DATA_COLUMNS = ['id', 'ot', 'alias', 'setcode', 'type', 'atk', 'def', 'level', 'race', 'attribute', 'category'];
const TEXT_COLUMNS = ['id', 'name', 'desc', ...Array.from({ length: 16 }, (_, i) => `str${i + 1}`)];

const pullQueues = new Map();
const TRANSIENT_HTTP = new Set([408, 429, 502, 503, 504]);

function withPull(paths, options, operation) {
  const scriptsRoot = resolve(paths.scriptsDir);
  const key = process.platform === 'win32' ? scriptsRoot.toLowerCase() : scriptsRoot;
  const task = (pullQueues.get(key) ?? Promise.resolve()).then(() => operation(new Transfer(options)));
  const tail = task.catch(() => {});
  pullQueues.set(key, tail);
  return task.finally(() => { if (pullQueues.get(key) === tail) pullQueues.delete(key); });
}

export function pullMissingCardData(paths, options = {}) {
  return withPull(paths, options, transfer => pullCardData(paths, transfer));
}

async function pullCardData(paths, transfer) {
  const { options } = transfer;
  const started = Date.now();
  const stage = new ResourceStage(options);
  const result = { mode: 'network-missing-only', addedCards: [], addedDataRows: [], addedTextRows: [], updatedCards: [], promotedCards: [], scripts: [], data: [], missingScripts: [], errors: [], transfer: transfer.stats };
  transfer.report('catalog', 'Reading the online card catalog and resource directories.');
  const catalog = await transfer.get(options.prereleaseCatalogUrl ?? PRE + 'versions/master/test-release-v2.json');
  const names = parseCatalog(catalog.bytes);
  const formal = new RemoteSqlite(new RangeFile(options.cardsUrl ?? CORE + 'ygopro-database/zh-CN/cards.cdb', transfer));
  const prerelease = new RemoteZip(new RangeFile(options.prereleaseYpkUrl ?? PRE + 'archive/ygopro-super-pre.ypk', transfer));
  const scripts = new RemoteZip(new RangeFile(options.scriptArchiveUrl ?? CORE + 'script-zip/script.zip', transfer));
  await allOrThrow([formal.open(), prerelease.open(), scripts.open()]);

  transfer.report('cards', 'Comparing official and prerelease card records.');
  const formalRows = await formal.rows('datas');
  const formalIds = new Set(formalRows.map(row => row[0]));
  const prereleaseLayers = [];
  for (const [member, path] of [['test-update.cdb', paths.prereleaseUpdateDbPath], ['test-release.cdb', paths.prereleaseReleaseDbPath]]) {
    const source = new RemoteSqlite(new MemoryFile(await prerelease.member(member)));
    await source.open();
    prereleaseLayers.push({ path, source, rows: await source.rows('datas') });
  }

  const local = await readCardLayer(paths.cardsPath);
  const promoted = new Set();
  const runtime = new Map([...local.datas].filter(([id]) => local.texts.has(id)));
  for (const row of formalRows) runtime.set(row[0], row);
  for (const { path, source, rows } of prereleaseLayers) {
    const layer = await readCardLayer(path);
    const ids = new Set(rows.map(row => row[0]));
    const retired = [...new Set([...layer.datas.keys(), ...layer.texts.keys()])].filter(id => formalIds.has(id) && !ids.has(id));
    for (const id of retired) promoted.add(id);
    for (const [id, row] of layer.datas) {
      if (!runtime.has(id) && layer.texts.has(id)) runtime.set(id, row);
    }
    await updateCardLayer(stage, path, layer, rows, await source.rows('texts', ids), names, retired, result);
  }
  const changedFormal = formalRows.filter(row => promoted.has(row[0]) || !sameRow(row, local.datas.get(row[0])) || !local.texts.has(row[0]));
  const formalTexts = await formal.rows('texts', new Set(changedFormal.map(row => row[0])));
  if (formalTexts.length !== changedFormal.length) throw new Error('Official database contains card data without matching text rows.');
  await updateCardLayer(stage, paths.cardsPath, local, changedFormal, formalTexts, new Map(), [], result);
  result.promotedCards = [...promoted];
  await addScripts(prerelease, paths.prereleaseScriptsDir, paths.scriptDirs, 'script/', result, stage);
  await addScripts(scripts, paths.scriptsDir, paths.scriptDirs, '', result, stage);
  for (const layer of [...prereleaseLayers].reverse()) for (const row of layer.rows) runtime.set(row[0], row);
  for (const [id, , alias, , type] of runtime.values()) {
    const needsScript = !(type & 0x4000) && ((type & 6) || (type & 0x8000000) || ((type & 1) && (!(type & 0x10) || (type & 0x1000000))));
    if (needsScript && !result.availableScripts.has(`c${id}.lua`) && !(alias && result.availableScripts.has(`c${alias}.lua`))) result.missingScripts.push(id);
  }
  delete result.availableScripts;

  await appendStrings(paths.stringsPath, (await transfer.get(options.stringsUrl ?? CORE + 'ygopro-database/zh-CN/strings.conf')).bytes, result, stage);
  if (prerelease.entries.has('test-strings.conf')) await appendStrings(paths.prereleaseStringsPath, await prerelease.member('test-strings.conf'), result, stage);
  const banlists = await transfer.get(options.lflistUrl ?? CORE + 'ygopro-database/zh-CN/lflist.conf');
  await appendBanlists(paths.lflistPath, banlists.bytes, result, stage);
  result.pendingCatalogCards = [...names].filter(([id]) => !runtime.has(id)).map(([id, name]) => ({ id, name }));
  result.elapsedMs = Date.now() - started;
  if (result.errors.length === 0) {
    await stage.commit();
    transfer.report('complete', `Added ${result.addedCards.length} cards and ${result.scripts.length} scripts; downloaded ${transfer.stats.bytesReceived} bytes.`);
  }
  return { ok: result.errors.length === 0, data: { paths, ...result } };
}

function parseCatalog(bytes) {
  const catalog = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(catalog)) throw new Error('Invalid remote prerelease catalog.');
  const names = new Map();
  for (const card of catalog) {
    const id = Number(card?.id);
    if (!Number.isSafeInteger(id) || id <= 0 || typeof card?.name !== 'string' || !card.name.trim() || names.has(id)) {
      throw new Error('Invalid card or duplicate ID in the remote prerelease catalog.');
    }
    names.set(id, card.name);
  }
  return names;
}

export function pullMissingScripts(paths, options = {}) {
  return withPull(paths, options, async transfer => {
    const stage = new ResourceStage(options);
    const result = { mode: 'network-missing-only', scripts: [], errors: [], transfer: transfer.stats };
    const sources = [
      [options.prereleaseYpkUrl ?? PRE + 'archive/ygopro-super-pre.ypk', paths.prereleaseScriptsDir, 'script/'],
      [options.scriptArchiveUrl ?? CORE + 'script-zip/script.zip', paths.scriptsDir, ''],
    ];
    for (const [url, destination, prefix] of sources) {
      const archive = new RemoteZip(new RangeFile(url, transfer));
      await archive.open();
      await addScripts(archive, destination, paths.scriptDirs, prefix, result, stage);
    }
    delete result.availableScripts;
    if (result.errors.length === 0) await stage.commit();
    return { ok: result.errors.length === 0, ...result };
  });
}

async function readCardLayer(path) {
  const bytes = await readOptional(path);
  const layer = { bytes, datas: new Map(), texts: new Map() };
  if (!bytes) return layer;
  const db = new SQL.Database(bytes);
  try {
    const dataFields = DATA_COLUMNS.map(name => name === 'setcode' ? 'CAST(setcode AS TEXT)' : name);
    for (const row of db.exec(`SELECT ${dataFields.join(', ')} FROM datas`)[0]?.values ?? []) {
      row[3] = row[3] == null ? null : BigInt(row[3]);
      layer.datas.set(row[0], row);
    }
    for (const row of db.exec(`SELECT ${TEXT_COLUMNS.join(', ')} FROM texts`)[0]?.values ?? []) layer.texts.set(row[0], row);
  } finally { db.close(); }
  return layer;
}

function sameRow(left, right) {
  return right && left.every((value, index) =>
    value === right[index] || (value != null && right[index] != null && String(value) === String(right[index])));
}

async function updateCardLayer(stage, path, layer, rows, texts, names, retired, result) {
  const textById = new Map(texts.map(row => [row[0], row.slice()]));
  const pairs = [];
  for (const row of rows) {
    const id = row[0];
    const text = textById.get(id);
    if (!text) throw new Error(`Upstream database for ${path} contains no matching text for card ${id}.`);
    if (names.has(id)) text[1] = names.get(id);
    if (!sameRow(row, layer.datas.get(id)) || !sameRow(text, layer.texts.get(id))) pairs.push([row, text]);
  }
  if (!pairs.length && !retired.length) return;
  const db = new SQL.Database(layer.bytes ?? undefined);
  try {
    db.run('CREATE TABLE IF NOT EXISTS datas (id INTEGER PRIMARY KEY, ot INTEGER, alias INTEGER, setcode INTEGER, type INTEGER, atk INTEGER, def INTEGER, level INTEGER, race INTEGER, attribute INTEGER, category INTEGER)');
    db.run('CREATE TABLE IF NOT EXISTS texts (id INTEGER PRIMARY KEY, name TEXT, desc TEXT, ' + TEXT_COLUMNS.slice(3).map(column => column + ' TEXT').join(', ') + ')');
    db.run('BEGIN');
    for (const id of retired) {
      db.run('DELETE FROM datas WHERE id = ?', [id]);
      db.run('DELETE FROM texts WHERE id = ?', [id]);
    }
    for (const [data, text] of pairs) {
      const id = data[0];
      writeRow(db, 'datas', DATA_COLUMNS, data);
      writeRow(db, 'texts', TEXT_COLUMNS, text);
      const hadData = layer.datas.has(id);
      const hadText = layer.texts.has(id);
      if (!hadData) result.addedDataRows.push(id);
      if (!hadText) result.addedTextRows.push(id);
      (hadData && hadText ? result.updatedCards : result.addedCards).push(id);
    }
    db.run('COMMIT');
    stage.set(path, Buffer.from(db.export()));
  } finally { db.close(); }
}

function writeRow(db, table, columns, row) {
  const values = columns.map((_, index) => row[index] ?? null);
  const placeholders = values.map(value => typeof value === 'bigint' ? 'CAST(? AS INTEGER)' : '?');
  db.run(`INSERT OR REPLACE INTO ${table} (${columns.join(',')}) VALUES (${placeholders.join(',')})`,
    values.map(value => typeof value === 'bigint' ? value.toString() : value));
}

async function addScripts(archive, destination, searchDirs, prefix, result, stage) {
  const present = result.availableScripts ?? new Set();
  for (const dir of searchDirs) for (const name of await listFiles(dir)) present.add(name);
  result.availableScripts = present;
  // Card scripts are fetched only when absent. Base scripts (constant, utility,
  // procedure, ...) are always taken from the same source, because new card
  // scripts depend on definitions that only the matching base copies provide.
  const isBaseScript = name => !/^c\d+\.lua$/.test(name);
  const missing = [...archive.entries.values()].filter(entry => {
    if (!entry.name.startsWith(prefix)) return false;
    const name = entry.name.slice(prefix.length);
    if (!/^(?:[A-Za-z0-9_]+\.lua|patches\/[A-Za-z0-9_-]+\.lua)$/.test(name)) return false;
    return isBaseScript(name) || !present.has(name);
  });
  archive.file.transfer.report('scripts', `${missing.length} absent scripts in ${prefix ? 'prerelease' : 'formal'} source.`);
  const groups = [];
  for (const entry of missing.sort((a, b) => a.offset - b.offset)) {
    const previous = groups.at(-1);
    if (previous && previous.at(-1).end === entry.offset && entry.end - previous[0].offset < 262144) previous.push(entry);
    else groups.push([entry]);
  }
  await parallel(groups, 6, async entries => {
    try {
      const bytes = await archive.file.read(entries[0].offset, entries.at(-1).end - entries[0].offset);
      for (const entry of entries) {
        const start = entry.offset - entries[0].offset;
        const member = bytes.subarray(start, entry.end - entries[0].offset);
        const payload = unpackZipMember(member, entry);
        const name = entry.name.slice(prefix.length);
        const target = resolve(destination, name);
        if (isBaseScript(name)) {
          const current = await readFile(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
          if (current && current.equals(payload)) { present.add(name); continue; }
          (result.updatedBaseScripts ??= []).push({ file: name, path: target, bytes: payload.length, replaced: Boolean(current) });
        }
        stage.set(target, payload);
        present.add(name);
        result.scripts.push({ file: name, path: target, bytes: payload.length });
      }
      archive.file.transfer.report('scripts', `Installed ${result.scripts.length} new scripts.`);
    } catch (error) { for (const entry of entries) result.errors.push({ file: entry.name.slice(prefix.length), error: error.message }); }
  });
}

async function listFiles(dir, prefix = '') {
  const names = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    if (entry.isDirectory()) names.push(...await listFiles(resolve(dir, entry.name), prefix + entry.name + '/'));
    else names.push(prefix + entry.name);
  }
  return names;
}

async function appendStrings(path, bytes, result, stage) {
  const original = await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  const key = line => line.match(/^!\S+\s+\S+/)?.[0].replace(/\s+/g, ' ');
  const present = new Set(original.split(/\r?\n/).map(key).filter(Boolean));
  const added = bytes.toString('utf8').split(/\r?\n/).filter(line => { const id = key(line); if (!id || present.has(id)) return false; present.add(id); return true; });
  if (added.length) { stage.set(path, Buffer.from(original + (original.endsWith('\n') ? '' : '\n') + added.join('\n') + '\n')); result.data.push({ path, addedEntries: added.length }); }
}

export function normalizeBanlistName(name) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

async function appendBanlists(path, bytes, result, stage) {
  const original = (await readOptional(path))?.toString('utf8') ?? '';
  const remote = splitBanlistBlocks(bytes.toString('utf8'));
  const local = splitBanlistBlocks(original);
  const names = new Set();
  if (!remote.blocks.length || remote.prefix.split(/\r?\n/).some(line => !/^(?:\s*#.*|\s*)$/.test(line))) {
    throw new Error('Invalid remote banlist: no valid table.');
  }
  for (const block of remote.blocks) {
    const [header, ...lines] = block.split(/\r?\n/);
    const name = normalizeBanlistName(header.slice(1));
    if (!name || names.has(name) || lines.some(line => {
      const text = line.trim();
      if (!text || text.startsWith('#') || text === '$whitelist') return false;
      const id = /^(\d+)\s+[0123](?:\s+.*)?$/.exec(text)?.[1];
      return !id || !Number.isSafeInteger(Number(id)) || Number(id) <= 0;
    })) throw new Error(`Invalid remote banlist table: ${header}`);
    names.add(name);
  }
  const key = block => normalizeBanlistName(block.split(/\r?\n/, 1)[0].slice(1));
  const retained = local.blocks.filter(block => !names.has(key(block)));
  const merged = [local.prefix || remote.prefix, ...remote.blocks, ...retained].filter(Boolean).map(block => block.trimEnd()).join('\n\n') + '\n';
  if (original !== merged) {
    stage.set(path, Buffer.from(merged));
    result.data.push({ path, addedBanlists: remote.blocks.filter(block => !local.blocks.some(old => key(old) === key(block))).length });
  }
}

function splitBanlistBlocks(text) {
  const parts = text.replace(/^\uFEFF/, '').split(/(?=^[ \t]*!)/m);
  const prefix = parts[0]?.trimStart().startsWith('!') ? '' : parts.shift() ?? '';
  return { prefix, blocks: parts.map(block => block.trimStart()) };
}

async function readOptional(path) {
  return readFile(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
}

class ResourceStage {
  constructor(options) { this.options = options; this.files = new Map(); }
  set(path, bytes) { this.files.set(resolve(path), bytes); }
  async commit() {
    const staged = [];
    const committed = [];
    const token = randomUUID();
    try {
      for (const [path, bytes] of this.files) {
        await mkdir(dirname(path), { recursive: true });
        const item = { path, next: `${path}.${token}.new`, backup: `${path}.${token}.old`, existed: true };
        staged.push(item);
        await writeFile(item.next, bytes, { flag: 'wx' });
        await copyFile(path, item.backup).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          item.existed = false;
        });
        if (/\.lua$/i.test(path)) this.options.onBeforeScriptWrite?.(path, item.existed ? await readFile(item.backup) : null);
      }
      for (const item of staged) {
        await rename(item.next, item.path);
        committed.push(item);
        this.options.onResourceWrite?.(item.path);
      }
    } catch (error) {
      const failures = [];
      for (const item of committed.reverse()) {
        try {
          if (item.existed) await rename(item.backup, item.path);
          else await rm(item.path, { force: true });
        } catch (rollbackError) {
          item.keepBackup = true;
          failures.push(rollbackError);
        }
      }
      if (failures.length) throw new AggregateError([error, ...failures], 'Resource commit and rollback failed.');
      throw error;
    } finally {
      await Promise.allSettled(staged.flatMap(item => [rm(item.next, { force: true }), ...(!item.keepBackup ? [rm(item.backup, { force: true })] : [])]));
    }
  }
}

class Transfer {
  constructor(options) {
    this.options = options;
    this.active = 0;
    this.waiting = [];
    this.started = Date.now();
    this.retryCount = Number.isInteger(options.retryCount) ? Math.min(5, Math.max(0, options.retryCount)) : 2;
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30000;
    this.stats = { requests: 0, bytesReceived: 0, resources: {} };
  }
  report(phase, message) {
    const progress = { phase, message, elapsedMs: Date.now() - this.started, ...this.stats };
    this.options.onProgress?.(progress);
    if (this.options.progress) console.error(`[YGO incremental] ${message}`);
  }
  async get(url, range, validator) {
    if (this.active >= 6) await new Promise(resolve => this.waiting.push(resolve));
    else this.active++;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          this.stats.requests++;
          const headers = {
            'User-Agent': 'YGOagentskill-incremental', 'Accept-Encoding': 'identity', Connection: 'close',
            ...(range ? { Range: range } : {}), ...(validator ? { 'If-Range': validator } : {}),
          };
          const response = process.platform === 'win32' && !this.options.fetchImpl
            ? await curlBytes(url, headers, { ...this.options, timeoutMs: this.timeoutMs })
            : await this.fetchBytes(url, range, headers);
          const { bytes } = response;
          this.stats.bytesReceived += bytes.length;
          this.stats.resources[url] = (this.stats.resources[url] ?? 0) + bytes.length;
          return response;
        } catch (error) {
          if (attempt >= this.retryCount || !TRANSIENT_HTTP.has(error.httpStatus)) throw error;
          this.report('retry', `Retrying ${url} ${range ?? ''}: ${error.message}`);
          const backoff = Math.max(error.retryAfterMs ?? 0, 250 * 2 ** attempt);
          if (backoff >= this.timeoutMs) throw error;
          await delay(backoff);
        }
      }
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
  async fetchBytes(url, range, headers) {
    const response = await (this.options.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(this.timeoutMs), headers });
    try {
      assertHttpStatus(url, range, response.status, response.headers);
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      throw error;
    }
    return { bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers, url: response.url || url };
  }
}

function assertHttpStatus(url, range, status, headers) {
  if (status >= 200 && status < 300 && (!range || status === 206)) return;
  const retryAfter = headers.get('retry-after');
  const retryAfterMs = retryAfter == null ? 0 : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  throw Object.assign(new Error(`${url}: HTTP ${status}${range ? '; partial response required' : ''}`), {
    httpStatus: status,
    retryAfterMs: Number.isFinite(retryAfterMs) ? Math.max(0, retryAfterMs) : 0,
  });
}

class RangeFile {
  constructor(url, transfer) { this.url = url; this.transfer = transfer; }
  async read(start, length) {
    if (!length) return Buffer.alloc(0);
    return this.request(`bytes=${start}-${start + length - 1}`, start, length);
  }
  async readMany(ranges) {
    return parallel(ranges, 6, item => this.read(item.start, item.length));
  }
  async tail(length) {
    return this.request(`bytes=-${length}`, null, length);
  }
  async request(range, start, length) {
    const validator = this.etag && !this.etag.startsWith('W/') ? this.etag : this.lastModified;
    const { bytes, headers, url } = await this.transfer.get(this.url, range, validator);
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(headers.get('content-range') ?? '');
    const [first, last, total] = match?.slice(1).map(Number) ?? [];
    const expectedStart = start ?? Math.max(0, total - length);
    const expectedEnd = start === null ? total - 1 : start + length - 1;
    const contentLength = headers.get('content-length');
    if (!Number.isSafeInteger(total) || total <= 0 || first !== expectedStart || last !== expectedEnd ||
        last >= total || bytes.length !== last - first + 1 || (contentLength !== null && Number(contentLength) !== bytes.length) ||
        !/^(?:identity)?$/i.test(headers.get('content-encoding') ?? '')) {
      throw new Error(`${url}: invalid Content-Range or length for ${range}.`);
    }
    const etag = headers.get('etag');
    const lastModified = headers.get('last-modified');
    if (this.size !== undefined && (this.size !== total || this.etag !== etag || this.lastModified !== lastModified || this.url !== url)) {
      throw new Error(`${url}: resource version changed during the incremental download.`);
    }
    Object.assign(this, { url, size: total, etag, lastModified });
    return bytes;
  }
}
class MemoryFile {
  constructor(bytes) { this.bytes = bytes; }
  async read(start, length) { return this.bytes.subarray(start, start + length); }
  async readMany(ranges) { return ranges.map(item => this.bytes.subarray(item.start, item.start + item.length)); }
}

class RemoteZip {
  constructor(file) { this.file = file; this.entries = new Map(); }
  async open() {
    const tail = await this.file.tail(65557);
    const end = findZipEnd(tail);
    const count = tail.readUInt16LE(end + 10);
    const size = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
    const start = this.file.size - tail.length;
    if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6) || tail.readUInt16LE(end + 8) !== count ||
        count === 0xffff || size === 0xffffffff || offset === 0xffffffff ||
        offset + size !== start + end || count * 46 > size) {
      throw new Error('Invalid ZIP EOCD: central directory bounds or entry count.');
    }
    const directory = offset >= start ? tail.subarray(offset - start, offset - start + size) : await this.file.read(offset, size);
    let at = 0;
    for (let i = 0; i < count; i++) {
      if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) throw new Error('Invalid ZIP central directory signature.');
      const nameLength = directory.readUInt16LE(at + 28), extra = directory.readUInt16LE(at + 30), comment = directory.readUInt16LE(at + 32);
      const next = at + 46 + nameLength + extra + comment;
      if (!nameLength || next > directory.length) throw new Error('Invalid ZIP central directory entry length.');
      const name = directory.toString('utf8', at + 46, at + 46 + nameLength);
      const entry = {
        name, method: directory.readUInt16LE(at + 10), compressed: directory.readUInt32LE(at + 20),
        expanded: directory.readUInt32LE(at + 24), offset: directory.readUInt32LE(at + 42),
      };
      if (this.entries.has(name) || entry.offset + 30 + entry.compressed > offset ||
          directory.readUInt16LE(at + 34) !== 0 || (directory.readUInt16LE(at + 8) & 1)) {
        throw new Error(`Invalid ZIP central directory entry ${name}.`);
      }
      this.entries.set(name, entry);
      at = next;
    }
    if (at !== directory.length) throw new Error('Invalid ZIP central directory length.');
    const ordered = [...this.entries.values()].sort((a, b) => a.offset - b.offset);
    ordered.forEach((entry, i) => {
      entry.end = ordered[i + 1]?.offset ?? offset;
      if (entry.offset + 30 + entry.compressed > entry.end) throw new Error('Invalid ZIP member bounds.');
    });
  }
  async member(name) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`Official archive has no ${name}`);
    return unpackZipMember(await this.file.read(entry.offset, entry.end - entry.offset), entry);
  }
}

function findZipEnd(tail) {
  for (let index = tail.length - 22; index >= 0; index--) {
    if (tail.readUInt32LE(index) === 0x06054b50 && index + 22 + tail.readUInt16LE(index + 20) === tail.length) return index;
  }
  throw new Error('Invalid ZIP EOCD signature or comment length.');
}

function unpackZipMember(member, entry) {
  if (member.length < 30 || member.readUInt32LE(0) !== 0x04034b50) throw new Error(`Invalid ZIP local header for ${entry.name}.`);
  const nameLength = member.readUInt16LE(26);
  const start = 30 + nameLength + member.readUInt16LE(28);
  const compressed = member.subarray(start, start + entry.compressed);
  if (start + entry.compressed > member.length || member.toString('utf8', 30, 30 + nameLength) !== entry.name) {
    throw new Error(`Invalid ZIP local member bounds for ${entry.name}.`);
  }
  if (entry.method !== 0 && entry.method !== 8) throw new Error(`ZIP compression method ${entry.method} is unsupported.`);
  const bytes = entry.method === 8 ? inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.expanded) }) : compressed;
  if (bytes.length !== entry.expanded) throw new Error(`Invalid ZIP member size for ${entry.name}.`);
  return bytes;
}

// SQLite table B-trees expose a compact card-number index. Text pages are read
// only along paths containing missing IDs; no complete cards.cdb is fetched.
class RemoteSqlite {
  constructor(file) { this.file = file; this.pages = new Map(); this.roots = new Map(); }
  async open() {
    const header = await this.file.read(0, 100);
    if (header.length !== 100 || header.toString('ascii', 0, 16) !== 'SQLite format 3\0') throw new Error('Invalid remote SQLite header.');
    this.pageSize = header.readUInt16BE(16);
    if (this.pageSize === 1) this.pageSize = 65536;
    if (this.pageSize < 512 || (this.pageSize & (this.pageSize - 1))) throw new Error('Invalid remote SQLite page size.');
    this.usable = this.pageSize - header[20];
    const schema = await this.tree(1, null);
    for (const row of schema) if (row.values[0] === 'table') this.roots.set(row.values[1], Number(row.values[3]));
  }
  page(id) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid remote SQLite page number.');
    if (!this.pages.has(id)) this.pages.set(id, this.file.read((id - 1) * this.pageSize, this.pageSize));
    return this.pages.get(id);
  }
  async prefetch(ids) {
    const missing = [...new Set(ids)].filter(id => !this.pages.has(id)).sort((a, b) => a - b);
    const groups = [];
    for (const id of missing) {
      const last = groups.at(-1);
      if (last && id === last.at(-1) + 1 && last.length < 128) last.push(id);
      else groups.push([id]);
    }
    const batches = [];
    for (let i = 0; i < groups.length; i += 12) batches.push(groups.slice(i, i + 12));
    await parallel(batches, 3, async batch => {
      const ranges = batch.map(group => ({ start: (group[0] - 1) * this.pageSize, length: group.length * this.pageSize }));
      const buffers = await this.file.readMany(ranges);
      for (let j = 0; j < batch.length; j++) for (let i = 0; i < batch[j].length; i++) this.pages.set(batch[j][i], Promise.resolve(buffers[j].subarray(i * this.pageSize, (i + 1) * this.pageSize)));
    });
  }

  async rows(table, ids = null) {
    if (ids?.size === 0) return [];
    const root = this.roots.get(table);
    if (!root) throw new Error(`Missing remote SQLite table ${table}.`);
    const rows = await this.tree(root, ids);
    return rows.map(row => { row.values[0] = row.id; return row.values; });
  }
  async tree(id, ids) {
    const page = await this.page(id);
    const h = id === 1 ? 100 : 0;
    const type = page[h], count = page.readUInt16BE(h + 3);
    const output = [];
    if (type === 5) {
      let lower = -Infinity;
      const children = [];
      for (let i = 0; i <= count; i++) {
        const cell = i < count ? page.readUInt16BE(h + 12 + i * 2) : null;
        const child = cell === null ? page.readUInt32BE(h + 8) : page.readUInt32BE(cell);
        const upper = cell === null ? Infinity : Number(varint(page, cell + 4).value);
        const selected = ids ? new Set([...ids].filter(value => value > lower && value <= upper)) : null;
        if (!selected || selected.size) children.push({ child, ids: selected });
        lower = upper;
      }
      await this.prefetch(children.map(item => item.child));
      for (const rows of await parallel(children, 8, child => this.tree(child.child, child.ids))) output.push(...rows);
      return output;
    }
    if (type !== 13) throw new Error(`Unsupported SQLite table page ${type}`);
    for (let i = 0; i < count; i++) {
      const cell = page.readUInt16BE(h + 8 + i * 2);
      const length = varint(page, cell), rowid = varint(page, length.next);
      const rowId = Number(rowid.value);
      if (ids && !ids.has(rowId)) continue;
      const size = Number(length.value);
      const max = this.usable - 35, min = Math.floor((this.usable - 12) * 32 / 255) - 23;
      let localSize = size;
      if (size > max) { localSize = min + (size - min) % (this.usable - 4); if (localSize > max) localSize = min; }
      const chunks = [page.subarray(rowid.next, rowid.next + localSize)];
      let remaining = size - localSize;
      let overflow = remaining ? page.readUInt32BE(rowid.next + localSize) : 0;
      while (remaining > 0) {
        const block = await this.page(overflow);
        const take = Math.min(remaining, this.usable - 4);
        chunks.push(block.subarray(4, 4 + take)); remaining -= take; overflow = block.readUInt32BE(0);
      }
      output.push({ id: rowId, values: decodeRecord(Buffer.concat(chunks)) });
    }
    return output;
  }
}

function varint(buffer, offset) {
  let value = 0n;
  for (let i = 0; i < 9; i++) {
    const byte = buffer[offset++];
    if (i === 8) return { value: (value << 8n) | BigInt(byte), next: offset };
    value = (value << 7n) | BigInt(byte & 127);
    if (byte < 128) return { value, next: offset };
  }
}
function decodeRecord(buffer) {
  const header = varint(buffer, 0);
  let at = header.next, data = Number(header.value);
  const values = [];
  while (at < Number(header.value)) {
    const serial = varint(buffer, at); at = serial.next;
    const type = Number(serial.value);
    if (type === 0) { values.push(null); continue; }
    if (type === 8 || type === 9) { values.push(type - 8); continue; }
    if (type === 7) { values.push(buffer.readDoubleBE(data)); data += 8; continue; }
    if (type >= 12) {
      const length = Math.floor((type - 12) / 2);
      values.push(type % 2 ? buffer.toString('utf8', data, data + length) : buffer.subarray(data, data + length)); data += length; continue;
    }
    const length = [0, 1, 2, 3, 4, 6, 8][type];
    let value = 0n;
    for (let i = 0; i < length; i++) value = (value << 8n) | BigInt(buffer[data + i]);
    if (buffer[data] & 128) value -= 1n << BigInt(length * 8);
    values.push(value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value);
    data += length;
  }
  return values;
}
async function parallel(items, count, fn) {
  const output = new Array(items.length); let next = 0;
  await allOrThrow(Array.from({ length: Math.min(count, items.length) }, async () => {
    while (next < items.length) { const index = next++; output[index] = await fn(items[index], index); }
  }));
  return output;
}

async function allOrThrow(promises) {
  const results = await Promise.allSettled(promises);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map(result => result.value);
}

function curlBytes(url, requestHeaders, options) {
  return new Promise((resolve, reject) => {
    const seconds = String(options.timeoutMs / 1000);
    const args = ['--ipv4', '--location', '--silent', '--show-error', '--include',
      '--connect-timeout', String(Math.min(8, options.timeoutMs / 1000)), '--max-time', seconds];
    for (const [name, value] of Object.entries(requestHeaders)) args.push('--header', `${name}: ${value}`);
    if (options.proxyUrl) args.push('--proxy', options.proxyUrl);
    args.push('--', url);
    const child = spawn('curl.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [], errors = [];
    let pending = Buffer.alloc(0), response, responseError, effectiveUrl = url;
    child.stdout.on('data', chunk => {
      if (response) { chunks.push(chunk); return; }
      if (responseError) return;
      pending = Buffer.concat([pending, chunk]);
      let end;
      while ((end = pending.indexOf('\r\n\r\n')) >= 0) {
        const [statusLine, ...lines] = pending.toString('latin1', 0, end).split('\r\n');
        const status = Number(statusLine.split(' ')[1]);
        const headers = new Headers();
        for (const line of lines) {
          const separator = line.indexOf(':');
          if (separator > 0) headers.append(line.slice(0, separator), line.slice(separator + 1).trim());
        }
        pending = pending.subarray(end + 4);
        const location = headers.get('location');
        if (status >= 300 && status < 400 && location) {
          effectiveUrl = new URL(location, effectiveUrl).href;
          continue;
        }
        if (status < 200 || /200 Connection established/i.test(statusLine)) continue;
        try { assertHttpStatus(url, requestHeaders.Range, status, headers); }
        catch (error) { responseError = error; child.kill(); return; }
        response = { headers, url: effectiveUrl };
        chunks.push(pending);
        pending = null;
        return;
      }
    });
    child.stderr.on('data', chunk => errors.push(chunk));
    child.once('error', reject);
    child.once('close', code => {
      if (responseError) return reject(responseError);
      if (code !== 0 || !response) return reject(new Error(Buffer.concat(errors).toString().trim() || 'curl did not return an HTTP response.'));
      resolve({ ...response, bytes: Buffer.concat(chunks) });
    });
  });
}
