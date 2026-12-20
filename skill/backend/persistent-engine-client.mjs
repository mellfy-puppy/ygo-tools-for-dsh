import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ENGINE_HOST,
  DEFAULT_ENGINE_PORT,
  ENGINE_HOST_PROTOCOL,
} from './persistent-engine-server.mjs';

const SERVER_ENTRY = fileURLToPath(new URL('./persistent-engine-server.mjs', import.meta.url));
const MAX_STARTUP_LOG_BYTES = 128 * 1024;
const STARTUP_LOG_TAIL_CHARS = 1500;

export function createPersistentEngineClient(options = {}) {
  const hostname = readString(options.hostname ?? process.env.YGO_ENGINE_HOST) ?? DEFAULT_ENGINE_HOST;
  const port = normalizePort(options.port ?? process.env.YGO_ENGINE_HOST_PORT ?? DEFAULT_ENGINE_PORT);
  const baseUrl = `http://${hostname}:${port}`;
  const autoStart = options.autoStart !== false;
  const startupTimeoutMs = normalizeTimeout(options.startupTimeoutMs, 15000);
  let starting = null;
  let activeWaiters = 0;
  let cancelStartupIfIdle = null;

  async function health(requestOptions = {}) {
    try {
      const result = await requestJson(`${baseUrl}/health`, {
        signal: requestOptions.signal,
        timeoutMs: normalizeTimeout(requestOptions.timeoutMs, 1500),
      });
      if (result.protocol !== ENGINE_HOST_PROTOCOL) {
        return { ok: false, code: 'ENGINE_HOST_PROTOCOL_MISMATCH', error: `Port ${port} is occupied by an incompatible service.` };
      }
      return result;
    } catch (error) {
      // A caller cancellation is not evidence that the host is unavailable.
      requestOptions.signal?.throwIfAborted();
      return { ok: false, code: 'ENGINE_HOST_UNAVAILABLE', error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function ensureStarted(requestOptions = {}) {
    const { signal } = requestOptions;
    signal?.throwIfAborted();
    const current = await health({ signal });
    if (current.ok) return current;
    if (current.code === 'ENGINE_HOST_PROTOCOL_MISMATCH' || !autoStart) throw new Error(current.error);
    signal?.throwIfAborted();

    if (!starting) {
      const startupAbort = new AbortController();
      cancelStartupIfIdle = () => {
        if (activeWaiters === 0) startupAbort.abort(new DOMException('Startup cancelled.', 'AbortError'));
      };
      const startupPromise = runStartup({
        hostname,
        port,
        startupTimeoutMs,
        env: { ...process.env, ...asRecord(options.serverEnv) },
        logPath: resolveStartupLogPath(options),
        startupSignal: startupAbort.signal,
        hasWaiters: () => activeWaiters > 0,
        health,
      }).finally(() => {
        starting = null;
        cancelStartupIfIdle = null;
      });
      startupPromise.catch(() => {});
      starting = startupPromise;
    }

    // Hold the lock across spawn + readiness polling while any waiter remains.
    // Cancelling this wait must never kill the detached host or stop another waiter.
    activeWaiters += 1;
    try {
      return await waitWithSignal(starting, signal);
    } finally {
      activeWaiters -= 1;
      cancelStartupIfIdle?.();
    }
  }

  async function execute(call, executeOptions = {}) {
    const timeoutMs = normalizeTimeout(executeOptions.timeoutMs, 120000);
    const scope = abortScope(executeOptions.signal, timeoutMs);
    try {
      await ensureStarted({ signal: scope.signal });
      return await requestJson(`${baseUrl}/execute`, {
        method: 'POST',
        body: { call, sessionId: executeOptions.sessionId ?? 'default' },
        signal: scope.signal,
        timeoutMs,
      });
    } finally {
      scope.dispose();
    }
  }

  async function listTools(requestOptions = {}) {
    await ensureStarted(requestOptions);
    const result = await requestJson(`${baseUrl}/tools`, { timeoutMs: 5000, signal: requestOptions.signal });
    return result.tools;
  }

  return { hostname, port, baseUrl, health, ensureStarted, execute, listTools };
}

function resolveStartupLogPath(options) {
  const explicit = readString(options.startupLogPath);
  if (explicit) return explicit;
  const cacheDir = readString(options.serverEnv?.YGO_CACHE_DIR ?? process.env.YGO_CACHE_DIR);
  return cacheDir ? join(cacheDir, 'engine-host-startup.log') : null;
}

function openStartupLogFd(logPath) {
  if (!logPath) return null;
  try {
    mkdirSync(join(logPath, '..'), { recursive: true });
    let flags = 'a';
    try {
      if (statSync(logPath).size >= MAX_STARTUP_LOG_BYTES) flags = 'w';
    } catch {}
    return openSync(logPath, flags);
  } catch {
    return null;
  }
}

function closeFdQuietly(fd) {
  if (typeof fd !== 'number') return;
  try { closeSync(fd); } catch {}
}

function formatStartupLogTail(logPath) {
  if (!logPath) return '';
  try {
    const raw = readFileSync(logPath, 'utf8').trim();
    if (!raw) return ` (log: ${logPath})`;
    const tail = raw.length > STARTUP_LOG_TAIL_CHARS ? `...${raw.slice(-STARTUP_LOG_TAIL_CHARS)}` : raw;
    return ` (log: ${logPath})\n${tail}`;
  } catch {
    return ` (log: ${logPath})`;
  }
}

async function runStartup({ hostname, port, startupTimeoutMs, env, logPath, startupSignal, hasWaiters, health }) {
  const pollAbort = new AbortController();
  const onStartupAbort = () => pollAbort.abort(startupSignal.reason);
  startupSignal.addEventListener('abort', onStartupAbort, { once: true });
  let exited = null;
  const handle = await startDetachedHost({
    hostname,
    port,
    env,
    logPath,
    onExit(info) {
      exited = info;
      pollAbort.abort(new Error('Persistent engine host exited before ready.'));
    },
  });
  try {
    if (!hasWaiters() || startupSignal.aborted) return null;
    const deadline = Date.now() + startupTimeoutMs;
    let last;
    while (Date.now() < deadline && hasWaiters() && !exited && !startupSignal.aborted) {
      try {
        last = await health({
          signal: pollAbort.signal,
          timeoutMs: Math.min(1500, Math.max(1, deadline - Date.now())),
        });
      } catch (error) {
        if (exited || startupSignal.aborted || !hasWaiters()) break;
        throw error;
      }
      if (last.ok) return last;
      if (last.code === 'ENGINE_HOST_PROTOCOL_MISMATCH') throw new Error(last.error);
      const step = Math.min(75, Math.max(0, deadline - Date.now()));
      if (step > 0) {
        try {
          await delay(step, pollAbort.signal);
        } catch (error) {
          if (exited || startupSignal.aborted || !hasWaiters()) break;
          throw error;
        }
      }
    }
    if (!hasWaiters() || startupSignal.aborted) return null;
    if (exited) {
      throw new Error(
        `Persistent engine host exited before ready (code=${exited.code ?? 'null'}, signal=${exited.signal ?? 'null'}).${formatStartupLogTail(logPath)}`,
      );
    }
    throw new Error(
      `Persistent engine host did not become ready within ${startupTimeoutMs} ms: ${last?.error ?? 'unknown error'}${formatStartupLogTail(logPath)}`,
    );
  } finally {
    handle.stopExitTracking();
    startupSignal.removeEventListener('abort', onStartupAbort);
  }
}

function startDetachedHost(options) {
  return new Promise((resolve, reject) => {
    const logFd = openStartupLogFd(options.logPath);
    try {
      const child = spawn(process.execPath, [SERVER_ENTRY, '--host', options.hostname, '--port', String(options.port)], {
        detached: true,
        env: options.env,
        stdio: typeof logFd === 'number' ? ['ignore', logFd, logFd] : 'ignore',
        windowsHide: true,
      });
      closeFdQuietly(logFd);
      const onExitListener = (code, signal) => options.onExit?.({ code, signal });
      const stopExitTracking = () => child.off?.('exit', onExitListener);
      const onError = (error) => {
        child.off('spawn', onSpawn);
        reject(error);
      };
      const onSpawn = () => {
        child.off('error', onError);
        child.once?.('exit', onExitListener);
        child.unref();
        resolve({ stopExitTracking });
      };
      child.once('error', onError);
      child.once('spawn', onSpawn);
    } catch (error) {
      closeFdQuietly(logFd);
      reject(error);
    }
  });
}

async function requestJson(url, options = {}) {
  const scope = abortScope(options.signal, normalizeTimeout(options.timeoutMs, 5000));
  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: scope.signal,
    });
    const text = await response.text();
    let value;
    try {
      value = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`Persistent engine host returned invalid JSON with HTTP ${response.status}.`);
    }
    if (!response.ok) throw new Error(value.error ?? `Persistent engine host returned HTTP ${response.status}.`);
    return value;
  } finally {
    scope.dispose();
  }
}

function normalizePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid persistent engine host port: ${value}`);
  return port;
}

function normalizeTimeout(value, fallback) {
  const timeout = Number(value);
  return Number.isFinite(timeout) && timeout > 0 ? Math.max(1, Math.trunc(timeout)) : fallback;
}

function abortScope(source, timeoutMs) {
  source?.throwIfAborted();
  const controller = new AbortController();
  const onAbort = () => controller.abort(source.reason);
  source?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Persistent engine request timed out after ${timeoutMs} ms.`, 'TimeoutError'));
  }, timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      source?.removeEventListener('abort', onAbort);
    },
  };
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

function delay(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function readString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
