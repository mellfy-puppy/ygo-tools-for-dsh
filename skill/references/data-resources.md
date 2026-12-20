# Data Resources

Use configurable paths for all YGO resources. Do not hardcode the original
project root, a user profile path, or provider secrets into generated workflows.

## Environment Variables

- `YGO_SKILL_ROOT`: override the skill root used for relative output/cache defaults.
- `YGO_RUNTIME_ROOT`: runtime engine/tool implementation root, defaulting to `runtime/`.
- `YGO_RESOURCES_ROOT`: bundled resources root, defaulting to `resources/`.
- `YGO_RESOURCE_ROOT`: active resource root, defaulting to `resources/`.
- `YGO_CARDS_DB`: SQLite `cards.cdb` path used for card names/effects.
- `YGO_CARDS_DBS`: optional semicolon-separated layered CDB paths. Default priority is prerelease updates, prerelease cards, then formal `cards.cdb`.
- `YGO_SCRIPTS_DIR`: Lua card script directory used by the engine.
- `YGO_SCRIPT_DIRS`: optional semicolon-separated layered script directories.
- `YGO_PRERELEASE_DIR`: official MyCard prerelease expansion directory.
- `YGO_PRERELEASE_RELEASE_DB`: override `test-release.cdb`.
- `YGO_PRERELEASE_UPDATE_DB`: override `test-update.cdb`.
- `YGO_PRERELEASE_SCRIPTS_DIR`: override the prerelease `script/` directory.
- `YGO_CACHE_DIR`: data-source/update cache directory.
- `YGO_REPLAY_DIR`: replay output directory for `saveArtifact`.
- `YGO_ROUTE_DIR`: route-report output directory for `saveArtifact`.
- `YGO_DECK_PATH`: default YDK path for examples and validation.
- `YGO_ID_MIGRATIONS`: old-to-current card ID migration manifest, defaulting to `resources/lib/id-migrations.json`.
- `YGO_ENGINE_BACKEND`: engine backend selector, default `js`.
- `YGO_ALLOW_NETWORK_UPDATE`: set to `1` to permit refresh operations.

Default resource discovery assumes this package layout:

```text
YGOagentskill/
  runtime/
    combo-simulator.cjs
    src/
  vendor/
    node_modules/
  resources/
    lib/cards.cdb
    lib/ygopro-scripts/
    lib/prerelease/test-release.cdb
    lib/prerelease/test-update.cdb
    lib/prerelease/test-strings.conf
    lib/prerelease/script/
    lib/slm.ydk
```

Relocated copies should work without absolute paths when the whole folder is
moved together. Set `YGO_RESOURCE_ROOT`, `YGO_CARDS_DB`, or `YGO_SCRIPTS_DIR`
only when using external card data or scripts.

## Built-In Runtime Dependencies

This skill keeps its portable JavaScript/WASM runtime dependencies under
`vendor/node_modules`. Backend code resolves these dependencies from the skill
folder first, so the packaged DSH skill remains self-contained when relocated.
Root-level `node_modules` is only for development updates.

Card database reads use the vendored `sql.js` runtime against the official
prerelease update/new-card CDBs followed by the bundled formal `cards.cdb`.

Native acceleration through `koffi`, a platform `ocgcore.dll`, or related FFI
helpers is not part of the default package. Treat native mode as an explicit
host-provided extension; the portable backend defaults to the JS/WASM engine.

## Inspection

Call `manageCardDataSources({action:"inspect"})` before route reasoning when card text, scripts,
cache age, or banlist freshness matters. The
inspection result should be reported to the host AI when a required database,
script directory, or cache is missing.

## Refresh Policy

The `manageCardDataSources` refresh action is disabled by default. It requires either
`allowNetworkUpdate:true` or `YGO_ALLOW_NETWORK_UPDATE=1`; otherwise it returns a
guarded failure such as `NETWORK_UPDATE_DISABLED`.

Only run refresh when the host explicitly wants network updates. Refreshing card
text without matching Lua scripts can leave the AI with text that the engine
cannot execute, so verify both `cards.cdb` and `ygopro-scripts` after updating.

## Skill Update Workflow

Use this exact sequence when a user asks the skill to update card data:

1. Call `manageCardDataSources({action:"inspect"})` and retain the reported paths, timestamps, sizes, and hashes.
2. Confirm the request explicitly authorizes a network-backed update. Never infer permission from an unrelated card lookup or duel request.
3. Call `manageCardDataSources` with `action:"refresh"` and `allowNetworkUpdate:true`. Do not bypass the guard in code or edit downloaded files manually.
4. Fetch incrementally via HTTP Range requests without downloading full archive packages or overwriting the full directory. Formal card data (`cards.cdb`) reads the remote SQLite header/B-tree pages over HTTP Range; official scripts (`script.zip`) and MyCard `ygopro-super-pre.ypk` read remote ZIP EOCD/central-directory metadata over HTTP Range, extract missing card entries/scripts, and refresh changed base scripts (`constant.lua`, `utility.lua`, `procedure.lua`, and `patches/*.lua`). Banlists update matching normalized blocks cleanly while preserving local custom lists.
5. Verify prerelease `test-update.cdb` and `test-release.cdb` schemas remain readable, validate Range bounds/versions, and invalidate cached card-database handles and resource versions after commits so active tools pick up updated files reliably.
6. Load CDBs in this order: prerelease `test-update.cdb`, prerelease `test-release.cdb`, formal `cards.cdb`. Load script directories in this order: prerelease `script/`, formal `ygopro-scripts/`. Earlier layers override later layers.
7. Do not use supplemental JSON, YGOPRODeck responses, BabelCDB, ProjectIgnis/CardScripts, or hand-authored card rows as fallback data. A card is available only when it exists in the formal or official prerelease CDB layer.
8. Only extract safe script paths matching allowed flat `*.lua` or `patches/*.lua` entries; skip path traversal or unexpected entries.
9. Run `manageCardDataSources({action:"inspect"})` again after updates to verify card counts, banlists, timestamps, and layered script coverage.
10. For repository verification, run `npm test` in the repository root.
11. Report updated counts, active banlist summary, script coverage, and any network or partial-update warnings clearly.

The updater writes only to configured resource/cache paths. Use `YGO_RESOURCE_ROOT` or the narrower path variables when the caller wants an external data directory; otherwise update the resources bundled with this skill.

## Evidence Rules

- Card lookup answers must cite `queryCards` output when available.
- Deck membership claims must come from `manageSessionDeck`.
- Banlist claims must come from `getBanlistContext` or inspected data sources.
- Engine execution claims require `resetGame`, `observeDuel`, `executeAction`, `simulateActions`, or replay evidence.
- Missing or stale data is a limitation to report, not a reason to invent card text.
