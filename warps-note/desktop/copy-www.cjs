// Copies the built web app (../www, produced by `npm run build` in warps-note/) into this package.
const fs = require('node:fs'); const path = require('node:path');
const src = path.join(__dirname, '..', 'www'), dst = path.join(__dirname, 'www');
if (!fs.existsSync(path.join(src, 'index.html'))) { console.error('Run `npm run build` in warps-note/ first.'); process.exit(1); }
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
fs.rmSync(path.join(dst, 'sw.js'), { force: true }); // no service worker in the desktop app
console.log('copied www/');
