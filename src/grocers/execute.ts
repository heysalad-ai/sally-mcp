import type { Env, Identity } from "../types";
import { ToolError } from "../upstream";
import { normaliseList, toolInputs } from "../schemas";
import { getGrocer } from "./registry";

function record(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

export async function executeUsGrocerTool(
  name:
    | "find_stores"
    | "search_products"
    | "match_store_list"
    | "connect_store"
    | "add_to_cart"
    | "disconnect_store",
  args: unknown,
  env: Env,
  identity: Identity,
) {
  switch (name) {
    case "find_stores": {
      const input = toolInputs.find_stores.parse(args);
      return record(
        await getGrocer(input.grocer).findStores(env, {
          zip: input.zip,
          chain:
            input.grocer === "kroger"
              ? (input.chain ?? "Ralphs")
              : input.grocer,
          limit: input.limit,
          radiusMiles: input.radius_miles,
        }),
      );
    }
    case "search_products": {
      const input = toolInputs.search_products.parse(args);
      return record(
        await getGrocer(input.grocer).searchProducts(env, {
          locationId: input.location_id,
          term: input.term,
          chain:
            input.grocer === "kroger"
              ? (input.chain ?? "Ralphs")
              : input.grocer,
          limit: input.limit,
          ...(input.zip ? { zip: input.zip } : {}),
        }),
      );
    }
    case "match_store_list": {
      const input = toolInputs.match_store_list.parse(args);
      return record(
        await getGrocer(input.grocer).matchList(env, {
          locationId: input.location_id,
          chain:
            input.grocer === "kroger"
              ? (input.chain ?? "Ralphs")
              : input.grocer,
          items: normaliseList(input.list),
          ...(input.zip ? { zip: input.zip } : {}),
        }),
      );
    }
    case "connect_store": {
      const input = toolInputs.connect_store.parse(args);
      return record(await getGrocer(input.grocer).connect(env, identity));
    }
    case "disconnect_store": {
      const input = toolInputs.disconnect_store.parse(args);
      return record(await getGrocer(input.grocer).disconnect(env, identity));
    }
    case "add_to_cart": {
      const input = toolInputs.add_to_cart.parse(args);
      return record(
        await getGrocer(input.grocer).addToCart(env, identity, {
          chain:
            input.grocer === "kroger"
              ? (input.chain ?? "Ralphs")
              : input.grocer,
          modality:
            input.modality ??
            (input.grocer === "kroger" ? "PICKUP" : "DELIVERY"),
          items: input.items,
          ...(input.location_id ? { locationId: input.location_id } : {}),
          ...(input.zip ? { zip: input.zip } : {}),
        }),
      );
    }
    default: {
      const unknown: never = name;
      throw new ToolError("UNKNOWN_TOOL", String(unknown));
    }
  }
}
