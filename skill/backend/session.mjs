import { deckFingerprint } from './deck-learning.mjs';

export function createPortableSession(initial = {}) {
  return {
    metadata: { ...(initial.metadata || {}) },
    messages: Array.isArray(initial.messages) ? initial.messages.slice() : [],
    runner: initial.runner || null,
    duelEvidence: { generation: 0, branch: 0, resourceVersion: null, deckId: null, committed: 0, simulated: 0, cards: [] },
    appendMessage(role, content, metadata = {}) {
      this.messages.push({ role, content, metadata, createdAt: new Date().toISOString() });
    },
    mergeMetadata(next = {}) {
      this.metadata = { ...this.metadata, ...next };
      return this.metadata;
    },
    getModelContext() {
      return this.messages.map(({ role, content }) => ({ role, content }));
    },
  };
}

export function beginDuelGeneration(session, runner) {
  if (!session?.duelEvidence) return;
  const deck = runner?.playerDeck;
  session.duelEvidence = {
    generation: session.duelEvidence.generation + 1,
    branch: 0,
    resourceVersion: runner?.resourceVersion ?? null,
    deckId: deck ? deckFingerprint(deck) : null,
    committed: 0,
    simulated: 0,
    cards: [],
  };
}

export function recordDuelAdvance(session, result, simulated = false) {
  if (result?.ok !== true || !session?.duelEvidence) return;
  const evidence = session.duelEvidence;
  if (simulated) {
    if (result.data?.restored === true) evidence.simulated += result.data.simulatedActions ?? 0;
    return;
  }
  evidence.committed += 1;
  for (const card of result.data?.executedAction?.cards ?? []) {
    if (!evidence.cards.some(entry => entry.id === card.id && entry.source === card.source)) evidence.cards.push(card);
  }
}

const sessionQueues = new WeakMap();

export function withSessionOperation(session, operation) {
  const task = (sessionQueues.get(session) ?? Promise.resolve()).then(operation);
  const tail = task.catch(() => {});
  sessionQueues.set(session, tail);
  return task.finally(() => {
    if (sessionQueues.get(session) === tail) sessionQueues.delete(session);
  });
}
