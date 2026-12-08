import type { Env } from "../../types";
import { ToolError } from "../../upstream";
import type { AddToCartQuery } from "../types";
import { shoppableAldiLink } from "./links";

export async function addAldiCartItems(env: Env, query: AddToCartQuery) {
  const locationId = query.locationId ?? "";
  const lines = query.items.map((item) => {
    const name = item.name?.trim();
    if (!name)
      throw new ToolError(
        "INVALID_CART",
        "Aldi cart handoff needs a product name for each item. Instacart matches names, not a private Aldi cart. Nothing was ordered.",
      );
    return {
      name,
      quantity: item.quantity,
      unit: item.unit,
      upc: item.upc,
    };
  });
  const link = await shoppableAldiLink(env, locationId, lines);
  return {
    grocer: "aldi" as const,
    chain: "Aldi",
    partner: "Instacart" as const,
    location_id: locationId,
    modality: query.modality,
    modality_sent: false as const,
    items: lines.map((line) => ({
      name: line.name,
      quantity: line.quantity,
      unit: line.unit ?? null,
      upc: line.upc ?? null,
    })),
    accepted: false as const,
    cart_api: false as const,
    order_placed: false as const,
    checkout: false as const,
    payment: false as const,
    cart_verified: false as const,
    selected_store_locked: false as const,
    retailer_default: link.retailer_default,
    handoff_url: link.url,
    notes: link.unit_notes.map((text) => ({ style: "amber" as const, text })),
    message: `This Instacart link opens a shopping page for the reviewed names. It does not add the items through an Aldi cart API and it does not place an order. You asked for ${query.modality}; choose delivery or pickup on Instacart, and you can change store there. Review the prices, then check out and pay yourself. ${link.note}${link.unit_notes.length ? ` ${link.unit_notes.join(" ")}` : ""}`,
  };
}
