import { z } from "zod";
import type { Env } from "../../types";
import { ToolError } from "../../upstream";
import { rankProducts } from "../kroger/catalog";
import type {
  CatalogueProduct,
  FindStoresQuery,
  MatchListQuery,
  SearchProductsQuery,
  StoreMatch,
  StoreSummary,
} from "../types";
import { raiseWalmart, requireWalmartConfig, walmartRequest } from "./client";

const money = z
  .union([z.number(), z.string()])
  .optional()
  .transform((value) => {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0)
      return value;
    if (typeof value === "string" && /^\d+(\.\d{1,2})?$/.test(value))
      return Number(value);
    return null;
  });

const itemSchema = z
  .object({
    itemId: z.union([
      z.number().int().positive(),
      z.string().regex(/^\d{3,12}$/),
    ]),
    name: z.string().min(1).max(400),
    salePrice: money,
    msrp: money,
    upc: z.string().optional(),
    brandName: z.string().max(120).optional(),
    size: z.string().max(80).optional(),
    stock: z.string().max(40).optional(),
    availableOnline: z.boolean().optional(),
    offerType: z.string().max(40).optional(),
    marketplace: z.boolean().optional(),
    mediumImage: z.string().optional(),
    thumbnailImage: z.string().optional(),
    largeImage: z.string().optional(),
  })
  .passthrough();

const itemList = z.object({ items: z.array(itemSchema).optional() });

const storeSchema = z
  .object({
    no: z.union([
      z.number().int().nonnegative(),
      z.string().regex(/^\d{1,6}$/),
    ]),
    name: z.string().optional(),
    streetAddress: z.string().optional(),
    city: z.string().optional(),
    stateProvCode: z.string().optional(),
    zip: z.string().optional(),
    phoneNumber: z.string().optional(),
    coordinates: z.array(z.number()).max(2).optional(),
  })
  .passthrough();

const storesResponse = z.union([
  z.array(storeSchema),
  z.object({ stores: z.array(storeSchema).optional() }).passthrough(),
]);

const DELIVERY_NOTE =
  "The Walmart Stores API does not report grocery delivery or pickup. Product prices below come from the affiliate product lookup for this ZIP, not from a storeId price (that parameter needs a separate Walmart approval, which Sally does not use). Choose delivery or pickup on walmart.com. No delivery slot was reserved and no order was placed.";

const SWITCH_NOTE =
  "Sally does not save the selected store. Call find_stores again and pass another location_id to shop a different Walmart.";

function boundary(locationId: string | null) {
  return {
    grocer: "walmart" as const,
    chain: "Walmart",
    checkout: false as const,
    payment: false as const,
    order_placed: false as const,
    selected_store_locked: false as const,
    location_id: locationId,
    handoff_url: "https://www.walmart.com",
    source: "Walmart Affiliate Marketing API",
  };
}

function zip5(zip: string): string {
  return zip.slice(0, 5);
}

export function searchTerm(name: string): string | null {
  const term = name.trim().split(/\s+/).slice(0, 8).join(" ");
  return term.length >= 3 ? term : null;
}

function itemId(value: number | string): string {
  return String(value);
}

