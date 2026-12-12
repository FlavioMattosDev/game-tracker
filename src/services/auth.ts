import {
  acceptInvite as identityAcceptInvite,
  getSettings as identityGetSettings,
  getUser as identityGetUser,
  handleAuthCallback as identityHandleAuthCallback,
  hydrateSession as identityHydrateSession,
  login as identityLogin,
  logout as identityLogout,
  oauthLogin as identityOauthLogin,
  onAuthChange as identityOnAuthChange,
  requestPasswordRecovery as identityRequestRecovery,
  signup as identitySignup,
  updateUser as identityUpdateUser,
  type AuthEvent,
  type AuthProvider,
  type CallbackResult,
  type Settings,
  type User,
} from "@netlify/identity";
import { STORAGE_KEYS } from "../config/constants";
import type { AuthUser } from "../types/models";

export type { AuthEvent, AuthProvider, CallbackResult, Settings };

export interface AuthInitResult {
  user: AuthUser | null;
  identityAvailable: boolean;
  settings: Settings | null;
  callbackResult: CallbackResult | null;
  pendingInviteToken: string | null;
  recoveryMode: boolean;
}

const IDENTITY_HASH_KEYS = [
  "access_token=",
  "invite_token=",
  "confirmation_token=",
  "recovery_token=",
  "email_change_token=",
];

let cachedSettings: Settings | null = null;
let cachedAvailable = false;

function mapUser(u: User | null): AuthUser | null {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email ?? "",
    fullName: u.name,
    roles: u.roles,
    isLocalDev: false,
  };
}

function hasIdentityHash(): boolean {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash || "";
  return IDENTITY_HASH_KEYS.some((key) => hash.includes(key));
}

function toFriendlyAuthError(err: unknown): Error {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "Erro de autenticação.";
  const lower = raw.toLowerCase();
  if (lower.includes("invalid login") || lower.includes("invalid_grant")) {
    return new Error("E-mail ou senha inválidos.");
  }
  if (lower.includes("email not confirmed")) {
    return new Error(
      "Confirme seu e-mail pelo link enviado antes de fazer login.",
    );
  }
  if (lower.includes("already registered") || lower.includes("already exists")) {
    return new Error("Este e-mail já está cadastrado.");
  }
  if (lower.includes("signups not allowed") || lower.includes("disabled")) {
    return new Error("Novos cadastros estão desativados (somente por convite).");
  }
  if (lower.includes("password") && lower.includes("short")) {
    return new Error("A senha precisa ter pelo menos 6 caracteres.");
  }
  return new Error(raw);
}

/**
 * Initializes Netlify Identity safely in both production and local Vite dev.
 * Avoids touching normal app hash routes (#library, #lists, etc.).
 */
export async function initAuth(): Promise<AuthInitResult> {
  let callbackResult: CallbackResult | null = null;
  let pendingInviteToken: string | null = null;
  let recoveryMode = false;

  if (hasIdentityHash()) {
    try {
      callbackResult = await identityHandleAuthCallback();
      if (callbackResult?.type === "invite" && callbackResult.token) {
        pendingInviteToken = callbackResult.token;
      }
      if (callbackResult?.type === "recovery") {
        recoveryMode = true;
      }
      // Clean sensitive token hash after handling
      if (typeof window !== "undefined" && window.history?.replaceState) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    } catch {
      // Ignore callback error if token expired or Identity unavailable
    }
  }

  let settings: Settings | null = null;
  try {
    settings = await identityGetSettings();
    cachedSettings = settings;
    cachedAvailable = true;
  } catch {
    cachedSettings = null;
    cachedAvailable = false;
  }

  let user: AuthUser | null = null;
  if (cachedAvailable) {
    try {
      await identityHydrateSession();
      user = mapUser(await identityGetUser());
    } catch {
      user = null;
    }
  }

  return {
    user,
    identityAvailable: cachedAvailable,
    settings,
    callbackResult,
    pendingInviteToken,
    recoveryMode,
  };
}

export function isIdentityAvailable(): boolean {
  return cachedAvailable;
}

export function getCachedIdentitySettings(): Settings | null {
  return cachedSettings;
}

export async function getSettings(): Promise<Settings | null> {
  try {
    const s = await identityGetSettings();
    cachedSettings = s;
    cachedAvailable = true;
    return s;
  } catch {
    cachedAvailable = false;
    return null;
  }
}

export async function getUser(): Promise<AuthUser | null> {
  try {
    return mapUser(await identityGetUser());
  } catch {
    return null;
  }
}

export async function login(email: string, password: string): Promise<AuthUser> {
  try {
    const u = await identityLogin(email.trim(), password);
    return mapUser(u)!;
  } catch (err) {
    throw toFriendlyAuthError(err);
  }
}

export async function signup(
  email: string,
  password: string,
  fullName?: string,
): Promise<{ user: AuthUser; needsConfirmation: boolean }> {
  try {
    const data = fullName?.trim() ? { full_name: fullName.trim() } : undefined;
    const u = await identitySignup(email.trim(), password, data);
    const needsConfirmation = !u.confirmedAt && !(cachedSettings?.autoconfirm ?? false);
    return { user: mapUser(u)!, needsConfirmation };
  } catch (err) {
    throw toFriendlyAuthError(err);
  }
}

export async function logout(): Promise<void> {
  try {
    await identityLogout();
  } catch (err) {
    throw toFriendlyAuthError(err);
  } finally {
    // Prevent leaking previous user's cached private data on shared devices
    try {
      if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
        window.localStorage.removeItem(STORAGE_KEYS.CACHE_V2);
        window.localStorage.removeItem(STORAGE_KEYS.LOCAL_META);
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function oauthLogin(provider: AuthProvider): void {
  identityOauthLogin(provider);
}

export async function handleAuthCallback(): Promise<CallbackResult | null> {
  if (!hasIdentityHash()) return null;
  try {
    return await identityHandleAuthCallback();
  } catch (err) {
    throw toFriendlyAuthError(err);
  }
}

export async function acceptInvite(
  token: string,
  password: string,
): Promise<AuthUser> {
  try {
    const u = await identityAcceptInvite(token, password);
    return mapUser(u)!;
  } catch (err) {
    throw toFriendlyAuthError(err);
  }
}

export async function requestPasswordRecovery(email: string): Promise<void> {
  try {
    await identityRequestRecovery(email.trim());
  } catch (err) {
    throw toFriendlyAuthError(err);
  }
}

export async function updatePassword(newPassword: string): Promise<AuthUser> {
  try {
    const u = await identityUpdateUser({ password: newPassword });
    return mapUser(u)!;
  } catch (err) {
    throw toFriendlyAuthError(err);
  }
}

export function onAuthChange(
  callback: (event: AuthEvent, user: AuthUser | null) => void,
): () => void {
  try {
    return identityOnAuthChange((event, user) => {
      callback(event, mapUser(user));
    });
  } catch {
    return () => {};
  }
}
