import { z } from "zod";
import type { Env } from "../../types";
import { ToolError } from "../../upstream";
import type { AddToCartQuery } from "../types";
import { checkoutNote, storefrontFor } from "./chains";
import {
  customerAccessToken,
  krogerRequest,
  refreshCustomerAccessToken,
  safeReason,
  type KrogerResponse,
} from "./client";

const cartList = z.object({
  data: z.array(z.object({ id: z.string() }).passthrough()).optional(),
});

function cartItem(
  item: AddToCartQuery["items"][number],
  modality: AddToCartQuery["modality"],
) {
  return {
    upc: item.upc,
    quantity: item.quantity,
    modality,
    allowSubstitutes: true,
  };
}

function fail(response: KrogerResponse, chain: string): never {
  const reason = safeReason(response.json);
  const reconnect = response.status === 401 || response.status === 403;
  throw new ToolError(
    reconnect ? "KROGER_RECONNECT" : "KROGER_CART_FAILED",
    `Kroger did not accept the cart update (${response.status}${reason ? `: ${reason}` : ""}). ${checkoutNote(chain)}`,
  );
}

function accepted(status: number): boolean {
  return status === 200 || status === 201 || status === 204;
}

async function putPublicCart(
  env: Env,
  token: string,
  chain: string,
  items: ReturnType<typeof cartItem>[],
) {
  const response = await krogerRequest(env, "cart/add", token, {
    method: "PUT",
    body: {
      items: items.map(({ upc, quantity, modality }) => ({
        upc,
        quantity,
        modality,
      })),
    },
  });
  if (!accepted(response.status)) fail(response, chain);
}

export async function addKrogerCartItems(
  env: Env,
  userId: string,
  query: AddToCartQuery,
) {
  const items = query.items.map((item) => cartItem(item, query.modality));
  let token = await customerAccessToken(env, userId);
  let listed = await krogerRequest(env, "carts", token);
  if (listed.status === 401) {
    token = await refreshCustomerAccessToken(env, userId);
    listed = await krogerRequest(env, "carts", token);
  }
  if (listed.status === 403 || listed.status === 404) {
    await putPublicCart(env, token, query.chain, items);
  } else if (listed.status !== 200) {
    fail(listed, query.chain);
  } else {
    const parsed = cartList.safeParse(listed.json);
    if (!parsed.success)
      throw new ToolError(
        "KROGER_UNAVAILABLE",
        `Kroger returned an unexpected cart list. ${checkoutNote(query.chain)}`,
      );
    const carts = parsed.data.data ?? [];
    if (!carts.length) {
      const created = await krogerRequest(env, "carts", token, {
        method: "POST",
        body: { items },
      });
      if (created.status === 404 || created.status === 405)
        await putPublicCart(env, token, query.chain, items);
      else if (!accepted(created.status)) fail(created, query.chain);
    } else {
      const id = carts[0]?.id ?? "";
      if (!/^[A-Za-z0-9-]{8,80}$/.test(id))
        throw new ToolError(
          "KROGER_UNAVAILABLE",
          `Kroger returned an unexpected cart id. ${checkoutNote(query.chain)}`,
        );
      for (const item of items) {
        const added = await krogerRequest(env, `carts/${id}/items`, token, {
          method: "POST",
          body: item,
        });
        if (!accepted(added.status)) fail(added, query.chain);
      }
    }
  }
  return {
    grocer: "kroger" as const,
    chain: query.chain,
    modality: query.modality,
    items: query.items.map((item) => ({
      upc: item.upc,
      quantity: item.quantity,
      name: item.name ?? null,
    })),
    accepted: true,
    order_placed: false as const,
    checkout: false as const,
    payment: false as const,
    cart_verified: false as const,
    handoff_url: storefrontFor(query.chain),
    message: `Kroger accepted these items into the signed-in customer's cart. Sally cannot read the cart back to confirm it. ${checkoutNote(query.chain)}`,
  };
}
