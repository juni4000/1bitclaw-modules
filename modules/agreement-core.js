/**
 * agreement-core.js — an agreement that cannot claim more than the mechanism does.
 *
 * P1 item 10 of docs/plans/business-platform-gaps-2026-09-25.md, and the
 * standing requirement from the company kit's own legal caveats:
 *
 *   "В UI и в подписываемом уставе — явная строка: какие пункты исполняет
 *    скрипт, какие — оракул/арбитр, а какие остаются обязательством вне цепи."
 *
 * The problem with writing that line by hand is that it is written once, while
 * the mechanism keeps moving: a method gets promoted, an oracle gets added, a
 * rail turns out not to be headless — and the paragraph in the signed document
 * still says what was true in the spring. So this file DERIVES it from
 * _readiness.json, the same manifest the executors are gated on. If a method
 * has no mainnet evidence, the agreement says so in the sentence a signer
 * reads, in their words, not in a tier name.
 *
 * Dual runtime, ONE copy (browser evals, Node requires) — the invoice-core
 * arrangement.
 *
 * ── What this is not ───────────────────────────────────────────────────────
 * Not legal advice, and it says so in every document it produces. It states
 * mechanically what the code does and does not do; whether that adds up to an
 * enforceable agreement in a given country is a question for a lawyer, and the
 * templates say that where a person will read it rather than in a footnote.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.bc_agreement = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Where a clause is really enforced. The three buckets the caveat asks for,
  // plus the one it implies: a clause nothing enforces at all.
  const ENFORCEMENT = {
    SCRIPT: 'script',       // the chain refuses the transaction if it is broken
    ORACLE: 'oracle',       // a named party signs a fact the script then trusts
    OFFCHAIN: 'offchain',   // a promise between people; the chain only records it
    UNPROVEN: 'unproven',   // there IS a script, but nothing has ever run it for real
  };

  /**
   * How a single contract method should be described to a signer.
   *
   * `entry` is one execKeys[...] object out of _readiness.json. Nothing is
   * inferred from the method's NAME — only from what the manifest records,
   * because the name is the part that flatters.
   */
  function classify(execKey, entry) {
    const key = String(execKey || '');
    if (!entry) {
      return {
        execKey: key, enforcement: ENFORCEMENT.OFFCHAIN, oracle: false, proven: false,
        line: `${key} — this clause has no mechanism behind it in this deployment. It is a promise between the parties; the chain records that it was agreed, nothing more.`,
      };
    }
    const risk = String(entry.riskClass || '');
    const tier = String(entry.tier || 'beta');
    const spends = (entry.evidence && Array.isArray(entry.evidence.spendTxids)) ? entry.evidence.spendTxids : [];
    const proven = !!(spends.length && entry.evidence.deployTxid);
    const oracle = risk === 'proof' || !!(entry.policy && entry.policy.oraclePolicyId);

    if (!proven) {
      return {
        execKey: key, enforcement: ENFORCEMENT.UNPROVEN, oracle, proven: false, tier,
        line: `${key} — a script for this clause exists and is checked offline, but it has never been executed on the live network in this deployment. Until it has, treat it as an intention rather than a guarantee.`,
      };
    }
    if (oracle) {
      return {
        execKey: key, enforcement: ENFORCEMENT.ORACLE, oracle: true, proven: true, tier,
        line: `${key} — the chain enforces this clause only once a named oracle signs the fact it depends on. The script cannot check that fact itself, so the parties are trusting whoever holds the oracle keys to state it honestly. Who that is must be named in this agreement.`,
      };
    }
    return {
      execKey: key, enforcement: ENFORCEMENT.SCRIPT, oracle: false, proven: true, tier,
      line: `${key} — enforced by the script itself: a transaction that breaks this clause is rejected by the network, not by anyone's goodwill. Proven on the live network (${spends.length} spend${spends.length === 1 ? '' : 's'} recorded).`,
    };
  }

  /**
   * The block that goes into the signed document.
   *
   * `clauses` is [{ text, execKey? }] — the human clause and, where one
   * exists, the method that carries it. Clauses with no execKey are exactly the
   * off-chain obligations the caveat wants named, so they are listed with the
   * rest rather than left out: the point is a complete picture, and the most
   * dangerous clause is the one a signer assumes the code is handling.
   */
  function enforcementBlock(clauses, readiness, opts) {
    const o = opts || {};
    const execKeys = (readiness && readiness.execKeys) || {};
    const rows = (Array.isArray(clauses) ? clauses : []).map(c => {
      const text = String((c && c.text) || '').trim();
      if (!c || !c.execKey) {
        return { text, execKey: null, enforcement: ENFORCEMENT.OFFCHAIN, oracle: false, proven: false,
          line: 'nothing in this system enforces this clause — it is an obligation between the parties, and the chain records only that it was agreed' };
      }
      const cls = classify(c.execKey, execKeys[String(c.execKey).toLowerCase()] || execKeys[c.execKey]);
      return { text, ...cls };
    });

    const by = (kind) => rows.filter(r => r.enforcement === kind);
    const counts = {
      script: by(ENFORCEMENT.SCRIPT).length,
      oracle: by(ENFORCEMENT.ORACLE).length,
      offchain: by(ENFORCEMENT.OFFCHAIN).length,
      unproven: by(ENFORCEMENT.UNPROVEN).length,
    };
    const oracleHolder = o.oracleHolder ? String(o.oracleHolder) : null;

    const lines = [];
    lines.push('WHAT ENFORCES WHAT');
    lines.push('');
    lines.push('This section is generated from what the software can actually do on the day this');
    lines.push('document was produced, not from what the clauses above promise. Read it before signing.');
    lines.push('');
    for (const [kind, title] of [
      [ENFORCEMENT.SCRIPT, 'Enforced by the blockchain itself'],
      [ENFORCEMENT.ORACLE, 'Enforced by the blockchain, but only after an oracle states a fact'],
      [ENFORCEMENT.UNPROVEN, 'Has a script, but that script has never run on the live network'],
      [ENFORCEMENT.OFFCHAIN, 'Not enforced by any mechanism — an obligation between the parties'],
    ]) {
      const group = by(kind);
      if (!group.length) continue;
      lines.push(`${title}:`);
      for (const r of group) {
        lines.push(`  · ${r.text || '(clause)'}`);
        lines.push(`    ${r.line}`);
      }
      lines.push('');
    }
    if (counts.oracle) {
      lines.push(oracleHolder
        ? `The oracle keys referred to above are held by: ${oracleHolder}. Every clause in that group depends on that party acting honestly; nothing in the script can compel it.`
        : 'WHO HOLDS THE ORACLE KEYS IS NOT STATED IN THIS DOCUMENT. Every clause in that group depends on whoever does. Name them before signing.');
      lines.push('');
    }
    lines.push('This is a description of software behaviour, not legal advice. Whether these');
    lines.push('clauses form an enforceable agreement where the parties live is a question for a');
    lines.push('lawyer in that jurisdiction. A record on a blockchain is evidence of what was');
    lines.push('agreed and what was executed; it is not a registered legal entity and does not');
    lines.push('by itself create one.');

    return { rows, counts, text: lines.join('\n') };
  }

  // ── Templates ──────────────────────────────────────────────────────────────
  // Deliberately short. A long template invites signing without reading, and
  // the part that matters most here is the generated block above — the part
  // that cannot drift away from the mechanism.
  const TEMPLATES = {
    services: {
      id: 'services', title: 'Services agreement',
      fields: ['client', 'provider', 'scope', 'amount', 'dueDays'],
      body: (f) => [
        `SERVICES AGREEMENT`, ``,
        `Between ${f.client || '[client]'} ("the Client") and ${f.provider || '[provider]'} ("the Provider").`, ``,
        `1. Work. The Provider will carry out: ${f.scope || '[scope of work]'}.`,
        `2. Payment. The Client will pay ${f.amount || '[amount]'} within ${f.dueDays || '30'} days of an invoice being issued.`,
        `3. Invoices. Each invoice is issued as a record on the blockchain with its own receiving address.`,
        `   Payment to that address is what settles it; no other confirmation is required from either side.`,
        `4. Ownership. Work delivered and paid for belongs to the Client.`,
        `5. Ending it. Either party may end this agreement with 14 days' notice. Work already done is still payable.`,
      ].join('\n'),
    },
    nda: {
      id: 'nda', title: 'Mutual NDA',
      fields: ['partyA', 'partyB', 'purpose', 'years'],
      body: (f) => [
        `MUTUAL NON-DISCLOSURE AGREEMENT`, ``,
        `Between ${f.partyA || '[party A]'} and ${f.partyB || '[party B]'}.`, ``,
        `1. Purpose. The parties will share confidential information in order to: ${f.purpose || '[purpose]'}.`,
        `2. Confidentiality. Neither party will disclose the other's confidential information to anyone else,`,
        `   or use it for anything other than the purpose above, for ${f.years || '3'} years from signing.`,
        `3. Exceptions. Information that is already public, was already known, or is required to be disclosed by law.`,
        `4. No licence. Sharing information grants no rights in it.`, ``,
        `Note on this document: signing it on chain proves WHO agreed and WHEN. It cannot prevent a`,
        `disclosure — no software can. Enforcement of this agreement is entirely outside the chain.`,
      ].join('\n'),
    },
    operating: {
      id: 'operating', title: 'Operating agreement',
      fields: ['company', 'members', 'ordinaryBps', 'qualifiedBps'],
      body: (f) => [
        `OPERATING AGREEMENT — ${f.company || '[company]'}`, ``,
        `1. Members. ${f.members || '[members and their shares]'}.`,
        `2. Ordinary decisions pass with ${f.ordinaryBps ? (Number(f.ordinaryBps) / 100) : 50}% of the shares in favour.`,
        `3. Decisions that change this agreement, issue new shares, or wind the company up require`,
        `   ${f.qualifiedBps ? (Number(f.qualifiedBps) / 100) : 75}%.`,
        `4. Voting weight is the share count in the published snapshot taken when the vote opened,`,
        `   not the balance at the time of counting — shares sold mid-vote do not move their weight.`,
        `5. Distributions are made to the holders in that same snapshot, in proportion to it.`,
        `6. A member who leaves keeps what has vested at the date they leave; the rest returns to the company.`,
      ].join('\n'),
    },
  };

  function listTemplates() {
    return Object.values(TEMPLATES).map(t => ({ id: t.id, title: t.title, fields: t.fields.slice() }));
  }

  /**
   * A complete document: the clauses, then the generated truth about them.
   * Returns { ok, text } — the text is what gets signed and what gets hashed,
   * so the enforcement block is INSIDE it rather than shown alongside. A block
   * that is displayed but not signed is a disclaimer nobody agreed to.
   */
  function renderAgreement(templateId, fields, clauses, readiness, opts) {
    const t = TEMPLATES[String(templateId || '')];
    if (!t) return { ok: false, error: `unknown template "${templateId}"` };
    const block = enforcementBlock(clauses || [], readiness, opts);
    const head = t.body(fields || {});
    const date = (opts && opts.date) ? String(opts.date) : new Date().toISOString().slice(0, 10);
    const text = [head, '', '─'.repeat(72), '', block.text, '', '─'.repeat(72), '', `Produced ${date}.`].join('\n');
    return { ok: true, text, block, template: { id: t.id, title: t.title } };
  }

  return { ENFORCEMENT, classify, enforcementBlock, listTemplates, renderAgreement, TEMPLATES };
});
