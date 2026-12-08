import { z } from "zod";
export const retailer = z.enum(["ocado", "waitrose", "tesco", "asda"]);
export const item = z
  .object({
    name: z.string().trim().min(1).max(200),
    quantity: z.number().positive().max(10000).default(1),
    unit: z.string().trim().max(40).optional(),
  })
  .strict();
export const candidate = z
  .object({
    id: z.string().max(200),
    name: z.string().min(1).max(300),
    price: z.number().nonnegative(),
    currency: z.literal("GBP"),
    pack_size: z.string().max(100),
    url: z.string().url().startsWith("https://"),
    image_url: z.string().url().startsWith("https://").optional(),
    in_stock: z.boolean().default(true),
  })
  .strict();
export const list = z
  .array(z.union([z.string().trim().min(1).max(200), item]))
  .min(1)
  .max(40);
export const product = z
  .object({
    id: z.string().max(200),
    name: z.string().min(1).max(300),
    price: z.number().nonnegative(),
    currency: z.literal("GBP"),
    pack_size: z.string().max(100),
    image_url: z.string().url().startsWith("https://").optional(),
    url: z.string().url().startsWith("https://"),
    confidence: z.number().min(0).max(1).nullable(),
    in_stock: z.boolean().optional(),
  })
  .strict();
const usGrocer = z.enum(["kroger"]).default("kroger");
const krogerChainName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 '&./-]*$/);
const krogerChain = krogerChainName.default("Ralphs");
const krogerChainOptional = krogerChainName.optional();
const storeLocationId = z.string().regex(/^[A-Za-z0-9]{8}$/);
const storeList = z
  .array(z.union([z.string().trim().min(1).max(200), item]))
  .min(1)
  .max(10);
export const toolInputs = {
  match_products: z
    .object({
      list,
      retailer,
      submission_id: z
        .string()
        .uuid()
        .optional()
        .describe(
          "Reuse only when retrying the exact same submitted shopping list; omit for a new submission.",
        ),
      candidates: z
        .array(
          z
            .object({
              item_index: z.number().int().min(0).max(39),
              products: z.array(candidate).max(3),
            })
            .strict(),
        )
        .max(10),
    })
    .strict(),
  explain_match: z
    .object({
      item,
      product,
      shopping_request_id: z
        .string()
        .uuid()
        .optional()
        .describe(
          "Reuse the reference returned by match_products to explain an item in that submitted list without another allowance.",
        ),
      submission_id: z
        .string()
        .uuid()
        .optional()
        .describe(
          "Reuse only for an exact retry of this single-item submission.",
        ),
    })
    .strict(),
  recipe_to_list: z
    .object({
      recipe_text: z.string().trim().min(1).max(16000),
      servings: z.number().int().min(1).max(24),
    })
    .strict(),
  basket_link: z.object({ list, retailer }).strict(),
  find_stores: z
    .object({
      zip: z.string().regex(/^\d{5}(-\d{4})?$/),
      chain: krogerChain,
      grocer: usGrocer,
      limit: z.number().int().min(1).max(20).default(5),
      radius_miles: z.number().int().min(1).max(100).default(10),
    })
    .strict(),
  search_products: z
    .object({
      location_id: storeLocationId,
      term: z.string().trim().min(3).max(80),
      chain: krogerChainOptional,
      grocer: usGrocer,
      limit: z.number().int().min(1).max(10).default(5),
    })
    .strict(),
  match_store_list: z
    .object({
      location_id: storeLocationId,
      list: storeList,
      chain: krogerChainOptional,
      grocer: usGrocer,
    })
    .strict(),
  connect_store: z.object({ grocer: usGrocer }).strict(),
  disconnect_store: z.object({ grocer: usGrocer }).strict(),
  add_to_cart: z
    .object({
      grocer: usGrocer,
      chain: krogerChain,
      modality: z.enum(["PICKUP", "DELIVERY", "SHIP"]).default("PICKUP"),
      items: z
        .array(
          z
            .object({
              upc: z.string().regex(/^\d{8,14}$/),
              quantity: z.number().int().positive().max(99),
              name: z.string().trim().min(1).max(200).optional(),
            })
            .strict(),
        )
        .min(1)
        .max(10),
    })
    .strict(),
};
export const note = z.object({
  style: z.literal("amber"),
  text: z.string().min(1).max(500),
});
export const recipeOutput = z.object({
  servings: z.number().int().min(1).max(24).optional(),
  items: z
    .array(item.extend({ category: z.string().optional() }).strip())
    .min(1)
    .max(100),
});
export function normaliseList(input: z.infer<typeof list>) {
  return input.map((i) =>
    typeof i === "string" ? { name: i, quantity: 1 } : i,
  );
}
