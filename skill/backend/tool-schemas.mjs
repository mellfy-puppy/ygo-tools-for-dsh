const cardId = { type: 'integer', minimum: 1, description: 'YGO card passcode.' };
const cardIdArray = { type: 'array', items: cardId };
const cardQuery = {
  anyOf: [
    cardId,
    { type: 'string', minLength: 1, description: 'Card name or numeric passcode string.' },
    {
      type: 'object',
      properties: {
        id: cardId,
        cardId,
        passcode: cardId,
        name: { type: 'string', minLength: 1 },
        cardName: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  ],
};
const cardQueryArray = { type: 'array', minItems: 1, items: cardQuery };
const deck = {
  type: 'object',
  properties: { main: cardIdArray, extra: cardIdArray, side: cardIdArray },
  required: ['main'],
  additionalProperties: false,
};
const emptyObject = { type: 'object', properties: {}, additionalProperties: false };

export const TOOL_DESCRIPTIONS = Object.freeze({
  getCardEffect: 'Look up one card by name or passcode and return verified text and metadata from the configured database.',
  searchCards: 'Search verified card names, effect text, and optional card types in the configured database.',
  inspectCardDataSources: 'Inspect installed formal and prerelease databases, scripts, and banlists without downloading.',
  discoverYgoPro2: 'Discover local YGOPro2 installations, WindBot profiles, and verified bridge launch components without starting a process or claiming a live connection.',
  getYgoPro2BridgeStatus: 'Inspect whether this session is connected to a real AI.Server duel with a WindBot opponent.',
  hostYgoPro2Match: 'Open a local YGOPro2 room on IP:port where a human client joins and plays against the model.',
  waitYgoPro2Event: 'Wait in a hosted match until the model must decide, the opponent chats, the duel ends, or waitMs elapses.',
  sendYgoPro2Chat: 'Send an in-game chat message from the model to the hosted YGOPro2 room.',
  closeYgoPro2Match: 'Close the hosted YGOPro2 room and stop its AI.Server and WindBot processes.',
  refreshCardDataSources: 'Fetch official online indexes and add only locally absent card records, scripts and data; never download complete databases or packages.',
  getBanlistContext: 'Return parsed banlist context and optionally resolve one card status.',
  setSessionDeck: 'Load YDK text or a structured deck into the current in-memory session.',
  getSessionDeck: 'Return the complete deck currently loaded in the in-memory session.',
  checkDeckCards: 'Verify whether named cards or passcodes occur in the loaded deck and return copy counts.',
  editSessionDeck: 'Add, remove, set, or clear cards in one section of the loaded in-memory deck.',
  exportSessionDeck: 'Return the loaded deck as YDK text in memory; disk writes require explicit authorization.',
  setFixedOpening: 'Set or clear the exact fixed opening cards used by later resetGame calls.',
  resetGame: 'Create or reset the live duel runner with the loaded deck and exact fixed opening.',
  getCurrentState: 'Return the verified current duel state from the live runner.',
  listActions: 'Return a compact bounded page of current legal actions, optionally filtered by category, with factorized-selection constraints when a full combination set would be too large.',
  executeAction: 'Execute one current legal action and return the updated state plus next legal actions so another state/action fetch is normally unnecessary.',
  simulateActions: 'Simulate a short legal action sequence and restore the original live state afterward.',
  saveCheckpoint: 'Save the current live runner state as an in-memory checkpoint.',
  restoreCheckpoint: 'Restore an in-memory checkpoint by id, name, or latest checkpoint.',
  listCheckpoints: 'List in-memory checkpoint summaries for the current session.',
  deleteCheckpoint: 'Delete one or all in-memory checkpoints for the current session.',
  parseYrpRoute: 'Parse uploaded base64 replay bytes or a caller-provided replay file into verified route context.',
  buildRouteContext: 'Build model-readable route context from parsed replay data or the session fallback.',
  parseComboArtifact: 'Normalize an old combo archive, structured action list, code-produced JSON, or text route into portable semantic evidence.',
  buildComboAdaptationContext: 'Compare a normalized old combo with the currently loaded deck and produce engine-safe adaptation context.',
  learnDeckSkill: 'Extract semantic operations from a verified replay and persist or manage a deck-bound Markdown skill.',
  saveReplayYrp: 'Save embedded response history or an authoritative raw AI.Server replay; a running real duel can be surrendered and exported atomically.',
  saveRouteFile: 'Save a verified route report after explicit user authorization.',
  getEngineSessionStatus: 'Inspect whether the persistent engine host still owns the current session, runner, deck, and checkpoints.',
  clearEngineSession: 'Explicitly destroy and clear only the current persistent engine session.',
  shutdownEngineHost: 'Explicitly destroy every engine session and stop the persistent local engine host process.',
});

export const TOOL_INPUT_SCHEMAS = Object.freeze({
  getCardEffect: {
    type: 'object',
    properties: {
      cardName: { type: 'string', minLength: 1 }, name: { type: 'string', minLength: 1 },
      id: cardId, cardId, passcode: cardId,
    },
    anyOf: [
      { required: ['cardName'] }, { required: ['name'] }, { required: ['id'] },
      { required: ['cardId'] }, { required: ['passcode'] },
    ],
    additionalProperties: false,
  },
  searchCards: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, description: 'Case-insensitive card name or effect substring.' },
      mode: { type: 'string', enum: ['all', 'name', 'text'], default: 'all', description: 'Search both names and text, names only, or effect text only.' },
      type: { type: 'string', minLength: 1, description: 'Optional card type/race/attribute filter token.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Maximum matching cards to return.' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  inspectCardDataSources: emptyObject,
  discoverYgoPro2: {
    type: 'object',
    properties: {
      root: { type: 'string', minLength: 1 },
      roots: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 32 },
      searchRoots: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 32 },
      externalPolicyRoot: { type: 'string', minLength: 1 },
      externalPolicyRoots: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 32 },
      scan: { type: 'boolean', default: true },
      standardLocations: { type: 'boolean', default: true, description: 'Also check operating-system standard YGOPro2 locations.' },
      maxDepth: { type: 'integer', minimum: 0, maximum: 6, default: 2 },
      maxDirectories: { type: 'integer', minimum: 50, maximum: 10000, default: 1200 },
      maxInstallations: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    },
    additionalProperties: false,
  },
  getYgoPro2BridgeStatus: emptyObject,
  hostYgoPro2Match: {
    type: 'object',
    properties: {
      port: { type: 'integer', minimum: 1, maximum: 65535, default: 7911, description: 'Port the human YGOPro2 client connects to.' },
      bindAddress: { type: 'string', enum: ['127.0.0.1', '0.0.0.0'], default: '127.0.0.1', description: 'Use 0.0.0.0 only when the user wants other LAN machines to join.' },
      botName: { type: 'string', minLength: 1, maxLength: 20 },
      modelTurnOrder: { type: 'string', enum: ['first', 'second'], description: 'Choice the model makes if it wins rock-paper-scissors; omit to let WindBot choose.' },
      deck,
      launchClient: { type: 'boolean', default: true, description: 'Open the local YGOPro2 client and join the room automatically.' },
      ygoPro2Root: { type: 'string', minLength: 1 },
      externalPolicyRoot: { type: 'string', minLength: 1 },
      startupTimeoutMs: { type: 'integer', minimum: 1000, maximum: 120000 },
    },
    additionalProperties: false,
  },
  waitYgoPro2Event: {
    type: 'object',
    properties: {
      waitMs: { type: 'integer', minimum: 1000, maximum: 280000, default: 120000 },
      graveyardLimit: { type: 'integer', minimum: 1 },
    },
    additionalProperties: false,
  },
  sendYgoPro2Chat: {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1, maxLength: 2000 } },
    required: ['text'],
    additionalProperties: false,
  },
  closeYgoPro2Match: emptyObject,
  refreshCardDataSources: {
    type: 'object',
    properties: {
      allowNetworkUpdate: { type: 'boolean', description: 'Must be true after explicit user authorization.' },
      force: { type: 'boolean', description: 'Compatibility field; refresh always adds missing resources only.' }, progress: { type: 'boolean' },
      timeoutMs: { type: 'integer', minimum: 1000, maximum: 600000 },
      retryCount: { type: 'integer', minimum: 0, maximum: 5 },
    },
    required: ['allowNetworkUpdate'],
    additionalProperties: false,
  },
  getBanlistContext: {
    type: 'object',
    properties: {
      listName: { type: 'string', minLength: 1, description: 'Optional banlist title (for example "2026.10").' },
      listIndex: { type: 'integer', minimum: 0, description: '0-based banlist index in lflist.conf.' },
      cardName: { type: 'string', minLength: 1, description: 'Optional card name to check on the banlist.' },
      name: { type: 'string', minLength: 1, description: 'Alias of cardName.' },
      id: cardId, cardId, passcode: cardId,
    },
    additionalProperties: false,
  },
  setSessionDeck: {
    type: 'object',
    properties: {
      ydk: { type: 'string', minLength: 1, description: 'Full YDK text copied verbatim.' },
      deckText: { type: 'string', minLength: 1, description: 'Alias of ydk.' },
      deck,
      name: { type: 'string', minLength: 1, description: 'Optional deck display name.' },
      fileName: { type: 'string', minLength: 1 },
      deckName: { type: 'string', minLength: 1 },
    },
    anyOf: [{ required: ['ydk'] }, { required: ['deckText'] }, { required: ['deck'] }],
    additionalProperties: false,
  },
  getSessionDeck: emptyObject,
  checkDeckCards: {
    type: 'object',
    properties: {
      cards: cardQueryArray,
      cardNames: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      names: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      ids: { ...cardIdArray, minItems: 1 }, cardIds: { ...cardIdArray, minItems: 1 },
      passcodes: { ...cardIdArray, minItems: 1 },
    },
    anyOf: [
      { required: ['cards'] }, { required: ['cardNames'] }, { required: ['names'] },
      { required: ['ids'] }, { required: ['cardIds'] }, { required: ['passcodes'] },
    ],
    additionalProperties: false,
  },
  editSessionDeck: {
    type: 'object',
    properties: {
      operation: { type: 'string', enum: ['add', 'remove', 'set', 'clear'], description: 'Deck edit action: add, remove, set quantity, or clear section.' },
      section: { type: 'string', enum: ['main', 'extra', 'side'], default: 'main', description: 'Target deck section.' },
      cardName: { type: 'string', minLength: 1, description: 'Card name for add, remove, or set.' },
      name: { type: 'string', minLength: 1 },
      id: cardId, cardId, passcode: cardId,
      quantity: { type: 'integer', minimum: 0, maximum: 60, description: 'Copies to add, remove, or set.' },
      count: { type: 'integer', minimum: 0, maximum: 60 },
    },
    required: ['operation'],
    additionalProperties: false,
  },
  exportSessionDeck: {
    type: 'object',
    properties: {
      save: { type: 'boolean', description: 'Write the exported YDK to the configured decks directory.' },
      fileName: { type: 'string', minLength: 1, description: 'Output .ydk filename under the configured decks directory.' },
      file: { type: 'string', minLength: 1 }, outputPath: { type: 'string', minLength: 1 },
    },
    additionalProperties: false,
  },
  setFixedOpening: {
    type: 'object',
    properties: {
      cards: cardQueryArray, cardIds: cardIdArray, playerOpeningCards: cardIdArray,
      openingCards: cardIdArray,
      cardNames: { type: 'array', items: { type: 'string', minLength: 1 } },
      names: { type: 'array', items: { type: 'string', minLength: 1 } },
      clear: { type: 'boolean' }, confirmUserRequestedClear: { type: 'boolean' },
    },
    anyOf: [
      { required: ['cards'] }, { required: ['cardIds'] }, { required: ['playerOpeningCards'] },
      { required: ['openingCards'] }, { required: ['cardNames'] }, { required: ['names'] },
      { required: ['clear'] },
    ],
    additionalProperties: false,
  },
  resetGame: {
    type: 'object',
    properties: {
      seed: { type: 'integer', minimum: 0, maximum: 4294967295 }, deck, playerDeck: deck,
      opponentDeck: deck, drawCount: { type: 'integer', minimum: 1 },
      duelBackend: { type: 'string', enum: ['embedded', 'ygopro2'] },
      ygoPro2Root: { type: 'string', minLength: 1 },
      externalPolicyRoot: { type: 'string', minLength: 1 },
      opponentAiProfile: { type: 'string', minLength: 1 },
      playerTurnOrder: {
        type: 'string',
        enum: ['first', 'second'],
        description: 'Required for duelBackend "ygopro2": choose whether the model-controlled player goes first or second.',
      },
      startupTimeoutMs: { type: 'integer', minimum: 1000, maximum: 120000 },
      decisionTimeoutMs: { type: 'integer', minimum: 1000, maximum: 600000 },
      openingCards: cardIdArray, playerOpeningCards: cardIdArray, opponentOpeningCards: cardIdArray,
      graveyardLimit: { type: 'integer', minimum: 1 },
    },
    additionalProperties: false,
  },
  getCurrentState: {
    type: 'object', properties: { graveyardLimit: { type: 'integer', minimum: 1, maximum: 50 } },
    additionalProperties: false,
  },
  listActions: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        enum: ['summon', 'spsummon', 'activate', 'set', 'battle', 'phase', 'other'],
        description: 'Optional action category filter.',
      },
      offset: { type: 'integer', minimum: 0, description: 'Pagination offset into matching legal actions.' },
      limit: { type: 'integer', minimum: 1, maximum: 500, default: 100, description: 'Maximum legal actions to return in this page.' },
      includeDescriptions: { type: 'boolean', default: false, description: 'Include full database card descriptions for candidate cards.' },
      includeGrouped: { type: 'boolean', default: false, description: 'Group returned legal actions by category.' },
    },
    additionalProperties: false,
  },
  executeAction: {
    type: 'object',
    properties: {
      actionLabel: { type: 'string', minLength: 1, description: 'Exact legal action label from the current decision.' },
      actionIndex: { type: 'integer', minimum: 0, description: 'Exact legal action index from the current decision.' },
      selectionIndexes: {
        type: 'array', minItems: 1, maxItems: 255, uniqueItems: true,
        items: { type: 'integer', minimum: 0, maximum: 255 },
        description: 'Original candidate indexes for a factorized multi-card selection.',
      },
      graveyardLimit: { type: 'integer', minimum: 1 },
      includeDescriptions: { type: 'boolean', default: false },
      waitMs: { type: 'integer', minimum: 1000, maximum: 280000, description: 'Hosted matches only: how long to wait for the next event after acting.' },
    },
    anyOf: [{ required: ['actionLabel'] }, { required: ['actionIndex'] }, { required: ['selectionIndexes'] }],
    additionalProperties: false,
  },
  simulateActions: {
    type: 'object',
    properties: {
      actionLabels: {
        type: 'array', minItems: 1, maxItems: 64,
        description: 'Ordered sequence of legal action labels, indexes, or selector objects to test before rolling back.',
        items: {
          anyOf: [
            { type: 'string', minLength: 1 }, { type: 'integer', minimum: 0 },
            {
              type: 'object',
              properties: { actionLabel: { type: 'string', minLength: 1 }, actionIndex: { type: 'integer', minimum: 0 } },
              anyOf: [{ required: ['actionLabel'] }, { required: ['actionIndex'] }],
              additionalProperties: false,
            },
          ],
        },
      },
      graveyardLimit: { type: 'integer', minimum: 1 },
    },
    required: ['actionLabels'],
    additionalProperties: false,
  },
  saveCheckpoint: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 80, description: 'Checkpoint name used for later restore or delete.' },
      note: { type: 'string', maxLength: 500, description: 'Optional short note describing the branch state.' },
      overwrite: { type: 'boolean', description: 'Replace an existing manual checkpoint with the same name.' },
    },
    additionalProperties: false,
  },
  restoreCheckpoint: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, description: 'Checkpoint ID to restore.' },
      name: { type: 'string', minLength: 1, description: 'Checkpoint name to restore (defaults to latest when id and name are omitted).' },
      graveyardLimit: { type: 'integer', minimum: 1 },
    },
    additionalProperties: false,
  },
  listCheckpoints: {
    type: 'object', properties: { includeAutomatic: { type: 'boolean', description: 'Include automatic pre-executeAction checkpoints.' } }, additionalProperties: false,
  },
  deleteCheckpoint: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1 },
      name: { type: 'string', minLength: 1 },
      all: { type: 'boolean', description: 'Delete all checkpoints matching the scope.' },
      includeAutomatic: { type: 'boolean', description: 'Also delete automatic checkpoints when all is true.' },
    },
    anyOf: [{ required: ['id'] }, { required: ['name'] }, { required: ['all'] }],
    additionalProperties: false,
  },
  parseYrpRoute: {
    type: 'object',
    properties: {
      yrpBase64: { type: 'string', minLength: 1, description: 'Base64-encoded .yrp replay bytes.' },
      file: { type: 'string', minLength: 1, description: 'Caller-provided .yrp replay file path.' },
      fileName: { type: 'string', minLength: 1 },
      cardsDbPaths: { type: 'array', items: { type: 'string', minLength: 1 } },
      scriptDirs: { type: 'array', items: { type: 'string', minLength: 1 } },
      ygopro2Compatible: { type: 'boolean', description: 'Use a local YGOPro2 installation native ocgcore and script bundle to parse this replay.' },
      ygoPro2Root: { type: 'string', minLength: 1, description: 'Optional YGOPro2 installation directory when ygopro2Compatible is true.' },
    },
    anyOf: [{ required: ['yrpBase64'] }, { required: ['file'] }],
    additionalProperties: false,
  },
  buildRouteContext: {
    type: 'object',
    properties: {
      route: { type: 'object', additionalProperties: true }, summary: { type: 'object', additionalProperties: true },
      context: { type: 'object', additionalProperties: true }, source: { type: 'object', additionalProperties: true },
      replay: { type: 'object', additionalProperties: true }, deck: { type: 'object', additionalProperties: true },
      visibleSteps: { type: 'array' }, rawEvents: { type: 'array' }, warnings: { type: 'array' },
    },
    additionalProperties: true,
  },
  parseComboArtifact: {
    type: 'object',
    properties: {
      artifact: {
        anyOf: [{ type: 'object', additionalProperties: true }, { type: 'array' }],
        description: 'Parsed combo archive, structured combo object, or action array.',
      },
      json: {
        anyOf: [{ type: 'object', additionalProperties: true }, { type: 'array' }],
        description: 'Alias of artifact.',
      },
      content: { type: 'string', minLength: 1, description: 'Combo JSON or plain-text route content.' },
      text: { type: 'string', minLength: 1, description: 'Alias of content.' },
      file: { type: 'string', minLength: 1, description: 'Caller-provided combo archive, JSON, or text route path.' },
      maxSteps: { type: 'integer', minimum: 1, maximum: 2000 },
    },
    anyOf: [
      { required: ['artifact'] }, { required: ['json'] }, { required: ['content'] },
      { required: ['text'] }, { required: ['file'] },
    ],
    additionalProperties: false,
  },
  buildComboAdaptationContext: {
    type: 'object',
    properties: {
      parsed: { type: 'object', additionalProperties: true, description: 'Normalized output from parseComboArtifact.' },
      artifact: { type: 'object', additionalProperties: true },
      json: { type: 'object', additionalProperties: true },
      content: { type: 'string', minLength: 1 },
      text: { type: 'string', minLength: 1 },
      file: { type: 'string', minLength: 1 },
      maxSteps: { type: 'integer', minimum: 1, maximum: 2000 },
    },
    additionalProperties: false,
  },
  learnDeckSkill: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['learn', 'list', 'get', 'delete', 'activate'] },
      route: { type: 'object', additionalProperties: true },
      deck: { type: 'object', additionalProperties: false, properties: { main: cardIdArray, extra: cardIdArray, side: cardIdArray }, required: ['main'] },
      skillName: { type: 'string', minLength: 1, maxLength: 120 },
      deckName: { type: 'string', minLength: 1, maxLength: 120 },
      description: { type: 'string', minLength: 1, maxLength: 500 },
      strategyNotes: { type: 'string', maxLength: 30000, description: 'Model-authored strategy and conditional guidance, saved separately from observed replay operations. These notes are not engine-verified.' },
      source: { type: 'string', minLength: 1, maxLength: 500 },
      overwrite: { type: 'boolean' },
      confirm: { type: 'boolean' },
      maxSteps: { type: 'integer', minimum: 1, maximum: 500 },
      matchingOnly: { type: 'boolean' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  saveReplayYrp: {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1 }, fileName: { type: 'string', minLength: 1 },
      yrpVersion: { type: 'integer', enum: [1, 2], description: 'Replay container format version (1 for YRP, 2 for YRPX).' },
      replayDir: { type: 'string', minLength: 1 },
      surrenderIfRunning: { type: 'boolean', description: 'For a live AI.Server duel only: surrender before saving the authoritative server replay.' },
      surrenderTimeoutMs: { type: 'integer', minimum: 1000, maximum: 120000, default: 10000 },
    },
    additionalProperties: false,
  },
  saveRouteFile: {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1, description: 'Report title used when fileName is omitted.' },
      fileName: { type: 'string', minLength: 1, description: 'Target filename inside the configured route directory.' },
      format: { type: 'string', enum: ['markdown', 'json', 'txt'], description: 'Output file format.' },
      content: { type: 'string', minLength: 1, maxLength: 200000, description: 'Verified route report content to write.' },
      routeDir: { type: 'string', minLength: 1 },
    },
    required: ['content'],
    additionalProperties: false,
  },
  getEngineSessionStatus: emptyObject,
  clearEngineSession: {
    type: 'object',
    properties: {
      confirm: { type: 'boolean', description: 'Must be true to explicitly clear the current engine session.' },
    },
    required: ['confirm'],
    additionalProperties: false,
  },
  shutdownEngineHost: {
    type: 'object',
    properties: {
      confirm: { type: 'boolean', description: 'Must be true to explicitly stop the host and clear all engine sessions.' },
    },
    required: ['confirm'],
    additionalProperties: false,
  },
});

