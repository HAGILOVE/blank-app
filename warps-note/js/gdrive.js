// Google account + Google Drive (appDataFolder) sync via Google Identity Services token flow.
// Requires an OAuth 2.0 Web Client ID whose "Authorized JavaScript origins" include this app's origin.
const SCOPES = 'https://www.googleapis.com/auth/drive.appdata openid email profile';
const FILE = 'warps-note-sync.json';
let tokenClient = null, token = null, expiresAt = 0, gisLoaded = null;

function loadGIS() {
  if (gisLoaded) return gisLoaded;
  gisLoaded = new Promise((res, rej) => {
    if (window.google?.accounts?.oauth2) return res();
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => res(); s.onerror = () => { gisLoaded = null; rej(new Error('Google 로그인 스크립트를 불러오지 못했습니다 (오프라인?)')); };
    document.head.append(s);
  });
  return gisLoaded;
}

export const gdrive = {
  isSignedIn: () => !!token && Date.now() < expiresAt - 60_000,
  async signIn(clientId, { prompt = '' } = {}) {
    if (!clientId) throw new Error('설정 > 동기화에서 Google OAuth Client ID를 먼저 입력하세요.');
    await loadGIS();
    return new Promise((res, rej) => {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: clientId, scope: SCOPES,
        callback: (r) => { if (r.error) return rej(new Error(r.error_description || r.error)); token = r.access_token; expiresAt = Date.now() + (Number(r.expires_in) || 3600) * 1000; res(token); },
        error_callback: (e) => rej(new Error(e?.message || e?.type || '로그인이 취소되었습니다')),
      });
      tokenClient.requestAccessToken({ prompt });
    });
  },
  setToken(t, expiresInSec = 3300) { token = t; expiresAt = Date.now() + expiresInSec * 1000; },
  signOut() { if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke?.(token, () => {}); token = null; expiresAt = 0; },
  async api(url, opts = {}) {
    if (!this.isSignedIn()) throw Object.assign(new Error('Google 로그인이 필요합니다'), { code: 'auth' });
    const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
    if (r.status === 401) { token = null; throw Object.assign(new Error('Google 인증이 만료되었습니다. 다시 연결하세요.'), { code: 'auth' }); }
    if (!r.ok) throw new Error(`Google API 오류 ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r;
  },
  async userInfo() { return (await this.api('https://www.googleapis.com/oauth2/v3/userinfo')).json(); },
  async findFile() {
    const q = encodeURIComponent(`name='${FILE}' and trashed=false`);
    const j = await (await this.api(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime,size)`)).json();
    return j.files?.[0] || null;
  },
  async download(id) { return (await this.api(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`)).json(); },
  // Resumable upload: works for payloads > 5 MB (photos / handwriting)
  async upload(obj, id) {
    const body = JSON.stringify(obj);
    const url = id ? `https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=resumable` : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';
    const init = await this.api(url, { method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json' }, body: JSON.stringify(id ? {} : { name: FILE, parents: ['appDataFolder'] }) });
    const loc = init.headers.get('Location'); if (!loc) throw new Error('업로드 세션을 만들 수 없습니다');
    const r = await fetch(loc, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
    if (!r.ok) throw new Error(`업로드 실패 ${r.status}`);
    return r.json();
  },
  async deleteRemote() { const f = await this.findFile(); if (f) await this.api(`https://www.googleapis.com/drive/v3/files/${f.id}`, { method: 'DELETE' }); },
};

// Last-write-wins merge per note with tombstones for deletions.
export function mergeData(local, remote) {
  const tomb = { ...(remote.tombstones || {}), ...(local.tombstones || {}) };
  for (const [id, t] of Object.entries(remote.tombstones || {})) tomb[id] = Math.max(t, local.tombstones?.[id] || 0);
  const byId = new Map();
  for (const n of [...(remote.notes || []), ...(local.notes || [])]) {
    const cur = byId.get(n.id); if (!cur || (n.updatedAt || 0) > (cur.updatedAt || 0)) byId.set(n.id, n);
  }
  const notes = [...byId.values()].filter((n) => !(tomb[n.id] && tomb[n.id] >= (n.updatedAt || 0)));
  const pick = (a, b) => ((a?.updatedAt || 0) >= (b?.updatedAt || 0) ? a : b);
  const folders = pick(local.foldersMeta, remote.foldersMeta);
  return { notes, tombstones: tomb, profile: pick(local.profile, remote.profile), foldersMeta: folders, master: local.master || remote.master };
}
