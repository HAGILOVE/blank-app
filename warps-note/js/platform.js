// Platform layer: same app code runs as a web PWA and as the Capacitor Android app.
// On Android, native plugins replace browser features that WebView lacks (downloads, share,
// Google OAuth popups, background alarms, external links).
export const isNative = !!(window.Capacitor?.isNativePlatform?.());
export const isDesktop = !!window.warpsDesktop; // Windows app (Electron)
export async function desktopGoogleToken(clientId, clientSecret, scopes) {
  return window.warpsDesktop.googleAuth({ clientId, clientSecret, scopes });
}
let nativeP = null;
export const native = () => (nativeP ||= import('../vendor/native.js'));

export async function saveFile(name, blob) {
  if (!isNative) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return;
  }
  const { Filesystem, Directory, Share } = await native();
  const data = await blobToBase64(blob);
  const res = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache });
  // Share sheet lets the user save to Files/Drive or send to another app
  await Share.share({ title: name, files: [res.uri], dialogTitle: '저장 / 공유' });
}
export async function shareText(title, text) {
  if (isNative) { const { Share } = await native(); await Share.share({ title, text, dialogTitle: '공유' }); return true; }
  if (navigator.share) { try { await navigator.share({ title, text }); } catch { /* cancelled */ } return true; }
  return false;
}
export async function openExternal(url) {
  if (isNative) { const { Browser } = await native(); await Browser.open({ url }); } else window.open(url, '_blank', 'noopener');
}
export function blobToBase64(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
}

// ---------- clipboard (explicit paste button; works even when the keyboard's clipboard panel can't insert) ----------
// Returns { text } or { image: dataURL } or null
export async function readClipboard() {
  if (isNative) {
    const { Clipboard } = await native();
    const r = await Clipboard.read();
    if (!r?.value) return null;
    if (String(r.type || '').startsWith('image/') || String(r.value).startsWith('data:image/')) return { image: r.value.startsWith('data:') ? r.value : `data:${r.type};base64,${r.value}` };
    return { text: r.value };
  }
  if (navigator.clipboard?.read) {
    try {
      for (const item of await navigator.clipboard.read()) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) { const b = await item.getType(imgType); return { image: await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); }) }; }
        if (item.types.includes('text/html')) return { html: await (await item.getType('text/html')).text(), text: item.types.includes('text/plain') ? await (await item.getType('text/plain')).text() : '' };
        if (item.types.includes('text/plain')) return { text: await (await item.getType('text/plain')).text() };
      }
    } catch { /* permission denied -> try readText */ }
  }
  if (navigator.clipboard?.readText) return { text: await navigator.clipboard.readText() };
  return null;
}

// ---------- reminders: exact native alarms on Android ----------
const notifId = (noteId) => { let h = 0; for (const c of noteId) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 2000000000 + 1; };
export async function scheduleReminder(note) {
  if (!isNative) return;
  const { LocalNotifications } = await native();
  const id = notifId(note.id);
  try { await LocalNotifications.cancel({ notifications: [{ id }] }); } catch { /* none */ }
  const r = note.reminder;
  if (!r || r.done || note.trashedAt || r.at < Date.now()) return;
  const perm = await LocalNotifications.checkPermissions();
  if (perm.display !== 'granted' && (await LocalNotifications.requestPermissions()).display !== 'granted') return;
  const every = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.repeat];
  await LocalNotifications.schedule({ notifications: [{
    id, title: `⏰ ${note.title || '노트 알림'}`, body: note.locked ? '🔒 잠긴 노트' : (note.preview || '').slice(0, 120),
    schedule: every ? { at: new Date(r.at), every, allowWhileIdle: true } : { at: new Date(r.at), allowWhileIdle: true },
    extra: { noteId: note.id },
  }] });
}
export async function cancelReminder(noteId) {
  if (!isNative) return;
  const { LocalNotifications } = await native();
  try { await LocalNotifications.cancel({ notifications: [{ id: notifId(noteId) }] }); } catch { /* none */ }
}

// ---------- Google sign-in (native account picker; WebView can't run Google's OAuth popup) ----------
let socialInit = null;
export async function nativeGoogleToken(webClientId, scopes) {
  const { SocialLogin } = await native();
  if (!socialInit) socialInit = SocialLogin.initialize({ google: { webClientId } });
  await socialInit;
  const { result } = await SocialLogin.login({ provider: 'google', options: { scopes } });
  const token = result?.accessToken?.token;
  if (!token) throw new Error('Google 접근 토큰을 받지 못했습니다. Cloud Console의 Android OAuth 클라이언트(패키지명·SHA-1)를 확인하세요.');
  return { token, expiresIn: 3300, profile: result.profile };
}
export async function nativeGoogleLogout() { try { const { SocialLogin } = await native(); await SocialLogin.logout({ provider: 'google' }); } catch { /* ignore */ } }

// ---------- app lifecycle hooks ----------
export async function initNative({ onBack, onShare, onNotificationTap, theme }) {
  if (!isNative) return;
  const { App, LocalNotifications, WarpsNative, StatusBar, Style } = await native();
  App.addListener('backButton', () => { if (!onBack()) App.minimizeApp(); });
  LocalNotifications.addListener('localNotificationActionPerformed', (e) => onNotificationTap(e.notification?.extra?.noteId));
  WarpsNative.addListener('shareReceived', (d) => onShare(d));
  try { const p = await WarpsNative.getPendingShare(); if (p?.kind) onShare(p); } catch { /* none */ }
  setStatusBar(theme);
}
export async function setStatusBar({ dark, color }) {
  if (!isNative) return;
  try { const { StatusBar, Style } = await native(); await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }); await StatusBar.setBackgroundColor({ color }); } catch { /* older Android */ }
}
