// BitClaw sys-protocol.js
// Protocol definitions and record parsers

// Detect environment
const _BC = window.bitclaw || { util: {} };
const _UTIL = _BC.util || {};
const _SDK = _UTIL.sdk || window.bsvSdk || window.bsv || window.BSV;

window.RECORD_TYPES = {
    PS: 'Profile Snapshot',
    PF: 'Profile Link',
    CD: 'Code Module',
    ML: 'Module Link',
    AG: 'Agent Definition',
    WF: 'Workflow',
    LM: 'Local Memory',
    TK: 'Task Node',
    TS: 'Task Submission',
    TR: 'Task Result',
    GE: 'Geo Record'
};

window.addressFromHashtag = (tag, xpub) => {
    const cleanTag = tag.replace('#', '');
    try {
        if (!_SDK) throw new Error("SDK not found");
        const hdRoot = _SDK.HD.fromString(xpub);
        // Deterministic path from hashtag name
        const index = Array.from(new TextEncoder().encode(cleanTag))
            .reduce((acc, b) => acc + b, 0) % 2147483647;
        const childKey = hdRoot.deriveChild(index);
        return childKey.pubKey.toAddress().toString();
    } catch (e) {
        console.error(`Failed to derive address for ${tag}:`, e);
        return null;
    }
};

window.parseProtocolData = async (txHex, sourceAddress, txid) => {
    try {
        if (!_SDK) throw new Error("SDK not found");
        const tx = _SDK.Transaction.fromHex(txHex);
        for (const out of tx.outputs) {
            if (out.satoshis === 0) {
                const script = out.lockingScript;
                const asm = script.toASM();
                if (asm.startsWith('OP_0 ') || asm.startsWith('OP_FALSE ')) {
                    // Primitive parser for CD/ML/AG records
                    // Format: TYPE|ID|TOTAL|INDEX|PAYLOAD
                    const data = window.extractOpReturnPayload(script);
                    if (data && data.includes('|')) {
                        const parts = data.split('|');
                        return { type: parts[0], data, txid };
                    }
                }
            }
        }
    } catch (e) { console.warn("Parser error", e); }
    return null;
};

window.extractOpReturnPayload = (script) => {
    try {
        const hex = script.toHex();
        // Skip OP_0/OP_FALSE (00) and OP_RETURN (6a)
        let offset = 2;
        const firstByte = parseInt(hex.substr(offset * 2, 2), 16);
        let dataHex = "";

        if (firstByte === 0x4c) { // PUSHDATA1
            const len = parseInt(hex.substr((offset + 1) * 2, 2), 16);
            dataHex = hex.substr((offset + 2) * 2, len * 2);
        } else if (firstByte < 0x4c) { // Direct push
            dataHex = hex.substr((offset + 1) * 2, firstByte * 2);
        }

        if (dataHex) {
            const bytes = [];
            for (let i = 0; i < dataHex.length; i += 2) bytes.push(parseInt(dataHex.substr(i, 2), 16));
            return new TextDecoder().decode(new Uint8Array(bytes));
        }
    } catch (e) { }
    return null;
};
