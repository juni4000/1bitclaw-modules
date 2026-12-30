# Outbox

The queue of everything this wallet is about to write: every draft waits here until the person broadcasts it, and failures show their reason.

## How it works

- Statuses: *needs approval* (waiting for the person) → *broadcasting* → *sent* (with txid), or *failed* (with the error).
- Drafts come from every module: posts, bids, messages, contract deploys and calls, flow steps. A draft shows its record, its anchors, the satoshis it moves and its fee.
- The Policy may let some modules send their drafts automatically within limits; the Outbox shows when that is switched on. Drafts queued by an AI agent are labelled 🤖 and always wait for a click.
- One draft: `/outbox/<draftId>`.

## Using it

Open `/outbox`, read each draft, press **Broadcast** (or delete it). Retry a failed one after fixing what its error says (often: not enough funds).

## What an agent can do

- Show what is waiting: `bitclaw_page_state` returns the Outbox counts and the recent drafts (failed first) with their status, label, amount and error.
- Explain a draft and its cost, and explain a failure. Broadcasting is always the person's click.
- This module declares no agent controls.
