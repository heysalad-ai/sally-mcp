import { z } from "zod";
import type { Env, Identity } from "../../types";
import { upstream, ToolError } from "../../upstream";
import { DISPLAY_NAME } from "../../brand";
import { checkoutNote } from "./chains";
import {
  authorizationUrl,
  customerConnected,
  customerGeneration,
  deleteCustomerToken,
  exchangeAuthorizationCode,
  krogerCallbackPath,
  requireKrogerConfig,
  saveCustomerToken,
  KROGER_CART_SCOPE,
} from "./client";

const START_PATH = "/connect/kroger/start";
const pendingSchema = z.object({
  userId: z.string().min(1).max(200),
  browser: z.string().uuid(),
  confirmed: z.boolean().default(false),
  email: z.string().email().max(254).optional(),
});
type Pending = z.infer<typeof pendingSchema>;

const esc = (value: string) =>
  value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

function page(
  body: string,
  status = 200,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect ${DISPLAY_NAME}</title></head><body style="font-family:Figtree,system-ui,sans-serif;background:#fff8f6;color:#1f1416;margin:0"><main style="max-width:36rem;margin:auto;padding:2rem"><p style="color:#ed4c4c;font-weight:700">${DISPLAY_NAME}</p><p>love your food</p>${body}<p style="color:#654c50">HeySalad Inc.</p></main></body></html>`,
    { status, headers },
  );
}

function browserCookie(state: string, value: string, maxAge = 600): string {
  return `__Host-sally-kroger-${state}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

function readBrowser(req: Request, state: string): string | undefined {
  return req.headers
    .get("Cookie")
    ?.match(new RegExp(`(?:^|;\\s*)__Host-sally-kroger-${state}=([^;]+)`))?.[1];
}

export function isKrogerBrowserRequest(env: Env, url: URL): boolean {
  if (url.pathname === START_PATH) return true;
  const callback = krogerCallbackPath(env);
  return Boolean(callback && url.pathname === callback);
}

function startUrl(env: Env, state: string): string {
  const url = new URL(START_PATH, env.PUBLIC_ORIGIN);
  url.searchParams.set("state", state);
  return url.toString();
}

async function readPending(env: Env, state: string): Promise<Pending | null> {
  const raw = await env.OAUTH_KV.get(`kroger:oauth:${state}`);
  const parsed = pendingSchema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : null;
}

async function writePending(
  env: Env,
  state: string,
  pending: Pending,
): Promise<void> {
  await env.OAUTH_KV.put(`kroger:oauth:${state}`, JSON.stringify(pending), {
    expirationTtl: 600,
  });
}

async function attempts(
  env: Env,
  state: string,
  action: string,
): Promise<boolean> {
  const key = `kroger:oauth-attempts:${state}:${action}`;
  const count = Number.parseInt((await env.OAUTH_KV.get(key)) ?? "0", 10);
  if (!Number.isFinite(count) || count >= 5) return false;
  await env.OAUTH_KV.put(key, String(count + 1), { expirationTtl: 600 });
  return true;
}

export async function beginKrogerConnect(env: Env, identity: Identity) {
  requireKrogerConfig(env);
  const state = crypto.randomUUID();
  const browser = crypto.randomUUID();
  await writePending(env, state, {
    userId: identity.userId,
    browser,
    confirmed: false,
  });
  return {
    grocer: "kroger" as const,
    connected: await customerConnected(env, identity.userId),
    authorization_url: startUrl(env, state),
    scope: KROGER_CART_SCOPE,
    checkout: false as const,
    payment: false as const,
    instructions: [
      "Open the Sally confirmation link in the same browser and confirm it with the Sally email for this account.",
      "Sally then sends you to Kroger. Sign in there and approve cart access. Sally never sees the retailer password.",
      "Return to Sally and add only the products you have reviewed.",
      "Check out and pay on the selected banner's website or in its app. This connection does not place an order.",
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
  const url = new URL(req.url);
  if (url.pathname === START_PATH) return handleStart(req, env);
  const callback = krogerCallbackPath(env);
  if (!callback || url.pathname !== callback || req.method !== "GET")
    return null;
  return handleCallback(req, env);
}

async function handleStart(req: Request, env: Env): Promise<Response> {
  try {
    requireKrogerConfig(env);
  } catch {
    return page(
      "<p>Kroger is not configured for this Sally server. Nothing was ordered.</p>",
      404,
    );
  }
  const url = new URL(req.url);
  if (req.method === "GET") {
    const state = url.searchParams.get("state") ?? "";
    const pending = z.string().uuid().safeParse(state).success
      ? await readPending(env, state)
      : null;
    if (!pending)
      return page(
        "<p>This Kroger connection link expired. Nothing was ordered. Start again from Sally.</p>",
        400,
      );
    return page(
      `<p>Confirm the Sally account that asked to connect Kroger. Continue only if you started this from your own Sally chat.</p><form method="post" action="${START_PATH}"><input type="hidden" name="state" value="${esc(state)}"><label>Sally email<input name="email" type="email" required autocomplete="email" maxlength="254"></label><button>Email a sign-in code</button></form>`,
      200,
      { "Set-Cookie": browserCookie(state, pending.browser) },
    );
  }
  if (req.method !== "POST") return page("<p>Not found.</p>", 404);
  if (req.headers.get("Origin") !== env.PUBLIC_ORIGIN)
    return page(
      "<p>Invalid confirmation request. Nothing was ordered.</p>",
      400,
    );
  const form = await req.formData();
  const state = z.string().uuid().safeParse(form.get("state"));
  if (!state.success)
    return page(
      "<p>This Kroger connection link is invalid. Nothing was ordered.</p>",
      400,
    );
  const pending = await readPending(env, state.data);
  if (!pending || readBrowser(req, state.data) !== pending.browser)
    return page(
      "<p>Open the confirmation link in the same browser that received it. Nothing was ordered.</p>",
      400,
    );
  const email = z.string().email().max(254).safeParse(form.get("email"));
  if (!email.success)
    return page("<p>Enter the Sally email for this account.</p>", 400);
  const normalised = email.data.trim().toLowerCase();
  const code = form.get("code");
  if (typeof code !== "string" || code.length === 0) {
    if (!(await attempts(env, state.data, "send")))
      return page(
        "<p>Too many sign-in requests. Start again from Sally.</p>",
        429,
      );
    try {
      z.object({ success: z.literal(true) }).parse(
        await upstream(env, "/api/auth/send-email-otp", { email: normalised }),
      );
    } catch {
      return page(
        "<p>Sally could not send a sign-in code. Nothing was ordered. Start again from Sally.</p>",
        503,
      );
    }
    await writePending(env, state.data, { ...pending, email: normalised });
    return page(
      `<p>Enter the code sent to your Sally email. This connects Kroger only when the code belongs to the Sally account that requested it.</p><form method="post" action="${START_PATH}"><input type="hidden" name="state" value="${esc(state.data)}"><input type="hidden" name="email" value="${esc(normalised)}"><label>Email code<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code"></label><button>Continue to Kroger</button></form>`,
    );
  }
  if (!/^\d{6}$/.test(code))
    return page("<p>Enter the 6-digit Sally code.</p>", 400);
  if (pending.email !== normalised)
    return page("<p>Request a new Sally code before continuing.</p>", 400);
  if (!(await attempts(env, state.data, "verify")))
    return page("<p>Too many code attempts. Start again from Sally.</p>", 429);
  let signed: { user: { id: string } };
  try {
    signed = z
      .object({
        token: z.string().min(20),
        user: z.object({ id: z.string().min(1).max(200) }),
      })
      .parse(
        await upstream(env, "/api/auth/verify-email-otp", {
          email: normalised,
          code,
        }),
      );
  } catch {
    return page(
      "<p>That Sally code could not be confirmed. Nothing was ordered.</p>",
      400,
    );
  }
  if (signed.user.id !== pending.userId) {
    await env.OAUTH_KV.delete(`kroger:oauth:${state.data}`);
    return page(
      "<p>This connection was requested by a different Sally account. Nothing was connected and nothing was ordered.</p>",
      400,
    );
  }
  await writePending(env, state.data, {
    ...pending,
    email: normalised,
    confirmed: true,
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizationUrl(env, state.data),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

async function handleCallback(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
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
    const pending = await readPending(env, state);
    if (!pending)
      return page(
        "<p>This Kroger connection link expired. Nothing was ordered. Start again from Sally.</p>",
        400,
      );
    if (!pending.confirmed || readBrowser(req, state) !== pending.browser)
      return page(
        "<p>Confirm your Sally account in the same browser before connecting Kroger. Nothing was ordered.</p>",
        400,
      );
    const generation = await customerGeneration(env, pending.userId);
    await env.OAUTH_KV.delete(`kroger:oauth:${state}`);
    const token = await exchangeAuthorizationCode(env, code);
    await saveCustomerToken(env, pending.userId, token, generation);
    return page(
      "<p>Your Kroger account is connected to Sally, including Ralphs and the other banners on that account.</p><p><strong>Nothing was ordered and nothing was paid.</strong> Review the cart on the banner website or in its app, then check out yourself.</p>",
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

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
