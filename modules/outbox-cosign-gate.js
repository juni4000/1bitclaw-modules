/**
 * outbox-cosign-gate.js — Фаза 3.1 (aaa-platform-master-plan-2026-08-10.md).
 *
 * Additive multisig gate for the OWNER's own Outbox: a draft above a
 * configured sats threshold is redirected into a multisigpayment.unlock
 * cosign draft instead of broadcasting with a single key. Reuses the
 * EXISTING multisigpayment execKey (AUTH_CLASS 'owner', verifiedTxid — one
 * of only two execKeys in the whole 228-method catalog proven by a real
 * mainnet spend) — this file adds no new contract, no new cryptography,
 * only the policy plumbing to route a draft through it.
 *
 * WIRED IN (2026-08-10, after implementation review). Three call sites:
 *   - shell.js broadcastDraft — awaits _loadGuardModule('outbox-cosign-gate.js')
 *     then calls checkAndRedirect; a redirect parks the original at 'blocked'
 *     with meta.materializedDraftId, never leaving it stuck mid-status.
 *   - core.js autoprocess — skips (does NOT redirect) anything over the
 *     threshold, with an inline equivalent of requiresCosign so an unloaded
 *     module cannot be mistaken for "no threshold set".
 *   - shell.js _loadGuardModule — the <script src> injection itself. This file
 *     is NOT a BitClawV2Modules entry, so _loadModule()/__BC_CDN_HOTFIX__ do
 *     not reach it; c241af7 wired the call sites but not the load, which made
 *     the whole gate a silent no-op in production for as long as it shipped.
 *     If you add another consumer, load it the same way.
 *
 * Design constraints this file honors:
 *   - Zero behavior change when requireCosignAboveSats is 0/unset (the
 *     default) — every existing wallet keeps today's single-key flow
 *     byte-for-byte.
 *   - No new signing code: buildCosignDraft delegates TX construction to
 *     bc.scrypt's existing recipe interpreter, the same path Contracts/
 *     wf-invite already use for every other execKey.
 *   - multisigpayment.unlock is a FIXED 3-of-3 ABI shape (Sig[3]/PubKey[3],
 *     addresses baked at deploy time) — this gate does not attempt to
 *     generalize to arbitrary M-of-N; that would mean a different contract
 *     (statefulmultisig, already in the catalog with a mutable signer set)
 *     and a separate, larger piece of work.
 */
