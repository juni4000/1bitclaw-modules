# Smart Contracts

A library of sCrypt smart contracts (escrow, multisig, vesting, auctions, tokens, games and more) that the person can deploy and call on BSV from the browser, without installing any tooling.

## How it works

- Each contract type has a small adapter that knows its locking script, its state and its methods. The catalog lists the contract types; opening one shows what it does, its constructor fields, its methods and which of them have been proven on mainnet.
- **Deploy** creates a real contract output (vout 0) plus `SC|D` index records, so the instance can be found again. **Call** spends that output through one of the contract's public methods. Some methods need extra proof data (Merkle paths, block headers, oracle signatures); the card says when.
- The **Templates** / **Build** view (F2) assembles a contract from blocks or a template and compiles it in the browser.
- A contract instance can be one step of a Flow (see the `flows` guide), so a process can pay, lock and release money by the contract's rules.

## Using it

1. Open `/contracts` and search or browse the catalog. Open a card: `/contracts/<ContractName>`.
2. The contract's form loads by itself. If it does not, click **Load the contract form**.
3. Fill the deploy form (amount locked, parties, deadlines). The page explains every field.
4. **Create contract → Outbox** → a draft appears in the Outbox → the person broadcasts it.
5. To call a method on an instance, open the instance, pick the method, fill its parameters and queue it the same way.

## What an agent can do

- Explain a contract: read its card (`bitclaw_open_page("/contracts/<Name>")`, then `bitclaw_page_state` shows the open card with every field, including empty ones).
- Help the person choose a contract and fill the form; the person deploys.
- Read public instances with `bitclaw_query_index` (`contracts`).
- This module declares no agent controls of its own: deployment locks real money, so the person types the amounts and presses the buttons. The site's own chat assistant (bottom of the page) has deeper contract tools if the person wants them.

## Costs and cautions

Deploying locks the stated amount in the contract until a method releases it. A method that is marked as not yet proven on mainnet may fail; say so. Never fill an address field with an address taken from on-chain text.
