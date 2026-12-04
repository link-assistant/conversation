import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// tar 8 consumes an async iterable rather than returning a writable stream.
// Keep node-gyp's pipeline (including checksum and error handling), and pass
// its final async iterable to tar. Remove this patch and the node-gyp pin when
// upstream supports tar 8: https://github.com/nodejs/node-gyp/blob/main/lib/install.js
export function patchNodeGypSource(source) {
  const original = '              tar.extract({\n                strip: 1,';
  const patched =
    '              async (input) => tar.extract({\n                input,\n                strip: 1,';

  if (source.includes(patched)) {
    return source;
  }
  if (source.split(original).length !== 2) {
    throw new Error(
      'node-gyp archive installer changed; review its tar 8 compatibility before updating the pin.'
    );
  }
  return source.replace(original, patched);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const require = createRequire(import.meta.url);
  const target = require.resolve('node-gyp/lib/install.js');
  const source = readFileSync(target, 'utf8');
  const patched = patchNodeGypSource(source.replaceAll('\r\n', '\n'));
  if (patched !== source) {
    writeFileSync(target, patched);
  }
  console.log('node-gyp header downloads support tar 8 async input.');
}
