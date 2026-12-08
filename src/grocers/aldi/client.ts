import { z } from "zod";
import type { Env } from "../../types";
import { ToolError } from "../../upstream";

const DEV_ORIGIN = "https://connect.dev.instacart.tools";
const PROD_ORIGIN = "https://connect.instacart.com";

export interface InstacartConfig {
  apiKey: string;
  apiBase: string;
}

export interface InstacartResponse {
  status: number;
  json: unknown;
}

export function requireInstacartConfig(env: Env): InstacartConfig {
  const apiKey = env.INSTACART_API_KEY?.trim() ?? "";
  const apiBase = (env.INSTACART_API_BASE?.trim() || DEV_ORIGIN).replace(
    /\/$/,
    "",
  );
  if (!apiKey)
    throw new ToolError(
      "INSTACART_NOT_CONFIGURED",
      "Instacart Developer Platform credentials are not configured. Set INSTACART_API_KEY.",
    );
  if (apiKey.length < 8 || apiKey.length > 400 || /\s/.test(apiKey))
    throw new ToolError(
      "INSTACART_NOT_CONFIGURED",
      "INSTACART_API_KEY is not a usable API key.",
    );
  let url: URL;
  try {
    url = new URL(apiBase);
  } catch {
    throw new ToolError(
      "INSTACART_NOT_CONFIGURED",
      "INSTACART_API_BASE is not a valid URL.",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.origin !== DEV_ORIGIN && url.origin !== PROD_ORIGIN)
  )
    throw new ToolError(
      "INSTACART_NOT_CONFIGURED",
      "INSTACART_API_BASE must be https://connect.dev.instacart.tools or https://connect.instacart.com.",
    );
  return { apiKey, apiBase: url.origin };
}

export function safeReason(json: unknown): string | undefined {
  const parsed = z
    .object({
      message: z.string().max(180).optional(),
      error: z.string().max(180).optional(),
    })
    .passthrough()
    .safeParse(json);
  if (!parsed.success) return undefined;
  const reason = parsed.data.message || parsed.data.error;
  if (!reason || !/^[A-Za-z0-9 _.:'"-]{1,140}$/.test(reason)) return undefined;
  return reason;
}

export async function instacartRequest(
  env: Env,
  path: string,
  init?: { method?: string; query?: Record<string, string>; body?: unknown },
): Promise<InstacartResponse> {
  const config = requireInstacartConfig(env);
  const url = new URL(path.replace(/^\//, ""), `${config.apiBase}/`);
  for (const [key, value] of Object.entries(init?.query ?? {}))
    url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetch(url, {
      method: init?.method ?? "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body ? JSON.stringify(init.body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart's Developer Platform could not be reached. Nothing was ordered.",
    );
  }
  if (response.status >= 300 && response.status < 400)
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart returned a redirect. Sally did not follow it. Nothing was ordered.",
    );
  const text = await response.text();
  if (text.length > 500000)
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart returned an oversized response.",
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

export function raiseInstacart(
  response: InstacartResponse,
  ok: number[],
): void {
  if (ok.includes(response.status)) return;
  if (response.status === 401 || response.status === 403)
    throw new ToolError(
      "INSTACART_AUTH_FAILED",
      "Instacart rejected the API key. Development keys use connect.dev.instacart.tools. Nothing was ordered.",
    );
  if (response.status === 429)
    throw new ToolError(
      "RATE_LIMITED",
      "Instacart's API rate limit was reached. Try again later. Nothing was ordered.",
    );
  const reason = safeReason(response.json);
  throw new ToolError(
    "INSTACART_UNAVAILABLE",
    `Instacart request failed (${response.status}${reason ? `: ${reason}` : ""}). Nothing was ordered.`,
  );
}
