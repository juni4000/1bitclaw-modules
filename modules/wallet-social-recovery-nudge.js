/**
 * wallet-social-recovery-nudge.js — Фаза 3.2 (aaa-platform-master-plan-
 * 2026-08-10.md). Optional social-recovery setup offered right after a
 * brand-new WIF is generated and confirmed saved — same "first-run
 * hardening" moment shell.js's connectGeneratedWif() already uses for the
 * passphrase-at-rest nudge (docs/optimization-plan.md §2.6), same
 * dismissible-but-not-by-accident pattern.
 *
 * Why this matters: aaa-gap-analysis-2026-08-05.md named key loss "the
 * single biggest risk for a product that holds money" — one WIF in one
 * browser, no recovery path. deploy/scrypt-sources/socialrecovery.ts is a
 * complete, already-compiled contract (5 guardians, 3-of-5 threshold) that
 * solves exactly this, and it sat unused for onboarding because nothing
 * ever offered it at the moment it matters — the 10 seconds after a user
 * just generated a wallet and is thinking about what happens if they lose
 * it.
 *
 * ⚠️ NOT WIRED IN YET. Safe to load (does nothing unless called). Wiring
 * means one call from shell.js's connectGeneratedWif(), in the SAME spot
 * the passphrase modal already hooks in (_afterPassphraseStep) — see the
 * bottom of this file for the exact integration snippet. Deferred to a
 * session with live-test access for the same reason as the cosign gate
 * (outbox-cosign-gate.js): connectGeneratedWif() is the wallet-connection
 * critical path, and a change there deserves a live click-through, not
 * just a read-through.
 *
 * The recovery path itself stays entirely browser/human — socialrecovery.
 * unlock and updateSigningPubKey both require a guardian signature
 * (authClass 'participant'), which is correct: recovery IS the human
 * procedure, not a gap to make headless (see docs/reference/guarantor-
 * readiness-checklist.md).
 */
