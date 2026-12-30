/**
 * MindMap Workflow Templates — seed catalogue for the "＋ From Template" gallery.
 * Source of truth for descriptions: docs/mindmap-workflow-templates.md.
 *
 * CDN-static (like contract-workflow.js) — lazy-loaded by mindmap.js
 * _ensureTemplates() when the gallery opens. Not part of the ML manifest;
 * chain-only boots degrade gracefully ("templates unavailable offline").
 *
 * Seed format (instantiated by mindmap.js _instantiateTemplate):
 *   { id, icon, title, desc, category,
 *     placeholders: [{ token:'<ADDR:seller>', label:'Seller (address)' }],
 *     nodes: [{ ref:'n1', type, title, note?, parentRef?, actionSpec? (object!) }],
 *     links: [{ fromRef, toRef, kind }] }
 *
 * - `ref` is template-local; instantiation mints fresh node ids and rewrites
 *   parentRef/links/nodeRef-bearing actionSpec fields.
 * - actionSpec is a plain object here; instantiation JSON.stringify()s it.
 * - `<ADDR:x>` tokens may appear in any actionSpec string value; the gallery
 *   prompts once per distinct token (skippable — left as-is to fill later).
 *
 * This file has a HARD 80 KB cap (local-test/flows-performance-test.mjs), so
 * long historical notes live in docs/reviews/flows-mindmap-comment-archive-2026-09-20.md
 * ("templates archive §N" below), the same convention mindmap.js already uses.
 * The 2026-07-14 English-translation + adaptation pass, and the three
 * pre-existing engine defects it surfaced, are templates archive §T1.
 */(function () {
  'use strict';

  const T = [];
  // A full depends_on chain n2→n1 … nK→n(K-1): most seeds need one, because _topoSort front-loads any node with no link (templates archive §T16).
  const _chain = (k) => Array.from({ length: k - 1 }, (_, i) => ({ fromRef: 'n' + (i + 2), toRef: 'n' + (i + 1), kind: 'depends_on' }));

  /* ── 1. Work order: publish → bid → accept → payout ────────────────────── */
  T.push({
    id: 'tpl_task_bid_payout', icon: '📋', category: 'Work',
    title: 'Work order (bid → payout)',
    desc: 'Publish a task, wait for a bid, accept the result, and pay the winner automatically — their address and bid amount are pulled straight from the response ({{ctx.winnerAddr}}, {{ctx.bidSats}}). Running this headless also tracks a live bid count.',
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'task', title: 'Publish task', note: 'Describe the work and budget (sats) in Action.',
        actionSpec: { kind: 'tk', cat: 'TASK', sats: 0, ttl: 86400 } },
      { ref: 'n2', type: 'workflow', title: 'Wait for a bid', parentRef: 'n1',
        actionSpec: { kind: 'wait', waitFor: { recordType: 'TR', address: '#tk_{{prev.txid12}}', description: 'First bid on the task' }, timeout: 0,
          extract: [
            { key: 'winnerAddr', from: 'rec', idx: 3 }, { key: 'bidSats', from: 'rec', idx: 4 },
            // recAll aggregate (headless-only for now — resolves to '' in a
            // browser bundle, harmless): how many bids have landed so far.
            { key: 'bidCount', from: 'recAll', address: '#tk_{{prev.txid12}}', recordType: 'TR', agg: 'count' },
          ] } },
      { ref: 'n3', type: 'task', title: 'Accept result', parentRef: 'n2',
        actionSpec: { kind: 'tc2', taskTxid: '', action: 'accept', note: 'Work accepted' } },
      { ref: 'n4', type: 'workflow', title: 'Pay the winner', parentRef: 'n3',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '{{ctx.winnerAddr}}', sats: '{{ctx.bidSats}}' } },
    ],
    links: [
      // ⚠️ _topoSort (mindmap.js) runs Kahn's algorithm: nodes with NO link start in the initial ready-queue (in declaration order) and get compiled BEFORE any node that has to wait on an edge to clear (templates archive §T16)
      { fromRef: 'n2', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n2', kind: 'depends_on' },
      { fromRef: 'n4', toRef: 'n3', kind: 'depends_on' },
    ],
  });

  /* ── 2. Document approval 2-of-3 ────────────────────────────────────────── */
  T.push({
    id: 'tpl_doc_2of3', icon: '✍️', category: 'Documents',
    title: 'Document approval (2 of 3)',
    desc: 'The document is signed cryptographically; the process advances once 2 out of 3 permitted addresses have a valid signature. A forged signature never counts.',
    placeholders: [
      { token: '<ADDR:signer1>', label: 'Signer 1 (address)' },
      { token: '<ADDR:signer2>', label: 'Signer 2 (address)' },
      { token: '<ADDR:signer3>', label: 'Signer 3 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'document', title: 'Contract', note: 'Paste the contract text here (or attach a file), then ✍️ Signatures → derive hash.' },
      { ref: 'n2', type: 'workflow', title: 'Wait for 2 of 3 signatures', parentRef: 'n1',
        actionSpec: { kind: 'wait', verify: 'docsig', minSigs: 2, signers: '<ADDR:signer1>,<ADDR:signer2>,<ADDR:signer3>',
          waitFor: { recordType: 'DOCSIG', address: '', docHash: '', description: 'Signatures on the contract' }, timeout: 0 } },
      { ref: 'n3', type: 'group', title: 'Notify it took effect', parentRef: 'n2',
        actionSpec: { kind: 'notify', members: ['<ADDR:signer1>', '<ADDR:signer2>', '<ADDR:signer3>'], body: 'The document has been approved — signatures collected.' } },
    ],
    // ⚠️ n3 had no link, so it front-loaded into _topoSort's initial ready
    // queue and compiled BEFORE n2 ("Notify it took effect" fired before
    // signatures were even collected). See tpl_task_bid_payout's comment.
    links: [{ fromRef: 'n2', toRef: 'n1', kind: 'depends_on' }, { fromRef: 'n3', toRef: 'n2', kind: 'depends_on' }],
  });

  /* ── 3. Approval ladder (request → 2 managers → payout) ────────────────── */
  T.push({
    id: 'tpl_approval_ladder', icon: '✅', category: 'Approvals',
    title: 'Approval ladder (request → 2 managers → payout)',
    desc: 'The requester fills in a form (amount/purpose); small amounts skip straight to payment (🔀 headless-only auto-routing), larger ones go through the team lead and then finance, each signing off from their own device (a card lands in their Inbox).',
    placeholders: [
      { token: '<ADDR:lead>', label: 'Team lead (address)' },
      { token: '<ADDR:cfo>', label: 'Finance (address)' },
      { token: '<ADDR:payee>', label: 'Payee (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Request (form)',
        actionSpec: { kind: 'form_input', actor: { kind: 'me' },
          fields: [{ key: 'amount', label: 'Amount (sats)', type: 'number' }, { key: 'purpose', label: 'Purpose', type: 'text' }],
          extract: [{ key: 'amount', from: 'recjson_b64', field: 7, path: 'amount' }, { key: 'purpose', from: 'recjson_b64', field: 7, path: 'purpose' }] } },
      // v2 plan Дополнение 3 D1 — headless-only routing: small requests skip BOTH approvals; anything else falls through to the team lead as before. W5.4 (round-4 plan) (templates archive §T6)
      { ref: 'nb', type: 'workflow', title: 'Route by amount', parentRef: 'n1',
        actionSpec: { kind: 'branch', mode: 'conditions',
          dmnTable: { inputs: ['amount'], rows: [{ cells: [{ op: '<', value: 1000 }], goto: 'Payout' }], elseGoto: 'Team lead sign-off' },
          cases: [{ when: { type: 'computed', expr: 'amount', op: '<', value: 1000 }, goto: 'Payout' }], else: 'Team lead sign-off' } },
      { ref: 'n2', type: 'workflow', title: 'Team lead sign-off', parentRef: 'nb',
        actionSpec: { kind: 'approval', actor: { kind: 'addr', addr: '<ADDR:lead>' }, note: 'Expense sign-off' } },
      { ref: 'n3', type: 'workflow', title: 'Finance sign-off', parentRef: 'n2',
        actionSpec: { kind: 'approval', actor: { kind: 'addr', addr: '<ADDR:cfo>' }, note: 'Final sign-off' } },
      { ref: 'n4', type: 'workflow', title: 'Payout', parentRef: 'n3',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:payee>', sats: '{{ctx.amount}}' } },
    ],
    links: [],
  });

  /* ── 4. Crowdfunding with milestones and voting ─────────────────────────── */
  T.push({
    id: 'tpl_crowdfund_milestones', icon: '💰', category: 'DeFi',
    title: 'Crowdfunding with milestones and voting',
    desc: 'A campaign with a goal and deadline; the first tranche is released once backers vote for it. The campaign\'s DeFi tab shows live progress and the deadline.',
    placeholders: [{ token: '<ADDR:creator>', label: 'Tranche recipient (address)' }],
    nodes: [
      { ref: 'n1', type: 'crowdfund', title: 'Campaign', note: 'Goal and deadline are set in Action (goalSats/deadline).',
        // engine:'records' on purpose. CrowdfundStateful has donate/collect/ refund and NO concept of a milestone or a tranche (templates archive §T17)
        actionSpec: { kind: 'cf_create', engine: 'records', goalSats: 5000, deadline: 0, desc: 'Describe the fundraising goal' } },
      // cfLinkRef/msLinkRef (Дополнение 3, 2026-07-14) — resolved by
      // mindmap.js's _instantiateTemplate into a real cfId/msId the moment the
      // campaign/milestone nodes exist; no manual copy-paste needed.
      { ref: 'n2', type: 'milestone', title: 'Milestone 1', parentRef: 'n1',
        actionSpec: { kind: 'cf_milestone', cfLinkRef: 'n1', title: 'Milestone 1', required_pct: 60 } },
      { ref: 'n3', type: 'milestone', title: 'Vote on the tranche', parentRef: 'n2',
        actionSpec: { kind: 'cf_vote', msLinkRef: 'n2', vote: 'yes' } },
      { ref: 'n4', type: 'milestone', title: 'Release the tranche', parentRef: 'n3',
        actionSpec: { kind: 'cf_release', msLinkRef: 'n2', toAddr: '<ADDR:creator>', sats: 0 } },
    ],
    links: [],
  });

  /* ── 5. Auction on an sCrypt contract ───────────────────────────────────── */
  T.push({
    id: 'tpl_auction', icon: '🔨', category: 'Contracts',
    title: 'Auction (sCrypt Auction)',
    desc: 'Bid against a live Auction contract instance (amount = current price from state + a step, filled in automatically), closes at a block height. Attach the instance in the contract node\'s ⛓ Contract tab.',
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'contract', title: 'Auction (instance)', note: 'Paste the instance txid in the ⛓ Contract tab.' },
      { ref: 'n2', type: 'workflow', title: 'Place a bid', parentRef: 'n1',
        actionSpec: { kind: 'contract_call', contractLinkRef: 'n1', contractName: 'Auction', methodName: 'bid',
          conditions: [{ type: 'chain_height', op: '<', value: 0 }],
          paramMapping: { bidder: { fromWallet: 'pkh' }, bid: { fromState: 'contractPrice', add: 100 } } } },
      { ref: 'n3', type: 'workflow', title: 'Wait for closing', parentRef: 'n2', note: 'Set untilTs (unix seconds) and/or untilHeight to the auction\'s real deadline before compiling.',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: 0, untilHeight: 0 } },
      { ref: 'n4', type: 'workflow', title: 'Close the auction', parentRef: 'n3',
        actionSpec: { kind: 'contract_call', contractLinkRef: 'n1', contractName: 'Auction', methodName: 'close',
          conditions: [{ type: 'chain_height', op: '>=', value: 0 }], paramMapping: { sig: { fromWallet: 'sig' } } } },
    ],
    // ⚠️ n3 ("Wait for closing") had no link, so it front-loaded ahead of n2
    // ("Place a bid") in _topoSort's ready queue — the auction would wait for
    // the deadline before ever placing a bid. See tpl_task_bid_payout's comment.
    links: [
      { fromRef: 'n2', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n2', kind: 'depends_on' },
      { fromRef: 'n4', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n4', toRef: 'n3', kind: 'depends_on' },
    ],
  });

  /* ── 6. Escrow deal (buyer ↔ seller) ────────────────────────────────────── */
  T.push({
    id: 'tpl_escrow', icon: '🤝', category: 'Deals', vertical: 'escrow',
    manualFields: [],
    title: 'Escrow deal (buyer ↔ seller)',
    desc: 'Coordination escrow: terms → seller agrees → payment into escrow → delivery confirmed → payout. High-value deals (🔀 headless-only) get an extra buyer re-confirmation step first. Compile with "1 conf between steps" checked.',
    placeholders: [
      { token: '<ADDR:seller>', label: 'Seller (address)' },
      { token: '<ADDR:escrow>', label: 'Escrow address' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Deal terms (form)',
        actionSpec: { kind: 'form_input', actor: { kind: 'me' },
          fields: [{ key: 'price', label: 'Price (sats)', type: 'number' }, { key: 'item', label: 'Item', type: 'text' }],
          extract: [{ key: 'price', from: 'recjson_b64', field: 7, path: 'price' }, { key: 'item', from: 'recjson_b64', field: 7, path: 'item' }] } },
      { ref: 'n2', type: 'workflow', title: 'Seller agrees', parentRef: 'n1',
        actionSpec: { kind: 'approval', actor: { kind: 'addr', addr: '<ADDR:seller>' }, note: 'Confirm the terms' } },
      // v2 plan Дополнение 3 D1 — small deals skip the extra re-confirmation
      // (jump straight to escrow funding); large ones go through it as usual.
      { ref: 'nb', type: 'workflow', title: 'Route by deal size', parentRef: 'n2',
        actionSpec: { kind: 'branch', mode: 'conditions', cases: [{ when: { type: 'computed', expr: 'price', op: '>=', value: 5000 }, goto: 'High-value re-confirmation' }], else: 'Payment into escrow' } },
      { ref: 'nx', type: 'workflow', title: 'High-value re-confirmation', parentRef: 'nb',
        actionSpec: { kind: 'approval', actor: { kind: 'me' }, note: 'Large deal — confirm the terms once more before funding escrow' } },
      { ref: 'n3', type: 'workflow', title: 'Payment into escrow', parentRef: 'nx',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:escrow>', sats: '{{ctx.price}}' } },
      { ref: 'n4', type: 'workflow', title: 'Item received', parentRef: 'n3',
        actionSpec: { kind: 'approval', actor: { kind: 'me' }, note: 'Confirming receipt' } },
      { ref: 'n5', type: 'workflow', title: 'Payout to seller', parentRef: 'n4',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:seller>', sats: '{{ctx.price}}' } },
    ],
    links: [],
  });

  /* ── 7. Team member onboarding ──────────────────────────────────────────── */
  T.push({
    id: 'tpl_onboarding', icon: '👥', category: 'Team',
    title: 'Team member onboarding',
    desc: 'The newcomer fills in a short profile, then gets access granted in bulk and the team is introduced to them. One group node compiles into N records.',
    placeholders: [
      { token: '<ADDR:newbie>', label: 'New member (address)' },
      { token: '<ADDR:team1>', label: 'Team member 1 (address)' },
      { token: '<ADDR:team2>', label: 'Team member 2 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Newcomer profile',
        actionSpec: { kind: 'form_input', actor: { kind: 'addr', addr: '<ADDR:newbie>' },
          fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'role', label: 'Role', type: 'text' }],
          extract: [{ key: 'name', from: 'recjson_b64', field: 7, path: 'name' }, { key: 'role', from: 'recjson_b64', field: 7, path: 'role' }] } },
      { ref: 'n2', type: 'group', title: 'Grant access', parentRef: 'n1',
        actionSpec: { kind: 'grant', granteeAddr: '', members: ['<ADDR:newbie>'], mode: 'read', expiryDays: 365 } },
      { ref: 'n3', type: 'group', title: 'Introduce to the team', parentRef: 'n2',
        actionSpec: { kind: 'notify', members: ['<ADDR:team1>', '<ADDR:team2>'], body: 'Please welcome our new team member — {{ctx.name}}.' } },
    ],
    links: [],
  });

  /* ── 8. Multisig spend (StatefulMultiSig) ───────────────────────────────── */
  T.push({
    id: 'tpl_multisig', icon: '🔐', category: 'Contracts',
    title: 'Multisig spend (StatefulMultiSig)',
    desc: 'A treasury spend requires signatures from the contract\'s participants. Signers and their roles are visible in the ⛓ Contract tab ("add to group" button). Attach the deployed instance first.',
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'contract', title: 'Treasury (StatefulMultiSig)', note: 'Paste the instance txid in the ⛓ Contract tab.' },
      { ref: 'n2', type: 'workflow', title: 'Signer A sign-off', parentRef: 'n1',
        actionSpec: { kind: 'contract_call', contractLinkRef: 'n1', contractName: 'StatefulMultiSig', methodName: 'sign',
          actor: { kind: 'contract_role', role: 'signer' },
          conditions: [{ type: 'tx_status', minConf: 0 }],
          paramMapping: { sig: { fromWallet: 'sig' }, pubKey: { fromWallet: 'pubkey' } } } },
      { ref: 'n3', type: 'workflow', title: 'Signer B sign-off', parentRef: 'n2',
        actionSpec: { kind: 'contract_call', contractLinkRef: 'n1', contractName: 'StatefulMultiSig', methodName: 'sign',
          actor: { kind: 'contract_role', role: 'signer' },
          conditions: [{ type: 'tx_status', minConf: 0 }],
          paramMapping: { sig: { fromWallet: 'sig' }, pubKey: { fromWallet: 'pubkey' } } } },
    ],
    links: [
      { fromRef: 'n2', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n1', kind: 'depends_on' },
    ],
  });

  // 9 was "Paid access to a document": removed 2026-12-24, buying access to a card is switched off (shell.js mindmap_cltv_purchase)

  /* ── 10. Sprint: work → group review → team payout ──────────────────────── */
  T.push({
    id: 'tpl_sprint_review', icon: '🏃', category: 'Team',
    title: 'Sprint: work → group review → payout',
    desc: 'Task, submission, quorum review (each reviewer gets a card in their Inbox; advances once 2 of 3 sign off), and a single multi-output payout to the developer and reviewers. Submission count is tracked live when this runs headless.',
    placeholders: [
      { token: '<ADDR:dev>', label: 'Developer (address)' },
      { token: '<ADDR:rev1>', label: 'Reviewer 1 (address)' },
      { token: '<ADDR:rev2>', label: 'Reviewer 2 (address)' },
      { token: '<ADDR:rev3>', label: 'Reviewer 3 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'task', title: 'Feature X',
        actionSpec: { kind: 'tk', cat: 'DEV', sats: 0, ttl: 604800 } },
      { ref: 'n2', type: 'workflow', title: 'Wait for submission', parentRef: 'n1',
        actionSpec: { kind: 'wait', waitFor: { recordType: 'TR', address: '#tk_{{prev.txid12}}', description: 'Work submission' }, timeout: 0,
          extract: [{ key: 'submissionCount', from: 'recAll', address: '#tk_{{prev.txid12}}', recordType: 'TR', agg: 'count' }] } },
      { ref: 'n3', type: 'workflow', title: 'Review (2 of 3)', parentRef: 'n2',
        actionSpec: { kind: 'approval', note: 'Code review',
          actor: { kind: 'group', quorum: { min: 2 }, group: { name: 'Reviewers', members: ['<ADDR:rev1>', '<ADDR:rev2>', '<ADDR:rev3>'] } } } },
      { ref: 'n4', type: 'workflow', title: 'Pay the team', parentRef: 'n3',
        actionSpec: { kind: 'payment', rail: 'split', outputs: [
          { toAddr: '<ADDR:dev>', sats: 700 },
          { toAddr: '<ADDR:rev1>', sats: 100 }, { toAddr: '<ADDR:rev2>', sats: 100 }, { toAddr: '<ADDR:rev3>', sats: 100 },
        ] } },
    ],
    // ⚠️ n3/n4 had no link, so both front-loaded ahead of n2 ("Wait for
    // submission") — review + payout would fire before any submission
    // arrived. See tpl_task_bid_payout's comment.
    links: _chain(4),
  });

  /* ── 11. Contract guard (headless auto-action) ──────────────────────────── */
  T.push({
    id: 'tpl_contract_guard', icon: '🛰', category: 'Contracts',
    title: 'Contract guard (auto-action)',
    desc: 'An overlay condition over a contract\'s state: once a state field crosses a threshold, a method fires automatically. Publish the SC|COND — it runs headless (keeper/relay), no open tab needed.',
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'contract', title: 'Watched contract', note: 'Paste the instance txid in the ⛓ Contract tab.' },
      { ref: 'n2', type: 'condition', title: 'Guard: total ≥ threshold', parentRef: 'n1',
        actionSpec: { kind: 'condition', engine: 'keeper',
          contracts: [], aggregation: 'AND', rearmSec: 0, gotoMet: '', gotoUnmet: '',
          triggerSpec: { kind: 'contract_call', contractName: '', method: 'collect', message: '' } } },
    ],
    links: [{ fromRef: 'n2', toRef: 'n1', kind: 'depends_on' }],
  });

  /* ── 12. Scheduled report ────────────────────────────────────────────────── */
  T.push({
    id: 'tpl_recurring_report', icon: '⏱', category: 'Team',
    title: 'Scheduled report',
    desc: 'Timer until the due time → a form with the report text → a content fingerprint (🔀 headless-only sha256, via 🧮 Transform) → broadcast to the team. Recompile the branch to repeat it, or publish it headless and re-add it to the runner on a schedule.',
    placeholders: [
      { token: '<ADDR:team1>', label: 'Recipient 1 (address)' },
      { token: '<ADDR:team2>', label: 'Recipient 2 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Wait until due', note: 'Set untilTs (unix seconds) and/or untilHeight to the real due date before compiling.',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: 0, untilHeight: 0 } },
      { ref: 'n2', type: 'workflow', title: 'Report text (form)', parentRef: 'n1',
        actionSpec: { kind: 'form_input', actor: { kind: 'me' },
          fields: [{ key: 'text', label: 'Report', type: 'text' }],
          extract: [{ key: 'text', from: 'recjson_b64', field: 7, path: 'text' }] } },
      // v2 plan Дополнение 3 D2 — a content fingerprint over the report text,
      // purely local compute (no TX), demonstrating the `hash` transform kind.
      { ref: 'nx', type: 'workflow', title: 'Fingerprint the report', parentRef: 'n2',
        actionSpec: { kind: 'transform', transforms: [{ key: 'reportHash', hash: 'sha256', of: 'text' }] } },
      { ref: 'n3', type: 'group', title: 'Broadcast to the team', parentRef: 'nx',
        actionSpec: { kind: 'notify', members: ['<ADDR:team1>', '<ADDR:team2>'], body: 'Report: {{ctx.text}} (fingerprint {{ctx.reportHash}})' } },
    ],
    links: [],
  });

  /* ── 13. Hiring: applications → shortlist → offer ───────────────────────── */
  T.push({
    id: 'tpl_hiring', icon: '🧲', category: 'Work',
    title: 'Hiring: applications → shortlist → offer',
    desc: 'Post the role, collect applications, manually shortlist a finalist through a form, then send them an offer — their address is pulled straight from the shortlist form ({{ctx.finalist}}). Applicant count is tracked live when this runs headless.',
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'task', title: 'Open role',
        actionSpec: { kind: 'tk', cat: 'TASK', sats: 0, ttl: 1209600 } },
      { ref: 'n2', type: 'workflow', title: 'Collect applications', parentRef: 'n1',
        actionSpec: { kind: 'wait', waitFor: { recordType: 'TR', address: '#tk_{{prev.txid12}}', description: 'Candidate applications' }, timeout: 1209600,
          extract: [{ key: 'applicantCount', from: 'recAll', address: '#tk_{{prev.txid12}}', recordType: 'TR', agg: 'count' }] } },
      { ref: 'n3', type: 'workflow', title: 'Shortlist (form)', parentRef: 'n2',
        actionSpec: { kind: 'form_input', actor: { kind: 'me' },
          fields: [{ key: 'finalist', label: 'Finalist address', type: 'text' }],
          extract: [{ key: 'finalist', from: 'recjson_b64', field: 7, path: 'finalist' }] } },
      // Not an 'approval' by the finalist: an actor's address must be a REAL value at COMPILE time (WF_ASSIGN is built up front), before ctx.finalist could possibly exist (templates archive §T18)
      { ref: 'n4', type: 'group', title: 'Send offer', parentRef: 'n3',
        actionSpec: { kind: 'notify', members: ['{{ctx.finalist}}'], body: 'Congratulations — you have been selected. Please reach out to accept the offer.' } },
    ],
    // ⚠️ n3/n4 had no link, so both front-loaded ahead of n2 ("Collect
    // applications") — the shortlist form + offer would fire before any
    // application arrived. See tpl_task_bid_payout's comment.
    links: _chain(4),
  });

  /* ── 14. DNS name sale ───────────────────────────────────────────────────── */
  T.push({
    id: 'tpl_dns_sale', icon: '🌐', category: 'Deals',
    title: 'DNS name sale',
    desc: 'Buyer confirms the terms → wait for their payment → transfer the name (a DN record via the DNS module) → confirm. Compile with "1 conf between steps".',
    placeholders: [
      { token: '<ADDR:buyer>', label: 'Buyer (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Buyer confirms the terms',
        actionSpec: { kind: 'approval', actor: { kind: 'addr', addr: '<ADDR:buyer>' }, note: 'Agrees to the price and name' } },
      { ref: 'n2', type: 'workflow', title: 'Wait for payment', parentRef: 'n1',
        actionSpec: { kind: 'wait', waitFor: { recordType: '', address: '', description: 'Buyer\'s payment to my address (fill in your own receiving address)' }, timeout: 0 } },
      { ref: 'n3', type: 'custom', title: 'Transfer the name', parentRef: 'n2', note: 'Exact DN format — docs/reference/opreturn-formats.md; or use the DNS module\'s sell/transfer flow instead.',
        actionSpec: { record: '' } },
    ],
    links: [],
  });

  /* ── 15. Group decision → execution ─────────────────────────────────────── */
  T.push({
    id: 'tpl_group_decision', icon: '🗳', category: 'Approvals',
    title: 'Group decision → execution',
    desc: 'A spending proposal (payee, amount, question) goes to a vote (quorum 3 of 5, each voter gets a card in their Inbox); once approved it executes as a payout, and the outcome is broadcast with the execution txid.',
    placeholders: [
      { token: '<ADDR:v1>', label: 'Voter 1' }, { token: '<ADDR:v2>', label: 'Voter 2' },
      { token: '<ADDR:v3>', label: 'Voter 3' }, { token: '<ADDR:v4>', label: 'Voter 4' },
      { token: '<ADDR:v5>', label: 'Voter 5' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Proposal (form)',
        actionSpec: { kind: 'form_input', actor: { kind: 'me' },
          fields: [{ key: 'question', label: 'Proposal', type: 'text' }, { key: 'payee', label: 'Payee (address)', type: 'text' }, { key: 'amount', label: 'Amount (sats)', type: 'number' }],
          extract: [
            { key: 'question', from: 'recjson_b64', field: 7, path: 'question' },
            { key: 'payee', from: 'recjson_b64', field: 7, path: 'payee' },
            { key: 'amount', from: 'recjson_b64', field: 7, path: 'amount' },
          ] } },
      { ref: 'n2', type: 'workflow', title: 'Vote (3 of 5)', parentRef: 'n1',
        actionSpec: { kind: 'approval', note: 'Vote on the submitted proposal',
          actor: { kind: 'group', quorum: { min: 3 }, group: { name: 'Council', members: ['<ADDR:v1>', '<ADDR:v2>', '<ADDR:v3>', '<ADDR:v4>', '<ADDR:v5>'] } } } },
      { ref: 'n3', type: 'workflow', title: 'Execute the decision', parentRef: 'n2',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '{{ctx.payee}}', sats: '{{ctx.amount}}' } },
      { ref: 'n4', type: 'group', title: 'Announce the outcome', parentRef: 'n3',
        actionSpec: { kind: 'notify', members: ['<ADDR:v1>', '<ADDR:v2>', '<ADDR:v3>', '<ADDR:v4>', '<ADDR:v5>'], body: 'Decision executed, TX: {{prev.txid}}' } },
    ],
    links: [],
  });

  /* ── 16. Hire deal with a deadline — mindmap-workflow-productization-plan.md Фаза 5.1 (templates archive §T7) */
  T.push({
    id: 'tpl_hire_deadline', icon: '⏱', category: 'Work',
    title: 'Hire deal with a deadline',
    desc: 'Publish a job; if nobody bids by the deadline it closes on its own. Once hired, the worker gets a card in their Inbox and a second deadline to deliver — miss it and the job auto-escalates instead of hanging forever. Confirmed on time, the payout goes out automatically.',
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'task', title: 'Publish job', note: 'Describe the work and budget (sats) in Action.',
        actionSpec: { kind: 'tk', cat: 'HIRE', sats: 0, ttl: 86400 } },
      { ref: 'n2', type: 'workflow', title: 'Wait for a bid', parentRef: 'n1',
        actionSpec: { kind: 'wait', waitFor: { recordType: 'TR', address: '#tk_{{prev.txid12}}', description: 'First bid on the job' }, timeout: 86400, onTimeout: 'No bids: close job',
          extract: [{ key: 'winnerAddr', from: 'rec', idx: 3 }, { key: 'bidSats', from: 'rec', idx: 4 }] } },
      { ref: 'n3', type: 'task', title: 'Hire the bidder', parentRef: 'n2',
        actionSpec: { kind: 'tc2', taskTxid: '', action: 'accept', note: 'Hired' } },
      { ref: 'n4', type: 'workflow', title: 'Wait for delivery', parentRef: 'n3', note: 'One-time manual step: after "Publish job" is broadcast, copy its OWN txid into this node\'s Action Spec — actor.taskTxid (64-hex). task_winner resolves the hired bidder from THAT task at publish time (same category as a document\'s hash or a contract\'s instance txid — see the catalogue README\'s "fields nothing can pre-fill").',
        actionSpec: { kind: 'approval', note: 'Confirm the work is complete',
          actor: { kind: 'task_winner', taskTxid: '', timeout: 172800, onTimeout: 'Escalate: missed delivery' } } },
      { ref: 'n5', type: 'workflow', title: 'Pay the worker', parentRef: 'n4',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '{{ctx.winnerAddr}}', sats: '{{ctx.bidSats}}' } },
      { ref: 'n6', type: 'workflow', title: 'No bids: close job', parentRef: 'n1',
        actionSpec: { kind: 'approval', actor: { kind: 'me' }, note: 'No one bid before the deadline — job closed, nothing paid.' } },
      { ref: 'n7', type: 'workflow', title: 'Escalate: missed delivery', parentRef: 'n4',
        actionSpec: { kind: 'notify', to: ['{{ctx.winnerAddr}}'], body: 'You missed the delivery deadline for this job — please respond, or it will be reassigned.' } },
    ],
    // ⚠️ Originally just n2/n3->n1 (both direct-to-root, no chain between n2/n3 or onward) (templates archive §T8)
    links: [
      { fromRef: 'n2', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n2', kind: 'depends_on' },
      { fromRef: 'n4', toRef: 'n3', kind: 'depends_on' },
      { fromRef: 'n5', toRef: 'n4', kind: 'depends_on' },
      { fromRef: 'n6', toRef: 'n5', kind: 'depends_on' },
      { fromRef: 'n7', toRef: 'n6', kind: 'depends_on' },
    ],
  });

  /* ── 17. Invoice — wait for payment ── templates archive §T2 (why this
   * template has no form_input, and the flat-stepIdx fallthrough it found). */
  T.push({
    id: 'tpl_invoice', icon: '🧾', category: 'Deals',
    title: 'Invoice — wait for payment',
    desc: 'Fill in the payer, amount, and what it\'s for; the payer gets notified with the amount due, and the moment a matching payment lands on your address the invoice auto-confirms — no manual "did they pay yet?" checking.',
    placeholders: [
      { token: '<ADDR:receiver>', label: 'Your receiving address' },
      { token: '<ADDR:payer>', label: 'Payer (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Send invoice', note: 'One-time manual step: edit the body text below — replace the placeholder item/amount with the real invoice details, and set step 2\'s "minSats" to match.',
        actionSpec: { kind: 'notify', to: ['<ADDR:payer>'], body: 'Invoice: <item/description> — 1000 sat to <ADDR:receiver>' } },
      { ref: 'n2', type: 'workflow', title: 'Wait for payment', parentRef: 'n1', note: 'One-time manual step: "minSats" is a literal number (wait verify:\'payment\' doesn\'t resolve {{ctx.*}} placeholders here) — set it to match the invoice amount in step 1\'s body.',
        actionSpec: { kind: 'wait', verify: 'payment', waitFor: { address: '<ADDR:receiver>' }, minSats: 1000, timeout: 604800, onTimeout: 'Overdue: remind',
          extract: [{ key: 'paidSats', from: 'payment' }] } },
      { ref: 'n3', type: 'workflow', title: 'Confirm receipt', parentRef: 'n2',
        actionSpec: { kind: 'notify', to: ['<ADDR:payer>'], body: 'Payment received ({{ctx.paidSats}} sat) — thank you! TX: {{prev.txid}}' } },
      { ref: 'n4', type: 'workflow', title: 'Overdue: remind', parentRef: 'n2',
        actionSpec: { kind: 'notify', to: ['<ADDR:payer>'], body: 'Reminder: your invoice is now overdue — please pay 1000 sat to <ADDR:receiver>.' } },
    ],
    links: [],
  });

  /* ── 18. Agreement signing (M of N) with escalation ── templates archive §T3
   * (two-tier escalation, its fallthrough risks, the depends_on chain). */
  T.push({
    id: 'tpl_agreement_mofn_escalate', icon: '📜', category: 'Documents', vertical: 'document',
    // Both docsig waits ship with no document hash — there is no document yet
    // when the template is instantiated. Each refuses to compile until the
    // author attaches one, which is the correct behaviour, not a defect.
    manualFields: ['Document hash (first signature round)', 'Document hash (final signature round)'],
    title: 'Agreement signing (M of N) with escalation',
    desc: 'Every signer gets notified to review and sign; once enough valid signatures land the agreement is confirmed to everyone. Too slow? A reminder goes out automatically, then a final notice if it still isn\'t done — no one has to chase signers by hand.',
    placeholders: [
      { token: '<ADDR:signer1>', label: 'Signer 1 (address)' },
      { token: '<ADDR:signer2>', label: 'Signer 2 (address)' },
      { token: '<ADDR:signer3>', label: 'Signer 3 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'document', title: 'Agreement', note: 'Paste the agreement text here (or attach a file), then ✍️ Signatures → derive hash.' },
      { ref: 'n2', type: 'workflow', title: 'Notify signers', parentRef: 'n1',
        actionSpec: { kind: 'notify', to: ['<ADDR:signer1>', '<ADDR:signer2>', '<ADDR:signer3>'], body: 'Please review and sign the agreement.' } },
      { ref: 'n3', type: 'workflow', title: 'Wait for 2 of 3 signatures', parentRef: 'n2',
        actionSpec: { kind: 'wait', verify: 'docsig', minSigs: 2, signers: '<ADDR:signer1>,<ADDR:signer2>,<ADDR:signer3>', timeout: 259200, onTimeout: 'Reminder: still unsigned' } },
      { ref: 'n4', type: 'workflow', title: 'Notify: agreement signed', parentRef: 'n3',
        actionSpec: { kind: 'notify', to: ['<ADDR:signer1>', '<ADDR:signer2>', '<ADDR:signer3>'], body: 'Agreement fully executed — thank you all.' } },
      { ref: 'n5', type: 'workflow', title: 'Reminder: still unsigned', parentRef: 'n3',
        actionSpec: { kind: 'notify', to: ['<ADDR:signer1>', '<ADDR:signer2>', '<ADDR:signer3>'], body: 'Reminder: the agreement still needs 2 of 3 signatures — please sign soon.' } },
      { ref: 'n6', type: 'workflow', title: 'Wait for signatures (final)', parentRef: 'n5',
        actionSpec: { kind: 'wait', verify: 'docsig', minSigs: 2, signers: '<ADDR:signer1>,<ADDR:signer2>,<ADDR:signer3>', timeout: 259200, onTimeout: 'Escalation: not signed in time' } },
      { ref: 'n7', type: 'workflow', title: 'Notify: agreement signed (late)', parentRef: 'n6',
        actionSpec: { kind: 'notify', to: ['<ADDR:signer1>', '<ADDR:signer2>', '<ADDR:signer3>'], body: 'Agreement fully executed — thank you all.' } },
      { ref: 'n8', type: 'workflow', title: 'Escalation: not signed in time', parentRef: 'n6',
        actionSpec: { kind: 'notify', to: ['<ADDR:signer1>', '<ADDR:signer2>', '<ADDR:signer3>'], body: 'The agreement did not get enough signatures in time — please follow up manually.' } },
    ],
    links: [
      { fromRef: 'n2', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n2', kind: 'depends_on' },
      { fromRef: 'n4', toRef: 'n3', kind: 'depends_on' },
      { fromRef: 'n5', toRef: 'n4', kind: 'depends_on' },
      { fromRef: 'n6', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n6', toRef: 'n5', kind: 'depends_on' },
      { fromRef: 'n7', toRef: 'n6', kind: 'depends_on' },
      { fromRef: 'n8', toRef: 'n7', kind: 'depends_on' },
    ],
  });

  /* ── 19. Crowdfund milestone credits (pay every backer) — Фаза 5.4 — showcases foreach (Фаза 4.6): once a milestone passes, tally EVERY backer's address from their CF_PLEDGE records (recAll agg:'list') … (templates archive §T9) */
  T.push({
    id: 'tpl_crowdfund_milestone_credits', icon: '🎯', category: 'DeFi',
    title: 'Crowdfund milestone credits (foreach)',
    desc: 'Once a milestone passes its vote, every backer who pledged gets an on-chain credit record for their share — the list is tallied live from their pledges, not typed in by hand. Use 💸 Release Tranche (DeFi tab) to actually send the payouts once the credits are visible.',
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'crowdfund', title: 'Campaign', note: 'Goal and deadline are set in Action (goalSats/deadline).',
        actionSpec: { kind: 'cf_create', engine: 'records', goalSats: 0, deadline: 0 } },  // milestones ⇒ records engine, see tpl_crowdfund_milestones
      { ref: 'n2', type: 'milestone', title: 'Milestone 1', parentRef: 'n1',
        actionSpec: { kind: 'cf_milestone', cfLinkRef: 'n1', title: 'Milestone 1', required_pct: 60 } },
      { ref: 'n3', type: 'milestone', title: 'Vote on the milestone', parentRef: 'n2',
        actionSpec: { kind: 'cf_vote', msLinkRef: 'n2', vote: 'yes' } },
      { ref: 'n4', type: 'workflow', title: 'Tally contributors', parentRef: 'n3', note: 'One-time manual step: replace <CFID> in this node\'s Action Spec extract.address with the campaign\'s own cfId (shown on the Campaign node once it\'s published) — recAll needs the literal #cf_<cfId> anchor, which doesn\'t exist as a value until the campaign has actually been broadcast.',
        actionSpec: { kind: 'tx', record: 'NOTE|milestone_tally', anchors: [],
          extract: [{ key: 'contributors', from: 'recAll', address: '#cf_<CFID>', recordType: 'CF_PLEDGE', idx: 3, agg: 'list' }] } },
      { ref: 'n5', type: 'workflow', title: 'Credit each contributor', parentRef: 'n4',
        actionSpec: { kind: 'foreach', listKey: 'contributors', cap: 50,
          template: { record: 'CF_CREDIT|{{ctx.__foreachItem}}|milestone1', anchors: ['{{ctx.__foreachItem}}'] } } },
    ],
    links: [],
  });

  /* ── CT.6 — turnkey auction ── templates archive §T4. Four caveats live
   * there and still apply: contract_deploy is headless-only; the runner
   * needs WF_CONTRACT_EXEC + WF_SPEND_WIF + "auction" in
   * WF_DEPLOY_CONTRACTS *and* policy.maxDeploySats >= fundSats; step 4
   * (auction.close) ALWAYS pauses for manual close today; `auctioneer`
   * is a PubKey, not an address — paste real hex before compiling. */
  T.push({
    id: 'tpl_auction_turnkey', icon: '🏛', category: 'Contracts', vertical: 'auction',
    // "Wait for the deadline" ships with untilTs/untilHeight both 0 — the
    // author has to set the SAME block height they used for auctionDeadline in
    // step 1, and until then that step correctly refuses to compile.
    manualFields: ['Auction deadline (block height on the wait step)'],
    title: 'Turnkey auction (deploy → bid → close → payout)',
    desc: 'CT.4/CT.6 reference process: deploys a fresh Auction instance as the workflow\'s own first step (no separate manual deploy + paste-the-txid needed), waits for the deadline, lets an invited bidder execute their own bid one-click, then closes and pays the seller. ⚠️ Headless-only — publish as a 🛰 process, run via workflow-runner. ⚠️ The close step currently pauses for manual execution (auction.close\'s headless unlock-builder isn\'t ported yet — see infra/lib/scrypt-exec.mjs). Fill in your real pubkey/deadline/amounts in the Edit tab before compiling — see this template\'s source comment for exactly which fields.',
    placeholders: [
      { token: '<ADDR:bidder>', label: 'Invited bidder (address) — gets a wf-invite link for step 2' },
      { token: '<ADDR:seller>', label: 'Seller / auction proceeds recipient (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Deploy the auction', note: 'Edit tab: set paramMapping.auctioneer to YOUR real PubKey hex (not an address) and paramMapping.auctionDeadline to a real future block height. fundSats is the contract\'s starting UTXO value — raise it if you expect bids larger than 2000 sat.',
        actionSpec: { kind: 'contract_deploy', contractName: 'Auction', fundSats: 2000,
          paramMapping: { auctioneer: '', auctionDeadline: '0' },
          extract: [{ key: 'instanceTxid', from: 'txid' }] } },
      { ref: 'n2', type: 'workflow', title: 'Place a bid', parentRef: 'n1',
        actor: { kind: 'addr', addr: '<ADDR:bidder>' },
        note: 'Executed by the invited bidder from their own wallet via wf-invite (one-click, CT.3) — NOT by the process owner.',
        actionSpec: { kind: 'contract_call', instanceTxid: '{{ctx.instanceTxid}}', contractName: 'Auction', methodName: 'bid',
          conditions: [{ type: 'chain_height', op: '<', value: 0 }],
          paramMapping: { bidder: { fromWallet: 'pkh' }, bid: { fromState: 'contractPrice', add: 100 } } } },
      { ref: 'n3', type: 'workflow', title: 'Wait for the deadline', parentRef: 'n2', note: 'Set untilHeight to the SAME block height you used for auctionDeadline in step 1.',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: 0, untilHeight: 0 } },
      { ref: 'n4', type: 'workflow', title: 'Close the auction', parentRef: 'n3',
        actionSpec: { kind: 'contract_call', instanceTxid: '{{ctx.instanceTxid}}', contractName: 'Auction', methodName: 'close',
          conditions: [{ type: 'chain_height', op: '>=', value: 0 }], paramMapping: { sig: { fromWallet: 'sig' } },
          extract: [{ key: 'closeTxid', from: 'txid' }] } },
      { ref: 'nb', type: 'workflow', title: 'Any bids?', parentRef: 'n4',
        note: 'An auction that ends with no bids is ordinary, not exceptional — this is the route for it. A process that can only succeed is a demo.',
        actionSpec: { kind: 'branch', mode: 'conditions',
          cases: [{ when: { type: 'computed', expr: 'contractPrice', op: '>', value: 0 }, goto: 'Pay the seller' }],
          else: 'Auction closed with no bids' } },
      { ref: 'n6', type: 'workflow', title: 'Auction closed with no bids', parentRef: 'nb',
        actionSpec: { kind: 'notify', to: ['<ADDR:seller>'], body: 'The auction closed with no bids. Nothing was paid out. Close TX: {{ctx.closeTxid}}' } },
      { ref: 'n5', type: 'workflow', title: 'Pay the seller', parentRef: 'nb', note: 'sats below is a placeholder — set it to the actual winning bid before compiling (see this template\'s source comment: the runner does not decode the closed contract\'s final state generically yet).',
        actionSpec: { kind: 'payment', rail: 'split', outputs: [{ toAddr: '<ADDR:seller>', sats: 2000 }] } },
    ],
    // Every node after n1 needs an explicit depends_on chain — a node with no link front-loads into _topoSort's initial ready queue and compiles BEFORE nodes declared earlier (see tpl_task_bid_payout's … (templates archive §T10)
    links: [
      { fromRef: 'n2', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n2', kind: 'depends_on' },
      { fromRef: 'n4', toRef: 'n3', kind: 'depends_on' },
      { fromRef: 'nb', toRef: 'n4', kind: 'depends_on' },
      { fromRef: 'n5', toRef: 'nb', kind: 'depends_on' },
      { fromRef: 'n6', toRef: 'nb', kind: 'depends_on' },
    ],
  });

  /* Money flows (docs/plans/economic-primitives-plan.md, package 1) IMPORTANT, on the choice of implementation. The plan describes three sCrypt contracts (templates archive §T11) */

  /* ── 21. Royalty split — shares in bps, no contract ─────────────────────── */
  T.push({
    id: 'tpl_royalty_split', icon: '🪙', category: 'DeFi',
    title: 'Royalty split (70 / 20 / 10)',
    desc: 'A shared receiving address that pays itself out. Money lands, the split is computed from the actual amount received, and each party is paid their share in its own transaction — every share is a txid you can open. Shares are plain numbers you can edit; they do not have to be 70/20/10.',
    placeholders: [
      { token: '<ADDR:pool>', label: 'Pool address (where money arrives)' },
      { token: '<ADDR:share1>', label: 'Party 1 — 70%' },
      { token: '<ADDR:share2>', label: 'Party 2 — 20%' },
      { token: '<ADDR:share3>', label: 'Party 3 — 10%' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Wait for income on the pool address',
        note: 'minSats is the smallest payment worth splitting — an anti-griefing floor, same idea as the contract\'s minDistributeSats: do not burn fees on dust.',
        actionSpec: { kind: 'wait', verify: 'payment', waitFor: { address: '<ADDR:pool>' }, minSats: 10000, timeout: 0,
          extract: [{ key: 'received', from: 'payment' }] } },
      { ref: 'n2', type: 'workflow', title: 'Compute the shares', parentRef: 'n1',
        note: 'Basis points, exactly like the contract: 7000 + 2000 + 1000 = 10000. The last party absorbs the rounding remainder, so the split is always exact and never overpays.',
        actionSpec: { kind: 'transform', transforms: [
          { key: 'p1', expr: 'Math.floor(received*7000/10000)' },
          { key: 'p2', expr: 'Math.floor(received*2000/10000)' },
          { key: 'p3', expr: 'received - Math.floor(received*7000/10000) - Math.floor(received*2000/10000)' },
        ] } },
      { ref: 'n3', type: 'workflow', title: 'Pay party 1 — 70%', parentRef: 'n2',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:share1>', sats: '{{ctx.p1}}' } },
      { ref: 'n4', type: 'workflow', title: 'Pay party 2 — 20%', parentRef: 'n3',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:share2>', sats: '{{ctx.p2}}' } },
      { ref: 'n5', type: 'workflow', title: 'Pay party 3 — 10% + remainder', parentRef: 'n4',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:share3>', sats: '{{ctx.p3}}' } },
    ],
    links: _chain(5),
  });

  /* ── 22. Vesting — cliff + tranches ─────────────────────────────────────── */
  T.push({
    id: 'tpl_vesting_cliff', icon: '⏳', category: 'DeFi', vertical: 'schedule',
    title: 'Vesting — cliff, then tranches',
    desc: 'A hire or co-founder grant that unlocks over time: nothing before the cliff, then equal tranches on a schedule. Each unlock is its own transaction, so the whole vesting history is public and checkable — and the flow keeps the dates for you.',
    placeholders: [
      { token: '<ADDR:beneficiary>', label: 'Beneficiary (who vests)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Cliff — nothing unlocks before this date',
        note: 'Defaults to 90 days out — set the real cliff date in the Timer form. Before the cliff the beneficiary gets nothing at all; that is the whole point of a cliff.',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+90d>' } },
      { ref: 'n2', type: 'workflow', title: 'Tranche 1 — 25 000 sat', parentRef: 'n1',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:beneficiary>', sats: 25000 } },
      { ref: 'n3', type: 'workflow', title: 'Wait for the next period', parentRef: 'n2',
        note: 'One period between tranches (defaults to 30 days after the cliff). Copy this pair (wait → pay) as many times as the schedule needs.',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+120d>' } },
      { ref: 'n4', type: 'workflow', title: 'Tranche 2 — 25 000 sat', parentRef: 'n3',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:beneficiary>', sats: 25000 } },
      { ref: 'n5', type: 'workflow', title: 'Notify: tranche released', parentRef: 'n4',
        actionSpec: { kind: 'notify', to: ['<ADDR:beneficiary>'], body: 'Vesting tranche released — TX: {{prev.txid}}' } },
    ],
    links: _chain(5),
  });

  /* ── 23. Streaming payment — rollover tranches ──────────────────────────── */
  T.push({
    id: 'tpl_streaming_rollover', icon: '🌊', category: 'DeFi', vertical: 'schedule',
    title: 'Streaming payment (rollover tranches)',
    desc: 'Salary, rent or a subscription paid as a stream: a small amount every period, with an explicit "continue or stop" checkpoint between periods. This is the cancellable-stream pattern — short tranches that roll over — so either side can walk away at a period boundary instead of being locked in.',
    placeholders: [
      { token: '<ADDR:payee>', label: 'Payee (who receives the stream)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Period 1 — wait for the payout date',
        note: 'Defaults to 30 days out — set the real period length in the Timer form.',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+30d>' } },
      { ref: 'n2', type: 'workflow', title: 'Pay the period — 10 000 sat', parentRef: 'n1',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:payee>', sats: 10000 } },
      { ref: 'n3', type: 'workflow', title: 'Continue the stream?', parentRef: 'n2',
        note: 'The rollover checkpoint. Each option is its own output port on the canvas — link "Continue" back into the next period, "Stop" into the closing notice.',
        actionSpec: { kind: 'decision', actor: { kind: 'me' }, mode: 'first-wins', allowComment: true,
          options: [{ key: 'continue', label: 'Continue' }, { key: 'stop', label: 'Stop' }] } },
      { ref: 'n4', type: 'workflow', title: 'Period 2 — wait for the payout date', parentRef: 'n3',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+60d>' } },
      { ref: 'n5', type: 'workflow', title: 'Pay the period — 10 000 sat', parentRef: 'n4',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '<ADDR:payee>', sats: 10000 } },
      { ref: 'n6', type: 'workflow', title: 'Stream closed — notify', parentRef: 'n3',
        actionSpec: { kind: 'notify', to: ['<ADDR:payee>'], body: 'The payment stream has been closed. Last tranche TX: {{prev.txid}}' } },
    ],
    links: _chain(5),
  });


  /* ── 24. Bounty / grant (Фаза K4, flows-product-repositioning-plan-2026-08-20) ─ The fourth vertical the repositioning plan names, and the one that had no template at all: publish a task with a prize, … (templates archive §T12)
   * 2026-12-11 (solutions analysis): the old "collect submissions" was a record wait, which the runner closes on the FIRST TR — so the first entrant was the only candidate. Now entries stay open until a date, the judges NAME the winner, a quorum confirms, and the branch pays only an address that really entered. */
  const _j3 = ['<ADDR:judge1>', '<ADDR:judge2>', '<ADDR:judge3>'];
  T.push({
    id: 'tpl_bounty_grant', icon: '🏅', category: 'Work', vertical: 'bounty',
    manualFields: [],
    title: 'Bounty / grant (submissions → quorum → payout)',
    desc: 'Publish a task with a prize, take entries until a date, have the judges name a winner and confirm it by quorum, and pay the winner — only an address that really entered can be paid.',
    placeholders: [
      { token: '<ADDR:judge1>', label: 'Judge 1 (address)' },
      { token: '<ADDR:judge2>', label: 'Judge 2 (address)' },
      { token: '<ADDR:judge3>', label: 'Judge 3 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'task', title: 'Publish the bounty',
        note: 'The advert. Entries are bids (TR) on this task.',
        actionSpec: { kind: 'tk', cat: 'BOUNTY', sats: 0, ttl: 604800 } },
      { ref: 'n2', type: 'workflow', title: 'Take entries until the deadline', parentRef: 'n1',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+7d>',
          extract: [
            { key: 'entryAddrs', from: 'recAll', address: '#tk_{{prev.txid12}}', recordType: 'TR', idx: 3, agg: 'list' },
            { key: 'entryCount', from: 'recAll', address: '#tk_{{prev.txid12}}', recordType: 'TR', agg: 'count' },
          ] } },
      { ref: 'n3', type: 'workflow', title: 'Judges name the winner', parentRef: 'n2',
        actionSpec: { kind: 'form_input',
          actor: { kind: 'group', quorum: { min: 1 }, timeout: 1209600, onTimeout: 'Close unawarded', group: { name: 'Judges', members: _j3 } },
          fields: [{ key: 'winner', label: 'Winner — the address of the chosen entry', type: 'text' }, { key: 'why', label: 'Why this entry', type: 'text' }],
          extract: [{ key: 'winnerAddr', from: 'recjson_b64', field: 7, path: 'winner' }] } },
      { ref: 'n4', type: 'workflow', title: 'Judges confirm', parentRef: 'n3',
        note: 'A quorum, not one judge — the result has to survive contact with whoever did not win.',
        actionSpec: { kind: 'decision', mode: 'quorum', allowComment: true,
          actor: { kind: 'group', group: { members: _j3 }, quorum: { min: 2 }, timeout: 604800, onTimeout: 'Close unawarded' },
          options: [{ key: 'award', label: 'Pay the named winner' }, { key: 'reject', label: 'No award' }] } },
      { ref: 'n5', type: 'workflow', title: 'Award or close', parentRef: 'n4',
        actionSpec: { kind: 'branch', mode: 'conditions',
          // An address that did not enter is never paid, whatever the form says. (computed: wf-resolve evalSafeExpr)
          // Whole entries only: entryAddrs is "a,b,c", so both sides are fenced with commas — a
          // bare includes() also took part of an address; a winner with a comma would be two entries glued.
          cases: [{ when: { type: 'computed', expr: 'eq(lastDecisionOption, "award") && len(winnerAddr) > 25 && !includes(winnerAddr, ",") && includes("," + entryAddrs + ",", "," + winnerAddr + ",")', op: '===', value: 'true' }, goto: 'Pay the winner' }],
          else: 'Close unawarded' } },
      { ref: 'n6', type: 'workflow', title: 'Pay the winner', parentRef: 'n5',
        actionSpec: { kind: 'payment', rail: 'wallet', toAddr: '{{ctx.winnerAddr}}', sats: 10000 } },
      { ref: 'n7', type: 'workflow', title: 'Announce the result', parentRef: 'n6',
        actionSpec: { kind: 'notify', to: _j3, body: 'Bounty awarded to {{ctx.winnerAddr}}. Entries: {{ctx.entryCount}}. Payout TX: {{prev.txid}}' } },
      { ref: 'n8', type: 'workflow', title: 'Close unawarded', parentRef: 'n5',
        note: 'A bounty that can only end in a payout is not a bounty — it is an invoice.',
        actionSpec: { kind: 'notify', to: _j3, body: 'Bounty closed with no award after {{ctx.entryCount}} entries.' } },
    ],
    links: [
      // A full depends_on chain pins execution order (templates archive §T20).
      ..._chain(7),
      { fromRef: 'n8', toRef: 'n5', kind: 'depends_on' },
    ],
  });


  /* ── 27. Safe deal with an arbiter (flows-growth-directions plan §1, §5) ── The trust-minimised version of #6. The buyer's money sits in a WorkflowEscrowV2 the buyer deploys; (templates archive §T13) */
  T.push({
    id: 'tpl_safe_deal', icon: '🛡', category: 'Deals', vertical: 'safedeal',
    // deployFields, not manualFields: the flow compiles without it, and the
    // ⋯ → "Escrow V2 schedule…" deploy fills it in once the deploy is sent.
    deployFields: [
      'The escrow that holds the price — deploy it from ⋯ → Escrow V2 schedule… before publishing; its id fills in on its own',
    ],
    title: 'Safe deal (escrow + arbiter + refund)',
    desc: 'The buyer locks the price in an escrow contract. The seller marks the order delivered; the buyer confirms or disputes; a dispute goes to an arbiter. The contract lets the runner pay only the seller or the buyer; which one, it takes from the answers. A missed delivery deadline refunds automatically, a silent buyer pays the seller automatically.',
    placeholders: [
      { token: '<ADDR:seller>', label: 'Seller (address)' },
      { token: '<ADDR:arbiter>', label: 'Arbiter (address) — rules on disputes' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Seller delivers',
        note: 'What counts as delivery: describe it here, the seller sees this in the invite.',
        actionSpec: { kind: 'approval', note: 'Mark the order as delivered',
          actor: { kind: 'addr', addr: '<ADDR:seller>', timeout: 604800, onTimeout: 'Refund the buyer' } } },
      { ref: 'n2', type: 'workflow', title: 'Buyer: did it arrive?', parentRef: 'n1',
        note: 'No answer within the deadline counts as "received" — otherwise a buyer could keep the goods and the money by staying silent.',
        actionSpec: { kind: 'decision', mode: 'quorum-min', allowComment: true,
          // The buyer by address, not 'me': only a delegated decision carries
          // a deadline (actor.timeout/onTimeout) — and the buyer gets an
          // invite link to answer from their phone.
          actor: { kind: 'addr', addr: '<ADDR:me>', timeout: 259200, onTimeout: 'Pay the seller' },
          options: [{ key: 'received', label: 'Received, pay the seller' }, { key: 'dispute', label: 'Open a dispute' }] } },
      { ref: 'n3', type: 'workflow', title: 'Received or disputed', parentRef: 'n2',
        actionSpec: { kind: 'branch', mode: 'conditions',
          cases: [{ when: { type: 'ctx_check', field: 'lastDecisionOption', op: '==', value: 'received' }, goto: 'Pay the seller' }],
          else: 'Arbiter decides' } },
      { ref: 'n4', type: 'workflow', title: 'Arbiter decides', parentRef: 'n3',
        note: 'The arbiter sees the buyer\'s comment on the dispute. No ruling within the deadline refunds the buyer.',
        actionSpec: { kind: 'decision', mode: 'quorum-min', allowComment: true,
          actor: { kind: 'addr', addr: '<ADDR:arbiter>', timeout: 604800, onTimeout: 'Refund the buyer' },
          options: [{ key: 'seller', label: 'Delivered — pay the seller' }, { key: 'buyer', label: 'Not delivered — refund the buyer' }] } },
      { ref: 'n5', type: 'workflow', title: 'Arbiter\'s ruling', parentRef: 'n4',
        actionSpec: { kind: 'branch', mode: 'conditions',
          cases: [{ when: { type: 'ctx_check', field: 'lastDecisionOption', op: '==', value: 'seller' }, goto: 'Pay the seller' }],
          else: 'Refund the buyer' } },
      { ref: 'n6', type: 'workflow', title: 'Pay the seller', parentRef: 'n5',
        note: 'Paid from the escrow, not from anyone\'s wallet. Same outcome group as the refund: only one of the two can ever be paid.',
        actionSpec: { kind: 'payment', rail: 'escrow2', toAddr: '<ADDR:seller>', sats: 40000, escrowInstanceTxid: '', outcome: 'settle/deliver' } },
      { ref: 'n7', type: 'workflow', title: 'Tell both sides: seller paid', parentRef: 'n6',
        actionSpec: { kind: 'notify', to: ['<ADDR:seller>', '<ADDR:me>'], body: 'Deal closed: the seller was paid from escrow. TX: {{prev.txid}}' } },
      { ref: 'n8', type: 'workflow', title: 'Refund the buyer', parentRef: 'n5',
        note: 'The buyer\'s own money back from the escrow — reached only by a missed delivery, a missed ruling or the arbiter\'s decision.',
        actionSpec: { kind: 'payment', rail: 'escrow2', toAddr: '<ADDR:me>', sats: 40000, escrowInstanceTxid: '', outcome: 'settle/refund' } },
      { ref: 'n9', type: 'workflow', title: 'Tell both sides: buyer refunded', parentRef: 'n8',
        actionSpec: { kind: 'notify', to: ['<ADDR:seller>', '<ADDR:me>'], body: 'Deal closed: the buyer was refunded from escrow. TX: {{prev.txid}}' } },
    ],
    links: _chain(9),
  });

  /* ── 28. Commitment — money on a goal (flows-growth-directions plan §1) ── The stickK pattern on an escrow: you lock a stake, a referee you chose says whether you hit the goal by the deadline. (templates archive §T14) */
  T.push({
    id: 'tpl_commitment', icon: '🎯', category: 'Personal', vertical: 'commitment',
    deployFields: [
      'The escrow that holds the stake — deploy it from ⋯ → Escrow V2 schedule… before publishing, with a refund height after the deadline',
    ],
    title: 'Commitment (stake on a goal)',
    desc: 'Lock a stake in an escrow and name a referee and a charity. If the referee confirms you reached the goal before the deadline, the stake comes back. If they say you missed it, or nobody confirms by the deadline, it goes to the charity. You cannot take it back early — that is the point.',
    placeholders: [
      { token: '<ADDR:referee>', label: 'Referee (address) — confirms the goal' },
      { token: '<ADDR:charity>', label: 'Charity (address) — gets the stake if you miss' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Referee: goal reached?',
        note: 'The goal, in one sentence the referee can judge: "Run 100 km in March", "Ship the beta by Friday".',
        actionSpec: { kind: 'decision', mode: 'quorum-min', allowComment: true,
          actor: { kind: 'addr', addr: '<ADDR:referee>', timeout: 2592000, onTimeout: 'Stake goes to charity' },
          options: [{ key: 'done', label: 'Goal reached' }, { key: 'missed', label: 'Goal missed' }] } },
      { ref: 'n2', type: 'workflow', title: 'Reached or missed', parentRef: 'n1',
        actionSpec: { kind: 'branch', mode: 'conditions',
          cases: [{ when: { type: 'ctx_check', field: 'lastDecisionOption', op: '==', value: 'done' }, goto: 'Stake comes back' }],
          else: 'Stake goes to charity' } },
      { ref: 'n3', type: 'workflow', title: 'Stake comes back', parentRef: 'n2',
        actionSpec: { kind: 'payment', rail: 'escrow2', toAddr: '<ADDR:me>', sats: 40000, escrowInstanceTxid: '', outcome: 'stake/keep' } },
      { ref: 'n4', type: 'workflow', title: 'Announce: goal reached', parentRef: 'n3',
        actionSpec: { kind: 'notify', to: ['<ADDR:me>', '<ADDR:referee>'], body: 'Goal reached — the stake went back. TX: {{prev.txid}}' } },
      { ref: 'n5', type: 'workflow', title: 'Stake goes to charity', parentRef: 'n2',
        actionSpec: { kind: 'payment', rail: 'escrow2', toAddr: '<ADDR:charity>', sats: 40000, escrowInstanceTxid: '', outcome: 'stake/lose' } },
      { ref: 'n6', type: 'workflow', title: 'Announce: goal missed', parentRef: 'n5',
        actionSpec: { kind: 'notify', to: ['<ADDR:me>', '<ADDR:referee>'], body: 'Goal missed — the stake went to charity. TX: {{prev.txid}}' } },
    ],
    links: _chain(6),
  });

  /* ── 29. Community treasury (flows-growth-directions plan §5) — A club, a DAO-lite, a neighbourhood fund: members propose, a quorum of them approves, and the money comes out of a PolicyVault, not out … (templates archive §T15) */
  const _m5 = ['<ADDR:m1>', '<ADDR:m2>', '<ADDR:m3>', '<ADDR:m4>', '<ADDR:m5>'];
  T.push({
    id: 'tpl_community_treasury', icon: '🏛', category: 'Team', vertical: 'treasury',
    deployFields: [
      'The treasury vault — set who it may pay and deploy it from ⋯ → Policy Vault allowlist… before publishing; its id fills in on its own',
    ],
    title: 'Community treasury (members vote → vault pays)',
    desc: 'Any member proposes a payment; if enough members approve before the deadline, the treasury vault pays it. The vault only pays addresses on its list, never above each one\'s cap, never above the monthly limit — the runner cannot change that, but the vault does not see the votes: counting them is the runner\'s job. A vote that runs out pays nothing.',
    placeholders: [
      { token: '<ADDR:m1>', label: 'Member 1 (address)' },
      { token: '<ADDR:m2>', label: 'Member 2 (address)' },
      { token: '<ADDR:m3>', label: 'Member 3 (address)' },
      { token: '<ADDR:m4>', label: 'Member 4 (address)' },
      { token: '<ADDR:m5>', label: 'Member 5 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'A member proposes a payment',
        note: 'Any one member can open a proposal. The payee must already be on the treasury\'s list — the vault refuses anyone else.',
        actionSpec: { kind: 'form_input',
          actor: { kind: 'group', quorum: { min: 1 },
            group: { name: 'Members', members: _m5 } },
          fields: [
            { key: 'question', label: 'What is the money for?', type: 'text' },
            { key: 'payee', label: 'Payee (address) — must be on the treasury list', type: 'text' },
            { key: 'amount', label: 'Amount (sats)', type: 'number' },
          ],
          extract: [
            { key: 'question', from: 'recjson_b64', field: 7, path: 'question' },
            { key: 'payee', from: 'recjson_b64', field: 7, path: 'payee' },
            { key: 'amount', from: 'recjson_b64', field: 7, path: 'amount' },
          ] } },
      { ref: 'n2', type: 'workflow', title: 'Members vote (3 of 5)', parentRef: 'n1',
        note: 'Each member gets the proposal in their Inbox. Not enough approvals before the deadline → nothing is paid.',
        actionSpec: { kind: 'approval', note: 'Approve this payment from the treasury',
          actor: { kind: 'group', quorum: { min: 3 }, timeout: 604800, onTimeout: 'Vote ran out: nothing paid',
            group: { name: 'Members', members: _m5 } } } },
      { ref: 'n3', type: 'workflow', title: 'Pay from the treasury', parentRef: 'n2',
        note: 'Paid from the PolicyVault. Its allowlist and caps are checked by the contract itself, on every payment.',
        actionSpec: { kind: 'payment', rail: 'vault', toAddr: '{{ctx.payee}}', sats: '{{ctx.amount}}',
          vaultInstanceTxid: '' } },
      { ref: 'n4', type: 'workflow', title: 'Tell the members: paid', parentRef: 'n3',
        actionSpec: { kind: 'notify', to: _m5,
          body: 'Treasury paid: {{ctx.question}} — {{ctx.amount}} sat to {{ctx.payee}}. TX: {{prev.txid}}' } },
      { ref: 'n5', type: 'workflow', title: 'Vote ran out: nothing paid', parentRef: 'n2',
        actionSpec: { kind: 'notify', to: _m5,
          body: 'The proposal "{{ctx.question}}" did not get enough approvals before the deadline. Nothing was paid.' } },
    ],
    links: _chain(5),
  });

  /* ── Company kit (docs/plans/company_kit_plan.md, Этап 1 / K1) ───────────
   * #25 SETS UP a company out of contracts that already exist and are already
   * proven (VestingLock, PolicyVault, PaymentSplitter — all in EXEC_REGISTRY,
   * PolicyVault with a real mainnet withdraw); #26 RUNS one decision through
   * it. No contract in these two seeds is speculative.
   *
   * What they are NOT: #25 creates no legal entity, its manifest record is
   * DESCRIPTIVE (the contracts it points at move the money, the record does
   * not), and the cap table it commits is a snapshot of intent — nothing
   * re-reads a balance when shares change hands. The share token is not
   * minted here: which standard to settle on is an open owner decision.
   *
   * Neither seed carries a `vertical:` tag, deliberately: `vertical` selects
   * a SETUP_SHEETS entry (mindmap.js _sheetForBoard) and there is no company
   * sheet, so tagging them would claim a sixth vertical and buy nothing.
   *
   * Full rationale, including the correction to the plan's gap G1 (weighted
   * quorum already works — `quorum.weightBy.tick` + `minWeight`, evaluated by
   * BOTH executors; what is missing is a frozen SNAPSHOT, because weight is
   * read at check time): templates archive §T5. */

  /* ── 25. Company setup — charter, vesting, treasury, revenue, manifest ─── */
  T.push({
    id: 'tpl_company_founders', icon: '🏛', category: 'Team',
    // Nothing here can be auto-filled: block heights, the charter hash and the manifest body are all facts that do not exist until the founders have actually agreed on them. (templates archive §T21)
    manualFields: [
      'Charter hash (document node → ✍️ Signatures → derive hash)',
      'Vesting heights (start / cliff / end) and the granted amount, per founder',
      'Treasury allowlist root + caps (🏦 Policy Vault allowlist in the toolbar)',
      'Company id and the manifest body (MCP `company_plan` prints the exact CO| record)',
    ],
    title: 'Company setup (charter → vesting → treasury → manifest)',
    desc: 'Set a team up as a company on chain: everyone signs the charter, each founder\'s shares vest on a real schedule, the treasury can only pay an allowlisted address within a cap, revenue splits automatically, and one manifest record ties the whole thing together. Nothing here registers a legal entity — it records who agreed to what, and enforces the parts a script can enforce.',
    placeholders: [
      { token: '<ADDR:f1>', label: 'Founder 1 (address) — 40%' },
      { token: '<ADDR:f2>', label: 'Founder 2 (address) — 40%' },
      { token: '<ADDR:f3>', label: 'Founder 3 (address) — 20%' },
      { token: '<ADDR:runner>', label: 'Treasury payout identity (the runner address that drives PolicyVault withdrawals)' },
    ],
    nodes: [
      { ref: 'n1', type: 'document', title: 'Charter',
        note: 'Paste the charter text here (or attach a file), then ✍️ Signatures → derive hash. Say IN the text which clauses a script enforces (vesting, treasury caps, revenue split), which an arbiter decides, and which stay an off-chain promise — the plan asks for that line explicitly.' },
      { ref: 'n2', type: 'workflow', title: 'All founders sign the charter', parentRef: 'n1',
        note: 'Unanimous on purpose: a charter adopted over a founder\'s objection is the one document that should not be. Lower minSigs only if the founders actually agreed to that.',
        actionSpec: { kind: 'wait', verify: 'docsig', minSigs: 3,
          signers: '<ADDR:f1>,<ADDR:f2>,<ADDR:f3>',
          waitFor: { recordType: 'DOCSIG', address: '', docHash: '', description: 'Signatures on the charter' },
          timeout: 604800, onTimeout: 'Charter still unsigned' } },
      { ref: 'n3', type: 'workflow', title: 'Charter still unsigned', parentRef: 'n2',
        note: 'The honest negative path: a company that can only be founded is a demo.',
        actionSpec: { kind: 'notify', to: ['<ADDR:f1>', '<ADDR:f2>', '<ADDR:f3>'],
          body: 'The charter has not collected all founder signatures yet — the company setup is on hold until it does.' } },
      { ref: 'n4', type: 'workflow', title: 'Vesting — founder 1', parentRef: 'n2',
        note: 'Edit tab: set startHeight / cliffHeight / endHeight to REAL block heights (~144 blocks a day, so a 1-year cliff is ≈ 52 560 blocks after start) and totalSats/remainingSats to the granted amount. fundSats must equal totalSats — the lock holds the money it promises. `release` is participant-class: the runner assigns each tranche to the founder, who claims it themselves.',
        actionSpec: { kind: 'contract_deploy', contractName: 'VestingLock', fundSats: 1,
          paramMapping: {
            beneficiaryAddr: { constant: '<ADDR:f1>' }, funderAddr: { fromWallet: 'pkh' },
            startHeight: { constant: 0 }, cliffHeight: { constant: 0 }, endHeight: { constant: 0 },
            totalSats: { constant: 0 }, remainingSats: { constant: 0 },
          },
          extract: [{ key: 'vestF1Txid', from: 'txid' }] } },
      { ref: 'n5', type: 'workflow', title: 'Vesting — founder 2', parentRef: 'n4',
        note: 'Copy this node once per founder who vests. Founder 3 in this seed holds their 20% outright (no vesting node) — that is a real arrangement, not an omission.',
        actionSpec: { kind: 'contract_deploy', contractName: 'VestingLock', fundSats: 1,
          paramMapping: {
            beneficiaryAddr: { constant: '<ADDR:f2>' }, funderAddr: { fromWallet: 'pkh' },
            startHeight: { constant: 0 }, cliffHeight: { constant: 0 }, endHeight: { constant: 0 },
            totalSats: { constant: 0 }, remainingSats: { constant: 0 },
          },
          extract: [{ key: 'vestF2Txid', from: 'txid' }] } },
      { ref: 'n6', type: 'workflow', title: 'Treasury (PolicyVault)', parentRef: 'n5',
        note: 'Run 🏦 Policy Vault allowlist in the toolbar FIRST — it computes leavesRoot from the payee list and per-payee caps, and the runner refuses to spend unless the root it rebuilds matches the one this script carries. periodBlocks 4320 ≈ 30 days. fundSats/budgetSats are the money the vault actually holds.',
        actionSpec: { kind: 'contract_deploy', contractName: 'PolicyVault', fundSats: 1,
          paramMapping: {
            workerAddr: { constant: '<ADDR:runner>' }, ownerAddr: { fromWallet: 'pkh' },
            leavesRoot: { constant: '' }, periodBlocks: { constant: 4320 },
            periodCapSats: { constant: 0 }, refundLocktime: { constant: 0 },
            budgetSats: { constant: 0 }, initialPeriodStart: { constant: 0 },
            remainingSats: { constant: 0 }, periodStart: { constant: 0 }, periodSpent: { constant: 0 },
          },
          extract: [{ key: 'vaultTxid', from: 'txid' }] } },
      { ref: 'n7', type: 'workflow', title: 'Revenue split (PaymentSplitter)', parentRef: 'n6',
        note: 'Shares are basis points and must total 10000 — 4000 + 4000 + 2000 here. Up to 5 payees, fixed at deploy: changing the split means deploying a new splitter, which is exactly the limitation the plan\'s stage 2 (a snapshot-driven dividend) exists to remove.',
        actionSpec: { kind: 'contract_deploy', contractName: 'PaymentSplitter', fundSats: 1,
          paramMapping: {
            recipients: { constant: ['<ADDR:f1>', '<ADDR:f2>', '<ADDR:f3>', '', ''] },
            sharesBps: { constant: [4000, 4000, 2000, 0, 0] },
            count: { constant: 3 }, minDistributeSats: { constant: 10000 },
          },
          extract: [{ key: 'splitterTxid', from: 'txid' }] } },
      { ref: 'n8', type: 'workflow', title: 'Publish the company manifest', parentRef: 'n7',
        note: 'One-time manual step: replace <COMPANYID> (a short slug) and <MANIFEST_B64> in this node\'s Action Spec. MCP `company_plan` prints both, with the instance txids from the steps above already filled in. Format: get_record_type_docs("CO"). The record is descriptive — it names the contracts that enforce the rules, it does not enforce them itself.',
        actionSpec: { kind: 'tx', record: 'CO|1|<COMPANYID>|<MANIFEST_B64>',
          anchors: ['#COMPANIES', '#tag_co_<COMPANYID>'],
          extract: [{ key: 'manifestTxid', from: 'txid' }] } },
      { ref: 'n9', type: 'workflow', title: 'Announce to the founders', parentRef: 'n8',
        actionSpec: { kind: 'notify', to: ['<ADDR:f1>', '<ADDR:f2>', '<ADDR:f3>'],
          body: 'The company is set up. Charter signed, vesting and treasury deployed, manifest TX: {{ctx.manifestTxid}}' } },
    ],
    links: [
      // Full depends_on chain — see tpl_task_bid_payout's comment: _topoSort front-loads any link-less node into its initial ready queue, which is how a payout once compiled before the bid that named its … (templates archive §T22)
      { fromRef: 'n2', toRef: 'n1', kind: 'depends_on' },
      { fromRef: 'n3', toRef: 'n2', kind: 'depends_on' },
      { fromRef: 'n4', toRef: 'n2', kind: 'depends_on' },
      { fromRef: 'n5', toRef: 'n4', kind: 'depends_on' },
      { fromRef: 'n6', toRef: 'n5', kind: 'depends_on' },
      { fromRef: 'n7', toRef: 'n6', kind: 'depends_on' },
      { fromRef: 'n8', toRef: 'n7', kind: 'depends_on' },
      { fromRef: 'n9', toRef: 'n8', kind: 'depends_on' },
    ],
  });

  /* ── 26. Company decision — weighted vote → treasury payment — The counterpart to #25: one spending decision, taken the way the charter says it is taken, and executed by the covenant rather than by … (templates archive §T23) */
  T.push({
    id: 'tpl_company_decision', icon: '🗳', category: 'Team',
    manualFields: [
      'Share ticker (<TICKER>) — the BSV-20 ticker the shares are denominated in',
      'Treasury vault txid (vaultInstanceTxid on the payment step)',
      'Vote threshold (quorum.minWeight) — 5001 of 10000 = a simple majority',
    ],
    title: 'Company decision (weighted vote → treasury payout)',
    desc: 'A spending proposal any shareholder can open, decided by a vote weighted by how many shares each voter holds, and paid out of the treasury vault — which refuses anything outside its allowlist or over its cap even if the runner is asked to. ⚠️ Weight is read when the vote is counted, so shares sold mid-vote carry their weight with them; a fixed snapshot is stage 2 of the company plan.',
    placeholders: [
      { token: '<ADDR:f1>', label: 'Shareholder 1 (address)' },
      { token: '<ADDR:f2>', label: 'Shareholder 2 (address)' },
      { token: '<ADDR:f3>', label: 'Shareholder 3 (address)' },
    ],
    nodes: [
      { ref: 'n1', type: 'workflow', title: 'Proposal (any shareholder)',
        note: 'Edit tab: set actor.token.assetId to the real share ticker. Any address holding at least one share may open a proposal — that is what makes this a shareholder right rather than a board privilege.',
        actionSpec: { kind: 'form_input',
          actor: { kind: 'token_holder', token: { proto: 'bsv20', assetId: '<TICKER>', min: 1 } },
          fields: [
            { key: 'question', label: 'Proposal', type: 'text' },
            { key: 'payee', label: 'Payee (address) — must already be on the treasury allowlist', type: 'text' },
            { key: 'amount', label: 'Amount (sats)', type: 'number' },
          ],
          extract: [
            { key: 'question', from: 'recjson_b64', field: 7, path: 'question' },
            { key: 'payee', from: 'recjson_b64', field: 7, path: 'payee' },
            { key: 'amount', from: 'recjson_b64', field: 7, path: 'amount' },
          ] } },
      { ref: 'n2', type: 'workflow', title: 'Shareholders vote (by weight)', parentRef: 'n1',
        note: 'quorum.min is the head count (at least one signer), quorum.minWeight is the real gate: the summed share balance of everyone who approved must reach it. Both executors evaluate this — server.mjs actorDoneMet and shell.js _evalActorDoneWaitCondition.',
        actionSpec: { kind: 'approval', note: 'Vote on the submitted proposal',
          actor: { kind: 'group',
            group: { name: 'Shareholders', members: ['<ADDR:f1>', '<ADDR:f2>', '<ADDR:f3>'] },
            quorum: { min: 1, weightBy: { tick: '<TICKER>' }, minWeight: 5001 } } } },
      { ref: 'n3', type: 'workflow', title: 'Pay from the treasury', parentRef: 'n2',
        note: 'Edit tab: paste the PolicyVault txid from the setup process into vaultInstanceTxid (blank compiles and previews fine; publishing refuses). The payee must be on the vault allowlist and the amount within its per-tx and per-period caps — the script checks all three, so a compromised runner cannot overpay or pay a stranger.',
        actionSpec: { kind: 'payment', rail: 'vault', toAddr: '{{ctx.payee}}', sats: '{{ctx.amount}}',
          vaultInstanceTxid: '' } },
      { ref: 'n4', type: 'workflow', title: 'Announce the outcome', parentRef: 'n3',
        actionSpec: { kind: 'notify', to: ['<ADDR:f1>', '<ADDR:f2>', '<ADDR:f3>'],
          body: 'Shareholder decision executed: {{ctx.question}} — {{ctx.amount}} sat to {{ctx.payee}}. TX: {{prev.txid}}' } },
    ],
    links: _chain(4),
  });


  window.BitClawMindmapTemplates = T;
})();
