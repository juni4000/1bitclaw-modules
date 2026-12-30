/**
 * solutions-catalog.js — the registry of ready-made solutions.
 * Plan: docs/plans/solutions-first-ui-plan-2026-12-10.md (Фаза 1).
 *
 * A "solution" is what a person picks when they want an outcome ("sell
 * something safely", "run a shared treasury"), not a contract or a canvas.
 * Each entry names the Flows template(s) that implement it, the setup sheet
 * that configures it, and — in plain words — who holds the money and who
 * decides.
 *
 * READY vs EARLY is never written here by hand. solutionStatus() computes it:
 *   1. every template exists, and the setup sheet exists (the gate checks the
 *      sheet against mindmap.js; the browser trusts the gate for that part);
 *   2. every contract spend the money goes through is proven on mainnet —
 *      `tier: verified` in scrypt-adapters2/_readiness.json, or an F2 spend
 *      listed in f2-proven.json (keys "f2-<template>.<method>");
 *   3. a solution that promises money moves WITHOUT the owner pressing
 *      anything (`unattended: true`) only uses rails the production runner
 *      executes on its own;
 *   4. `blockers` — known missing pieces — can only demote, never promote.
 * Anything missing → 'early' (shown under Lab → Early access), with the
 * reasons in `missing`.
 *
 * Pure data + pure functions: no DOM, no network. Loaded by the browser
 * (window.BitClawSolutions) and evaluated by local-test/flows-solutions-
 * catalog-test.mjs, which is the gate that keeps this file honest.
 */
