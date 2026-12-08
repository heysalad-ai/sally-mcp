import { z } from "zod";
import type { Env } from "../../types";
import { ToolError } from "../../upstream";

const API_DEFAULT = "https://api.kroger.com/v1";
const CART_SCOPE = "cart.basic:write";
const CLIENT_SCOPE = "product.compact";

export interface KrogerConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  apiBase: string;
  callbackPath: string;
}

export interface KrogerResponse {
  status: number;
  json: unknown;
}

const oauthToken = z.object({
  access_token: z.string().min(8).max(8192),
  expires_in: z
    .number()
    .int()
    .positive()
    .max(86400 * 30),
  refresh_token: z.string().min(8).max(8192).optional(),
  scope: z.string().max(400).optional(),
  token_type: z.string().max(40).optional(),
});

const storedToken = z.object({
  access_token: z.string().min(8),
  refresh_token: z.string().min(8).optional(),
  expires_at: z.number(),
  scope: z.string().optional(),
  generation: z.string().optional(),
});
type StoredToken = z.infer<typeof storedToken>;

export function requireKrogerConfig(env: Env): KrogerConfig {
  const clientId = env.KROGER_CLIENT_ID?.trim();
  const clientSecret = env.KROGER_CLIENT_SECRET?.trim();
  const redirectUri = env.KROGER_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri)
    throw new ToolError(
      "KROGER_NOT_CONFIGURED",
      "Kroger API credentials are not configured. Set KROGER_CLIENT_ID, KROGER_CLIENT_SECRET and KROGER_REDIRECT_URI.",
    );
  let redirect: URL;
  try {
    redirect = new URL(redirectUri);
  } catch {
    throw new ToolError(
      "KROGER_NOT_CONFIGURED",
      "KROGER_REDIRECT_URI is not a valid URL.",
    );
  }
  const local =
    redirect.protocol === "http:" &&
    (redirect.hostname === "localhost" || redirect.hostname === "127.0.0.1");
  if (
    (redirect.protocol !== "https:" && !local) ||
    redirect.username ||
    redirect.password ||
    redirect.hash ||
    redirect.search
  )
    throw new ToolError(
      "KROGER_NOT_CONFIGURED",
      "KROGER_REDIRECT_URI must be https, or http on localhost, with no credentials, query or fragment.",
    );
  const apiBase = (env.KROGER_API_BASE?.trim() || API_DEFAULT).replace(
    /\/$/,
    "",
  );
  let api: URL;
  try {
    api = new URL(apiBase);
  } catch {
    throw new ToolError(
      "KROGER_NOT_CONFIGURED",
      "KROGER_API_BASE is not a valid URL.",
    );
  }
  if (
    api.protocol !== "https:" ||
    api.username ||
    api.password ||
    api.search ||
    api.hash
  )
    throw new ToolError(
      "KROGER_NOT_CONFIGURED",
      "Kroger API base must be an https URL without credentials, a query string, or a fragment.",
    );
  return {
    clientId,
    clientSecret,
    redirectUri,
    apiBase,
    callbackPath: redirect.pathname,
  };
}

export function krogerCallbackPath(env: Env): string | null {
  try {
    return requireKrogerConfig(env).callbackPath;
  } catch {
    return null;
  }
}

function krogerUrl(apiBase: string, path: string): URL {
  return new URL(path.replace(/^\//, ""), `${apiBase}/`);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`sally-kroger-token:v1:${secret}`),
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function seal(secret: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await aesKey(secret),
      new TextEncoder().encode(value),
    ),
  );
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, iv.length);
  return `enc:v1:${bytesToBase64(packed)}`;
}

async function unseal(secret: string, value: string): Promise<string> {
  if (!value.startsWith("enc:v1:")) throw new Error("unsealed");
  const packed = base64ToBytes(value.slice("enc:v1:".length));
  if (packed.length < 13) throw new Error("short");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: packed.slice(0, 12) },
    await aesKey(secret),
    packed.slice(12),
  );
  return new TextDecoder().decode(plain);
}

function basicAuth(config: KrogerConfig): string {
  return `Basic ${bytesToBase64(
    new TextEncoder().encode(`${config.clientId}:${config.clientSecret}`),
  )}`;
}

