import type { Env, Identity } from "../types";

export type GrocerId = "kroger" | "walmart" | "aldi";
export type CartModality = "PICKUP" | "DELIVERY" | "SHIP";

export interface StoreSummary {
  id: string;
  chain: string;
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  phone: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface CatalogueProduct {
  id: string;
  upc: string;
  name: string;
  brand: string | null;
  price: number | null;
  regular_price: number | null;
  promo_price: number | null;
  currency: "USD";
  pack_size: string | null;
  aisle: string | null;
  availability: string;
  in_stock: boolean | null;
  fulfillment: {
    pickup: boolean | null;
    delivery: boolean | null;
    in_store: boolean | null;
    ship: boolean | null;
  };
  image_url: string | null;
  url: string | null;
}

export interface AmberNote {
  style: "amber";
  text: string;
}

export interface StoreMatch {
  item: string;
  quantity: number;
  unit: string | null;
  product: CatalogueProduct | null;
  alternatives: CatalogueProduct[];
  notes: AmberNote[];
}

export interface FindStoresQuery {
  zip: string;
  chain: string;
  limit: number;
  radiusMiles: number;
}

export interface SearchProductsQuery {
  locationId: string;
  term: string;
  chain: string;
  limit: number;
  zip?: string;
}

export interface MatchListQuery {
  locationId: string;
  chain: string;
  items: { name: string; quantity: number; unit?: string }[];
  zip?: string;
}

export interface CartItemInput {
  upc?: string;
  item_id?: string;
  quantity: number;
  name?: string;
  unit?: string;
}

export interface AddToCartQuery {
  chain: string;
  modality: CartModality;
  items: CartItemInput[];
  locationId?: string;
  zip?: string;
}

export interface UsGrocer {
  id: GrocerId;
  findStores(env: Env, query: FindStoresQuery): Promise<unknown>;
  searchProducts(env: Env, query: SearchProductsQuery): Promise<unknown>;
  matchList(env: Env, query: MatchListQuery): Promise<unknown>;
  connect(env: Env, identity: Identity): Promise<unknown>;
  disconnect(env: Env, identity: Identity): Promise<unknown>;
  addToCart(
    env: Env,
    identity: Identity,
    query: AddToCartQuery,
  ): Promise<unknown>;
}
