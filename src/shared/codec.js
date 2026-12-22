// st-chat-sync / src/shared/codec.js
// Pure encoding, SHA-1 / git blob SHA, deterministic JSON, config-string codec, and card runtime stripper.

export function bytesToB64(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
    let b64 = '';
    // 0x6000 is divisible by 3, so chunked btoa never inserts mid-stream '=' padding.
    for (let i = 0; i < u8.length; i += 0x6000) {
        b64 += btoa(String.fromCharCode.apply(null, u8.subarray(i, i + 0x6000)));
    }
    return b64;
}

export function b64ToBytes(b64) {
    const clean = String(b64 || '').replace(/\s/g, '');
    if (!clean) return new Uint8Array(0);
    const bin = atob(clean);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
}

export function b64Encode(s) {
    return bytesToB64(new TextEncoder().encode(String(s == null ? '' : s)));
}

export function b64Decode(s) {
    if (!s) return '';
    const clean = String(s).replace(/\s/g, '');
    if (!clean) return '';
    try {
        const bytes = b64ToBytes(clean);
        try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
        catch { return atob(clean); }
    } catch {
        return '';
    }
}

// Pure JS SHA-1 fallback for non-HTTPS (http://IP) cloud taverns where crypto.subtle is unavailable.
export function sha1HexSync(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const len = b.length, ml = len * 8;
    const padLen = (((len + 8) >> 6) + 1) << 6;
    const msg = new Uint8Array(padLen);
    msg.set(b);
    msg[len] = 0x80;
    for (let i = 0; i < 8; i++) msg[padLen - 1 - i] = (ml / Math.pow(2, 8 * i)) & 0xff;
    let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
    for (let i = 0; i < padLen; i += 64) {
        const w = new Array(80);
        for (let j = 0; j < 16; j++) {
            w[j] = ((msg[i + j * 4] << 24) | (msg[i + j * 4 + 1] << 16) | (msg[i + j * 4 + 2] << 8) | msg[i + j * 4 + 3]) >>> 0;
        }
        for (let j = 16; j < 80; j++) {
            const n = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
            w[j] = ((n << 1) | (n >>> 31)) >>> 0;
        }
        let a = h0, b2 = h1, c = h2, d = h3, e = h4;
        for (let j = 0; j < 80; j++) {
            let f, k;
            if (j < 20) { f = (b2 & c) | (~b2 & d); k = 0x5A827999; }
            else if (j < 40) { f = b2 ^ c ^ d; k = 0x6ED9EBA1; }
            else if (j < 60) { f = (b2 & c) | (b2 & d) | (c & d); k = 0x8F1BBCDC; }
            else { f = b2 ^ c ^ d; k = 0xCA62C1D6; }
            const t = (((a << 5) | (a >>> 27)) + f + e + k + w[j]) >>> 0;
            e = d; d = c; c = ((b2 << 30) | (b2 >>> 2)) >>> 0; b2 = a; a = t;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b2) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
    }
    return [h0, h1, h2, h3, h4].map((x) => x.toString(16).padStart(8, '0')).join('');
}

export async function sha1Bytes(bytes) {
    try {
        if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
            const d = await crypto.subtle.digest('SHA-1', bytes);
            return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
        }
    } catch { /* Non-secure context fallback below */ }
    return sha1HexSync(bytes);
}

export async function sha1Text(text) {
    return await sha1Bytes(new TextEncoder().encode(String(text)));
}

export async function gitBlobSha(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const header = new TextEncoder().encode(`blob ${u8.length}\0`);
    const merged = new Uint8Array(header.length + u8.length);
    merged.set(header, 0);
    merged.set(u8, header.length);
    return await sha1Bytes(merged);
}

export function jsonStableString(v) {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return '[' + v.map(jsonStableString).join(',') + ']';
    if (typeof v === 'object') {
        return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + jsonStableString(v[k])).join(',') + '}';
    }
    return JSON.stringify(v);
}

export function safeName(name) {
    const n = String(name).replace(/[^\w\u4e00-\u9fa5-]/g, '_');
    return n.slice(0, 60) || 'script';
}

