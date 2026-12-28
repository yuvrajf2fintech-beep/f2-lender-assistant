import crypto from 'crypto';
import path from 'path';
import type express from 'express';
import type { AuthUser } from '../src/types.ts';
import { atomicWriteJson, nowTimestamp, safeReadJson } from './storage.ts';

export const AUTH_FILE = path.resolve(process.cwd(), 'auth.json');
export const SESSION_COOKIE_NAME = 'f2_session';
export const GUEST_COOKIE_NAME = 'f2_guest_id';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const GUEST_TTL_SEC = 365 * 24 * 60 * 60; // 1 year

interface StoredUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

interface StoredSession {
  tokenHash: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
}

interface AuthStore {
  users: StoredUser[];
  sessions: StoredSession[];
}

export interface AuthenticatedRequest extends express.Request {
  authUser?: AuthUser;
}

function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function toPublicUser(u: StoredUser): AuthUser {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    createdAt: u.createdAt,
  };
}

function loadStore(): AuthStore {
  const raw = safeReadJson<Partial<AuthStore>>(AUTH_FILE, { users: [], sessions: [] });
  const now = Date.now();
  const users = Array.isArray(raw.users) ? raw.users : [];
  const sessions = (Array.isArray(raw.sessions) ? raw.sessions : []).filter(
    (s) => s && typeof s.tokenHash === 'string' && typeof s.userId === 'string' && s.expiresAt > now
  );
  return { users, sessions };
}

function saveStore(store: AuthStore) {
  const now = Date.now();
  const cleaned: AuthStore = {
    users: store.users,
    sessions: store.sessions.filter((s) => s.expiresAt > now),
  };
  atomicWriteJson(AUTH_FILE, cleaned);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isSecureRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function setSessionCookie(req: express.Request, res: express.Response, rawToken: string) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: express.Request, res: express.Response) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function resolveChatOwner(req: express.Request, res: express.Response): {
  ownerKey: string;
  user: AuthUser | null;
} {
  const user = getAuthUser(req);
  if (user) {
    return { ownerKey: `user:${user.id}`, user };
  }
  const cookies = parseCookies(req.headers.cookie);
  const existing = (cookies[GUEST_COOKIE_NAME] || '').trim();
  if (/^[a-f0-9]{16,64}$/i.test(existing)) {
    return { ownerKey: `guest:${existing}`, user: null };
  }
  const freshId = crypto.randomBytes(16).toString('hex');
  const parts = [
    `${GUEST_COOKIE_NAME}=${encodeURIComponent(freshId)}`,
    'Path=/',
    `Max-Age=${GUEST_TTL_SEC}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
  return { ownerKey: `guest:${freshId}`, user: null };
}

function getRawTokenFromReq(req: express.Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) return cookieToken;
  return null;
}

export function getAuthUser(req: express.Request): AuthUser | null {
  const rawToken = getRawTokenFromReq(req);
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const store = loadStore();
  const session = store.sessions.find((s) => s.tokenHash === tokenHash);
  if (!session) return null;
  const user = store.users.find((u) => u.id === session.userId);
  if (!user) return null;
  return toPublicUser(user);
}

export function registerUser(input: {
  name?: unknown;
  email?: unknown;
  password?: unknown;
}): { ok: true; user: AuthUser; token: string } | { ok: false; status: number; error: string } {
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

  const name = rawName ? rawName.slice(0, 80) : email.split('@')[0].slice(0, 80);

  const store = loadStore();
  if (store.users.some((u) => u.email === email)) {
    return { ok: false, status: 409, error: 'An account with this email already exists.' };
  }

  const user: StoredUser = {
    id: crypto.randomUUID().replace(/-/g, '').slice(0, 16),
    name,
    email,
    passwordHash: hashPassword(password),
    createdAt: nowTimestamp(),
  };

  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  store.users.push(user);
  store.sessions.push({
    tokenHash: hashToken(token),
    userId: user.id,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  saveStore(store);

  return { ok: true, user: toPublicUser(user), token };
}

export function loginUser(input: {
  email?: unknown;
  password?: unknown;
}): { ok: true; user: AuthUser; token: string } | { ok: false; status: number; error: string } {
  const email = normalizeEmail(String(input.email || ''));
  const password = String(input.password || '');

  if (!email || !password) {
    return { ok: false, status: 400, error: 'Email and password are required.' };
  }

  const store = loadStore();
  const user = store.users.find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }

  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  store.sessions.push({
    tokenHash: hashToken(token),
    userId: user.id,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  saveStore(store);

  return { ok: true, user: toPublicUser(user), token };
}

export function logoutRequest(req: express.Request) {
  const rawToken = getRawTokenFromReq(req);
  if (!rawToken) return;
  const tokenHash = hashToken(rawToken);
  const store = loadStore();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.tokenHash !== tokenHash);
  if (store.sessions.length !== before) {
    saveStore(store);
  }
}

export function requireAuth(req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({
      error: 'Authentication required. Please sign in or register to modify the Knowledge Base or add raw files.',
      code: 'AUTH_REQUIRED',
    });
    return;
  }
  req.authUser = user;
  next();
}
