import type { Env, Identity } from "../../types";
import type {
  AddToCartQuery,
  FindStoresQuery,
  MatchListQuery,
  SearchProductsQuery,
} from "../types";
import { addWalmartCartItems } from "./cart";
import {
  findWalmartStores,
  matchWalmartList,
  searchWalmartProducts,
} from "./catalog";
import { requireWalmartConfig } from "./client";

const NO_SESSION = {
  grocer: "walmart" as const,
  connected: false as const,
  account_connection_required: false as const,
  checkout: false as const,
  payment: false as const,
  order_placed: false as const,
  selected_store_locked: false as const,
};

export const walmart = {
  id: "walmart" as const,
  findStores: (env: Env, query: FindStoresQuery) =>
    findWalmartStores(env, query),
  searchProducts: (env: Env, query: SearchProductsQuery) =>
    searchWalmartProducts(env, query),
  matchList: (env: Env, query: MatchListQuery) => matchWalmartList(env, query),
  connect: async (env: Env, _identity: Identity) => {
    requireWalmartConfig(env);
    return {
      ...NO_SESSION,
      message:
        "Walmart shopping uses HeySalad's affiliate API credentials. Sally does not connect a Walmart customer account and never asks for a Walmart password.",
      instructions: [
        "Find a store with find_stores, then search or match with that location_id and the same ZIP.",
        "add_to_cart returns an affiliate link that opens a cart on walmart.com. It does not place an order.",
        "Choose delivery or pickup on walmart.com. The Stores API does not report delivery availability.",
        "Call find_stores again and pass a different location_id to change store. Sally does not lock a store.",
      ],
    };
  },
  disconnect: async (_env: Env, _identity: Identity) => ({
    ...NO_SESSION,
    disconnected: true as const,
    message:
      "Sally does not keep a Walmart customer session, so there was nothing to disconnect. The cart on walmart.com was not changed. Nothing was ordered or paid.",
  }),
  addToCart: (env: Env, _identity: Identity, query: AddToCartQuery) =>
    addWalmartCartItems(env, query),
};
