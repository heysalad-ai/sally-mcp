import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool } from "../src/tools";
import { toolInputs } from "../src/schemas";
import { handleKrogerCallback } from "../src/grocers/kroger/oauth";
import type { Env, Identity } from "../src/types";

const identity: Identity = {
  userId: "sally-user",
  upstreamToken: "sally-token",
  scopes: ["sally:tools"],
};
const location = {
  locationId: "01400943",
  chain: "Ralphs",
  name: "Ralphs",
  phone: "3105550100",
  address: {
    addressLine1: "100 Market St",
    city: "Los Angeles",
    state: "CA",
    zipCode: "90210",
  },
  geolocation: { latitude: 34.09, longitude: -118.4 },
};
const milk = {
  productId: "0001111041700",
  upc: "0001111041700",
  brand: "Kroger",
  description: "Kroger 2% Reduced Fat Milk",
  productPageURI: "/p/kroger-2-reduced-fat-milk/0001111041700?cid=dis.api",
  aisleLocations: [
    {
      description: "Aisle 35",
      number: "35",
      bayNumber: "13",
      shelfNumber: "2",
    },
  ],
  images: [
    {
      sizes: [
        {
          size: "medium",
          url: "https://www.kroger.com/product/images/medium/front/0001111041700",
        },
      ],
    },
  ],
  items: [
    {
      inventory: { stockLevel: "HIGH" },
      fulfillment: {
        curbside: true,
        delivery: true,
        instore: true,
        shiptohome: false,
      },
      price: { regular: 1.99, promo: 1.59 },
      size: "1 gal",
    },
  ],
};
const outOfStock = {
  ...milk,
  productId: "0001111040101",
  upc: "0001111040101",
  description: "Kroger Whole Milk",
  items: [
    {
      inventory: { stockLevel: "TEMPORARILY_OUT_OF_STOCK" },
      price: { regular: 0.99, promo: 0 },
      size: "1 gal",
    },
  ],
};

function memoryKv() {
  const values = new Map<string, string>();
  return {
    values,
    kv: {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    } as unknown as KVNamespace,
  };
}

function krogerEnv(kv: KVNamespace): Env {
  return {
    OAUTH_KV: kv,
    SALLY_API_URL: "https://sally.example",
    PUBLIC_ORIGIN: "http://localhost:8787",
    KROGER_CLIENT_ID: "sally-kroger-client",
    KROGER_CLIENT_SECRET: "sally-kroger-secret",
    KROGER_REDIRECT_URI: "http://localhost:8787/connect/kroger/callback",
  } as Env;
}

let fetcher: ReturnType<typeof vi.fn>;
let store: ReturnType<typeof memoryKv>;
let env: Env;

