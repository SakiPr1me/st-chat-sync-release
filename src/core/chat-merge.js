// st-chat-sync / src/core/chat-merge.js
// Pure floor-level & tail-swipe chat merge engine (zero DOM / Popup / fetch dependency).

import { jsonStableString, sha1Text } from '../shared/codec.js?b=0.15.3';

// Compare all host message fields and metadata, excluding regenerated header times.
export async function localChatDigest(text) {
    const firstEnd = text.indexOf('\n');
    const header = parseHeader(text);
    if (!header || typeof header !== 'object' || 'mes' in header) return sha1Text(text);
    delete header.create_date;
    delete header.last_mes;
    return sha1Text(JSON.stringify(header) + (firstEnd < 0 ? '' : text.slice(firstEnd)));
}

export function parseJsonlMessages(jsonlText) {
    const out = [];
    const lines = String(jsonlText || '').split('\n');
    for (const line of lines) {
        if (!line.trim()) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        if (!o || typeof o !== 'object') continue;
        if (o.chat_metadata !== undefined || o.user_name !== undefined) continue;
        if (Object.keys(o).length === 0) continue;
        if (o.is_user === undefined && o.mes === undefined) continue;
        out.push(o);
    }
    return out;
}

export function parseHeader(jsonlText) {
    const first = String(jsonlText || '').split('\n')[0];
    try { return JSON.parse(first); } catch { return {}; }
}

export function ensureChatJsonlHeader(jsonlText, userName, charName2) {
    const text = String(jsonlText || '');
    if (!text.trim()) {
        return JSON.stringify({
            user_name: userName || 'User',
            character_name: charName2 || 'Character',
            create_date: new Date().toISOString(),
            last_mes: new Date().toISOString(),
            chat_metadata: {},
        });
    }
    const lines = text.split('\n');
    while (lines.length) {
        try {
            const o = JSON.parse(lines[0]);
            if (o && typeof o === 'object' && Object.keys(o).length === 0) { lines.shift(); continue; }
        } catch { /* non-JSON first line */ }
        break;
    }
    if (!lines.length) return text;
    try {
        const obj = JSON.parse(lines[0]);
        if (obj.chat_metadata !== undefined || obj.user_name !== undefined || obj.character_name !== undefined) {
            return lines.join('\n');
        }
    } catch { /* prepend header below */ }
    const header = JSON.stringify({
        user_name: userName || 'User',
        character_name: charName2 || 'Character',
        create_date: new Date().toISOString(),
        last_mes: new Date().toISOString(),
        chat_metadata: {},
    });
    return header + '\n' + lines.join('\n');
}

export function serializeChatJsonl(headerObj, messages) {
    const header = {
        user_name: (headerObj && headerObj.user_name) || 'unused',
        character_name: (headerObj && headerObj.character_name) || 'unused',
        create_date: (headerObj && headerObj.create_date) || new Date().toISOString(),
        last_mes: (headerObj && headerObj.last_mes) || new Date().toISOString(),
        chat_metadata: (headerObj && headerObj.chat_metadata) || {},
    };
    const lines = (messages || []).map((m) => JSON.stringify({
        name: m.name, is_user: m.is_user, is_name: m.is_name,
        create_date: m.create_date, send_date: m.send_date, mes: m.mes,
        extra: m.extra, swipes: m.swipes, swipe_id: m.swipe_id,
        disable_date: m.disable_date, bookmark: m.bookmark,
        force_avatar: m.force_avatar, original_avatar: m.original_avatar,
        chat_metadata: m.chat_metadata,
    }));
    return JSON.stringify(header) + '\n' + lines.join('\n');
}

export function __csFloorCount(msgs) {
    const arr = Array.isArray(msgs) ? msgs.filter((m) => m && typeof m === 'object' && m.mes !== undefined) : [];
    if (!arr.length) return 0;
    const first = arr[0];
    const hasGreeting = first && typeof first.mes === 'string' && first.mes.trim().length > 0 && first.is_user !== true;
    return Math.max(0, arr.length - (hasGreeting ? 1 : 0));
}

export function messageSignature(m) {
    if (!m || typeof m !== 'object') return '';
    const kind = m.is_user ? 'u' : (m.is_user === false ? 'c' : 'x');
    const mes = m.mes !== undefined ? String(m.mes) : '';
    const date = m.send_date !== undefined ? String(m.send_date) : (m.create_date !== undefined ? String(m.create_date) : '');
    return kind + '|' + date + '|' + (m.swipe_id !== undefined ? String(m.swipe_id) : '') + '|' + jsonStableString(mes);
}

export function __csBranchSet(m) {
    try {
        const sw = (m && Array.isArray(m.swipes)) ? m.swipes : null;
        const raw = (sw && sw.length) ? sw : [m ? m.mes : ''];
        const out = [];
        for (const x of raw) {
            const t = String(x == null ? '' : x);
            if (!out.includes(t)) out.push(t);
        }
        return out;
    } catch {
        return [];
    }
}

