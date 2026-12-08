import { z } from "zod";
import type { Env, Identity } from "../../types";
import { ToolError } from "../../upstream";
import { DISPLAY_NAME } from "../../brand";
import { checkoutNote } from "./chains";
import {
  authorizationUrl,
  customerConnected,
  deleteCustomerToken,
  exchangeAuthorizationCode,
  krogerCallbackPath,
  requireKrogerConfig,
  saveCustomerToken,
  KROGER_CART_SCOPE,
} from "./client";

const pending = z.object({ userId: z.string().min(1).max(200) });

function page(body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect ${DISPLAY_NAME}</title></head><body style="font-family:Figtree,system-ui,sans-serif;background:#fff8f6;color:#1f1416;margin:0"><main style="max-width:36rem;margin:auto;padding:2rem"><p style="color:#ed4c4c;font-weight:700">${DISPLAY_NAME}</p><p>love your food</p>${body}<p style="color:#654c50">HeySalad Inc.</p></main></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

export async function beginKrogerConnect(env: Env, identity: Identity) {
  requireKrogerConfig(env);
  const state = crypto.randomUUID();
  await env.OAUTH_KV.put(
    `kroger:oauth:${state}`,
    JSON.stringify({ userId: identity.userId }),
    { expirationTtl: 600 },
  );
  return {
    grocer: "kroger" as const,
    connected: await customerConnected(env, identity.userId),
    authorization_url: authorizationUrl(env, state),
    scope: KROGER_CART_SCOPE,
    checkout: false as const,
    payment: false as const,
    instructions: [
      "Open the Kroger authorization link and sign in with the Ralphs or Kroger account that should own the cart.",
      "Approve cart access. Sally never sees the retailer password.",
      "Return to Sally and add only the products you have reviewed.",
      checkoutNote("Ralphs"),
    ],
  };
}

export async function disconnectKroger(env: Env, identity: Identity) {
  requireKrogerConfig(env);
  await deleteCustomerToken(env, identity.userId);
  return {
    grocer: "kroger" as const,
    disconnected: true as const,
    checkout: false as const,
    payment: false as const,
    message:
      "Sally forgot the saved Kroger cart connection for this account. The cart at the retailer was not changed. Nothing was ordered or paid.",
  };
}

export async function handleKrogerCallback(
  req: Request,
  env: Env,
): Promise<Response | null> {
  const path = krogerCallbackPath(env);
  const url = new URL(req.url);
  if (!path || url.pathname !== path) return null;
  try {
    if (url.searchParams.has("error"))
      return page(
        "<p>Kroger did not approve cart access. Nothing was ordered. Return to Sally and try connecting again.</p>",
        400,
      );
    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (
      !/^[A-Za-z0-9._~-]{8,512}$/.test(code) ||
      !z.string().uuid().safeParse(state).success
    )
      return page(
        "<p>This Kroger connection link is invalid. Nothing was ordered. Start again from Sally.</p>",
        400,
      );
    const key = `kroger:oauth:${state}`;
    const raw = await env.OAUTH_KV.get(key);
    await env.OAUTH_KV.delete(key);
    const saved = pending.safeParse(parsePending(raw));
    if (!saved.success)
      return page(
        "<p>This Kroger connection link expired. Nothing was ordered. Start again from Sally.</p>",
        400,
      );
    const token = await exchangeAuthorizationCode(env, code);
    await saveCustomerToken(env, saved.data.userId, token);
    return page(
      "<p>Your Kroger account is connected to Sally, including Ralphs and the other banners on that account.</p><p><strong>Nothing was ordered and nothing was paid.</strong> Review the cart on ralphs.com or in the Ralphs or Kroger app, then check out yourself.</p>",
    );
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "kroger-connect-failed",
        code: error instanceof ToolError ? error.code : "unknown",
      }),
    );
    const message =
      error instanceof ToolError && error.code === "KROGER_SCOPE"
        ? "Kroger did not grant cart access. Nothing was ordered. Start again from Sally and approve cart access."
        : "Sally could not finish connecting Kroger. Nothing was ordered. Start again from Sally.";
    return page(`<p>${message}</p>`, 400);
  }
}

function parsePending(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
