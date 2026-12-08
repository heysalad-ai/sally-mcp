import { z } from "zod";
import type { Env } from "../../types";
import { ToolError } from "../../upstream";
import type {
  CatalogueProduct,
  FindStoresQuery,
  MatchListQuery,
  SearchProductsQuery,
  StoreMatch,
  StoreSummary,
} from "../types";
import { canonicalChain, checkoutNote, storefrontFor } from "./chains";
import {
  clientAccessToken,
  forgetClientToken,
  krogerRequest,
  safeReason,
  type KrogerResponse,
} from "./client";

const aisleField = z
  .union([z.string(), z.number()])
  .optional()
  .transform((value) => (value === undefined ? undefined : String(value)));
const locationResponse = z.object({
  data: z.array(
    z
      .object({
        locationId: z.string(),
        chain: z.string().optional(),
        name: z.string().optional(),
        phone: z.string().optional(),
        address: z
          .object({
            addressLine1: z.string().optional(),
            city: z.string().optional(),
            state: z.string().optional(),
            zipCode: z.string().optional(),
          })
          .passthrough()
          .optional(),
        geolocation: z
          .object({
            latitude: z.number().optional(),
            longitude: z.number().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough(),
  ),
});

const productResponse = z.object({
  data: z.array(
    z
      .object({
        productId: z.string(),
        upc: z.string().optional(),
        brand: z.string().optional(),
        description: z.string(),
        productPageURI: z.string().optional(),
        aisleLocations: z
          .array(
            z
              .object({
                description: z.string().optional(),
                number: aisleField,
                bayNumber: aisleField,
                shelfNumber: aisleField,
              })
              .passthrough(),
          )
          .optional(),
        images: z
          .array(
            z
              .object({
                sizes: z
                  .array(
                    z
                      .object({
                        size: z.string().optional(),
                        url: z.string().optional(),
                      })
                      .passthrough(),
                  )
                  .optional(),
              })
              .passthrough(),
          )
          .optional(),
        items: z
          .array(
            z
              .object({
                size: z.string().optional(),
                inventory: z
                  .object({ stockLevel: z.string().optional() })
                  .optional(),
                fulfillment: z
                  .object({
                    curbside: z.boolean().optional(),
                    delivery: z.boolean().optional(),
                    instore: z.boolean().optional(),
                    shiptohome: z.boolean().optional(),
                  })
                  .optional(),
                price: z
                  .object({
                    regular: z.number().optional(),
                    promo: z.number().optional(),
                  })
                  .optional(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough(),
  ),
});

function raise(response: KrogerResponse, ok: number[]): void {
  if (ok.includes(response.status)) return;
  if (response.status === 401)
    throw new ToolError(
      "KROGER_UNAUTHORIZED",
      "Kroger rejected the access token.",
    );
  if (response.status === 429)
    throw new ToolError(
      "RATE_LIMITED",
      "Kroger's API rate limit was reached. Try again later. Nothing was ordered.",
    );
  const reason = safeReason(response.json);
  throw new ToolError(
    "KROGER_UNAVAILABLE",
    `Kroger API request failed (${response.status}${reason ? `: ${reason}` : ""}). Nothing was ordered.`,
  );
}

async function withClient<T>(
  env: Env,
  run: (token: string) => Promise<T>,
): Promise<T> {
  try {
    return await run(await clientAccessToken(env));
  } catch (error) {
    if (!(error instanceof ToolError) || error.code !== "KROGER_UNAUTHORIZED")
      throw error;
  }
  await forgetClientToken(env);
  return run(await clientAccessToken(env));
}

function httpsUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function productUrl(chain: string, uri: string | undefined): string | null {
  const origin = storefrontFor(chain);
  if (!origin || !uri) return null;
  const path = uri.split("?")[0] ?? "";
  if (!/^\/p\/[A-Za-z0-9._~/-]+$/.test(path) || path.includes(".."))
    return null;
  return `${origin}${path}`;
}

function imageUrl(
  images:
    { sizes?: { size?: string; url?: string }[] | undefined }[] | undefined,
): string | null {
  const sizes = images?.flatMap((image) => image.sizes ?? []) ?? [];
  const medium = sizes.find((size) => size.size === "medium") ?? sizes[0];
  return httpsUrl(medium?.url);
}

function formatAisle(
  location:
    | {
        description?: string;
        number?: string;
        bayNumber?: string;
        shelfNumber?: string;
      }
    | undefined,
): string | null {
  if (!location) return null;
  const parts: string[] = [];
  if (location.description) parts.push(location.description);
  else if (location.number) parts.push(`Aisle ${location.number}`);
  if (location.bayNumber) parts.push(`bay ${location.bayNumber}`);
  if (location.shelfNumber) parts.push(`shelf ${location.shelfNumber}`);
  return parts.join(", ") || null;
}

function stock(level: string | undefined): {
  in_stock: boolean | null;
  availability: string;
} {
  if (level === "HIGH" || level === "LOW")
    return { in_stock: true, availability: level };
  if (level === "TEMPORARILY_OUT_OF_STOCK")
    return { in_stock: false, availability: level };
  if (level && /^[A-Z0-9_]{1,40}$/.test(level))
    return { in_stock: null, availability: level };
  return { in_stock: null, availability: "unspecified" };
}

function mapProduct(
  chain: string,
  raw: z.infer<typeof productResponse>["data"][number],
): CatalogueProduct | null {
  const upc = (raw.upc ?? raw.productId).replace(/\s/g, "");
  if (!/^\d{8,14}$/.test(upc)) return null;
  const item = raw.items?.[0];
  const regular =
    typeof item?.price?.regular === "number" ? item.price.regular : null;
  const promo =
    typeof item?.price?.promo === "number" && item.price.promo > 0
      ? item.price.promo
      : null;
  const level = stock(item?.inventory?.stockLevel);
  const flag = (value: boolean | undefined) =>
    typeof value === "boolean" ? value : null;
  return {
    id: raw.productId,
    upc,
    name: raw.description,
    brand: raw.brand ?? null,
    price: promo ?? regular,
    regular_price: regular,
    promo_price: promo,
    currency: "USD",
    pack_size: item?.size ?? null,
    aisle: formatAisle(raw.aisleLocations?.[0]),
    availability: level.availability,
    in_stock: level.in_stock,
    fulfillment: {
      pickup: flag(item?.fulfillment?.curbside),
      delivery: flag(item?.fulfillment?.delivery),
      in_store: flag(item?.fulfillment?.instore),
      ship: flag(item?.fulfillment?.shiptohome),
    },
    image_url: imageUrl(raw.images),
    url: productUrl(chain, raw.productPageURI),
  };
}

export function krogerTerm(name: string): string | null {
  const term = name.trim().split(/\s+/).slice(0, 8).join(" ");
  return term.length >= 3 ? term : null;
}

function tokens(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export function rankProducts(
  query: string,
  products: CatalogueProduct[],
): CatalogueProduct[] {
  return products
    .map((product, index) => {
      const wanted = tokens(query);
      const hay = new Set(tokens(`${product.brand ?? ""} ${product.name}`));
      let score = 0;
      let hits = 0;
      for (const token of wanted) {
        if (hay.has(token)) {
          hits += 1;
          score += 2;
        }
      }
      if (hits === 0) return null;
      if (wanted.length && hits === wanted.length) score += 3;
      if (product.in_stock === true) score += 4;
      if (product.in_stock === false) score -= 6;
      score -= index * 0.01;
      return { product, index, score };
    })
    .filter((entry) => entry !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.product);
}

const boundary = (chain: string | null) => ({
  grocer: "kroger" as const,
  chain,
  checkout: false as const,
  payment: false as const,
  handoff_url: chain ? storefrontFor(chain) : null,
  disclaimer: `Prices, aisles and stock are Kroger API observations for this store, not a placed order. ${chain ? checkoutNote(chain) : "No order was placed and nothing was paid. Check out on the store's own website or app."}`,
});

const locationRecord = z.object({ chain: z.string().optional() }).passthrough();

async function bannerForLocation(
  env: Env,
  locationId: string,
  requested?: string,
): Promise<string | null> {
  if (requested) return canonicalChain(requested);
  try {
    const response = await withClient(env, async (token) => {
      const response = await krogerRequest(
        env,
        `locations/${locationId}`,
        token,
      );
      raise(response, [200]);
      return response;
    });
    const parsed = z
      .object({
        chain: z.string().optional(),
        data: z.union([locationRecord, z.array(locationRecord)]).optional(),
      })
      .passthrough()
      .safeParse(response.json);
    if (!parsed.success) return null;
    const data = parsed.data.data;
    const raw =
      parsed.data.chain ?? (Array.isArray(data) ? data[0]?.chain : data?.chain);
    return raw ? canonicalChain(raw) : null;
  } catch {
    return null;
  }
}

export async function findKrogerStores(env: Env, query: FindStoresQuery) {
  const zip = query.zip.slice(0, 5);
  const chain = canonicalChain(query.chain);
  const response = await withClient(env, async (token) => {
    const response = await krogerRequest(env, "locations", token, {
      query: {
        "filter.zipCode.near": zip,
        "filter.chain": chain,
        "filter.limit": String(query.limit),
        "filter.radiusInMiles": String(query.radiusMiles),
      },
    });
    raise(response, [200]);
    return response;
  });
  const parsed = locationResponse.safeParse(response.json);
  if (!parsed.success)
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger returned an unexpected store list. Nothing was ordered.",
    );
  const stores: StoreSummary[] = parsed.data.data.map((store) => ({
    id: store.locationId,
    chain: store.chain ?? chain,
    name: store.name ?? store.chain ?? chain,
    address: store.address?.addressLine1 ?? "",
    city: store.address?.city ?? "",
    state: store.address?.state ?? "",
    zip: store.address?.zipCode ?? zip,
    phone: store.phone ?? null,
    latitude: store.geolocation?.latitude ?? null,
    longitude: store.geolocation?.longitude ?? null,
  }));
  return {
    ...boundary(chain),
    zip,
    radius_miles: query.radiusMiles,
    source: "Kroger Locations API",
    stores,
    notes: [
      {
        style: "amber" as const,
        text: stores.length
          ? "Pick a location id before searching products. Sally has not added anything to a cart."
          : "No stores were returned for this ZIP and chain. Try a nearby ZIP or another Kroger-family chain name.",
      },
    ],
  };
}

export async function searchKrogerProducts(
  env: Env,
  query: SearchProductsQuery,
) {
  const chain = await bannerForLocation(env, query.locationId, query.chain);
  const term = krogerTerm(query.term);
  if (!term)
    throw new ToolError(
      "INVALID_SEARCH",
      "Kroger product search needs a term of at least 3 characters and at most 8 words.",
    );
  const products = await fetchProducts(env, query.locationId, term, {
    chain,
    limit: query.limit,
  });
  return {
    ...boundary(chain),
    location_id: query.locationId,
    term,
    source: "Kroger Products API",
    products,
    notes: [
      {
        style: "amber" as const,
        text: "Confirm pack size, quantity and allergens on the product page. A missing stock level is not proof the item is in stock.",
      },
    ],
  };
}

async function fetchProducts(
  env: Env,
  locationId: string,
  term: string,
  query: { chain: string | null; limit: number },
): Promise<CatalogueProduct[]> {
  const response = await withClient(env, async (token) => {
    const response = await krogerRequest(env, "products", token, {
      query: {
        "filter.term": term,
        "filter.locationId": locationId,
        "filter.limit": String(query.limit),
      },
    });
    raise(response, [200]);
    return response;
  });
  const parsed = productResponse.safeParse(response.json);
  if (!parsed.success)
    throw new ToolError(
      "KROGER_UNAVAILABLE",
      "Kroger returned an unexpected product list. Nothing was ordered.",
    );
  return parsed.data.data
    .map((product) => mapProduct(query.chain ?? "", product))
    .filter((product): product is CatalogueProduct => product !== null)
    .slice(0, query.limit);
}

export async function matchKrogerList(env: Env, query: MatchListQuery) {
  const chain = await bannerForLocation(env, query.locationId, query.chain);
  const matches: StoreMatch[] = [];
  for (const item of query.items) {
    const term = krogerTerm(item.name);
    const notes: StoreMatch["notes"] = [
      {
        style: "amber",
        text: "This ranking compares the ingredient text with Kroger catalogue results. It is not Sally's sense-check model. Confirm the pack covers the quantity before adding it to a cart.",
      },
    ];
    if (item.unit)
      notes.push({
        style: "amber",
        text: `Requested ${item.quantity} ${item.unit}. Sally did not convert that into a pack count.`,
      });
    if (!term) {
      notes.push({
        style: "amber",
        text: "This item is too short for the Kroger product search.",
      });
      matches.push({
        item: item.name,
        quantity: item.quantity,
        unit: item.unit ?? null,
        product: null,
        alternatives: [],
        notes,
      });
      continue;
    }
    const ranked = rankProducts(
      item.name,
      await fetchProducts(env, query.locationId, term, {
        chain,
        limit: 6,
      }),
    );
    const product = ranked[0] ?? null;
    if (!product)
      notes.push({
        style: "amber",
        text: "No catalogue product was returned for this item at the selected store.",
      });
    else if (product.in_stock === false)
      notes.push({
        style: "amber",
        text: "Kroger marked the closest match temporarily out of stock.",
      });
    else if (product.in_stock === null)
      notes.push({
        style: "amber",
        text: "Kroger did not return a stock level. Stock is confirmed when you check out.",
      });
    matches.push({
      item: item.name,
      quantity: item.quantity,
      unit: item.unit ?? null,
      product,
      alternatives: ranked.slice(1, 3),
      notes,
    });
  }
  return {
    ...boundary(chain),
    location_id: query.locationId,
    source: "Kroger Products API",
    store_matches: matches,
  };
}
