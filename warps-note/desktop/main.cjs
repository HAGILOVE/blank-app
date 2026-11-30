// WARPS Note desktop shell (Windows). Serves the web app from a private app:// origin so
// IndexedDB storage is stable, ES modules load, and the page stays sandboxed.
const { app, BrowserWindow, protocol, net, shell, ipcMain, Menu } = require('electron');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const WWW = path.join(__dirname, 'www');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 380, minHeight: 500,
    title: 'WARPS Note', icon: path.join(__dirname, 'icon.png'), backgroundColor: '#f5f6fa', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  win.loadURL('app://warps/index.html');
  // External links open in the default browser; blank popups (print preview) stay in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url === '' || url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true } };
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (p === '/' || p === '') p = '/index.html';
    const file = path.normalize(path.join(WWW, p));
    if (!file.startsWith(WWW)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  Menu.setApplicationMenu(null);
  createWindow();
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

// Google sign-in for desktop: OAuth 2.0 authorization code + PKCE with a loopback redirect,
// opened in the user's default browser (Google blocks sign-in inside embedded browsers).
// Needs an OAuth client of type "Desktop app"; Google issues it a client secret that is not confidential.
ipcMain.handle('google-auth', async (_e, { clientId, clientSecret, scopes }) => {
  if (!clientId) throw new Error('Google 데스크톱 OAuth 클라이언트 ID가 필요합니다.');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  const { code, redirectUri } = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/') { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get('code') && u.searchParams.get('state') === state;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;text-align:center;padding:60px">${ok ? '<h2>로그인 완료</h2><p>WARPS Note로 돌아가세요. 이 창은 닫아도 됩니다.</p>' : '<h2>로그인 실패</h2><p>다시 시도하세요.</p>'}</body>`);
      clearTimeout(timer); server.close();
      if (ok) resolve({ code: u.searchParams.get('code'), redirectUri: `http://127.0.0.1:${port}` });
      else reject(new Error(u.searchParams.get('error') || '로그인이 취소되었습니다'));
    });
    let port = 0;
    const timer = setTimeout(() => { server.close(); reject(new Error('로그인 시간이 초과되었습니다')); }, 5 * 60 * 1000);
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      const p = new URLSearchParams({ client_id: clientId, redirect_uri: `http://127.0.0.1:${port}`, response_type: 'code', scope: scopes.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state, prompt: 'select_account' });
      shell.openExternal(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
    });
  });
  const body = new URLSearchParams({ code, client_id: clientId, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  if (clientSecret) body.set('client_secret', clientSecret);
  const r = await net.fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error(`Google 토큰 발급 실패: ${j.error_description || j.error || r.status}`);
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  return { token: j.access_token, expiresIn: Math.max(60, (j.expires_in || 3600) - 300) };
});
