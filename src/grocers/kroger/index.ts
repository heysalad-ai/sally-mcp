import type { Env, Identity } from "../../types";
import type { AddToCartQuery } from "../types";
import { addKrogerCartItems } from "./cart";
import {
  findKrogerStores,
  matchKrogerList,
  searchKrogerProducts,
} from "./catalog";
import { beginKrogerConnect, disconnectKroger } from "./oauth";

export const kroger = {
  id: "kroger" as const,
  findStores: (env: Env, query: Parameters<typeof findKrogerStores>[1]) =>
    findKrogerStores(env, query),
  searchProducts: (
    env: Env,
    query: Parameters<typeof searchKrogerProducts>[1],
  ) => searchKrogerProducts(env, query),
  matchList: (env: Env, query: Parameters<typeof matchKrogerList>[1]) =>
    matchKrogerList(env, query),
  connect: (env: Env, identity: Identity) => beginKrogerConnect(env, identity),
  disconnect: (env: Env, identity: Identity) => disconnectKroger(env, identity),
  addToCart: (env: Env, identity: Identity, query: AddToCartQuery) =>
    addKrogerCartItems(env, identity.userId, query),
};
