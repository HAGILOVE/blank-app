// Note locking: PBKDF2-SHA256 (310k) -> AES-GCM-256. The master password never leaves the device
// and is never stored; only a salt + an encrypted verifier are kept.
import { b64 } from './util.js';
const enc = new TextEncoder(), dec = new TextDecoder();
const ITER = 310000;
const VERIFIER = 'WARPS-NOTE-OK';

export async function deriveKey(password, saltB64, iterations = ITER) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64.dec(saltB64), iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function encryptJSON(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return { iv: b64.enc(iv), ct: b64.enc(ct) };
}
export async function decryptJSON(key, box) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.dec(box.iv) }, key, b64.dec(box.ct));
  return JSON.parse(dec.decode(pt));
}
export async function createMaster(password) {
  const salt = b64.enc(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveKey(password, salt);
  return { master: { salt, iter: ITER, check: await encryptJSON(key, VERIFIER) }, key };
}
export async function verifyMaster(master, password) {
  try {
    const key = await deriveKey(password, master.salt, master.iter || ITER);
    return (await decryptJSON(key, master.check)) === VERIFIER ? key : null;
  } catch { return null; }
}
