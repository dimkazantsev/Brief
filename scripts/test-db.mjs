// This runner never connects to a supplied DB. CI uses the same SQL in its own PG17 service.
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const host = '127.0.0.1';
const port = await new Promise((resolve, reject) => {
  const probe = createServer().on('error', reject);
  probe.listen(0, host, () => {
    const {port} = probe.address();
    probe.close(() => resolve(String(port)));
  });
});
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
Object.assign(env, {
  PGHOST: host, PGHOSTADDR: host, PGPORT: port, PGDATABASE: 'brief_qa',
  PGUSER: 'brief_h01', PGCLIENTENCODING: 'UTF8', PGSSLMODE: 'disable',
  PGCONNECT_TIMEOUT: '5',
});

function run(command, args) {
  const {status, error} = spawnSync(command, args, {cwd, env, stdio: 'inherit', windowsHide: true});
  if (error) throw error;
  if (status !== 0) throw new Error(command + ' failed, status ' + status);
}

const parent = realpathSync(tmpdir());
const root = mkdtempSync(join(parent, 'brief-pg17-'));
const data = join(root, 'data');
const password = randomBytes(32).toString('hex');
const secret = join(root, 'init.pw');
let started = false;
let starting = false;
try {
  writeFileSync(secret, password + '\n', {mode: 0o600, flag: 'wx'});
  try {
    run('initdb', ['-D', data, '-U', env.PGUSER, '--pwfile=' + secret,
      '-A', 'scram-sha-256', '--locale=C', '-E', 'UTF8', '--no-sync']);
  } finally {
    unlinkSync(secret);
  }
  starting = true;
  const options = '-h ' + host + ' -p ' + port +
    (process.platform === 'win32' ? '' : " -c unix_socket_directories=''");
  run('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', options, '-w', 'start']);
  started = true;
  starting = false;
  env.PGPASSWORD = password;
  run('createdb', ['-w', env.PGDATABASE]);
  run('psql', ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-f', 'db/qa/check.sql']);
} finally {
  delete env.PGPASSWORD;
  if (started) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
  // Never delete a cluster after an ambiguous startup or failed shutdown.
  if (!starting && dirname(root) === parent && realpathSync(root) === root) {
    rmSync(root, {recursive: true, maxRetries: 3});
  } else {
    console.error('Inspect temporary cluster manually:', root);
  }
}
