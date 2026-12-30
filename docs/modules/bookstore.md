# Book Store

Buy and sell encrypted books stored on chain: anyone can open a store, list books priced in cents, and buyers get the key delivered instantly after paying.

## How it works

- A book's content is encrypted and published in chunks. A listing (`BOOK_LIST`) holds the price, stock and a 1-sat state coin; spending that coin updates or delists the book.
- Payment goes straight to the seller; the seller's worker (or the seller's own tab) verifies it and delivers the key, wrapped for the buyer (`BOOK_GRANT`). Small purchases can be one-tap within the person's Policy limits.
- Ratings (`BOOK_RATE`) count only from verified buyers.
- Tabs: Discover, Cart, Library, My Store.

## Using it

Buyers: open `/bookstore`, browse, buy, read in the Library. Sellers: My Store → create the store → add a book (upload, price, cover) → Outbox drafts → broadcast.

## What an agent can do

- Browse and describe books, prices and ratings from the screen.
- Buying, listing and key delivery are the person's clicks. This module declares no agent controls; for agent-driven selling of files and data see `datamarket`.
