// @ts-nocheck

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openCardsDatabase } from './cards-db.js';
import { normalizeBanlistName, pullMissingCardData, pullMissingScripts } from './incremental-download.js';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(MODULE_DIR, '../..');
const SKILL_ROOT = resolve(PROJECT_ROOT, '..');
const require = createRequire(import.meta.url);
const { requireSkillDependency } = require('../vendor-require.cjs');
export const DEFAULT_YGOPRO_DATA_DIR = resolve(SKILL_ROOT, '.cache/ygopro-data');
export const DEFAULT_BUNDLED_DATA_DIR = resolve(SKILL_ROOT, 'resources/lib');
export const DEFAULT_ENGINE_SCRIPTS_DIR = resolve(SKILL_ROOT, 'resources/lib/ygopro-scripts');
export const DEFAULT_REMOTE_CARDS_CDB_URL = 'https://cdn01.moestart.com/koishipro/ygopro-database/zh-CN/cards.cdb';
export const DEFAULT_REMOTE_LFLIST_URL = 'https://cdn01.moestart.com/koishipro/ygopro-database/zh-CN/lflist.conf';
export const DEFAULT_REMOTE_STRINGS_URL = 'https://cdn01.moestart.com/koishipro/ygopro-database/zh-CN/strings.conf';
export const DEFAULT_YGOPRO_SCRIPTS_ARCHIVE_URL = 'https://cdn01.moestart.com/koishipro/script-zip/script.zip';
export const DEFAULT_YGOPRO_SCRIPTS_TREE_URL = 'https://api.github.com/repos/Smile-DK/ygopro-scripts/git/trees/master?recursive=1';
export const DEFAULT_PRERELEASE_YPK_URL = 'https://cdn02.moecube.com:444/ygopro-super-pre/archive/ygopro-super-pre.ypk';
export const DEFAULT_PRERELEASE_VERSION_URL = 'https://cdn02.moecube.com:444/ygopro-super-pre/versions/master/version.txt';
export const DEFAULT_PRERELEASE_CATALOG_URL = 'https://cdn02.moecube.com:444/ygopro-super-pre/versions/master/test-release-v2.json';

/** @typedef {{ dataDir?: string, cardsUrl?: string, lflistUrl?: string, stringsUrl?: string, timeoutMs?: number, fetchImpl?: typeof fetch, progress?: boolean, onProgress?: (progress: { phase: string, message: string, elapsedMs: number }) => void, scriptConcurrency?: number }} CardDataUpdateOptions */
/** @typedef {{ path: string, exists: boolean, size: number, sha256: string | null, updatedAt: string | null }} DataFileStatus */
/** @typedef {{ name: string, hash: number, entries: Map<number, number>, sections: Record<string, number[]> }} BanlistRecord */
/** @typedef {{ id: number, name: string, quantity: number, status: 'forbidden' | 'limited' | 'semi_limited' | 'unlimited', statusText: string, listName: string, listHash: number | null, sourcePath: string | null }} BanStatus */