export function safeReason(json: unknown): string | undefined {
  const parsed = z
    .object({
      error: z.string().max(80).optional(),
      error_description: z.string().max(160).optional(),
      errors: z
        .object({
          reason: z.string().max(160).optional(),
          code: z.string().max(80).optional(),
        })
        .optional(),
    })
    .passthrough()
    .safeParse(json);
  if (!parsed.success) return undefined;
  const reason =
    parsed.data.errors?.reason ||
    parsed.data.error_description ||
    parsed.data.error ||
    parsed.data.errors?.code;
  if (!reason || !/^[A-Za-z0-9 _.:-]{1,120}$/.test(reason)) return undefined;
  return reason;
}

export async function krogerRequest(
  env: Env,
  path: string,
  token: string,
  init?: { method?: string; body?: unknown; query?: Record<string, string> },
): Promise<KrogerResponse> {
  const config = requireKrogerConfig(env);
  const url = krogerUrl(config.apiBase, path);
  for (const [key, value] of Object.entries(init?.query ?? {}))
    url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetch(url, {
      method: init?.method ?? "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body ? JSON.stringify(init?.body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger's API could not be reached. Nothing was ordered.",
    );
  }
  if (response.status >= 300 && response.status < 400)
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger returned a redirect. Sally did not follow it. Nothing was ordered.",
    );
  const text = await response.text();
  if (text.length > 500000)
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger returned an oversized response.",
    );
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: response.status, json };
}

async function requestToken(
  env: Env,
  body: URLSearchParams,
): Promise<z.infer<typeof oauthToken>> {
  const config = requireKrogerConfig(env);
  const url = krogerUrl(config.apiBase, "connect/oauth2/token");
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: basicAuth(config),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger's sign-in service could not be reached. Nothing was ordered.",
    );
  }
  if (response.status >= 300 && response.status < 400)
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger's sign-in service returned a redirect. Nothing was ordered.",
    );
  const text = await response.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!response.ok) {
    const reason = safeReason(json);
    throw new ToolError(
      response.status === 401 ? "KROGER_AUTH_FAILED" : "KROGER_UNAVAILABLE",
      `Kroger rejected the token request (${response.status}${reason ? `: ${reason}` : ""}). Nothing was ordered.`,
    );
  }
  const parsed = oauthToken.safeParse(json);
  if (!parsed.success)
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger returned an unexpected token response. Nothing was ordered.",
    );
  return parsed.data;
}

async function clientCacheKey(env: Env): Promise<string> {
  const config = requireKrogerConfig(env);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(config.clientId),
  );
  const hex = [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `kroger:client:${hex}`;
}

function customerKey(userId: string): string {
  return `kroger:customer:${encodeURIComponent(userId)}`;
}