beforeEach(() => {
  store = memoryKv();
  env = krogerEnv(store.kv);
  fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    expect(url.hostname).not.toBe("www.ralphs.com");
    if (url.origin === "https://sally.example") {
      if (url.pathname.endsWith("/send-email-otp"))
        return Response.json({ success: true });
      if (url.pathname.endsWith("/verify-email-otp")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          email?: string;
        };
        return Response.json({
          token: "s".repeat(24),
          user: {
            id:
              body.email === "other@example.com" ? "other-user" : "sally-user",
          },
        });
      }
    }
    if (url.pathname.endsWith("/connect/oauth2/token")) {
      const body = String(init?.body ?? "");
      const header = new Headers(init?.headers).get("Authorization") ?? "";
      expect(header.startsWith("Basic ")).toBe(true);
      expect(atob(header.slice(6))).toBe(
        "sally-kroger-client:sally-kroger-secret",
      );
      expect(url.search).toBe("");
      if (body.includes("grant_type=client_credentials"))
        return Response.json({
          access_token: "client-token",
          expires_in: 1800,
          token_type: "bearer",
          scope: "product.compact",
        });
      if (body.includes("grant_type=authorization_code"))
        return Response.json({
          access_token: "user-access-token-value",
          refresh_token: "user-refresh-token-value",
          expires_in: 1800,
          token_type: "bearer",
          scope: "cart.basic:write",
        });
      if (body.includes("grant_type=refresh_token"))
        return Response.json({
          access_token: "refreshed-user-token",
          refresh_token: "user-refresh-token-value",
          expires_in: 1800,
          token_type: "bearer",
          scope: "cart.basic:write",
        });
    }
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${url.pathname.includes("cart") ? "user-access-token-value" : "client-token"}`,
    );
    if (url.pathname.endsWith("/locations"))
      return Response.json({ data: [location] });
    if (/\/locations\/[A-Za-z0-9]{8}$/.test(url.pathname))
      return Response.json({ data: location });
    if (url.pathname.endsWith("/products"))
      return Response.json({ data: [outOfStock, milk] });
    if (
      url.pathname.endsWith("/carts") &&
      (!init?.method || init.method === "GET")
    )
      return Response.json({ data: [] });
    if (url.pathname.endsWith("/carts") && init?.method === "POST")
      return new Response(null, { status: 201 });
    if (url.pathname.endsWith("/cart/add"))
      return new Response(null, { status: 204 });
    if (url.pathname.includes("/items"))
      return new Response(null, { status: 201 });
    return Response.json({ error: "unexpected" }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => vi.unstubAllGlobals());

function cookieHeader(response: Response | null): string {
  const match = (response?.headers.get("Set-Cookie") ?? "").match(
    /(__Host-sally-kroger-[^=]+)=([^;]+)/,
  );
  if (!match) throw new Error("missing browser cookie");
  return `${match[1]}=${match[2]}`;
}

async function connectAccount(code = "auth-code-1") {
  const connect = await executeTool("connect_store", {}, env, identity);
  const start = (connect as { authorization_url: string }).authorization_url;
  const opened = await handleKrogerCallback(new Request(start), env);
  const cookie = cookieHeader(opened);
  const state = new URL(start).searchParams.get("state") ?? "";
  const headers = {
    Origin: "http://localhost:8787",
    Cookie: cookie,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  const email = "shopper@example.com";
  const emailed = await handleKrogerCallback(
    new Request(start, {
      method: "POST",
      headers,
      body: new URLSearchParams({ state, email }),
    }),
    env,
  );
  expect(emailed?.status).toBe(200);
  const confirmed = await handleKrogerCallback(
    new Request(start, {
      method: "POST",
      headers,
      body: new URLSearchParams({ state, email, code: "123456" }),
    }),
    env,
  );
  expect(confirmed?.status).toBe(302);
  const destination = new URL(confirmed?.headers.get("Location") ?? "");
  expect(destination.pathname).toBe("/v1/connect/oauth2/authorize");
  expect(destination.searchParams.get("scope")).toBe("cart.basic:write");
  const done = await handleKrogerCallback(
    new Request(
      `http://localhost:8787/connect/kroger/callback?code=${code}&state=${state}`,
      { headers: { Cookie: cookie } },
    ),
    env,
  );
  return { done, cookie, state, start };
}

function calls() {
  return fetcher.mock.calls.map((call) => ({
    url: new URL(String(call[0])),
    method: (call[1]?.method as string | undefined) ?? "GET",
    body:
      call[1]?.body && String(call[1].body).startsWith("{")
        ? JSON.parse(String(call[1].body))
        : undefined,
  }));
}

