import type { AuthUser } from '../../src/types';
import {
  nowTimestamp,
  parseCookies,
  randomHex,
  sbRest,
  sha256Hex,
  timingSafeEqualStr,
  type SbConfig,
} from './env';

export const SESSION_COOKIE_NAME = 'f2_session';
export const GUEST_COOKIE_NAME = 'f2_guest_id';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GUEST_TTL_SEC = 365 * 24 * 60 * 60;
const PBKDF2_ITERATIONS = 100_000;

interface DbUser {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  created_at: string;
}

interface DbSession {
  token_hash: string;
  user_id: string;
  created_at: number;
  expires_at: number;
}

function toPublicUser(u: DbUser): AuthUser {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    createdAt: u.created_at,
  };
}

function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

async function derivePbkdf2Hex(password: string, saltHex: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const saltBytes = new Uint8Array(saltHex.length / 2);
  for (let i = 0; i < saltBytes.length; i++) {
    saltBytes[i] = parseInt(saltHex.slice(i * 2, i * 2 + 2), 16);
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  const out = new Uint8Array(bits);
  let hex = '';
  for (let i = 0; i < out.length; i++) hex += out[i].toString(16).padStart(2, '0');
  return hex;
}

async function hashPassword(password: string): Promise<string> {
  const saltHex = randomHex(16);
  const hashHex = await derivePbkdf2Hex(password, saltHex, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${saltHex}$${hashHex}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iter = Number(parts[1]);
  const saltHex = parts[2];
  const expectedHex = parts[3];
  if (!Number.isFinite(iter) || iter < 1000 || !saltHex || !expectedHex) return false;
  const actualHex = await derivePbkdf2Hex(password, saltHex, iter);
  return timingSafeEqualStr(actualHex, expectedHex);
}

export function buildSessionCookie(rawToken: string, request: Request): string {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const url = new URL(request.url);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (url.protocol === 'https:') parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(request: Request): string {
  const url = new URL(request.url);
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly', 'SameSite=Lax'];
  if (url.protocol === 'https:') parts.push('Secure');
  return parts.join('; ');
}

export function buildGuestCookie(guestId: string, request: Request): string {
  const url = new URL(request.url);
  const parts = [
    `${GUEST_COOKIE_NAME}=${encodeURIComponent(guestId)}`,
    'Path=/',
    `Max-Age=${GUEST_TTL_SEC}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (url.protocol === 'https:') parts.push('Secure');
  return parts.join('; ');
}

export interface ChatOwnerInfo {
  ownerKey: string;
  user: AuthUser | null;
  setGuestCookie?: string;
}

export async function resolveChatOwner(cfg: SbConfig, request: Request): Promise<ChatOwnerInfo> {
  const user = await getAuthUser(cfg, request).catch(() => null);
  if (user) {
    return { ownerKey: `user:${user.id}`, user };
  }
  const cookies = parseCookies(request.headers.get('Cookie'));
  const existing = (cookies[GUEST_COOKIE_NAME] || '').trim();
  if (/^[a-f0-9]{16,64}$/i.test(existing)) {
    return { ownerKey: `guest:${existing}`, user: null };
  }
  const freshId = randomHex(16);
  return {
    ownerKey: `guest:${freshId}`,
    user: null,
    setGuestCookie: buildGuestCookie(freshId, request),
  };
}

export async function getAuthUser(cfg: SbConfig, request: Request): Promise<AuthUser | null> {
  if (!cfg.enabled) return null;
  const cookies = parseCookies(request.headers.get('Cookie'));
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = await sha256Hex(rawToken);
  const sessions = await sbRest<DbSession[]>(
    cfg,
    `f2_sessions?token_hash=eq.${encodeURIComponent(tokenHash)}&select=token_hash,user_id,expires_at&limit=1`
  );
  const session = sessions?.[0];
  if (!session || session.expires_at <= Date.now()) return null;

  const users = await sbRest<DbUser[]>(
    cfg,
    `f2_users?id=eq.${encodeURIComponent(session.user_id)}&select=id,name,email,created_at&limit=1`
  );
  const user = users?.[0];
  return user ? toPublicUser(user) : null;
}

export async function registerUser(
  cfg: SbConfig,
  input: { name?: unknown; email?: unknown; password?: unknown }
): Promise<{ ok: true; user: AuthUser; token: string } | { ok: false; status: number; error: string }> {
  const email = normalizeEmail(String(input.email || ''));
  const rawName = String(input.name || '').trim();
  const password = String(input.password || '');

  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Please enter a valid email address.' };
  }
  if (password.length < 6) {
    return { ok: false, status: 400, error: 'Password must be at least 6 characters long.' };
  }
  if (password.length > 200) {
    return { ok: false, status: 400, error: 'Password is too long (max 200 characters).' };
  }

  const existing = await sbRest<Array<{ id: string }>>(
    cfg,
    `f2_users?email=eq.${encodeURIComponent(email)}&select=id&limit=1`
  );
  if (existing && existing.length > 0) {
    return { ok: false, status: 409, error: 'An account with this email already exists.' };
  }

  const user: DbUser = {
    id: crypto.randomUUID().replace(/-/g, '').slice(0, 16),
    name: rawName ? rawName.slice(0, 80) : email.split('@')[0].slice(0, 80),
    email,
    password_hash: await hashPassword(password),
    created_at: nowTimestamp(),
  };

  await sbRest(cfg, 'f2_users', {
    method: 'POST',
    prefer: 'return=minimal',
    body: JSON.stringify(user),
  });

  const token = randomHex(32);
  const now = Date.now();
  await sbRest(cfg, 'f2_sessions', {
    method: 'POST',
    prefer: 'return=minimal',
    body: JSON.stringify({
      token_hash: await sha256Hex(token),
      user_id: user.id,
      created_at: now,
      expires_at: now + SESSION_TTL_MS,
    } satisfies DbSession),
  });

  return { ok: true, user: toPublicUser(user), token };
}

export async function loginUser(
  cfg: SbConfig,
  input: { email?: unknown; password?: unknown }
): Promise<{ ok: true; user: AuthUser; token: string } | { ok: false; status: number; error: string }> {
  const email = normalizeEmail(String(input.email || ''));
  const password = String(input.password || '');

  if (!email || !password) {
    return { ok: false, status: 400, error: 'Email and password are required.' };
  }

  const users = await sbRest<DbUser[]>(
    cfg,
    `f2_users?email=eq.${encodeURIComponent(email)}&select=id,name,email,password_hash,created_at&limit=1`
  );
  const user = users?.[0];
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }

  const token = randomHex(32);
  const now = Date.now();
  await sbRest(cfg, 'f2_sessions', {
    method: 'POST',
    prefer: 'return=minimal',
    body: JSON.stringify({
      token_hash: await sha256Hex(token),
      user_id: user.id,
      created_at: now,
      expires_at: now + SESSION_TTL_MS,
    } satisfies DbSession),
  });

  return { ok: true, user: toPublicUser(user), token };
}

export async function logoutUser(cfg: SbConfig, request: Request): Promise<void> {
  if (!cfg.enabled) return;
  const cookies = parseCookies(request.headers.get('Cookie'));
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return;
  const tokenHash = await sha256Hex(rawToken);
  await sbRest(cfg, `f2_sessions?token_hash=eq.${encodeURIComponent(tokenHash)}`, {
    method: 'DELETE',
    prefer: 'return=minimal',
  }).catch(() => {});
}
