# DNS

Human-readable `.bit` names on BSV: register a name for 100 days, point it at a profile, a URL, a transaction or an app, renew, sell or transfer it; expired names go through a 10-day falling-price auction.

## How it works

- Records: `DN|REG`, `DN|UPD`, `DN|RENEW`, `DN|XFER`, `DN|SELL`, `DN|BUY`, `DN|BIND`, each anchored to an address derived from the name (collision-free, two-level derivation).
- A record counts only if the address it names signed it and owned the name at that moment.
- A name can be tied to an app (Build App → My apps → Attach the name). From then on it belongs to whoever holds the certificate NFT of the app; it cannot be sold or transferred by itself, and this cannot be undone. The holder still renews and re-points it.
- Status of a name: available → owned → (after expiry) auction → available.
- `https://1bitclaw.com/d/<name>` resolves a name and opens what it points at.
- Tabs: **Resolve**, **Browse**, **Mine**, **Register**. One name: `/dns/<name>`.

## Using it

1. Open `/dns`, Resolve a name to check if it is free.
2. Register tab: type, name, target, days → Outbox draft → broadcast.
3. Mine tab: renew, re-point, sell or transfer names you own.

## What an agent can do

- Check names: `bitclaw_query_index` (`dns`, `q` = the name), or open `/dns/<name>`.
- Register or re-point without the form: `bitclaw_compose_draft` module `dns`, kind `register`. If this wallet already owns the name, the module queues an update instead of a new registration.
- Or drive the form: `openRegisterForm`, set `type` first (it re-renders the form), then `name`, `ref`, `days`, then `submitRegister`.
- Not available to agents: renew, sell, transfer, tying a name to an app, auction purchases, escrow — they move money or ownership.

## Costs and cautions

Registration costs a miner fee plus anchor satoshis. Buying a name in an auction costs the current auction price.
