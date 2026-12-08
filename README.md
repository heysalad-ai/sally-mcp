# Sally by HeySalad® — love your food

HeySalad Inc.’s AI grocery assistant for ChatGPT and Codex. AGPL-3.0-only.

**Public beta endpoint:** https://mcp.heysalad.ai/mcp

**Verified ChatGPT developer app:** [Sally by HeySalad® — public beta](https://chatgpt.com/plugins/plugin_asdk_app_6ad04e7ade948191b45443bdb9f8ea74) (public MCP origin; private development connection)

**Existing ChatGPT staging:** https://sally-mcp-staging.heysalad-o.workers.dev/mcp

**Health:** https://mcp.heysalad.ai/health

Sally checks grocery candidates, explains choices, converts recipes to shopping lists and prepares a Sally Chrome extension handoff. **You always check out and pay.**

This staging build uses `sally-api-dev`, not a production rollout. Candidates come from retailer pages via the Sally extension or the user; there is no catalogue search. Rules are a shadow port of the Python reference, with 25 parity fixtures; trained Sally-Nano inference requires its checkpoint/service and a pinned SHA-256 digest. See [verification](submission/verification.md) for observed results and blockers.

```mermaid
flowchart LR
  C[ChatGPT + product cards] -->|Streamable HTTP MCP| V[Vercel: mcp.heysalad.ai]
  V -->|Authenticated streaming proxy| W[Cloudflare Worker]
  X[Codex plugin + skill] -->|Streamable HTTP MCP| V
  W --> O[OAuth 2.1 + PKCE / consent]
  O --> K[Isolated OAuth KV]
  W --> D[D1 atomic quotas + pseudonymous usage]
  W --> A[Sally API dev]
  A --> L[Luna Decisions → Sol Responses → Luna Responses]
  W -. shadow .-> R["Reference rules (shadow)"]
  W -. optional shadow .-> N[Sally-Nano inference]
  W --> H[Retailer URL + copyable list]
  H --> E[Sally Chrome extension]
  E --> U[User reviews basket and checks out]
```

The [Vercel front door](vercel-proxy/README.md) is deployed at `mcp.heysalad.ai`, backed by its own isolated Worker, D1 and OAuth KV. Existing ChatGPT staging remains available with its original issuer; accounts must reconnect when changing issuers. See [domain migration](docs/custom-domain.md).

## Install in Codex

Copy this into `~/.codex/config.toml` (or a project’s `.codex/config.toml`):

```toml
[mcp_servers.sally]
url = "https://mcp.heysalad.ai/mcp"
tool_timeout_sec = 120
```

Anonymous `match_products` works without sign-in. This beta currently permits email sign-in only for `peter@heysalad.ai`; general reviewer access is a remaining launch gate. Run `codex mcp login sally` to connect your Sally account for the other tools. Enter the email code yourself in the Sally sign-in page. Never put a token into the config or commit one.

For plugin packaging, `plugin/` contains the portable `plugin.json`, `mcp.json`, a skill and branding, plus the supported `.codex-plugin/plugin.json` / `.mcp.json` compatibility layout. Add the folder through your local plugin source during development; the public directory package is prepared, **not submitted**. See [official packaging documentation](https://developers.openai.com/plugins/build/plugins).

## Tools

| Tool               | Input                                                                           | Result                                                                                                                              | Access            |
| ------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `match_products`   | `list`, `retailer`, `candidates` grouped by `item_index`                        | Best accepted candidate by API confidence, price as tie-break, size and amber notes; null when none accepted                        | Anonymous / OAuth |
| `explain_match`    | `item`, `product`                                                               | API verdict, model, explanation, shadow status                                                                                      | OAuth             |
| `recipe_to_list`   | `recipe_text`, `servings`                                                       | Normalised items; amber scaling note                                                                                                | OAuth             |
| `basket_link`      | `list`, `retailer`                                                              | Retailer URL, copyable list, manual extension instructions                                                                          | OAuth             |
| `find_stores`      | `zip`, optional `grocer` (`kroger`, `walmart`, `aldi`), optional Kroger `chain` | Nearby stores. Kroger defaults to Ralphs. Walmart does not report delivery. Aldi is an Instacart retailer hit, not a street address | OAuth             |
| `search_products`  | `location_id`, `term`, Walmart `zip`                                            | Kroger price, size, aisle and stock. Walmart ZIP price from the affiliate lookup. Aldi link with price null                         | OAuth             |
| `match_store_list` | `location_id`, `list`, Walmart `zip`                                            | Catalogue ranking, or an Instacart page for Aldi                                                                                    | OAuth             |
| `connect_store`    | optional `grocer`                                                               | Kroger authorization URL. Walmart and Aldi do not connect a customer account                                                        | OAuth             |
| `add_to_cart`      | Kroger `upc`, Walmart `item_id`, or Aldi `name`                                 | Kroger cart write, or a Walmart/Instacart handoff link. No order is placed                                                          | OAuth             |
| `disconnect_store` | optional `grocer`                                                               | Forgets a saved Kroger connection. Walmart and Aldi have no saved customer session                                                  | OAuth             |

UK retailers for `match_products` and `basket_link`: `ocado`, `waitrose`, `tesco`, `asda`. Lists have at most 40 items. A matching call accepts candidates for at most ten items, up to three per item. Batch long lists. Candidate product URLs must belong to the retailer. Confidence is the matching API’s value or `null`, never invented. Price and image data remain caller-supplied observations.

Example input shape (illustrative test data, not a current price quote):

```json
{
  "list": [{ "name": "whole milk", "quantity": 2, "unit": "pints" }],
  "retailer": "ocado",
  "candidates": [
    {
      "item_index": 0,
      "products": [
        {
          "id": "observed-product-id",
          "name": "Whole milk",
          "price": 1.8,
          "currency": "GBP",
          "pack_size": "2 pints",
          "url": "https://www.ocado.com/products/observed-product-id",
          "in_stock": true
        }
      ]
    }
  ]
}
```

## Shop at Ralphs and other Kroger banners

Sally uses the [Kroger developer API](https://developer.kroger.com) for Kroger-family stores. Ralphs is the default chain. The same tools work for other Kroger-family banners by passing `chain`, for example `Kroger`, `Fred Meyer`, `King Soopers` or `Harris Teeter`. Product and store data comes from the Locations and Products APIs. Sally does not scrape ralphs.com. Walmart and US Aldi use the adapters next to `src/grocers/kroger`. The customer can change store on every call by passing a different `location_id`. Sally does not save a selected store.

Kroger cannot place or pay for an order. `add_to_cart` only updates the signed-in customer's cart after that customer approves `cart.basic:write`. Checkout and payment happen on the banner site or in its app. For Ralphs, that is [ralphs.com](https://www.ralphs.com).

### Register a Kroger app and try it

1. Create a developer account at https://developer.kroger.com and register an application. Enable the Locations, Products and Cart APIs. Catalogue calls use the client-credentials scope `product.compact`. Cart updates use the authorization-code scope `cart.basic:write`.
2. Set the app's redirect URI to the same value you will put in `KROGER_REDIRECT_URI`. For local Sally that is `http://localhost:8787/connect/kroger/callback`.
3. Run the existing local setup first (`node scripts/configure-staging.mjs local`) so `.dev.vars` already contains `USAGE_HMAC_KEY` and the guest token. Then add `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET` and `KROGER_REDIRECT_URI` from `.env.example` to that file. Do not replace `.dev.vars` with `.env.example`, and do not commit the values. Wrangler reads `.dev.vars`. On a deployed Worker, set those three as secrets instead of putting them in `wrangler.jsonc`. This change does not deploy anything.
4. Start Sally with `npm run dev`. Sign in to Sally, then ask it to find Ralphs stores for a US ZIP, search or match a short list at the chosen `location_id`, and connect the store. Open the Sally confirmation link, confirm the same Sally email, approve cart access on Kroger, then ask Sally to add the reviewed UPCs. Check out on the banner site from `handoff_url`. For Ralphs, that is ralphs.com or the Ralphs app.

`connect_store` returns a Sally confirmation link for the signed-in account. After that account is confirmed, Sally sends the browser to Kroger. The callback stores the Kroger refresh token encrypted in OAuth KV. `disconnect_store` deletes it. Catalogue calls use the app's client-credentials token and the `product.compact` scope. They do not use the customer's password.

## Shop at Walmart

Walmart's customer cart is not available as a public write API for this app. Sally uses the [Walmart Affiliate Marketing API](https://walmart.io/apidocs/affiliates/affiliate-marketing-api) on `developer.api.walmart.com`:

- `find_stores` calls `GET /v2/stores?zip=`. The response is the nearest stores. It has no delivery or pickup flag, and it does not take the requested radius.
- `search_products` calls `GET /v2/search`, then `GET /v2/items?ids=&zipCode=`. Product Lookup documents that price and availability depend on `zipCode`, and that omitting it uses Walmart's default ZIP 95054. `storeId` needs a separate Walmart business approval, so Sally does not send it. Prices are ZIP observations, not a quote for the selected store and not a grocery-delivery promise.
- `add_to_cart` checks those item ids, then returns `https://affil.walmart.com/cart/addToCart?items={itemId}|{quantity},...`. That is the affiliate add-to-cart link. The customer opens it, chooses delivery or pickup, and checks out on walmart.com. Sally does not place the order.

Calls are signed with the app's RSA private key: `WM_CONSUMER.ID`, `WM_CONSUMER.INTIMESTAMP`, `WM_SEC.KEY_VERSION` and `WM_SEC.AUTH_SIGNATURE`. The signed string is the consumer id, timestamp and key version, each followed by a newline. The private key stays in Worker secrets.

### Register Walmart and try it

1. Join the [Walmart Affiliate Program](https://affiliates.walmart.com/) through Impact and copy the publisher id into `WALMART_PUBLISHER_ID`.
2. Create an application at [walmart.io](https://walmart.io/) for the Affiliate API. Generate an RSA key locally, upload only the public key, and copy the consumer id and key version into `WALMART_CONSUMER_ID` and `WALMART_KEY_VERSION`.
3. Put the matching private key in `WALMART_PRIVATE_KEY` as a PKCS#1 or PKCS#8 PEM. Newlines may be written as `\n`. Do not commit it.
4. Ask Sally for Walmart stores by ZIP, search with that store number and the same ZIP, then add reviewed item ids. Open `handoff_url` and check out there.

## Shop at US Aldi through Instacart

US Aldi does not publish a product or cart API for this app. Its delivery partner is Instacart. Sally uses the [Instacart Developer Platform](https://docs.instacart.com/developer_platform_api), not Instacart Connect and not an Aldi website.

- `find_stores` calls `GET /idp/v1/retailers?postal_code=&country_code=US` and keeps retailers whose name is Aldi. The id is `retailer_key`, which Instacart defines as the retailer organization, not a street address. If Aldi is absent, Instacart is not offering Aldi near that ZIP. The call does not return a delivery-slot flag.
- Instacart's platform does not return partner prices. `search_products` and `match_store_list` create a shoppable page and leave price null.
- The page is `POST /idp/v1/products/recipe`. Instacart's recipe tutorial is the documented way to set a preferred retailer: when the link is `https://www.instacart.com/store/recipes/{id}`, Sally adds `retailer_key`. The shopper can still change store. A shopping-list URL that is not a recipe page is returned without that parameter, because the platform FAQ says a merchant cannot otherwise be forced.
- `add_to_cart` returns that link. It does not call a cart API and does not place an order. Checkout and payment happen on Instacart. The default modality for this handoff is `DELIVERY`, and the customer still chooses delivery or pickup on the page.
- The development host is `https://connect.dev.instacart.tools`. `INSTACART_API_BASE` may be set to `https://connect.instacart.com` only with a production key, for HeySalad Inc., after Peter approves that use. This change does not deploy.

Instacart documents that Get nearby retailers can require its own API key. If store search and shopping links use different keys, use the retailers key in `INSTACART_API_KEY` first and ask Instacart for one key that can call both.

### Register Instacart and try it

1. Create an Instacart Developer Platform account for HeySalad Inc. and a development API key. Request access to nearby retailers as well as recipe or shopping-list links.
2. Put the key in `INSTACART_API_KEY`. Leave `INSTACART_API_BASE` unset to use the development host.
3. Ask Sally whether Aldi is near a Los Angeles ZIP, then match a short list at the returned `retailer_key`. Open the link, confirm Aldi can be selected, and stop before paying.

## Demo: plan my week’s shop for 4 at Ocado

1. Ask Sally: “Plan my week’s shop for 4 at Ocado.” Agree meals and dietary preferences.
2. Convert the recipes with `recipe_to_list`, `servings: 4`; confirm the scaling note.
3. Collect product candidates with the Sally Chrome extension, then match them. Display price, size, confidence and amber notes. Explain doubtful matches.
4. Use `basket_link`; open the retailer, paste the list into Sally, review and confirm extension basket additions. Review the basket and check out yourself.

## Develop and verify

Requires Node 22+ and Cloudflare access for staging deployment. Local tests use test responses; live smoke checks are reported separately.

```sh
npm ci
node scripts/configure-staging.mjs local
npx wrangler d1 migrations apply sally-mcp-staging --local
npm run dev
# In another terminal:
npm run typecheck
npm test
npm run build
npm run test:runtime # isolated workerd OAuth/D1/KV; no real mail or credentials
npm run smoke
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/list
```

`configure-staging.mjs local` creates a guest session on the dev Sally API and writes ignored `.dev.vars` with file mode 0600; values are never printed. Remote setup is `node scripts/configure-staging.mjs remote`, followed by `npm run deploy:staging`. Initial setup creates dedicated D1/KV resources and installs their IDs in `wrangler.jsonc`. Apply migrations only to that staging database. No production environment is defined here.

## Authentication and privacy

MCP OAuth uses Cloudflare’s OAuth 2.1 provider: S256 PKCE for public clients, resource-bound tokens, rotation, revocation, DCR/CIMD, browser-bound consent, exact redirect registration. The identity step uses Sally email OTP. Sally upstream tokens are encrypted inside OAuth grants by the provider; upstream credentials are never passed through to MCP clients. Expired upstream sessions require sign-in again. Anonymous requests use an isolated guest account; scheduled daily renewal stores its necessary token in OAuth KV with a 47-hour TTL.

D1 stores HMAC-pseudonymised subject, tool, status, duration and timestamp, never shopping lists, recipes, product text, email, raw IP or tokens. Usage expires after 30 days; quota entries expire at their window boundary and daily cleanup removes old rows. Anonymous subject hashes rotate daily. Quotas: 3 tool calls/minute anonymous, 30 signed-in, 300 globally; request traffic also has an atomic per-subject quota. Matching candidates do not bypass API authentication.

The Sally API has its own processing and retention; public launch requires review of its existing logging and authentication behavior. [Privacy policy draft](submission/privacy-policy.md) must be approved and published at https://heysalad.ai/sally/privacy before submission. Current source and host status are recorded in [backend integration](docs/backend.md).

## Brand and ownership

Owner: **HeySalad Inc.** Support: **peter@heysalad.ai**. Name: **Sally**. Tagline: **love your food**.

Cherry Red `#ed4c4c`, Peach `#faa09a`, Cream `#fff8f6`, ink `#1f1416`. Grandstander is restricted to headlines; Figtree is used elsewhere. Widget fonts are bundled as data URIs; no font tracker is contacted. Font licenses are in `ui/licenses/`.

## Sources and submission

- [OpenAI MCP server guide](https://developers.openai.com/plugins/build/mcp-server)
- [OpenAI authentication](https://developers.openai.com/plugins/build/auth)
- [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
- [Cloudflare OAuth provider](https://github.com/cloudflare/workers-oauth-provider)

See `submission/` for listing text, privacy draft, review instructions and screenshots. Peter submits. There is no checkout, payment, retailer credential collection or directory-submission code.

Private Sally-Nano inference is documented in [inference/README.md](inference/README.md). It loads a private mounted artifact, reuses the original Python features, and stays in shadow mode. Local checkpoint tests pass; inference hosting is still pending.

## Monthly shopping-list allowance — prepared, not enabled

Peter confirmed Free 10 / Pro 100 / Max unlimited submitted lists per month,
with Airwallex for paid plans. One list counts once, including candidate
checks, candidate batches, explanations within the list and a final sweep.
When returned, reuse `submission_id` with the same full list for retries or
candidate batches; pass `shopping_request_id` to explain a matched item. A
newly submitted list uses a new ID. Recipe preparation and manual basket links
do not consume a submitted-list allowance.

The client is behind `SALLY_LIST_BILLING=1`, currently unset. Activation depends
on the owning backend's two migrations, compatible extension client, verified
Sally-specific Airwallex customer/price mappings and explicit live rollout
approval. See [backend preparation](docs/backend.md) and
[backend PR #38](https://github.com/Hey-Salad/heysalad-payme/pull/38).