export function stripCardRuntime(j) {
    if (!j || typeof j !== 'object') return j;
    const out = { ...j };
    const norm = (o) => {
        if (!o || typeof o !== 'object') return;
        for (const k of Object.keys(o)) {
            const v = o[k];
            if (v === '' || v === null || v === undefined) { delete o[k]; continue; }
            if (Array.isArray(v) && v.length === 0) { delete o[k]; continue; }
            if ((k === 'talkativeness' || k === 'depth' || k === 'order') && typeof v === 'string' && v !== '' && !isNaN(Number(v))) {
                o[k] = Number(v);
                continue;
            }
        }
    };
    norm(out);
    delete out.spec;
    delete out.spec_version;
    if (Number(out.talkativeness) === 0.5) delete out.talkativeness;
    {
        const cn = (out.data && out.data.creator_notes) || out.creator_notes || '';
        if (out.creatorcomment && cn && out.creatorcomment === cn) delete out.creatorcomment;
    }
    delete out.chat;
    delete out.create_date;
    delete out.avatar;
    if (out.data && typeof out.data === 'object') {
        const d = { ...out.data };
        out.data = d;
        delete d.create_date;
        delete d.avatar;
        norm(d);
        if (d.extensions && typeof d.extensions === 'object') {
            d.extensions = { ...d.extensions };
            if (Number(d.extensions.talkativeness) === 0.5) delete d.extensions.talkativeness;
        }
        if (Number(d.talkativeness) === 0.5) delete d.talkativeness;
        {
            const bw = (d.extensions && String(d.extensions.world || '').trim()) || String(out.world || '').trim();
            if (bw) { delete d.character_book; delete out.character_book; }
        }
        if (d.extensions && typeof d.extensions === 'object' && d.extensions.depth_prompt && typeof d.extensions.depth_prompt === 'object'
            && !String(d.extensions.depth_prompt.prompt || '').trim()) {
            delete d.extensions.depth_prompt;
        }
        const ex = d.extensions;
        if (ex && typeof ex === 'object') {
            const RUNTIME_EXT = new Set(['tavern_helper', 'chat_sync_runtime']);
            const cleaned = {};
            const isAllEmpty = (val) => {
                if (val === null || val === undefined) return true;
                if (Array.isArray(val)) return val.length === 0 || val.every(isAllEmpty);
                if (typeof val === 'object') { const ks = Object.keys(val); return ks.length === 0 || ks.every((k2) => isAllEmpty(val[k2])); }
                return false;
            };
            for (const k of Object.keys(ex)) {
                const v = ex[k];
                if (RUNTIME_EXT.has(k)) continue;
                if (isAllEmpty(v)) continue;
                cleaned[k] = v;
            }
            if (Object.keys(cleaned).length) d.extensions = cleaned; else delete d.extensions;
        }
        delete d.group_only_greetings;
    }
    return out;
}

export function csCfgEncode(u, k, n) {
    const j = JSON.stringify({ v: 1, u: String(u || ''), k: String(k || ''), n: String(n || '') });
    const b64 = bytesToB64(new TextEncoder().encode(j));
    return 'ywp1:' + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function csCfgDecode(text) {
    const raw = String(text == null ? '' : text).trim();
    const bad = () => new Error('这不像配置串：应该是 ywp1: 开头的一整行（部署脚本最后打印的那行）；也可以直接把地址、访问码分别填进上面两个框');
    if (!raw) throw bad();
    let u = '', k = '', n = '';
    if (/^ywp1:/i.test(raw)) {
        let b = raw.slice(5).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
        while (b.length % 4) b += '=';
        let j = null;
        try {
            const bytes = b64ToBytes(b);
            j = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
            throw new Error('这串配置串读不出来（多半是复制时被截断了）——整段重新复制一次，或直接把地址和访问码填进上面两个框');
        }
        if (!j || typeof j !== 'object') throw bad();
        const v = Number(j.v);
        if (v !== 1) throw new Error('这串配置串的版本是 ' + (j.v === undefined ? '?' : j.v) + '，这个版本的插件不认识 —— 先把插件更新到最新再试');
        u = String(j.u || ''); k = String(j.k || ''); n = String(j.n || '');
    } else {
        const ls = raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        if (ls.length >= 2 && /^https?:\/\//i.test(ls[0])) { u = ls[0]; k = ls[1]; n = ls[2] || ''; }
        else throw bad();
    }
    u = u.trim().replace(/\/+$/, '');
    k = k.trim();
    if (!u || !/^https?:\/\//i.test(u)) throw new Error('配置串里的地址不合法（要是 http:// 或 https:// 开头）——看看是不是整段没复制全');
    try { new URL(u); } catch { throw new Error('配置串里的地址不合法：' + u.slice(0, 60) + '（整段重新复制一次）'); }
    if (!k) throw new Error('配置串里没有访问码（多半是复制时缺了一截）——整段重新复制一次');
    return { u, k, n: n.slice(0, 64) };
}
