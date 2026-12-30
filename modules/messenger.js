// BitClaw messenger.js v0.3
// Native messenger shell: left tree, native center router, contextual inspector.
// Free-plan path: Cloudflare workers are transport/signaling only.
// Legacy chain-heavy sync remains available explicitly via messenger_lab until migrated.

(function () {
    const MODULE_ID = 'messenger';
    const ROOT_ID = 'bitclaw-messenger-module';
    const STYLE_ID = 'bitclaw-messenger-module-style';

    const SETTINGS_KEY = 'bitclaw_messenger_settings_v1';
    const SESSION_KEY = 'bitclaw_messenger_wallets_session';
    const LOCAL_KEY = 'bitclaw_messenger_wallets_local';
    const SENT_KEY = 'bitclaw_messenger_sent_bt_v1';
    const INVITE_SENT_KEY = 'bitclaw_messenger_sent_invites_v1';
    const INBOX_CACHE_KEY = 'bitclaw_messenger_inbox_cache_v1';
    const WOC = 'https://api.whatsonchain.com/v1/bsv/main';
    // Keep the current APP_ID compatible with records already created by messenger_lab
    // until native send/invite flows completely replace that page.
    const APP_ID = 'messenger_lab_v1';
    const ANCHOR_XPUB = 'xpub6Cw7jWk62shLevzzz8TeVjvBVpHAPVdBt3Zsgn7QFxo4KkMJCToN1U4b4ZbfLmYxuZsQXi6HwtniC9xBssopF8AWJu5g49fNhnu7GrPpLxj';

    const DEFAULT_SETTINGS = {
        chatRelayUrl: 'wss://bitclaw-p2p-chat-production.neliop731.workers.dev/chat',
        signalRelayUrl: 'wss://bitclaw-p2p-chat-production.neliop731.workers.dev/chat',
        presenceRelayUrl: 'wss://bitclaw-p2p-chat-production.neliop731.workers.dev/chat',
        allowUnknownMessages: false,
        allowUnknownCalls: false,
        allowUnknownInvites: true,
        requirePolicyForCall: true,
        messageFallbackToChain: true,
        policyTokenTtlSeconds: 300
    };

    const TREE = [
        { id: 'wallet', label: 'Wallet', icon: '🗝️' },
        { id: 'profiles', label: 'Profiles', icon: '👤' },
        { id: 'chats', label: 'Chats', icon: '💬' },
        { id: 'people', label: 'People', icon: '🫂' },
        { id: 'channels', label: 'Channels', icon: '🛰️' },
        { id: 'invites', label: 'Invites', icon: '✉️' },
        { id: 'access', label: 'Access', icon: '🔐' },
        { id: 'calls', label: 'Calls', icon: '📞' },
        { id: 'technical', label: 'Technical', icon: '🧪' },
        { id: 'settings', label: 'Settings', icon: '⚙️' }
    ];

    const S = {
        settings: loadSettings(),
        wallets: [],
        activeWalletId: '',
        profiles: {},
        profileOrder: [],
        ownedProfileIds: [],
        activeProfileId: '',
        activeFolders: { contacts: [], groups: [], policies: [] },
        folderNodes: {},
        workspaceDebug: [],
        ekGrants: {},
        ekRevokes: {},
        apps: {},
        inboxMessages: [],
        scanCache: new Map(),
        txCache: new Map(),
        selectedNode: 'chats',
        selectedThreadId: '',
        selectedInviteId: '',
        selectedPersonId: '',
        selectedChannelId: '',
        selectedAccessGroupId: '',
        importText: '',
        composeText: '',
        encryptMessage: false,
        statusText: '',
        profileScanStatus: 'idle',
        inboxScanStatus: 'idle',
        workspaceStatus: 'idle',
        wocCooldownUntil: 0,
        syncPromise: null
    };

    function loadSettings() {
        try {
            const raw = localStorage.getItem(SETTINGS_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            return { ...DEFAULT_SETTINGS, ...(parsed || {}) };
        } catch (_) {
            return { ...DEFAULT_SETTINGS };
        }
    }

    function saveSettings() {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings));
    }

    function loadJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) {
            return fallback;
        }
    }

    function saveWallets(storage) {
        try {
            sessionStorage.setItem(SESSION_KEY, JSON.stringify(S.wallets));
            if (storage === 'local') localStorage.setItem(LOCAL_KEY, JSON.stringify(S.wallets));
            else localStorage.removeItem(LOCAL_KEY);
        } catch (_) {}
    }

    function loadWallets() {
        try {
            const raw = sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(LOCAL_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            S.wallets = Array.isArray(parsed) ? parsed : [];
            if (!S.activeWalletId && S.wallets.length) S.activeWalletId = S.wallets[0].id;
        } catch (_) {
            S.wallets = [];
        }
    }

    function activeWallet() {
        return S.wallets.find((wallet) => wallet.id === S.activeWalletId) || null;
    }

    function activeProfile() {
        return S.activeProfileId ? S.profiles[S.activeProfileId] || null : null;
    }

    function sentMessages() {
        return loadJson(SENT_KEY, []);
    }

    function sentInvites() {
        return loadJson(INVITE_SENT_KEY, []);
    }

    function saveJson(key, value) {
        localStorage.setItem(key, JSON.stringify(value));
    }

    function workspaceCacheStore() {
        return loadJson(INBOX_CACHE_KEY, {});
    }

    function loadWorkspaceCache(profileId) {
        const store = workspaceCacheStore();
        return profileId ? store[profileId] || null : null;
    }

    function saveWorkspaceCache(profileId, payload) {
        if (!profileId) return;
        const store = workspaceCacheStore();
        store[profileId] = {
            ts: Date.now(),
            inboxMessages: Array.isArray(payload?.inboxMessages) ? payload.inboxMessages : [],
            app: payload?.app || null
        };
        saveJson(INBOX_CACHE_KEY, store);
    }

    function nowIso() {
        return new Date().toISOString().slice(0, 19);
    }

    function resetWorkspaceState() {
        S.activeFolders = { contacts: [], groups: [], policies: [] };
        S.folderNodes = {};
        S.workspaceDebug = [];
        S.ekGrants = {};
        S.ekRevokes = {};
        S.apps = {};
        S.inboxMessages = [];
        S.selectedThreadId = '';
        S.selectedInviteId = '';
        S.selectedChannelId = '';
        S.selectedPersonId = '';
    }

    function clearWallets() {
        S.wallets = [];
        S.activeWalletId = '';
        S.profiles = {};
        S.profileOrder = [];
        S.ownedProfileIds = [];
        S.activeProfileId = '';
        resetWorkspaceState();
        S.scanCache.clear();
        S.txCache.clear();
        S.statusText = 'Wallet session cleared.';
        try {
            sessionStorage.removeItem(SESSION_KEY);
            localStorage.removeItem(LOCAL_KEY);
        } catch (_) {}
        render();
    }

    function sdkRoot() {
        if (window.bitclaw?.util?.sdk) return window.bitclaw.util.sdk;
        if (window.PrivateKey?.fromWif) return window;
        if (window.bsv?.PrivateKey?.fromWIF) return window.bsv;
        return null;
    }

    function hdRoot() {
        try {
            if (window.HD?.fromString) return window.HD;
            if (window.bitclaw?.util?.sdk?.HD?.fromString) return window.bitclaw.util.sdk.HD;
            if (window.bsvSdk?.HD?.fromString) return window.bsvSdk.HD;
        } catch (_) {}
        return null;
    }

    function txRoot() {
        return window.bitclaw?.util?.sdk || window.bsv || window;
    }

    function deriveAddrFromWif(wif) {
        const sdk = sdkRoot();
        const value = String(wif || '').trim();
        if (!value) throw new Error('WIF is empty');
        if (sdk?.PrivateKey?.fromWif) {
            const pk = sdk.PrivateKey.fromWif(value);
            return pk.toAddress().toString();
        }
        if (sdk?.PrivateKey?.fromWIF) {
            const pk = sdk.PrivateKey.fromWIF(value);
            return pk.toAddress().toString();
        }
        throw new Error('No BSV SDK available');
    }

    async function sha256Bytes(input) {
        const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
        if (window.bitclaw?.util?.sha256) return window.bitclaw.util.sha256(bytes);
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return new Uint8Array(digest);
    }

    function bytesToHex(bytes) {
        return Array.from(bytes || []).map((b) => b.toString(16).padStart(2, '0')).join('');
    }

    async function deriveChildAddress(wif, suffix) {
        const sdk = sdkRoot();
        const seed = await sha256Bytes(new TextEncoder().encode(String(wif || '') + String(suffix || '')));
        if (sdk?.PrivateKey?.fromString) {
            const pk = sdk.PrivateKey.fromString(bytesToHex(seed.slice(0, 32)), 'hex');
            return pk.toAddress().toString();
        }
        throw new Error('No BSV SDK available for derived address');
    }

    function pathToIndex(str) {
        let hash = 0;
        const value = String(str || '');
        for (let i = 0; i < value.length; i++) {
            hash = ((hash << 5) - hash) + value.charCodeAt(i);
            hash &= hash;
        }
        return Math.abs(hash) % 0x80000000;
    }

    function addressFromHashtag(tag) {
        try {
            if (window.bitclaw?.util?.addressFromHashtag) return window.bitclaw.util.addressFromHashtag(tag, ANCHOR_XPUB);
            const HD = hdRoot();
            if (!HD?.fromString) throw new Error('HD unavailable');
            const child = HD.fromString(ANCHOR_XPUB).deriveChild(pathToIndex(String(tag || '').replace('#', '')));
            return child.pubKey.toAddress().toString();
        } catch (_) {
            return '';
        }
    }

    function bitclawBridge() {
        try {
            if (window.bitclaw?.api) return window.bitclaw;
        } catch (_) {}
        return null;
    }

    async function wocFetch(path) {
        const bridge = bitclawBridge();
        if (S.wocCooldownUntil && Date.now() < S.wocCooldownUntil) {
            const secs = Math.max(1, Math.ceil((S.wocCooldownUntil - Date.now()) / 1000));
            throw new Error(`WOC cooling down for ${secs}s after rate limit`);
        }
        if (bridge?.api?.woc) {
            try {
                const response = await bridge.api.woc(path);
                if (response?.status === 429) {
                    S.wocCooldownUntil = Date.now() + 15000;
                    throw new Error('HTTP 429');
                }
                return response;
            } catch (error) {
                if (/429|rate limit|cooling down/i.test(String(error?.message || error))) {
                    S.wocCooldownUntil = Date.now() + 15000;
                }
                throw error;
            }
        }
        const response = await fetch(`${WOC}${path}`);
        if (response.status === 429) {
            S.wocCooldownUntil = Date.now() + 15000;
            throw new Error('HTTP 429');
        }
        return response;
    }

    async function fetchHistory(address, limit = 120) {
        const key = `history:${address}:${limit}`;
        if (S.scanCache.has(key)) return S.scanCache.get(key);
        let response;
        try {
            response = await wocFetch(`/address/${address}/history?limit=${limit}`);
        } catch (error) {
            if (/404/.test(String(error?.message || error))) {
                S.scanCache.set(key, []);
                return [];
            }
            throw error;
        }
        if (response.status === 404) {
            S.scanCache.set(key, []);
            return [];
        }
        const json = await response.json();
        const rows = Array.isArray(json) ? json : [];
        S.scanCache.set(key, rows);
        return rows;
    }

    async function fetchTxHex(txid) {
        if (S.txCache.has(txid)) return S.txCache.get(txid);
        const response = await wocFetch(`/tx/${txid}/hex`);
        const text = (await response.text()).trim().replace(/^"|"$/g, '');
        S.txCache.set(txid, text);
        return text;
    }

    function extractOpReturnRecords(txHex) {
        const results = [];
        const bytes = String(txHex || '').match(/.{2}/g);
        if (!bytes) return results;
        for (let i = 0; i < bytes.length - 1; i++) {
            if (!((bytes[i] === '00' && bytes[i + 1] === '6a') || bytes[i] === '6a')) continue;
            let cursor = bytes[i] === '00' ? i + 2 : i + 1;
            if (cursor >= bytes.length) continue;
            const push = parseInt(bytes[cursor], 16);
            let dataHex = '';
            if (push > 0 && push <= 75) dataHex = bytes.slice(cursor + 1, cursor + 1 + push).join('');
            else if (push === 0x4c && cursor + 1 < bytes.length) {
                const len = parseInt(bytes[cursor + 1], 16);
                dataHex = bytes.slice(cursor + 2, cursor + 2 + len).join('');
            } else if (push === 0x4d && cursor + 2 < bytes.length) {
                const len = parseInt(bytes[cursor + 2] + bytes[cursor + 1], 16);
                dataHex = bytes.slice(cursor + 3, cursor + 3 + len).join('');
            } else continue;
            if (!dataHex) continue;
            try {
                const decoded = new TextDecoder().decode(Uint8Array.from(dataHex.match(/.{2}/g).map((item) => parseInt(item, 16))));
                if (decoded.includes('|')) results.push(decoded);
            } catch (_) {}
        }
        return [...new Set(results)];
    }

    async function scanAddressRecords(address, limit = 80) {
        const history = await fetchHistory(address, limit);
        const records = [];
        for (const tx of history) {
            const txid = tx.tx_hash || tx.txid;
            if (!txid) continue;
            try {
                const hex = await fetchTxHex(txid);
                extractOpReturnRecords(hex).forEach((raw) => records.push({ txid, raw, address }));
            } catch (_) {}
        }
        return records;
    }

    // Canonical UTXO shape inside this module: {txid, vout, satoshis}. WOC's raw
    // rows use tx_hash/tx_pos/value, core.js's use txid/vout/satoshis — normalize
    // once here so the caller never has to care which source answered.
    function normalizeUtxo(u) {
        return {
            txid: u.txid || u.tx_hash,
            vout: u.vout ?? u.tx_pos,
            satoshis: Number(u.satoshis ?? u.value ?? 0),
        };
    }

    // Audit 2026-07-25 §7.7-F: this was the 6th independent copy of the
    // mempool-aware UTXO fetch in the codebase. When the shell is present we now
    // defer to THE canonical implementation (core.js's bc.bsv.fetchUtxos), which
    // additionally merges a Bitails fallback provider and filters coins this tab
    // already spent (bc_v3_spent_utxos, 30-min tracker) — neither of which the
    // local copy did. The local copy stays only because messenger.js is also
    // designed to run standalone, without window.bitclaw.
    async function fetchUtxos(address) {
        if (typeof window.bitclaw?.bsv?.fetchUtxos === 'function') {
            try {
                const rows = await window.bitclaw.bsv.fetchUtxos(address);
                if (Array.isArray(rows)) return rows.map(normalizeUtxo);
            } catch (_) { /* shell present but unhappy — fall through to the local path */ }
        }
        // /unspent/all also flags coins already spent by a pending mempool tx
        // (isSpentInMempoolTx) — plain /unspent doesn't know about those and
        // building on them fails with "258: txn-mempool-conflict". Filter them
        // out; fall back to plain /unspent only if /unspent/all is empty/down.
        const responseAll = await wocFetch(`/address/${address}/unspent/all`);
        const rawAll = await responseAll.json();
        const rowsAll = Array.isArray(rawAll) ? rawAll : (rawAll?.result || []);
        const filtered = rowsAll.filter(u => !u.isSpentInMempoolTx);
        if (filtered.length) return filtered.map(normalizeUtxo);
        const response = await wocFetch(`/address/${address}/unspent`);
        const json = await response.json();
        return (Array.isArray(json) ? json : []).map(normalizeUtxo);
    }

    function upsertProfileFromRecord(raw, txid) {
        const parts = String(raw || '').split('|');
        const profileId = parts[1];
        if (!profileId) return;
        const existing = S.profiles[profileId] || {
            profileId,
            name: '',
            inboxAddr: '',
            address: '',
            description: '',
            eciesPub: '',
            txid: ''
        };
        existing.name = parts[3] || existing.name || profileId;
        existing.inboxAddr = parts[9] || existing.inboxAddr;
        existing.logo = parts[10] || existing.logo;
        existing.description = parts[11] || existing.description;
        existing.eciesPub = parts[12] || existing.eciesPub;
        existing.txid = txid || existing.txid;
        S.profiles[profileId] = existing;
        if (!S.profileOrder.includes(profileId)) S.profileOrder.push(profileId);
    }

    async function deriveP256KeyPair(wif, suffix) {
        const seed = await sha256Bytes(new TextEncoder().encode(String(wif || '') + String(suffix || '')));
        const prefix = new Uint8Array([
            0x30, 0x41, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07,
            0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08,
            0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04,
            0x27, 0x30, 0x25, 0x02, 0x01, 0x01, 0x04, 0x20
        ]);
        const pkcs8 = new Uint8Array(prefix.length + 32);
        pkcs8.set(prefix);
        pkcs8.set(seed.slice(0, 32), prefix.length);
        const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8.buffer, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
        const jwk = await crypto.subtle.exportKey('jwk', privateKey);
        const publicKey = await crypto.subtle.importKey(
            'jwk',
            { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, key_ops: [] },
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            []
        );
        return { privateKey, publicKey };
    }

    async function eciesDecrypt(wif, suffix, encoded) {
        if (!String(encoded || '').startsWith('ENC:')) return encoded;
        const [, ephB64, ivB64, ctB64] = String(encoded).split(':');
        const { privateKey } = await deriveP256KeyPair(wif, suffix);
        const ephPub = await crypto.subtle.importKey(
            'raw',
            Uint8Array.from(atob(ephB64), (char) => char.charCodeAt(0)),
            { name: 'ECDH', namedCurve: 'P-256' },
            false,
            []
        );
        const aesKey = await crypto.subtle.deriveKey({ name: 'ECDH', public: ephPub }, privateKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
        const iv = Uint8Array.from(atob(ivB64), (char) => char.charCodeAt(0));
        const ct = Uint8Array.from(atob(ctB64), (char) => char.charCodeAt(0));
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
        return new TextDecoder().decode(plain);
    }

    async function nodeDecrypt(wif, ownerId, nodeId, encoded) {
        const [ivB64, ctB64] = String(encoded || '').split(':');
        const keyBytes = await sha256Bytes(new TextEncoder().encode(`${wif}:node:${ownerId}:${nodeId}`));
        const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
        const iv = Uint8Array.from(atob(ivB64), (char) => char.charCodeAt(0));
        const ct = Uint8Array.from(atob(ctB64), (char) => char.charCodeAt(0));
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
        return new TextDecoder().decode(plain);
    }

    async function nodeEncrypt(wif, ownerId, nodeId, plaintext) {
        const keyBytes = await sha256Bytes(new TextEncoder().encode(`${wif}:node:${ownerId}:${nodeId}`));
        const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
        return `${btoa(String.fromCharCode(...iv))}:${btoa(String.fromCharCode(...new Uint8Array(ct)))}`;
    }

    async function eciesEncrypt(pubB64, plaintext) {
        const rawPub = Uint8Array.from(atob(pubB64), (char) => char.charCodeAt(0));
        const recipientPub = await crypto.subtle.importKey('raw', rawPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
        const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
        const aesKey = await crypto.subtle.deriveKey({ name: 'ECDH', public: recipientPub }, ephemeral.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const payload = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new TextEncoder().encode(plaintext));
        const rawEph = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
        return `ENC:${btoa(String.fromCharCode(...rawEph))}:${btoa(String.fromCharCode(...iv))}:${btoa(String.fromCharCode(...new Uint8Array(payload)))}`;
    }

    function parseFolderPayload(raw) {
        try {
            return raw ? JSON.parse(raw) : null;
        } catch (_) {
            return null;
        }
    }

    async function refreshOwnedProfiles() {
        const wallet = activeWallet();
        if (!wallet) {
            S.statusText = 'Import a wallet first.';
            render();
            return;
        }
        S.profileScanStatus = 'refreshing';
        S.statusText = 'Scanning PF anchors for owned profiles...';
        render();
        try {
            const owned = [];
            const seenTx = new Set();
            for (const limit of [16, 48, 96]) {
                for (const tag of ['#PROFILE', '#PROFILES']) {
                    if (owned.length) break;
                    const anchor = addressFromHashtag(tag);
                    if (!anchor) continue;
                    const history = await fetchHistory(anchor, limit);
                    for (const tx of history) {
                        const txid = tx.tx_hash || tx.txid;
                        if (!txid || seenTx.has(txid)) continue;
                        seenTx.add(txid);
                        try {
                            const hex = await fetchTxHex(txid);
                            const records = extractOpReturnRecords(hex);
                            for (const raw of records) {
                                if (!raw.startsWith('PF|')) continue;
                                const parts = raw.split('|');
                                const profileId = parts[1] || '';
                                const inboxAddr = parts[9] || '';
                                if (!profileId || !inboxAddr) continue;
                                const expectedInbox = await deriveChildAddress(wallet.wif, `pf_${profileId}_inbox`);
                                if (expectedInbox !== inboxAddr) continue;
                                upsertProfileFromRecord(raw, txid);
                                S.profiles[profileId].address = wallet.address;
                                if (!owned.includes(profileId)) owned.push(profileId);
                            }
                        } catch (_) {}
                    }
                }
                if (owned.length) break;
            }
            S.ownedProfileIds = owned;
            if (!owned.includes(S.activeProfileId)) S.activeProfileId = owned[0] || '';
            S.profileScanStatus = 'ready';
            S.statusText = owned.length
                ? `Resolved ${owned.length} owned profile(s) from chain.`
                : 'No owned PF records matched this wallet yet.';
            if (S.activeProfileId) {
                await refreshActiveWorkspace();
                return;
            }
        } catch (error) {
            S.profileScanStatus = 'error';
            S.statusText = `Profile scan failed: ${error.message || String(error)}`;
        }
        render();
    }

    function parseInviteAcceptRecord(raw, txid) {
        const parts = String(raw || '').split('|');
        if (parts[0] !== 'APP_INVITE_ACCEPT' || parts[2] !== APP_ID) return null;
        const accepted = {
            inviteId: parts[1] || '',
            appTxid: parts[2] || '',
            inviteeAddr: parts[3] || '',
            status: (parts[4] || 'accepted').toLowerCase(),
            timestamp: parts[5] || '',
            txid
        };
        const app = S.apps[APP_ID] || { appTxid: APP_ID, invites: {}, accepts: {} };
        app.accepts[accepted.inviteId] = accepted;
        if (app.invites[accepted.inviteId]) app.invites[accepted.inviteId].status = accepted.status;
        S.apps[APP_ID] = app;
        return accepted;
    }

    async function parseInviteRecord(raw, txid, wallet, profile) {
        const parts = String(raw || '').split('|');
        if (parts[0] !== 'APP_INVITE' || parts[2] !== APP_ID) return null;
        const invite = {
            inviteId: parts[1] || '',
            appTxid: parts[2] || '',
            scopeTag: parts[3] || '',
            inviteeAddr: parts[4] || '',
            endpoint: parts[5] || '',
            secretCipher: parts[6] || '',
            expiresAt: Number(parts[7] || 0),
            timestamp: parts[8] || '',
            txid,
            status: 'pending',
            secret: null
        };
        if (invite.secretCipher.startsWith('ENC:')) {
            try {
                invite.secret = JSON.parse(await eciesDecrypt(wallet.wif, `pf_${profile.profileId}_ecies`, invite.secretCipher));
            } catch (_) {}
        }
        const app = S.apps[APP_ID] || { appTxid: APP_ID, invites: {}, accepts: {} };
        if (app.accepts[invite.inviteId]) invite.status = app.accepts[invite.inviteId].status;
        app.invites[invite.inviteId] = invite;
        S.apps[APP_ID] = app;
        return invite;
    }

    async function refreshActiveWorkspace() {
        const wallet = activeWallet();
        const profile = activeProfile();
        if (!wallet || !profile) {
            S.statusText = 'Resolve an owned profile first.';
            render();
            return;
        }
        if (S.syncPromise) return S.syncPromise;
        resetWorkspaceState();
        S.workspaceStatus = 'refreshing';
        S.inboxScanStatus = 'refreshing';
        S.statusText = `Loading workspace for ${profile.name || profile.profileId}...`;
        render();
        S.syncPromise = (async () => {
            try {
                const ownerId = `pf_${profile.profileId}`;
                const inboxAddr = profile.inboxAddr || await deriveChildAddress(wallet.wif, `pf_${profile.profileId}_inbox`);
                profile.inboxAddr = inboxAddr;
                const updateWorkspaceStatus = () => {
                    S.statusText = `Loaded ${S.activeFolders.contacts.length} contacts, ${S.activeFolders.groups.length} group rows, ${S.activeFolders.policies.length} policies, and ${S.inboxMessages.length} inbox message(s).`;
                };

                const cachedWorkspace = loadWorkspaceCache(profile.profileId);
                if (cachedWorkspace) {
                    S.inboxMessages = Array.isArray(cachedWorkspace.inboxMessages) ? cachedWorkspace.inboxMessages : [];
                    if (cachedWorkspace.app) {
                        S.apps[APP_ID] = cachedWorkspace.app;
                    }
                    S.inboxScanStatus = 'cached';
                    S.workspaceDebug.push({
                        step: 'inbox.cache',
                        messages: S.inboxMessages.length,
                        invites: Object.keys(S.apps[APP_ID]?.invites || {}).length
                    });
                }

                let indexManifest = null;
                try {
                    const indexAddr = await deriveChildAddress(wallet.wif, ownerId);
                    const indexRecords = await scanAddressRecords(indexAddr, 12);
                    S.workspaceDebug.push({ step: 'index.scan', address: indexAddr, records: indexRecords.length });
                    for (const record of indexRecords) {
                        if (!record.raw.startsWith(`EK|${ownerId}|_index|`)) continue;
                        const encoded = record.raw.split('|').slice(3).join('|');
                        try {
                            const decrypted = await nodeDecrypt(wallet.wif, ownerId, '_index', encoded);
                            const parsed = JSON.parse(decrypted);
                            if (parsed && Array.isArray(parsed.items)) {
                                indexManifest = parsed;
                                S.folderNodes._index = { txid: record.txid, encoded, decrypted };
                                S.workspaceDebug.push({ step: 'index.ok', txid: record.txid, items: parsed.items.length });
                                break;
                            }
                        } catch (_) {}
                    }
                } catch (_) {}

                const nodeIds = new Set(['contacts', 'groups', 'policies']);
                (indexManifest?.items || []).forEach((item) => {
                    if (item?.nodeId) nodeIds.add(item.nodeId);
                });

                const loadNode = async (nodeId) => {
                    const nodeAddr = await deriveChildAddress(wallet.wif, `${ownerId}_node_${nodeId}`);
                    const nodeRecords = await scanAddressRecords(nodeAddr, 8);
                    S.workspaceDebug.push({ step: 'node.scan', nodeId, address: nodeAddr, records: nodeRecords.length });
                    for (const record of nodeRecords) {
                        if (!record.raw.startsWith(`EK|${ownerId}|${nodeId}|`)) continue;
                        const encoded = record.raw.split('|').slice(3).join('|');
                        try {
                            const decrypted = await nodeDecrypt(wallet.wif, ownerId, nodeId, encoded);
                            S.folderNodes[nodeId] = { txid: record.txid, encoded, decrypted };
                            const parsed = parseFolderPayload(decrypted);
                            S.workspaceDebug.push({
                                step: 'node.ok',
                                nodeId,
                                txid: record.txid,
                                type: parsed?._type || '',
                                items: Array.isArray(parsed?.items) ? parsed.items.length : 0
                            });
                            if (parsed?._type === 'contacts') S.activeFolders.contacts = Array.isArray(parsed.items) ? parsed.items : [];
                            if (parsed?._type === 'groups') S.activeFolders.groups = Array.isArray(parsed.items) ? parsed.items : [];
                            if (parsed?._type === 'policies') S.activeFolders.policies = Array.isArray(parsed.items) ? parsed.items : [];
                            break;
                        } catch (error) {
                            S.workspaceDebug.push({
                                step: 'node.decrypt_error',
                                nodeId,
                                txid: record.txid,
                                error: error?.message || String(error)
                            });
                        }
                    }
                };

                for (const nodeId of nodeIds) {
                    try {
                        await loadNode(nodeId);
                    } catch (_) {}
                }

                S.workspaceStatus = 'ready';
                S.inboxScanStatus = 'refreshing';
                updateWorkspaceStatus();
                render();

                (async () => {
                    try {
                        const inboxRecords = await scanAddressRecords(inboxAddr, 40);
                        const inboxMessages = [];
                        for (const record of inboxRecords) {
                            if (record.raw.startsWith('BT|')) {
                                // BUG FIX (2026-09-11): fixed forward indexes
                                // break on every body that contains '|' — i.e.
                                // on every ENC3 message (ENC3|pub|iv|enc) and
                                // on any plaintext someone typed a pipe into:
                                // the pubkey landed in recipientAddr and the
                                // IV in senderAddr. Count from the END, the
                                // same way core.js's _oResolveTxPushTargets
                                // and inbox.js's _parseBTRecord do.
                                const parts = record.raw.split('|');
                                if (parts.length < 5) continue;
                                const hasTs = parts.length >= 6;
                                const body = hasTs ? parts.slice(2, parts.length - 3).join('|') : (parts[2] || '');
                                if (body === 'contact_anchor') continue;  // contacts.js ping, not a message
                                let text = body;
                                let encrypted = false;
                                if (body.startsWith('ENC:')) {
                                    encrypted = true;
                                    try {
                                        text = await eciesDecrypt(wallet.wif, `pf_${profile.profileId}_ecies`, body);
                                    } catch (_) {
                                        text = `[decrypt failed] ${body.slice(0, 36)}...`;
                                    }
                                } else if (body.startsWith('ENC3|')) {
                                    // ENC3 is the Inbox module's secp256k1-ECDH
                                    // scheme (inbox.js _decrypt), not this
                                    // module's P-256 'ENC:' one — say so
                                    // rather than printing ciphertext.
                                    encrypted = true;
                                    text = '🔒 [encrypted — open it in Inbox 📥]';
                                }
                                inboxMessages.push({
                                    type: 'BT',
                                    txid: record.txid,
                                    msgId: parts[1] || record.txid,
                                    body,
                                    text,
                                    encrypted,
                                    recipientAddr: hasTs ? parts[parts.length - 3] : (parts[3] || ''),
                                    senderAddr:    hasTs ? parts[parts.length - 2] : (parts[4] || ''),
                                    timestamp:     hasTs ? parts[parts.length - 1] : '',
                                    direction: 'inbound'
                                });
                            } else if (record.raw.startsWith('APP_INVITE|')) {
                                await parseInviteRecord(record.raw, record.txid, wallet, profile);
                            } else if (record.raw.startsWith('APP_INVITE_ACCEPT|')) {
                                parseInviteAcceptRecord(record.raw, record.txid);
                            }
                        }
                        S.inboxMessages = inboxMessages;
                        const walletRecords = await scanAddressRecords(wallet.address, 16);
                        walletRecords.forEach((record) => {
                            if (record.raw.startsWith('APP_INVITE_ACCEPT|')) parseInviteAcceptRecord(record.raw, record.txid);
                        });
                        const sent = sentInvites();
                        const app = S.apps[APP_ID];
                        if (app?.accepts) {
                            const nextSent = sent.map((item) => app.accepts[item.inviteId] ? { ...item, status: app.accepts[item.inviteId].status } : item);
                            saveJson(INVITE_SENT_KEY, nextSent);
                        }
                        saveWorkspaceCache(profile.profileId, {
                            inboxMessages: S.inboxMessages,
                            app: S.apps[APP_ID] || null
                        });
                        S.inboxScanStatus = 'ready';
                    } catch (error) {
                        S.inboxScanStatus = 'error';
                        S.workspaceDebug.push({ step: 'inbox.error', error: error?.message || String(error) });
                    } finally {
                        updateWorkspaceStatus();
                        render();
                    }
                })();
            } catch (error) {
                S.workspaceStatus = 'error';
                S.inboxScanStatus = 'error';
                S.statusText = `Workspace load failed: ${error.message || String(error)}`;
            } finally {
                S.syncPromise = null;
                render();
            }
        })();
        return S.syncPromise;
    }

    async function refreshInbox() {
        return refreshActiveWorkspace();
    }

    async function deriveRuntimeAuthKeyPair(wif, profileId) {
        const suffix = `pf_${profileId}_runtime_auth`;
        const seed = await sha256Bytes(new TextEncoder().encode(`${wif}${suffix}`));
        const prefix = new Uint8Array([
            0x30, 0x41, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07,
            0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08,
            0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04,
            0x27, 0x30, 0x25, 0x02, 0x01, 0x01, 0x04, 0x20
        ]);
        const pkcs8 = new Uint8Array(prefix.length + 32);
        pkcs8.set(prefix);
        pkcs8.set(seed.slice(0, 32), prefix.length);
        const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8.buffer, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
        const jwk = await crypto.subtle.exportKey('jwk', privateKey);
        const publicKey = await crypto.subtle.importKey(
            'jwk',
            { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true, key_ops: ['verify'] },
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['verify']
        );
        const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
        return { privateKey, signerPub: toBase64Url(rawPub) };
    }

    function bytesToBase64(bytes) {
        return btoa(String.fromCharCode(...bytes));
    }

    function toBase64Url(bytes) {
        return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    }

    function fromBase64Url(value) {
        const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
        const padded = normalized + '==='.slice((normalized.length + 3) % 4);
        return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    }

    async function currentPolicyHash() {
        const payload = {
            settings: {
                allowUnknownMessages: !!S.settings.allowUnknownMessages,
                allowUnknownCalls: !!S.settings.allowUnknownCalls,
                allowUnknownInvites: !!S.settings.allowUnknownInvites,
                requirePolicyForCall: !!S.settings.requirePolicyForCall
            },
            ownedProfiles: [...S.ownedProfileIds].sort()
        };
        return toBase64Url(await sha256Bytes(new TextEncoder().encode(JSON.stringify(payload))));
    }

    function policyVersionFromHash(policyHash) {
        try {
            const bytes = fromBase64Url(policyHash || '');
            return (((bytes[0] || 0) << 24) | ((bytes[1] || 0) << 16) | ((bytes[2] || 0) << 8) | (bytes[3] || 0)) >>> 0;
        } catch (_) {
            return 0;
        }
    }

    function sanitizeRuntimeId(value) {
        return String(value || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 80) || 'room';
    }

    function buildLiquidFastModuleUrl(moduleName, params = {}) {
        const url = new URL('./liquid_fast', window.location.href);
        url.searchParams.set('fast', '1');
        url.searchParams.set('module', moduleName);
        Object.entries(params).forEach(([key, value]) => {
            if (value === undefined || value === null || value === '') return;
            url.searchParams.set(key, String(value));
        });
        return url.toString();
    }

    async function issueCapabilityToken(scope, actions, relay) {
        const wallet = activeWallet();
        const profile = activeProfile();
        if (!wallet || !profile) throw new Error('Wallet and owned profile are required.');
        const auth = await deriveRuntimeAuthKeyPair(wallet.wif, profile.profileId);
        const ttl = Math.max(30, Number(S.settings.policyTokenTtlSeconds || 300));
        const policyHash = await currentPolicyHash();
        const payload = {
            v: 1,
            sub: wallet.address,
            profileId: profile.profileId,
            scope,
            actions: [...new Set(actions.map((item) => String(item || '').trim()).filter(Boolean))],
            policyHash,
            policyVersion: policyVersionFromHash(policyHash),
            relay: String(relay || ''),
            exp: Math.floor(Date.now() / 1000) + ttl,
            nonce: crypto.randomUUID(),
            signerPub: auth.signerPub
        };
        const encoded = new TextEncoder().encode(JSON.stringify(payload));
        const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, auth.privateKey, encoded));
        return {
            token: `${toBase64Url(encoded)}.${toBase64Url(signature)}`,
            policyHash: payload.policyHash,
            policyVersion: payload.policyVersion
        };
    }

    function selectedPeerAddress() {
        const thread = selectedThread();
        if (thread?.address) return thread.address;
        const person = selectedPerson();
        return person?.address || '';
    }

    function selectedPeerProfile() {
        if (S.selectedNode === 'chats') {
            const thread = selectedThread();
            if (thread?.address) {
                return Object.values(S.profiles || {}).find((profile) => profile.address === thread.address || profile.inboxAddr === thread.address || profile.profileId === thread.profileId) || null;
            }
        }
        const person = selectedPerson();
        if (person?.profile) return person.profile;
        const address = selectedPeerAddress();
        if (!address) return null;
        return Object.values(S.profiles || {}).find((profile) => profile.address === address || profile.inboxAddr === address) || null;
    }

    function recipientFromSelection() {
        const thread = selectedThread();
        const person = selectedPerson();
        const profile = selectedPeerProfile();
        if (S.selectedNode === 'chats' && thread?.address) {
            if (profile) return profile;
            return {
                profileId: thread.profileId || '',
                name: thread.title || shortAddr(thread.address),
                address: thread.address,
                inboxAddr: ''
            };
        }
        if (profile) return profile;
        if (person?.address || person?.inboxAddr) {
            return {
                profileId: person.profileId || '',
                name: person.label || shortAddr(person.address || person.inboxAddr || ''),
                address: person.address || '',
                inboxAddr: person.inboxAddr || ''
            };
        }
        if (thread?.address) {
            return {
                profileId: thread.profileId || '',
                name: thread.title || shortAddr(thread.address),
                address: thread.address,
                inboxAddr: ''
            };
        }
        return null;
    }

    function runtimeDmRoomForPeer(peerAddress) {
        const wallet = activeWallet();
        const me = String(wallet?.address || activeProfile()?.address || '').trim();
        const peer = String(peerAddress || '').trim();
        if (!me || !peer) throw new Error('Both wallet and peer address are required for runtime DM.');
        const parts = [me, peer].map(sanitizeRuntimeId).sort();
        return `dm_${parts.join('__')}`;
    }

    async function startLiveChat() {
        const wallet = activeWallet();
        const profile = activeProfile();
        const peerAddress = selectedPeerAddress();
        if (!wallet || !profile) throw new Error('Import wallet, refresh owned profiles, and select one profile first.');
        if (!peerAddress) throw new Error('Select a thread or person with an address first.');
        const peerProfile = selectedPeerProfile() || { address: peerAddress, inboxAddr: '', profileId: '', name: shortAddr(peerAddress) };
        const runtime = runtimePolicySnapshotForProfile(peerProfile);
        if (!runtime.receiveDm.allowed) throw new Error('Current policy blocks this DM path.');
        const relay = S.settings.chatRelayUrl;
        const room = runtimeDmRoomForPeer(peerAddress);
        const issued = await issueCapabilityToken(`dm:${room}`, ['chat.send', 'dm.send', 'policy.sync'], relay);
        window.open(buildLiquidFastModuleUrl('chat-room', {
            room,
            relay,
            cap: issued.token,
            runtimeAuth: '1',
            policyHash: issued.policyHash,
            policyVersion: issued.policyVersion,
            root: 'profile',
            rootId: profile.profileId
        }), '_blank', 'noopener,noreferrer');
    }

    async function startLiveCall() {
        const wallet = activeWallet();
        const profile = activeProfile();
        const peerAddress = selectedPeerAddress();
        if (!wallet || !profile) throw new Error('Import wallet, refresh owned profiles, and select one profile first.');
        if (!peerAddress) throw new Error('Select a thread or person with an address first.');
        const relay = S.settings.signalRelayUrl;
        const room = runtimeDmRoomForPeer(peerAddress);
        const peerProfile = selectedPeerProfile() || { address: peerAddress, inboxAddr: '', profileId: '', name: shortAddr(peerAddress) };
        const runtime = runtimePolicySnapshotForProfile(peerProfile);
        if (!runtime.startCall.allowed) throw new Error('Current policy blocks this call path.');
        const unknown = !runtime.known;
        const issued = await issueCapabilityToken(`call:${room}`, [
            'call.signal',
            unknown ? 'call.start.unknown' : 'call.start.known',
            unknown ? 'call.receive.unknown' : 'call.receive.known',
            'policy.sync'
        ], relay);
        window.open(buildLiquidFastModuleUrl('video-call', {
            room,
            relay,
            cap: issued.token,
            runtimeAuth: '1',
            policyHash: issued.policyHash,
            policyVersion: issued.policyVersion,
            root: 'profile',
            rootId: profile.profileId
        }), '_blank', 'noopener,noreferrer');
    }

    async function startGroupChat() {
        const profile = activeProfile();
        const channel = selectedChannel();
        if (!profile) throw new Error('Select an owned profile first.');
        if (!channel?.groupId) throw new Error('Select one group-backed channel first.');
        const runtime = runtimePolicySnapshotForGroup(channel.groupId);
        if (!(runtime.join.allowed && runtime.post.allowed)) throw new Error('Current policy blocks this group chat path.');
        const relay = S.settings.chatRelayUrl;
        const room = `grp_${sanitizeRuntimeId(`pf_${profile.profileId}`)}_${sanitizeRuntimeId(channel.groupId)}`;
        const issued = await issueCapabilityToken(`group:${room}`, ['chat.send', 'group.chat.join', 'group.chat.post', 'policy.sync'], relay);
        window.open(buildLiquidFastModuleUrl('chat-room', {
            room,
            relay,
            cap: issued.token,
            runtimeAuth: '1',
            policyHash: issued.policyHash,
            policyVersion: issued.policyVersion,
            root: 'profile',
            rootId: profile.profileId
        }), '_blank', 'noopener,noreferrer');
    }

    async function startGroupCall() {
        const profile = activeProfile();
        const channel = selectedChannel();
        if (!profile) throw new Error('Select an owned profile first.');
        if (!channel?.groupId) throw new Error('Select one group-backed channel first.');
        const runtime = runtimePolicySnapshotForGroup(channel.groupId);
        if (!(runtime.callJoin.allowed || runtime.callRing.allowed)) throw new Error('Current policy blocks this group call path.');
        const relay = S.settings.signalRelayUrl;
        const room = `grp_${sanitizeRuntimeId(`pf_${profile.profileId}`)}_${sanitizeRuntimeId(channel.groupId)}`;
        const issued = await issueCapabilityToken(`group:${room}`, ['call.signal', 'group.call.join', 'group.call.ring', 'policy.sync'], relay);
        window.open(buildLiquidFastModuleUrl('video-call', {
            room,
            relay,
            cap: issued.token,
            runtimeAuth: '1',
            policyHash: issued.policyHash,
            policyVersion: issued.policyVersion,
            root: 'profile',
            rootId: profile.profileId
        }), '_blank', 'noopener,noreferrer');
    }

    async function buildTransactionHex(wallet, actions) {
        const sdk = txRoot();
        const PrivateKeyCtor = sdk.PrivateKey;
        const TransactionCtor = sdk.Transaction;
        const P2PKH = sdk.P2PKH;
        const Script = sdk.Script;
        if (!PrivateKeyCtor || !TransactionCtor || !P2PKH || !Script) {
            throw new Error('Transaction SDK is unavailable in this page.');
        }
        const pk = PrivateKeyCtor.fromWif ? PrivateKeyCtor.fromWif(wallet.wif) : PrivateKeyCtor.fromWIF(wallet.wif);
        const tx = new TransactionCtor();
        const utxos = await fetchUtxos(wallet.address);
        if (!utxos.length) throw new Error('No UTXOs available on the active wallet address.');

        // Outputs are known up front, so cost the tx BEFORE choosing coins.
        const grouped = new Map();
        actions.forEach((action) => {
            const key = action.data;
            if (!grouped.has(key)) grouped.set(key, { data: action.data, anchors: [] });
            grouped.get(key).anchors.push(...(action.anchors || []));
        });
        const entries = [...grouped.values()].map((entry) => ({
            hexData: Array.from(new TextEncoder().encode(entry.data)).map((byte) => byte.toString(16).padStart(2, '0')).join(''),
            anchors: [...new Set(entry.anchors.filter(Boolean))],
        }));
        // 1 OP_RETURN + N anchor outputs per entry, + 1 change output.
        const nOut = entries.reduce((n, e) => n + 1 + e.anchors.length, 0) + 1;
        const opReturnBytes = entries.reduce((n, e) => n + Math.ceil(e.hexData.length / 2) + 12, 0);
        const anchorSats = entries.reduce((n, e) => n + e.anchors.length, 0);
        // Same 0.1 sat/byte convention as core.js's builders; ~150 bytes per input.
        const feeFor = (nIn) => Math.ceil((10 + (nIn * 150) + (nOut * 35) + opReturnBytes) * 0.1);
        const DUST = 546;
        const needFor = (nIn) => anchorSats + feeFor(nIn) + DUST + 1;

        // Audit 2026-07-25 §7.7-F: this used to be `utxos.slice(0, 4)` — the first
        // four coins in whatever order WOC returned, added as inputs whether or not
        // they were needed and without ever checking they covered the outputs. Now:
        // largest-first greedy accumulation until the target is actually met (the
        // same shape as core.js's private _selectFundingUtxos), with no arbitrary
        // input cap and a clear up-front error when the balance genuinely is short.
        const spendable = utxos.filter((u) => u.satoshis > 1).sort((a, b) => b.satoshis - a.satoshis);
        const usable = [];
        let inputTotal = 0;
        for (const utxo of spendable) {
            usable.push(utxo);
            inputTotal += utxo.satoshis;
            if (inputTotal >= needFor(usable.length)) break;
        }
        if (!usable.length || inputTotal < needFor(usable.length)) {
            throw new Error(`Insufficient funds for this record set: ${inputTotal} sat spendable, need ~${needFor(Math.max(1, usable.length))} sat.`);
        }

        for (const utxo of usable) {
            try {
                const sourceHex = await fetchTxHex(utxo.txid);
                const sourceTx = TransactionCtor.fromHex(sourceHex);
                tx.addInput({
                    sourceTransaction: sourceTx,
                    sourceOutputIndex: utxo.vout,
                    unlockingScriptTemplate: new P2PKH().unlock(pk)
                });
            } catch (_) {
                tx.addInput({
                    sourceTXID: utxo.txid,
                    sourceOutputIndex: utxo.vout,
                    sourceSatoshis: utxo.satoshis,
                    unlockingScriptTemplate: new P2PKH().unlock(pk)
                });
            }
        }
        for (const entry of entries) {
            tx.addOutput({ satoshis: 0, lockingScript: Script.fromASM(`OP_FALSE OP_RETURN ${entry.hexData}`) });
            entry.anchors.forEach((anchor) => {
                tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(anchor) });
            });
        }
        const outputTotal = tx.outputs.reduce((sum, output) => sum + Number(output.satoshis || 0), 0);
        const fee = feeFor(usable.length);
        const change = inputTotal - outputTotal - fee;
        if (change <= DUST) throw new Error('Insufficient funds for this record set.');
        tx.addOutput({ satoshis: change, lockingScript: new P2PKH().lock(wallet.address) });
        await tx.sign();
        return tx.toHex();
    }

    async function broadcastActions(wallet, actions, successNote) {
        const txHex = await buildTransactionHex(wallet, actions);
        const bridge = bitclawBridge();
        let rawResult = '';
        if (bridge?.api?.broadcast) {
            const result = await bridge.api.broadcast(txHex);
            rawResult = typeof result === 'string' ? result : JSON.stringify(result);
        } else {
            const response = await fetch(`${WOC}/tx/raw`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ txhex: txHex })
            });
            rawResult = await response.text();
        }
        const txidMatch = String(rawResult).match(/[a-f0-9]{64}/i);
        if (!txidMatch) throw new Error(`Broadcast succeeded but txid was not parseable: ${rawResult}`);
        S.scanCache.clear();
        S.txCache.clear();
        return txidMatch[0].toLowerCase();
    }

    async function ensureFolder(nodeId, type) {
        if (!S.folderNodes[nodeId]) {
            S.folderNodes[nodeId] = { txid: '', encoded: '', decrypted: JSON.stringify({ _type: type, items: [] }) };
        }
        const parsed = parseFolderPayload(S.folderNodes[nodeId].decrypted);
        if (!parsed || parsed._type !== type) {
            S.folderNodes[nodeId].decrypted = JSON.stringify({ _type: type, items: [] });
        }
    }

    async function saveFolder(nodeId, type, items) {
        const wallet = activeWallet();
        const profile = activeProfile();
        if (!wallet || !profile) throw new Error('Connect a wallet and select a profile first.');
        const ownerId = `pf_${profile.profileId}`;
        const payload = JSON.stringify({ _type: type, items });
        const encoded = await nodeEncrypt(wallet.wif, ownerId, nodeId, payload);
        const indexItems = [...new Set(['contacts', 'groups', 'policies', ...Object.keys(S.folderNodes).filter((key) => key !== '_index')])].map((name) => ({
            nodeId: name,
            type: ['contacts', 'groups', 'policies'].includes(name) ? name : (parseFolderPayload(S.folderNodes[name]?.decrypted)?._type || 'custom'),
            ts: nowIso()
        }));
        const indexPayload = JSON.stringify({ _type: '_index', items: indexItems });
        const encodedIndex = await nodeEncrypt(wallet.wif, ownerId, '_index', indexPayload);
        const nodeAddr = await deriveChildAddress(wallet.wif, `${ownerId}_node_${nodeId}`);
        const indexAddr = await deriveChildAddress(wallet.wif, ownerId);
        const txid = await broadcastActions(wallet, [
            { data: `EK|${ownerId}|${nodeId}|${encoded}`, anchors: [nodeAddr] },
            { data: `EK|${ownerId}|_index|${encodedIndex}`, anchors: [indexAddr] }
        ], `Folder ${nodeId} saved:`);
        S.folderNodes[nodeId] = { txid, encoded, decrypted: payload };
        S.folderNodes._index = { txid, encoded: encodedIndex, decrypted: indexPayload };
    }

    async function savePolicies(items) {
        await saveFolder('policies', 'policies', items);
        S.activeFolders.policies = items;
    }

    async function addContact(profileId) {
        const target = S.profiles[profileId];
        if (!target) throw new Error('Target profile was not found.');
        await ensureFolder('contacts', 'contacts');
        const items = [...S.activeFolders.contacts];
        if (items.some((item) => item.addr === target.address || item.inboxAddr === target.inboxAddr || item.profileId === target.profileId)) {
            throw new Error('Profile is already in contacts.');
        }
        items.push({
            _id: Date.now(),
            _ts: nowIso(),
            name: target.name || target.profileId,
            addr: target.address || '',
            inboxAddr: target.inboxAddr || '',
            profileId: target.profileId || '',
            info: target.description || '',
            note: ''
        });
        await saveFolder('contacts', 'contacts', items);
        S.activeFolders.contacts = items;
        S.statusText = `Added ${target.name || target.profileId} to contacts.`;
        render();
    }

    async function removeContactBySelection() {
        const person = selectedPerson();
        if (!person) throw new Error('Select a contact first.');
        const items = [...S.activeFolders.contacts];
        const index = items.findIndex((item) =>
            item.profileId === person.profileId ||
            (item.addr && item.addr === person.address) ||
            (item.inboxAddr && item.inboxAddr === person.inboxAddr)
        );
        if (index < 0) throw new Error('Selected person is not in contacts.');
        items.splice(index, 1);
        await saveFolder('contacts', 'contacts', items);
        S.activeFolders.contacts = items;
        S.statusText = `Removed ${person.label} from contacts.`;
        render();
    }

    async function addSelectedToGroup() {
        const target = selectedPeerProfile();
        if (!target?.profileId) throw new Error('Select a known profile first.');
        const groupId = ((await _promptAsync('Group ID:', '')) || '').trim();
        if (!groupId) return;
        const groupName = ((await _promptAsync('Group name:', groupId)) || groupId).trim();
        await ensureFolder('groups', 'groups');
        const items = [...S.activeFolders.groups];
        const exists = items.some((item) => item.groupId === groupId && ((item.memberAddr && item.memberAddr === target.address) || (item.memberId && item.memberId === target.profileId)));
        if (exists) throw new Error(`${target.name || target.profileId} is already in ${groupId}.`);
        items.push({
            _id: Date.now(),
            _ts: nowIso(),
            groupId,
            name: groupName,
            memberId: target.profileId || '',
            memberAddr: target.address || '',
            role: 'member',
            permissions: '',
            note: ''
        });
        await saveFolder('groups', 'groups', items);
        S.activeFolders.groups = items;
        S.statusText = `Added ${target.name || target.profileId} to ${groupName}.`;
        render();
    }

    async function removeSelectedGroupMember() {
        const channel = selectedChannel();
        const person = selectedPerson();
        if (!channel?.groupId) throw new Error('Select a group-backed channel first.');
        const items = [...S.activeFolders.groups];
        const index = items.findIndex((item) =>
            item.groupId === channel.groupId &&
            (item.memberId === person?.profileId || item.memberAddr === person?.address)
        );
        if (index < 0) throw new Error('Selected person is not in the selected group.');
        items.splice(index, 1);
        await saveFolder('groups', 'groups', items);
        S.activeFolders.groups = items;
        S.statusText = `Removed ${person?.label || 'member'} from ${channel.title}.`;
        render();
    }

    async function revokeSelectedGrant() {
        const grant = activeGrantRows()[0];
        if (!grant) throw new Error('No active grant found to revoke.');
        const wallet = activeWallet();
        const profile = activeProfile();
        const ownerId = `pf_${profile.profileId}`;
        const data = `EK_REVOKE|${ownerId}|${grant.nodeId}|${grant.granteeAddr}|${nowIso()}`;
        const privateAnchor = addressFromHashtag('#_private');
        await broadcastActions(wallet, [{ data, anchors: [privateAnchor] }], `Access revoked for ${grant.nodeId}:`);
        const key = `${ownerId}__${grant.nodeId}`;
        if (!S.ekRevokes[key]) S.ekRevokes[key] = [];
        S.ekRevokes[key].push({ granteeAddr: grant.granteeAddr, timestamp: nowIso(), txid: '' });
        S.statusText = `Revoked ${grant.nodeId} access for ${shortAddr(grant.granteeAddr)}.`;
        render();
    }

    async function sendMessage() {
        const wallet = activeWallet();
        const profile = activeProfile();
        const target = recipientFromSelection();
        const bodyRaw = String(S.composeText || '').trim();
        if (!wallet || !profile) throw new Error('Import wallet and select an owned profile first.');
        if (!target) throw new Error('Select a thread or person first.');
        if (!bodyRaw) throw new Error('Write a message first.');
        const recipientAddr = target.inboxAddr || target.address;
        if (!recipientAddr) throw new Error('Recipient has no inbox or address.');
        let body = bodyRaw;
        let encrypted = false;
        if (S.encryptMessage) {
            if (!target.eciesPub) throw new Error('Recipient profile has no ECIES pubkey.');
            body = await eciesEncrypt(target.eciesPub, bodyRaw);
            encrypted = true;
        }
        const msgId = `bt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        // BUG FIX (2026-09-11): the BT timestamp field is unix SECONDS (see
        // docs/reference/opreturn-formats.md and every other producer). This
        // wrote an ISO string, so the Inbox's `parseInt(ts)` read it as the
        // YEAR — "2026" seconds, i.e. January 1970 — and every message sent
        // from this module sank to the bottom of the recipient's thread list.
        // Readers tolerate the old ISO shape for records already on chain.
        const timestamp = Math.floor(Date.now() / 1000);
        const txid = await broadcastActions(wallet, [{ data: `BT|${msgId}|${body}|${recipientAddr}|${wallet.address}|${timestamp}`, anchors: [recipientAddr] }], 'BT sent:');
        const next = sentMessages();
        next.unshift({
            txid,
            profileId: profile.profileId,
            recipientProfileId: target.profileId || '',
            recipientAddr,
            senderAddr: wallet.address,
            body,
            text: bodyRaw,
            encrypted,
            timestamp
        });
        saveJson(SENT_KEY, next.slice(0, 300));
        S.composeText = '';
        S.statusText = `Sent ${encrypted ? 'encrypted ' : ''}BT to ${target.name || target.profileId || shortAddr(recipientAddr)}.`;
        render();
    }

    async function sendPlainIntro() {
        if (!String(S.composeText || '').trim()) {
            S.composeText = 'Hello. I am opening a BitClaw messenger thread with plain BT first. Reply or rebroadcast your profile with ECIES if you want encrypted chat.';
        }
        S.encryptMessage = false;
        return sendMessage();
    }

    async function requestEciesUpgrade() {
        const target = recipientFromSelection();
        if (!target) throw new Error('Select a recipient first.');
        S.composeText = `Hello. Please rebroadcast your PF profile with an ECIES public key so I can send encrypted BT and APP_INVITE payloads to ${target.name || target.profileId || 'you'}.`;
        S.encryptMessage = false;
        return sendMessage();
    }

    async function sendInvite() {
        const wallet = activeWallet();
        const profile = activeProfile();
        const target = recipientFromSelection();
        if (!wallet || !profile) throw new Error('Import wallet and select an owned profile first.');
        if (!target) throw new Error('Select a recipient first.');
        const runtime = runtimePolicySnapshotForProfile(target);
        if (!runtime.sendInvite.allowed) throw new Error('Current policy blocks invites to this recipient.');
        if (!target.eciesPub) throw new Error('Recipient profile needs ECIES pubkey for invite encryption.');
        const threadId = `dm_${profile.profileId}_${target.profileId || target.address}_${Date.now().toString(36)}`;
        const secret = {
            threadId,
            sharedSecret: crypto.randomUUID(),
            fromAddr: wallet.address,
            fromProfileId: profile.profileId,
            fromInboxAddr: profile.inboxAddr || '',
            note: 'Native messenger invite'
        };
        const inviteId = `inv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const expiresAt = Math.floor(Date.now() / 1000) + (14 * 86400);
        const cipher = await eciesEncrypt(target.eciesPub, JSON.stringify(secret));
        const inviteeAddr = target.inboxAddr || target.address;
        const endpoint = S.settings.signalRelayUrl;
        const data = `APP_INVITE|${inviteId}|${APP_ID}|#scope_dm|${inviteeAddr}|${endpoint}|${cipher}|${expiresAt}|${nowIso()}`;
        const anchors = [...new Set([inviteeAddr, target.address, wallet.address].filter(Boolean))];
        const txid = await broadcastActions(wallet, [{ data, anchors }], 'Invite sent:');
        const next = sentInvites();
        next.unshift({
            inviteId,
            appTxid: APP_ID,
            profileId: profile.profileId,
            targetProfileId: target.profileId || '',
            inviteeAddr,
            txid,
            timestamp: nowIso(),
            status: 'pending'
        });
        saveJson(INVITE_SENT_KEY, next.slice(0, 120));
        S.statusText = `Invite sent to ${target.name || target.profileId || shortAddr(inviteeAddr)}.`;
        render();
    }

    async function acceptInvite(inviteId) {
        const wallet = activeWallet();
        const profile = activeProfile();
        const app = S.apps[APP_ID];
        const invite = app?.invites?.[inviteId];
        if (!wallet || !profile || !invite) throw new Error('Invite is not available on the active profile.');
        const senderAddr = invite.secret?.fromAddr || '';
        const anchors = [...new Set([senderAddr, wallet.address, profile.inboxAddr].filter(Boolean))];
        const data = `APP_INVITE_ACCEPT|${inviteId}|${APP_ID}|${wallet.address}|accepted|${nowIso()}`;
        await broadcastActions(wallet, [{ data, anchors }], 'Invite accepted:');
        if (!app.accepts[inviteId]) {
            app.accepts[inviteId] = {
                inviteId,
                appTxid: APP_ID,
                inviteeAddr: wallet.address,
                status: 'accepted',
                timestamp: nowIso(),
                txid: ''
            };
        }
        app.invites[inviteId].status = 'accepted';
        S.statusText = `Accepted invite ${inviteId}.`;
        render();
    }

    function groupPolicyFor(groupId) {
        return policyRows().find((policy) =>
            String(policy?.subjectType || '').toLowerCase() === 'group' &&
            String(policy?.subjectRef || '') === String(groupId || '') &&
            String(policy?.resourceType || '').toLowerCase() === 'group' &&
            String(policy?.resourceRef || '') === String(groupId || '')
        ) || null;
    }

    async function saveUnknownAccessDefaults() {
        saveSettings();
        S.statusText = 'Unknown sender and default call rules saved.';
        render();
    }

    async function saveSelectedGroupPolicy() {
        const groupId = String(S.selectedAccessGroupId || '').trim();
        if (!groupId) throw new Error('Select one group first.');
        const root = document.getElementById(ROOT_ID);
        const actions = [];
        if (root.querySelector('[data-access-action="group.chat.join"]')?.checked) actions.push('group.chat.join');
        if (root.querySelector('[data-access-action="group.chat.post"]')?.checked) actions.push('group.chat.post');
        if (root.querySelector('[data-access-action="group.call.join"]')?.checked) actions.push('group.call.join');
        if (root.querySelector('[data-access-action="group.call.ring"]')?.checked) actions.push('group.call.ring');
        const group = groupDirectory()[groupId];
        const items = policyRows().filter((policy) => policy !== groupPolicyFor(groupId));
        if (actions.length) {
            items.push({
                _id: Date.now(),
                _ts: nowIso(),
                name: `${group?.name || groupId} runtime access`,
                effect: 'allow',
                subjectType: 'group',
                subjectRef: groupId,
                resourceType: 'group',
                resourceRef: groupId,
                actions
            });
        }
        await savePolicies(items);
        S.statusText = actions.length
            ? `Saved runtime policy for ${group?.name || groupId}.`
            : `Removed runtime policy for ${group?.name || groupId}.`;
        render();
    }

    function parseWalletImport(text) {
        const lines = String(text || '').split('\n');
        const results = [];
        let pendingLabel = '';
        const wifRegex = /([LK][1-9A-HJ-NP-Za-km-z]{50,51})/g;
        lines.forEach((line, index) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            const labelMatch = trimmed.match(/^([A-Za-z0-9 _-]{1,40})\s*:/);
            if (labelMatch && !/wif/i.test(trimmed)) pendingLabel = labelMatch[1].trim();
            const matches = [...trimmed.matchAll(wifRegex)];
            matches.forEach((match) => {
                results.push({
                    label: pendingLabel || (labelMatch ? labelMatch[1].trim() : `Wallet ${results.length + 1}`),
                    wif: match[1],
                    line: index + 1
                });
                pendingLabel = '';
            });
        });
        const deduped = new Map();
        results.forEach((item, index) => {
            if (!deduped.has(item.wif)) deduped.set(item.wif, { ...item, label: item.label || `Wallet ${index + 1}` });
        });
        return [...deduped.values()];
    }

    function importWallets(storage) {
        const parsed = parseWalletImport(S.importText);
        if (!parsed.length) {
            S.statusText = 'No WIFs found in the pasted text.';
            render();
            return;
        }
        const next = [];
        parsed.forEach((item, index) => {
            try {
                const address = deriveAddrFromWif(item.wif);
                next.push({
                    id: address,
                    label: item.label || `Wallet ${index + 1}`,
                    address,
                    wif: item.wif
                });
            } catch (_) {}
        });
        if (!next.length) {
            S.statusText = 'Wallet import failed. Check the pasted WIF values.';
            render();
            return;
        }
        S.wallets = next;
        S.activeWalletId = next[0].id;
        S.importText = '';
        S.statusText = `Imported ${next.length} wallet(s) into ${storage === 'local' ? 'browser' : 'session'} storage.`;
        saveWallets(storage);
        render();
    }

    function shortAddr(value, head = 10, tail = 6) {
        const text = String(value || '');
        if (!text) return '';
        if (text.length <= head + tail + 3) return text;
        return `${text.slice(0, head)}...${text.slice(-tail)}`;
    }

    function escapeHtml(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeAttr(value) {
        return escapeHtml(value).replace(/`/g, '&#96;');
    }

    // Non-blocking prompt() replacement — native prompt() freezes the tab and
    // is invisible to headless/automation testing. Promise-based DOM modal,
    // anchored inside #v3 so shell theming applies (falls back to body if #v3
    // isn't mounted yet), styled to this module's own dark/orange palette.
    // Enter submits / Escape cancels, resolves the typed value or null on
    // cancel — same contract as native prompt() so call sites need no other
    // changes besides awaiting it.
    function _promptAsync(msg, def) {
        return new Promise((resolve) => {
            try {
                const root = document.getElementById('v3') || document.body;
                const overlay = document.createElement('div');
                overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center';
                overlay.innerHTML = `
                    <div style="max-width:420px;width:90%;background:#081014;border:1px solid rgba(148,163,184,.24);border-radius:10px;padding:18px;box-shadow:0 8px 32px rgba(0,0,0,.5)">
                        <div style="color:#eef5f3;font-size:13px;white-space:pre-wrap;line-height:1.5;margin-bottom:12px">${escapeHtml(msg)}</div>
                        <input id="messenger-prompt-input" style="width:100%;box-sizing:border-box;background:#05090c;border:1px solid rgba(148,163,184,.24);color:#eef5f3;border-radius:6px;padding:7px 10px;font-size:13px;outline:none;font-family:inherit;margin-bottom:14px"/>
                        <div style="display:flex;gap:8px;justify-content:flex-end">
                            <button id="messenger-prompt-cancel" type="button" style="background:transparent;border:1px solid rgba(148,163,184,.24);color:#8ea49f;border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer">Cancel</button>
                            <button id="messenger-prompt-ok" type="button" style="background:rgba(249,115,22,.14);border:1px solid rgba(249,115,22,.32);color:#eef5f3;border-radius:6px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer">OK</button>
                        </div>
                    </div>`;
                root.appendChild(overlay);
                const input = overlay.querySelector('#messenger-prompt-input');
                input.value = def || '';
                input.focus();
                input.select();
                let settled = false;
                const done = (val) => {
                    if (settled) return;
                    settled = true;
                    overlay.remove();
                    resolve(val);
                };
                overlay.querySelector('#messenger-prompt-ok').onclick = () => done(input.value);
                overlay.querySelector('#messenger-prompt-cancel').onclick = () => done(null);
                overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') done(input.value);
                    if (e.key === 'Escape') done(null);
                });
            } catch (_) {
                resolve(null);
            }
        });
    }

    function messengerLabUrl() {
        return new URL('../messenger_lab.html', window.location.href).toString();
    }

    function openLegacyWorkspace() {
        window.open(messengerLabUrl(), '_blank', 'noopener,noreferrer');
    }

    function summary() {
        const messages = sentMessages();
        const invites = inviteSummaries();
        const threads = threadSummaries();
        return {
            wallets: S.wallets.length,
            profiles: S.profileOrder.length,
            ownedProfiles: S.ownedProfileIds.length,
            messages: messages.length,
            invites: invites.length,
            threads: threads.length,
            people: peopleSummaries().length,
            channels: channelSummaries().length
        };
    }

    function threadKeyForMessage(item) {
        return item.recipientProfileId || item.recipientAddr || item.senderAddr || item.txid || '';
    }

    function threadTitleForMessage(item) {
        const address = item.recipientAddr || item.senderAddr || '';
        const profile = Object.values(S.profiles || {}).find((candidate) =>
            candidate.profileId === item.recipientProfileId || candidate.address === address || candidate.inboxAddr === address
        );
        return profile?.name || profile?.profileId || item.recipientProfileId || shortAddr(address || 'Unknown');
    }

    function threadSummaries() {
        const wallet = activeWallet();
        const profile = activeProfile();
        const rows = sentMessages()
            .filter((item) => {
                if (profile?.profileId) return item.profileId === profile.profileId;
                if (!wallet) return true;
                return item.senderAddr === wallet.address || item.recipientAddr === wallet.address;
            })
            .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
        const byThread = new Map();
        rows.forEach((item) => {
            const key = threadKeyForMessage(item);
            if (!key) return;
            if (!byThread.has(key)) {
                byThread.set(key, {
                    id: key,
                    title: threadTitleForMessage(item),
                    address: item.recipientAddr || item.senderAddr || '',
                    profileId: item.recipientProfileId || item.profileId || '',
                    lastText: item.text || item.body || '',
                    lastTs: item.timestamp || '',
                    encrypted: !!item.encrypted,
                    items: []
                });
            }
            byThread.get(key).items.push(item);
        });
        (S.inboxMessages || []).forEach((item) => {
            const key = item.senderAddr || item.msgId || item.txid;
            if (!key) return;
            if (!byThread.has(key)) {
                byThread.set(key, {
                    id: key,
                    title: shortAddr(item.senderAddr || 'Unknown'),
                    address: item.senderAddr || '',
                    profileId: '',
                    lastText: item.text || item.body || '',
                    lastTs: item.timestamp || '',
                    encrypted: !!item.encrypted,
                    items: []
                });
            }
            byThread.get(key).items.push(item);
            if (String(item.timestamp || '') > String(byThread.get(key).lastTs || '')) {
                byThread.get(key).lastTs = item.timestamp || byThread.get(key).lastTs;
                byThread.get(key).lastText = item.text || item.body || byThread.get(key).lastText;
            }
        });
        return [...byThread.values()];
    }

    function selectedThread() {
        const rows = threadSummaries();
        if (!rows.length) return null;
        return rows.find((item) => item.id === S.selectedThreadId) || rows[0];
    }

    function uniqueContactsFromFolders() {
        const map = new Map();
        (S.activeFolders.contacts || []).forEach((item) => {
            const key = item.addr || item.inboxAddr || item.profileId || item.name;
            if (!key || map.has(key)) return;
            map.set(key, item);
        });
        return [...map.values()];
    }

    function groupDirectory() {
        const groups = {};
        (S.activeFolders.groups || []).forEach((item) => {
            const groupId = String(item.groupId || '').trim();
            if (!groupId) return;
            if (!groups[groupId]) groups[groupId] = { groupId, name: item.name || groupId, members: [] };
            groups[groupId].members.push(item);
        });
        return groups;
    }

    function policyRows() {
        return Array.isArray(S.activeFolders.policies) ? S.activeFolders.policies : [];
    }

    function parsePolicyActions(policy) {
        const raw = Array.isArray(policy?.actions) ? policy.actions : String(policy?.actions || '');
        return (Array.isArray(raw) ? raw : raw.split(','))
            .map((item) => String(item || '').trim())
            .filter(Boolean);
    }

    function isKnownProfile(profile) {
        if (!profile) return false;
        return uniqueContactsFromFolders().some((item) =>
            item.profileId === profile.profileId ||
            (item.addr && item.addr === profile.address) ||
            (item.inboxAddr && item.inboxAddr === profile.inboxAddr)
        );
    }

    function isPolicyActive(policy) {
        const exp = Number(policy?.expiresAt || 0);
        if (!exp) return true;
        return exp > Math.floor(Date.now() / 1000);
    }

    function policySubjectMatches(policy, context = {}) {
        const subjectType = String(policy?.subjectType || '').trim().toLowerCase();
        const subjectRef = String(policy?.subjectRef || '').trim();
        if (!subjectType || subjectType === 'any') return true;
        if (subjectType === 'unknown') return !!context.isUnknown;
        if (subjectType === 'known') return !!context.isKnown;
        if (subjectType === 'profile') {
            return !!(context.profile && (subjectRef === context.profile.profileId || subjectRef === context.profile.address || subjectRef === context.profile.inboxAddr));
        }
        if (subjectType === 'group') return !!(context.groupId && subjectRef === context.groupId);
        return false;
    }

    function policyResourceMatches(policy, resourceType, resourceRef) {
        const pType = String(policy?.resourceType || '').trim().toLowerCase();
        const pRef = String(policy?.resourceRef || '').trim();
        if (!pType || pType === 'app') return !resourceType || resourceType === 'app';
        if (pType !== String(resourceType || '').trim().toLowerCase()) return false;
        if (!pRef || pRef === '*' || pRef === 'all') return true;
        return pRef === String(resourceRef || '').trim();
    }

    function matchingPolicies(action, context = {}, resourceType = 'app', resourceRef = '') {
        return policyRows().filter((policy) =>
            isPolicyActive(policy) &&
            parsePolicyActions(policy).includes(action) &&
            policySubjectMatches(policy, context) &&
            policyResourceMatches(policy, resourceType, resourceRef)
        );
    }

    function defaultPolicyDecision(action, context = {}, resourceType = 'app', resourceRef = '') {
        const known = !!context.isKnown;
        const unknown = !!context.isUnknown;
        if (action === 'dm.receive.known') return true;
        if (action === 'dm.receive.unknown') return !!S.settings.allowUnknownMessages;
        if (action === 'invite.accept') return true;
        if (action === 'invite.send') return known || !!S.settings.allowUnknownInvites;
        if (action === 'call.receive.known' || action === 'call.start.known') {
            return S.settings.requirePolicyForCall ? false : known;
        }
        if (action === 'call.receive.unknown' || action === 'call.start.unknown') {
            if (S.settings.requirePolicyForCall) return false;
            return !!S.settings.allowUnknownCalls || unknown;
        }
        if (action === 'group.chat.join' || action === 'group.chat.post' || action === 'group.call.join' || action === 'group.call.ring') {
            return !!matchingPolicies(action, context, resourceType, resourceRef).length;
        }
        return false;
    }

    function evaluatePolicy(action, context = {}, resourceType = 'app', resourceRef = '') {
        const matched = matchingPolicies(action, context, resourceType, resourceRef);
        if (matched.length) return { allowed: true, source: 'policy', matched };
        return { allowed: defaultPolicyDecision(action, context, resourceType, resourceRef), source: 'default', matched: [] };
    }

    function runtimePolicySnapshotForProfile(profile) {
        const known = isKnownProfile(profile);
        const context = { profile, isKnown: known, isUnknown: !known };
        return {
            known,
            receiveDm: evaluatePolicy(known ? 'dm.receive.known' : 'dm.receive.unknown', context, 'dm', profile?.profileId || profile?.address || ''),
            sendInvite: evaluatePolicy('invite.send', context, 'dm', profile?.profileId || profile?.address || ''),
            startCall: evaluatePolicy(known ? 'call.start.known' : 'call.start.unknown', context, 'call', profile?.profileId || profile?.address || ''),
            receiveCall: evaluatePolicy(known ? 'call.receive.known' : 'call.receive.unknown', context, 'call', profile?.profileId || profile?.address || '')
        };
    }

    function runtimePolicySnapshotForGroup(groupId) {
        const context = { groupId, isKnown: true, isUnknown: false };
        return {
            group: groupDirectory()[groupId] || null,
            join: evaluatePolicy('group.chat.join', context, 'group', groupId),
            post: evaluatePolicy('group.chat.post', context, 'group', groupId),
            callJoin: evaluatePolicy('group.call.join', context, 'group', groupId),
            callRing: evaluatePolicy('group.call.ring', context, 'group', groupId)
        };
    }

    function incomingInvites() {
        const app = S.apps[APP_ID];
        const profile = activeProfile();
        const wallet = activeWallet();
        const myAddrs = new Set([profile?.inboxAddr, wallet?.address, profile?.address].filter(Boolean));
        return app
            ? Object.values(app.invites || {})
                .filter((invite) => myAddrs.has(invite.inviteeAddr))
                .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')))
            : [];
    }

    function activeGrantRows() {
        const ownerId = activeProfile() ? `pf_${activeProfile().profileId}` : '';
        if (!ownerId) return [];
        const nowSec = Math.floor(Date.now() / 1000);
        const rows = [];
        Object.entries(S.ekGrants || {}).forEach(([key, grants]) => {
            if (!key.startsWith(`${ownerId}__`)) return;
            const nodeId = key.slice(`${ownerId}__`.length);
            const revoked = new Set((S.ekRevokes[key] || []).map((item) => item.granteeAddr));
            const latestByAddr = new Map();
            (grants || []).forEach((grant) => {
                if (grant?.granteeAddr) latestByAddr.set(grant.granteeAddr, grant);
            });
            latestByAddr.forEach((grant, granteeAddr) => {
                if (revoked.has(granteeAddr)) return;
                if (grant.expiresAt && grant.expiresAt <= nowSec) return;
                rows.push({ nodeId, ...grant });
            });
        });
        return rows.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
    }

    function peopleSummaries() {
        const people = new Map();
        uniqueContactsFromFolders().forEach((item) => {
            const key = item.addr || item.inboxAddr || item.profileId || item.name;
            if (!key || people.has(key)) return;
            const linked = item.profileId ? S.profiles[item.profileId] : null;
            const profile = linked || Object.values(S.profiles || {}).find((candidate) =>
                (item.addr && candidate.address === item.addr) ||
                (item.inboxAddr && candidate.inboxAddr === item.inboxAddr)
            ) || null;
            const runtime = profile ? runtimePolicySnapshotForProfile(profile) : null;
            people.set(key, {
                id: key,
                label: item.name || profile?.name || profile?.profileId || shortAddr(key),
                address: item.addr || profile?.address || item.inboxAddr || profile?.inboxAddr || '',
                inboxAddr: item.inboxAddr || profile?.inboxAddr || '',
                profileId: item.profileId || profile?.profileId || '',
                kind: 'contact',
                known: true,
                profile: profile || null,
                note: runtime
                    ? `Contact · DM ${runtime.receiveDm.allowed ? 'allowed' : 'blocked'} · Call ${runtime.startCall.allowed ? 'allowed' : 'blocked'}`
                    : 'Contact from encrypted workspace'
            });
        });
        Object.values(S.profiles || {}).forEach((profile) => {
            if (!profile?.address && !profile?.inboxAddr) return;
            const key = profile.address || profile.inboxAddr;
            if (!people.has(key)) {
                const runtime = runtimePolicySnapshotForProfile(profile);
                people.set(key, {
                    id: key,
                    label: profile.name || profile.profileId || shortAddr(key),
                    address: profile.address || profile.inboxAddr || '',
                    inboxAddr: profile.inboxAddr || '',
                    profileId: profile.profileId || '',
                    kind: 'profile',
                    known: runtime.known,
                    profile,
                    note: profile.inboxAddr
                        ? `${runtime.known ? 'Known' : 'Public'} PF · DM ${runtime.receiveDm.allowed ? 'allowed' : 'blocked'} · Call ${runtime.startCall.allowed ? 'allowed' : 'blocked'}`
                        : 'Profile metadata only'
                });
            }
        });
        (S.inboxMessages || []).forEach((item) => {
            const key = item.senderAddr || item.txid;
            if (!key || people.has(key)) return;
            const profile = Object.values(S.profiles || {}).find((candidate) =>
                candidate.address === item.senderAddr || candidate.inboxAddr === item.senderAddr
            ) || null;
            const runtime = profile ? runtimePolicySnapshotForProfile(profile) : null;
            people.set(key, {
                id: key,
                label: profile?.name || profile?.profileId || shortAddr(item.senderAddr || key),
                address: item.senderAddr || '',
                inboxAddr: profile?.inboxAddr || '',
                profileId: profile?.profileId || '',
                kind: 'inbox',
                known: runtime?.known || false,
                profile,
                note: item.encrypted ? 'Inbox BT decrypted' : 'Inbox BT seen'
            });
        });
        sentMessages().forEach((item) => {
            const key = item.recipientAddr || item.senderAddr;
            if (!key) return;
            if (!people.has(key)) {
                people.set(key, {
                    id: key,
                    label: item.recipientProfileId || shortAddr(key),
                    address: key,
                    inboxAddr: '',
                    profileId: item.recipientProfileId || '',
                    kind: 'message',
                    known: false,
                    profile: null,
                    note: item.encrypted ? 'Encrypted BT seen' : 'Plain BT seen'
                });
            }
        });
        sentInvites().forEach((item) => {
            const key = item.inviteeAddr;
            if (!key) return;
            if (!people.has(key)) {
                people.set(key, {
                    id: key,
                    label: item.targetProfileId || shortAddr(key),
                    address: key,
                    inboxAddr: '',
                    profileId: item.targetProfileId || '',
                    kind: 'invite',
                    known: false,
                    profile: null,
                    note: `${item.status || 'pending'} invite`
                });
            }
        });
        return [...people.values()];
    }

    function channelSummaries() {
        const byChannel = new Map();
        Object.values(groupDirectory()).forEach((group) => {
            const runtime = runtimePolicySnapshotForGroup(group.groupId);
            byChannel.set(group.groupId, {
                id: group.groupId,
                title: group.name || group.groupId,
                groupId: group.groupId,
                invites: 0,
                pending: 0,
                members: group.members.length,
                runtime
            });
        });
        sentInvites().forEach((item) => {
            const key = item.appTxid || 'messenger';
            if (!byChannel.has(key)) {
                byChannel.set(key, {
                    id: key,
                    title: item.appTxid || 'Messenger Scope',
                    groupId: '',
                    invites: 0,
                    pending: 0,
                    members: 0,
                    runtime: null
                });
            }
            const channel = byChannel.get(key);
            channel.invites += 1;
            if (item.status !== 'accepted') channel.pending += 1;
        });
        return [...byChannel.values()];
    }

    function selectedInvite() {
        const rows = inviteSummaries();
        if (!rows.length) return null;
        return rows.find((item) => item.inviteId === S.selectedInviteId) || rows[0];
    }

    function inviteSummaries() {
        const outbound = sentInvites().map((item) => ({ ...item, direction: 'outbound' }));
        const inbound = incomingInvites().map((item) => ({ ...item, direction: 'inbound' }));
        return [...inbound, ...outbound].sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
    }

    function selectedPerson() {
        const rows = peopleSummaries();
        if (!rows.length) return null;
        return rows.find((item) => item.id === S.selectedPersonId) || rows[0];
    }

    function selectedChannel() {
        const rows = channelSummaries();
        if (!rows.length) return null;
        return rows.find((item) => item.id === S.selectedChannelId) || rows[0];
    }

    function normalizeSelections() {
        const thread = selectedThread();
        const invite = selectedInvite();
        const person = selectedPerson();
        const channel = selectedChannel();
        S.selectedThreadId = thread?.id || '';
        S.selectedInviteId = invite?.inviteId || '';
        S.selectedPersonId = person?.id || '';
        S.selectedChannelId = channel?.id || '';
        const groupIds = Object.keys(groupDirectory());
        if (!groupIds.includes(S.selectedAccessGroupId)) {
            S.selectedAccessGroupId = channel?.groupId || groupIds[0] || '';
        }
    }

    function describeNode(nodeId) {
        return {
            wallet: 'Wallet import, session, and consent',
            profiles: 'Owned identity view migration',
            chats: 'Native thread list and conversation view',
            people: 'Contacts and discovery migration',
            channels: 'Groups and room scopes',
            invites: 'Outbound/inbound invite flow',
            access: 'Policies and unknown sender rules',
            calls: 'Runtime signaling and media policy',
            technical: 'Debug and migration surface',
            settings: 'Relays, privacy, and fallback behavior'
        }[nodeId] || '';
    }

    function panelMeta(nodeId) {
        return {
            wallet: { title: 'Wallet', subtitle: 'Session and identity control' },
            profiles: { title: 'Profiles', subtitle: 'Owned identities and migration status' },
            chats: { title: 'Chats', subtitle: 'Native threads without iframe reloads' },
            people: { title: 'People', subtitle: 'Contacts, recipients, and discovery history' },
            channels: { title: 'Channels', subtitle: 'Shared scopes and group migration' },
            invites: { title: 'Invites', subtitle: 'APP_INVITE activity and status' },
            access: { title: 'Access', subtitle: 'Policy model and runtime rules' },
            calls: { title: 'Calls', subtitle: 'WebRTC and relay policy path' },
            technical: { title: 'Technical', subtitle: 'Native shell state and migration notes' },
            settings: { title: 'Settings', subtitle: 'Default worker config and overrides' }
        }[nodeId];
    }

    function ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${ROOT_ID}{
                position:fixed;
                inset:0;
                z-index:9999;
                display:grid;
                grid-template-rows:auto 1fr;
                color:#eef5f3;
                font-family:"IBM Plex Mono",monospace;
                background:
                    radial-gradient(circle at top left, rgba(20,184,166,.12), transparent 24%),
                    radial-gradient(circle at top right, rgba(249,115,22,.14), transparent 30%),
                    linear-gradient(180deg, #081014 0%, #05090c 100%);
            }
            #${ROOT_ID} *{box-sizing:border-box}
            #${ROOT_ID} .hdr{
                display:flex;
                align-items:center;
                justify-content:space-between;
                gap:16px;
                padding:10px 14px;
                border-bottom:1px solid rgba(148,163,184,.16);
                background:rgba(6,11,13,.92);
            }
            #${ROOT_ID} .hdr-main{display:flex;align-items:center;gap:10px}
            #${ROOT_ID} .hdr-title{font-weight:700;letter-spacing:.02em}
            #${ROOT_ID} .hdr-sub{color:#8ea49f;font-size:11px}
            #${ROOT_ID} .hdr-actions{display:flex;align-items:center;gap:8px}
            #${ROOT_ID} .btn,
            #${ROOT_ID} .btn-secondary,
            #${ROOT_ID} .btn-ghost{
                border:1px solid rgba(148,163,184,.22);
                background:rgba(255,255,255,.04);
                color:inherit;
                border-radius:10px;
                padding:8px 10px;
                cursor:pointer;
                text-decoration:none;
                font:inherit;
            }
            #${ROOT_ID} .btn{background:rgba(249,115,22,.14);border-color:rgba(249,115,22,.32)}
            #${ROOT_ID} .layout{
                min-height:0;
                display:grid;
                grid-template-columns:260px minmax(0,1fr) 320px;
                gap:1px;
                background:rgba(148,163,184,.08);
            }
            #${ROOT_ID} .pane{min-height:0;background:rgba(8,14,18,.94)}
            #${ROOT_ID} .nav{display:grid;grid-template-rows:auto 1fr auto}
            #${ROOT_ID} .nav-head,
            #${ROOT_ID} .side-head{
                padding:14px;
                border-bottom:1px solid rgba(148,163,184,.12);
            }
            #${ROOT_ID} .nav-list{
                padding:12px;
                overflow:auto;
                display:grid;
                gap:8px;
            }
            #${ROOT_ID} .nav-item{
                width:100%;
                border:1px solid rgba(148,163,184,.12);
                background:rgba(255,255,255,.02);
                color:inherit;
                border-radius:16px;
                padding:12px;
                display:flex;
                align-items:center;
                justify-content:space-between;
                gap:10px;
                cursor:pointer;
            }
            #${ROOT_ID} .nav-item.active{
                border-color:rgba(249,115,22,.36);
                background:rgba(249,115,22,.12);
            }
            #${ROOT_ID} .nav-left{display:flex;align-items:center;gap:10px;min-width:0}
            #${ROOT_ID} .nav-icon{
                width:32px;height:32px;border-radius:11px;display:flex;align-items:center;justify-content:center;
                background:rgba(255,255,255,.04);flex-shrink:0
            }
            #${ROOT_ID} .nav-copy strong,
            #${ROOT_ID} .nav-copy div{
                display:block;
                overflow:hidden;
                text-overflow:ellipsis;
                white-space:nowrap;
            }
            #${ROOT_ID} .nav-copy div{color:#8ea49f;font-size:11px;margin-top:4px}
            #${ROOT_ID} .nav-foot{padding:12px;border-top:1px solid rgba(148,163,184,.12);color:#8ea49f;font-size:11px;line-height:1.5}
            #${ROOT_ID} .main{
                min-height:0;
                display:grid;
                grid-template-rows:auto 1fr;
            }
            #${ROOT_ID} .main-head{
                padding:18px 20px;
                border-bottom:1px solid rgba(148,163,184,.12);
                display:grid;
                gap:8px;
            }
            #${ROOT_ID} .main-head p{margin:0;color:#8ea49f;font-size:13px;line-height:1.6}
            #${ROOT_ID} .main-body{
                overflow:auto;
                padding:20px;
                display:grid;
                gap:16px;
            }
            #${ROOT_ID} .card,
            #${ROOT_ID} .list-note{
                border:1px solid rgba(148,163,184,.12);
                border-radius:18px;
                background:rgba(255,255,255,.02);
                padding:14px;
                display:grid;
                gap:10px;
            }
            #${ROOT_ID} .grid{
                display:grid;
                gap:14px;
            }
            #${ROOT_ID} .grid.cols-2{
                grid-template-columns:minmax(240px,320px) minmax(0,1fr);
            }
            #${ROOT_ID} .list{
                display:grid;
                gap:10px;
            }
            #${ROOT_ID} .item{
                border:1px solid rgba(148,163,184,.12);
                background:rgba(255,255,255,.02);
                border-radius:14px;
                padding:12px;
                display:grid;
                gap:6px;
                cursor:pointer;
            }
            #${ROOT_ID} .item.active{
                border-color:rgba(249,115,22,.34);
                background:rgba(249,115,22,.10);
            }
            #${ROOT_ID} .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
            #${ROOT_ID} .row-between{display:flex;justify-content:space-between;gap:12px;align-items:center}
            #${ROOT_ID} .pill{
                padding:6px 10px;
                border-radius:999px;
                border:1px solid rgba(148,163,184,.16);
                background:rgba(255,255,255,.03);
                color:#8ea49f;
                font-size:11px;
            }
            #${ROOT_ID} .pill.good{border-color:rgba(34,197,94,.28);background:rgba(34,197,94,.12);color:#d2ffe3}
            #${ROOT_ID} .pill.warn{border-color:rgba(245,158,11,.28);background:rgba(245,158,11,.12);color:#ffe4b3}
            #${ROOT_ID} textarea,
            #${ROOT_ID} input,
            #${ROOT_ID} select{
                width:100%;
                border-radius:12px;
                border:1px solid rgba(148,163,184,.16);
                background:rgba(7,12,15,.92);
                color:#eef5f3;
                padding:10px 12px;
                font:inherit;
            }
            #${ROOT_ID} .side{
                display:grid;
                grid-template-rows:auto 1fr;
                min-height:0;
            }
            #${ROOT_ID} .side-body{
                overflow:auto;
                padding:14px;
                display:grid;
                gap:14px;
            }
            #${ROOT_ID} .muted{color:#8ea49f}
            #${ROOT_ID} .help{color:#8ea49f;font-size:12px;line-height:1.55}
            #${ROOT_ID} pre{
                margin:0;
                white-space:pre-wrap;
                word-break:break-word;
                color:#d8e5e0;
                font:12px/1.5 "IBM Plex Mono",monospace;
            }
            @media (max-width: 1180px){
                #${ROOT_ID} .layout{
                    grid-template-columns:220px minmax(0,1fr);
                    grid-template-rows:minmax(0,1fr) auto;
                }
                #${ROOT_ID} .side{grid-column:1/-1;border-top:1px solid rgba(148,163,184,.08)}
            }
            @media (max-width: 860px){
                #${ROOT_ID} .layout{grid-template-columns:1fr}
                #${ROOT_ID} .nav-list{grid-template-columns:repeat(2,minmax(0,1fr))}
                #${ROOT_ID} .grid.cols-2{grid-template-columns:1fr}
            }
        `;
        document.head.appendChild(style);
    }

    function unmount() {
        const root = document.getElementById(ROOT_ID);
        if (root) root.remove();
    }

    function renderTree() {
        return TREE.map((node) => `
            <button class="nav-item ${S.selectedNode === node.id ? 'active' : ''}" type="button" data-node-id="${node.id}">
                <span class="nav-left">
                    <span class="nav-icon">${node.icon}</span>
                    <span class="nav-copy">
                        <strong>${escapeHtml(node.label)}</strong>
                        <div>${escapeHtml(describeNode(node.id))}</div>
                    </span>
                </span>
            </button>
        `).join('');
    }

    function renderWalletView() {
        const wallet = activeWallet();
        return `
            <div class="grid cols-2">
                <section class="card">
                    <strong>Import Wallets</strong>
                    <textarea rows="10" id="${ROOT_ID}-wallet-import" placeholder="Paste free-form wallet text here. The parser extracts WIFs from notes like:&#10;Master WIF: L...">${escapeHtml(S.importText)}</textarea>
                    <div class="row">
                        <button class="btn" type="button" data-action="import-session">Import Once</button>
                        <button class="btn-secondary" type="button" data-action="import-local">Remember</button>
                        <button class="btn-ghost" type="button" data-action="clear-wallets">Clear</button>
                    </div>
                    <div class="help">Wallets stay local in the browser. Native profile/workspace loading is now part of this module, and relay URLs remain replaceable for paid or self-hosted deployments.</div>
                </section>
                <section class="card">
                    <strong>Current Session</strong>
                    ${wallet ? `
                        <div class="list-note">
                            <div class="row-between">
                                <strong>${escapeHtml(wallet.label)}</strong>
                                <span class="pill good">${escapeHtml(shortAddr(wallet.address, 12, 6))}</span>
                            </div>
                            <div class="help">${escapeHtml(wallet.address)}</div>
                        </div>
                    ` : '<div class="help">No wallet loaded yet.</div>'}
                    <div class="help">${escapeHtml(S.statusText || 'Use Wallet to import or clear local session data.')}</div>
                </section>
            </div>
            <section class="card">
                <div class="row-between">
                    <strong>Wallets In Session</strong>
                    <span class="pill">${S.wallets.length}</span>
                </div>
                <div class="list">
                    ${S.wallets.length ? S.wallets.map((wallet) => `
                        <article class="item ${wallet.id === S.activeWalletId ? 'active' : ''}" data-wallet-id="${escapeAttr(wallet.id)}">
                            <strong>${escapeHtml(wallet.label)}</strong>
                            <div class="muted">${escapeHtml(wallet.address)}</div>
                        </article>
                    `).join('') : '<div class="help">No wallet session loaded.</div>'}
                </div>
            </section>
        `;
    }

    function renderProfilesView() {
        const wallet = activeWallet();
        const owned = S.ownedProfileIds.map((id) => S.profiles[id]).filter(Boolean);
        return `
            <section class="card">
                <div class="row-between">
                    <strong>Profiles</strong>
                    <span class="pill ${owned.length ? 'good' : 'warn'}">${owned.length} owned</span>
                </div>
                <div class="help">Owned profiles are resolved from PF anchors, then the selected profile can load its encrypted workspace natively from the _index manifest and folder nodes.</div>
                <div class="row">
                    <button class="btn" type="button" data-action="refresh-owned">Refresh Owned Profiles</button>
                    <button class="btn-secondary" type="button" data-action="refresh-workspace" ${activeProfile() ? '' : 'disabled'}>Load Workspace</button>
                    <button class="btn-ghost" type="button" data-action="go-wallet">Wallet</button>
                </div>
                <div class="help">${escapeHtml(S.statusText || (S.profileScanStatus === 'refreshing' ? 'Scanning profiles...' : ''))}</div>
            </section>
            <section class="card">
                <strong>Current Identity Base</strong>
                ${wallet ? `
                    <div class="list-note">
                        <strong>${escapeHtml(wallet.label)}</strong>
                        <div class="help">${escapeHtml(wallet.address)}</div>
                        <div class="help">Connected wallet base for owned PF matching.</div>
                    </div>
                ` : '<div class="help">Import a wallet first.</div>'}
            </section>
            <section class="list">
                ${owned.length ? owned.map((profile) => `
                    <article class="item ${profile.profileId === S.activeProfileId ? 'active' : ''}" data-owned-profile-id="${escapeAttr(profile.profileId)}">
                        <div class="row-between">
                            <strong>${escapeHtml(profile.name || profile.profileId)}</strong>
                            <span class="pill good">${escapeHtml(profile.profileId)}</span>
                        </div>
                        <div class="muted">${escapeHtml(profile.inboxAddr || '')}</div>
                        <div class="help">${escapeHtml(profile.description || 'Public PF record matched to this wallet.')}</div>
                    </article>
                `).join('') : '<div class="help">No owned PF records loaded yet. Press Refresh Owned Profiles.</div>'}
            </section>
        `;
    }

    function renderChatsView() {
        const threads = threadSummaries();
        const thread = selectedThread();
        const profile = activeProfile();
        const target = recipientFromSelection();
        return `
            <div class="grid cols-2">
                <section class="card">
                    <div class="row-between">
                        <strong>Threads</strong>
                        <span class="pill">${threads.length}</span>
                    </div>
                    <div class="row">
                        <button class="btn" type="button" data-action="refresh-workspace" ${profile ? '' : 'disabled'}>Refresh Workspace</button>
                    </div>
                    <div class="help">${escapeHtml(S.statusText || (S.workspaceStatus === 'refreshing' ? 'Loading contacts, invites, and inbox...' : ''))}</div>
                    <div class="list">
                        ${threads.length ? threads.map((item) => `
                            <article class="item ${thread?.id === item.id ? 'active' : ''}" data-thread-id="${escapeAttr(item.id)}">
                                <strong>${escapeHtml(item.title)}</strong>
                                <div class="muted">${escapeHtml(item.lastText || 'No message preview')}</div>
                                <div class="row">
                                    <span class="pill ${item.encrypted ? 'good' : ''}">${item.encrypted ? 'Encrypted seen' : 'Plain BT'}</span>
                                    <span class="pill">${escapeHtml(item.lastTs || '')}</span>
                                </div>
                            </article>
                        `).join('') : '<div class="help">No local thread history yet. Native chat is reading your persisted BT history while chain sync migration is in progress.</div>'}
                    </div>
                </section>
                <section class="card">
                    <div class="row-between">
                        <strong>${escapeHtml(thread?.title || 'Conversation')}</strong>
                        <span class="pill">${S.encryptMessage ? 'Encrypt on send' : (thread?.encrypted ? 'E2E seen' : 'BT')}</span>
                    </div>
                    ${thread ? `
                        <div class="help">${escapeHtml(thread.address || 'No recipient address recorded')}</div>
                        <div class="row">
                            <button class="btn" type="button" data-action="live-chat" ${thread.address ? '' : 'disabled'}>Live Chat</button>
                            <button class="btn-secondary" type="button" data-action="live-call" ${thread.address ? '' : 'disabled'}>Call</button>
                            <button class="btn-ghost" type="button" data-action="send-invite" ${(target?.eciesPub && activeProfile()) ? '' : 'disabled'}>Invite</button>
                        </div>
                        <textarea id="${ROOT_ID}-compose" rows="4" placeholder="Write BT message to ${escapeAttr(thread.title || 'recipient')}...">${escapeHtml(S.composeText)}</textarea>
                        <label class="row-between"><span>Encrypt BT with recipient ECIES key</span><input id="${ROOT_ID}-encrypt-toggle" type="checkbox" ${S.encryptMessage ? 'checked' : ''} ${target?.eciesPub ? '' : 'disabled'}></label>
                        <div class="row">
                            <button class="btn" type="button" data-action="send-message">Send BT</button>
                            <button class="btn-secondary" type="button" data-action="send-plain-intro">Plain Intro</button>
                            <button class="btn-ghost" type="button" data-action="request-ecies" ${target ? '' : 'disabled'}>Request ECIES</button>
                        </div>
                        <div class="list">
                            ${thread.items.slice(0, 12).map((item) => `
                                <article class="list-note">
                                    <div class="row-between">
                                        <strong>${escapeHtml(item.senderAddr === activeWallet()?.address ? 'You' : shortAddr(item.senderAddr || 'Peer'))}</strong>
                                        <span class="muted">${escapeHtml(item.timestamp || '')}</span>
                                    </div>
                                    <div>${escapeHtml(item.text || item.body || '')}</div>
                                </article>
                            `).join('')}
                        </div>
                    ` : `
                        <div class="help">Select a thread to inspect local and inbox BT history. Native write flows come next, but runtime live chat/call launch already works here.</div>
                    `}
                </section>
            </div>
        `;
    }

    function renderPeopleView() {
        const people = peopleSummaries();
        const person = selectedPerson();
        return `
            <section class="card">
                <div class="row-between">
                    <strong>People</strong>
                    <span class="pill">${people.length}</span>
                </div>
                <div class="help">Contacts now come from the active profile's encrypted contacts folder first, then public PF discovery and seen message history fill the gaps.</div>
                <div class="row">
                    <button class="btn-secondary" type="button" data-action="refresh-workspace" ${activeProfile() ? '' : 'disabled'}>Refresh Workspace</button>
                    <button class="btn-secondary" type="button" data-action="live-chat" ${selectedPerson()?.address ? '' : 'disabled'}>Live Chat</button>
                    <button class="btn-ghost" type="button" data-action="live-call" ${selectedPerson()?.address ? '' : 'disabled'}>Call</button>
                    <button class="btn" type="button" data-action="add-contact" ${(person?.profile?.profileId || person?.profileId) ? '' : 'disabled'}>Add Contact</button>
                    <button class="btn-secondary" type="button" data-action="add-to-group" ${(person?.profile?.profileId || person?.profileId) ? '' : 'disabled'}>Add To Group</button>
                    <button class="btn-ghost" type="button" data-action="remove-contact" ${person?.kind === 'contact' ? '' : 'disabled'}>Remove Contact</button>
                    <button class="btn-ghost" type="button" data-action="send-invite" ${(person?.profile?.eciesPub || person?.profile?.profileId && person?.profile?.eciesPub) ? '' : 'disabled'}>Invite</button>
                </div>
            </section>
            <section class="list">
                ${people.length ? people.map((item) => `
                    <article class="item ${item.id === S.selectedPersonId ? 'active' : ''}" data-person-id="${escapeAttr(item.id)}">
                        <div class="row-between">
                            <strong>${escapeHtml(item.label)}</strong>
                            <span class="pill ${item.known ? 'good' : 'warn'}">${item.known ? 'known' : 'public'}</span>
                        </div>
                        <div class="muted">${escapeHtml(item.address)}</div>
                        <div class="help">${escapeHtml(item.note)}</div>
                    </article>
                `).join('') : '<div class="help">No local people directory yet.</div>'}
            </section>
        `;
    }

    function renderChannelsView() {
        const channels = channelSummaries();
        const channel = selectedChannel();
        return `
            <section class="card">
                <div class="row-between">
                    <strong>Channels</strong>
                    <span class="pill ${Object.keys(groupDirectory()).length ? 'good' : 'warn'}">${Object.keys(groupDirectory()).length} groups</span>
                </div>
                <div class="help">Groups now load from the encrypted groups folder. Runtime group chat and group call launchers use the same short-lived worker token model as direct messages.</div>
                <div class="row">
                    <button class="btn-secondary" type="button" data-action="refresh-workspace" ${activeProfile() ? '' : 'disabled'}>Refresh Workspace</button>
                    <button class="btn" type="button" data-action="group-chat" ${(selectedChannel()?.groupId && selectedChannel()?.runtime?.join.allowed && selectedChannel()?.runtime?.post.allowed) ? '' : 'disabled'}>Live Chat</button>
                    <button class="btn-ghost" type="button" data-action="group-call" ${(selectedChannel()?.groupId && (selectedChannel()?.runtime?.callJoin.allowed || selectedChannel()?.runtime?.callRing.allowed)) ? '' : 'disabled'}>Call Room</button>
                    <button class="btn-ghost" type="button" data-action="remove-group-member" ${(channel?.groupId && selectedPerson()?.profileId) ? '' : 'disabled'}>Remove Selected Person</button>
                </div>
            </section>
            <section class="list">
                ${channels.length ? channels.map((item) => `
                    <article class="item ${item.id === S.selectedChannelId ? 'active' : ''}" data-channel-id="${escapeAttr(item.id)}">
                        <strong>${escapeHtml(item.title)}</strong>
                        <div class="row">
                            ${item.members ? `<span class="pill">${item.members} member${item.members === 1 ? '' : 's'}</span>` : ''}
                            <span class="pill">${item.invites} invite${item.invites === 1 ? '' : 's'}</span>
                            <span class="pill ${item.pending ? 'warn' : 'good'}">${item.pending} pending</span>
                            ${item.runtime ? `<span class="pill ${(item.runtime.join.allowed && item.runtime.post.allowed) ? 'good' : 'warn'}">${(item.runtime.join.allowed && item.runtime.post.allowed) ? 'chat ok' : 'chat blocked'}</span>` : ''}
                        </div>
                    </article>
                `).join('') : '<div class="help">No channel-like scopes found in local invite history.</div>'}
            </section>
        `;
    }

    function renderInvitesView() {
        const invites = inviteSummaries();
        const invite = selectedInvite();
        return `
            <section class="card">
                <div class="row-between">
                    <strong>Invites</strong>
                    <span class="pill">${invites.length}</span>
                </div>
                <div class="help">Incoming and outbound APP_INVITE state is native here now. Decryption still follows the profile ECIES path encoded in PF records.</div>
                <div class="row">
                    <button class="btn-secondary" type="button" data-action="refresh-workspace" ${activeProfile() ? '' : 'disabled'}>Refresh Workspace</button>
                    <button class="btn" type="button" data-action="accept-invite" ${(invite?.direction === 'inbound' && invite?.status !== 'accepted') ? '' : 'disabled'}>Accept Invite</button>
                </div>
            </section>
            <section class="list">
                ${invites.length ? invites.map((item) => `
                    <article class="item ${item.inviteId === S.selectedInviteId ? 'active' : ''}" data-invite-id="${escapeAttr(item.inviteId)}">
                        <div class="row-between">
                            <strong>${escapeHtml(item.targetProfileId || shortAddr(item.inviteeAddr || 'unknown'))}</strong>
                            <span class="pill ${item.status === 'accepted' ? 'good' : 'warn'}">${escapeHtml(item.status || 'pending')}</span>
                        </div>
                        <div class="row"><span class="pill">${escapeHtml(item.direction || 'outbound')}</span></div>
                        <div class="muted">${escapeHtml(item.inviteeAddr || '')}</div>
                        <div class="help">${escapeHtml(item.timestamp || '')}</div>
                    </article>
                `).join('') : '<div class="help">No local invite history yet.</div>'}
            </section>
        `;
    }

    function renderAccessView() {
        const grants = activeGrantRows();
        const groups = Object.values(groupDirectory());
        const selectedGroupId = S.selectedAccessGroupId || groups[0]?.groupId || '';
        const groupPolicy = groupPolicyFor(selectedGroupId);
        const groupActions = new Set(parsePolicyActions(groupPolicy));
        return `
            <section class="card">
                <strong>Default Runtime Rules</strong>
                <div class="help">These are the cheap-plan defaults. They apply when no explicit policy row matches. Unknown senders/callers should be controlled here, not hardcoded in the worker.</div>
                <label class="row-between"><span>Allow unknown messages</span><input type="checkbox" data-setting="allowUnknownMessages" ${S.settings.allowUnknownMessages ? 'checked' : ''}></label>
                <label class="row-between"><span>Allow unknown calls</span><input type="checkbox" data-setting="allowUnknownCalls" ${S.settings.allowUnknownCalls ? 'checked' : ''}></label>
                <label class="row-between"><span>Allow unknown invites</span><input type="checkbox" data-setting="allowUnknownInvites" ${S.settings.allowUnknownInvites ? 'checked' : ''}></label>
                <label class="row-between"><span>Require policy for call</span><input type="checkbox" data-setting="requirePolicyForCall" ${S.settings.requirePolicyForCall ? 'checked' : ''}></label>
                <div class="row">
                    <button class="btn" type="button" data-action="save-access-defaults">Save Defaults</button>
                    <span class="pill">${S.settings.policyTokenTtlSeconds}s token ttl</span>
                </div>
            </section>
            <section class="card">
                <strong>Group Runtime Policy</strong>
                <div class="help">This writes one encrypted policies row per group scope. The worker still enforces only short-lived capability tokens; the chain row is the source of truth for who may join/post/call in a group.</div>
                ${groups.length ? `
                    <label>Group
                        <select id="${ROOT_ID}-access-group">
                            ${groups.map((group) => `<option value="${escapeAttr(group.groupId)}" ${group.groupId === selectedGroupId ? 'selected' : ''}>${escapeHtml(group.name || group.groupId)}</option>`).join('')}
                        </select>
                    </label>
                    <label class="row-between"><span>Allow group chat join</span><input type="checkbox" data-access-action="group.chat.join" ${groupActions.has('group.chat.join') ? 'checked' : ''}></label>
                    <label class="row-between"><span>Allow group chat post</span><input type="checkbox" data-access-action="group.chat.post" ${groupActions.has('group.chat.post') ? 'checked' : ''}></label>
                    <label class="row-between"><span>Allow group call join</span><input type="checkbox" data-access-action="group.call.join" ${groupActions.has('group.call.join') ? 'checked' : ''}></label>
                    <label class="row-between"><span>Allow group call ring</span><input type="checkbox" data-access-action="group.call.ring" ${groupActions.has('group.call.ring') ? 'checked' : ''}></label>
                    <div class="row">
                        <button class="btn" type="button" data-action="save-group-policy">Save Group Policy</button>
                        <button class="btn-ghost" type="button" data-action="clear-group-policy" ${groupPolicy ? '' : 'disabled'}>Clear</button>
                    </div>
                ` : '<div class="help">No groups loaded yet. Load the workspace first or create a group in People/Channels.</div>'}
            </section>
            <section class="card">
                <strong>Workspace Access</strong>
                <div class="help">${policyRows().length} policy row(s) loaded · ${grants.length} active grant(s) visible for the selected profile workspace.</div>
                <div class="row">
                    <button class="btn-secondary" type="button" data-action="refresh-workspace" ${activeProfile() ? '' : 'disabled'}>Refresh Workspace</button>
                    <button class="btn" type="button" data-action="go-settings">Open Settings</button>
                    <button class="btn-ghost" type="button" data-action="revoke-grant" ${grants.length ? '' : 'disabled'}>Revoke First Grant</button>
                </div>
            </section>
            <section class="card">
                <pre>${escapeHtml(JSON.stringify({
                    inboxScanStatus: S.inboxScanStatus,
                    cooldownUntil: S.wocCooldownUntil || 0,
                    selectedGroupPolicy: groupPolicy,
                    policies: policyRows().slice(0, 8),
                    grants: grants.slice(0, 8)
                }, null, 2))}</pre>
            </section>
        `;
    }

    function renderCallsView() {
        const peerProfile = selectedPeerProfile();
        const runtime = peerProfile ? runtimePolicySnapshotForProfile(peerProfile) : null;
        return `
            <section class="card">
                <strong>Call Runtime</strong>
                <div class="help">WebRTC media should stay peer-to-peer. Workers remain signaling/control only on the cheap plan.</div>
                <div class="help">Signal relay: ${escapeHtml(S.settings.signalRelayUrl)}</div>
                <div class="row">
                    <button class="btn" type="button" data-action="live-call" ${selectedPeerAddress() ? '' : 'disabled'}>Start Call</button>
                </div>
            </section>
            <section class="card">
                <strong>Call access</strong>
                <div class="help">Unknown direct calls are ${S.settings.allowUnknownCalls ? 'allowed' : 'blocked'} by default. Native launch now checks the loaded policy snapshot before minting the worker token.</div>
                ${runtime ? `<div class="row"><span class="pill ${runtime.startCall.allowed ? 'good' : 'warn'}">start ${runtime.startCall.allowed ? 'allowed' : 'blocked'}</span><span class="pill ${runtime.receiveCall.allowed ? 'good' : 'warn'}">receive ${runtime.receiveCall.allowed ? 'allowed' : 'blocked'}</span></div>` : '<div class="help">Select a person or thread to inspect call policy.</div>'}
            </section>
        `;
    }

    function renderTechnicalView() {
        return `
            <section class="card">
                <strong>Native Shell State</strong>
                <pre>${escapeHtml(JSON.stringify({
                    module: MODULE_ID,
                    selectedNode: S.selectedNode,
                    activeWalletId: S.activeWalletId,
                    summary: summary(),
                    settings: {
                        chatRelayUrl: S.settings.chatRelayUrl,
                        signalRelayUrl: S.settings.signalRelayUrl,
                        presenceRelayUrl: S.settings.presenceRelayUrl,
                        policyTokenTtlSeconds: S.settings.policyTokenTtlSeconds
                    }
                }, null, 2))}</pre>
            </section>
            <section class="card">
                <strong>Migration note</strong>
                <div class="help">The center no longer depends on an iframe or summary ping loop. messenger_lab is now just the compatibility harness for flows not yet ported, not the main UI path.</div>
            </section>
        `;
    }

    function renderSettingsView() {
        return `
            <section class="card">
                <div class="row-between">
                    <strong>Settings</strong>
                    <span class="pill good">native</span>
                </div>
                <div class="help">This is the only node that renders config controls in the center.</div>
            </section>
            <section class="card">
                <label>Chat Relay<input id="${ROOT_ID}-setting-chatRelayUrl" data-setting="chatRelayUrl" value="${escapeAttr(S.settings.chatRelayUrl)}"></label>
                <label>Signal Relay<input id="${ROOT_ID}-setting-signalRelayUrl" data-setting="signalRelayUrl" value="${escapeAttr(S.settings.signalRelayUrl)}"></label>
                <label>Presence Relay<input id="${ROOT_ID}-setting-presenceRelayUrl" data-setting="presenceRelayUrl" value="${escapeAttr(S.settings.presenceRelayUrl)}"></label>
                <label>Policy Token TTL<input id="${ROOT_ID}-setting-policyTokenTtlSeconds" type="number" min="30" max="3600" data-setting="policyTokenTtlSeconds" value="${escapeAttr(String(S.settings.policyTokenTtlSeconds))}"></label>
                <div class="row">
                    <button class="btn" type="button" data-action="save-settings">Save Settings</button>
                    <button class="btn-secondary" type="button" data-action="reset-settings">Reset</button>
                </div>
            </section>
            <section class="card">
                <label class="row-between"><span>Allow unknown messages</span><input type="checkbox" data-setting="allowUnknownMessages" ${S.settings.allowUnknownMessages ? 'checked' : ''}></label>
                <label class="row-between"><span>Allow unknown calls</span><input type="checkbox" data-setting="allowUnknownCalls" ${S.settings.allowUnknownCalls ? 'checked' : ''}></label>
                <label class="row-between"><span>Allow unknown invites</span><input type="checkbox" data-setting="allowUnknownInvites" ${S.settings.allowUnknownInvites ? 'checked' : ''}></label>
                <label class="row-between"><span>Require policy for call</span><input type="checkbox" data-setting="requirePolicyForCall" ${S.settings.requirePolicyForCall ? 'checked' : ''}></label>
                <label class="row-between"><span>Message fallback to chain</span><input type="checkbox" data-setting="messageFallbackToChain" ${S.settings.messageFallbackToChain ? 'checked' : ''}></label>
            </section>
        `;
    }

    function renderMainView() {
        const meta = panelMeta(S.selectedNode);
        const body = {
            wallet: renderWalletView(),
            profiles: renderProfilesView(),
            chats: renderChatsView(),
            people: renderPeopleView(),
            channels: renderChannelsView(),
            invites: renderInvitesView(),
            access: renderAccessView(),
            calls: renderCallsView(),
            technical: renderTechnicalView(),
            settings: renderSettingsView()
        }[S.selectedNode] || '';
        return `
            <div class="main">
                <div class="main-head">
                    <strong>${escapeHtml(meta.title)}</strong>
                    <p>${escapeHtml(describeNode(S.selectedNode))}</p>
                </div>
                <div class="main-body">${body}</div>
            </div>
        `;
    }

    function renderInspector() {
        const wallet = activeWallet();
        const thread = selectedThread();
        const invite = selectedInvite();
        const person = selectedPerson();
        const channel = selectedChannel();
        const node = S.selectedNode;

        if (node === 'wallet') {
            return `
                <div class="card">
                    <strong>Active Wallet</strong>
                    ${wallet ? `
                        <div>${escapeHtml(wallet.label)}</div>
                        <div class="help">${escapeHtml(wallet.address)}</div>
                    ` : '<div class="help">No active wallet.</div>'}
                </div>
                <div class="card">
                    <strong>Session notes</strong>
                    <div class="help">Wallet import, owned PF resolution, and profile workspace loading are native now. The remaining legacy page is only a compatibility surface for write flows not yet migrated.</div>
                </div>
            `;
        }

        if (node === 'profiles') {
            const profile = activeProfile();
            return `
                <div class="card">
                    <strong>Active Owned Profile</strong>
                    ${profile ? `
                        <div>${escapeHtml(profile.name || profile.profileId)}</div>
                        <div class="help">${escapeHtml(profile.inboxAddr || '')}</div>
                        <div class="help">${escapeHtml(profile.description || '')}</div>
                    ` : '<div class="help">No owned profile selected yet.</div>'}
                </div>
                <div class="card">
                    <strong>Profile Scan</strong>
                    <div class="help">Status: ${escapeHtml(S.profileScanStatus)}</div>
                    <div class="help">Workspace: ${escapeHtml(S.workspaceStatus)}</div>
                    <div class="help">${escapeHtml(S.statusText || '')}</div>
                </div>
            `;
        }

        if (node === 'chats') {
            return `
                <div class="card">
                    <strong>Selected Thread</strong>
                    ${thread ? `
                        <div>${escapeHtml(thread.title)}</div>
                        <div class="help">${escapeHtml(thread.address || 'No address')}</div>
                        <div class="row">
                            <span class="pill ${thread.encrypted ? 'good' : ''}">${thread.encrypted ? 'Encrypted seen' : 'Plain BT'}</span>
                            <span class="pill">${thread.items.length} msg</span>
                        </div>
                    ` : '<div class="help">No thread selected.</div>'}
                </div>
                <div class="card">
                    <strong>Inbox Scan</strong>
                    <div class="help">Active profile: ${escapeHtml(activeProfile()?.name || activeProfile()?.profileId || 'none')}</div>
                    <div class="help">Status: ${escapeHtml(S.inboxScanStatus)}</div>
                    <div class="help">Contacts, invites, and inbox BT are coming from the selected profile workspace now. Cached inbox state is used during rate-limit cooldowns so Threads/Invites remain usable.</div>
                </div>
            `;
        }

        if (node === 'invites') {
            return `
                <div class="card">
                    <strong>Selected Invite</strong>
                    ${invite ? `
                        <div>${escapeHtml(invite.inviteId)}</div>
                        <div class="help">${escapeHtml(invite.inviteeAddr || '')}</div>
                        <div class="help">${escapeHtml(invite.status || 'pending')} · ${escapeHtml(invite.direction || 'outbound')}</div>
                    ` : '<div class="help">No invite selected.</div>'}
                </div>
            `;
        }

        if (node === 'people') {
            return `
                <div class="card">
                    <strong>Selected Person</strong>
                    ${person ? `
                        <div>${escapeHtml(person.label)}</div>
                        <div class="help">${escapeHtml(person.address)}</div>
                        <div class="help">${escapeHtml(person.note)}</div>
                    ` : '<div class="help">No person selected.</div>'}
                </div>
            `;
        }

        if (node === 'channels') {
            return `
                <div class="card">
                    <strong>Selected Channel</strong>
                    ${channel ? `
                        <div>${escapeHtml(channel.title)}</div>
                        ${channel.groupId ? `<div class="help">${escapeHtml(channel.groupId)}</div>` : ''}
                        <div class="help">${channel.invites} invite(s)</div>
                        <div class="help">${channel.pending} pending · ${channel.members || 0} member(s)</div>
                    ` : '<div class="help">No channel selected.</div>'}
                </div>
            `;
        }

        if (node === 'settings') {
            return `
                <div class="card">
                    <strong>Settings Scope</strong>
                    <div class="help">Cloudflare remains the default worker control plane. Users can still override these endpoints without changing the policy/token model.</div>
                </div>
            `;
        }

        return `
            <div class="card">
                <strong>${escapeHtml(panelMeta(node).title)}</strong>
                <div class="help">${escapeHtml(panelMeta(node).subtitle)}</div>
            </div>
            <div class="card">
                <div class="help">This node is native now. Legacy chain tools are available explicitly where migration is not complete.</div>
            </div>
        `;
    }

    function bind(root) {
        root.querySelectorAll('[data-node-id]').forEach((button) => {
            button.onclick = () => {
                S.selectedNode = button.getAttribute('data-node-id') || 'chats';
                render();
            };
        });

        root.querySelectorAll('[data-wallet-id]').forEach((item) => {
            item.onclick = () => {
                S.activeWalletId = item.getAttribute('data-wallet-id') || '';
                S.activeProfileId = '';
                resetWorkspaceState();
                render();
            };
        });

        root.querySelectorAll('[data-owned-profile-id]').forEach((item) => {
            item.onclick = () => {
                S.activeProfileId = item.getAttribute('data-owned-profile-id') || '';
                refreshActiveWorkspace();
            };
        });

        root.querySelectorAll('[data-thread-id]').forEach((item) => {
            item.onclick = () => {
                S.selectedThreadId = item.getAttribute('data-thread-id') || '';
                render();
            };
        });

        root.querySelectorAll('[data-invite-id]').forEach((item) => {
            item.onclick = () => {
                S.selectedInviteId = item.getAttribute('data-invite-id') || '';
                render();
            };
        });

        root.querySelectorAll('[data-person-id]').forEach((item) => {
            item.onclick = () => {
                S.selectedPersonId = item.getAttribute('data-person-id') || '';
                render();
            };
        });

        root.querySelectorAll('[data-channel-id]').forEach((item) => {
            item.onclick = () => {
                S.selectedChannelId = item.getAttribute('data-channel-id') || '';
                render();
            };
        });

        root.querySelectorAll('[data-setting]').forEach((input) => {
            const key = input.getAttribute('data-setting');
            const apply = () => {
                if (!key) return;
                S.settings[key] = input.type === 'checkbox'
                    ? !!input.checked
                    : input.type === 'number'
                        ? Number(input.value || 0)
                        : String(input.value || '').trim();
            };
            input.onchange = apply;
            input.oninput = apply;
        });

        root.querySelector(`#${ROOT_ID}-wallet-import`)?.addEventListener('input', (event) => {
            S.importText = event.target.value || '';
        });
        root.querySelector(`#${ROOT_ID}-compose`)?.addEventListener('input', (event) => {
            S.composeText = event.target.value || '';
        });
        root.querySelector(`#${ROOT_ID}-encrypt-toggle`)?.addEventListener('change', (event) => {
            S.encryptMessage = !!event.target.checked;
        });
        root.querySelector(`#${ROOT_ID}-access-group`)?.addEventListener('change', (event) => {
            S.selectedAccessGroupId = String(event.target.value || '');
            render();
        });

        root.querySelectorAll('[data-action="import-session"]').forEach((button) => button.addEventListener('click', () => importWallets('session')));
        root.querySelectorAll('[data-action="import-local"]').forEach((button) => button.addEventListener('click', () => importWallets('local')));
        root.querySelectorAll('[data-action="clear-wallets"]').forEach((button) => button.addEventListener('click', clearWallets));
        root.querySelectorAll('[data-action="open-legacy"]').forEach((button) => button.addEventListener('click', openLegacyWorkspace));
        root.querySelectorAll('[data-action="go-wallet"]').forEach((button) => button.addEventListener('click', () => { S.selectedNode = 'wallet'; render(); }));
        root.querySelectorAll('[data-action="go-settings"]').forEach((button) => button.addEventListener('click', () => { S.selectedNode = 'settings'; render(); }));
        root.querySelectorAll('[data-action="save-settings"]').forEach((button) => button.addEventListener('click', () => { saveSettings(); S.statusText = 'Settings saved.'; render(); }));
        root.querySelectorAll('[data-action="reset-settings"]').forEach((button) => button.addEventListener('click', () => { S.settings = { ...DEFAULT_SETTINGS }; saveSettings(); render(); }));
        root.querySelectorAll('[data-action="refresh-owned"]').forEach((button) => button.addEventListener('click', () => { refreshOwnedProfiles(); }));
        root.querySelectorAll('[data-action="refresh-workspace"]').forEach((button) => button.addEventListener('click', () => { refreshActiveWorkspace(); }));
        root.querySelectorAll('[data-action="refresh-inbox"]').forEach((button) => button.addEventListener('click', () => { refreshInbox(); }));
        root.querySelectorAll('[data-action="live-chat"]').forEach((button) => button.addEventListener('click', () => {
            startLiveChat().catch((error) => {
                S.statusText = `Live chat blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="group-chat"]').forEach((button) => button.addEventListener('click', () => {
            startGroupChat().catch((error) => {
                S.statusText = `Group chat blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="live-call"]').forEach((button) => button.addEventListener('click', () => {
            startLiveCall().catch((error) => {
                S.statusText = `Call blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="group-call"]').forEach((button) => button.addEventListener('click', () => {
            startGroupCall().catch((error) => {
                S.statusText = `Group call blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="send-message"]').forEach((button) => button.addEventListener('click', () => {
            sendMessage().catch((error) => {
                S.statusText = `Send blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="send-plain-intro"]').forEach((button) => button.addEventListener('click', () => {
            sendPlainIntro().catch((error) => {
                S.statusText = `Plain intro blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="request-ecies"]').forEach((button) => button.addEventListener('click', () => {
            requestEciesUpgrade().catch((error) => {
                S.statusText = `Upgrade request blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="send-invite"]').forEach((button) => button.addEventListener('click', () => {
            sendInvite().catch((error) => {
                S.statusText = `Invite blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="accept-invite"]').forEach((button) => button.addEventListener('click', () => {
            const inviteId = selectedInvite()?.inviteId;
            acceptInvite(inviteId).catch((error) => {
                S.statusText = `Accept blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="add-contact"]').forEach((button) => button.addEventListener('click', () => {
            const target = selectedPeerProfile() || selectedPerson()?.profile || null;
            addContact(target?.profileId).catch((error) => {
                S.statusText = `Add contact blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="remove-contact"]').forEach((button) => button.addEventListener('click', () => {
            removeContactBySelection().catch((error) => {
                S.statusText = `Remove contact blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="add-to-group"]').forEach((button) => button.addEventListener('click', () => {
            addSelectedToGroup().catch((error) => {
                S.statusText = `Add to group blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="remove-group-member"]').forEach((button) => button.addEventListener('click', () => {
            removeSelectedGroupMember().catch((error) => {
                S.statusText = `Remove member blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="revoke-grant"]').forEach((button) => button.addEventListener('click', () => {
            revokeSelectedGrant().catch((error) => {
                S.statusText = `Revoke blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="save-access-defaults"]').forEach((button) => button.addEventListener('click', () => {
            saveUnknownAccessDefaults().catch((error) => {
                S.statusText = `Save defaults blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="save-group-policy"]').forEach((button) => button.addEventListener('click', () => {
            saveSelectedGroupPolicy().catch((error) => {
                S.statusText = `Save group policy blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelectorAll('[data-action="clear-group-policy"]').forEach((button) => button.addEventListener('click', () => {
            root.querySelectorAll('[data-access-action]').forEach((input) => { input.checked = false; });
            saveSelectedGroupPolicy().catch((error) => {
                S.statusText = `Clear group policy blocked: ${error.message || String(error)}`;
                render();
            });
        }));
        root.querySelector('[data-close-messenger]')?.addEventListener('click', unmount);
    }

    function render() {
        const root = document.getElementById(ROOT_ID);
        if (!root) return;
        normalizeSelections();
        const sums = summary();
        root.innerHTML = `
            <div class="hdr">
                <div class="hdr-main">
                    <div class="nav-icon">✦</div>
                    <div>
                        <div class="hdr-title">Messenger</div>
                        <div class="hdr-sub">Native shell rewrite. Legacy workspace is explicit fallback, not the center app.</div>
                    </div>
                </div>
                <div class="hdr-actions">
                    <span class="pill">${sums.wallets} wallet${sums.wallets === 1 ? '' : 's'}</span>
                    <span class="pill">${sums.threads} thread${sums.threads === 1 ? '' : 's'}</span>
                    <a class="btn-secondary" href="${messengerLabUrl()}" target="_blank" rel="noopener noreferrer">Legacy</a>
                    <button class="btn-ghost" type="button" data-close-messenger>Close</button>
                </div>
            </div>
            <div class="layout">
                <aside class="pane nav">
                    <div class="nav-head">
                        <strong>Messenger Tree</strong>
                        <div class="hdr-sub">All functions and settings live here now.</div>
                    </div>
                    <div class="nav-list">${renderTree()}</div>
                    <div class="nav-foot">
                        Native center router only. No iframe-driven center reloads. Remaining chain sync stays behind explicit legacy actions until migrated.
                    </div>
                </aside>
                <main class="pane">${renderMainView()}</main>
                <aside class="pane side">
                    <div class="side-head">
                        <strong>${escapeHtml(panelMeta(S.selectedNode).title)}</strong>
                        <div class="hdr-sub">${escapeHtml(panelMeta(S.selectedNode).subtitle)}</div>
                    </div>
                    <div class="side-body">${renderInspector()}</div>
                </aside>
            </div>
        `;
        bind(root);
    }

    function mount() {
        ensureStyle();
        unmount();
        loadWallets();
        if (!S.activeWalletId && S.wallets.length) S.activeWalletId = S.wallets[0].id;
        if (!S.selectedThreadId) S.selectedThreadId = selectedThread()?.id || '';
        if (!S.selectedInviteId) S.selectedInviteId = selectedInvite()?.inviteId || '';
        if (!S.selectedPersonId) S.selectedPersonId = selectedPerson()?.id || '';
        if (!S.selectedChannelId) S.selectedChannelId = selectedChannel()?.id || '';
        const root = document.createElement('div');
        root.id = ROOT_ID;
        document.body.appendChild(root);
        render();
        if (typeof window.log === 'function') window.log('APP', '[messenger] Mounted native messenger shell');
    }

    window.MessengerModule = { mount, unmount, open: mount, version: '0.3.0' };
    window.__bitclawMessenger = {
        state: S,
        refreshOwnedProfiles,
        refreshActiveWorkspace
    };

    // Standard v3 module registration (shell.js router calls
    // mod.mount(container, ctx) / mod.unmount()). Deliberately does NOT use
    // the shell container or ctx.bitclaw — this module is a self-contained
    // fullscreen overlay (position:fixed;inset:0) with its own independent
    // wallet/session management (bitclaw_messenger_wallets_* keys), by
    // design (see the file banner: "native messenger shell" rewrite of the
    // old standalone messenger_lab.html page, not an embedded shell panel).
    // `container`/`ctx` are accepted but unused so the shell's generic
    // mount(container, ctx) call signature doesn't error.
    window.BitClawV2Modules = window.BitClawV2Modules || {};
    window.BitClawV2Modules['messenger'] = {
        meta: { title: 'Messenger', icon: '💬', color: '#14b8a6', version: '0.3.0' },
        mount: function (container, ctx) { mount(); },
        unmount: unmount,
    };

    // No longer auto-mounts on script load (found live 2026-07-25: this
    // module was never wired into shell.js's ROUTES/builtins/sidebar at
    // all — script-load auto-mount was the ONLY way it could ever appear,
    // and it would have double-mounted the moment shell.js's router also
    // called mount(container, ctx) above). The shell's router is now the
    // sole trigger — navigate to the "Messenger" sidebar entry.
})();
