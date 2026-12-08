import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
export interface Env {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  PUBLIC_ORIGIN: string;
  PROXY_ONLY?: string;
  PROXY_SHARED_SECRET?: string;
  SALLY_API_URL: string;
  SALLY_LIST_BILLING?: string;
  NANO_SHADOW_URL?: string;
  NANO_SHADOW_SHA256?: string;
  SALLY_ANONYMOUS_TOKEN?: string;
  USAGE_HMAC_KEY: string;
  NANO_SHADOW_TOKEN?: string;
  KROGER_CLIENT_ID?: string;
  KROGER_CLIENT_SECRET?: string;
  KROGER_REDIRECT_URI?: string;
  KROGER_API_BASE?: string;
  WALMART_CONSUMER_ID?: string;
  WALMART_PRIVATE_KEY?: string;
  WALMART_KEY_VERSION?: string;
  WALMART_PUBLISHER_ID?: string;
  INSTACART_API_KEY?: string;
  INSTACART_API_BASE?: string;
}
export interface Identity {
  userId: string;
  upstreamToken: string;
  scopes: string[];
}
export type ToolName =
  | "match_products"
  | "explain_match"
  | "recipe_to_list"
  | "basket_link"
  | "find_stores"
  | "search_products"
  | "match_store_list"
  | "connect_store"
  | "add_to_cart"
  | "disconnect_store";
