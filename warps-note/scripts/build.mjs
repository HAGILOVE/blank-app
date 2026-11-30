// Build: copy the web app into www/ and bundle third-party modules (Anthropic SDK, KaTeX, Capacitor plugins)
// into www/vendor/ as browser ES modules. www/ is what GitHub Pages and the Android app ship.
import { build } from 'esbuild';
import { cpSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'vendor'), { recursive: true });

for (const f of ['index.html', 'manifest.webmanifest', 'sw.js']) cpSync(join(root, f), join(out, f));
for (const d of ['css', 'icons']) cpSync(join(root, d), join(out, d), { recursive: true });
mkdirSync(join(out, 'js'));
for (const f of readdirSync(join(root, 'js'))) if (f.endsWith('.js')) cpSync(join(root, 'js', f), join(out, 'js', f));

await build({
  entryPoints: { anthropic: 'js/vendor-src/anthropic.js', katex: 'js/vendor-src/katex.js', native: 'js/vendor-src/native.js' },
  absWorkingDir: root, outdir: join(out, 'vendor'), bundle: true, format: 'esm', minify: true, target: 'es2020', platform: 'browser',
  legalComments: 'none', logLevel: 'warning',
});
// KaTeX stylesheet + fonts (offline formula rendering)
cpSync(join(root, 'node_modules/katex/dist/katex.min.css'), join(out, 'vendor/katex.min.css'));
cpSync(join(root, 'node_modules/katex/dist/fonts'), join(out, 'vendor/fonts'), { recursive: true });
console.log('built www/');