export function getYgoproDataPaths(options = {}) {
  const dataDir = resolve(readString(options.dataDir) ?? DEFAULT_YGOPRO_DATA_DIR);
  const scriptsDir = resolve(readString(options.scriptsDir) ?? DEFAULT_ENGINE_SCRIPTS_DIR);
  const bundledDataDir = resolve(readString(options.bundledDataDir) ?? DEFAULT_BUNDLED_DATA_DIR);
  const activeDataDir = resolve(readString(options.activeDataDir) ?? bundledDataDir);
  const prereleaseDir = resolve(readString(options.prereleaseDir) ?? resolve(activeDataDir, 'prerelease'));
  const prereleaseScriptsDir = resolve(readString(options.prereleaseScriptsDir) ?? resolve(prereleaseDir, 'script'));
  const cardsPath = resolve(options.cardsPath ?? resolve(activeDataDir, 'cards.cdb'));
  const prereleaseReleaseDbPath = resolve(options.prereleaseReleaseDbPath ?? resolve(prereleaseDir, 'test-release.cdb'));
  const prereleaseUpdateDbPath = resolve(options.prereleaseUpdateDbPath ?? resolve(prereleaseDir, 'test-update.cdb'));
  return {
    dataDir,
    scriptsDir,
    cardsPath,
    lflistPath: resolve(activeDataDir, 'lflist.conf'),
    stringsPath: resolve(activeDataDir, 'strings.conf'),
    prereleaseDir,
    prereleaseReleaseDbPath,
    prereleaseUpdateDbPath,
    prereleaseStringsPath: resolve(prereleaseDir, 'test-strings.conf'),
    prereleaseScriptsDir,
    cardDbPaths: options.cardDbPaths ?? [prereleaseUpdateDbPath, prereleaseReleaseDbPath, cardsPath],
    scriptDirs: options.scriptDirs ?? [prereleaseScriptsDir, scriptsDir],
  };
}

export async function refreshCardDataSources(options = {}) {
  return pullMissingCardData(getYgoproDataPaths(options), options);
}

export async function refreshEngineCardScripts(pathsOrOptions = {}, maybeOptions = {}) {
  const resolvedPaths = Boolean(pathsOrOptions?.cardDbPaths && pathsOrOptions?.scriptDirs && pathsOrOptions?.prereleaseScriptsDir);
  const paths = resolvedPaths ? pathsOrOptions : getYgoproDataPaths(pathsOrOptions);
  const options = resolvedPaths ? maybeOptions : pathsOrOptions;
  return pullMissingScripts(paths, options);
}

export function comparePrereleaseCatalog(releaseCards, releaseRuntime, catalog, scriptNames = new Set()) {
  const runtimeById = new Map(releaseRuntime.map((card) => [card.id, card]));
  const releaseById = new Map(releaseCards
    .filter((card) => (Number(runtimeById.get(card.id)?.type ?? 0) & 0x4000) === 0)
    .map((card) => [card.id, card]));
  const catalogById = new Map();
  for (const card of catalog) {
    const id = readPositiveInteger(card?.id);
    const name = readString(card?.name);
    if (!id || !name) throw new Error('Official prerelease catalog contains a card without a valid id and name.');
    if (catalogById.has(id)) throw new Error(`Official prerelease catalog contains duplicate card ID ${id}.`);
    catalogById.set(id, { id, name });
  }
  const missingFromCatalog = [...releaseById.keys()].filter((id) => !catalogById.has(id));
  const nameMismatches = [...releaseById].filter(([id, card]) => {
    const catalogCard = catalogById.get(id);
    return catalogCard && card.name !== catalogCard.name;
  }).map(([id, card]) => ({ id, cdbName: card.name, catalogName: catalogById.get(id)?.name }));
  const pendingCatalogCards = [...catalogById.values()]
    .filter((card) => !releaseById.has(card.id))
    .map((card) => {
      const scriptAvailable = scriptNames.has(`c${card.id}.lua`);
      return {
        ...card,
        cdbAvailable: false,
        scriptAvailable,
        reason: scriptAvailable ? 'cdb_missing' : 'cdb_and_script_missing',
      };
    });
  return {
    releaseById,
    catalogById,
    missingFromCatalog,
    nameMismatches,
    pendingCatalogCards,
  };
}

