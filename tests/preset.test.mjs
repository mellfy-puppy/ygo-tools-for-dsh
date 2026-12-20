import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadOverlayPatches, evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const patchPath = fileURLToPath(new URL('../presets/ygo.patch.yml', import.meta.url));

test('bundle supplies the game preset to current DSH composition', () => {
  assert.equal(manifest.dsh.bundle.patch, './presets/ygo.patch.yml');
  assert.ok(manifest.files.includes('presets'));
  const rows = loadOverlayPatches('ygo-test', patchPath);
  assert.equal(rows.length, 1);
  const preset = rows[0].insert[0];
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset');
  assert.equal(preset.config.id, 'ygoai');
  assert.equal(preset.config.name, '游戏王模式');
  const plugins = preset.config.plugins;
  assert.equal(plugins.filter(row => row.name === 'ygo-tools-for-dsh').length, 1);
  assert.ok(plugins.some(row => row.name === '@deepseek-ai/dsh-tool-skill'));
  assert.ok(plugins.some(row => row.name === '@deepseek-ai/dsh-skill-filesystem'));
  assert.ok(plugins.some(row => row.name === '@deepseek-ai/dsh-tool-pwsh'));
  assert.ok(plugins.some(row => row.name === '@deepseek-ai/dsh-tool-bash'));
  assert.ok(plugins.some(row => row.name === '@deepseek-ai/dsh-tool-cordis'));
  assert.ok(plugins.some(row => row.name === '@deepseek-ai/dsh-tool-document'));
  assert.equal(new Set(plugins.map(row => row.id)).size, plugins.length);
});

test('declared compatibility admits DSH 0.3 and rejects 0.2 and 0.4 runtimes', () => {
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.1'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.4'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0'), undefined);
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.5'));
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.4.0-alpha.1'));
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.4.0'));
});

test('every DSH plugin in the preset resolves in the installed runtime', () => {
  const require = createRequire(import.meta.resolve('@deepseek-ai/dsh-app-boot'));
  const missing = [];
  const visit = (rows) => {
    for (const row of rows) {
      if (row.name === 'cordis:group') { visit(row.config); continue; }
      if (!row.name.startsWith('@deepseek-ai/')) continue;
      try { require.resolve(row.name); } catch { missing.push(row.name); }
    }
  };
  visit(loadOverlayPatches('ygo-test', patchPath)[0].insert[0].config.plugins);
  assert.deepEqual(missing, []);
});