(function () {
  'use strict';

  const N_GUARDIANS = 5;
  const GUARDIAN_THRESHOLD = 3;

  // 2026-08-11 (session-deploy-and-live-wallet-verification): same two-step
  // loading gap found live in outbox-cosign-gate.js's buildCosignDraft —
  // window.bc_scrypt_lib and the specific per-contract adapter file are both
  // lazy-loaded and NEITHER is guaranteed present just because this file is.
  // Not yet reachable from any live UI path (buildDeployDraft is "NOT WIRED
  // IN YET" per the file header), but fixed now rather than left to repeat
  // the same multi-run live-debugging cycle whenever it does get wired.
  //
  // buildDeploy is called below with the lowercase execKey-style name
  // 'socialrecovery' — canonicalContractName('socialrecovery') has no
  // CONTRACT_NAME_ALIASES entry so it passes through unchanged, and the
  // generated stem 'socialrecovery' (all lowercase) does NOT match the real
  // on-disk file, scrypt-adapters2/socialRecovery-adapter.js (capital R) —
  // same class of case-sensitive-URL mismatch as multisigpayment/multiSig,
  // just not yet reported anywhere because the Contracts UI calls this
  // adapter by its properly-cased catalog name ('SocialRecovery'), never by
  // this file's lowercase execKey spelling.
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

  let _adapterLoadPromise = null;
  function _ensureSocialRecoveryAdapter() {
    if (window.bc_scrypt_lib?.getAdapter?.('socialrecovery')) return Promise.resolve(true);
    if (_adapterLoadPromise) return _adapterLoadPromise;
    const stem = 'socialRecovery';
    _adapterLoadPromise = (async () => {
      for (const dir of ['scrypt-adapters2', 'scrypt-adapters']) {
        const src = `/modules/${dir}/${stem}-adapter.js`;
        const ver = await Promise.resolve(window.__bcModVer?.(src) ?? '');
        if (ver === null) continue;
        const ok = await new Promise((resolve) => {
          if (document.querySelector(`script[src^="${src}"]`)) { resolve(true); return; }
          const s = document.createElement('script');
          s.src = src + (ver || '');
          s.onload = () => resolve(true);
          s.onerror = () => resolve(false);
          document.head.appendChild(s);
        });
        if (ok && window.bc_scrypt_lib?.getAdapter?.('socialrecovery')) return true;
      }
      return false;
    })();
    return _adapterLoadPromise;
  }

  window.BitClawSocialRecoveryNudge = {
    N_GUARDIANS: N_GUARDIANS,
    GUARDIAN_THRESHOLD: GUARDIAN_THRESHOLD,

    /**
     * Validates a candidate guardian address list before deploy. Pure —
     * no chain access, no signing. Returns {ok:true} or {ok:false, error}.
     * @param {string[]} addresses - candidate guardian addresses
     * @param {string} ownerAddr - the wallet's own address (must not appear
     *   among its own guardians — defeats the purpose of an independent quorum)
     */
    validateGuardians(addresses, ownerAddr) {
      if (!Array.isArray(addresses) || addresses.length !== N_GUARDIANS) {
        return { ok: false, error: 'Exactly ' + N_GUARDIANS + ' guardian addresses required (SocialRecovery.N_GUARDIANS is fixed at deploy time, not configurable per-instance).' };
      }
      const seen = new Set();
      for (const a of addresses) {
        if (typeof a !== 'string' || a.length < 25) {
          return { ok: false, error: 'Invalid address: ' + a };
        }
        if (a === ownerAddr) {
          return { ok: false, error: 'A guardian cannot be the wallet\'s own address — that defeats the independent-quorum guarantee.' };
        }
        if (seen.has(a)) {
          return { ok: false, error: 'Duplicate guardian address: ' + a };
        }
        seen.add(a);
      }
      return { ok: true };
    },

    /**
     * Builds (does not broadcast) the SocialRecovery deploy draft. Delegates
     * to window.bc_scrypt_lib's existing recipe interpreter — no new
     * TX-building code, same pattern as outbox-cosign-gate.js's buildCosignDraft.
     * @param {object} opts
     * @param {string} opts.signingPubKeyHex - the wallet's own current signing pubkey
     * @param {string[]} opts.guardianPubKeys - 5 guardian pubkeys (NOT addresses —
     *   the contract's constructor takes PubKey[5], caller must have collected
     *   pubkeys, not just addresses, from each guardian ahead of time)
     * @param {object} [opts.bc] - the bitclaw services object; used to
     *   initialize scrypt-lib.js if it isn't already (falls back to
     *   window.__v3?.bc if omitted)
     */
    async buildDeployDraft(opts) {
      const guardianPubKeys = opts && opts.guardianPubKeys;
      const signingPubKeyHex = opts && opts.signingPubKeyHex;
      if (!Array.isArray(guardianPubKeys) || guardianPubKeys.length !== N_GUARDIANS) {
        throw new Error('Exactly ' + N_GUARDIANS + ' guardian public keys required.');
      }
      if (!signingPubKeyHex) throw new Error('signingPubKeyHex required — this wallet\'s own current public key.');
      // NOT bc.scrypt — never wired up anywhere (see outbox-cosign-gate.js's
      // matching comment). Every real caller reaches this service through
      // the global window.bc_scrypt_lib directly. _ensureScryptLib()/
      // _ensureSocialRecoveryAdapter(), not a bare read — see their comments.
      const scryptLib = await _ensureScryptLib();
      if (!scryptLib || typeof scryptLib.buildDeploy !== 'function') {
        throw new Error('window.bc_scrypt_lib.buildDeploy unavailable — cannot build the social-recovery deploy draft.');
      }
      // 2026-08-11 — same fix as outbox-cosign-gate.js's buildCosignDraft:
      // loading the script doesn't set this._bc, only .init(bc) does, and
      // buildDeploy's walletContext(this._bc) throws "Wallet not connected"
      // without it even with a real connected wallet. opts.bc is optional
      // (this file isn't wired to a live caller yet) — falls back to the
      // shell's own global the same way policy.js's bc() helper does.
      const bcSvc = (opts && opts.bc) || window.__v3?.bc;
      if (!scryptLib._bc && bcSvc) await scryptLib.init(bcSvc);
      if (!(await _ensureSocialRecoveryAdapter())) {
        throw new Error('socialRecovery-adapter.js failed to load — cannot build the social-recovery deploy draft (network or CDN issue; retry).');
      }
      return scryptLib.buildDeploy('socialrecovery', {
        signingPubKey: signingPubKeyHex,
        guardianPubKeys: guardianPubKeys,
      }, {
        label: 'Social recovery setup (' + GUARDIAN_THRESHOLD + '-of-' + N_GUARDIANS + ' guardians)',
        meta: { purpose: 'wallet_social_recovery_setup' },
      });
    },

    /**
     * Renders the offer panel HTML — dismissible (unlike the passphrase
     * modal, losing this offer is not itself a fund-loss risk the way
     * skipping passphrase protection can compound with browser compromise),
     * but framed with the same directness as the existing WIF-save warning
     * text right above it in the generateWif() panel.
     * @param {(guardianAddrs: string[]) => void} onSetupClick
     * @param {() => void} onSkipClick
     */
    renderOfferPanelHtml() {
      // "Set up now" opens Contracts (a real, existing route with a working
      // generic deploy form — socialRecovery-adapter.js is already installed
      // there) rather than a dedicated guided wizard: that wizard doesn't
      // exist yet (see file header) and an unregistered route name silently
      // falls back to 'home', so pointing at a made-up route would look like
      // a broken/dead button, not a "coming soon".
      //
      // 2026-08-11 (live-tested, session-deploy-and-live-wallet-verification)
      // — TWO STACKED BUGS, found and fixed in two separate passes:
      //
      // Bug 1 (fixed first, incompletely): "Set up now" called BOTH
      // __v3.navigate('contracts') AND window.__v3._afterRecoveryNudge()
      // (== shell.js's _proceedHome, which calls Router.navigate('home')) in
      // the same synchronous click handler, so a real home-navigation would
      // have won the race every time. Removing the _afterRecoveryNudge()
      // call from this button was the first fix.
      //
      // Bug 2 (the ACTUAL reason nothing happened, unmasked by fixing bug 1):
      // window.__v3 has no `navigate` method at all — shell.js only exposes
      // the short alias `nav(page, ...params)` (which itself calls the
      // internal Router.navigate). `__v3.navigate && __v3.navigate('contracts')`
      // therefore always evaluated the left side as undefined and
      // short-circuited — the button never navigated anywhere, before OR
      // after the bug-1 fix; bug 1 just changed what the (non-)navigation
      // looked like from the outside (home-bounce vs. dead stay-on-wallet).
      // Confirmed live with a 4-attempt debugging session: after fixing bug
      // 1 alone, a zero-money diagnostic (window.__v3.navigate === undefined,
      // window.location stuck on /wallet for 20+ seconds after the click)
      // caught bug 2 directly. Only "Skip for now" should reach the
      // completion flow; "Set up now" hands off to Contracts and stops —
      // the user is no longer on the wallet-gen panel either way, so nothing
      // is left half-finished by omitting it.
      return (
        '<div style="background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:10px;padding:14px;margin-top:10px">' +
          '<div style="font-size:12px;font-weight:700;color:var(--c-text);margin-bottom:6px">🛡 Optional: set up social recovery</div>' +
          '<div style="font-size:11.5px;color:var(--c-text2);line-height:1.5;margin-bottom:10px">' +
            'The WIF you just saved is the ONLY way into this wallet. If you lose it, funds are gone forever — there is no support ticket that fixes this. ' +
            'You can optionally deploy a SocialRecovery contract now: ' + GUARDIAN_THRESHOLD + ' of ' + N_GUARDIANS + ' people you choose can help you regain access if you lose this key. ' +
            'This costs a small on-chain deploy fee and requires collecting ' + N_GUARDIANS + ' guardian public keys from people you trust — opens Contracts, where SocialRecovery is ready to deploy (there is no dedicated setup wizard yet, just the general contract deploy form) — you can always do this later the same way.' +
          '</div>' +
          '<div style="display:flex;gap:8px">' +
            '<button onclick="__v3.nav && __v3.nav(\'contracts\');" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:8px 16px;cursor:pointer;font-size:12.5px">Set up now</button>' +
            '<button onclick="window.__v3 && window.__v3._afterRecoveryNudge && window.__v3._afterRecoveryNudge();" style="background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:7px;padding:8px 16px;cursor:pointer;font-size:12.5px">Skip for now</button>' +
          '</div>' +
        '</div>'
      );
    },
  };
})();

/*
 * ── Wired in 2026-08-10 — see shell.js connectGeneratedWif() ──────────────
 * NOT a one-line insertAdjacentHTML after the fact: _afterPassphraseStep
 * originally called Router.navigate('home') immediately, which tears down
 * v3-wif-gen-panel — appending into it AFTER that point (the shape this
 * comment used to suggest) would build DOM nobody ever sees. The actual
 * fix restructures the completion callback: the nudge panel replaces
 * v3-wif-gen-panel's content BEFORE navigating home, and both of its
 * buttons (via window.__v3._afterRecoveryNudge) lead to the same
 * banner+navigate+QR continuation that used to run unconditionally.
 *
 * A guided setup wizard that collects 5 guardian pubkeys and calls
 * buildDeployDraft() directly is still separate follow-up work (this file
 * provides the building blocks: validateGuardians, buildDeployDraft) —
 * "Set up now" opens the general Contracts deploy form instead (real,
 * already-installed adapter, just not a purpose-built flow).
 */
