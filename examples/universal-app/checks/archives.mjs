import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { patchNodeGypSource } from '../scripts/patch-node-gyp-tar.mjs';

const require = createRequire(import.meta.url);
const tar = require('tar');
const exec = promisify(execFile);
const version = '24.0.0';
const archiveName = `node-v${version}-headers.tar.gz`;
const sha = (data) => createHash('sha256').update(data).digest('hex');

// Small, offline fixtures exercise the real consumers, including the native
// addon path that a pure JavaScript Electron app would never invoke.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'conversation-archives-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entry = join(root, `node-v${version}`);
  await mkdir(join(entry, 'include', 'node'), { recursive: true });
  await writeFile(join(entry, 'include', 'node', 'node.h'), '// header\n');
  await writeFile(join(entry, 'common.gypi'), '{}\n');
  await writeFile(join(entry, 'ignored.txt'), 'not a native header\n');
  const archive = join(root, archiveName);
  await tar.create({ file: archive, cwd: root, gzip: true }, [
    `node-v${version}`,
  ]);
  return { root, archive, bytes: await readFile(archive) };
}

async function installHeaders(
  t,
  { badChecksum = false, corrupt = false } = {}
) {
  const { root, bytes } = await fixture(t);
  const library = Buffer.from('local node.lib fixture');
  const server = createServer((req, res) => {
    if (req.url.endsWith('/SHASUMS256.txt')) {
      res.end(
        `${badChecksum ? '0'.repeat(64) : sha(bytes)}  ${archiveName}\n` +
          `${sha(library)}  win-x64/node.lib\n`
      );
    } else if (req.url.endsWith(`/${archiveName}`)) {
      res.end(corrupt ? Buffer.from('invalid archive') : bytes);
    } else if (req.url.endsWith('/win-x64/node.lib')) {
      res.end(library);
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const devdir = join(root, 'headers');
  const command = exec(process.execPath, [
    require.resolve('node-gyp/bin/node-gyp.js'),
    'install',
    `--target=${version}`,
    `--devdir=${devdir}`,
    '--arch=x64',
    `--dist-url=http://127.0.0.1:${server.address().port}`,
  ]);
  return { command, devdir };
}

test('node-gyp installs downloaded headers with tar 8 and filters other files', async (t) => {
  const { command, devdir } = await installHeaders(t);
  await command;
  assert.equal(
    await readFile(join(devdir, version, 'include', 'node', 'node.h'), 'utf8'),
    '// header\n'
  );
  await assert.rejects(readFile(join(devdir, version, 'ignored.txt')), {
    code: 'ENOENT',
  });
});

test('node-gyp still rejects a download with the wrong checksum', async (t) => {
  const { command } = await installHeaders(t, { badChecksum: true });
  await assert.rejects(command, /checksum.*not match remote/s);
});

test('node-gyp still rejects a corrupt archive', async (t) => {
  const { command } = await installHeaders(t, { corrupt: true });
  await assert.rejects(command);
});

test('Capacitor extracts its templates using tar 8', async (t) => {
  const { root, archive } = await fixture(t);
  const { extractTemplate } = require('@capacitor/cli/dist/util/template.js');
  const output = join(root, 'capacitor');
  await extractTemplate(archive, output);
  assert.equal(
    await readFile(
      join(output, `node-v${version}`, 'include', 'node', 'node.h'),
      'utf8'
    ),
    '// header\n'
  );
});

test('electron-builder extracts its tool archives using tar 8', async (t) => {
  const { root, archive } = await fixture(t);
  const { extractArchive } = require('app-builder-lib/out/util/electronGet.js');
  const output = join(root, 'electron-builder');
  await extractArchive(archive, output);
  assert.equal(
    await readFile(join(output, 'include', 'node', 'node.h'), 'utf8'),
    '// header\n'
  );
});

test('the node-gyp patch is repeatable and rejects an unexpected installer', async () => {
  const source = await readFile(
    require.resolve('node-gyp/lib/install.js'),
    'utf8'
  );
  assert.equal(patchNodeGypSource(source), source);
  assert.throws(() => patchNodeGypSource('changed upstream source'), /review/);
});
