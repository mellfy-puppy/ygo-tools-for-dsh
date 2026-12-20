import { withSessionOperation } from './session.mjs';
import { randomUUID } from 'node:crypto';
import { createYgoBackend } from './factory.mjs';
import {
  getPublicToolInputSchema,
  PUBLIC_TOOL_DESCRIPTIONS,
  PUBLIC_TOOL_NAMES,
  validatePublicToolInput,
} from './tool-schemas.mjs';

export const HOST_CONTROL_TOOL_NAMES = Object.freeze([
  'manageEngineSession',
]);

export function createModelToolHost(config = {}, hostOptions = {}) {
  const backend = createYgoBackend(config);
  const sessions = new Map();
  let shuttingDown = false;

  function createSession(sessionId = randomUUID(), initial = {}) {
    const id = normalizeSessionId(sessionId);
    if (sessions.has(id)) throw new Error(`YGO model-tool session already exists: ${id}`);
    const session = backend.createSession(initial);
    sessions.set(id, session);
    return { sessionId: id, session };
  }

  function ensureSession(sessionId = 'default') {
    const id = normalizeSessionId(sessionId);
    return sessions.get(id) ?? createSession(id).session;
  }

  async function execute(call, options = {}) {
    const normalized = normalizeToolCall(call);
    if (!normalized.name) {
      return { ok: false, code: 'INVALID_TOOL_CALL', error: 'Tool call requires a name.' };
    }
    if (normalized.inputError) {
      return {
        ok: false,
        code: 'INVALID_TOOL_ARGUMENTS',
        error: normalized.inputError,
        toolCallId: normalized.id,
        name: normalized.name,
      };
    }
    if (!PUBLIC_TOOL_NAMES.includes(normalized.name)) {
      return {
        ok: false,
        code: 'UNKNOWN_TOOL',
        error: `Unknown YGO model tool: ${normalized.name}`,
        toolCallId: normalized.id,
        name: normalized.name,
        availableTools: PUBLIC_TOOL_NAMES.slice(),
      };
    }
    const validation = validatePublicToolInput(normalized.name, normalized.input);
    if (!validation.ok) {
      return {
        ok: false,
        code: 'INVALID_TOOL_INPUT',
        error: `Invalid input for ${normalized.name}. ${validation.errors.map((entry) => `${entry.path}: ${entry.message}`).join(' ')}`,
        toolCallId: normalized.id,
        name: normalized.name,
        result: { ok: false, code: 'INVALID_TOOL_INPUT', data: { errors: validation.errors } },
      };
    }
    let sessionId;
    try {
      sessionId = normalizeSessionId(options.sessionId ?? normalized.sessionId ?? 'default');
    } catch (error) {
      return {
        ok: false,
        code: 'INVALID_SESSION_ID',
        error: error instanceof Error ? error.message : String(error),
        toolCallId: normalized.id,
        name: normalized.name,
      };
    }
    if (HOST_CONTROL_TOOL_NAMES.includes(normalized.name)) {
      const result = await executeHostControl(sessionId, normalized.input);
      return {
        ok: result?.ok !== false,
        sessionId,
        toolCallId: normalized.id,
        name: normalized.name,
        result,
      };
    }
    if (shuttingDown) return { ok: false, code: 'HOST_SHUTTING_DOWN', error: 'The engine host is shutting down.' };
    const session = ensureSession(sessionId);
    const result = await executePublicTool(normalized.name, session, normalized.input);
    return {
      ok: result?.ok !== false,
      sessionId,
      toolCallId: normalized.id,
      name: normalized.name,
      result,
    };
  }

  async function executeHostControl(sessionId, input) {
    const action = input.action;
    if (action === 'status') {
      const session = sessions.get(sessionId) ?? null;
      return {
        ok: true,
        data: {
          sessionId,
          exists: Boolean(session),
          sessionCount: sessions.size,
          ...summarizeEngineSession(session),
        },
      };
    }
    if (input.confirm !== true) {
      return { ok: false, code: 'EXPLICIT_CONFIRMATION_REQUIRED', error: `${action} requires confirm:true.` };
    }
    if (action === 'clear') {
      const session = sessions.get(sessionId) ?? null;
      await deleteSession(sessionId);
      return {
        ok: true,
        data: { action: 'clear-session', sessionId, existed: Boolean(session), remainingSessionCount: sessions.size },
      };
    }
    shuttingDown = true;
    const clearedSessionCount = sessions.size;
    await clearSessions();
    const result = { ok: true, data: { action: 'shutdown-host', clearedSessionCount } };
    if (typeof hostOptions.onShutdown === 'function') setImmediate(() => hostOptions.onShutdown(result));
    return result;
  }

  async function executePublicTool(name, session, input) {
    const context = { session, config: backend.config };
    const action = input.action;
    const payload = withoutKeys(input, 'action');
    const executeBackend = (toolName, toolInput = payload) => backend.executeTool(toolName, context, toolInput);

    switch (name) {
      case 'queryCards':
        return executeBackend(action === 'get' ? 'getCardEffect' : 'searchCards');
      case 'manageCardDataSources':
        return executeBackend(action === 'inspect' ? 'inspectCardDataSources' : 'refreshCardDataSources');
      case 'manageYgoPro2':
        return executeBackend({
          discover: 'discoverYgoPro2',
          host: 'hostYgoPro2Match',
          wait: 'waitYgoPro2Event',
          chat: 'sendYgoPro2Chat',
          close: 'closeYgoPro2Match',
        }[action] ?? 'getYgoPro2BridgeStatus');
      case 'getBanlistContext':
      case 'executeAction':
      case 'simulateActions':
        return executeBackend(name, input);
      case 'manageSessionDeck':
        return executeBackend({
          set: 'setSessionDeck',
          get: 'getSessionDeck',
          check: 'checkDeckCards',
          edit: 'editSessionDeck',
          export: 'exportSessionDeck',
        }[action]);
      case 'resetGame':
        return executeBackend('resetGame', input);
      case 'observeDuel':
        return executeBackend(action === 'state' ? 'getCurrentState' : 'listActions');
      case 'manageCheckpoint':
        return executeBackend({
          save: 'saveCheckpoint',
          restore: 'restoreCheckpoint',
          list: 'listCheckpoints',
          delete: 'deleteCheckpoint',
        }[action]);
      case 'analyzeReplay': {
        if (action === 'context') return executeBackend('buildRouteContext');
        const parsed = await executeBackend('parseYrpRoute');
        if (parsed?.ok === false || action === 'parse') {
          if (parsed?.ok) rememberParsedReplay(session, parsed.data);
          return parsed;
        }
        rememberParsedReplay(session, parsed.data);
        const contextResult = await executeBackend('buildRouteContext', asRecord(parsed.data));
        if (contextResult?.ok === false) return contextResult;
        return { ok: true, data: { parsed: parsed.data, context: contextResult.data } };
      }
      case 'analyzeCombo':
        return executeBackend(action === 'parse' ? 'parseComboArtifact' : 'buildComboAdaptationContext');
      case 'learnDeck': {
        if (action === 'learn') {
          const parsed = input.file || input.yrpBase64
            ? await executeBackend('parseYrpRoute', {
              ...(input.file ? { file: input.file } : {}),
              ...(input.yrpBase64 ? { yrpBase64: input.yrpBase64 } : {}),
              ...(input.fileName ? { fileName: input.fileName } : {}),
            })
            : { ok: true, data: session.metadata.lastParsedYrpRoute };
          if (parsed?.ok === false) return parsed;
          if (!parsed.data) return { ok: false, code: 'DECK_LEARNING_REPLAY_REQUIRED', error: 'Provide file/yrpBase64 or first call analyzeReplay in this session.' };
          rememberParsedReplay(session, parsed.data);
          return executeBackend('learnDeckSkill', {
            action: 'learn',
            route: parsed.data,
            ...(input.deck ? { deck: input.deck } : {}),
            ...(input.skillName ? { skillName: input.skillName } : {}),
            ...(input.deckName ? { deckName: input.deckName } : {}),
            ...(input.description ? { description: input.description } : {}),
            ...(input.strategyNotes !== undefined ? { strategyNotes: input.strategyNotes } : {}),
            ...(input.overwrite !== undefined ? { overwrite: input.overwrite } : {}),
            ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
            source: input.fileName ?? input.file ?? parsed.data.source?.fileName ?? parsed.data.fileName ?? 'provided replay',
          });
        }
        return executeBackend('learnDeckSkill', {
          action,
          ...(input.deck ? { deck: input.deck } : {}),
          ...(input.skillName ? { skillName: input.skillName } : {}),
          ...(input.confirm !== undefined ? { confirm: input.confirm } : {}),
          ...(input.matchingOnly !== undefined ? { matchingOnly: input.matchingOnly } : {}),
        });
      }
      case 'saveArtifact':
        return executeBackend(action === 'replay' ? 'saveReplayYrp' : 'saveRouteFile');
      default:
        return { ok: false, code: 'UNKNOWN_TOOL', error: `Unknown YGO model tool: ${name}` };
    }
  }

  const listToolSchemas = () => PUBLIC_TOOL_NAMES.map((name) => ({
      name,
      description: PUBLIC_TOOL_DESCRIPTIONS[name],
      input_schema: getPublicToolInputSchema(name),
    }));

  async function deleteSession(sessionId) {
    const id = normalizeSessionId(sessionId);
    const session = sessions.get(id);
    if (!session) return false;
    session.closing = true;
    return session.closePromise ??= withSessionOperation(session, async () => {
      await disposeSession(session);
      return sessions.delete(id);
    });
  }

  async function clearSessions() {
    await Promise.all([...sessions.keys()].map(deleteSession));
  }

  return {
    backend,
    sessions,
    createSession,
    ensureSession,
    getSession: (sessionId = 'default') => sessions.get(normalizeSessionId(sessionId)) ?? null,
    listSessions: () => [...sessions.keys()],
    hasSession: (sessionId) => sessions.has(normalizeSessionId(sessionId)),
    deleteSession,
    clearSessions,
    listTools: () => listToolSchemas(),
    execute,
  };
}

