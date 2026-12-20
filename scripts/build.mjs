// Static build for Vercel: copies public/, shared/, and the vendored Three.js files into dist/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

fs.cpSync(path.join(ROOT, 'public'), DIST, { recursive: true });
fs.cpSync(path.join(ROOT, 'shared'), path.join(DIST, 'shared'), { recursive: true });
fs.cpSync(path.join(ROOT, 'node_modules/three/build'), path.join(DIST, 'vendor/three'), { recursive: true });
fs.cpSync(path.join(ROOT, 'node_modules/three/examples/jsm'), path.join(DIST, 'vendor/three/addons'), { recursive: true });

console.log('Built static assets into dist/');