export function __csBranchMergeInfo(a, b) {
    try {
        if (!a || !b) return null;
        if (messageSignature(a) === messageSignature(b)) return null;
        if (!!a.is_user !== !!b.is_user) return null;
        const da = String(a.send_date || a.create_date || '');
        const db = String(b.send_date || b.create_date || '');
        const A = __csBranchSet(a), B = __csBranchSet(b);
        if (A.length <= 1 && B.length <= 1) return null;
        const setA = new Set(A), setB = new Set(B);
        const sameDate = !!da && da === db;
        const aHasAllB0 = B.every((t) => setA.has(t));
        const bHasAllA0 = A.every((t) => setB.has(t));
        if (!sameDate) {
            if (!aHasAllB0 && !bHasAllA0) return null;
        } else if (!A.some((t) => setB.has(t))) {
            return null;
        }
        const merged = [...A];
        for (const t of B) if (!setA.has(t)) merged.push(t);
        const relation = (aHasAllB0 && bHasAllA0) ? 'identical'
            : (bHasAllA0 ? 'cloud_superset' : (aHasAllB0 ? 'local_superset' : 'diverged'));
        return { relation, merged, branchOnly: true };
    } catch {
        return null;
    }
}

export function sameMessageSequence(a, b) {
    const A = (a || []).map(messageSignature);
    const B = (b || []).map(messageSignature);
    if (A.length !== B.length) return false;
    for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) return false;
    return true;
}

export function __classifyChatDiffCore(localMsgs, cloudMsgs) {
    const sig = (m) => messageSignature(m);
    const L = localMsgs.map(sig);
    const C = cloudMsgs.map(sig);
    const localSet = new Set(L);
    const cloudSet = new Set(C);
    const localInCloud = L.every((s) => cloudSet.has(s));
    const cloudInLocal = C.every((s) => localSet.has(s));
    let relation;
    if (localInCloud && cloudInLocal) relation = 'identical';
    else if (localInCloud && !cloudInLocal) relation = 'cloud_superset';
    else if (cloudInLocal && !localInCloud) relation = 'local_superset';
    else relation = 'diverged';
    let common = 0;
    const min = Math.min(L.length, C.length);
    while (common < min && L[common] === C[common]) common++;
    let localContig = true, middleGap = false;
    if (relation === 'cloud_superset') {
        let ci = 0;
        let gaps = 0;
        for (let li = 0; li < L.length && ci < C.length; li++) {
            const found = C.indexOf(L[li], ci);
            if (found < 0) { localContig = false; break; }
            gaps += (found - ci);
            ci = found + 1;
        }
        middleGap = gaps > 0;
        if (!middleGap) localContig = true;
    }
    return {
        relation,
        common,
        localTail: L.slice(common).map((_, i) => localMsgs[common + i]),
        cloudTail: C.slice(common).map((_, i) => cloudMsgs[common + i]),
        localCount: L.length,
        cloudCount: C.length,
        middleGap,
        localContig,
    };
}

export function classifyChatDiff(localMsgs, cloudMsgs) {
    const LM = Array.isArray(localMsgs) ? localMsgs : [];
    const CM = Array.isArray(cloudMsgs) ? cloudMsgs : [];
    const base = __classifyChatDiffCore(LM, CM);
    try {
        const nB = LM.length, mB = CM.length;
        if (nB === mB && nB >= 1) {
            let prefixOk = true;
            for (let i = 0; i < nB - 1; i++) {
                if (messageSignature(LM[i]) !== messageSignature(CM[i])) { prefixOk = false; break; }
            }
            if (prefixOk) {
                const bi = __csBranchMergeInfo(LM[nB - 1], CM[nB - 1]);
                if (bi) {
                    return {
                        relation: bi.relation,
                        common: nB - 1,
                        localTail: [],
                        cloudTail: [],
                        localCount: nB,
                        cloudCount: mB,
                        branchOnly: true,
                        branchMerged: bi.merged,
                        greetDiff: false,
                    };
                }
            }
        }
    } catch { /* fall through to standard diff */ }
    const L0 = LM[0], C0 = CM[0];
    if (L0 === undefined || C0 === undefined) return base;
    if (messageSignature(L0) === messageSignature(C0)) return base;
    const core = __classifyChatDiffCore(LM.slice(1), CM.slice(1));
    const common = core.common + 1;
    const localFloors = __csFloorCount(LM), cloudFloors = __csFloorCount(CM);
    if (localFloors >= 1 && cloudFloors >= 1) {
        return {
            relation: 'diverged',
            common,
            localTail: LM.slice(common),
            cloudTail: CM.slice(common),
            localCount: LM.length,
            cloudCount: CM.length,
            middleGap: core.middleGap,
            localContig: core.localContig,
            greetDiff: true,
            greetConflict: true,
            tailRelation: core.relation,
        };
    }
    const rel = (core.relation === 'cloud_superset')
        ? 'cloud_superset'
        : (core.relation === 'diverged' ? 'diverged' : 'local_superset');
    return {
        relation: rel,
        common,
        localTail: LM.slice(common),
        cloudTail: CM.slice(common),
        localCount: LM.length,
        cloudCount: CM.length,
        middleGap: core.middleGap,
        localContig: core.localContig,
        greetDiff: true,
    };
}

