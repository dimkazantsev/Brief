// Offline release checks. Report paths only, never matched text.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {QA_CONFIG} from '../public/api/config.js';

const read = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(read(path));
const manifest = json('package.json');
const lock = json('package-lock.json');
const assets = json('scripts/qa-files.json');
assert.equal(QA_CONFIG.release, manifest.version);
assert.equal(QA_CONFIG.registrationEnabled, false);
assert.equal(lock.version, manifest.version);
assert.deepEqual(Object.keys(lock.packages), [''], 'Review and license any new package before release');
for (const file of ['package.json', 'public/package.json', 'server/vendor/qr/package.json']) {
  const pkg = json(file);
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(Object.keys(pkg[key] ?? {}).length, 0, 'Unreviewed dependencies in ' + file);
  }
}
assert.equal(new Set(assets).size, assets.length);
assert.ok(assets.includes('api/config.js') && assets.includes('index.html'));
assert.ok(read('public/.vercelignore').split(/\r?\n/).includes('registration-live.mjs'));
for (const file of assets) {
  assert.match(file, /^(?:api\/config\.js|[a-z-]+\.(?:html|css|mjs|js|svg|json|webmanifest))$/);
  assert.notEqual(file, 'registration-live.mjs');
  read('public/' + file);
}
for (const file of ['index.html', 'registration.html', 'registration.mjs', 'task-board.html', 'access.html']) {
  assert.ok(read('public/' + file).includes(QA_CONFIG.release), 'Stale release in ' + file);
}

const forbiddenPath = /(^|\/)(?:\.env(?!\.example$)|\.vercel\/|\.pgpass|backups\/|docs\/(?:private|history)\/)|\.(?:dump|backup|pem|key|log|zip|p12)$/i;
const sensitive = [
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
  /postgres(?:ql)?:\/\/[^\s/]+:[^\s/]+@/i,
  /(?:gh[pors]_|github_pat_|sb_secret_|sk_live_)[a-zA-Z0-9_-]{18,}/,
  /eyJ[a-zA-Z0-9_-]{12,}\.[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}/,
  /(?:prj_|team_|dpl_)[a-zA-Z0-9]{12,}/,
  /ep-[a-zA-Z0-9-]+\.[a-zA-Z0-9.-]+\.neon\.tech/,
];
const tracked = execFileSync('git', ['ls-files', '-z'], {encoding: 'utf8'}).split('\0').filter(Boolean);
for (const path of tracked) {
  const content = read(path);
  if (forbiddenPath.test(path) || sensitive.some(rule => rule.test(content))) {
    throw new Error('Review private material in ' + path);
  }
}
console.log('Release checks OK:', tracked.length, 'tracked files,', assets.length, 'QA files');
