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
const usGrocer = z.enum(["kroger", "walmart", "aldi"]).default("kroger");
const krogerChain = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 '&./-]*$/);
const usZip = z.string().regex(/^\d{5}(-\d{4})?$/);
const storeList = z
  .array(z.union([z.string().trim().min(1).max(200), item]))
  .min(1)
  .max(10);
const cartLine = z
  .object({
    upc: z
      .string()
      .regex(/^\d{8,14}$/)
      .optional(),
    item_id: z
      .string()
      .regex(/^\d{3,12}$/)
      .optional(),
    quantity: z.number().int().positive().max(99),
    name: z.string().trim().min(1).max(200).optional(),
    unit: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

function grocerIssues(
  value: {
    grocer?: "kroger" | "walmart" | "aldi";
    chain?: string;
    location_id?: string;
    zip?: string;
    items?: z.infer<typeof cartLine>[];
  },
  ctx: z.RefinementCtx,
  kind: "find" | "search" | "match" | "cart",
) {
  const grocer = value.grocer ?? "kroger";
  if (grocer !== "kroger" && value.chain)
    ctx.addIssue({
      code: "custom",
      path: ["chain"],
      message:
        "chain is only used for Kroger banners such as Ralphs. Omit it for Walmart and Aldi.",
    });
  if (kind === "find") return;
  const location = value.location_id ?? "";
  if (kind !== "cart" || location) {
    if (
      grocer === "kroger" &&
      !/^[A-Za-z0-9]{8}$/.test(location) &&
      kind !== "cart"
    )
      ctx.addIssue({
        code: "custom",
        path: ["location_id"],
        message:
          "Kroger location ids are 8 letters or digits from find_stores.",
      });
    if (grocer === "walmart" && !/^\d{1,6}$/.test(location))
      ctx.addIssue({
        code: "custom",
        path: ["location_id"],
        message: "Walmart location_id is the store number from find_stores.",
      });
    if (grocer === "aldi" && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(location))
      ctx.addIssue({
        code: "custom",
        path: ["location_id"],
        message:
          "Aldi location_id is the Instacart retailer_key from find_stores.",
      });
  }
  if (grocer === "walmart" && !value.zip)
    ctx.addIssue({
      code: "custom",
      path: ["zip"],
      message:
        "Walmart product lookup needs the shopper's ZIP. Without it, Walmart uses a default of 95054.",
    });
  if (grocer === "kroger" && value.zip)
    ctx.addIssue({
      code: "custom",
      path: ["zip"],
      message: "Kroger prices come from location_id. Omit zip.",
    });
  if (
    (grocer === "walmart" || grocer === "aldi") &&
    kind === "cart" &&
    !location
  )
    ctx.addIssue({
      code: "custom",
      path: ["location_id"],
      message:
        "Pass the location_id from find_stores. Sally does not keep a selected store.",
    });
  if (kind !== "cart" || !value.items) return;
  for (const [index, line] of value.items.entries()) {
    if (grocer === "kroger" && !line.upc)
      ctx.addIssue({
        code: "custom",
        path: ["items", index, "upc"],
        message: "Kroger cart items need a UPC.",
      });
    if (grocer === "walmart" && !line.item_id)
      ctx.addIssue({
        code: "custom",
        path: ["items", index, "item_id"],
        message: "Walmart cart handoff needs the Walmart item id.",
      });
    if (grocer === "aldi" && !line.name)
      ctx.addIssue({
        code: "custom",
        path: ["items", index, "name"],
        message:
          "Aldi cart handoff needs the product name Instacart should match.",
      });
  }
}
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
      zip: usZip,
      chain: krogerChain.optional(),
      grocer: usGrocer,
      limit: z.number().int().min(1).max(20).default(5),
      radius_miles: z.number().int().min(1).max(100).default(10),
    })
    .strict()
    .superRefine((value, ctx) => grocerIssues(value, ctx, "find")),
  search_products: z
    .object({
      location_id: z.string().trim().min(1).max(80),
      term: z.string().trim().min(3).max(80),
      chain: krogerChain.optional(),
      grocer: usGrocer,
      zip: usZip.optional(),
      limit: z.number().int().min(1).max(10).default(5),
    })
    .strict()
    .superRefine((value, ctx) => grocerIssues(value, ctx, "search")),
  match_store_list: z
    .object({
      location_id: z.string().trim().min(1).max(80),
      list: storeList,
      chain: krogerChain.optional(),
      grocer: usGrocer,
      zip: usZip.optional(),
    })
    .strict()
    .superRefine((value, ctx) => grocerIssues(value, ctx, "match")),
  connect_store: z.object({ grocer: usGrocer }).strict(),
  disconnect_store: z.object({ grocer: usGrocer }).strict(),
  add_to_cart: z
    .object({
      grocer: usGrocer,
      chain: krogerChain.optional(),
      modality: z.enum(["PICKUP", "DELIVERY", "SHIP"]).optional(),
      location_id: z.string().trim().min(1).max(80).optional(),
      zip: usZip.optional(),
      items: z.array(cartLine).min(1).max(10),
    })
    .strict()
    .superRefine((value, ctx) => grocerIssues(value, ctx, "cart")),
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
