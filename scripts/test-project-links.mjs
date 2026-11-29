import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = 'Bow9Chaoqun/TraceFlow';
const upstream = /(?:github\.com\/|githubusercontent\.com\/|["'])sol1560\/Captae/i;
const entrypoints = [
  'apps/desktop/src/lib/appUpdate.ts',
  'apps/desktop/src/extension-popup/Popup.tsx',
  'extension/content.js',
  'apps/desktop/src/site/copy.ts',
  'apps/desktop/src-tauri/tauri.release.windows.conf.json',
  'apps/desktop/src-tauri/linux/app.captae.desktop.metainfo.xml',
  'apps/ios/Captae/Settings/SettingsView.swift',
  'README.md', 'README.en.md',
  'scripts/release-sign-updates.sh',
  'scripts/check-bundle-windows.ps1', 'scripts/check-bundle-linux.sh',
];
for (const file of entrypoints) {
  test(`${file}: product links belong to the TraceFlow fork`, () => {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.ok(!upstream.test(source), 'A product entry still targets the upstream repository');
    assert.ok(source.includes(repo), 'The fork repository is missing');
  });
}
test('automatic updates use the same fork as manual release navigation', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json')));
  assert.deepEqual(config.plugins.updater.endpoints, [`https://github.com/${repo}/releases/latest/download/latest.json`]);
});
test('built extension popup contains no upstream product links', () => {
  const popup = fs.readFileSync(path.join(root, 'extension/popup/assets/popup.js'), 'utf8');
  assert.ok(!upstream.test(popup), 'The built popup still targets the upstream repository');
  assert.ok(popup.includes(repo));
});
// Upstream attribution, historical release notes, third-party license sources and
// the negative upstream-update guard in check-bundle.sh intentionally remain.