async function readCardRuntimeIndex(path) {
  const initSqlJs = requireSkillDependency('sql.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database(await readFile(path));
  try {
    const result = db.exec('SELECT id, alias, type FROM datas')[0];
    return (result?.values ?? []).map(([id, alias, type]) => ({ id: Number(id), alias: Number(alias ?? 0), type: Number(type ?? 0) }));
  } finally {
    db.close();
  }
}

async function readLayeredCardRuntimeIndex(paths) {
  const byId = new Map();
  for (const path of [...paths.cardDbPaths].reverse()) {
    const cards = await readCardRuntimeIndex(path).catch(() => []);
    for (const card of cards) byId.set(card.id, card);
  }
  return [...byId.values()];
}

export async function inspectCardDataSources(options = {}) {
  const paths = getYgoproDataPaths(options);
  const verification = await verifyUpdatedData(paths);
  return {
    ok: true,
    data: {
      paths,
      activeCardsPath: paths.cardsPath,
      defaultLookupPriority: paths.cardDbPaths,
      files: {
        activeCards: await getDataFileStatus(paths.cardsPath),
        cards: await getDataFileStatus(paths.cardsPath),
        lflist: await getDataFileStatus(paths.lflistPath),
        strings: await getDataFileStatus(paths.stringsPath),
        prereleaseRelease: await getDataFileStatus(paths.prereleaseReleaseDbPath),
        prereleaseUpdate: await getDataFileStatus(paths.prereleaseUpdateDbPath),
        prereleaseStrings: await getDataFileStatus(paths.prereleaseStringsPath),
        prereleaseScriptsDir: await getDirectoryStatus(paths.prereleaseScriptsDir),
        engineScriptsDir: await getDirectoryStatus(paths.scriptsDir),
      },
      verification,
    },
  };
}

export async function resolveDefaultCardsDbPath(options = {}) {
  const paths = getYgoproDataPaths(options);
  const status = await getDataFileStatus(paths.cardsPath);
  return status.exists && status.size > 0 ? paths.cardsPath : null;
}

export function resolveCachedCardsDbPath(options = {}) {
  const paths = getYgoproDataPaths(options);
  return paths.cardsPath;
}

export async function readBanlistContext(options = {}) {
  const paths = getYgoproDataPaths(options);
  const banlists = await loadBanlists(paths.lflistPath);
  const selected = selectBanlist(banlists, readString(options.listName), options.listIndex);
  if (!selected) return { ok: false, code: 'BANLIST_NOT_FOUND', error: 'No matching banlist was found.' };
  let queryId = readPositiveInteger(options.id ?? options.cardId);
  let queryName = readString(options.cardName ?? options.name);
  if (!queryId && queryName) {
    const db = openCardsDatabase({ dbPaths: paths.cardDbPaths });
    try {
      const card = db.getByName(queryName);
      queryId = readPositiveInteger(card?.id);
      queryName = readString(card?.name) ?? queryName;
    } finally {
      db.close();
    }
  }
  const status = queryId ? getBanStatusById(queryId, selected, paths.lflistPath, queryName) : null;
  return {
    ok: true,
    data: {
      sourcePath: paths.lflistPath,
      listCount: banlists.length,
      currentList: summarizeBanlist(selected, paths.lflistPath),
      queriedCard: status,
    },
  };
}

export async function getBanStatusForCard(card, options = {}) {
  const id = readPositiveInteger(card?.id);
  if (!id) return null;
  const paths = getYgoproDataPaths(options);
  const banlists = await loadBanlists(paths.lflistPath).catch(() => []);
  if (banlists.length === 0) return null;
  const selected = selectBanlist(banlists, readString(options.listName), options.listIndex);
  return selected ? getBanStatusById(id, selected, paths.lflistPath, readString(card?.name)) : null;
}

export function getBanStatusForCardSync(card, options = {}) {
  const id = readPositiveInteger(card?.id);
  if (!id) return null;
  try {
    const paths = getYgoproDataPaths(options);
    const text = requireFsRead(paths.lflistPath);
    const banlists = parseLflist(text);
    if (banlists.length === 0) return null;
    const selected = selectBanlist(banlists, readString(options.listName), options.listIndex);
    return selected ? getBanStatusById(id, selected, paths.lflistPath, readString(card?.name)) : null;
  } catch {
    return null;
  }
}

export async function getCardScriptStatus(card, options = {}) {
  const id = readPositiveInteger(card?.id ?? card?.passcode ?? card);
  if (!id) return null;
  const paths = getYgoproDataPaths(options);
  let missing = null;
  for (const scriptsDir of paths.scriptDirs) {
    const status = await readCardScriptStatus(id, scriptsDir, readString(card?.name));
    if (status.readable) return status;
    missing = status;
  }
  return missing;
}

export function getCardScriptStatusSync(card, options = {}) {
  const id = readPositiveInteger(card?.id ?? card?.passcode ?? card);
  if (!id) return null;
  const paths = getYgoproDataPaths(options);
  let missing = null;
  for (const scriptsDir of paths.scriptDirs) {
    const status = readCardScriptStatusSync(id, scriptsDir, readString(card?.name));
    if (status.readable) return status;
    missing = status;
  }
  return missing;
}

export async function loadBanlists(lflistPath) {
  const text = await readFile(lflistPath, 'utf8');
  return parseLflist(text);
}

export function parseLflist(text) {
  /** @type {BanlistRecord[]} */
  const banlists = [];
  /** @type {BanlistRecord | null} */
  let current = null;
  let section = 'other';

  for (const rawLine of String(text).replace(/\r/g, '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      section = line.slice(1).trim().toLowerCase() || 'other';
      continue;
    }
    if (line.startsWith('!')) {
      current = {
        name: line.slice(1).trim(),
        hash: 0,
        entries: new Map(),
        sections: { forbidden: [], limited: [], semi_limited: [], other: [] },
      };
      banlists.push(current);
      section = 'other';
      continue;
    }
    if (!current) continue;
    const match = /^(\d+)\s+([0123])(?:\s|$)/.exec(line);
    if (!match) continue;
    const id = Number(match[1]);
    const quantity = Number(match[2]);
    current.entries.set(id, quantity);
    current.hash = hashBanlistEntry(current.hash, id, quantity);
    const normalizedSection = section in current.sections ? section : statusKeyForQuantity(quantity);
    current.sections[normalizedSection].push(id);
  }

  return banlists;
}

async function verifyUpdatedData(paths) {
  let cardsOk = false;
  let cardsError = null;
  let databaseCardCount = 0;
  let prereleaseReleaseCardCount = 0;
  let prereleaseUpdateCardCount = 0;
  try {
    const db = openCardsDatabase({ dbPaths: paths.cardDbPaths });
    try {
      cardsOk = true;
      databaseCardCount = (await readLayeredCardRuntimeIndex(paths)).length;
      prereleaseReleaseCardCount = (await readCardRuntimeIndex(paths.prereleaseReleaseDbPath)).length;
      prereleaseUpdateCardCount = (await readCardRuntimeIndex(paths.prereleaseUpdateDbPath)).length;
    } finally {
      db.close();
    }
  } catch (error) {
    cardsError = error instanceof Error ? error.message : String(error);
  }

  const banlists = await loadBanlists(paths.lflistPath).catch(() => []);
  const currentBanlist = selectBanlist(banlists);
  const banlistOk = Boolean(currentBanlist && currentBanlist.entries.size > 0);

  const scriptCoverage = await verifyDatabaseScriptCoverage(paths).catch((error) => ({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    requiredCardCount: 0,
    missingCount: null,
    missing: [],
  }));
  return {
    ok: cardsOk && banlistOk,
    cardsDatabaseReadable: cardsOk,
    cardsDatabaseError: cardsError,
    databaseCardCount,
    prereleaseReleaseCardCount,
    prereleaseUpdateCardCount,
    currentBanlist: currentBanlist ? summarizeBanlist(currentBanlist, paths.lflistPath) : null,
    onlineScripts: null,
    onlinePrerelease: null,
    databaseScriptCoverage: scriptCoverage,
    scriptCoverageBlocksUpdate: false,
    idMigrations: [],
    expectedChecks: {
      banlistReadable: banlistOk,
      allRequiredCardScriptsAvailable: scriptCoverage.ok,
      layeredDatabasesReadable: cardsOk,
    },
  };
}

function cardRequiresScript(card) {
  const type = Number(card?.type ?? 0);
  const TYPE_MONSTER = 0x1;
  const TYPE_SPELL = 0x2;
  const TYPE_TRAP = 0x4;
  const TYPE_NORMAL = 0x10;
  const TYPE_TOKEN = 0x4000;
  const TYPE_PENDULUM = 0x1000000;
  const TYPE_SKILL = 0x8000000;
  if ((type & TYPE_TOKEN) !== 0) return false;
  if ((type & (TYPE_SPELL | TYPE_TRAP | TYPE_SKILL)) !== 0) return true;
  return (type & TYPE_MONSTER) !== 0 && ((type & TYPE_NORMAL) === 0 || (type & TYPE_PENDULUM) !== 0);
}

async function verifyDatabaseScriptCoverage(paths) {
  const runtimeCards = await readLayeredCardRuntimeIndex(paths);
  const scriptFiles = await readLayeredScriptNames(paths);
  const requiredCards = runtimeCards.filter(cardRequiresScript);
  const missing = requiredCards
    .filter((card) => !scriptFiles.has(`c${card.id}.lua`)
      && !(card.alias > 0 && scriptFiles.has(`c${card.alias}.lua`)))
    .map((card) => ({ id: card.id, alias: card.alias, type: card.type }));
  return {
    ok: missing.length === 0,
    databaseCardCount: runtimeCards.length,
    requiredCardCount: requiredCards.length,
    availableCardScriptCount: scriptFiles.size,
    missingCount: missing.length,
    missing: missing.slice(0, 100),
  };
}

async function readLayeredScriptNames(paths) {
  const names = new Set();
  for (const scriptsDir of paths.scriptDirs) {
    for (const fileName of await readdir(scriptsDir).catch(() => [])) {
      if (/^c\d+\.lua$/.test(fileName)) names.add(fileName);
    }
  }
  return names;
}

async function getDataFileStatus(path) {
  try {
    const info = await stat(path);
    const bytes = await readFile(path);
    return {
      path,
      exists: true,
      size: info.size,
      sha256: sha256(bytes),
      updatedAt: info.mtime.toISOString(),
    };
  } catch {
    return {
      path,
      exists: false,
      size: 0,
      sha256: null,
      updatedAt: null,
    };
  }
}

async function getDirectoryStatus(path) {
  try {
    const info = await stat(path);
    return {
      path,
      exists: true,
      isDirectory: info.isDirectory(),
      updatedAt: info.mtime.toISOString(),
    };
  } catch {
    return {
      path,
      exists: false,
      isDirectory: false,
      updatedAt: null,
    };
  }
}

async function readCardScriptStatus(id, scriptsDir, fallbackName = null) {
  const path = resolve(scriptsDir, `c${id}.lua`);
  const base = {
    id,
    name: fallbackName ?? String(id),
    path,
    scriptsDir,
    requiredFile: `c${id}.lua`,
  };
  try {
    const text = await readFile(path, 'utf8');
    return formatScriptStatus(base, text);
  } catch (error) {
    return {
      ...base,
      available: false,
      readable: false,
      hasInitialEffect: false,
      sha256: null,
      bytes: 0,
      source: null,
      error: error instanceof Error ? error.message : String(error),
      note: '卡片资料文本存在不等于引擎脚本可用；缺少这个 Lua 文件时 ocgcore 不能执行该卡效果。',
    };
  }
}

function readCardScriptStatusSync(id, scriptsDir, fallbackName = null) {
  const path = resolve(scriptsDir, `c${id}.lua`);
  const base = {
    id,
    name: fallbackName ?? String(id),
    path,
    scriptsDir,
    requiredFile: `c${id}.lua`,
  };
  try {
    return formatScriptStatus(base, requireFsRead(path));
  } catch (error) {
    return {
      ...base,
      available: false,
      readable: false,
      hasInitialEffect: false,
      sha256: null,
      bytes: 0,
      source: null,
      error: error instanceof Error ? error.message : String(error),
      note: '卡片资料文本存在不等于引擎脚本可用；缺少这个 Lua 文件时 ocgcore 不能执行该卡效果。',
    };
  }
}

function formatScriptStatus(base, text) {
  const hasInitialEffect = new RegExp(`(?:function\\s+c${base.id}\\.initial_effect|function\\s+s\\.initial_effect|c${base.id}\\s*=\\s*\\{\\}|local\\s+s\\s*,\\s*id(?:\\s*,\\s*\\w+)*\\s*=\\s*GetID\\(\\))`).test(text);
  return {
    ...base,
    available: hasInitialEffect,
    readable: true,
    hasInitialEffect,
    sha256: sha256(Buffer.from(text, 'utf8')),
    bytes: Buffer.byteLength(text, 'utf8'),
    source: 'engine-scripts-dir',
    error: null,
    note: hasInitialEffect ? null : '脚本文件存在但没有识别到 initial_effect 入口，不能视为可执行卡片实现。',
  };
}

function summarizeBanlist(banlist, sourcePath) {
  return {
    name: banlist.name,
    hash: banlist.hash >>> 0,
    sourcePath,
    counts: {
      forbidden: countQuantity(banlist, 0),
      limited: countQuantity(banlist, 1),
      semiLimited: countQuantity(banlist, 2),
      listedUnlimited: countQuantity(banlist, 3),
      totalListed: banlist.entries.size,
    },
  };
}

function selectBanlist(banlists, listName, listIndex) {
  if (listName) {
    const name = normalizeBanlistName(listName);
    return banlists.find(banlist => normalizeBanlistName(banlist.name) === name) ?? null;
  }
  if (listIndex != null) return banlists[Number(listIndex)] ?? null;
  const ocg = banlists
    .map(list => {
      const date = /^(?:ocg )?(20\d{2})[.\/-](\d{1,2})(?:[.\/-](\d{1,2}))?(?: ocg)?$/.exec(normalizeBanlistName(list.name));
      return { list, date: date ? Number(date[1]) * 10000 + Number(date[2]) * 100 + Number(date[3] ?? 0) : 0 };
    })
    .sort((a, b) => b.date - a.date);
  return ocg[0]?.list ?? banlists[0] ?? null;
}

function getBanStatusById(id, banlist, sourcePath, fallbackName = null) {
  const quantity = banlist.entries.get(id) ?? 3;
  return {
    id,
    name: fallbackName ?? String(id),
    quantity,
    status: statusKeyForQuantity(quantity),
    statusText: statusTextForQuantity(quantity),
    listName: banlist.name,
    listHash: banlist.hash >>> 0,
    sourcePath,
  };
}

function statusKeyForQuantity(quantity) {
  if (quantity <= 0) return 'forbidden';
  if (quantity === 1) return 'limited';
  if (quantity === 2) return 'semi_limited';
  return 'unlimited';
}

function statusTextForQuantity(quantity) {
  if (quantity <= 0) return '禁止卡';
  if (quantity === 1) return '限制1张';
  if (quantity === 2) return '限制2张';
  return '无限制';
}

function countQuantity(banlist, quantity) {
  let count = 0;
  for (const value of banlist.entries.values()) {
    if (value === quantity) count += 1;
  }
  return count;
}

function hashBanlistEntry(hash, id, quantity) {
  let next = hash >>> 0;
  next = ((next << 5) - next + id) >>> 0;
  next = ((next << 5) - next + quantity) >>> 0;
  return next >>> 0;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readPositiveInteger(value) {
  const number = Math.trunc(Number(value));
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function readString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function requireFsRead(path) {
  const fs = /** @type {typeof import('node:fs')} */ (
    require('node:fs')
  );
  return fs.readFileSync(path, 'utf8');
}