function httpsImage(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !/^i\d+\.walmartimages\.com$/.test(url.hostname)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

function stock(level: string | undefined): {
  in_stock: boolean | null;
  availability: string;
} {
  if (level === "Available") return { in_stock: true, availability: level };
  if (level === "Not available")
    return { in_stock: false, availability: level };
  return { in_stock: null, availability: "unspecified" };
}

function mapItem(raw: z.infer<typeof itemSchema>): CatalogueProduct {
  const id = itemId(raw.itemId);
  const level = stock(raw.stock);
  const sale = raw.salePrice;
  const regular = raw.msrp;
  const upc = raw.upc && /^\d{8,14}$/.test(raw.upc) ? raw.upc : "";
  return {
    id,
    upc,
    name: raw.name,
    brand: raw.brandName ?? null,
    price: sale,
    regular_price: regular,
    promo_price:
      sale !== null && regular !== null && sale < regular ? sale : null,
    currency: "USD",
    pack_size: raw.size ?? null,
    aisle: null,
    availability: level.availability,
    in_stock: level.in_stock,
    fulfillment: {
      pickup: null,
      delivery: null,
      in_store: raw.offerType === "STORE_ONLY" ? true : null,
      ship:
        typeof raw.availableOnline === "boolean" ? raw.availableOnline : null,
    },
    image_url:
      httpsImage(raw.mediumImage) ??
      httpsImage(raw.largeImage) ??
      httpsImage(raw.thumbnailImage),
    url: `https://www.walmart.com/ip/${id}`,
  };
}

function marketplaceNote(raw: z.infer<typeof itemSchema>): string | null {
  if (raw.marketplace !== true) return null;
  return "Walmart marked this as a marketplace offer. It may not be sold or delivered by Walmart.";
}

async function lookupItems(
  env: Env,
  ids: string[],
  zip: string,
): Promise<z.infer<typeof itemSchema>[]> {
  if (!ids.length) return [];
  const config = requireWalmartConfig(env);
  const response = await walmartRequest(env, "items", {
    ids: ids.slice(0, 20).join(","),
    publisherId: config.publisherId,
    zipCode: zip5(zip),
  });
  raiseWalmart(response, [200]);
  const parsed = itemList.safeParse(response.json);
  if (!parsed.success)
    throw new ToolError(
      "WALMART_UNAVAILABLE",
      "Walmart returned an unexpected product lookup. Nothing was ordered.",
    );
  return parsed.data.items ?? [];
}

async function searchItems(
  env: Env,
  term: string,
  limit: number,
): Promise<string[]> {
  const config = requireWalmartConfig(env);
  const response = await walmartRequest(env, "search", {
    query: term,
    publisherId: config.publisherId,
    numItems: String(Math.min(25, Math.max(limit, 1))),
    responseGroup: "full",
  });
  raiseWalmart(response, [200]);
  const parsed = itemList.safeParse(response.json);
  if (!parsed.success)
    throw new ToolError(
      "WALMART_UNAVAILABLE",
      "Walmart returned an unexpected search result. Nothing was ordered.",
    );
  return (parsed.data.items ?? []).map((item) => itemId(item.itemId));
}

export async function findWalmartStores(env: Env, query: FindStoresQuery) {
  const zip = zip5(query.zip);
  const response = await walmartRequest(env, "stores", { zip });
  raiseWalmart(response, [200]);
  const parsed = storesResponse.safeParse(response.json);
  if (!parsed.success)
    throw new ToolError(
      "WALMART_UNAVAILABLE",
      "Walmart returned an unexpected store list. Nothing was ordered.",
    );
  const rows = Array.isArray(parsed.data)
    ? parsed.data
    : (parsed.data.stores ?? []);
  const stores: StoreSummary[] = rows.slice(0, query.limit).map((store) => {
    const longitude = store.coordinates?.[0] ?? null;
    const latitude = store.coordinates?.[1] ?? null;
    return {
      id: String(store.no),
      chain: "Walmart",
      name: store.name ?? "Walmart",
      address: store.streetAddress ?? "",
      city: store.city ?? "",
      state: store.stateProvCode ?? "",
      zip: store.zip ?? zip,
      phone: store.phoneNumber ?? null,
      latitude,
      longitude,
    };
  });
  return {
    ...boundary(null),
    zip,
    radius_miles: null,
    radius_applied: false as const,
    delivery_available: "unspecified" as const,
    stores,
    notes: [
      {
        style: "amber" as const,
        text: stores.length
          ? "Pick a store number as location_id, then pass that id and the same ZIP when searching. The Stores API returns the nearest stores and ignores a radius."
          : "Walmart returned no stores for this ZIP.",
      },
      { style: "amber" as const, text: DELIVERY_NOTE },
      { style: "amber" as const, text: SWITCH_NOTE },
    ],
  };
}

export async function searchWalmartProducts(
  env: Env,
  query: SearchProductsQuery,
) {
  const term = searchTerm(query.term);
  const zip = query.zip ? zip5(query.zip) : "";
  if (!term || !/^\d{5}$/.test(zip))
    throw new ToolError(
      "INVALID_SEARCH",
      "Walmart product search needs a term and the shopper's ZIP. Without a ZIP, Walmart prices a default of 95054. Nothing was ordered.",
    );
  const ids = (await searchItems(env, term, query.limit)).slice(0, query.limit);
  const looked = await lookupItems(env, ids, zip);
  const byId = new Map(looked.map((item) => [itemId(item.itemId), item]));
  const products = ids.flatMap((id) => {
    const raw = byId.get(id);
    return raw ? [mapItem(raw)] : [];
  });
  const notes = [
    {
      style: "amber" as const,
      text: `Prices and online stock are affiliate product-lookup observations for ZIP ${zip}. They are not a quote for store ${query.locationId} and not proof of grocery delivery.`,
    },
    { style: "amber" as const, text: DELIVERY_NOTE },
    { style: "amber" as const, text: SWITCH_NOTE },
  ];
  for (const raw of looked) {
    const extra = marketplaceNote(raw);
    if (extra) notes.push({ style: "amber", text: extra });
  }
  if (!products.length)
    notes.push({
      style: "amber",
      text: "Walmart's affiliate catalogue returned no items. Some categories are excluded from that API. A missing grocery item is not proof it is unavailable for delivery from a local store.",
    });
  return {
    ...boundary(query.locationId),
    zip,
    term,
    products,
    notes,
  };
}

export async function matchWalmartList(env: Env, query: MatchListQuery) {
  const zip = query.zip ? zip5(query.zip) : "";
  if (!/^\d{5}$/.test(zip))
    throw new ToolError(
      "INVALID_SEARCH",
      "Matching a Walmart list needs the shopper's ZIP so prices are not Walmart's default 95054 ZIP. Nothing was ordered.",
    );
  const matches: StoreMatch[] = [];
  for (const item of query.items) {
    const notes: StoreMatch["notes"] = [
      {
        style: "amber",
        text: "This ranking compares the item text with Walmart affiliate results for this ZIP. It is not Sally's sense-check model. Confirm the pack before opening the cart link.",
      },
    ];
    if (item.unit)
      notes.push({
        style: "amber",
        text: `Requested ${item.quantity} ${item.unit}. Sally did not convert that into a pack count.`,
      });
    const term = searchTerm(item.name);
    if (!term) {
      notes.push({
        style: "amber",
        text: "This item is too short for the Walmart product search.",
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
    const ids = await searchItems(env, term, 6);
    const looked = await lookupItems(env, ids.slice(0, 6), zip);
    const ranked = rankProducts(item.name, looked.map(mapItem));
    const product = ranked[0] ?? null;
    if (!product)
      notes.push({
        style: "amber",
        text: "No affiliate catalogue product was returned for this item. Walmart excludes some categories. That is not proof the item is unavailable for delivery.",
      });
    else if (product.in_stock === false)
      notes.push({
        style: "amber",
        text: "Walmart marked the closest online match not available.",
      });
    const marketplace = looked.find(
      (raw) => itemId(raw.itemId) === product?.id,
    );
    const extra = marketplace ? marketplaceNote(marketplace) : null;
    if (extra) notes.push({ style: "amber", text: extra });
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
    ...boundary(query.locationId),
    zip,
    store_matches: matches,
    notes: [
      { style: "amber" as const, text: DELIVERY_NOTE },
      { style: "amber" as const, text: SWITCH_NOTE },
    ],
  };
}