async function readStored(env: Env, key: string): Promise<StoredToken | null> {
  const config = requireKrogerConfig(env);
  const raw = await env.OAUTH_KV.get(key);
  if (!raw) return null;
  try {
    const parsed = storedToken.safeParse(
      JSON.parse(await unseal(config.clientSecret, raw)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function writeStored(
  env: Env,
  key: string,
  token: StoredToken,
  expirationTtl?: number,
): Promise<void> {
  const config = requireKrogerConfig(env);
  await env.OAUTH_KV.put(
    key,
    await seal(config.clientSecret, JSON.stringify(token)),
    {
      ...(expirationTtl ? { expirationTtl } : {}),
    },
  );
}

export async function clientAccessToken(env: Env): Promise<string> {
  const key = await clientCacheKey(env);
  const cached = await readStored(env, key);
  if (cached && cached.expires_at > Date.now() + 30000)
    return cached.access_token;
  const token = await requestToken(
    env,
    new URLSearchParams({
      grant_type: "client_credentials",
      scope: CLIENT_SCOPE,
    }),
  );
  const expiresAt = Date.now() + token.expires_in * 1000;
  await writeStored(
    env,
    key,
    {
      access_token: token.access_token,
      expires_at: expiresAt,
      scope: token.scope,
    },
    Math.min(86400, Math.max(60, token.expires_in - 30)),
  );
  return token.access_token;
}

export async function forgetClientToken(env: Env): Promise<void> {
  await env.OAUTH_KV.delete(await clientCacheKey(env));
}

export function scopeAllowsCart(scope: string | undefined): boolean {
  if (!scope) return true;
  return scope.split(/\s+/).includes(CART_SCOPE);
}

function generationKey(userId: string): string {
  return `kroger:generation:${encodeURIComponent(userId)}`;
}

export async function customerGeneration(
  env: Env,
  userId: string,
): Promise<string> {
  return (await env.OAUTH_KV.get(generationKey(userId))) ?? "0";
}

async function commitStored(
  env: Env,
  userId: string,
  token: StoredToken,
  generationBefore: string,
): Promise<void> {
  if ((await customerGeneration(env, userId)) !== generationBefore)
    throw new ToolError(
      "KROGER_RECONNECT",
      "The Kroger connection changed before the new token could be saved. The current connection was left in place. Nothing was ordered.",
    );
  const stamped = { ...token, generation: generationBefore };
  await writeStored(env, customerKey(userId), stamped);
  if ((await customerGeneration(env, userId)) === generationBefore) return;
  const current = await readStored(env, customerKey(userId));
  if (current?.generation === generationBefore)
    await env.OAUTH_KV.delete(customerKey(userId));
  throw new ToolError(
    "KROGER_RECONNECT",
    "The Kroger connection changed before the new token could be saved. The current connection was left in place. Nothing was ordered.",
  );
}

export async function saveCustomerToken(
  env: Env,
  userId: string,
  token: z.infer<typeof oauthToken>,
  generationBefore: string,
): Promise<void> {
  if (!scopeAllowsCart(token.scope))
    throw new ToolError(
      "KROGER_SCOPE",
      "Kroger did not grant cart.basic:write. Approve cart access and try connecting again. Nothing was ordered.",
    );
  await commitStored(
    env,
    userId,
    {
      access_token: token.access_token,
      ...(token.refresh_token ? { refresh_token: token.refresh_token } : {}),
      expires_at: Date.now() + token.expires_in * 1000,
      ...(token.scope ? { scope: token.scope } : {}),
    },
    generationBefore,
  );
}

export async function exchangeAuthorizationCode(
  env: Env,
  code: string,
): Promise<z.infer<typeof oauthToken>> {
  const config = requireKrogerConfig(env);
  return requestToken(
    env,
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
    }),
  );
}

export async function customerConnected(
  env: Env,
  userId: string,
): Promise<boolean> {
  const stored = await readStored(env, customerKey(userId));
  return Boolean(stored && scopeAllowsCart(stored.scope));
}

export async function deleteCustomerToken(
  env: Env,
  userId: string,
): Promise<void> {
  const current = Number.parseInt(
    (await env.OAUTH_KV.get(generationKey(userId))) ?? "0",
    10,
  );
  await env.OAUTH_KV.put(
    generationKey(userId),
    String((Number.isFinite(current) ? current : 0) + 1),
  );
  await env.OAUTH_KV.delete(customerKey(userId));
}

async function refreshStored(env: Env, userId: string): Promise<StoredToken> {
  const generationBefore = await customerGeneration(env, userId);
  const current = await readStored(env, customerKey(userId));
  if (!current?.refresh_token) {
    await deleteCustomerToken(env, userId);
    throw new ToolError(
      "KROGER_RECONNECT",
      "Connect the Kroger account again before adding to the cart. Nothing was ordered.",
    );
  }
  const token = await requestToken(
    env,
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: current.refresh_token,
    }),
  );
  if (!scopeAllowsCart(token.scope ?? current.scope))
    throw new ToolError(
      "KROGER_SCOPE",
      "The Kroger connection is missing cart.basic:write. Connect again and approve cart access. Nothing was ordered.",
    );
  const stored: StoredToken = {
    access_token: token.access_token,
    refresh_token: token.refresh_token ?? current.refresh_token,
    expires_at: Date.now() + token.expires_in * 1000,
    scope: token.scope ?? current.scope,
  };
  await commitStored(env, userId, stored, generationBefore);
  return stored;
}

export async function customerAccessToken(
  env: Env,
  userId: string,
): Promise<string> {
  const current = await readStored(env, customerKey(userId));
  if (!current)
    throw new ToolError(
      "KROGER_RECONNECT",
      "Connect the customer's Kroger account with connect_store before adding to the cart. Nothing was ordered.",
    );
  if (!scopeAllowsCart(current.scope))
    throw new ToolError(
      "KROGER_SCOPE",
      "This Kroger connection cannot write to the cart. Connect again and approve cart.basic:write. Nothing was ordered.",
    );
  if (current.expires_at > Date.now() + 30000) return current.access_token;
  return (await refreshStored(env, userId)).access_token;
}

export async function refreshCustomerAccessToken(
  env: Env,
  userId: string,
): Promise<string> {
  return (await refreshStored(env, userId)).access_token;
}

export function authorizationUrl(env: Env, state: string): string {
  const config = requireKrogerConfig(env);
  const url = krogerUrl(config.apiBase, "connect/oauth2/authorize");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", CART_SCOPE);
  url.searchParams.set("state", state);
  return url.toString();
}

export const KROGER_CART_SCOPE = CART_SCOPE;