const actionProperty = (values, description) => ({
  type: 'string',
  enum: values,
  description,
});

const mergeProperties = (...names) => Object.assign(
  {},
  ...names.map((name) => TOOL_INPUT_SCHEMAS[name]?.properties ?? {}),
);

export const PUBLIC_TOOL_DESCRIPTIONS = Object.freeze({
  queryCards: 'Look up one verified card or search verified card names, effect text, and card types.',
  manageCardDataSources: 'Inspect installed card data or fetch only missing official card records, scripts and data from the network.',
  manageYgoPro2: 'Discover local YGOPro2 components, inspect the bridge, or host a room where a human YGOPro2 client joins by IP:port and plays the model (host, wait, chat, close).',
  getBanlistContext: TOOL_DESCRIPTIONS.getBanlistContext,
  manageSessionDeck: 'Load, inspect, query, edit, or export the deck bound to the current engine session.',
  resetGame: 'Create or reset the live duel runner, optionally setting or clearing the persistent fixed opening first.',
  observeDuel: 'Return the verified current duel state or a bounded page of current legal actions.',
  executeAction: TOOL_DESCRIPTIONS.executeAction,
  simulateActions: TOOL_DESCRIPTIONS.simulateActions,
  manageCheckpoint: 'Save, restore, list, or delete in-memory checkpoints for embedded-runner branch exploration.',
  analyzeReplay: 'Parse replay bytes or a replay file, build model-readable route context, or do both in one call.',
  analyzeCombo: 'Normalize a combo artifact or adapt it against the deck loaded in the current session.',
  learnDeck: 'Save observed replay operations and model-authored strategyNotes as an editable deck-bound skill. Reuse the session replay after analyzeReplay, then list, get, activate or delete skills. Matching deck loads activate learned context automatically.',
  saveArtifact: 'Save a replay or a verified route report after explicit user authorization.',
  manageEngineSession: 'Inspect, clear, or fully shut down the persistent engine session host.',
});

