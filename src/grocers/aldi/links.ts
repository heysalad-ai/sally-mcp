import type { Env } from "../../types";
import { ToolError } from "../../upstream";
import {
  instacartRequest,
  raiseInstacart,
  requireInstacartConfig,
} from "./client";
import { instacartMeasurement } from "./units";

export interface ListLine {
  name: string;
  quantity: number;
  unit?: string;
  upc?: string;
}

export interface PreparedLink {
  url: string;
  retailer_default: boolean;
  note: string;
}

export interface ShoppableLink extends PreparedLink {
  unit_notes: string[];
}

function productsLink(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const value = (json as { products_link_url?: unknown }).products_link_url;
  return typeof value === "string" ? value : null;
}

function allowedHost(hostname: string): boolean {
  return (
    hostname === "instacart.com" ||
    hostname.endsWith(".instacart.com") ||
    hostname === "instacart.tools" ||
    hostname.endsWith(".instacart.tools")
  );
}

export function withRetailerKey(
  raw: string,
  retailerKey: string,
): PreparedLink {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart returned a shopping link Sally could not read. Nothing was ordered.",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !allowedHost(url.hostname)
  )
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart returned a shopping link on an unexpected address. Sally did not open it. Nothing was ordered.",
    );
  const recipe = /^\/store\/recipes\/[A-Za-z0-9]+$/.test(url.pathname);
  if (recipe && /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(retailerKey))
    url.searchParams.set("retailer_key", retailerKey);
  return {
    url: url.toString(),
    retailer_default: recipe,
    note: recipe
      ? "The recipe-page link sets this Aldi retailer_key as the default retailer, which is the documented way to prefer a merchant. The shopper can still change store on the page. Checkout happens on Instacart."
      : "Instacart did not return a recipe-page URL, so Sally did not add a retailer_key. Choose Aldi on the Instacart store selector. Checkout happens on Instacart.",
  };
}

function ingredient(line: ListLine): {
  body: Record<string, unknown>;
  note: string | null;
} {
  const measured = instacartMeasurement(line.quantity, line.unit);
  const body: Record<string, unknown> = {
    name: line.name,
    display_text: line.name,
    measurements: [{ quantity: measured.quantity, unit: measured.unit }],
  };
  if (line.upc && /^\d{8,14}$/.test(line.upc)) body.upcs = [line.upc];
  return { body, note: measured.note };
}

async function cacheKey(base: string, body: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${base}:${JSON.stringify(body)}`),
  );
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `aldi:list:${hex}`;
}

export async function shoppableAldiLink(
  env: Env,
  retailerKey: string,
  lines: ListLine[],
): Promise<ShoppableLink> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(retailerKey))
    throw new ToolError(
      "INVALID_SEARCH",
      "Aldi shopping needs an Instacart retailer_key from find_stores. Nothing was ordered.",
    );
  const prepared = lines.map(ingredient);
  const body = {
    title: "Sally shopping list",
    link_type: "recipe",
    ingredients: prepared.map((line) => line.body),
    instructions: [
      "Review the Aldi products, prices and quantities on Instacart.",
      "You can change the store on this page.",
      "Sally does not place the order. You check out and pay on Instacart.",
    ],
    landing_page_configuration: {
      partner_linkback_url: "https://heysalad.ai/sally",
      enable_pantry_items: false,
    },
  };
  const config = requireInstacartConfig(env);
  const key = await cacheKey(config.apiBase, body);
  const cached = await env.OAUTH_KV.get(key);
  const fresh = cached ? cached : await createLink(env, body, key);
  const link = withRetailerKey(fresh, retailerKey);
  return {
    ...link,
    unit_notes: prepared
      .map((line) => line.note)
      .filter((note): note is string => Boolean(note)),
  };
}

async function createLink(
  env: Env,
  body: unknown,
  key: string,
): Promise<string> {
  const response = await instacartRequest(env, "idp/v1/products/recipe", {
    method: "POST",
    body,
  });
  raiseInstacart(response, [200, 201]);
  const url = productsLink(response.json);
  if (!url)
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart did not return a shopping link. Nothing was ordered.",
    );
  const config = requireInstacartConfig(env);
  if (url.includes(config.apiKey))
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart returned a shopping link Sally will not use. Nothing was ordered.",
    );
  withRetailerKey(url, "aldi");
  await env.OAUTH_KV.put(key, url, { expirationTtl: 7 * 24 * 60 * 60 });
  return url;
}
