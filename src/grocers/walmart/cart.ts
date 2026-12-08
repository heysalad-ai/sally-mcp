import type { Env } from "../../types";
import { ToolError } from "../../upstream";
import type { AddToCartQuery } from "../types";
import { raiseWalmart, requireWalmartConfig, walmartRequest } from "./client";

const CART_ORIGIN = "https://affil.walmart.com/cart/addToCart";

export function walmartCartUrl(
  items: { itemId: string; quantity: number }[],
): string {
  const url = new URL(CART_ORIGIN);
  url.searchParams.set(
    "items",
    items.map((item) => `${item.itemId}|${item.quantity}`).join(","),
  );
  return url.toString();
}

export async function addWalmartCartItems(env: Env, query: AddToCartQuery) {
  const zip = query.zip?.slice(0, 5) ?? "";
  const locationId = query.locationId ?? "";
  if (!/^\d{5}$/.test(zip) || !/^\d{1,6}$/.test(locationId))
    throw new ToolError(
      "INVALID_CART",
      "Walmart cart handoff needs the selected store number and the shopper's ZIP. Nothing was ordered.",
    );
  const items = query.items.map((item) => {
    if (!item.item_id)
      throw new ToolError(
        "INVALID_CART",
        "Walmart cart handoff needs each item's Walmart item id. Nothing was ordered.",
      );
    return {
      itemId: item.item_id,
      quantity: item.quantity,
      name: item.name ?? null,
    };
  });
  const config = requireWalmartConfig(env);
  const response = await walmartRequest(env, "items", {
    ids: items.map((item) => item.itemId).join(","),
    publisherId: config.publisherId,
    zipCode: zip,
  });
  raiseWalmart(response, [200]);
  const handoff = walmartCartUrl(items);
  return {
    grocer: "walmart" as const,
    chain: "Walmart",
    location_id: locationId,
    zip,
    modality: query.modality,
    modality_sent: false as const,
    items,
    accepted: false as const,
    cart_api: false as const,
    order_placed: false as const,
    checkout: false as const,
    payment: false as const,
    cart_verified: false as const,
    selected_store_locked: false as const,
    handoff_url: handoff,
    message: `This is a Walmart affiliate add-to-cart link for store ${locationId}. It opens a cart on walmart.com and does not place an order. You asked for ${query.modality}; choose delivery or pickup on Walmart's site. Sally cannot see whether grocery delivery is available, and it did not write to a Walmart cart API. Review the cart, then check out and pay yourself. Pass another location_id to use a different store.`,
  };
}