export const PUBLIC_TOOL_INPUT_SCHEMAS = Object.freeze({
  queryCards: {
    type: 'object',
    properties: {
      action: actionProperty(['get', 'search'], 'Use get for one exact card or search for a result list.'),
      ...mergeProperties('getCardEffect', 'searchCards'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  manageCardDataSources: {
    type: 'object',
    properties: {
      action: actionProperty(['inspect', 'refresh'], 'Inspect local resources or refresh official resources.'),
      ...mergeProperties('refreshCardDataSources'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  manageYgoPro2: {
    type: 'object',
    properties: {
      action: actionProperty(
        ['discover', 'status', 'host', 'wait', 'chat', 'close'],
        'discover/status inspect; host opens a room; wait blocks for the next decision, chat, or end; chat sends text; close ends the room.',
      ),
      ...mergeProperties('discoverYgoPro2', 'hostYgoPro2Match', 'waitYgoPro2Event', 'sendYgoPro2Chat'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  getBanlistContext: TOOL_INPUT_SCHEMAS.getBanlistContext,
  manageSessionDeck: {
    type: 'object',
    properties: {
      action: actionProperty(['set', 'get', 'check', 'edit', 'export'], 'Select the deck operation.'),
      ...mergeProperties('setSessionDeck', 'checkDeckCards', 'editSessionDeck', 'exportSessionDeck'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  resetGame: {
    type: 'object',
    properties: {
      ...mergeProperties('resetGame'),
      fixedOpening: { ...cardQueryArray, description: 'Exact opening cards to place on top of the main deck atomically before reset.' },
      clearFixedOpening: { type: 'boolean', description: 'Clear any saved fixed opening before resetting.' },
    },
    additionalProperties: false,
  },
  observeDuel: {
    type: 'object',
    properties: {
      action: actionProperty(['state', 'actions'], 'Return current state or current legal actions.'),
      ...mergeProperties('getCurrentState', 'listActions'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  executeAction: TOOL_INPUT_SCHEMAS.executeAction,
  simulateActions: TOOL_INPUT_SCHEMAS.simulateActions,
  manageCheckpoint: {
    type: 'object',
    properties: {
      action: actionProperty(['save', 'restore', 'list', 'delete'], 'Select the checkpoint operation.'),
      ...mergeProperties('saveCheckpoint', 'restoreCheckpoint', 'listCheckpoints', 'deleteCheckpoint'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  analyzeReplay: {
    type: 'object',
    properties: {
      action: actionProperty(['parse', 'context', 'analyze'], 'Parse only, build context only, or parse and build context.'),
      ...mergeProperties('parseYrpRoute', 'buildRouteContext'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  analyzeCombo: {
    type: 'object',
    properties: {
      action: actionProperty(['parse', 'adapt'], 'Normalize an artifact or adapt it to the loaded deck.'),
      ...mergeProperties('buildComboAdaptationContext', 'parseComboArtifact'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  learnDeck: {
    type: 'object',
    properties: {
      action: actionProperty(['learn', 'list', 'get', 'delete', 'activate'], 'Learn from a replay, inspect skills, or activate/remove one.'),
      file: { type: 'string', minLength: 1 },
      yrpBase64: { type: 'string', minLength: 1 },
      fileName: { type: 'string', minLength: 1 },
      deck: TOOL_INPUT_SCHEMAS.learnDeckSkill.properties.deck,
      skillName: { type: 'string', minLength: 1, maxLength: 120 },
      deckName: { type: 'string', minLength: 1, maxLength: 120 },
      description: { type: 'string', minLength: 1, maxLength: 500 },
      strategyNotes: { type: 'string', maxLength: 30000, description: 'Strategy inferred by the model after analyzeReplay. Learn can reuse the last parsed replay from this session when file/yrpBase64 are omitted.' },
      overwrite: { type: 'boolean' },
      confirm: { type: 'boolean' },
      maxSteps: { type: 'integer', minimum: 1, maximum: 500 },
      matchingOnly: { type: 'boolean' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  saveArtifact: {
    type: 'object',
    properties: {
      action: actionProperty(['replay', 'route'], 'Save a replay or route report.'),
      ...mergeProperties('saveReplayYrp', 'saveRouteFile'),
    },
    required: ['action'],
    additionalProperties: false,
  },
  manageEngineSession: {
    type: 'object',
    properties: {
      action: actionProperty(['status', 'clear', 'shutdown'], 'Inspect this session, clear it, or stop the entire engine host.'),
      confirm: { type: 'boolean', description: 'Must be true for clear or shutdown.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
});

export const PUBLIC_TOOL_NAMES = Object.freeze(Object.keys(PUBLIC_TOOL_DESCRIPTIONS));

export function getToolInputSchema(name) {
  return TOOL_INPUT_SCHEMAS[name] ?? emptyObject;
}

export function getPublicToolInputSchema(name) {
  return PUBLIC_TOOL_INPUT_SCHEMAS[name] ?? emptyObject;
}

export function validateToolInput(name, input) {
  const schema = TOOL_INPUT_SCHEMAS[name];
  if (!schema) {
    return { ok: false, errors: [{ path: '$', message: `No input schema is registered for tool ${name}.` }] };
  }
  const errors = validateValue(schema, input, '$');
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors };
}

export function validatePublicToolInput(name, input) {
  const schema = PUBLIC_TOOL_INPUT_SCHEMAS[name];
  if (!schema) {
    return { ok: false, errors: [{ path: '$', message: `No public input schema is registered for tool ${name}.` }] };
  }
  const errors = validateValue(schema, input, '$');
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors };
}

function validateValue(schemaValue, value, path) {
  const schema = asRecord(schemaValue);
  if (Object.keys(schema).length === 0) return [];
  const errors = [];

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const matches = schema.anyOf.some((candidate) => validateValue(candidate, value, path).length === 0);
    if (!matches) {
      const alternatives = schema.anyOf
        .flatMap((candidate) => Array.isArray(asRecord(candidate).required) ? asRecord(candidate).required : [])
        .filter((entry) => typeof entry === 'string');
      errors.push({
        path,
        message: alternatives.length > 0
          ? `Expected at least one of: ${[...new Set(alternatives)].join(', ')}.`
          : 'Value does not match any allowed schema.',
      });
    }
  }

  const required = Array.isArray(schema.required) ? schema.required : [];
  if (required.length > 0) {
    if (!isRecord(value)) {
      errors.push({ path, message: 'Expected an object with required properties.' });
    } else {
      for (const key of required) {
        if (!Object.hasOwn(value, key) || value[key] === undefined) {
          errors.push({ path: `${path}.${key}`, message: 'Required property is missing.' });
        }
      }
    }
  }

  if (schema.type === 'object') {
    if (!isRecord(value)) return [...errors, { path, message: 'Expected an object.' }];
    const properties = asRecord(schema.properties);
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined || entry === null) continue;
      if (Object.hasOwn(properties, key)) {
        errors.push(...validateValue(properties[key], entry, `${path}.${key}`));
      } else if (schema.additionalProperties === false) {
        errors.push({ path: `${path}.${key}`, message: 'Unknown property.' });
      }
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) return [...errors, { path, message: 'Expected an array.' }];
    if (Number.isFinite(schema.minItems) && value.length < schema.minItems) {
      errors.push({ path, message: `Expected at least ${schema.minItems} item(s).` });
    }
    if (Number.isFinite(schema.maxItems) && value.length > schema.maxItems) {
      errors.push({ path, message: `Expected at most ${schema.maxItems} item(s).` });
    }
    if (schema.uniqueItems === true) {
      const keys = value.map((entry) => JSON.stringify(entry));
      if (new Set(keys).size !== keys.length) errors.push({ path, message: 'Expected unique array items.' });
    }
    value.forEach((entry, index) => errors.push(...validateValue(schema.items ?? {}, entry, `${path}[${index}]`)));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') return [...errors, { path, message: 'Expected a string.' }];
    if (Number.isFinite(schema.minLength) && value.length < schema.minLength) {
      errors.push({ path, message: `Expected at least ${schema.minLength} character(s).` });
    }
    if (Number.isFinite(schema.maxLength) && value.length > schema.maxLength) {
      errors.push({ path, message: `Expected at most ${schema.maxLength} character(s).` });
    }
  } else if (schema.type === 'integer' || schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return [...errors, { path, message: `Expected a ${schema.type}.` }];
    }
    if (schema.type === 'integer' && !Number.isInteger(value)) errors.push({ path, message: 'Expected an integer.' });
    if (Number.isFinite(schema.minimum) && value < schema.minimum) {
      errors.push({ path, message: `Expected a value >= ${schema.minimum}.` });
    }
    if (Number.isFinite(schema.maximum) && value > schema.maximum) {
      errors.push({ path, message: `Expected a value <= ${schema.maximum}.` });
    }
  } else if (schema.type === 'boolean' && typeof value !== 'boolean') {
    errors.push({ path, message: 'Expected a boolean.' });
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => Object.is(entry, value))) {
    errors.push({ path, message: `Expected one of: ${schema.enum.map(String).join(', ')}.` });
  }
  return errors;
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
