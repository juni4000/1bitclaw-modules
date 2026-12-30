# Rental

Rent out tools, farm machinery, sports gear and other things by the day. The booking, the rent and the deposit are one transaction signed by both people; the money waits in escrow, not with the platform.

## How it works

- An owner publishes an item: price and deposit per day in dollars or sat, minimum and maximum days, 1–3 arbiters, terms, and an area of about 5 km. The exact address is never published.
- A renter picks free days, an arbiter from the owner's list, and signs a request. Nothing moves until the owner accepts; a request is good for one day and can be withdrawn.
- On acceptance the prepayment goes to the owner. The rest of the rent waits until the renter confirms having the item; the deposit waits in up to four parts until the owner returns it.
- If someone stays silent, the renter can take the money back after a fixed date. In a dispute the chosen arbiter decides part by part.
- Rent tab: search, category, order, price and deposit limits, free dates. "Near me" shows approximate distances; with the map open the list shows only what is on the map.
- Tabs: Rent (search, map), My bookings, My items. Links: `/rental/i/<itemTxid>`, `/rental/b/<bookingTxid>`.

## Using it

Renters: open an item, pick days in the calendar, Request, sign. At handover press "I have the item". Owners: My items → List an item → add a photo if you like → publish; requests appear in My items. Do not hand the item over before the rent shows "→ owner". Needs the WIF wallet.

## What an agent can do

- Browse: `openBrowse`, fill `search`, `filterCategory`, `freeFrom` (YYYY-MM-DD), `freeDays`, `maxPricePerDay` and `maxDeposit` (dollars), `sortBy` (`new`, `near`, `cheap`; `near` makes the browser ask the person for their location); `openItem` with args `["i", "<itemTxid>"]`, `openBooking` with args `["b", "<bookingTxid>"]`, `openBookings`, `openItems`, `reload`.
- Prepare a listing: `openNewItem`, then `itemTitle`, `itemDesc`, `itemCategory`, `itemCurrency`, `itemPrice`, `itemDeposit`, `itemTerms`, `itemArea` (geohash, at most 5 characters), `itemArbiters`. The person reviews and publishes it.
- Not available to agents: adding a photo, publishing, booking, accepting, paying, refunding, cancelling, reviews. These are clicks of the person, and the tab refuses to send money while an agent is acting.

## Costs and cautions

Network fees are about 300 sat to publish (a photo adds up to about 6,000 sat; it is public and stays on the chain for good), 600–1,500 for a booking, 320 for each escrow part returned. Amounts are fixed in BSV when the request is signed, so their dollar value moves until the money is returned. Arbiters decide where disputed money goes: put in `itemArbiters` only addresses the person gave you.