describe("Kroger catalogue", () => {
  it("finds Ralphs stores by ZIP without calling ralphs.com", async () => {
    const result = await executeTool(
      "find_stores",
      { zip: "90210-1234" },
      env,
      identity,
    );
    expect(result).toMatchObject({
      grocer: "kroger",
      chain: "Ralphs",
      zip: "90210",
      checkout: false,
      payment: false,
      handoff_url: "https://www.ralphs.com",
      stores: [
        {
          id: "01400943",
          chain: "Ralphs",
          address: "100 Market St",
          city: "Los Angeles",
          state: "CA",
        },
      ],
    });
    const locationCall = calls().find((call) =>
      call.url.pathname.endsWith("/locations"),
    );
    expect(locationCall?.url.origin).toBe("https://api.kroger.com");
    expect(locationCall?.url.searchParams.get("filter.chain")).toBe("Ralphs");
    expect(locationCall?.url.searchParams.get("filter.zipCode.near")).toBe(
      "90210",
    );
    expect(
      fetcher.mock.calls.every(
        (call) => !String(call[0]).includes("ralphs.com"),
      ),
    ).toBe(true);
  });

  it("changes only the chain filter for another Kroger banner", async () => {
    await executeTool(
      "find_stores",
      { zip: "80202", chain: "King Soopers" },
      env,
      identity,
    );
    await executeTool(
      "find_stores",
      { zip: "27601", chain: "Harris Teeter" },
      env,
      identity,
    );
    const chains = calls()
      .filter((call) => call.url.pathname.endsWith("/locations"))
      .map((call) => call.url.searchParams.get("filter.chain"));
    expect(chains).toEqual(["King Soopers", "Harris Teeter"]);
  });

  it("maps price, size, aisle and availability from the Products API", async () => {
    const result = await executeTool(
      "search_products",
      { location_id: "01400943", term: "2% milk" },
      env,
      identity,
    );
    expect(result).toMatchObject({
      chain: "Ralphs",
      checkout: false,
      payment: false,
      products: [
        {
          upc: "0001111040101",
          price: 0.99,
          promo_price: null,
          pack_size: "1 gal",
          in_stock: false,
          availability: "TEMPORARILY_OUT_OF_STOCK",
          currency: "USD",
        },
        {
          upc: "0001111041700",
          price: 1.59,
          regular_price: 1.99,
          promo_price: 1.59,
          pack_size: "1 gal",
          aisle: "Aisle 35, bay 13, shelf 2",
          in_stock: true,
          availability: "HIGH",
          url: "https://www.ralphs.com/p/kroger-2-reduced-fat-milk/0001111041700",
          image_url:
            "https://www.kroger.com/product/images/medium/front/0001111041700",
          fulfillment: { pickup: true, delivery: true, ship: false },
        },
      ],
    });
  });

  it("uses the banner storefront when the chain changes", async () => {
    const result = await executeTool(
      "search_products",
      { location_id: "01400943", term: "milk", chain: "King Soopers" },
      env,
      identity,
    );
    expect(result).toMatchObject({
      handoff_url: "https://www.kingsoopers.com",
      products: [
        {},
        {
          url: "https://www.kingsoopers.com/p/kroger-2-reduced-fat-milk/0001111041700",
        },
      ],
    });
  });

  it("ranks an in-stock catalogue match ahead of a cheaper out-of-stock one", async () => {
    const result = await executeTool(
      "match_store_list",
      {
        location_id: "01400943",
        list: [{ name: "reduced fat milk", quantity: 2, unit: "gal" }],
      },
      env,
      identity,
    );
    expect(result).toMatchObject({
      store_matches: [
        {
          item: "reduced fat milk",
          quantity: 2,
          product: { upc: "0001111041700", in_stock: true },
          alternatives: [{ upc: "0001111040101", in_stock: false }],
        },
      ],
    });
    expect(JSON.stringify(result)).toContain("No order was placed");
    expect(JSON.stringify(result)).not.toContain("order placed successfully");
  });

  it("limits a product term to eight words and skips terms under three characters", async () => {
    await executeTool(
      "search_products",
      {
        location_id: "01400943",
        term: "one two three four five six seven eight nine",
      },
      env,
      identity,
    );
    const term = calls()
      .find((call) => call.url.pathname.endsWith("/products"))
      ?.url.searchParams.get("filter.term");
    expect(term?.split(" ")).toEqual([
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "eight",
    ]);
    fetcher.mockClear();
    const skipped = await executeTool(
      "match_store_list",
      { location_id: "01400943", list: ["no"] },
      env,
      identity,
    );
    expect(skipped).toMatchObject({
      store_matches: [{ product: null }],
    });
    expect(
      fetcher.mock.calls.some((call) => String(call[0]).includes("/products")),
    ).toBe(false);
  });

  it("refuses live calls when Kroger credentials are missing", async () => {
    await expect(
      executeTool(
        "find_stores",
        { zip: "90210" },
        { ...env, KROGER_CLIENT_ID: undefined },
        identity,
      ),
    ).rejects.toThrow("KROGER_CLIENT_ID");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Kroger cart connection", () => {
  it("returns a Sally confirmation link with no client secret", async () => {
    const result = await executeTool("connect_store", {}, env, identity);
    const url = new URL(
      (result as { authorization_url: string }).authorization_url,
    );
    expect(url.origin + url.pathname).toBe(
      "http://localhost:8787/connect/kroger/start",
    );
    expect(url.searchParams.get("state")).toMatch(/^[0-9a-f-]{36}$/);
    expect(url.search).not.toContain("secret");
    expect(url.search).not.toContain("client_id");
    expect(result).toMatchObject({
      connected: false,
      checkout: false,
      payment: false,
    });
  });

  it("exchanges the code only after the same Sally account confirms", async () => {
    const { done: response, state } = await connectAccount("auth-code-1");
    expect(response?.status).toBe(200);
    const html = await response?.text();
    expect(html).toContain("Nothing was ordered");
    expect(html).not.toContain("user-access-token-value");
    expect(html).not.toContain("auth-code-1");
    const saved = [...store.values.values()].find((value) =>
      value.startsWith("enc:v1:"),
    );
    expect(saved).toBeTruthy();
    expect(saved).not.toContain("user-access-token-value");
    expect(saved).not.toContain("sally-kroger-secret");
    const replay = await handleKrogerCallback(
      new Request(
        `http://localhost:8787/connect/kroger/callback?code=auth-code-1&state=${state}`,
      ),
      env,
    );
    expect(replay?.status).toBe(400);
    expect(await replay?.text()).toContain("expired");
  });

  it("adds items through the Cart API and reports that no order was placed", async () => {
    const { done } = await connectAccount("auth-code-2");
    expect(done?.status).toBe(200);
    fetcher.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (
          url.pathname.endsWith("/carts") &&
          (!init?.method || init.method === "GET")
        )
          return Response.json({ data: [] });
        if (init?.method === "POST") return new Response(null, { status: 201 });
        return Response.json({ error: "unexpected" }, { status: 500 });
      },
    );
    const result = await executeTool(
      "add_to_cart",
      {
        items: [{ upc: "0001111041700", quantity: 2, name: "2% milk" }],
      },
      env,
      identity,
    );
    expect(result).toMatchObject({
      chain: "Ralphs",
      modality: "PICKUP",
      accepted: true,
      order_placed: false,
      checkout: false,
      payment: false,
      cart_verified: false,
      handoff_url: "https://www.ralphs.com",
    });
    expect((result as { message: string }).message).toContain(
      "No order was placed",
    );
    const post = fetcher.mock.calls.find(
      (call) =>
        String(call[0]) === "https://api.kroger.com/v1/carts" &&
        call[1]?.method === "POST",
    );
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post?.[1].body))).toEqual({
      items: [
        {
          upc: "0001111041700",
          quantity: 2,
          modality: "PICKUP",
          allowSubstitutes: true,
        },
      ],
    });
    expect(post?.[1].headers.Authorization).toBe(
      "Bearer user-access-token-value",
    );
  });

  it("uses the public add endpoint when cart reads are forbidden", async () => {
    await connectAccount("auth-code-3");
    fetcher.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/carts"))
          return Response.json(
            { errors: { reason: "missing required scopes" } },
            { status: 403 },
          );
        if (url.pathname.endsWith("/cart/add") && init?.method === "PUT")
          return new Response(null, { status: 204 });
        return Response.json({ error: "unexpected" }, { status: 500 });
      },
    );
    const result = await executeTool(
      "add_to_cart",
      {
        chain: "Fred Meyer",
        modality: "DELIVERY",
        items: [{ upc: "0001111041700", quantity: 1 }],
      },
      env,
      identity,
    );
    expect(result).toMatchObject({
      chain: "Fred Meyer",
      modality: "DELIVERY",
      order_placed: false,
      handoff_url: "https://www.fredmeyer.com",
    });
    const put = fetcher.mock.calls.find((call) => call[1]?.method === "PUT");
    expect(String(put?.[0])).toBe("https://api.kroger.com/v1/cart/add");
    expect(JSON.parse(String(put?.[1].body))).toEqual({
      items: [{ upc: "0001111041700", quantity: 1, modality: "DELIVERY" }],
    });
  });

  it("adds to an existing cart by id", async () => {
    await connectAccount("auth-code-4");
    fetcher.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (
          url.pathname.endsWith("/carts") &&
          (!init?.method || init.method === "GET")
        )
          return Response.json({
            data: [{ id: "2b9b3963-5cac-42f8-9d28-7bebdec0b9e4" }],
          });
        if (url.pathname.endsWith("/items") && init?.method === "POST")
          return new Response(JSON.stringify({ data: [{ id: "cart" }] }), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          });
        return Response.json({ error: "unexpected" }, { status: 500 });
      },
    );
    await executeTool(
      "add_to_cart",
      { items: [{ upc: "0001111041700", quantity: 1 }] },
      env,
      identity,
    );
    const post = fetcher.mock.calls.find((call) =>
      String(call[0]).endsWith("/items"),
    );
    expect(String(post?.[0])).toBe(
      "https://api.kroger.com/v1/carts/2b9b3963-5cac-42f8-9d28-7bebdec0b9e4/items",
    );
  });

  it("requires a connected customer before adding to a cart", async () => {
    await expect(
      executeTool(
        "add_to_cart",
        { items: [{ upc: "0001111041700", quantity: 1 }] },
        env,
        identity,
      ),
    ).rejects.toThrow("connect_store");
  });

  it("forgets the saved connection without calling Kroger", async () => {
    await connectAccount("auth-code-5");
    fetcher.mockClear();
    const result = await executeTool("disconnect_store", {}, env, identity);
    expect(result).toMatchObject({
      disconnected: true,
      checkout: false,
      payment: false,
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      [...store.values.keys()].some((key) =>
        key.startsWith("kroger:customer:"),
      ),
    ).toBe(false);
  });

  it("rejects a denied Kroger redirect without exchanging a code", async () => {
    const response = await handleKrogerCallback(
      new Request(
        "http://localhost:8787/connect/kroger/callback?error=access_denied&state=00000000-0000-4000-8000-000000000000",
      ),
      env,
    );
    expect(response?.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not save a Kroger token for a different Sally account", async () => {
    const connect = await executeTool("connect_store", {}, env, identity);
    const start = (connect as { authorization_url: string }).authorization_url;
    const opened = await handleKrogerCallback(new Request(start), env);
    const cookie = cookieHeader(opened);
    const state = new URL(start).searchParams.get("state") ?? "";
    const headers = {
      Origin: "http://localhost:8787",
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    };
    await handleKrogerCallback(
      new Request(start, {
        method: "POST",
        headers,
        body: new URLSearchParams({ state, email: "other@example.com" }),
      }),
      env,
    );
    const rejected = await handleKrogerCallback(
      new Request(start, {
        method: "POST",
        headers,
        body: new URLSearchParams({
          state,
          email: "other@example.com",
          code: "123456",
        }),
      }),
      env,
    );
    expect(rejected?.status).toBe(400);
    expect(await rejected?.text()).toContain("different Sally account");
    expect(
      fetcher.mock.calls.some((call) =>
        String(call[0]).includes("/connect/oauth2/token"),
      ),
    ).toBe(false);
  });

  it("refuses the Kroger callback without the confirmation browser", async () => {
    const connect = await executeTool("connect_store", {}, env, identity);
    const start = (connect as { authorization_url: string }).authorization_url;
    const state = new URL(start).searchParams.get("state") ?? "";
    const response = await handleKrogerCallback(
      new Request(
        `http://localhost:8787/connect/kroger/callback?code=auth-code-open&state=${state}`,
      ),
      env,
    );
    expect(response?.status).toBe(400);
    expect(
      fetcher.mock.calls.some((call) =>
        String(call[0]).includes("/connect/oauth2/token"),
      ),
    ).toBe(false);
  });

  it("retries a catalogue call when the cached client token is rejected", async () => {
    let grants = 0;
    fetcher.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const authorization = new Headers(init?.headers).get("Authorization");
        if (url.pathname.endsWith("/connect/oauth2/token")) {
          grants += 1;
          return Response.json({
            access_token: grants === 1 ? "rejected-token" : "fresh-token",
            expires_in: 1800,
            token_type: "bearer",
            scope: "product.compact",
          });
        }
        if (/\/locations\/[A-Za-z0-9]{8}$/.test(url.pathname))
          return Response.json({ data: location });
        if (url.pathname.endsWith("/products")) {
          if (authorization !== "Bearer fresh-token")
            return Response.json({ error: "unauthorized" }, { status: 401 });
          return Response.json({ data: [milk] });
        }
        return Response.json({ error: "unexpected" }, { status: 500 });
      },
    );
    const result = await executeTool(
      "search_products",
      { location_id: "01400943", term: "milk" },
      env,
      identity,
    );
    expect(grants).toBe(2);
    expect(result).toMatchObject({ products: [{ upc: "0001111041700" }] });
  });

  it("uses the store banner when a search does not name a chain", async () => {
    fetcher.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/connect/oauth2/token"))
        return Response.json({
          access_token: "client-token",
          expires_in: 1800,
          token_type: "bearer",
          scope: "product.compact",
        });
      if (/\/locations\/[A-Za-z0-9]{8}$/.test(url.pathname))
        return Response.json({
          data: { ...location, chain: "Fred Meyer" },
        });
      if (url.pathname.endsWith("/products"))
        return Response.json({ data: [milk] });
      return Response.json({ error: "unexpected" }, { status: 500 });
    });
    const result = await executeTool(
      "search_products",
      { location_id: "01400943", term: "milk" },
      env,
      identity,
    );
    expect(result).toMatchObject({
      chain: "Fred Meyer",
      handoff_url: "https://www.fredmeyer.com",
      products: [
        {
          url: "https://www.fredmeyer.com/p/kroger-2-reduced-fat-milk/0001111041700",
        },
      ],
    });
  });

  it("does not match an unrelated in-stock product", async () => {
    fetcher.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/connect/oauth2/token"))
        return Response.json({
          access_token: "client-token",
          expires_in: 1800,
          token_type: "bearer",
          scope: "product.compact",
        });
      if (/\/locations\/[A-Za-z0-9]{8}$/.test(url.pathname))
        return Response.json({ data: location });
      if (url.pathname.endsWith("/products"))
        return Response.json({
          data: [
            {
              ...milk,
              description: "Orange Juice",
              productId: "0000000000001",
              upc: "0000000000001",
              items: [
                {
                  inventory: { stockLevel: "HIGH" },
                  price: { regular: 3 },
                  size: "1 gal",
                },
              ],
            },
            outOfStock,
          ],
        });
      return Response.json({ error: "unexpected" }, { status: 500 });
    });
    const result = await executeTool(
      "match_store_list",
      { location_id: "01400943", list: ["whole milk"] },
      env,
      identity,
    );
    expect(result).toMatchObject({
      store_matches: [{ product: { upc: "0001111040101", in_stock: false } }],
    });
  });

  it("keeps a lowercase Ralphs chain on the Ralphs site", async () => {
    const result = await executeTool(
      "search_products",
      { location_id: "01400943", term: "milk", chain: "ralphs" },
      env,
      identity,
    );
    expect(result).toMatchObject({
      chain: "Ralphs",
      handoff_url: "https://www.ralphs.com",
      products: [
        {},
        { url: expect.stringContaining("https://www.ralphs.com/p/") },
      ],
    });
  });

  it("does not send an unknown chain to the Kroger website", async () => {
    const result = await executeTool(
      "find_stores",
      { zip: "90210", chain: "Neighborhood Market" },
      env,
      identity,
    );
    expect(result).toMatchObject({
      chain: "Neighborhood Market",
      handoff_url: null,
    });
    expect(JSON.stringify(result)).not.toContain("www.kroger.com");
  });

  it("reports items already added when a later cart item fails", async () => {
    await connectAccount("auth-code-partial");
    let posts = 0;
    fetcher.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (
          url.pathname.endsWith("/carts") &&
          (!init?.method || init.method === "GET")
        )
          return Response.json({
            data: [{ id: "2b9b3963-5cac-42f8-9d28-7bebdec0b9e4" }],
          });
        if (url.pathname.endsWith("/items")) {
          posts += 1;
          if (posts === 1) return new Response(null, { status: 201 });
          return Response.json(
            { errors: { reason: "unavailable" } },
            { status: 500 },
          );
        }
        return Response.json({ error: "unexpected" }, { status: 500 });
      },
    );
    await expect(
      executeTool(
        "add_to_cart",
        {
          items: [
            { upc: "0001111041700", quantity: 1 },
            { upc: "0001111040101", quantity: 1 },
          ],
        },
        env,
        identity,
      ),
    ).rejects.toThrow(/0001111041700/);
  });

  it("does not restore a token refreshed after disconnect", async () => {
    await connectAccount("auth-code-race");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 2 * 3600 * 1000);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fetcher.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = String(init?.body ?? "");
        const url = new URL(String(input));
        if (body.includes("grant_type=refresh_token")) {
          await gate;
          return Response.json({
            access_token: "refreshed-user-token",
            refresh_token: "user-refresh-token-value",
            expires_in: 1800,
            token_type: "bearer",
            scope: "cart.basic:write",
          });
        }
        if (url.pathname.endsWith("/carts")) return Response.json({ data: [] });
        return Response.json({ error: "unexpected" }, { status: 500 });
      },
    );
    const adding = executeTool(
      "add_to_cart",
      { items: [{ upc: "0001111041700", quantity: 1 }] },
      env,
      identity,
    );
    await vi.waitFor(() =>
      expect(
        fetcher.mock.calls.some((call) =>
          String(call[1]?.body ?? "").includes("grant_type=refresh_token"),
        ),
      ).toBe(true),
    );
    await executeTool("disconnect_store", {}, env, identity);
    release();
    await expect(adding).rejects.toThrow(
      /current connection was left in place/,
    );
    clock.mockRestore();
    expect(await executeTool("connect_store", {}, env, identity)).toMatchObject(
      { connected: false },
    );
  });
});

it("rejects unknown grocers, checkout fields and unbounded store lists", () => {
  expect(
    toolInputs.find_stores.safeParse({ zip: "90210", grocer: "instacart" })
      .success,
  ).toBe(false);
  expect(
    toolInputs.add_to_cart.safeParse({
      items: [{ upc: "0001111041700", quantity: 1 }],
      pay: true,
    }).success,
  ).toBe(false);
  expect(
    toolInputs.match_store_list.safeParse({
      location_id: "01400943",
      list: Array.from({ length: 11 }, () => "milk"),
    }).success,
  ).toBe(false);
  expect(toolInputs.find_stores.safeParse({ zip: "90210" }).success).toBe(true);
});
