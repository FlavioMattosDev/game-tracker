import { getStore, type Store } from "@netlify/blobs";
import type { Game, GameList, UserMeta } from "../../src/types/models.ts";
import { defaultUserMeta } from "./validation.mts";

export interface UserDocument {
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
}

export class StoreConcurrencyError extends Error {
  constructor(message = "Conflito simultâneo ao salvar dados. Tente novamente.") {
    super(message);
    this.name = "StoreConcurrencyError";
  }
}

const MAX_RETRIES = 5;

function getEnv(key: string): string | undefined {
  if (typeof Netlify !== "undefined" && Netlify?.env) {
    return Netlify.env.get(key);
  }
  return process.env[key];
}

function getContextSlug(): string {
  const raw = getEnv("CONTEXT") || "dev";
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug || "dev";
}

export function getDataStore(): Store {
  return getStore({
    name: `gamevault-data-${getContextSlug()}`,
    consistency: "strong",
  });
}

function userKey(userId: string): string {
  return `user:${userId}`;
}

export function emptyUserDocument(): UserDocument {
  return {
    games: [],
    tags: [],
    lists: [],
    meta: defaultUserMeta(),
  };
}

function normalizeUserDoc(raw: unknown): UserDocument {
  const base = emptyUserDocument();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Partial<UserDocument>;
  const rawMeta = obj.meta && typeof obj.meta === "object" ? obj.meta : {};
  return {
    games: Array.isArray(obj.games) ? obj.games : [],
    tags: Array.isArray(obj.tags) ? obj.tags : [],
    lists: Array.isArray(obj.lists) ? obj.lists : [],
    meta: {
      seeded: Boolean((rawMeta as Partial<UserMeta>).seeded),
      annualGoal: Number((rawMeta as Partial<UserMeta>).annualGoal) || 0,
      annualGoalYear:
        typeof (rawMeta as Partial<UserMeta>).annualGoalYear === "number"
          ? (rawMeta as Partial<UserMeta>).annualGoalYear
          : new Date().getFullYear(),
      theme: (rawMeta as Partial<UserMeta>).theme === "light" ? "light" : "dark",
      migratedFromLocalAt:
        typeof (rawMeta as Partial<UserMeta>).migratedFromLocalAt === "string"
          ? (rawMeta as Partial<UserMeta>).migratedFromLocalAt ?? null
          : null,
      passportName:
        typeof (rawMeta as Partial<UserMeta>).passportName === "string" &&
        (rawMeta as Partial<UserMeta>).passportName
          ? (rawMeta as Partial<UserMeta>).passportName
          : undefined,
    },
  };
}

export async function readUserDoc(userId: string): Promise<{
  doc: UserDocument;
  etag?: string;
  exists: boolean;
}> {
  const store = getDataStore();
  const entry = await store.getWithMetadata(userKey(userId), {
    type: "json",
    consistency: "strong",
  });
  if (entry === null) {
    return { doc: emptyUserDocument(), exists: false };
  }
  return {
    doc: normalizeUserDoc(entry.data),
    etag: entry.etag,
    exists: true,
  };
}

export async function updateUserDoc<TResult>(
  userId: string,
  mutator: (doc: UserDocument) => {
    doc: UserDocument;
    result: TResult;
    write?: boolean;
  },
): Promise<TResult> {
  const store = getDataStore();
  const key = userKey(userId);

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const { doc: currentDoc, etag, exists } = await readUserDoc(userId);
    const draft = structuredClone(currentDoc);
    const outcome = mutator(draft);

    if (outcome.write === false) {
      return outcome.result;
    }

    const writeRes = exists
      ? etag
        ? await store.setJSON(key, outcome.doc, { onlyIfMatch: etag })
        : await store.setJSON(key, outcome.doc)
      : await store.setJSON(key, outcome.doc, { onlyIfNew: true });

    if (writeRes.modified) {
      return outcome.result;
    }

    if (attempt < MAX_RETRIES) {
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }

  throw new StoreConcurrencyError();
}
