# Pay out

Money going out on purpose: a payroll roster in dollars converted at one rate at the moment of the run and queued as one batch, and a Bills tab to pay invoices other people sent.

## How it works

- **Payroll**: people and their amounts in USD, typed or imported from a spreadsheet. The roster stays on this device. A run converts at the current rate and queues one Outbox draft per payment.
- **Bills**: paste a pay link (`/pay/<txid>`), see what the invoice says, queue the payment.
- It does not run on its own; scheduled payroll is set up as a Flow by the owner.

## Using it

Open `/payroll`, check the roster, run → Outbox drafts → broadcast each.

## What an agent can do

- Help prepare and check the roster and the totals; read a bill.
- Queuing payments is the person's click. This module declares no agent controls.

## Costs and cautions

Every line is a real payment. Check names, addresses and amounts with the person before they run it.
