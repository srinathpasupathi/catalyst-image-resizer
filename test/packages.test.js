'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FUNCTION = path.join(__dirname, '../functions/image_resizer');

test('nothing in the function depends on the machine that deploys it', () => {
  const files = fs.readdirSync(path.join(FUNCTION, 'node_modules'), { recursive: true });
  assert.deepEqual(files.filter((name) => /\.(node|dylib|so|dll|exe)$/.test(name)), []);
  const { packages } = JSON.parse(fs.readFileSync(path.join(FUNCTION, 'package-lock.json')));
  for (const [name, entry] of Object.entries(packages)) {
    assert.ok(!entry.os && !entry.cpu && !entry.libc && !entry.hasInstallScript, name);
  }
});

test('the pinned versions are installed', () => {
  const pins = JSON.parse(fs.readFileSync(path.join(FUNCTION, 'package.json'))).dependencies;
  for (const [name, version] of Object.entries(pins)) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(FUNCTION, 'node_modules', name, 'package.json'))).version, version, name);
  }
});

test('the SDK gets a scope and an app', () => {
  const source = fs.readFileSync(path.join(FUNCTION, 'lib/catalyst.js'), 'utf8');
  assert.deepEqual(source.match(/zcAuth\.init\([^)]*\)/g), ["zcAuth.init(req, { scope: 'admin' })"]);
  assert.deepEqual(source.match(/new Stratus\([^)]*\)/g), ['new Stratus(app)']);
});
