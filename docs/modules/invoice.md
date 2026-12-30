# Invoices

Bills a business sends and customers pay in BSV: each invoice is an on-chain record with its own receiving address, an amount in dollars converted at a pinned rate, and a pay link with a QR code.

## How it works

- An invoice is an `IV|` record. Each gets a fresh receiving address derived from the issuer's wallet, so a payment is matched to exactly one bill and the issuer can rediscover all their invoices from the key alone.
- The customer opens `/pay/<txid>`: no wallet or account needed, the page explains itself and shows a QR code.
- The issuer's page lists sent bills and which are paid.

## Using it

Open `/invoice`, fill the customer, items and amount, create → Outbox draft → broadcast → send the pay link.

## What an agent can do

- Help the person word the bill and check the amounts; read the list of bills from the screen.
- Creating the invoice is the person's click. This module declares no agent controls.