(function () {
  'use strict';

  // 2026-08-11, first live run (session-deploy-and-live-wallet-verification):
  // requiresCosign() originally read ONLY item.sats. Every real payment-shaped
  // draft this codebase produces (wallet_payment via shell.js sendPayment,
  // mindmap_payment/payment_split via mindmap.js) sets item.sats to a literal
  // 0 and carries the REAL amount in paymentOutputs[] instead — the same
  // "draft.sats stays 0, the real number is elsewhere" convention mindmap.js's
  // own _previewCompile already documents and sums. That made the gate a
  // structural no-op for every draft type an operator would actually try to
  // cosign-protect: it silently OFF for every case, not one it happened to
  // miss. Invisible offline because the unit test (local-test/outbox-cosign-
  // social-recovery-test.mjs) constructed fixtures as bare {sats: N} objects
  // — a shape no real code path in this app produces — so it never exercised
  // the mismatch. Found live: a real 2000-sat "Send BSV" draft, threshold
  // 1000, broadcast as a normal single-key payment with zero redirect.
  function _draftSats(item) {
    const base = Number((item && item.sats) || 0);
    const outputs = Array.isArray(item && item.paymentOutputs)
      ? item.paymentOutputs.reduce((s, o) => s + (Number(o && o.sats) || 0), 0)
      : 0;
    const payees = Array.isArray(item && item.meta && item.meta.payees) ? item.meta.payees.reduce((s, o) => s + (Number(o && o.satoshis) || 0), 0) : 0;
    // meta.escrowOutput and meta.payees are real payments too (core.js autoprocess._paysOut counts the same places).
    return base + outputs + payees + (Number(item && item.meta && item.meta.escrowOutput && item.meta.escrowOutput.satoshis) || 0);
  }

  // 2026-08-11, same live run as the _draftSats fix above: buildCosignDraft
  // assumed window.bc_scrypt_lib was already on the page and threw
  // "buildDeploy unavailable" otherwise — true only if the operator had
  // separately visited Contracts/MindMap/DNS/Taskboard earlier in the SAME
  // session (every other caller loads it themselves, contracts.js's own
  // ensureScryptLib()). The one path this gate exists to protect —
  // Wallet → Send BSV → Outbox → Broadcast — never visits any of those
  // pages, so the redirect reliably threw instead of working for exactly
  // the user journey it was built for. Same <script src> + cache-buster +
  // existing-tag-poll pattern as contracts.js's ensureScryptLib() and
  // shell.js's _loadGuardModule (this file's own loader) — duplicated, not
  // imported, because each is a separate browser IIFE closure.
  let _scryptLibLoadPromise = null;
  function _ensureScryptLib() {
    if (window.bc_scrypt_lib) return Promise.resolve(window.bc_scrypt_lib);
    if (_scryptLibLoadPromise) return _scryptLibLoadPromise;
    _scryptLibLoadPromise = new Promise((resolve) => {
      const existing = document.querySelector('script[src*="scrypt-lib.js"]');
      if (existing) {
        const t0 = Date.now();
        const poll = () => {
          if (window.bc_scrypt_lib || Date.now() - t0 > 8000) { resolve(window.bc_scrypt_lib || null); return; }
          setTimeout(poll, 100);
        };
        poll();
        return;
      }
      const s = document.createElement('script');
      s.onload = () => resolve(window.bc_scrypt_lib || null);
      s.onerror = () => resolve(null);
      Promise.resolve(window.__bcModVer?.('/modules/scrypt-lib.js') ?? '').then((ver) => {
        s.src = '/modules/scrypt-lib.js' + (ver || '');
        document.head.appendChild(s);
      });
    });
    return _scryptLibLoadPromise;
  }

  // 2026-08-11, same live run: loading scrypt-lib.js was step one — even
  // with it loaded, buildDeploy('multisigpayment', ...) still threw "No
  // adapter found", because the individual per-contract adapter file
  // (window.BitClawScryptAdapters, populated by <script>-loading
  // scrypt-adapters2/<stem>-adapter.js) was ALSO never fetched outside the
  // Contracts UI's own Browse-and-install flow. The catalog/execKey name
  // this gate uses, 'multisigpayment', doesn't even map to the right on-disk
  // stem through contracts.js's own candidate generator (fixed there too,
  // ADAPTER_FILE_OVERRIDES — see that file's comment) — the real file is
  // scrypt-adapters2/multiSig-adapter.js (CONTRACT:'MultiSigPayment').
  // getAdapter()'s lenient case/punctuation-insensitive matching (scrypt-
  // lib.js bestMatchingAdapter) resolves 'multisigpayment' to it correctly
  // ONCE it's in memory — loading it under the right filename is the only
  // missing piece. Fixed contract, fixed filename: no candidate-guessing
  // needed here, unlike contracts.js's generic multi-contract loader.
  let _adapterLoadPromise = null;
  function _ensureMultisigPaymentAdapter() {
    const scryptLib = window.bc_scrypt_lib;
    if (scryptLib?.getAdapter?.('multisigpayment')) return Promise.resolve(true);
    if (_adapterLoadPromise) return _adapterLoadPromise;
    const stem = 'multiSig';
    _adapterLoadPromise = (async () => {
      for (const dir of ['scrypt-adapters2', 'scrypt-adapters']) {
        const src = `/modules/${dir}/${stem}-adapter.js`;
        const ver = await Promise.resolve(window.__bcModVer?.(src) ?? '');
        if (ver === null) continue; // not in this deploy's manifest — skip, don't 404-probe
        const ok = await new Promise((resolve) => {
          if (document.querySelector(`script[src^="${src}"]`)) { resolve(true); return; }
          const s = document.createElement('script');
          s.src = src + (ver || '');
          s.onload = () => resolve(true);
          s.onerror = () => resolve(false);
          document.head.appendChild(s);
        });
        if (ok && window.bc_scrypt_lib?.getAdapter?.('multisigpayment')) return true;
      }
      return false;
    })();
    return _adapterLoadPromise;
  }

  window.BitClawCosignGate = {
    /**
     * True if `item` should be routed through cosign instead of a direct
     * single-key broadcast. Pure — reads policy, writes nothing.
     * @param {{sats?: number, paymentOutputs?: Array<{sats?: number}>}} item
     *   - an outbox draft (or autoprocess candidate). The real amount for a
     *   payment-shaped draft (wallet_payment, mindmap_payment,
     *   payment_split) lives in paymentOutputs[], NOT item.sats (which those
     *   draft types set to a literal 0) — see _draftSats above.
     * @param {{caps?: {requireCosignAboveSats?: number}}} policy - the object
     *   bc.settings.getPolicy() returns: caps live directly on it (policy.caps),
     *   there is no extra .global nesting (core.js:8649 already reads it this
     *   way — `policy.global.caps.*` would silently read undefined forever,
     *   since getPolicy() resolves per_entity/global BEFORE returning, it
     *   doesn't hand back the {global,per_entity} wrapper itself)
     */
    requiresCosign(item, policy) {
      // A cosign draft carries the SAME sats amount as the payment it
      // replaced (by construction — buildCosignDraft has to preserve it) —
      // without this check, requiresCosign says true about its own output,
      // and checkAndRedirect would redirect the cosign draft into a second
      // cosign draft, into a third, forever, instead of ever letting the
      // operator actually broadcast one. meta.cosignReason is the exact
      // marker buildCosignDraft stamps on its own output for this reason.
      // Found live 2026-08-11: the FIRST redirect worked exactly as
      // designed (original parked 'blocked', real cosign draft appeared)
      // and broadcasting THAT draft silently produced a second one instead.
      if (item && item.meta && item.meta.cosignReason === 'outbox_policy.requireCosignAboveSats') return false;
      const threshold = Number(policy && policy.caps && policy.caps.requireCosignAboveSats || 0);
      if (!(threshold > 0)) return false;
      const sats = _draftSats(item);
      return sats > threshold;
    },

    /**
     * Builds a multisigpayment.unlock-backed draft that pays out the item's
     * real amount (_draftSats(item) — item.sats OR paymentOutputs, whichever
     * carries it for this draft type) instead of a plain single-key spend.
     * Does NOT broadcast — returns a
     * draft object the caller queues via bc.outbox.addDraft, same as every
     * other executor-produced draft in this codebase.
     *
     * @param {object} item - the original draft being redirected
     * @param {object} opts
     * @param {string[]} opts.addresses - exactly 3 addresses (owner + cosigners),
     *   configured once in Policy → Spend Caps, not per-transaction
     * @param {object} opts.bc - the bitclaw services object (ctx.bitclaw)
     */
    async buildCosignDraft(item, opts) {
      const addresses = opts && opts.addresses;
      if (!Array.isArray(addresses) || addresses.length !== 3) {
        throw new Error('multisig cosign requires exactly 3 configured addresses (multisigpayment.unlock is a fixed 3-of-3 ABI shape) — set cosignAddresses in Policy → Spend Caps');
      }
      // NOT bc.scrypt — that alias is never wired up anywhere (checked:
      // shell.js/core.js reference neither `.scrypt` nor `bc_scrypt_lib`).
      // Every real caller of this service (contracts.js, mindmap.js, dns.js,
      // taskboard.js, ...) reaches it via the global window.bc_scrypt_lib
      // directly — matching that, not the assumption this file shipped with.
      // _ensureScryptLib() (not a bare window.bc_scrypt_lib read): the Wallet
      // → Send BSV → Outbox → Broadcast path this gate protects never visits
      // a page that loads scrypt-lib.js on its own — see that function's
      // comment.
      const scryptLib = await _ensureScryptLib();
      if (!scryptLib || typeof scryptLib.buildDeploy !== 'function') {
        throw new Error('window.bc_scrypt_lib.buildDeploy unavailable — cannot build the cosign draft');
      }
      // 2026-08-11, same live run: loading the script is not the same as
      // initializing it — scrypt-lib.js's own buildDeploy reads
      // walletContext(this._bc), and this._bc is set ONLY by .init(bc)
      // (contracts.js calls it right after its own ensureScryptLib()
      // resolves, twice, at both of its call sites). Skipping it here threw
      // "Wallet not connected — cannot deploy." even with a real connected
      // wallet, because this._bc was simply undefined. Only call it if
      // unset — re-running init() would reload the adapter registry from
      // cache and re-verify hashes for no reason on a page that already did.
      if (!scryptLib._bc && opts.bc) await scryptLib.init(opts.bc);
      // The library alone isn't enough — the specific 'multisigpayment'
      // adapter file also has to be loaded into window.BitClawScryptAdapters
      // before buildDeploy can find it. See _ensureMultisigPaymentAdapter's
      // comment for why this is a second, separate loading step.
      if (!(await _ensureMultisigPaymentAdapter())) {
        throw new Error('multiSig-adapter.js failed to load — cannot build the cosign draft (network or CDN issue; retry)');
      }
      // MultiSigPayment.addresses is Ripemd160[3] (guide-en/MultiSigPayment.json:
      // "the pubkey-hashes (20 bytes / 40 hex chars each)"), NOT base58 — but
      // Policy → Spend Caps' cosignAddresses field is exactly the kind of UI
      // an operator types real addresses into, and coerceValue does not
      // convert array-typed constructor values (scrypt-lib.js:554 passes
      // arrays through unchanged, by design — array-shape corruption from
      // stringifying was itself a past live-tested bug, see that comment).
      // Convert here, once, where the base58-vs-pkh domain knowledge for
      // THIS contract actually lives — not in the generic buildDeploy.
      const addressesPkh = addresses.map(a => scryptLib.addrToPkh(a));
      const sats = _draftSats(item);
      return scryptLib.buildDeploy('multisigpayment', { addresses: addressesPkh }, {
        outputSats: sats,
        label: 'Cosign required: ' + (item.record || item.plannedActionKind || 'draft') + ' (' + sats + ' sat > threshold)',
        meta: {
          originalDraftId: item.id,
          cosignReason: 'outbox_policy.requireCosignAboveSats',
          originalPlannedActionKind: item.plannedActionKind || null,
        },
      });
    },

    /**
     * Integration point for core.js's _broadcastItem and shell.js's
     * broadcastDraft. Call BEFORE the plannedActionKind dispatch chain — if
     * this returns non-null, the caller must stop and surface the returned
     * draft to the user instead of continuing with a single-key broadcast.
     * Returns null (no-op) whenever the feature is off or the draft is
     * under threshold — safe to call unconditionally once wired in.
     *
     * @param {object} item - the draft about to be broadcast
     * @param {{bitclaw?: object, bc?: object}} ctx - either shell's `bc` object
     *   directly or a wrapper exposing it as .bitclaw/.bc (matches how both
     *   call sites already reference their services object under different
     *   local names)
     */
    async checkAndRedirect(item, ctx) {
      // No self-redirect guard needed here directly — requiresCosign()
      // (called below) already refuses a cosign draft's own output via its
      // meta.cosignReason check, which covers this call site AND core.js's
      // inline autoprocess fallback (both call requiresCosign, not this
      // function) with one rule instead of two copies to keep in sync.
      const bc = (ctx && (ctx.bitclaw || ctx.bc)) || null;
      if (!bc || !bc.settings || typeof bc.settings.getPolicy !== 'function') return null;
      const policy = (await bc.settings.getPolicy(item.entityId || item.plannedActionKind || 'default').catch(function () { return null; })) || {};
      if (!this.requiresCosign(item, policy)) return null;
      const addresses = policy && policy.caps && policy.caps.cosignAddresses;
      if (!Array.isArray(addresses) || addresses.length !== 3) {
        throw new Error('Draft exceeds requireCosignAboveSats (' + (policy.caps.requireCosignAboveSats) + ' sat) but no cosignAddresses configured in policy — set 3 addresses in Policy → Spend Caps before this can broadcast.');
      }
      return this.buildCosignDraft(item, { addresses: addresses, bc: bc });
    },
  };
})();
