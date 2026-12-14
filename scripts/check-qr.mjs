import {createHash} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const directory = new URL('../server/vendor/qr/', import.meta.url);
const expected = await readFile(new URL('SHA256SUMS', directory), 'utf8');
const files = (await readdir(directory)).filter(file => file !== 'SHA256SUMS').sort();
assert.ok(files.includes('LICENSE') && files.includes('LICENSE-node-adaptation'));
const actual = await Promise.all(files.map(async file => {
  const data = await readFile(new URL(file, directory));
  return createHash('sha256').update(data).digest('hex') + '  ' + file;
}));
assert.equal(actual.join('\n') + '\n', expected, 'Unexpected QR source, metadata or license change');
console.log('QR integrity OK (' + files.length + ' files including both licenses)');
