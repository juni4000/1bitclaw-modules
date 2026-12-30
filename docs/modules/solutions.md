# Solutions

Ready-made processes for a goal a person already has — a safe deal, a shared fund, a promise backed by money — instead of a list of contracts. Each solution says up front who holds the money and who decides, and sets up a Flow from a template.

## How it works

`/solutions` lists only solutions whose every payment step has already run with real money on the BSV blockchain; which ones qualify is computed from the contract readiness ledger, not written by hand. `/solutions/early` (Lab → Early access) lists the rest, each with what is still missing. `/solutions/<id>` shows one solution: its steps, who takes part, who holds the money, who decides, links to the mainnet transactions that prove its contract steps, and a Start button.

Start opens Flows at `/flows/start/<template>`: the person fills in names and addresses, then a short setup form with amounts and deadlines, and can rehearse the whole flow before any money moves. Nothing is queued or sent by Start itself.

Most solutions lock their money from the setup form itself: a button under the fields puts one contract deploy in the person's Outbox, and the form's terms are frozen from then on. Nothing moves until the person approves that draft in the Outbox.

- **Safe deal** ("Lock the price"), **Commitment** ("Lock the stake"): an escrow only the flow's runner can pay from, and only to the addresses set in the form. The person who presses the button is the buyer (or the one making the promise); a seller sends the buyer the `/solutions/safe-deal` link instead.
- **Treasury**, **Company decision** ("Create the treasury vault"): a vault that pays only the listed addresses, never over the per-payment and 30-day limits; the owner can take back what is left after the date set in the form. Company decision also asks for the share ticker and the share weight a vote needs.
- **Direct deal** ("Lock the price"): a contract with three keys — buyer, seller, arbiter. The buyer or the arbiter releases the price to the seller, the seller or the arbiter refunds the buyer, and after the deadline anyone can return it to the buyer. No service is involved.
- **Split** ("Lock the money"): 2 to 8 people and their shares; by the date the flow pays everyone at once, and the contract cannot pay anything else. The date is the flow's, not the contract's: anyone can trigger the payout earlier.
- **Payments on a schedule** ("Lock the payments"): the whole amount is locked up front for one payee; it unlocks bit by bit, one payment more by each date, and the flow collects it for the payee on each date. The payer cannot take it back.
- **Inheritance** ("Lock the coins"): the owner can spend the coins at any time; from a block height (about the number of days chosen, at 144 blocks a day) the heir's own wallet can claim them.

The runner pays out only from a contract holding up to its own limit (50 000 sat unless its `/health` says otherwise, `maxContractSats`); the forms refuse to lock more. If a queued lock is rejected or removed from the Outbox, the form offers "Change the terms and lock again".

For the contract-based ones (direct deal, split, schedule, inheritance) the messages to the other people are written only after the deploy is sent, so the flow cannot be published before it. Bounty has no lock: the owner pays the winner from their wallet, and only an address that really entered can be paid.

Each solution page also says what 1BitClaw's service does in it and what happens if that service stops — with a mainnet transaction when that way out has already run with real money, or a plain "not yet tested with real money" when it has not.

## Using it

1. Open `/solutions` and pick a card.
2. Read "Who holds the money", "Who decides", "What 1BitClaw's service does" and "If the service stops" — that is the whole trust model of the solution.
3. Press Start, fill in the form in Flows, press its lock button if it has one, approve the deploy in the Outbox, then publish the flow.

## What an agent can do

- List and explain the solutions (`bitclaw_open_page("/solutions")`, then `bitclaw_page_state`); open one with `openSolution` (argument: the solution id, e.g. `safe-deal`), go back to the list with `showSolutions`, or show the early ones with `showEarlyAccess`.
- Start one with `startSolution` (argument: the solution id). This only opens the setup in Flows; the person fills it in and approves every transaction in the Outbox.
- Do not present an Early access solution as ready: its page lists what is missing.
- Do not press a lock button for the person or describe a lock as done before its deploy is sent: the money moves only when they approve it in the Outbox.
