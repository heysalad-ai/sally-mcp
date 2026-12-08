import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { executeTool } from "../src/tools";
import { toolInputs } from "../src/schemas";
import type { Env, Identity } from "../src/types";

const identity: Identity = {
  userId: "sally-user",
  upstreamToken: "sally-token",
  scopes: ["sally:tools"],
};
const keys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

function memoryKv() {
  const values = new Map<string, string>();
  return {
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

function env(): Env {
  return {
    OAUTH_KV: memoryKv().kv,
    SALLY_API_URL: "https://sally.example",
    PUBLIC_ORIGIN: "http://localhost:8787",
    WALMART_CONSUMER_ID: "sally-walmart-consumer",
    WALMART_PUBLISHER_ID: "impact-publisher",
    WALMART_KEY_VERSION: "1",
    WALMART_PRIVATE_KEY: keys.privateKey,
    INSTACART_API_KEY: "instacart-development-key",
  } as Env;
}

function signatureOk(init: RequestInit | undefined): boolean {
  const headers = new Headers(init?.headers);
  const canonical = `${headers.get("WM_CONSUMER.ID")}\n${headers.get("WM_CONSUMER.INTIMESTAMP")}\n${headers.get("WM_SEC.KEY_VERSION")}\n`;
  const signature = headers.get("WM_SEC.AUTH_SIGNATURE");
  if (!signature) return false;
  const verify = createVerify("RSA-SHA256");
  verify.update(canonical);
  verify.end();
  return verify.verify(keys.publicKey, Buffer.from(signature, "base64"));
}

let fetcher: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.protocol).toBe("https:");
    expect([
      "www.walmart.com",
      "www.aldi.com",
      "www.instacart.com",
    ]).not.toContain(url.hostname);
    if (url.hostname === "developer.api.walmart.com") {
      expect(signatureOk(init)).toBe(true);
      expect(String(init?.body ?? "")).not.toContain("PRIVATE KEY");
      if (url.pathname.endsWith("/stores"))
        return Response.json([
          {
            no: 2119,
            name: "Walmart Supercenter",
            streetAddress: "100 Market St",
            city: "Los Angeles",
            stateProvCode: "CA",
            zip: "90210",
            phoneNumber: "3105550100",
            coordinates: [-118.4, 34.09],
          },
        ]);
      if (url.pathname.endsWith("/search"))
        return Response.json({
          items: [
            {
              itemId: 111,
              name: "Great Value 2% Milk",
              salePrice: 9.99,
            },
            { itemId: 222, name: "Whole milk gallon", salePrice: 1 },
          ],
        });
      if (url.pathname.endsWith("/items")) {
        expect(url.searchParams.get("zipCode")).toBe("90210");
        expect(url.searchParams.has("storeId")).toBe(false);
        expect(url.searchParams.get("publisherId")).toBe("impact-publisher");
        return Response.json({
          items: [
            {
              itemId: 111,
              name: "Great Value 2% Reduced Fat Milk",
              salePrice: 3.48,
              msrp: 3.98,
              upc: "078742012345",
              brandName: "Great Value",
              size: "1 gal",
              stock: "Available",
              availableOnline: true,
              offerType: "ONLINE_AND_STORE",
              mediumImage:
                "https://i5.walmartimages.com/asr/milk.jpeg?odnHeight=180",
            },
          ],
        });
      }
    }
    if (url.hostname === "connect.dev.instacart.tools") {
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer instacart-development-key",
      );
      if (url.pathname.endsWith("/retailers")) {
        expect(url.searchParams.get("postal_code")).toBe("90210");
        expect(url.searchParams.get("country_code")).toBe("US");
        return Response.json({
          retailers: [
            { retailer_key: "aldi", name: "ALDI" },
            { retailer_key: "ralphs", name: "Ralphs" },
          ],
        });
      }
      if (url.pathname.endsWith("/recipe") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          link_type?: string;
          ingredients?: { name?: string; measurements?: { unit?: string }[] }[];
        };
        expect(body.link_type).toBe("recipe");
        if (body.ingredients?.[0]?.name === "bushel of apples")
          expect(body.ingredients[0]?.measurements?.[0]?.unit).toBe("each");
        return Response.json({
          products_link_url:
            "https://www.instacart.com/store/recipes/396179?aff_id=4204",
        });
      }
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => vi.unstubAllGlobals());

it("keeps Kroger as the default grocer and rejects an unknown one", () => {
  expect(toolInputs.find_stores.safeParse({ zip: "90210" }).success).toBe(true);
  expect(
    toolInputs.find_stores.safeParse({ zip: "90210", grocer: "instacart" })
      .success,
  ).toBe(false);
  expect(
    toolInputs.search_products.safeParse({
      grocer: "walmart",
      location_id: "2119",
      term: "milk",
    }).success,
  ).toBe(false);
  expect(
    toolInputs.add_to_cart.safeParse({
      grocer: "aldi",
      location_id: "aldi",
      items: [{ quantity: 1 }],
    }).success,
  ).toBe(false);
});

it("finds Walmart stores without claiming delivery or locking the store", async () => {
  const result = await executeTool(
    "find_stores",
    { grocer: "walmart", zip: "90210", radius_miles: 5 },
    env(),
    identity,
  );
  expect(result).toMatchObject({
    grocer: "walmart",
    delivery_available: "unspecified",
    radius_applied: false,
    selected_store_locked: false,
    order_placed: false,
    checkout: false,
    payment: false,
    stores: [
      {
        id: "2119",
        city: "Los Angeles",
        latitude: 34.09,
        longitude: -118.4,
      },
    ],
  });
  expect(JSON.stringify(result)).toContain("does not report grocery delivery");
  const call = fetcher.mock.calls[0];
  expect(String(call?.[0])).toContain("/v2/stores?zip=90210");
});

