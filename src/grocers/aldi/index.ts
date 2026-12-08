import type { Env, Identity } from "../../types";
import type {
  AddToCartQuery,
  FindStoresQuery,
  MatchListQuery,
  SearchProductsQuery,
} from "../types";
import { addAldiCartItems } from "./cart";
import { findAldiStores, matchAldiList, searchAldiProducts } from "./catalog";
import { requireInstacartConfig } from "./client";

const NO_SESSION = {
  grocer: "aldi" as const,
  partner: "Instacart" as const,
  connected: false as const,
  account_connection_required: false as const,
  checkout: false as const,
  payment: false as const,
  order_placed: false as const,
  selected_store_locked: false as const,
};

export const aldi = {
  id: "aldi" as const,
  findStores: (env: Env, query: FindStoresQuery) => findAldiStores(env, query),
  searchProducts: (env: Env, query: SearchProductsQuery) =>
    searchAldiProducts(env, query),
  matchList: (env: Env, query: MatchListQuery) => matchAldiList(env, query),
  connect: async (env: Env, _identity: Identity) => {
    requireInstacartConfig(env);
    return {
      ...NO_SESSION,
      message:
        "US Aldi shopping uses Instacart's Developer Platform. Sally does not connect an Aldi or Instacart customer account and never asks for a retailer password.",
      instructions: [
        "Find whether Instacart lists Aldi for the ZIP, then pass that retailer_key as location_id.",
        "Search, match and add_to_cart return a shopping-page link. Prices appear on that page, not in Sally.",
        "Choose the store, delivery or pickup, and payment on Instacart. Sally does not place an order.",
        "Change store on the Instacart page, or call find_stores again and pass a different location_id.",
      ],
    };
  },
  disconnect: async (_env: Env, _identity: Identity) => ({
    ...NO_SESSION,
    disconnected: true as const,
    message:
      "Sally does not keep an Aldi or Instacart customer session, so there was nothing to disconnect. Nothing was ordered or paid.",
  }),
  addToCart: (env: Env, _identity: Identity, query: AddToCartQuery) =>
    addAldiCartItems(env, query),
};
