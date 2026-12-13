import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { VaultCredentialSummary } from '../types/bmo';

/**
 * Encrypted credential vault.
 *
 * - Native (Android/iOS): each credential is a separate SecureStore item, which
 *   is encrypted by the OS Keystore/Keychain. Secrets never touch AsyncStorage
 *   or the JS bundle.
 * - Web (preview only): AES-GCM via WebCrypto. The encryption key lives only in
 *   sessionStorage, so ciphertext left in localStorage becomes unreadable when
 *   the tab closes. This avoids persisting plaintext passwords on the web.
 *
 * The vault API intentionally never exposes secrets to the model. Only the
 * browser panel receives a secret, right before filling a login form on the
 * matching domain.
 */

const INDEX_KEY = 'bmo_vault_index_v1';
const ITEM_PREFIX = 'bmo_vault_item_v1_';
const WEB_CIPHER_KEY = 'bmo_vault_web_cipher_v1';
const WEB_SESSION_KEY = 'bmo_vault_web_session_key_v1';
const MAX_ITEM_LENGTH = 2000;

export interface VaultCredential {
  id: string;
  site: string;
  label: string;
  username: string;
  secret: string;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface SaveCredentialInput {
  site: string;
  label?: string;
  username: string;
  secret: string;
  notes?: string;
}

function makeId(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function canUseWebCrypto(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    typeof crypto !== 'undefined' &&
    typeof crypto.subtle !== 'undefined'
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Copies into a plain ArrayBuffer so WebCrypto typings accept the value. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

async function getWebKey(createIfMissing: boolean): Promise<CryptoKey | null> {
  if (!canUseWebCrypto()) return null;
  try {
    const stored = window.sessionStorage.getItem(WEB_SESSION_KEY);
    if (stored) {
      const raw = toArrayBuffer(base64ToBytes(stored));
      return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
        'encrypt',
        'decrypt',
      ]);
    }
    if (!createIfMissing) return null;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
      'encrypt',
      'decrypt',
    ]);
    const exported = new Uint8Array(await crypto.subtle.exportKey('raw', key));
    window.sessionStorage.setItem(WEB_SESSION_KEY, bytesToBase64(exported));
    return key;
  } catch {
    return null;
  }
}

async function webReadAll(): Promise<VaultCredential[]> {
  if (!canUseWebCrypto()) return [];
  try {
    const raw = window.localStorage.getItem(WEB_CIPHER_KEY);
    if (!raw) return [];
    const key = await getWebKey(false);
    if (!key) {
      // Ciphertext cannot be decrypted without the session key: drop it so a new
      // session starts clean instead of showing undecryptable data.
      window.localStorage.removeItem(WEB_CIPHER_KEY);
      return [];
    }
    const payload = JSON.parse(raw) as { iv?: string; data?: string };
    if (!payload.iv || !payload.data) return [];
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(payload.iv)) },
      key,
      toArrayBuffer(base64ToBytes(payload.data))
    );
    const parsed = JSON.parse(new TextDecoder().decode(decrypted)) as VaultCredential[];
    return Array.isArray(parsed) ? parsed.filter(isValidRecord) : [];
  } catch {
    return [];
  }
}

async function webWriteAll(items: VaultCredential[]): Promise<void> {
  if (!canUseWebCrypto()) {
    throw new Error('Criptografia web indisponível neste navegador.');
  }
  const key = await getWebKey(true);
  if (!key) throw new Error('Não foi possível criar a chave de criptografia da sessão.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(items));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(encoded)
  );
  window.localStorage.setItem(
    WEB_CIPHER_KEY,
    JSON.stringify({
      iv: bytesToBase64(iv),
      data: bytesToBase64(new Uint8Array(cipher)),
      updatedAt: Date.now(),
    })
  );
}

function isValidRecord(value: unknown): value is VaultCredential {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<VaultCredential>;
  return (
    typeof record.id === 'string' &&
    typeof record.site === 'string' &&
    typeof record.username === 'string' &&
    typeof record.secret === 'string'
  );
}

