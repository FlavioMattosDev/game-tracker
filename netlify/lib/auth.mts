import type { Context } from "@netlify/functions";
import { getUser } from "@netlify/identity";
import type { AuthUser } from "../../src/types/models.ts";
import { errorResponse } from "./http.mts";

function getEnv(key: string): string | undefined {
  if (typeof Netlify !== "undefined" && Netlify?.env) {
    return Netlify.env.get(key);
  }
  return process.env[key];
}

export function isLocalDevEnvironment(context: Context): boolean {
  if (getEnv("NETLIFY_DEV") === "true") return true;
  if (getEnv("CONTEXT") === "dev") return true;
  if (context.deploy?.context === "dev") return true;
  return false;
}

export async function getAuthenticatedUser(
  context: Context,
): Promise<AuthUser | null> {
  // 1. Primary: Netlify Identity verified session (@netlify/identity)
  try {
    const identityUser = await getUser();
    if (identityUser?.id) {
      return {
        id: identityUser.id,
        email: identityUser.email ?? "",
        fullName: identityUser.name,
        roles: identityUser.roles,
        isLocalDev: false,
      };
    }
  } catch {
    // Identity unavailable in current environment (e.g. local dev) — continue to fallbacks
  }

  // 2. Secondary: Netlify Private Project / team-login protection verified user
  if (context.user?.id) {
    return {
      id: context.user.id,
      email: context.user.email ?? "",
      isLocalDev: false,
    };
  }

  // 3. Local dev fallback ONLY when running under Vite/Netlify dev (Identity does not run locally)
  if (isLocalDevEnvironment(context)) {
    return {
      id: getEnv("DEV_USER_ID") || "local-dev-user",
      email: getEnv("DEV_USER_EMAIL") || "dev@gamevault.local",
      fullName: "Dev Local",
      isLocalDev: true,
    };
  }

  return null;
}

export async function requireUser(
  context: Context,
): Promise<{ ok: true; user: AuthUser } | { ok: false; response: Response }> {
  const user = await getAuthenticatedUser(context);
  if (!user) {
    return {
      ok: false,
      response: errorResponse(
        "Autenticação necessária. Faça login para acessar seus dados.",
        401,
        "UNAUTHORIZED",
      ),
    };
  }
  return { ok: true, user };
}
