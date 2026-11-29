import { access, cp, lstat, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { URL } from 'node:url';

const source = new URL('../../geostart-mockup-v6/', import.meta.url);
const output = join(await realpath(new URL('../', import.meta.url)), 'dist');

await access(new URL('index.html', source));
const previousBuild = await lstat(output).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});
if (previousBuild && !previousBuild.isDirectory()) {
  throw new Error('web/dist must be a directory inside web');
}
await rm(output, { recursive: true, force: true });
await cp(source, output, { recursive: true, filter: (file) => basename(file) !== '.vite' });
