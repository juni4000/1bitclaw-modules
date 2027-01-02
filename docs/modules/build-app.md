# Build App

Publish JavaScript apps to the blockchain, browse apps other people published, and install them into the sidebar.

## How it works

- App code is stored on chain as `CD|` records, split into ≤90 KB chunks. An app is described by an `ML|` manifest (name, icon, category, version, main module txid, permissions), sent with 1 sat to `#APPS` so it is listed.
- Installed third-party apps run in a locked-down sandboxed iframe with a small message bridge, not with the site's full internal API. The developer portal (`/dev/`) documents that API.
- The frame can use the internet (fetch to servers that allow any origin). It cannot: read keys, ask for a payment, deploy or call contracts, use localStorage, IndexedDB or cookies (they throw), alert/confirm/prompt, submit a form, open windows, download files, use the camera. For a voice it asks the site (mic.record): the site records it in its own window and gives the app the finished sound.
- Apps can be boosted (`ATP2`, satoshis locked in a contract and returned) to rank higher.
- An app with the permission `nft` may ask a fee for every NFT made in it (`mintFee: {"cents": 1}` in the manifest, field `nftFeeCents`, whole cents, 1 to 50): the site adds the payment to the owner of the app to the draft, the person sees it in the Outbox.
- An app with the permission `pay` may propose a payment to people whose records are in it (`bc.pay.request`, 1 to 500 cents for a record, at most $10 at once). The site finds out who signed each record, shows the addresses and the sums, and puts one transaction into the Outbox. Nothing is paid until the user presses Send there; an app never names an address.
- A web name (`dnsName`) is registered after publishing, with the button on the page. Then 1bitclaw.com/d/<name> opens the app, and 1bitclaw.com/d/<name>/<txid> opens it with an NFT made in it.
- An app may have a price, in whole US cents (`price: {"cents": 1}` in the manifest) or in sats (`{"sats": 100}`): paid once, straight to the owner of the app, later versions included. With `"trial": 180` (seconds) the app opens at once and the price is asked when that time is used up; without it the price comes first, with a free look of 5 minutes. Up to 25 cents is paid by one press of the button on the card; a purchase asked for by an agent always waits in the Outbox. The code of every app is public on the chain, so the price is a door, not a lock.
- The last 10 versions of an app can be installed from its page. "Report this app" goes to a person who can take the app off the list.
- An app belongs to the address that signed its first record; only that address can update it.
- The whole app can be sold. My apps → Sell the app makes its certificate, an ordinary NFT, once. Whoever holds that NFT owns the app: only they can publish new versions, and the price and the fee per NFT are paid to them. The sale itself is on the page of the NFT (`/nft/i/<txid>_0`): the payment and the app change hands in one transaction, the site takes nothing. The dialog takes the author's own logo for the certificate (`PNG`, `JPEG`, `WebP`); without one the emoji is drawn. The `.bit` name goes with the app only after Attach the name was pressed in My apps and that record is in a block; the source files are not part of the sale. In the list such an app has the tag "For sale".

## Using it

1. **Apps**: find an app, read it, Install. It appears in the sidebar under Apps.
2. **Create**: code → Run (the same closed frame users get) → name and description → Publish. The code goes to the Outbox first; once it is sent, the description is added there by itself.
3. **My apps**: Update fills the form from the published app.

## What an agent can do

- Write an app: `openDeployTab` (or `openPublishForm`, the same page), put the source into `code`. It must register one module: `window.BitClawV2Modules['main'] = { meta: { title, icon, version, description }, mount(root, ctx) { … }, unmount() {} }`. Name, icon, description and `permissions` are taken from `meta`. To remember something between visits use `await ctx.bitclaw.store.getJSON(key, fallback)` and `setJSON(key, value)` with `permissions: ['store']`, never localStorage; keep the state in variables and draw from them, so a failed save does not stop the app. Buttons with onclick, not form submit. The person presses Run to try it; when it fails, "Have the Copilot fix it" hands you the error: correct `code` and say in one sentence what was wrong.
- Publish it whole: fill `name`, `icon`, `description`, `version`, `category`, `color`, `dnsName`, `author`, `contracts`, `price` (empty = free; `priceUnit` says `cents` or `sats`, cents by default), `freeMinutes` (empty = the price is asked first), leave `mainModule` empty, run `queuePublish`. Say what code is being queued before queueing it.
- Only the code (an agent script, a part of an app): `code`, `moduleId`, then `queueDeploy`; the txid appears on the page after sending. `mainModule` takes the txid of code that is already on the chain.
- Not available to agents: install, uninstall, buying an app, making the certificate of an app, attaching a name to it or selling it, boosts, attestations, reports.

## Costs and cautions

Code costs roughly its size in fees. Installing someone else's app runs their code in a sandbox; the person decides.
