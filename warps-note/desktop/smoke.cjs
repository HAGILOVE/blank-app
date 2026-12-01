// CI smoke test: launch the packaged Windows app and check the UI works end to end.
const { _electron } = require('playwright-core');
const path = require('node:path');
(async () => {
  const exe = path.join(__dirname, 'dist', 'win-unpacked', 'WARPS Note.exe');
  const app = await _electron.launch({ executablePath: exe });
  const w = await app.firstWindow();
  const errors = []; w.on('pageerror', (e) => errors.push(e.message));
  await w.waitForSelector('.nav-item', { timeout: 60000 });
  // first-run guide appears on a fresh install: go through it like a user would
  await w.waitForSelector('.onboard', { timeout: 10000 }); await w.click('.onboard .btn.ghost'); await w.waitForTimeout(400);
  await w.click('#fab'); await w.click('text=텍스트 노트');
  await w.fill('.title-input', '데스크톱 테스트'); await w.click('.rich-area'); await w.keyboard.type('Windows 앱에서 작성');
  await w.click('button[aria-label="뒤로"]'); await w.waitForSelector('.note-card');
  // the reported scenario, in the packaged app with real mouse input: draw -> partial eraser -> draw -> back
  await w.click('#fab'); await w.click('text=손글씨 / 그림'); await w.waitForSelector('.sketch-wrap canvas'); await w.waitForTimeout(600);
  const box = await w.locator('.sketch-wrap').boundingBox();
  const stroke = async (y) => { await w.mouse.move(box.x + 150, box.y + y); await w.mouse.down(); await w.mouse.move(box.x + 400, box.y + y + 10, { steps: 12 }); await w.mouse.up(); };
  await stroke(80); await stroke(130);
  await w.click('button[aria-label^="부분 지우개"]'); await w.mouse.move(box.x + 250, box.y + 60); await w.mouse.down(); await w.mouse.move(box.x + 250, box.y + 160, { steps: 8 }); await w.mouse.up();
  await w.click('button[aria-label^="펜"]'); await stroke(200);
  await w.waitForFunction(() => document.querySelector('.save-state')?.textContent.includes('저장됨'), null, { timeout: 15000 });
  const sk = await w.evaluate(() => { const pad = window.__warps.open.pad; const d = pad.ink.getContext('2d').getImageData(0, 0, pad.ink.width, pad.ink.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return { strokes: pad.data.strokes.length, inkPixels: n }; });
  await w.click('button[aria-label="뒤로"]'); await w.waitForFunction(() => !window.__warps.open, null, { timeout: 10000 });
  console.log('SKETCH', JSON.stringify(sk));
  if (sk.strokes !== 4 || sk.inkPixels < 500) { console.error('SMOKE FAIL sketch', sk); process.exit(1); }
  const info = await w.evaluate(() => ({ url: location.href, desktop: !!window.warpsDesktop, notes: window.__warps.notes.length }));
  await w.screenshot({ path: path.join(__dirname, 'dist', 'smoke.png') });
  console.log('SMOKE', JSON.stringify(info), 'errors:', errors.length ? errors : 'none');
  await app.close();
  if (!info.desktop || info.notes !== 2 || errors.length) process.exit(1);
})().catch((e) => { console.error('SMOKE FAIL', e); process.exit(1); });
