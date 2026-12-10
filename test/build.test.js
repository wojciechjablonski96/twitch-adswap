'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { build, SOURCE, OUTPUT, RESOURCE_NAME } = require('../scripts/build-ublock.js');

const built = build(fs.readFileSync(SOURCE, 'utf8'));

test('the uBO resource starts with its name', () => {
    assert.ok(built.startsWith('/// ' + RESOURCE_NAME + '\n'));
});

test('the uBO resource has no blank lines (they would end it early)', () => {
    const lines = built.trimEnd().split('\n');
    assert.ok(lines.every((l) => l.trim() !== ''));
});

test('the uBO resource is valid JavaScript', () => {
    const code = built.split('\n').filter((l) => !l.startsWith('///')).join('\n');
    assert.doesNotThrow(() => new Function(code));
});

test('dist is up to date (run "npm run build")', () => {
    const committed = fs.readFileSync(OUTPUT, 'utf8').replace(/\r\n/g, '\n');
    assert.strictEqual(committed, built);
});
