'use strict';

// Builds the uBlock Origin scriptlet from the userscript.
//
// uBO reads user resources line by line: a resource starts with "/// <name>"
// and ends at the first blank line. So the output must contain no blank lines,
// and we also drop full-line comments to keep it compact.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'twitch-adswap.user.js');
const OUTPUT = path.join(ROOT, 'dist', 'twitch-adswap-ublock.js');

const RESOURCE_NAME = 'twitch-adswap.js';
const RESOURCE_ALIAS = 'tas.js';

function build(source) {
    const lines = source.replace(/\r\n/g, '\n').split('\n');
    const headerEnd = lines.findIndex((l) => l.includes('==/UserScript=='));
    if (headerEnd === -1) throw new Error('userscript header not found');

    const body = lines
        .slice(headerEnd + 1)
        .filter((l) => l.trim() !== '' && !l.trim().startsWith('//'))
        .map((l) => l.replace(/\s+$/, ''));

    if (body.some((l) => l.includes('{{'))) {
        throw new Error('"{{" would be treated as a uBO scriptlet argument');
    }

    return ['/// ' + RESOURCE_NAME, '/// alias ' + RESOURCE_ALIAS, ...body].join('\n') + '\n';
}

if (require.main === module) {
    const out = build(fs.readFileSync(SOURCE, 'utf8'));
    fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
    fs.writeFileSync(OUTPUT, out);
    console.log('wrote ' + path.relative(ROOT, OUTPUT));
}

module.exports = { build, SOURCE, OUTPUT, RESOURCE_NAME };
