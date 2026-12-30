# Contacts

A local address book with groups: names, notes and logos for BSV addresses, importable from on-chain profiles and optionally synced to the chain encrypted.

## How it works

Contacts live in this browser. With a WIF wallet they can be synced as an encrypted `EK` record so another device can restore them. Groups are named sets of addresses for messages and access grants. Tabs: **Contacts**, **Groups**, **Import**. One contact: `/contacts/<address>`.

## Using it

Open `/contacts`, add a contact (address, name, profile id, notes, logo), Save. Import pulls in public profiles.

## What an agent can do

- Add a contact locally: `addContactPrompt`, fill `addr`, `name`, `pfId`, `notes`, `logo`, run `saveContact` (saves in this browser only — nothing goes on chain). `cancelEdit` discards.
- Syncing to the chain and the 1-sat anchor option are the person's.
- `bitclaw_page_state` gives only the number of contacts, not the list; open this page to read it.
