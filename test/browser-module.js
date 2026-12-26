// Loads a module of the browser app under Node. Its imports start at the root of the site
// ('/shared/…'), so public/ is copied to a temporary folder with those pointing at the files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = pathToFileURL(path.join(ROOT, 'shared')).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-browser-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
for (const f of fs.readdirSync(path.join(ROOT, 'public'), { recursive: true })) {
  if (!f.endsWith('.js')) continue;
  fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(ROOT, 'public', f), 'utf8').replace(/(['"])\/shared\//g, `$1${SHARED}/`));
}

/** @param {string} file  relative to public/, e.g. 'share.js' */
export const browserModule = (file) => import(pathToFileURL(path.join(dir, file)).href);
