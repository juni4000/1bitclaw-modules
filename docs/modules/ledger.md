# Journal

The month's money in one place: incoming payments read from the chain, outgoing ones from this wallet's history, each with the exchange rate pinned when it was agreed — exportable as CSV for a bookkeeper.

## How it works

Amounts come from the chain (they cannot be edited), rates from the moment each payment was priced; a movement that was never priced stays unpriced and says so. Categories and memos are the bookkeeper's notes and stay on this device. The CSV and its hash can be recomputed by anyone from the same data.

## Using it

Open `/ledger`, pick the month, add categories, export.

## What an agent can do

- Read and summarise the month from the screen; help categorise.
- This module declares no agent controls.
