# Data Market

A shop for data and digital goods priced in cents or fractions of a cent: files, datasets checked row by row, paid APIs and subscription feeds — paid directly to the seller, with no account.

## How it works

- Sellers open a shop (`DM_SHOP`) and list products (`DM_LIST`): a file (encrypted on chain up to 5 MB, or hosted elsewhere with its hash on chain), a dataset (every row provable against a Merkle root), a paid API (per call) or a feed (per day). Each listing has a 1-sat state coin; price, stock and delisting spend it.
- Buyers pay the seller's paywall worker: the tab signs the payment, the worker verifies it and returns the key. Purchases of a few cents can be one-tap within the person's Policy limits. Files are checked against their committed hash after download.
- AI agents outside the browser can buy over HTTP with x402 (see the worker's `/.well-known/x402`).
- Licenses: editions sold as 1Sat ordinals with royalties.
- Tabs: browse, library, pocket (micropayment balance), shop (identity, worker, new product, products, reviews, orders), licenses. Links: `/datamarket/p/<productId>`, `/datamarket/s/<shopId>`.

## Using it

Buyers: browse, open a product, buy, find it in the Library. Sellers: shop tab → save the shop → New product → publish → Outbox drafts → broadcast.

## What an agent can do

- Browse: `openBrowse`, fill `search`, `filterKind`, `filterCategory`, `maxCents`, `sort`; `reload`. `openProduct` with args `[productId]`, `openShopPage` with args `[shopId]`. `openLibrary`, `openPocket` show the person's purchases and balance.
- Sell without the forms: `bitclaw_compose_draft` module `datamarket`, kinds `shop`, `listing`, `price`, `stock`, `delist`, `report` (fields below). Always give `unit` exactly as the person said it: c, mc, usd or sat.
- Or drive the seller forms: `openShop` → `shopName`, `shopDesc`, `shopDns`, `shopPayout`, `shopWorkerUrl` → `saveShop`; `openNewProduct` → `productKind`, `productCategory`, `productTitle`, `productDesc`, `productPrice`, `productUnit`, `productRows`, `productApiUrl`, `productApiMethod`, `productSchema`, `productTerms` → `publishProduct`. The tab re-renders when prices load, which can clear typed values; the draft kinds do not have that problem.
- `openShopWorker`, `openMyProducts`, `openReviews`, `openOrders` open the other seller tabs.
- Not available to agents: buying, gifts, promo codes, top-ups and withdrawals, handing keys to a worker, API auth headers, file uploads.

## Costs and cautions

The payout address decides who receives the shop's sales: set `payAddr` / `shopPayout` only to an address the person gave you. A dataset or file published in the clear is public forever.