it("prices Walmart products for the shopper ZIP and opens an affiliate cart link", async () => {
  const current = env();
  const search = await executeTool(
    "search_products",
    { grocer: "walmart", location_id: "2119", zip: "90210", term: "milk" },
    current,
    identity,
  );
  expect(search).toMatchObject({
    location_id: "2119",
    selected_store_locked: false,
    products: [
      {
        id: "111",
        price: 3.48,
        regular_price: 3.98,
        pack_size: "1 gal",
        in_stock: true,
        url: "https://www.walmart.com/ip/111",
        image_url: "https://i5.walmartimages.com/asr/milk.jpeg?odnHeight=180",
      },
    ],
  });
  expect(JSON.stringify(search)).not.toContain("9.99");
  const cart = await executeTool(
    "add_to_cart",
    {
      grocer: "walmart",
      location_id: "2119",
      zip: "90210",
      items: [{ item_id: "111", quantity: 2, name: "2% milk" }],
    },
    current,
    identity,
  );
  expect(cart).toMatchObject({
    accepted: false,
    cart_api: false,
    order_placed: false,
    checkout: false,
    payment: false,
    modality: "DELIVERY",
    modality_sent: false,
    selected_store_locked: false,
  });
  const handoff = new URL(
    String((cart as { handoff_url: string }).handoff_url),
  );
  expect(handoff.origin).toBe("https://affil.walmart.com");
  expect(handoff.pathname).toBe("/cart/addToCart");
  expect(handoff.searchParams.get("items")).toBe("111|2");
  expect(JSON.stringify(cart)).toContain("does not place an order");
});

it("lists Aldi only when Instacart does, then hands off without a price", async () => {
  const current = env();
  const stores = await executeTool(
    "find_stores",
    { grocer: "aldi", zip: "90210-1234" },
    current,
    identity,
  );
  expect(stores).toMatchObject({
    delivery_available: "instacart_lists_aldi",
    selected_store_locked: false,
    stores: [{ id: "aldi", name: "ALDI", address: "" }],
  });
  expect(JSON.stringify(stores)).not.toContain("ralphs");
  const matched = await executeTool(
    "match_store_list",
    {
      grocer: "aldi",
      location_id: "aldi",
      list: [{ name: "whole milk", quantity: 1, unit: "gallon" }],
    },
    current,
    identity,
  );
  expect(matched).toMatchObject({
    price_available: false,
    retailer_default: true,
    order_placed: false,
    checkout: false,
    store_matches: [{ product: { price: null, name: "whole milk" } }],
  });
  const handoff = new URL(
    String((matched as { handoff_url: string }).handoff_url),
  );
  expect(handoff.origin).toBe("https://www.instacart.com");
  expect(handoff.pathname).toBe("/store/recipes/396179");
  expect(handoff.searchParams.get("retailer_key")).toBe("aldi");
  expect(handoff.searchParams.get("aff_id")).toBe("4204");
  const posts = () =>
    fetcher.mock.calls.filter(
      (call) =>
        String(call[0]).includes("/recipe") && call[1]?.method === "POST",
    );
  expect(posts()).toHaveLength(1);
  await executeTool(
    "match_store_list",
    {
      grocer: "aldi",
      location_id: "aldi",
      list: [{ name: "whole milk", quantity: 1, unit: "gallon" }],
    },
    current,
    identity,
  );
  expect(posts()).toHaveLength(1);
  const added = await executeTool(
    "add_to_cart",
    {
      grocer: "aldi",
      location_id: "aldi",
      items: [{ name: "bushel of apples", quantity: 2, unit: "bushel" }],
    },
    current,
    identity,
  );
  expect(added).toMatchObject({
    modality: "DELIVERY",
    modality_sent: false,
    order_placed: false,
    cart_api: false,
  });
  expect(JSON.stringify(added)).toContain("bushel");
  expect(JSON.stringify(added)).not.toContain("instacart-development-key");
});

it("does not pin a retailer on a non-recipe Instacart link", async () => {
  fetcher.mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/recipe"))
        return Response.json({
          products_link_url:
            "https://www.instacart.com/store/shopping-list/abc",
        });
      return Response.json({ error: "unexpected" }, { status: 500 });
    },
  );
  const result = await executeTool(
    "search_products",
    { grocer: "aldi", location_id: "aldi", term: "oat milk" },
    env(),
    identity,
  );
  const handoff = new URL(
    String((result as { handoff_url: string }).handoff_url),
  );
  expect(handoff.searchParams.has("retailer_key")).toBe(false);
  expect((result as { retailer_default: boolean }).retailer_default).toBe(
    false,
  );
  expect(JSON.stringify(result)).toContain("Choose Aldi");
});

it("refuses an Instacart link that is not on Instacart", async () => {
  fetcher.mockImplementation(async () =>
    Response.json({
      products_link_url: "https://evil.example/store/recipes/1",
    }),
  );
  await expect(
    executeTool(
      "search_products",
      { grocer: "aldi", location_id: "aldi", term: "oat milk" },
      env(),
      identity,
    ),
  ).rejects.toThrow(/unexpected address/);
});

it("does not start a Walmart or Aldi customer login", async () => {
  const current = env();
  const walmart = await executeTool(
    "connect_store",
    { grocer: "walmart" },
    current,
    identity,
  );
  expect(walmart).toMatchObject({
    account_connection_required: false,
    connected: false,
    order_placed: false,
  });
  expect(walmart).not.toHaveProperty("authorization_url");
  const aldi = await executeTool(
    "disconnect_store",
    { grocer: "aldi" },
    current,
    identity,
  );
  expect(aldi).toMatchObject({ disconnected: true, order_placed: false });
  expect(fetcher).not.toHaveBeenCalled();
});
