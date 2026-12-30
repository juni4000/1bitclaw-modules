# 1BitClaw: site modules

Source code of the main modules of [1bitclaw.com](https://1bitclaw.com), a site whose records and business logic live on the BSV blockchain.
Tasks, contracts, processes and payments are ordinary transactions; the servers only relay and index them.

This is a read-only mirror, rebuilt after every deploy of the site, so pull requests cannot be merged here; issues are welcome. Every file here is byte for byte what the site serves
at `https://1bitclaw.com/modules/<name>.js`, and [`_integrity.json`](https://1bitclaw.com/_integrity.json) lists its SHA-256.
Games and NFT modules are not included.

## Core

The page frame, wallet, chain access, queue of transactions.

- [`shell.js`](modules/shell.js)
- [`core.js`](modules/core.js)
- [`outbox.js`](modules/outbox.js) ([guide](docs/modules/outbox.md))
- [`outbox-cosign-gate.js`](modules/outbox-cosign-gate.js)
- [`inbox.js`](modules/inbox.js) ([guide](docs/modules/inbox.md))
- [`policy.js`](modules/policy.js) ([guide](docs/modules/policy.md))
- [`wallet-social-recovery-nudge.js`](modules/wallet-social-recovery-nudge.js)
- [`messenger.js`](modules/messenger.js) ([guide](docs/modules/messenger.md))
- [`ui-tree.js`](modules/ui-tree.js)
- [`webmcp.js`](modules/webmcp.js)
- [`sys-protocol.js`](modules/sys-protocol.js)

## Flows

Processes on the chain: editor, runs, invitations, proofs.

- [`mindmap.js`](modules/mindmap.js)
- [`mindmap-templates.js`](modules/mindmap-templates.js)
- [`flows-panel.js`](modules/flows-panel.js)
- [`flows-steps.js`](modules/flows-steps.js)
- [`flows-map.js`](modules/flows-map.js)
- [`flows-analysis.js`](modules/flows-analysis.js)
- [`contract-workflow.js`](modules/contract-workflow.js)
- [`v3-contract-workflow.js`](modules/v3-contract-workflow.js)
- [`wf-invite.js`](modules/wf-invite.js)
- [`wf-proof.js`](modules/wf-proof.js)
- [`claim.js`](modules/claim.js)
- [`vote-tools.js`](modules/vote-tools.js)

## Contracts

sCrypt contracts: catalogue, deploy, calls, ready-made solutions.

- [`contracts.js`](modules/contracts.js) ([guide](docs/modules/contracts.md))
- [`scrypt-lib.js`](modules/scrypt-lib.js)
- [`oracle-rabin.js`](modules/oracle-rabin.js)
- [`durak-rabin-derive.js`](modules/durak-rabin-derive.js)
- [`solutions.js`](modules/solutions.js) ([guide](docs/modules/solutions.md))
- [`solutions-catalog.js`](modules/solutions-catalog.js)
- [`solutions-templates.js`](modules/solutions-templates.js)

## Market

Tasks, offers, map, posts, rental of things.

- [`taskboard.js`](modules/taskboard.js) ([guide](docs/modules/taskboard.md))
- [`post-need.js`](modules/post-need.js) ([guide](docs/modules/post-need.md))
- [`discover.js`](modules/discover.js) ([guide](docs/modules/discover.md))
- [`map-core.js`](modules/map-core.js)
- [`social.js`](modules/social.js) ([guide](docs/modules/social.md))
- [`rental.js`](modules/rental.js) ([guide](docs/modules/rental.md))
- [`rental-core.js`](modules/rental-core.js)
- [`rental-tx.js`](modules/rental-tx.js)

## Payments and data

Micropayments, paid files and APIs, books, invoices, payroll.

- [`pay-core.js`](modules/pay-core.js)
- [`datamarket.js`](modules/datamarket.js) ([guide](docs/modules/datamarket.md))
- [`dm-core.js`](modules/dm-core.js)
- [`bclic-tx.js`](modules/bclic-tx.js)
- [`bookstore.js`](modules/bookstore.js) ([guide](docs/modules/bookstore.md))
- [`invoice.js`](modules/invoice.js) ([guide](docs/modules/invoice.md))
- [`invoice-core.js`](modules/invoice-core.js)
- [`agreement-core.js`](modules/agreement-core.js)
- [`payroll.js`](modules/payroll.js) ([guide](docs/modules/payroll.md))
- [`payroll-core.js`](modules/payroll-core.js)
- [`ledger.js`](modules/ledger.js) ([guide](docs/modules/ledger.md))
- [`ledger-core.js`](modules/ledger-core.js)

## Build

Agents, third-party apps, names.

- [`run-agent.js`](modules/run-agent.js) ([guide](docs/modules/run-agent.md))
- [`agent-core.js`](modules/agent-core.js)
- [`agent-runtime.js`](modules/agent-runtime.js)
- [`build-app.js`](modules/build-app.js) ([guide](docs/modules/build-app.md))
- [`dns.js`](modules/dns.js) ([guide](docs/modules/dns.md))

## People

Profiles, contacts, knowledge base, transfer by camera.

- [`profile.js`](modules/profile.js) ([guide](docs/modules/profile.md))
- [`contacts.js`](modules/contacts.js) ([guide](docs/modules/contacts.md))
- [`kb.js`](modules/kb.js) ([guide](docs/modules/kb.md))
- [`optical.js`](modules/optical.js) ([guide](docs/modules/optical.md))
- [`optical-core.js`](modules/optical-core.js)

## How it fits together

- `loader/liquid_fast.html` is the page every address opens. It finds the module list on the chain, checks each module's hash and starts `shell.js`.
- `shell.js` draws the frame and gives modules one object, `bc`: wallet, transaction queue, chain reads. `core.js` implements it.
- A module registers itself in `window.BitClawV2Modules` with `mount(container, ctx)` and `unmount()`.
- Modules put transactions into the queue (`bc.outbox`) as drafts. The user's wallet signs them in the browser.
- [`docs/opreturn-formats.md`](docs/opreturn-formats.md) describes every record the modules write to the chain.

Write your own module: [1bitclaw.com/dev](https://1bitclaw.com/dev/). Connect an AI assistant: [1bitclaw-mcp](https://github.com/juni4000/1bitclaw-mcp).

## License

[MIT](LICENSE). Parts that came from other projects keep their own notice in the file: the frame and fountain codes in
`modules/optical-core.js` are from [decimen-optical-transfer](https://github.com/bashalarmistalt/decimen-optical-transfer), also MIT.

## Security

Please report vulnerabilities to security@1bitclaw.com, not in a public issue.
