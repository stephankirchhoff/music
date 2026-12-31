'use strict';
/* Run before every build: every script parses, and the version has an entry in CHANGELOG.md.
   That entry becomes the release text on GitHub and the "what's new" list in the app. */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'), { version } = require('../package.json');
for (const dir of ['src', 'src/renderer', 'tools']) for (const f of fs.readdirSync(path.join(root, dir))) if (f.endsWith('.js')) execFileSync(process.execPath, ['--check', path.join(root, dir, f)], { stdio: 'inherit' });
const log = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').split(/^## /m).slice(1).map((s) => [s.split('\n')[0].trim(), s.split('\n').slice(1).join('\n').trim()]);
const entry = log.find(([v]) => v === version);
if (!entry || !entry[1]) { console.error(`CHANGELOG.md has no text for version ${version}`); process.exit(1); }
fs.mkdirSync(path.join(root, 'build'), { recursive: true });
fs.writeFileSync(path.join(root, 'build', 'release-notes.md'), entry[1] + '\n');
console.log(`Version ${version} is ready to build`);