(function (root) {
  'use strict';

  // Payment rail → the contract spend that moves the money on that rail
  // (infra/lib/wf-step-kinds.mjs "Money — one authoring kind, five rails").
  const RAIL_SPEND = {
    escrow2:   'workflowescrowv2.paystep',
    vault:     'policyvault.withdraw',
    escrow:    'workflowescrow.payout',
    vesting:   'vestinglock.release',
    streaming: 'streamingpayment.withdraw',
  };
  // Rails where the money comes straight from the owner's own wallet: no
  // contract spend to prove, but nothing goes out unless the owner (or their
  // Policy, while their tab is open) sends it.
  const OWNER_RAILS = ['wallet', 'split'];
  // Spends the production workflow-runner executes by itself. Source of truth
  // is the box, not this line: `curl -s https://api.1bitclaw.com/workflow-runner/health
  // | jq .capabilitiesV2.payments.rails` → ["escrow2","vault"] on 2026-12-10.
  // A plain wallet payment pauses there with "Send it manually" (WF_PAYOUT_WIF
  // stays unset by the owner's decision of 2026-08-11). F2 template spends run
  // through the runner's own allowlist (`jq .f2Exec.allowlist`); only the ones
  // a solution here relies on are listed.
  const UNATTENDED_SPENDS = ['workflowescrowv2.paystep', 'policyvault.withdraw', 'f2-linear_vesting.claim', 'f2-payment_splitter.distribute'];

  /* Every entry says, in plain words:
   *   trust.money    — where the money sits;
   *   trust.decides  — who decides where it goes;
   *   trust.runner   — what 1BitClaw's service (the flow runner) does, and
   *                    what it cannot do;
   *   fallback       — what happens to the money if the service stops: the
   *                    contract spend that gets it back without the service,
   *                    and whether that spend has run with real money. Shown
   *                    with its proof; it does NOT decide ready/early — it is
   *                    not a step of the flow, it is the way out of it;
   *   starts         — who sets it up and who just receives a link;
   *   walletNote     — who needs a wallet of their own.
   */
  const SOLUTIONS = [
    /* ── Wave 1: built on what already runs ─────────────────────────────── */
    {
      id: 'safe-deal', icon: '🛡', wave: 1,
      title: 'Safe deal',
      oneLiner: 'Buy something and pay only after you receive it. The seller sees the money is locked; a dispute goes to an arbiter you both chose.',
      roles: ['Buyer', 'Seller', 'Arbiter'],
      templates: ['tpl_safe_deal'], sheet: 'safedeal', unattended: true,
      spends: [], blockers: [],
      starts: 'The buyer sets it up and locks the price. The seller and the arbiter get a link.',
      walletNote: 'The seller and the arbiter can be invited by link if they have no wallet — one is made in their browser. The price is locked once their addresses are in.',
      trust: {
        money: 'The price sits in a contract that can only pay the seller or refund the buyer — never both, never anyone else.',
        decides: 'The buyer confirms delivery. If they open a dispute, the arbiter rules. When someone stays silent, the deadlines decide.',
        runner: 'Keeps the deadlines, asks each side in turn, and makes the one payment the answers lead to. Its key can only pay the seller or refund the buyer, once — nobody else. The contract cannot see the answers, so you trust the service to follow them.',
      },
      fallback: { spend: 'workflowescrowv2.refund', text: 'If the service stops before the deal ends, the money waits in the escrow until the refund date; then the buyer takes it back.' },
    },
    {
      id: 'direct-deal', icon: '🤝', wave: 1,
      title: 'Direct deal',
      oneLiner: 'A deal with no service in the middle: the price sits in a contract that only the buyer, the seller and an arbiter can move.',
      roles: ['Buyer', 'Seller', 'Arbiter'],
      // tpl_direct_deal + its sheet: solutions-templates.js (plan §6.1). The
      // flow only sends messages; the parties move the money themselves.
      templates: ['tpl_direct_deal'], sheet: 'directdeal', unattended: false,
      spends: ['f2-arbiter_escrow.release', 'f2-arbiter_escrow.refund', 'f2-arbiter_escrow.reclaim'], blockers: [],
      starts: 'The buyer sets it up and locks the price. The seller and the arbiter get a link to the contract.',
      walletNote: 'Everyone needs their own wallet: the money moves only when one of them signs.',
      trust: {
        money: 'The price sits in a contract with three keys. The buyer or the arbiter can pay the seller; the seller or the arbiter can refund the buyer.',
        decides: 'The buyer releases the money when they have what they paid for. If the two disagree, the arbiter decides. After the date, anyone can return it to the buyer.',
        runner: 'Only sends the messages and the reminder. It holds no key and cannot move the money.',
      },
      fallback: { spend: 'f2-arbiter_escrow.reclaim', text: 'Nothing depends on the service: after the date, anyone can return the money to the buyer from the contract page.' },
    },
    {
      id: 'treasury', icon: '🏛', wave: 1,
      title: 'Community treasury',
      oneLiner: 'A shared fund for a club, a house or a team: members vote, and the fund pays only what was approved.',
      roles: ['Members'],
      templates: ['tpl_community_treasury'], sheet: 'treasury', unattended: true,
      spends: [], blockers: [],
      starts: 'One member sets it up and puts the money in. The others get each proposal to vote on.',
      walletNote: 'Each member needs a wallet to vote.',
      trust: {
        money: 'The money sits in a vault contract that pays only addresses on its list, and never more than its limits.',
        decides: 'Members vote. A payment goes out only after enough of them approve.',
        runner: 'Collects the votes and makes the approved payment. The vault refuses anyone not on its list and anything over its limits, even from the service. It cannot see the vote: within those limits you trust the service to pay only what was approved.',
      },
      fallback: { spend: 'policyvault.refund', text: 'If the service stops, nobody can pay from the vault; after the date set when it was created, whoever funded it takes back what is left.' },
    },
    {
      id: 'split', icon: '🍰', wave: 1,
      title: 'Split a payment',
      oneLiner: 'Pay several people at once in fixed shares — a gig fee, a prize, a shared bill. The money is locked now and paid out by the date.',
      roles: ['Payer', 'Recipients'],
      // tpl_pay_split + its sheet: solutions-templates.js (plan §6.2).
      templates: ['tpl_pay_split'], sheet: 'paysplit', unattended: true,
      spends: [], blockers: [],
      starts: 'The one paying sets it up and locks the money. Each recipient is told their share.',
      walletNote: 'Recipients only need an address to be paid to.',
      trust: {
        money: 'The money sits in a contract that can only pay out the shares you set — all of them at once, exactly.',
        decides: 'The shares, fixed when the money is locked. Nobody can change them, you included. The date is only when the service pays it out: anyone can trigger the payout earlier.',
        runner: 'Presses "pay out" on the date and pays the network fee. The contract decides who gets how much.',
      },
      fallback: { spend: 'f2-payment_splitter.distribute', text: 'Any recipient can pay it out from the contract page at any time; the contract pays every share exactly.' },
    },
    {
      id: 'commitment', icon: '🎯', wave: 1,
      title: 'Commitment',
      oneLiner: 'Put money behind a promise to yourself. Keep it and the stake comes back; miss it and it goes to a cause you chose.',
      roles: ['You', 'Referee'],
      templates: ['tpl_commitment'], sheet: 'commitment', unattended: true,
      spends: [], blockers: [],
      starts: 'You set it up and lock your stake. The referee gets a link.',
      walletNote: 'The referee can be invited by link if they have no wallet — one is made in their browser.',
      trust: {
        money: 'Your stake sits in a contract that can only return it to you or pay the cause you named.',
        decides: 'The referee you chose says whether you kept your promise. No answer by the deadline counts as missed.',
        runner: 'Asks the referee, keeps the deadline, and makes the one payment the answer leads to. Its key can only return the stake to you or pay the cause you named, once. The contract cannot see the answer, so you trust the service to follow it.',
      },
      fallback: { spend: 'workflowescrowv2.refund', text: 'If the service stops, the stake waits in the escrow until the refund date; then you take it back.' },
    },
    {
      id: 'bounty', icon: '🏅', wave: 1,
      title: 'Bounty',
      oneLiner: 'Post a task with a prize, collect entries, let judges pick a winner, pay them.',
      roles: ['You', 'Judges', 'Entrants'],
      templates: ['tpl_bounty_grant'], sheet: 'bounty', unattended: false,
      spends: [], blockers: [],
      starts: 'You set it up and pay the prize. Judges get a link; anyone can enter from the published task.',
      walletNote: 'Judges and entrants need a wallet.',
      trust: {
        money: 'The prize stays in your wallet until the judges have chosen. You pay it; the flow fills in who and how much.',
        decides: 'The judges you name: one names the winner, enough of them confirm. Only an address that really entered can be paid.',
        runner: 'Keeps the entry window, asks the judges, checks the winner really entered, and puts the payment in your Outbox. It never holds the prize.',
      },
    },
    {
      id: 'sign', icon: '✍️', wave: 1,
      title: 'Document signing',
      oneLiner: 'The people you name sign in order, and anyone can check the signatures later.',
      roles: ['Signers'],
      templates: ['tpl_agreement_mofn_escalate'], sheet: 'document', unattended: false,
      spends: [], blockers: [],
      starts: 'You set it up. Each signer gets a link.',
      walletNote: 'Each signer needs a wallet: the signature is made with it.',
      trust: {
        money: 'No money moves.',
        decides: 'The signers. If someone runs out of time, the flow escalates instead of hanging.',
        runner: 'Sends the requests and reminders and records who signed. It cannot sign for anyone.',
      },
    },
    {
      id: 'company-decision', icon: '🗳', wave: 1,
      title: 'Company decision',
      oneLiner: 'Shareholders vote by the size of their stake, and the treasury pays out what the vote approved.',
      roles: ['Shareholders'],
      // The sheet lives in solutions-templates.js (plan §6.4); it matches the
      // template by id (tpl_company_decision contains "company_decision").
      templates: ['tpl_company_decision'], sheet: 'company_decision', unattended: true,
      spends: [], blockers: [],
      starts: 'One shareholder sets it up and funds the treasury. Any shareholder can then propose a payment.',
      walletNote: 'Shareholders need a wallet: a vote counts the shares in it.',
      trust: {
        money: 'The treasury is a vault contract: it pays only listed addresses and never more than its limits.',
        decides: 'Shareholders, weighted by their stake.',
        runner: 'Counts the weighted votes and makes the approved payment. The vault refuses anyone not on its list and anything over its limits, even from the service. It cannot see the vote: within those limits you trust the service to pay only what was approved.',
      },
      fallback: { spend: 'policyvault.refund', text: 'If the service stops, nobody can pay from the vault; after the date set when it was created, whoever funded it takes back what is left.' },
    },
    {
      id: 'schedule', icon: '⏳', wave: 1,
      title: 'Payments on a schedule',
      oneLiner: 'The same amount to the same person on a schedule — salary, rent, a vesting grant — locked up front so they know it will come.',
      roles: ['You', 'Recipient'],
      // tpl_schedule_vesting + its sheet: solutions-templates.js (plan §6.3) —
      // the payments now come out of the F2 linear_vesting the runner claims by
      // itself, not from the owner's wallet.
      templates: ['tpl_schedule_vesting'], sheet: 'schedvest', unattended: true,
      spends: [], blockers: [],
      starts: 'The one paying sets it up and locks the whole amount. The payee is told the dates.',
      walletNote: 'The payee only needs an address to be paid to.',
      trust: {
        money: 'The whole amount sits in a contract that can only pay the payee. It unlocks one payment more by each date. You cannot take it back.',
        decides: 'The dates, fixed when the money is locked.',
        runner: 'On each date, collects what has unlocked and pays it to the payee, paying the network fee. It cannot send the money anywhere else.',
      },
      fallback: { spend: 'f2-linear_vesting.claim', text: 'The payee can collect what has unlocked from the contract page at any time.' },
    },

    /* ── Wave 2: early access until they pass the rule ──────────────────── */
    {
      id: 'inheritance', icon: '🗝', wave: 2,
      title: 'Inheritance',
      oneLiner: 'Your coins stay yours. If you stop renewing, your heir can claim them after the date you set.',
      roles: ['You', 'Heir'],
      // tpl_inheritance + its sheet live in solutions-templates.js (plan §5.1).
      // The flow moves no money; the coins sit in the F2 recovery_wallet the
      // sheet deploys, so its two spends are declared here.
      templates: ['tpl_inheritance'], sheet: 'inheritance', unattended: false,
      spends: ['f2-recovery_wallet.spend', 'f2-recovery_wallet.recover'], blockers: [],
      path: 'Both spends are proven on mainnet, with a block height as the date — the setup sheet turns days into blocks for that reason.',
      starts: 'You set it up and lock the coins. Your heir is told.',
      walletNote: 'Your heir needs their own wallet to claim — make sure they keep it.',
      trust: {
        money: 'The coins sit in a contract only you can spend. After the date you set, your heir’s key can spend them too.',
        decides: 'Time. Renew before the date and nothing changes.',
        runner: 'Sends the messages to your heir and the reminder to you. It holds no key and never touches the coins.',
      },
      fallback: { spend: 'f2-recovery_wallet.recover', text: 'Nothing depends on the service: after the date, your heir claims from the contract page with their own wallet.' },
    },
    {
      id: 'agent-budget', icon: '🤖', wave: 2,
      title: 'Agent budget',
      oneLiner: 'Give an AI agent money to spend that it cannot overspend — listed shops only, per-payment and per-month limits.',
      roles: ['You', 'Agent'],
      templates: [], sheet: null, unattended: true,
      spends: ['policyvault.withdraw'],
      // flows-growth-directions-2026-12-10.md §6; plan §5.2.
      blockers: ['An agent cannot pay inside a flow step yet.'],
      path: 'Letting an agent pay from the vault inside a flow, then a short setup form.',
      trust: {
        money: 'The agent spends from a vault contract: only listed recipients, never past the per-payment and per-period limits.',
        decides: 'The agent chooses what to buy; the vault decides how much it may spend.',
        runner: 'Runs the agent’s payments through the vault. The vault refuses anything off its list or over its limits.',
      },
    },
    {
      id: 'company-setup', icon: '🏢', wave: 2,
      title: 'Company setup',
      oneLiner: 'Founders’ shares, vesting, a treasury and a charter, set up in one go.',
      roles: ['Founders'],
      templates: ['tpl_company_founders'], sheet: null, unattended: false,
      spends: ['vestinglock.release'], blockers: [],
      // K11 proof-context; plan §5.3.
      path: 'A vesting payout that has run with real money, and a short setup form.',
      trust: {
        money: 'Founder shares unlock through vesting contracts; the treasury follows its own limits.',
        decides: 'The founders, by the rules in the charter.',
        runner: 'Keeps the vesting dates and the charter’s steps.',
      },
    },
    {
      id: 'parametric', icon: '🌦', wave: 2,
      title: 'Payout on an event',
      oneLiner: 'Insurance-style cover that pays by itself when a flight is late or the weather turns — no claim to file.',
      roles: ['Pool owner', 'Members', 'Data providers'],
      templates: [], sheet: null, unattended: true,
      spends: ['oraclequorumvault.release'],
      // contracts-9plus-hardening-roadmap, program E; plan §5.4.
      blockers: ['Independent data providers with a stake are not set up yet.'],
      path: 'Independent data providers first, then the flow and its setup form.',
      trust: {
        money: 'The pool is a contract that pays only when two of three independent data providers sign the event.',
        decides: 'The data providers. Nobody files a claim.',
        runner: 'Brings the providers’ signatures to the contract. It cannot sign an event itself.',
      },
    },
    {
      id: 'harberger', icon: '🏷', wave: 2,
      title: 'Self-priced slots',
      oneLiner: 'Scarce names or slots where the owner sets the price, pays a small fee on it, and anyone can buy at that price.',
      roles: ['Owner', 'Anyone'],
      templates: [], sheet: null, unattended: false,
      spends: ['harbergerasset.buyout', 'harbergerasset.paytax', 'harbergerasset.seize'], blockers: [],
      path: 'A ready-made flow and a short setup form.',   // plan §5.5
      trust: {
        money: 'The owner names a price and pays a small fee on it; anyone can buy the slot at that price.',
        decides: 'The price the owner named.',
        runner: 'Nothing: every move is made by the owner or the buyer.',
      },
    },
    {
      id: 'staked-review', icon: '⚖️', wave: 2,
      title: 'Reviews with a deposit',
      oneLiner: 'A review or a recommendation backed by money: a false one loses its deposit.',
      roles: ['Reviewer', 'Challenger', 'Arbiter'],
      templates: [], sheet: null, unattended: false,
      spends: ['stakedattestation.slash', 'stakedattestation.retract'], blockers: [],
      path: 'A ready-made flow and a short setup form.',   // plan §5.5
      trust: {
        money: 'The reviewer puts up a deposit. If a challenge succeeds, the deposit is lost.',
        decides: 'The arbiter named in the review rules on a challenge.',
        runner: 'Nothing: the reviewer, the challenger and the arbiter act themselves.',
      },
    },
  ];

  function _spec(node) {
    const s = node && node.actionSpec;
    if (!s) return null;
    if (typeof s === 'string') { try { return JSON.parse(s); } catch (e) { return null; } }
    return s;
  }

  /** Every way money leaves something in this template: a rail or a contract call. */
  function templateMoney(tpl) {
    const out = [];
    for (const n of (tpl && tpl.nodes) || []) {
      const s = _spec(n);
      if (!s) continue;
      if (s.kind === 'payment') out.push({ rail: String(s.rail || 'wallet'), node: n.ref || n.id || '' });
      else if (s.kind === 'payment_split') out.push({ rail: 'split', node: n.ref || n.id || '' });
      else if (s.kind === 'escrow') out.push({ rail: 'cltv', node: n.ref || n.id || '' });
      // Crowdfund steps move pledged money; there is no proven rail for them
      // yet, so they surface as an unknown rail instead of "no money".
      else if (/^cf_(pledge|release|refund)$/.test(String(s.kind))) out.push({ rail: 'crowdfund', node: n.ref || n.id || '' });
      // An F2 template contract is named by its template, not by its
      // per-instance contract name (which is empty before the lock).
      else if (s.kind === 'contract_call' && s.f2Template && s.f2Template.key && (s.method || s.methodName)) {
        out.push({ spend: ('f2-' + String(s.f2Template.key) + '.' + String(s.method || s.methodName)).toLowerCase(), node: n.ref || n.id || '' });
      }
      else if (s.kind === 'contract_call' && s.contractName && (s.method || s.methodName)) {
        out.push({ spend: (String(s.contractName) + '.' + String(s.method || s.methodName)).toLowerCase(), node: n.ref || n.id || '' });
      }
    }
    return out;
  }

  /** Is this spend proven on mainnet? */
  function spendProof(key, env) {
    const k = String(key || '');
    if (k.indexOf('f2-') === 0) {
      const dot = k.indexOf('.');
      const tpl = k.slice(3, dot), method = k.slice(dot + 1);
      const txids = (((env && env.f2proven && env.f2proven.templates) || {})[tpl] || {})[method];
      return Array.isArray(txids) && txids.length ? { ok: true, tier: 'verified', txid: txids[0] } : { ok: false, tier: 'unproven' };
    }
    const e = ((env && env.readiness && env.readiness.execKeys) || {})[k];
    if (!e) return { ok: false, tier: 'unknown' };
    // A proof is a transaction someone can open. Fifteen legacy "verified" rows
    // carry spendTxids: [true] (claimed, never recorded); they do not count —
    // the same rule contracts.js applies to its "Ready on mainnet" list.
    const t0 = e.evidence && Array.isArray(e.evidence.spendTxids) ? e.evidence.spendTxids[0] : null;
    const txid = typeof t0 === 'string' && /^[0-9a-f]{64}$/i.test(t0) ? t0.toLowerCase() : null;
    return { ok: e.tier === 'verified' && !!txid, tier: e.tier, txid: txid };
  }

  /**
   * @param {object} sol   an entry of SOLUTIONS
   * @param {object} env   { templates: Template[], readiness, f2proven, sheets?: string[] }
   *                       `sheets` is optional: the gate passes mindmap.js's
   *                       SETUP_SHEETS keys; the browser leaves it out.
   * @returns {{status:'ready'|'early', missing:{code:string,detail:string}[], proofs:{key:string,tier:string,ok:boolean,txid:?string}[],
   *           fallback: ?{spend:string,text:string,ok:boolean,tier:string,txid:?string}}}
   *   `proofs`, not `spends`: list() merges this over the entry, and the
   *   entry's own `spends` (the declared keys) must survive that merge.
   */
  function solutionStatus(sol, env) {
    const missing = [];
    const byId = {};
    for (const t of (env && env.templates) || []) byId[t.id] = t;

    if (!sol.templates || !sol.templates.length) missing.push({ code: 'template', detail: 'no flow template yet' });
    const keys = [];
    for (const id of sol.templates || []) {
      const tpl = byId[id];
      if (!tpl) { missing.push({ code: 'template', detail: 'template ' + id + ' not found' }); continue; }
      for (const m of templateMoney(tpl)) {
        if (m.spend) { keys.push(m.spend); continue; }
        if (RAIL_SPEND[m.rail]) { keys.push(RAIL_SPEND[m.rail]); continue; }
        if (OWNER_RAILS.indexOf(m.rail) >= 0) {
          if (sol.unattended) missing.push({ code: 'attended', detail: id + ' pays from the owner’s wallet (rail ' + m.rail + ', step ' + m.node + '), but the solution promises payments without the owner' });
          continue;
        }
        missing.push({ code: 'rail', detail: id + ': unknown rail ' + m.rail + ' (step ' + m.node + ')' });
      }
    }
    for (const k of sol.spends || []) keys.push(k);

    if (!sol.sheet) missing.push({ code: 'sheet', detail: 'no setup sheet yet' });
    else if (env && Array.isArray(env.sheets) && env.sheets.indexOf(sol.sheet) < 0) missing.push({ code: 'sheet', detail: 'setup sheet ' + sol.sheet + ' not found' });

    const proofs = [];
    const seen = {};
    for (const k of keys) {
      if (seen[k]) continue;
      seen[k] = 1;
      const p = spendProof(k, env);
      proofs.push({ key: k, tier: p.tier, ok: p.ok, txid: p.txid || null });
      if (!p.ok) missing.push({ code: p.tier === 'unknown' ? 'unknown-spend' : 'unproven', detail: k + (p.tier === 'verified' ? ' is marked verified, but no mainnet transaction is recorded' : ' is ' + p.tier + ', not proven on mainnet') });
      if (sol.unattended && UNATTENDED_SPENDS.indexOf(k) < 0) {
        missing.push({ code: 'attended', detail: k + ' is not executed by the runner on its own' });
      }
    }

    for (const b of sol.blockers || []) missing.push({ code: 'blocker', detail: String(b) });
    if (!sol.trust || !sol.trust.money || !sol.trust.decides || !sol.trust.runner) missing.push({ code: 'trust', detail: 'who holds the money / who decides / what the service does is not written down' });

    // The way out if the service stops — reported with its proof, never gating.
    let fallback = null;
    if (sol.fallback && sol.fallback.spend) {
      const p = spendProof(sol.fallback.spend, env);
      fallback = { spend: sol.fallback.spend, text: sol.fallback.text, ok: p.ok, tier: p.tier, txid: p.txid || null };
    }

    return { status: missing.length ? 'early' : 'ready', missing: missing, proofs: proofs, fallback: fallback };
  }

  /** All solutions with their computed status, in catalogue order. */
  function list(env) {
    return SOLUTIONS.map(function (s) { return Object.assign({}, s, solutionStatus(s, env)); });
  }

  // What is missing, in the words a person reads — shared by the /solutions
  // page and the copilot's list_solutions, so both say the same sentence. One
  // line per distinct reason; the exact details stay attached to it.
  const MISSING_TEXT = {
    template: 'There is no ready-made flow for it yet.',
    sheet: 'It has no short setup form yet.',
    unproven: 'A contract step in it has not yet run with real money.',
    'unknown-spend': 'A contract step in it is not in the catalogue.',
    attended: 'It promises to pay without you, but today each payment still waits for your approval.',
  };
  function missingPlain(sol) {
    const seen = new Map();
    for (const m of (sol && sol.missing) || []) {
      const text = MISSING_TEXT[m.code] || m.detail;
      if (!seen.has(text)) seen.set(text, []);
      seen.get(text).push(m.detail);
    }
    return Array.from(seen, function (e) { return { text: e[0], details: e[1] }; });
  }

  const API = {
    SOLUTIONS: SOLUTIONS,
    MISSING_TEXT: MISSING_TEXT,
    missingPlain: missingPlain,
    RAIL_SPEND: RAIL_SPEND,
    OWNER_RAILS: OWNER_RAILS,
    UNATTENDED_SPENDS: UNATTENDED_SPENDS,
    templateMoney: templateMoney,
    spendProof: spendProof,
    solutionStatus: solutionStatus,
    list: list,
  };
  if (root) root.BitClawSolutions = API;
  if (typeof module === 'object' && module && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
