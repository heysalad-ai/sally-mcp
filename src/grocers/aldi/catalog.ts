import { z } from "zod";
import type { Env } from "../../types";
import { ToolError } from "../../upstream";
import type {
  CatalogueProduct,
  FindStoresQuery,
  MatchListQuery,
  SearchProductsQuery,
  StoreSummary,
} from "../types";
import { instacartRequest, raiseInstacart } from "./client";
import { shoppableAldiLink } from "./links";

const retailersResponse = z.object({
  retailers: z
    .array(
      z
        .object({
          retailer_key: z.string(),
          name: z.string(),
          retailer_logo_url: z.string().optional(),
        })
        .passthrough(),
    )
    .optional(),
});

export const ALDI_DELIVERY_NOTE =
  "Instacart's nearby-retailers call lists retailer names for a ZIP. It does not return an Aldi street address or a delivery-slot flag. If Aldi is in the list, Instacart offers that retailer near the ZIP, which is how US Aldi delivery is available. The shopper chooses the store, delivery or pickup, and payment on the Instacart page. Sally does not place an order.";

export const ALDI_PRICE_NOTE =
  "Instacart Developer Platform does not return Aldi prices or stock to partners. Open the shopping page to see the matched products and prices. A missing price here is not a quote.";

export const ALDI_SWITCH_NOTE =
  "Sally does not save the selected store. The Instacart page has its own store selector. Call find_stores with another ZIP, then pass that retailer_key as location_id, to change the default retailer.";

export function isAldiName(name: string): boolean {
  return /^aldi(?:\b|[\s-]|$)/i.test(name.trim());
}

function boundary(locationId: string | null) {
  return {
    grocer: "aldi" as const,
    chain: "Aldi",
    partner: "Instacart" as const,
    checkout: false as const,
    payment: false as const,
    order_placed: false as const,
    selected_store_locked: false as const,
    location_id: locationId,
    price_available: false as const,
    source: "Instacart Developer Platform",
  };
}

function emptyProduct(name: string, url: string | null): CatalogueProduct {
  return {
    id: "instacart-list",
    upc: "",
    name,
    brand: null,
    price: null,
    regular_price: null,
    promo_price: null,
    currency: "USD",
    pack_size: null,
    aisle: null,
    availability: "Shown on Instacart",
    in_stock: null,
    fulfillment: {
      pickup: null,
      delivery: null,
      in_store: null,
      ship: null,
    },
    image_url: null,
    url,
  };
}

export async function findAldiStores(env: Env, query: FindStoresQuery) {
  const zip = query.zip.slice(0, 5);
  const response = await instacartRequest(env, "idp/v1/retailers", {
    query: { postal_code: zip, country_code: "US" },
  });
  raiseInstacart(response, [200]);
  const parsed = retailersResponse.safeParse(response.json);
  if (!parsed.success)
    throw new ToolError(
      "INSTACART_UNAVAILABLE",
      "Instacart returned an unexpected retailer list. Nothing was ordered.",
    );
  const stores: StoreSummary[] = (parsed.data.retailers ?? [])
    .filter((retailer) => isAldiName(retailer.name))
    .filter((retailer) =>
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(retailer.retailer_key),
    )
    .slice(0, query.limit)
    .map((retailer) => ({
      id: retailer.retailer_key,
      chain: "Aldi",
      name: retailer.name,
      address: "",
      city: "",
      state: "",
      zip,
      phone: null,
      latitude: null,
      longitude: null,
    }));
  return {
    ...boundary(null),
    zip,
    radius_miles: null,
    radius_applied: false as const,
    delivery_available: stores.length
      ? ("instacart_lists_aldi" as const)
      : ("not_listed" as const),
    stores,
    notes: [
      {
        style: "amber" as const,
        text: stores.length
          ? "Use the retailer_key as location_id. It identifies Aldi as an Instacart retailer, not one street address."
          : "Instacart did not list Aldi near this ZIP, so Aldi delivery through Instacart is not shown as available. Sally did not look up another Aldi site.",
      },
      { style: "amber" as const, text: ALDI_DELIVERY_NOTE },
      { style: "amber" as const, text: ALDI_SWITCH_NOTE },
    ],
  };
}

export async function searchAldiProducts(env: Env, query: SearchProductsQuery) {
  const link = await shoppableAldiLink(env, query.locationId, [
    { name: query.term, quantity: 1 },
  ]);
  return {
    ...boundary(query.locationId),
    term: query.term,
    handoff_url: link.url,
    retailer_default: link.retailer_default,
    products: [emptyProduct(query.term, link.url)],
    notes: [
      { style: "amber" as const, text: ALDI_PRICE_NOTE },
      { style: "amber" as const, text: ALDI_DELIVERY_NOTE },
      { style: "amber" as const, text: link.note },
      { style: "amber" as const, text: ALDI_SWITCH_NOTE },
    ],
  };
}

export async function matchAldiList(env: Env, query: MatchListQuery) {
  const link = await shoppableAldiLink(
    env,
    query.locationId,
    query.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      unit: item.unit,
    })),
  );
  const unitNotes = link.unit_notes.map((text) => ({
    style: "amber" as const,
    text,
  }));
  return {
    ...boundary(query.locationId),
    handoff_url: link.url,
    retailer_default: link.retailer_default,
    store_matches: query.items.map((item) => ({
      item: item.name,
      quantity: item.quantity,
      unit: item.unit ?? null,
      product: emptyProduct(item.name, link.url),
      alternatives: [],
      notes: [
        { style: "amber" as const, text: ALDI_PRICE_NOTE },
        {
          style: "amber" as const,
          text: "Instacart matches this name to an Aldi product on the shopping page. Sally did not rank a catalogue price.",
        },
        ...unitNotes.filter(
          (note) => Boolean(item.unit) && note.text.includes(`"${item.unit}"`),
        ),
      ],
    })),
    notes: [
      { style: "amber" as const, text: ALDI_DELIVERY_NOTE },
      { style: "amber" as const, text: link.note },
      { style: "amber" as const, text: ALDI_SWITCH_NOTE },
      ...unitNotes,
    ],
  };
}
