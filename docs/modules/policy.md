# Policy

Rules for signing without a click: per app or globally, the person can let drafts go out automatically within limits — amount per transaction, daily cap, cooldown, allowed record types — and can manage installed apps.

## How it works

- Modes: *manual* (default — every draft needs a click), *auto publish without spending*, *auto messages only*, *auto under a limit*, *auto for workflow steps assigned to me*. Contract and other spend-sensitive drafts stay manual unless the policy explicitly allows them.
- Trust is pinned to the code version of the app it was granted to; when that app's code changes on chain, auto-sending pauses until the person re-confirms.
- One-tap micro-purchases (a few cents) have their own separate limits.
- Drafts queued by an AI agent are never sent automatically, whatever the policy says.

## Using it

Open `/policy`, choose a mode for an app or the global default, set the caps, save. "Sync to chain" saves the settings encrypted on chain for other devices.

## What an agent can do

- Explain the current settings and what each mode would allow.
- `syncToChain` queues the person's existing settings as an encrypted Outbox draft. Agents cannot change modes or caps.