export function __csAdoptCloudGreeting(merged, localMsgs, cloudMsgs) {
    try {
        if (!Array.isArray(merged) || !Array.isArray(localMsgs) || !Array.isArray(cloudMsgs)) return false;
        const L0 = localMsgs[0], C0 = cloudMsgs[0];
        if (L0 === undefined || C0 === undefined) return false;
        if (!merged.length) return false;
        if (messageSignature(merged[0]) !== messageSignature(L0)) return false;
        if (messageSignature(L0) === messageSignature(C0)) return false;
        merged[0] = C0;
        return true;
    } catch {
        return false;
    }
}

export function decideImportMerge(localMsgs, cloudMsgs) {
    const diff = classifyChatDiff(localMsgs || [], cloudMsgs || []);
    if (!diff) return { action: 'skip', diff };
    if (diff.relation === 'identical' || diff.relation === 'local_superset') return { action: 'skip', diff };
    if (diff.relation === 'cloud_superset') {
        const sigs = new Set((localMsgs || []).map(messageSignature));
        const cloudTail = diff.cloudTail && diff.cloudTail.length ? diff.cloudTail : (cloudMsgs || []).slice(diff.common || 0);
        const newOnes = cloudTail.filter((m) => !sigs.has(messageSignature(m)));
        if (diff.middleGap || !diff.localContig) {
            const cloudArr = cloudMsgs || [];
            return { action: 'fastforward', diff, merged: cloudArr.slice(), added: Math.max(0, cloudArr.length - (localMsgs || []).length) };
        }
        const merged = (localMsgs || []).concat(newOnes);
        __csAdoptCloudGreeting(merged, localMsgs || [], cloudMsgs || []);
        return { action: 'fastforward', diff, merged, added: newOnes.length };
    }
    return { action: 'diverged', diff };
}

export function mergeOpenChatTail(chatArray, newOnes, fullRebuild = false) {
    if (fullRebuild) {
        const header = chatArray.length && !chatArray[0].name ? chatArray[0] : null;
        chatArray.length = 0;
        if (header) chatArray.push(header);
        for (const m of newOnes) chatArray.push(m);
        return { startIndex: header ? 1 : 0, appended: newOnes.length };
    }
    const oldLen = chatArray.length;
    let appended = 0;
    for (const m of newOnes) {
        if (!chatArray.some((x) => messageSignature(x) === messageSignature(m))) { chatArray.push(m); appended++; }
    }
    if (appended === 0) return null;
    return { startIndex: Math.max(oldLen - 1, 0), appended };
}

export function buildCloudUploadText(localMsgs, cloudMsgs, headerObj, decision) {
    if (decision === 'overwrite' || decision === 'save_elsewhere') {
        return serializeChatJsonl(headerObj || {}, localMsgs || []);
    }
    const sigs = new Set((cloudMsgs || []).map(messageSignature));
    const localNew = (localMsgs || []).filter((m) => m && m.mes !== undefined && !sigs.has(messageSignature(m)));
    return serializeChatJsonl(headerObj || {}, (cloudMsgs || []).concat(localNew));
}

export function buildBranchMergedTailMsg(localLast, cloudLast, relation) {
    if ((relation === 'cloud_superset' || relation === 'identical') && cloudLast && Object.keys(cloudLast).length) {
        return Object.assign({}, cloudLast);
    }
    const finalMsg = Object.assign({}, localLast || {});
    const A = (Array.isArray(finalMsg.swipes) && finalMsg.swipes.length)
        ? finalMsg.swipes.map(String)
        : [String(finalMsg.mes == null ? '' : finalMsg.mes)];
    const setA = new Set(A);
    const cloudSw = (Array.isArray(cloudLast?.swipes) && cloudLast.swipes.length)
        ? cloudLast.swipes.map(String)
        : [String(cloudLast?.mes == null ? '' : cloudLast.mes)];
    const out = A.concat(cloudSw.filter((t) => !setA.has(t)));
    finalMsg.swipes = out;
    let idxC = out.findIndex((t) => t === String(cloudLast?.mes == null ? '' : cloudLast.mes));
    if (idxC < 0) idxC = Math.min(Math.max(Number(finalMsg.swipe_id) || 0, 0), out.length - 1);
    finalMsg.swipe_id = idxC;
    finalMsg.mes = out[idxC];
    return finalMsg;
}