function withoutKeys(value, ...keys) {
  const output = { ...asRecord(value) };
  for (const key of keys) delete output[key];
  return output;
}

function rememberParsedReplay(session, parsed) {
  if (!session || typeof session.mergeMetadata !== 'function') return;
  session.mergeMetadata({
    lastParsedYrpRoute: parsed,
    lastParsedYrpRouteUpdatedAt: new Date().toISOString(),
  });
}

function summarizeEngineSession(session) {
  if (!session) {
    return { hasRunner: false, loadedDeckName: null, checkpointCount: 0, messageCount: 0 };
  }
  const metadata = asRecord(session.metadata);
  return {
    hasRunner: Boolean(session.runner),
    duelBackend: readString(session.runner?.duelBackend) ?? null,
    roomId: session.runner?.getRoomInfo?.()?.roomId ?? null,
    ygoPro2Bridge: typeof asRecord(session.runner).getBridgeStatus === 'function'
      ? asRecord(session.runner).getBridgeStatus()
      : null,
    loadedDeckName: readString(metadata.currentDeckName),
    checkpointCount: Array.isArray(metadata.exploreCheckpoints) ? metadata.exploreCheckpoints.length : 0,
    messageCount: Array.isArray(session.messages) ? session.messages.length : 0,
  };
}

async function disposeSession(session) {
  const runner = session.runner;
  if (runner?.dispose) await runner.dispose();
  else if (runner?.destroyDuel) await runner.destroyDuel();
  else await runner?.duel?.endDuel?.();
  session.runner = null;
}

export function normalizeToolCall(call) {
  const record = asRecord(call);
  const name = readString(record.name);
  const rawInput = record.input ?? record.arguments ?? {};
  const parsed = parseArguments(rawInput);
  return {
    id: readString(record.id) ?? readString(record.tool_call_id),
    sessionId: readString(record.sessionId) ?? readString(record.session_id),
    name,
    input: parsed.value,
    inputError: parsed.error,
  };
}

function parseArguments(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return { value, error: null };
  if (typeof value !== 'string' || !value.trim()) return { value: {}, error: null };
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { value: parsed, error: null }
      : { value: {}, error: 'Tool arguments JSON must decode to an object.' };
  } catch {
    return { value: {}, error: 'Tool arguments must be a JSON object or an object value.' };
  }
}

function normalizeSessionId(value) {
  const id = readString(value);
  if (!id) throw new Error('YGO model-tool session id must be a non-empty string.');
  return id;
}

function readString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
