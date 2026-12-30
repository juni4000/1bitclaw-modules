# Knowledge Base

An encrypted knowledge base on chain with paid subscriptions: articles are encrypted per quarter, subscribers receive the key for the periods they paid for, and comments and reactions are public.

## How it works

- Records: `KB_META` (price, owner, current period), `KB_CATALOG` (public titles and summaries), `KB_ART` (encrypted article chunks), `KB_SUB` (subscription), `EK_GRANT` (a period key wrapped for one subscriber), `KB_CMT` / `KB_REACT` (comments, reactions).
- Each quarter (`2026_Q4`…) has its own key, so old content stays readable to past subscribers and new content needs a current subscription.
- The owner's admin panel manages price, periods, grants and publishing. One article: `/kb/<kbId>/<ref>`.

## Using it

Readers: open `/kb`, search the catalog, subscribe to read. Owners: write articles and grant access from the admin panel.

## What an agent can do

- Search: fill `searchQ`, run `doSearch`.
- Owner — publish: fill `slug` and `body`, run `publishArticle` (encrypted article drafts). Changing `price` is an owner setting on the admin panel.
- Owner — manual grant: fill `grantAddr`, `grantEcies` (the subscriber's encryption key) and `grantDays`, run `grantManual`. A grant gives that address access: only for a subscriber the person named.
- Subscribing (paying) is the reader's click.