async function nativeReadIndex(): Promise<string[]> {
  try {
    const raw = await SecureStore.getItemAsync(INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

async function nativeWriteIndex(ids: string[]): Promise<void> {
  await SecureStore.setItemAsync(INDEX_KEY, JSON.stringify(ids), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

async function nativeReadItem(id: string): Promise<VaultCredential | null> {
  try {
    const raw = await SecureStore.getItemAsync(`${ITEM_PREFIX}${id}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isValidRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function nativeWriteItem(credential: VaultCredential): Promise<void> {
  const serialized = JSON.stringify(credential);
  if (serialized.length > MAX_ITEM_LENGTH) {
    throw new Error(
      'Credencial grande demais para o cofre seguro do dispositivo. Use um token mais curto.'
    );
  }
  await SecureStore.setItemAsync(`${ITEM_PREFIX}${credential.id}`, serialized, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

async function readAll(): Promise<VaultCredential[]> {
  if (Platform.OS === 'web') {
    return webReadAll();
  }
  const ids = await nativeReadIndex();
  const items: VaultCredential[] = [];
  const validIds: string[] = [];
  for (const id of ids) {
    const item = await nativeReadItem(id);
    if (item) {
      items.push(item);
      validIds.push(id);
    }
  }
  if (validIds.length !== ids.length) {
    await nativeWriteIndex(validIds);
  }
  return items;
}

async function writeAll(items: VaultCredential[]): Promise<void> {
  if (Platform.OS === 'web') {
    await webWriteAll(items);
    return;
  }
  const ids: string[] = [];
  for (const item of items) {
    await nativeWriteItem(item);
    ids.push(item.id);
  }
  await nativeWriteIndex(ids);
}

/**
 * Normalizes a site into a bare hostname (no scheme, path, port or leading www).
 * Throws when the value is not a plausible public hostname.
 */
export function normalizeSite(input: string): string {
  let value = input.trim().toLowerCase();
  if (!value) throw new Error('Informe o site (ex.: github.com).');
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  value = value.split(/[/?#]/)[0];
  const atIndex = value.lastIndexOf('@');
  if (atIndex >= 0) value = value.slice(atIndex + 1);
  value = value.replace(/:\d+$/, '');
  value = value.replace(/^www\./, '').replace(/\.$/, '');
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (!value || /\s/.test(value)) throw new Error('Site inválido. Use apenas o domínio, ex.: github.com.');
  if (!/^[a-z0-9.-]+$/.test(value)) {
    throw new Error('Site inválido. Use apenas letras, números, pontos e hífens.');
  }
  if (value.includes('.') && !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(value)) {
    throw new Error('Domínio inválido.');
  }
  return value;
}

export function hostFromUrl(url: string): string {
  return normalizeSite(url);
}

/** True when the current host is the saved site or one of its subdomains. */
export function siteMatchesHost(site: string, host: string): boolean {
  let stored: string;
  try {
    stored = normalizeSite(site);
  } catch {
    return false;
  }
  const cleanHost = host.trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!stored || !cleanHost) return false;
  return cleanHost === stored || cleanHost.endsWith(`.${stored}`);
}

export function maskUsername(username: string): string {
  const value = username.trim();
  if (!value) return '•••';
  if (value.length <= 2) return `${value[0] ?? ''}•`;
  const atIndex = value.indexOf('@');
  if (atIndex > 0) {
    const name = value.slice(0, atIndex);
    const domain = value.slice(atIndex + 1);
    return `${name.slice(0, 2)}•••@${domain}`;
  }
  return `${value.slice(0, 2)}•••${value.slice(-1)}`;
}

export async function listCredentialSummaries(): Promise<VaultCredentialSummary[]> {
  const items = await readAll();
  return items
    .map((item) => ({
      id: item.id,
      site: item.site,
      label: item.label || item.site,
      usernameMasked: maskUsername(item.username),
      updatedAt: item.updatedAt,
      lastUsedAt: item.lastUsedAt,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Internal use only: returns the full credential (including secret). */
export async function findCredentialForUrl(url: string): Promise<VaultCredential | null> {
  let host: string;
  try {
    host = hostFromUrl(url);
  } catch {
    return null;
  }
  const items = await readAll();
  const matches = items.filter((item) => siteMatchesHost(item.site, host));
  if (matches.length === 0) return null;
  matches.sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  return matches[0];
}

export async function getCredentialById(id: string): Promise<VaultCredential | null> {
  const items = await readAll();
  return items.find((item) => item.id === id) ?? null;
}

/** Internal use only: used to block accidental secret exfiltration. */
export async function getKnownSecrets(): Promise<string[]> {
  const items = await readAll();
  return items.map((item) => item.secret).filter((secret) => secret.length >= 4);
}

export async function saveCredential(input: SaveCredentialInput): Promise<VaultCredential> {
  const site = normalizeSite(input.site);
  const username = input.username.trim();
  const secret = input.secret;
  if (!username) throw new Error('Informe o usuário/e-mail.');
  if (!secret) throw new Error('Informe a senha ou token.');

  const items = await readAll();
  const now = Date.now();
  const existing = items.find(
    (item) => item.site === site && item.username.toLowerCase() === username.toLowerCase()
  );

  const credential: VaultCredential = existing
    ? {
        ...existing,
        label: input.label?.trim() || existing.label || site,
        secret,
        notes: input.notes ?? existing.notes,
        updatedAt: now,
      }
    : {
        id: makeId(),
        site,
        label: input.label?.trim() || site,
        username,
        secret,
        notes: input.notes,
        createdAt: now,
        updatedAt: now,
      };

  const next = existing
    ? items.map((item) => (item.id === credential.id ? credential : item))
    : [...items, credential];
  await writeAll(next);
  return credential;
}

export async function markCredentialUsed(id: string): Promise<void> {
  try {
    const items = await readAll();
    const target = items.find((item) => item.id === id);
    if (!target) return;
    target.lastUsedAt = Date.now();
    await writeAll(items);
  } catch {
    // Usage timestamps are best-effort and must never break a login.
  }
}

export async function deleteCredential(id: string): Promise<void> {
  if (Platform.OS === 'web') {
    const items = await readAll();
    await writeAll(items.filter((item) => item.id !== id));
    return;
  }
  const ids = await nativeReadIndex();
  try {
    await SecureStore.deleteItemAsync(`${ITEM_PREFIX}${id}`);
  } catch {
    // Ignore missing item.
  }
  await nativeWriteIndex(ids.filter((itemId) => itemId !== id));
}

export async function clearCredentialVault(): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      window.localStorage.removeItem(WEB_CIPHER_KEY);
      window.sessionStorage.removeItem(WEB_SESSION_KEY);
    } catch {
      // Ignore storage errors.
    }
    return;
  }
  const ids = await nativeReadIndex();
  for (const id of ids) {
    try {
      await SecureStore.deleteItemAsync(`${ITEM_PREFIX}${id}`);
    } catch {
      // Ignore missing item.
    }
  }
  try {
    await SecureStore.deleteItemAsync(INDEX_KEY);
  } catch {
    // Ignore missing index.
  }
  // Defensive cleanup of any orphan item key that AsyncStorage may have held
  // from older builds (secrets were never stored there, but keep it tidy).
  try {
    await AsyncStorage.removeItem('bmo_credentials_v0');
  } catch {
    // Ignore.
  }
}
