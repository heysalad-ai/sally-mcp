import { z } from "zod";
import type { Env } from "../../types";
import { ToolError } from "../../upstream";

const API_ORIGIN = "https://developer.api.walmart.com";
const API_PREFIX = "/api-proxy/service/affil/product/v2/";

export interface WalmartConfig {
  consumerId: string;
  privateKey: string;
  keyVersion: string;
  publisherId: string;
}

export interface WalmartResponse {
  status: number;
  json: unknown;
}

const RSA_ALGORITHM = Uint8Array.from([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01,
  0x05, 0x00,
]);

export function requireWalmartConfig(env: Env): WalmartConfig {
  const consumerId = env.WALMART_CONSUMER_ID?.trim() ?? "";
  const publisherId = env.WALMART_PUBLISHER_ID?.trim() ?? "";
  const keyVersion = (env.WALMART_KEY_VERSION?.trim() || "1").replace(
    /^0+(?=\d)/,
    "",
  );
  const privateKey = pem(env.WALMART_PRIVATE_KEY ?? "");
  if (!consumerId || !publisherId || !privateKey)
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "Walmart affiliate credentials are not configured. Set WALMART_CONSUMER_ID, WALMART_PRIVATE_KEY and WALMART_PUBLISHER_ID.",
    );
  if (!/^[A-Za-z0-9-]{8,80}$/.test(consumerId))
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "WALMART_CONSUMER_ID is not a usable consumer id.",
    );
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(publisherId))
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "WALMART_PUBLISHER_ID is not a usable Impact publisher id.",
    );
  if (!/^[1-9]\d{0,2}$/.test(keyVersion))
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "WALMART_KEY_VERSION must be the key version from the Walmart developer app.",
    );
  if (!/-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(privateKey))
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "WALMART_PRIVATE_KEY must be the PKCS#1 or PKCS#8 PEM whose public key was uploaded to Walmart.",
    );
  if (/ENCRYPTED/i.test(privateKey))
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "WALMART_PRIVATE_KEY must be an unencrypted PEM. Sally does not ask for a key passphrase.",
    );
  return { consumerId, privateKey, keyVersion, publisherId };
}

function pem(value: string): string {
  const trimmed = value.trim().replace(/\\n/g, "\n");
  return trimmed;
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

function concat(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function derLength(length: number): Uint8Array {
  if (length < 128) return Uint8Array.of(length);
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function der(tag: number, content: Uint8Array): Uint8Array {
  const length = derLength(content.length);
  const out = new Uint8Array(1 + length.length + content.length);
  out[0] = tag;
  out.set(length, 1);
  out.set(content, 1 + length.length);
  return out;
}

function pkcs8Bytes(privateKey: string): Uint8Array {
  const body = privateKey
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(body))
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "WALMART_PRIVATE_KEY is not a valid PEM.",
    );
  const pkcs1 = base64ToBytes(body);
  if (privateKey.includes("BEGIN PRIVATE KEY")) return pkcs1;
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  return der(0x30, concat([version, RSA_ALGORITHM, der(0x04, pkcs1)]));
}

export async function walmartHeaders(
  config: WalmartConfig,
  now = Date.now(),
): Promise<Record<string, string>> {
  const timestamp = String(now);
  const canonical = `${config.consumerId}\n${timestamp}\n${config.keyVersion}\n`;
  const pkcs8 = pkcs8Bytes(config.privateKey);
  const keyBytes = new ArrayBuffer(pkcs8.byteLength);
  new Uint8Array(keyBytes).set(pkcs8);
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      keyBytes,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    throw new ToolError(
      "WALMART_NOT_CONFIGURED",
      "WALMART_PRIVATE_KEY could not be read as an RSA private key.",
    );
  }
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      new TextEncoder().encode(canonical),
    ),
  );
  return {
    Accept: "application/json",
    "WM_CONSUMER.ID": config.consumerId,
    "WM_CONSUMER.INTIMESTAMP": timestamp,
    "WM_SEC.KEY_VERSION": config.keyVersion,
    "WM_SEC.AUTH_SIGNATURE": bytesToBase64(signature),
  };
}

export function safeReason(json: unknown): string | undefined {
  const parsed = z
    .object({
      errors: z
        .array(
          z.object({ message: z.string().max(160).optional() }).passthrough(),
        )
        .optional(),
    })
    .passthrough()
    .safeParse(json);
  const message = parsed.success ? parsed.data.errors?.[0]?.message : undefined;
  if (!message || !/^[A-Za-z0-9 _.:-]{1,120}$/.test(message)) return undefined;
  return message;
}

export async function walmartRequest(
  env: Env,
  path: string,
  query: Record<string, string>,
): Promise<WalmartResponse> {
  const config = requireWalmartConfig(env);
  const url = new URL(path.replace(/^\//, ""), `${API_ORIGIN}${API_PREFIX}`);
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: await walmartHeaders(config),
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ToolError(
      "WALMART_UNAVAILABLE",
      "Walmart's affiliate API could not be reached. Nothing was ordered.",
    );
  }
  if (response.status >= 300 && response.status < 400)
    throw new ToolError(
      "WALMART_UNAVAILABLE",
      "Walmart returned a redirect. Sally did not follow it. Nothing was ordered.",
    );
  const text = await response.text();
  if (text.length > 500000)
    throw new ToolError(
      "WALMART_UNAVAILABLE",
      "Walmart returned an oversized response.",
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

export function raiseWalmart(response: WalmartResponse, ok: number[]): void {
  if (ok.includes(response.status)) return;
  if (response.status === 401 || response.status === 403)
    throw new ToolError(
      "WALMART_AUTH_FAILED",
      "Walmart rejected the affiliate signature. Check the consumer id, key version and private key. Nothing was ordered.",
    );
  if (response.status === 429)
    throw new ToolError(
      "RATE_LIMITED",
      "Walmart's affiliate API rate limit was reached. Try again later. Nothing was ordered.",
    );
  const reason = safeReason(response.json);
  throw new ToolError(
    "WALMART_UNAVAILABLE",
    `Walmart affiliate API request failed (${response.status}${reason ? `: ${reason}` : ""}). Nothing was ordered.`,
  );
}
