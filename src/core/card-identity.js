// 同名卡身份内核（零 DOM 依赖，支持纯 Node 单测与浏览器 ESM 双运行）
// 职责：cards.json 读写与 CAS 乐观合并、cardBind / cardPending、按内容 SHA 自愈认领、chatOwners 归属、
//       老单卡 character.png 物化迁移、以及单卡云端安全删除（无静默吞错、共享世界书保护）。
import { SyncError, recordDiag } from '../shared/errors.js?b=0.15.3';
import { b64ToBytes, gitBlobSha } from '../shared/codec.js?b=0.15.3';

export function stemOf(avatar) {
    return String(avatar || '').replace(/\.png$/i, '');
}

export function cardIdGen() {
    return (Math.random().toString(16).slice(2, 10) + '00000000').slice(0, 8);
}

export function cardsPath(charName) {
    return `sync/${charName}/cards.json`;
}

export function entryPath(charName, entry) {
    return `sync/${charName}/${(entry && entry.file) || 'character.png'}`;
}

export function cardFileOf(dirOrFile) {
    const s = String(dirOrFile || '');
    return /\.png$/i.test(s) ? s : `${s}/character.png`;
}

export function entryOf(idx, id) {
    return idx && Array.isArray(idx.cards) && id
        ? (idx.cards.find((c) => c && c.id === id) || null)
        : null;
}

export function entryCloudSha(entries, entry) {
    const file = (entry && entry.file) || 'character.png';
    const single = (entries || []).find((e) => e && e.type === 'file' && e.name === file);
    if (single) return single.sha;
    const man = (entries || []).find((e) => e && e.type === 'file' && e.name === `${file}.manifest.json`);
    return man ? ('chunked:' + man.sha) : null;
}

export function cardKeyLocal(avatar) {
    return 'L:' + stemOf(avatar);
}

export function cardKeyCloud(name, idOrFile) {
    return 'C:' + name + '#' + (idOrFile || 'character.png');
}

export async function cardShaOfB64(b64) {
    const bytes = b64ToBytes(String(b64 || '').replace(/\s/g, ''));
    return await gitBlobSha(bytes);
}

function isConflictErr(err) {
    if (!err) return false;
    const status = Number(err.status || err.httpStatus || 0);
    if (status === 409) return true;
    if (String(err.category || '') === 'conflict') return true;
    return /conflict|409/i.test(String(err.message || err));
}

function cloneCardsIndex(idx) {
    if (!idx || typeof idx !== 'object') return null;
    return {
        v: Number(idx.v) || 1,
        primary: String(idx.primary || ''),
        cards: Array.isArray(idx.cards) ? idx.cards.map((c) => ({ ...c })) : [],
        chatOwners: (idx.chatOwners && typeof idx.chatOwners === 'object') ? { ...idx.chatOwners } : {},
        ...(idx.updated ? { updated: idx.updated } : {}),
        ...(Number.isFinite(Number(idx.rev)) && Number(idx.rev) > 0 ? { rev: Number(idx.rev) } : {}),
        ...(Number.isFinite(Number(idx.createFenceEpoch)) && Number(idx.createFenceEpoch) > 0 ? { createFenceEpoch: Number(idx.createFenceEpoch) } : {}),
        ...(Number.isFinite(Number(idx.mirrorEpoch)) && Number(idx.mirrorEpoch) > 0 ? { mirrorEpoch: Number(idx.mirrorEpoch) } : {}),
    };
}

export function createCardIdentity(deps) {
    const {
        transport,
        settings,
        saveSettingsDebounced,
        getContext,
        getCharacterCardB64,
        getCharChatFileNames,
        cardGetSmart,
        cardPutSmart,
        readCardAuthoritySha,
        verifyAndRepairMirrorAfterWrite,
        setPendingCardOp,
        clearPendingCardOp,
        askLegacyOwner,
        notify,
        now = () => Date.now(),
        idGen = cardIdGen,
    } = deps;

    const cardsCache = Object.create(null); // { charName: { idx, sha, lastCommitId, ts } }
    const cardIdCache = Object.create(null); // { avatarStem: { id, ts } }

    const ctx = () => (typeof getContext === 'function' ? (getContext() || {}) : {});
    const emitNotify = (level, msg) => {
        try { if (typeof notify === 'function') notify(level, msg); } catch { }
    };
    const saveDebounced = () => {
        try { if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced(); } catch { }
    };

    function cardsNamed(charName) {
        return (ctx().characters || []).filter((x) => x && x.name === charName && x.avatar);
    }

    function charByAvatar(avatar) {
        const stem = stemOf(avatar);
        if (!stem) return null;
        return (ctx().characters || []).find((x) => x && stemOf(x.avatar) === stem) || null;
    }

    function getAvatarFor(charName, avatarHint) {
        const c = ctx();
        const target = charName || (c && c.name2) || '';
        if (c.characters && Array.isArray(c.characters)) {
            if (avatarHint) {
                const stemH = stemOf(avatarHint);
                const hitH = c.characters.find((x) => x && stemOf(x.avatar) === stemH);
                if (hitH) return stemOf(hitH.avatar) + '.png';
            }
            const cur = c.characters?.[c.characterId];
            if (cur && cur.name === target && cur.avatar) return stemOf(cur.avatar) + '.png';
            const hit = c.characters.find((x) => x && x.name === target && x.avatar);
            if (hit) return stemOf(hit.avatar) + '.png';
        }
        return '';
    }

    function cardBindOf(avatar) {
        const stem = stemOf(avatar);
        if (!settings.cardBind) settings.cardBind = {};
        return stem ? (settings.cardBind[stem] || null) : null;
    }

    function cardBindSet(avatar, id) {
        const stem = stemOf(avatar);
        if (!stem || !id) return;
        if (!settings.cardBind) settings.cardBind = {};
        if (settings.cardBind[stem] !== id) {
            settings.cardBind[stem] = id;
            delete cardIdCache[stem];
            saveDebounced();
        }
    }

    function cardBindClear(avatar) {
        const stem = stemOf(avatar);
        if (!stem || !settings.cardBind || settings.cardBind[stem] === undefined) return;
        delete settings.cardBind[stem];
        delete cardIdCache[stem];
        saveDebounced();
    }

    function cardPendingOf(charName, avatar) {
        const st = ((settings.cardPending || {})[String(charName)] || {})[stemOf(avatar)];
        return st || null;
    }

    function cardPendingMark(charName, avatar, reason) {
        if (!settings.cardPending) settings.cardPending = {};
        const k = String(charName);
        if (!settings.cardPending[k]) settings.cardPending[k] = {};
        settings.cardPending[k][stemOf(avatar)] = { reason: reason || 'ambiguous', ts: now() };
        saveDebounced();
    }

    function cardPendingClear(charName, avatar) {
        const k = String(charName);
        if (!settings.cardPending || !settings.cardPending[k]) return;
        delete settings.cardPending[k][stemOf(avatar)];
        if (!Object.keys(settings.cardPending[k]).length) delete settings.cardPending[k];
        saveDebounced();
    }

    function cardsDropCache(charName) {
        delete cardsCache[String(charName || '')];
    }

    function resetCaches() {
        for (const k of Object.keys(cardsCache)) delete cardsCache[k];
        for (const k of Object.keys(cardIdCache)) delete cardIdCache[k];
    }

    // 读取云端 cards.json：
    // - 404（getText 返回 null）→ 返回 null（老数据/单卡用户）
    // - strict=true（默认）：网络故障/503/JSON 损坏必须显式抛错，绝不静默伪装成“无索引”并缓存 null！
    // - strict=false（仅纯 UI 展示场景可选）：降级返回 null，且绝不把失败结果写进缓存！
    async function cardsLoadRaw(charName, force = false, opts = {}) {
        const strict = opts.strict !== false;
        const key = String(charName || '');
        if (!key) return { idx: null, sha: null, lastCommitId: '' };
        const hit = cardsCache[key];
        if (!force && hit && now() - hit.ts < 60000) {
            return { idx: cloneCardsIndex(hit.idx), sha: hit.sha, lastCommitId: hit.lastCommitId || '' };
        }
        const path = cardsPath(key);
        const allowTreeMiss = Boolean(opts && opts.allowTreeMiss);
        let c;
        try {
            c = allowTreeMiss
                ? await transport.getText(path, { allowTreeMiss: true })
                : await transport.getText(path);
        } catch (err) {
            recordDiag('warn', 'card-identity', '读取 cards.json 失败', { path, error: String((err && err.message) || err) });
            if (strict) throw err;
            return { idx: null, sha: null, lastCommitId: '' };
        }
        if (!c) {
            if (!allowTreeMiss) {
                cardsCache[key] = { idx: null, sha: null, lastCommitId: '', ts: now() };
            }
            return { idx: null, sha: null, lastCommitId: '' };
        }
        let parsed = null;
        try {
            parsed = JSON.parse(c.content || '');
        } catch (parseErr) {
            const err = new SyncError('云端角色卡索引损坏（JSON 解析失败）', {
                category: 'integrity', code: 'CARDS_INDEX_CORRUPT', path, cause: parseErr,
            });
            recordDiag('error', 'card-identity', '云端角色卡索引损坏（JSON 解析失败）', { path, code: err.code, category: err.category });
            if (strict) throw err;
            return { idx: null, sha: null, lastCommitId: '' };
        }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.cards)) {
            const err = new SyncError('云端角色卡索引格式无效（缺少 cards 数组）', {
                category: 'integrity', code: 'CARDS_INDEX_INVALID', path,
            });
            recordDiag('error', 'card-identity', '云端角色卡索引格式无效（缺少 cards 数组）', { path, code: err.code, category: err.category });
            if (strict) throw err;
            return { idx: null, sha: null, lastCommitId: '' };
        }
        const idx = cloneCardsIndex(parsed);
        const sha = c.sha || null;
        const lastCommitId = c.lastCommitId || '';
        cardsCache[key] = { idx: cloneCardsIndex(idx), sha, lastCommitId, ts: now() };
        return { idx, sha, lastCommitId };
    }

    async function cardsLoad(charName, force = false, opts = {}) {
        const res = await cardsLoadRaw(charName, force, opts);
        return res.idx;
    }

    function isMultiCard(charName, idx) {
        if (cardsNamed(charName).length >= 2) return true;
        return !!(idx && Array.isArray(idx.cards) && idx.cards.length >= 2);
    }

    // 乐观 CAS 写回 cards.json（严禁 .catch(() => null) 吞错！）
    // - expectedMeta 可传入上次读取的 { sha, lastCommitId }；未传时直读当前头并做条件写。
    async function cardsSave(charName, idx, expectedMeta = null) {
        const key = String(charName || '');
        const path = cardsPath(key);
        const next = cloneCardsIndex(idx || { v: 1, primary: '', cards: [], chatOwners: {} });
        next.v = 1;
        next.rev = (Number(next.rev) || 0) + 1;
        next.updated = new Date(now()).toISOString();

        let prevSha = expectedMeta && expectedMeta.sha ? expectedMeta.sha : undefined;
        let prevCommitId = expectedMeta && expectedMeta.lastCommitId ? expectedMeta.lastCommitId : '';
        if (!expectedMeta) {
            const cur = await transport.getText(path); // 不吞错：503 必须中止
            prevSha = cur && cur.sha ? cur.sha : undefined;
            prevCommitId = cur && cur.lastCommitId ? cur.lastCommitId : '';
        }
        const putOpts = {
            requireConditional: true,
            ...(prevSha ? { sha: prevSha } : { createOnly: true }),
            ...(prevCommitId ? { expectedCommitId: prevCommitId } : {}),
        };
        let writtenCommitId = '';
        putOpts.onCommitId = (cid) => { writtenCommitId = String(cid || '').trim(); };
        const newSha = await transport.putText(path, JSON.stringify(next, null, 2), prevSha, `cards index ${key}`, putOpts);
        cardsCache[key] = {
            idx: cloneCardsIndex(next),
            sha: newSha || prevSha || null,
            lastCommitId: writtenCommitId || '',
            ts: now(),
        };
        return next;
    }

    // 并发安全的 cards.json 读-改-写原语（遇 409 自动重读并重放 mutator，最多 3 轮，避免双端同时加卡或写 chatOwners 互相覆盖）
    // mutator(currentIdx) 返回：
    //   - null / undefined：无需写入（直接返回 currentIdx）
    //   - { deleteIndex: true }：删除空 cards.json（条件删除）
    //   - 新 idx 对象：CAS 写回
    async function mutateCardsIndex(charName, mutator, opts = {}) {
        const key = String(charName || '');
        const path = cardsPath(key);
        const maxRetries = Math.max(1, Number(opts.maxRetries) || 3);
        for (let attempt = 0; attempt < maxRetries; attempt++) {
            const raw = await cardsLoadRaw(key, true, { strict: true });
            const draft = raw.idx ? cloneCardsIndex(raw.idx) : null;
            const out = await mutator(draft, raw);
            if (!out) return raw.idx;
            if (out.deleteIndex) {
                if (!raw.sha) {
                    cardsDropCache(key);
                    return null;
                }
                try {
                    await transport.deleteFile(path, raw.sha, `delete empty cards index ${key}`, {
                        requireConditional: true,
                        ...(raw.lastCommitId ? { expectedCommitId: raw.lastCommitId } : {}),
                    });
                    cardsDropCache(key);
                    return null;
                } catch (delErr) {
                    if (isConflictErr(delErr) && attempt < maxRetries - 1) continue;
                    throw delErr;
                }
            }
            try {
                return await cardsSave(key, out, { sha: raw.sha, lastCommitId: raw.lastCommitId });
            } catch (putErr) {
                if (isConflictErr(putErr) && attempt < maxRetries - 1) continue;
                throw putErr;
            }
        }
        throw new SyncError(`云端角色卡索引并发冲突次数过多，请稍后重试：${key}`, {
            category: 'conflict', code: 'CARDS_INDEX_CONFLICT_EXHAUSTED', path,
        });
    }

    // 其它本机卡面已占用的 cardId 集合（严禁将同一云端 cardId 重复绑定给两张不同的本机卡面！）
    function takenIdsByOtherAvatars(excludeStem) {
        const out = new Set();
        const ex = stemOf(excludeStem);
        for (const [k, v] of Object.entries(settings.cardBind || {})) {
            if (v && stemOf(k) !== ex) out.add(v);
        }
        return out;
    }

    // 检查已有绑定是否本机独占（拦截历史遗留的 A→b、B→b 非独占重复绑定，防止串卡！）
    function isBindExclusive(avatar, cardId) {
        if (!cardId) return false;
        return !takenIdsByOtherAvatars(stemOf(avatar)).has(cardId);
    }

    function isSameCardVersion(freshEntry, origEntry) {
        if (!freshEntry || !origEntry) return false;
        if (String(freshEntry.file || '') !== String(origEntry.file || '')) return false;
        if (String(freshEntry.sha || '') !== String(origEntry.sha || '')) return false;
        if (String(freshEntry.updated || '') !== String(origEntry.updated || '')) return false;
        if (String(freshEntry.world || '') !== String(origEntry.world || '')) return false;
        if (String(freshEntry.ver || '') !== String(origEntry.ver || '')) return false;
        if (String(freshEntry.deleting || '') !== String(origEntry.deleting || '')) return false;
        if ((Number(freshEntry.fenceEpoch) || 0) !== (Number(origEntry.fenceEpoch) || 0)) return false;
        return true;
    }

    // 统一同名同内容角色卡 1-to-1 身份配对（export / chat / filter / import 共用，禁止按数组顺序盲认领！）：
    //   1. 先排除已被本机其它卡面占用的 cardId；
    //   2. 对同 SHA 的未绑定本机同名卡与云端候选，第一轮严格按 hint 精确配对（不受 cards[] 数组顺序影响）；
    //   3. 剩余仅 1 本地卡对 1 云端候选时直接配对；
    //   4. 若仅剩 1 条 legacy:true 单卡升级记录与多张同内容本地卡（如老单卡升级多卡），原始首卡认领老记录，其余独立建卡；
    //   5. 其余存在多条无 hint 候选或无法唯一区分的情况一律返回 ambiguous=true，严禁按数组下标猜测！
    async function matchSameShaCards(charName, avatar, localSha, idx, opts = {}) {
        const stem = stemOf(avatar);
        const cards = idx && Array.isArray(idx.cards) ? idx.cards : [];
        if (!localSha || !stem || !cards.length) return { match: null, ambiguous: false, pairedOthers: false };
        const takenByOthers = takenIdsByOtherAvatars(stem);
        const cands = cards.filter((c) => c && c.sha && c.sha === localSha && !takenByOthers.has(c.id));
        if (!cands.length) return { match: null, ambiguous: false, pairedOthers: false };

        const localSameName = cardsNamed(charName);
        const sameShaUnbound = [];
        for (const ch of localSameName) {
            const cs = stemOf(ch.avatar);
            const cb = cardBindOf(ch.avatar);
            if (cb && entryOf(idx, cb)) continue;
            if (cs === stem) {
                sameShaUnbound.push({ stem: cs, avatar: ch.avatar });
                continue;
            }
            if (typeof getCharacterCardB64 === 'function') {
                try {
                    const ob = await getCharacterCardB64(charName, ch.avatar);
                    if (await cardShaOfB64(ob) === localSha) {
                        sameShaUnbound.push({ stem: cs, avatar: ch.avatar });
                    }
                } catch { /* 读不出其它卡时只跳过 */ }
            }
        }
        if (!sameShaUnbound.some((x) => x.stem === stem)) {
            sameShaUnbound.push({ stem, avatar });
        }

        // 仅 1 张未绑定本地卡且仅 1 条可用云端候选：若候选带不同 hint 且指向另一张同名本地卡则保守判歧义，否则直接唯一配对
        if (sameShaUnbound.length === 1 && cands.length === 1) {
            const only = cands[0];
            const hStem = only && only.hint ? stemOf(only.hint) : '';
            if (hStem && hStem !== stem && localSameName.some((c) => stemOf(c.avatar) === hStem)) {
                return { match: null, ambiguous: true, pairedOthers: false };
            }
            return { match: only, ambiguous: false, pairedOthers: false };
        }

        const remCands = cands.slice();
        const remLocals = sameShaUnbound.slice();
        const assignments = new Map();

        // 第一轮：双向唯一 hint 精确配对（彻底免疫 cards[] 倒排，且重复/冲突 hint 绝不能作为配对或排除法依据！）
        const hintCount = new Map();
        for (const cand of remCands) {
            const hStem = cand && cand.hint ? stemOf(cand.hint) : '';
            if (hStem) hintCount.set(hStem, (hintCount.get(hStem) || 0) + 1);
        }
        const conflictingHints = new Set();
        for (const [hStem, cnt] of hintCount.entries()) {
            if (cnt > 1) conflictingHints.add(hStem);
        }
        for (let i = remCands.length - 1; i >= 0; i--) {
            const cand = remCands[i];
            const hStem = cand && cand.hint ? stemOf(cand.hint) : '';
            if (!hStem || conflictingHints.has(hStem)) continue;
            const localHits = remLocals.filter((x) => x.stem === hStem);
            if (localHits.length === 1) {
                const li = remLocals.findIndex((x) => x.stem === hStem);
                assignments.set(remLocals[li].stem, { avatar: remLocals[li].avatar, cand });
                remLocals.splice(li, 1);
                remCands.splice(i, 1);
            }
        }

        // 第二轮：若剩余恰好 1 本地卡 ↔ 1 云端候选，且该候选未携带冲突 hint（也不指向另一张本地卡），唯一配对
        if (remLocals.length === 1 && remCands.length === 1) {
            const onlyCand = remCands[0];
            const onlyH = onlyCand && onlyCand.hint ? stemOf(onlyCand.hint) : '';
            const pointsElsewhere = Boolean(onlyH && onlyH !== remLocals[0].stem && localSameName.some((c) => stemOf(c.avatar) === onlyH));
            if (!conflictingHints.has(onlyH) && !pointsElsewhere) {
                assignments.set(remLocals[0].stem, { avatar: remLocals[0].avatar, cand: onlyCand });
                remLocals.splice(0, 1);
                remCands.splice(0, 1);
            }
        }

        // 第三轮：单卡升级多卡时 legacyMaterialize 产出的唯一老记录（legacy=true 且无 hint）配给首张本地卡，其余新卡独立建卡
        if (remCands.length === 1 && remCands[0] && remCands[0].legacy && !remCands[0].hint && remLocals.length > 1) {
            assignments.set(remLocals[0].stem, { avatar: remLocals[0].avatar, cand: remCands[0] });
            remLocals.splice(0, 1);
            remCands.splice(0, 1);
        }

        // 固化已明确唯一配对的绑定（含本卡与其它卡）
        const persist = opts.persist !== false;
        let pairedOthers = false;
        for (const [aStem, info] of assignments.entries()) {
            if (persist && info.cand && info.cand.id) cardBindSet(info.avatar, info.cand.id);
            if (aStem !== stem) pairedOthers = true;
        }

        const myHit = assignments.get(stem);
        if (myHit && myHit.cand) {
            return { match: myHit.cand, ambiguous: false, pairedOthers };
        }
        // 当前卡未被配对：若还有剩余未配对云端候选 ⇒ 真歧义（绝不按数组顺序乱认领！）
        if (remCands.length > 0) {
            return { match: null, ambiguous: true, pairedOthers };
        }
        return { match: null, ambiguous: false, pairedOthers };
    }

    // 解析「本地这张卡」在云端对应的记录：
    //   { id, entry }        命中（绑定 / 统一 1-to-1 配对 / 名字下唯一一张卡的旧行为）
    //   { createNew: true }  云端该名字下没有这条记录 → 新建
    //   { pending: true }    认不出 / 存在同内容歧义 → 不写云端，交用户在界面上确认
    async function resolveCard(charName, avatar, localSha, idxIn) {
        const idx = idxIn === undefined ? await cardsLoad(charName, false, { strict: true }) : idxIn;
        const stem = stemOf(avatar);
        const cards = idx && Array.isArray(idx.cards) ? idx.cards : [];
        const boundId = cardBindOf(avatar);
        if (boundId) {
            if (!isBindExclusive(avatar, boundId)) {
                return { pending: true, reason: 'duplicate_bind', idx };
            }
            const e = entryOf(idx, boundId);
            if (e) return { id: e.id, entry: e, primary: idx.primary === e.id, idx };
            cardBindClear(avatar);
        }
        const takenByOthers = takenIdsByOtherAvatars(stem);
        if (localSha && stem) {
            const matched = await matchSameShaCards(charName, avatar, localSha, idx, { persist: true });
            if (matched.match) {
                const pick = matched.match;
                if (pick.id) cardBindSet(avatar, pick.id);
                return { id: pick.id, entry: pick, primary: idx.primary === pick.id, idx, claimedBySha: true };
            }
            if (matched.ambiguous) {
                return { pending: true, reason: 'ambiguous_same_content', idx };
            }
        }
        const claimed = new Set(Object.values(settings.cardBind || {}).filter((id) => entryOf(idx, id)));
        const unclaimed = cards.filter((c) => c && !claimed.has(c.id));
        if (!cards.length || !unclaimed.length) return { createNew: true, idx };

        // 排除法（修复旧版只命中 1 条就急于 createNew 与误改绑已认领卡的漏洞）：
        // 只检查尚未绑定有效云端条目的本机其它同名卡；只有当**所有**未认领条目都被其它同名卡按 SHA 一一认领后，才返回 createNew！
        if (stem && typeof getCharacterCardB64 === 'function') {
            const others = cardsNamed(charName).filter((c) => {
                const os = stemOf(c.avatar);
                if (os === stem) return false;
                const ob = cardBindOf(c.avatar);
                return !(ob && entryOf(idx, ob)); // 严禁改绑已认领的本机卡
            });
            const otherShas = new Map();
            for (const o of others) {
                try {
                    const b = await getCharacterCardB64(charName, o.avatar);
                    otherShas.set(stemOf(o.avatar), { avatar: o.avatar, sha: await cardShaOfB64(b) });
                } catch { /* 读不出其它卡时只跳过该卡，不误判 */ }
            }
            const usedOtherStems = new Set();
            const remainingUnclaimed = [];
            for (const e of unclaimed) {
                let matchedOther = null;
                if (e && e.sha) {
                    for (const [oStem, info] of otherShas.entries()) {
                        if (usedOtherStems.has(oStem)) continue;
                        if (info.sha === e.sha) {
                            matchedOther = { oStem, avatar: info.avatar };
                            break;
                        }
                    }
                }
                if (matchedOther) {
                    usedOtherStems.add(matchedOther.oStem);
                    if (e.id) cardBindSet(matchedOther.avatar, e.id);
                } else {
                    remainingUnclaimed.push(e);
                }
            }
            if (!remainingUnclaimed.length) return { createNew: true, idx };
        }

        if (cards.length === 1 && cardsNamed(charName).length === 1 && !takenByOthers.has(cards[0].id)) {
            const e = cards[0];
            if (e.id) cardBindSet(avatar, e.id);
            return { id: e.id, entry: e, primary: true, idx, legacySingle: true };
        }
        return { pending: true, reason: 'ambiguous', idx };
    }

    async function cardIdForAvatar(charName, avatar, opts = {}) {
        const stem = stemOf(avatar);
        if (!stem) return '';
        const strict = Boolean(opts && opts.strict);
        const idxIn = opts && opts.idx !== undefined ? opts.idx : undefined;
        const hit = cardIdCache[stem];
        if (!strict && idxIn === undefined && hit && now() - hit.ts < 60000) return hit.id;
        let id = '';
        const idx = idxIn !== undefined ? idxIn : await cardsLoad(charName, strict, { strict });
        const bound = cardBindOf(avatar);
        if (bound) {
            if (!isBindExclusive(avatar, bound)) {
                // 检测到历史遗留的非独占重复绑定（多张本地卡绑定到同一 cardId）：禁止自动访问并要求重新配对！
                return '';
            }
            if (entryOf(idx, bound)) id = bound;
        }
        const takenByOthers = takenIdsByOtherAvatars(stem);
        if (!id && idx && idx.cards.length === 1 && idx.cards[0].id && cardsNamed(charName).length === 1 && !takenByOthers.has(idx.cards[0].id)) {
            id = idx.cards[0].id;
        }
        if (!id && idx && idx.cards.length && typeof getCharacterCardB64 === 'function') {
            try {
                const sha = await cardShaOfB64(await getCharacterCardB64(charName, avatar));
                // 与 resolveCard 共享同一套 1-to-1 身份配对，彻底禁止按 cards[] 数组顺序盲取 cands[0]！
                const matched = await matchSameShaCards(charName, avatar, sha, idx, { persist: true });
                if (matched.match && matched.match.id) {
                    id = matched.match.id;
                    cardBindSet(avatar, id);
                }
            } catch { }
        }
        cardIdCache[stem] = { id, ts: now() };
        return id;
    }

    // 记一次聊天归属（CAS 并发安全；严禁静默覆盖已归属给其它同名卡的聊天！）
    async function chatOwnerSet(charName, cloudFileName, cardId) {
        if (!cardId || !cloudFileName) return;
        await mutateCardsIndex(charName, (idx) => {
            if (!idx || !Array.isArray(idx.cards) || !idx.cards.length) return null;
            if (!isMultiCard(charName, idx)) return null;
            idx.chatOwners = idx.chatOwners || {};
            const existing = idx.chatOwners[cloudFileName] || '';
            if (existing === cardId) return null;
            if (existing && existing !== cardId) {
                throw new SyncError(`聊天「${cloudFileName}」已归属另一张同名卡（${existing}），禁止改属为 ${cardId}`, {
                    category: 'conflict', code: 'CHAT_OWNER_CONFLICT', path: cardsPath(charName),
                });
            }
            idx.chatOwners[cloudFileName] = cardId;
            return idx;
        });
    }

    // 多卡聊天读写归属守卫（写正文或拉取合并前必须调用）：
    // - 强制直读云端最新 cards.json（杜绝 60 秒过期缓存漏过他端改属）
    // - 单卡模式直接放行（老用户零额外请求）
    // - 多卡模式下：归属他卡 / 卡身份不明 / 读索引失败一律拒绝；write 模式下未归属聊天先经 CAS 抢占归属后再允许写正文！
    async function ensureChatAccessForCard(charName, cloudFileName, avatar, mode = 'read') {
        const { idx, sha } = await cardsLoadRaw(charName, true, { strict: true });
        if (!idx || !Array.isArray(idx.cards) || !isMultiCard(charName, idx)) {
            return { allowed: true, multi: false, cardId: '', owner: '', indexSha: sha };
        }
        const cardId = avatar ? await cardIdForAvatar(charName, avatar, { strict: true, idx }) : '';
        if (!cardId) {
            return {
                allowed: false, multi: true, cardId: '', owner: '',
                reason: 'CARD_IDENTITY_UNRESOLVED',
                message: `「${charName}」存在多张同名卡，但当前卡面尚未完成身份配对，已阻止访问「${cloudFileName}」以防串卡`,
            };
        }
        const owner = (idx.chatOwners || {})[cloudFileName] || '';
        if (owner && owner !== cardId) {
            return {
                allowed: false, multi: true, cardId, owner,
                reason: 'FOREIGN_CHAT_OWNER',
                message: `云端聊天「${cloudFileName}」归属另一张同名卡，已禁止当前卡读取或覆盖（保留原归属）`,
            };
        }
        if (mode === 'write' && !owner) {
            let finalOwner = '';
            await mutateCardsIndex(charName, (fresh) => {
                if (!fresh || !Array.isArray(fresh.cards) || !isMultiCard(charName, fresh)) return null;
                fresh.chatOwners = fresh.chatOwners || {};
                const curOwner = fresh.chatOwners[cloudFileName] || '';
                if (curOwner && curOwner !== cardId) {
                    finalOwner = curOwner;
                    return null;
                }
                if (curOwner === cardId) {
                    finalOwner = cardId;
                    return null;
                }
                fresh.chatOwners[cloudFileName] = cardId;
                finalOwner = cardId;
                return fresh;
            });
            if (finalOwner && finalOwner !== cardId) {
                return {
                    allowed: false, multi: true, cardId, owner: finalOwner,
                    reason: 'FOREIGN_CHAT_OWNER',
                    message: `云端聊天「${cloudFileName}」已被另一张同名卡抢先认领，已取消本次写入以防串卡`,
                };
            }
            return { allowed: true, multi: true, cardId, owner: cardId, claimed: true };
        }
        return { allowed: true, multi: true, cardId, owner: owner || '' };
    }

    // 云端某条卡记录 → 本机对应的卡面（绑定优先；hint 兜底必须确认该卡面未被绑定给其它 cardId，防止跨设备串卡！）
    function localAvatarForCardId(name, cardId) {
        const same = cardsNamed(name);
        if (!same.length) return '';
        if (cardId) {
            const boundMatches = same.filter((c) => cardBindOf(c.avatar) === cardId);
            if (boundMatches.length > 1) return ''; // 历史重复绑定非独占，拒绝盲猜
            if (boundMatches.length === 1) return stemOf(boundMatches[0].avatar) + '.png';
            const cached = cardsCache[String(name)] && cardsCache[String(name)].idx;
            const e = cached ? entryOf(cached, cardId) : null;
            if (e && e.hint) {
                const hit = same.find((c) => stemOf(c.avatar) === stemOf(e.hint));
                if (hit) {
                    const hitBound = cardBindOf(hit.avatar);
                    if (!hitBound || hitBound === cardId) return stemOf(hit.avatar) + '.png';
                }
            }
        }
        return '';
    }

    // 把云端聊天按归属分给某张卡，返回「这张卡该导入的文件列表」
    // - 强制直读最新云端 cards.json（杜绝缓存未过期前他端改属导致串卡！）
    // - 认领争用经 CAS 写回后，必须以最新已提交的 chatOwners 为唯一真源重新过滤，争用失败的文件绝不放行！
    async function filterChatsForCard(charName, fileList, cardId) {
        if (!Array.isArray(fileList) || !fileList.length) return [];
        const idx = await cardsLoad(charName, true, { strict: true });
        if (!idx || !Array.isArray(idx.cards)) return fileList;
        if (!isMultiCard(charName, idx)) return fileList;
        if (!cardId) return [];
        const unassigned = [];
        for (const f of fileList) {
            const owner = (idx.chatOwners || {})[f] || '';
            if (!owner) unassigned.push(f);
        }
        let latestIdx = idx;
        if (unassigned.length) {
            const claims = {};
            for (const c of idx.cards) {
                const av = localAvatarForCardId(charName, c.id);
                if (!av || !charByAvatar(av) || typeof getCharChatFileNames !== 'function') continue;
                try {
                    const names = new Set((await getCharChatFileNames(charName, av)).map((x) => x.file_name));
                    for (const f of unassigned) if (!claims[f] && names.has(f)) claims[f] = c.id;
                } catch { }
            }
            const rest = unassigned.filter((f) => !claims[f]);
            let fallback = '';
            if (rest.length && typeof askLegacyOwner === 'function') {
                fallback = await askLegacyOwner(charName, idx, rest.length);
            }
            const resolvedOwners = {};
            for (const f of unassigned) {
                const owner = claims[f] || fallback || '';
                if (owner) resolvedOwners[f] = owner;
            }
            if (Object.keys(resolvedOwners).length) {
                latestIdx = await mutateCardsIndex(charName, (fresh) => {
                    if (!fresh || !Array.isArray(fresh.cards)) return null;
                    fresh.chatOwners = fresh.chatOwners || {};
                    let changed = false;
                    for (const [f, o] of Object.entries(resolvedOwners)) {
                        if (!fresh.chatOwners[f]) { fresh.chatOwners[f] = o; changed = true; }
                    }
                    return changed ? fresh : null;
                }) || latestIdx;
            }
        }
        // 以最新云端权威 chatOwners 为唯一准绳过滤（争用落败或他端已改属的聊天绝不返回！）
        const finalOwners = (latestIdx && latestIdx.chatOwners) || {};
        return fileList.filter((f) => finalOwners[f] === cardId);
    }

    function parseCardKey(k) {
        const s = String(k || '');
        if (s.startsWith('L:')) {
            const ch = charByAvatar(s.slice(2));
            return ch ? { kind: 'local', name: ch.name, avatar: stemOf(ch.avatar) + '.png' } : null;
        }
        if (s.startsWith('C:')) {
            const rest = s.slice(2);
            const i = rest.lastIndexOf('#');
            const name = i >= 0 ? rest.slice(0, i) : rest;
            const idOrFile = i >= 0 ? rest.slice(i + 1) : 'character.png';
            return { kind: 'cloud', name, cardId: idOrFile === 'character.png' ? '' : idOrFile, legacy: idOrFile === 'character.png' };
        }
        return s ? { kind: 'name', name: s } : null;
    }

    function labelForCard(name, avatar) {
        const dup = cardsNamed(name).length > 1;
        return dup && avatar ? `${name}（卡面 ${stemOf(avatar)}）` : name;
    }

    async function localCardForEntry(charName, entry, cloudCardCount) {
        const same = cardsNamed(charName);
        if (!same.length) return null;
        if (entry && entry.id) {
            const boundMatches = same.filter((c) => cardBindOf(c.avatar) === entry.id);
            if (boundMatches.length > 1) return null; // 历史重复绑定非独占，拒绝盲猜
            if (boundMatches.length === 1) return boundMatches[0];
        }
        if (entry && entry.sha && typeof getCharacterCardB64 === 'function') {
            const matchingLocals = [];
            for (const c of same) {
                // 跳过已绑定给其它 cardId 的本机卡面（严禁把两张同内容卡绑到同一条云端记录！）
                const curBind = cardBindOf(c.avatar);
                if (curBind && entry.id && curBind !== entry.id) continue;
                try {
                    const b64 = await getCharacterCardB64(charName, c.avatar);
                    if (await cardShaOfB64(b64) === entry.sha) matchingLocals.push(c);
                } catch { /* 读不出来就跳过这张 */ }
            }
            if (matchingLocals.length === 1) {
                const picked = matchingLocals[0];
                const hStem = entry.hint ? stemOf(entry.hint) : '';
                if (!hStem || hStem === stemOf(picked.avatar) || !same.some((x) => stemOf(x.avatar) === hStem)) {
                    if (entry.id) cardBindSet(picked.avatar, entry.id);
                    return picked;
                }
            } else if (matchingLocals.length > 1 && entry.hint) {
                const hStem = stemOf(entry.hint);
                const hintMatch = matchingLocals.find((c) => stemOf(c.avatar) === hStem);
                if (hintMatch) {
                    if (entry.id) cardBindSet(hintMatch.avatar, entry.id);
                    return hintMatch;
                }
            }
        }
        if (entry && entry.legacy && same.length === 1 && Number(cloudCardCount || 0) <= 1) return same[0];
        return null;
    }

    // 把云端的 character.png（老数据 / 旧版本产物）登记成一条卡记录，并补一份权威副本 cards/<id>.png。
    // 严格读取目录（不把 503 吞成空数组导致误覆盖老卡！）
    async function legacyMaterialize(charName, idx, localB64, localSha, entriesIn, opts = {}) {
        const base = `sync/${charName}`;
        const entries = entriesIn || await transport.listEntries(base);
        const single = entries.find((e) => e && e.type === 'file' && e.name === 'character.png');
        const hasMan = entries.some((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json');
        if (!single && !hasMan) return null;
        const id = (opts && opts.preallocatedId) || idGen();
        const relFile = (opts && opts.stagedRelFile) || `cards/${id}.png`;
        const entry = { id, file: relFile, hint: '', name: charName, sha: '', updated: '', mirror: true, legacy: true };
        let b64 = '';
        if (single && !hasMan && localSha && single.sha === localSha && localB64) b64 = localB64;
        if (!b64) {
            const got = await cardGetSmart(base);
            b64 = (got && got.b64) || '';
        }
        if (!b64) {
            throw new SyncError(`读取老角色卡失败，无法迁移为卡级记录：${charName}`, {
                category: 'integrity', code: 'LEGACY_CARD_READ_EMPTY', path: `${base}/character.png`,
            });
        }
        const cleanB64 = b64.replace(/\s/g, '');
        entry.sha = localSha && single && single.sha === localSha ? localSha : await cardShaOfB64(cleanB64);
        if (opts && typeof opts.onBeforeWrite === 'function') {
            await opts.onBeforeWrite({ ...entry, cleanB64 });
        }
        const putRes = await cardPutSmart(`${base}/${relFile}`, cleanB64, {
            charName,
            expectedSnapshot: { singleSha: null, manifestSha: null },
            ...(opts && typeof opts.onBeforePartsUpload === 'function' ? { onBeforePartsUpload: opts.onBeforePartsUpload } : {}),
            ...(opts && typeof opts.onBeforeManifestCommit === 'function' ? { onBeforeManifestCommit: opts.onBeforeManifestCommit } : {}),
        });
        if (opts && typeof opts.onAfterWrite === 'function') {
            await opts.onAfterWrite({ ...entry }, putRes || {});
        }
        entry.updated = new Date(now()).toISOString();
        idx.cards.push(entry);
        return entry;
    }

    // 安全删除云端「一张卡」（绑定原记录版本 + 并发换代中止 + 共享世界书二次核验 + CAS 写回）：
    // 1. 预读 cards.json 锁定原版本 origEntry（sha/updated/file/world）；
    // 2. listAllFiles 后、发任何 DELETE 前强制二次核验 cards.json：若该卡已换代（replaceBeforeList）立即零删除中止；
    // 3. 只先删卡文件本体（不急于删 world），再经版本绑定的 CAS mutateCardsIndex 剔除记录：
    //    若删后写索引前他端已重建/替换该卡（replaceAfterDelete），CAS 立即中止并保留新版文件与登记；
    // 4. 仅在 CAS 确认已剔除且最新索引中无其它剩余卡引用该 world（含 sharedDuring 防护）时，才清理 world 文件！
    async function deleteCardFromCloud(charName, cardId, silent = false) {
        const base = `sync/${charName}`;
        const origRaw = await cardsLoadRaw(charName, true, { strict: true });
        const idx = origRaw.idx;
        const origEntry = entryOf(idx, cardId);
        if (!idx || !origEntry) {
            if (!silent) emitNotify('info', `云端没有这张卡的记录（${charName}）`);
            return { deleted: 0, missing: true };
        }
        const entry = { ...origEntry };
        const cardFile = entryPath(charName, entry);
        const origWorld = String(entry.world || '');
        const otherCards0 = (idx.cards || []).filter((c) => c && c.id !== cardId);
        let worldShared = Boolean(origWorld && otherCards0.some((c) => c.world === origWorld));

        // 1) 严格枚举文件，并在发任何 DELETE 前强制二次核验 cards.json（拦截 replaceBeforeList & sharedDuring！）
        const all = await transport.listAllFiles(base);
        const postListRaw = await cardsLoadRaw(charName, true, { strict: true });
        const postListEntry = entryOf(postListRaw.idx, cardId);
        if (!postListEntry || !isSameCardVersion(postListEntry, entry)) {
            const msg = `云端卡片「${charName}」(${cardId}) 在删除前已被另一端更新为新版本，已停止删除以保护新版`;
            if (!silent) emitNotify('warning', msg);
            return { deleted: 0, missing: !postListEntry, superseded: true, error: msg };
        }
        const postListOthers = (postListRaw.idx.cards || []).filter((c) => c && c.id !== cardId);
        if (origWorld && postListOthers.some((c) => c.world === origWorld)) worldShared = true;

        // 若单文件存在且 origEntry.sha 是 40 位 blob SHA，额外核对物理文件 SHA 一致（防未更新索引但已覆写文件）
        const singleCardFile = all.find((f) => f && f.path === cardFile);
        if (singleCardFile && /^[a-f0-9]{40}$/i.test(String(entry.sha || '')) && singleCardFile.sha && singleCardFile.sha !== entry.sha) {
            const msg = `云端卡片文件「${cardFile}」内容版本已变化，已停止删除以保护新版`;
            if (!silent) emitNotify('warning', msg);
            return { deleted: 0, missing: false, superseded: true, error: msg };
        }

        const isGitLab = (() => {
            const b = String((settings && settings.backend) || '').toLowerCase();
            if (b === 'gitlab') return true;
            if (b === 'cf') return false;
            return String((settings && settings.server) || '').toLowerCase().includes('gitlab');
        })();

        // 解析一组卡片存储目标（manifest + 仅由该 manifest 明确引用的分块 + single 文件）：
        // - 严禁把后读到的新版清单替换目录快照版本（彻底拦截 deleteRace / deleteRaceMirror！）；
        // - 校验清单 SHA === 目录快照 SHA、逻辑内容 SHA === origEntry.sha（若适用）、且全部引用分块均存在于快照 all 中；
        // - GitLab 平台在发任何 DELETE 前强制逐项绑定真实 sha + lastCommitId，缺号立即中止且零删除！
        async function buildDeleteGroup(basePath, verifyLogicalSha = '') {
            const manPath = `${basePath}.manifest.json`;
            const manInList = all.find((f) => f && f.path === manPath) || null;
            const singleInList = all.find((f) => f && f.path === basePath) || null;
            let manifestTarget = null;
            const partTargets = [];
            if (manInList) {
                const manObj = await transport.getText(manPath);
                if (!manObj) {
                    throw new SyncError(`云端清单在删除前已消失或被替换，已停止删除以保护新版：${manPath}`, {
                        category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: manPath,
                    });
                }
                if (manInList.sha && manObj.sha && manObj.sha !== manInList.sha) {
                    throw new SyncError(`云端清单「${manPath}」在删除前已被更新为新版本，已停止删除以保护新版`, {
                        category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: manPath,
                    });
                }
                if (isGitLab && !manObj.lastCommitId) {
                    throw new SyncError(`GitLab 未返回清单提交号（last_commit_id），已中止删除以防误删新版：${manPath}`, {
                        category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: manPath,
                    });
                }
                manifestTarget = { path: manPath, sha: manInList.sha || manObj.sha, lastCommitId: manObj.lastCommitId || '' };
                let parsedMan = null;
                try { parsedMan = JSON.parse(String(manObj.content || '')); } catch { parsedMan = null; }
                if (parsedMan && typeof parsedMan === 'object') {
                    if (verifyLogicalSha && /^[a-f0-9]{40}$/i.test(verifyLogicalSha) && parsedMan.sha && parsedMan.sha !== verifyLogicalSha) {
                        throw new SyncError(`云端分块清单「${manPath}」逻辑摘要与待删原卡不一致，已停止删除以保护新版`, {
                            category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: manPath,
                        });
                    }
                    if (Number.isInteger(parsedMan.chunks) && parsedMan.chunks > 0) {
                        const pfx = typeof parsedMan.partPrefix === 'string' ? parsedMan.partPrefix : '';
                        for (let i = 0; i < parsedMan.chunks; i++) {
                            const pp = `${basePath}.parts/${pfx}part-${String(i).padStart(4, '0')}`;
                            const hit = all.find((f) => f && f.path === pp);
                            if (!hit) {
                                throw new SyncError(`云端分块「${pp}」不在删除前目录快照中（可能已换代），已停止删除以保护新版`, {
                                    category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: pp,
                                });
                            }
                            partTargets.push({ path: hit.path, sha: hit.sha, lastCommitId: '' });
                        }
                    }
                }
            }
            let singleTarget = singleInList ? { path: singleInList.path, sha: singleInList.sha, lastCommitId: '' } : null;
            if (isGitLab) {
                if (singleTarget) {
                    const g = await transport.getBase64(singleTarget.path);
                    if (!g) {
                        throw new SyncError(`云端卡文件在删除前已变化，已停止删除以保护新版：${singleTarget.path}`, {
                            category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: singleTarget.path,
                        });
                    }
                    if (singleTarget.sha && g.sha && g.sha !== singleTarget.sha) {
                        throw new SyncError(`云端卡文件「${singleTarget.path}」在删除前已被更新为新版本，已停止删除以保护新版`, {
                            category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: singleTarget.path,
                        });
                    }
                    if (!g.lastCommitId) {
                        throw new SyncError(`GitLab 未返回卡文件提交号（last_commit_id），已中止删除以防误删新版：${singleTarget.path}`, {
                            category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: singleTarget.path,
                        });
                    }
                    singleTarget = { path: singleTarget.path, sha: singleTarget.sha || g.sha, lastCommitId: g.lastCommitId };
                }
                for (let i = 0; i < partTargets.length; i++) {
                    const gp = await transport.getText(partTargets[i].path);
                    if (!gp || (partTargets[i].sha && gp.sha && gp.sha !== partTargets[i].sha)) {
                        throw new SyncError(`云端分块在删除前已变化，已停止删除以保护新版：${partTargets[i].path}`, {
                            category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: partTargets[i].path,
                        });
                    }
                    if (!gp.lastCommitId) {
                        throw new SyncError(`GitLab 未返回分块提交号（last_commit_id），已中止删除：${partTargets[i].path}`, {
                            category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: partTargets[i].path,
                        });
                    }
                    partTargets[i] = { path: partTargets[i].path, sha: partTargets[i].sha || gp.sha, lastCommitId: gp.lastCommitId };
                }
            }
            return { manifest: manifestTarget, parts: partTargets, single: singleTarget };
        }

        const isSolePrimaryAtStart = Boolean(
            postListRaw.idx && Array.isArray(postListRaw.idx.cards)
            && postListRaw.idx.cards.length === 1
            && postListRaw.idx.primary === cardId
        );
        if (isGitLab && !postListRaw.lastCommitId) {
            throw new SyncError(`GitLab 未返回索引提交号（last_commit_id），已中止删除以防误删新版：${cardsPath(charName)}`, {
                category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: cardsPath(charName),
            });
        }

        let cardGroup;
        let mirrorGroup;
        let worldTarget = (origWorld && !worldShared)
            ? (all.find((f) => f && f.path === `${base}/${origWorld}`) || null)
            : null;
        try {
            cardGroup = await buildDeleteGroup(cardFile, String(entry.sha || ''));
            // 若单文件存在且 origEntry.sha 是 40 位 blob SHA，核对最新绑定到的物理文件 SHA 与索引一致
            if (cardGroup.single && /^[a-f0-9]{40}$/i.test(String(entry.sha || '')) && cardGroup.single.sha && cardGroup.single.sha !== entry.sha) {
                throw new SyncError(`云端卡片文件「${cardFile}」内容版本已变化，已停止删除以保护新版`, {
                    category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: cardFile,
                });
            }
            // 严格绑定删除开始时快照到的旧镜像文件集合与实际版本（绝不在删完 cards.json 后重新列目录删掉并发重建的新单卡！）
            const mirrorFile = `${base}/character.png`;
            mirrorGroup = await buildDeleteGroup(mirrorFile, postListRaw.idx.primary === cardId ? String(entry.sha || '') : '');
            if (worldTarget && isGitLab) {
                const gw = await transport.getText(worldTarget.path);
                if (gw) {
                    if (!gw.lastCommitId) {
                        throw new SyncError(`GitLab 未返回世界书提交号（last_commit_id），已中止删除：${worldTarget.path}`, {
                            category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: worldTarget.path,
                        });
                    }
                    worldTarget = { path: worldTarget.path, sha: gw.sha || worldTarget.sha, lastCommitId: gw.lastCommitId };
                } else {
                    worldTarget = null;
                }
            }
            // 发任何 DELETE 前最后一次复核 cards.json 仍为原版（拦截解析清单期间他端已完成换代）
            const preDeleteRaw = await cardsLoadRaw(charName, true, { strict: true });
            const preDeleteEntry = entryOf(preDeleteRaw.idx, cardId);
            if (!preDeleteEntry || !isSameCardVersion(preDeleteEntry, entry)) {
                throw new SyncError(`云端卡片「${charName}」(${cardId}) 在执行删除前已被更新为新版本，已停止删除以保护新版`, {
                    category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: cardsPath(charName),
                });
            }
        } catch (prepErr) {
            if (prepErr && prepErr.code === 'CARD_DELETE_SUPERSEDED') {
                const msg = String(prepErr.message || prepErr);
                if (!silent) emitNotify('warning', msg);
                return { deleted: 0, missing: false, superseded: true, error: msg };
            }
            throw prepErr;
        }

        // 1.5) 非 GitLab 内容哈希后端：发任何物理 DELETE 之前，先在 cards.json 中经 CAS 取得删除租约 deleting=leaseId！
        //      如此一来，即便在删除本体前另一端重新上传完全相同的字节（同内容 ABA / roundTrip），发布方也能立刻感知
        //      该旧裸文件路径已被旧删除任务锁定，从而自动切换至不可变 v2 版本清单并移走旧裸文件，令旧 DELETE 必然 409 止步！
        //      （GitLab 每个文件自带唯一提交号 last_commit_id，天然区分同内容换代，无需额外改写 cards.json。）
        let deleteLease = '';
        if (!isGitLab) {
            deleteLease = `del-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            try {
                await mutateCardsIndex(charName, (fresh) => {
                    if (!fresh) {
                        throw new SyncError(`云端卡片「${charName}」(${cardId}) 索引已不存在，停止删除`, {
                            category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: cardsPath(charName),
                        });
                    }
                    const cur = entryOf(fresh, cardId);
                    if (!cur || !isSameCardVersion(cur, entry)) {
                        throw new SyncError(`云端卡片「${charName}」(${cardId}) 在取得删除权前已被更新为新版本，已停止删除以保护新版`, {
                            category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: cardsPath(charName),
                        });
                    }
                    cur.deleting = deleteLease;
                    return fresh;
                });
                entry.deleting = deleteLease;
            } catch (leaseErr) {
                if (leaseErr && leaseErr.code === 'CARD_DELETE_SUPERSEDED') {
                    const msg = String(leaseErr.message || leaseErr);
                    if (!silent) emitNotify('warning', msg);
                    return { deleted: 0, missing: false, superseded: true, error: msg };
                }
                throw leaseErr;
            }
        }

        // 2) 删除卡片本体文件（严格先删 manifest，清单删除失败或结果不明时立即止步、严禁继续删其引用分块！）；
        //    若是最后一张主卡，在条件删除 cards.json 之前就先用快照版本删掉旧镜像！
        let deleted = 0;
        const failedFiles = [];
        async function deleteGroupSafely(group, tag) {
            if (!group) return true;
            if (group.manifest) {
                try {
                    await transport.deleteFile(group.manifest.path, group.manifest.sha, `delete ${tag} manifest ${group.manifest.path}`, {
                        requireConditional: true,
                        ...(group.manifest.lastCommitId ? { expectedCommitId: group.manifest.lastCommitId } : {}),
                    });
                    deleted++;
                } catch (e) {
                    failedFiles.push({ path: group.manifest.path, error: String((e && e.message) || e) });
                    recordDiag('warn', 'card-delete', '删除清单失败，已止步保留全部引用分块', { path: group.manifest.path, error: String((e && e.message) || e) });
                    return false; // 清单删除失败/结果不明 ⇒ 绝不继续删其引用分块！
                }
                for (const pt of group.parts) {
                    try {
                        await transport.deleteFile(pt.path, pt.sha, `delete ${tag} part ${pt.path}`, {
                            requireConditional: true,
                            ...(pt.lastCommitId ? { expectedCommitId: pt.lastCommitId } : {}),
                        });
                        deleted++;
                    } catch (e) {
                        failedFiles.push({ path: pt.path, error: String((e && e.message) || e) });
                        recordDiag('warn', 'card-delete', '删除分块失败', { path: pt.path, error: String((e && e.message) || e) });
                    }
                }
            }
            if (group.single) {
                try {
                    await transport.deleteFile(group.single.path, group.single.sha, `delete ${tag} ${group.single.path}`, {
                        requireConditional: true,
                        ...(group.single.lastCommitId ? { expectedCommitId: group.single.lastCommitId } : {}),
                    });
                    deleted++;
                } catch (e) {
                    failedFiles.push({ path: group.single.path, error: String((e && e.message) || e) });
                    recordDiag('warn', 'card-delete', '删除文件失败', { path: group.single.path, error: String((e && e.message) || e) });
                    return false;
                }
            }
            return failedFiles.length === 0;
        }

        const cardGroupOk = await deleteGroupSafely(cardGroup, 'card');
        let mirrorCleanedBeforeIndexDelete = false;
        if (cardGroupOk && isSolePrimaryAtStart) {
            const mirOk = await deleteGroupSafely(mirrorGroup, 'sole card mirror');
            if (mirOk) mirrorCleanedBeforeIndexDelete = true;
        }
        if (failedFiles.length) {
            // 若删文件失败源于并发换代（例如他端感知 deleting 租约并换代为新版本，令旧 DELETE 409），如实返回 superseded！
            try {
                const checkAfterFail = await cardsLoad(charName, true, { strict: true });
                const curAfterFail = entryOf(checkAfterFail, cardId);
                if (!curAfterFail || !isSameCardVersion(curAfterFail, entry) || (deleteLease && curAfterFail.deleting !== deleteLease)) {
                    const msg = `云端卡片「${charName}」(${cardId}) 在删除期间已被另一端更新为新版本，已停止删除并保留新版`;
                    if (!silent) emitNotify('warning', msg);
                    return { deleted, missing: !curAfterFail, superseded: true, error: msg };
                }
            } catch { /* 回读失败仍按 partial 保留索引 */ }
            const msg = `删除「${charName}」卡片文件未全部完成（已删 ${deleted} 个，失败 ${failedFiles.length} 个），索引已保留供重试：${failedFiles[0].path}`;
            if (!silent) emitNotify('warning', msg);
            return { deleted, missing: false, partial: true, failedFiles, error: msg };
        }

        // 3) 通过版本绑定 CAS 更新或删除 cards.json：
        //    若删后写索引前他端已写入新版（replaceAfterDelete）或清除了删除租约，立即中止并保留新版文件、新登记与 world！
        let supersededAfterDelete = false;
        let worldSharedInFinal = worldShared;
        let wasPrimaryInFinal = false;
        let updatedIdx = null;
        try {
            updatedIdx = await mutateCardsIndex(charName, (fresh) => {
                if (!fresh) return null;
                const curEntry = entryOf(fresh, cardId);
                if (!curEntry) return null;
                if (!isSameCardVersion(curEntry, entry) || (deleteLease && curEntry.deleting !== deleteLease)) {
                    supersededAfterDelete = true;
                    throw new SyncError(`云端卡片「${charName}」(${cardId}) 在删除期间被另一端更新为新版本，已保留新登记与新版文件`, {
                        category: 'conflict', code: 'CARD_DELETE_SUPERSEDED', path: cardsPath(charName),
                    });
                }
                const remaining = (fresh.cards || []).filter((c) => c && c.id !== cardId);
                if (origWorld && remaining.some((c) => c.world === origWorld)) worldSharedInFinal = true;
                wasPrimaryInFinal = (fresh.primary === cardId);
                fresh.cards = remaining;
                if (fresh.chatOwners) {
                    for (const [k, v] of Object.entries(fresh.chatOwners)) {
                        if (v === cardId) delete fresh.chatOwners[k];
                    }
                }
                // 每次删卡一律单调递增 createFenceEpoch，且删主卡时无界单调递增 mirrorEpoch（取代有限历史数组，彻底封死任意轮数后的裸镜像 ABA）；
                // 删空最后一张卡时无条件保留极简空索引（带 rev / createFenceEpoch / mirrorEpoch），严禁物理删空 cards.json！
                fresh.createFenceEpoch = (Number(fresh.createFenceEpoch) || 0) + 1;
                if (wasPrimaryInFinal) {
                    fresh.mirrorEpoch = (Number(fresh.mirrorEpoch) || 0) + 1;
                }
                if (!fresh.cards.length) {
                    fresh.primary = '';
                    return fresh;
                }
                if (fresh.primary === cardId) {
                    const next = fresh.cards[0];
                    fresh.primary = next.id;
                    for (const c of fresh.cards) c.mirror = (c.id === next.id);
                }
                return fresh;
            });
        } catch (idxErr) {
            if (supersededAfterDelete || (idxErr && idxErr.code === 'CARD_DELETE_SUPERSEDED')) {
                const msg = String((idxErr && idxErr.message) || idxErr);
                if (!silent) emitNotify('warning', msg);
                return { deleted, missing: false, superseded: true, error: msg };
            }
            throw idxErr;
        }

        // 4) 主卡镜像交接（严格绑定继任主卡身份/版本/正文摘要/写前镜像快照 + 无界 mirrorEpoch + 统一写后复核与自愈）
        const warnings = [];
        const runPostWriteVerify = async (expectedId, expectedEntry) => {
            if (typeof verifyAndRepairMirrorAfterWrite === 'function') {
                return await verifyAndRepairMirrorAfterWrite(charName, expectedId, expectedEntry);
            }
            // 纯 Node 轻量单测兜底（无 index.js 注入时直接按 cardsLoad 复核）
            try {
                const pIdx = await cardsLoad(charName, true, { strict: true });
                const pEnt = (pIdx && pIdx.primary === expectedId) ? entryOf(pIdx, expectedId) : null;
                if (pIdx && pIdx.primary === expectedId && pEnt && isSameCardVersion(pEnt, expectedEntry)) {
                    return { confirmed: true, outcome: 'still_winner' };
                }
                return { confirmed: false, outcome: 'superseded_no_helper' };
            } catch (err) {
                return { confirmed: false, outcome: 'verify_error', error: err };
            }
        };

        if (wasPrimaryInFinal) {
            const promoted = (updatedIdx && updatedIdx.primary) ? entryOf(updatedIdx, updatedIdx.primary) : null;
            if (promoted) {
                const preHandoverMirrorSnap = {
                    singleSha: (mirrorGroup.single && mirrorGroup.single.sha) || null,
                    manifestSha: (mirrorGroup.manifest && mirrorGroup.manifest.sha) || null,
                };
                const updatedMirrorEpoch = Number((updatedIdx && updatedIdx.mirrorEpoch) || 0);
                // 连续第二代及以上主卡交接（mirrorEpoch >= 2）或继任主卡字节恰好等于旧裸镜像时，强制升级版本化 v2 清单彻底隔离旧裸 SHA！
                const handoverForceVersioned = Boolean(
                    updatedMirrorEpoch >= 2
                    || (promoted.sha && preHandoverMirrorSnap.singleSha && preHandoverMirrorSnap.singleSha === promoted.sha)
                );
                const handoverKey = `${charName}#${promoted.id}#handover#${(updatedIdx && updatedIdx.rev) || now()}`;
                const handoverRec = {
                    stage: 'mirror_syncing',
                    handover: true,
                    charName,
                    cardId: promoted.id,
                    ver: promoted.ver || '',
                    file: promoted.file || '',
                    sha: promoted.sha || '',
                    updated: promoted.updated || '',
                    world: promoted.world || '',
                    deleting: promoted.deleting || '',
                    fenceEpoch: Number(promoted.fenceEpoch || 0),
                    handoverMirrorEpoch: updatedMirrorEpoch,
                    prevFile: '',
                    prevVer: '',
                    prevSha: '',
                    hadOrigin: false,
                    isPrimary: true,
                    forceVersioned: handoverForceVersioned,
                };
                if (typeof setPendingCardOp === 'function') {
                    await setPendingCardOp(handoverKey, handoverRec, { strict: false, label: '保存主卡交接镜像恢复记录' }).catch(() => {});
                }
                const verifyPromotedWinner = async () => {
                    const latestIdx = await cardsLoad(charName, true, { strict: true });
                    const latestPrimary = (latestIdx && latestIdx.primary === promoted.id)
                        ? entryOf(latestIdx, promoted.id)
                        : null;
                    if (!latestIdx || latestIdx.primary !== promoted.id || !latestPrimary || !isSameCardVersion(latestPrimary, promoted)) {
                        throw new SyncError(`继任主卡「${charName}」(${promoted.id}) 在镜像交接期间已被更新或删除，已停止旧交接覆写`, {
                            category: 'conflict', code: 'CARD_MIRROR_SUPERSEDED', status: 409, path: `${base}/character.png`,
                        });
                    }
                };
                let promotedShaActual = '';
                try {
                    const got = await cardGetSmart(entryPath(charName, promoted));
                    if (!got || !got.b64) {
                        warnings.push('继任主卡内容读取为空，未重写老路径镜像');
                    } else {
                        const cleanB64 = String(got.b64).replace(/\s/g, '');
                        promotedShaActual = await cardShaOfB64(cleanB64);
                        if (promoted.sha && promotedShaActual !== promoted.sha) {
                            throw new SyncError(`继任主卡正文摘要与索引不一致，已中止镜像交接`, {
                                category: 'conflict', code: 'CARD_MIRROR_SUPERSEDED', status: 409, path: entryPath(charName, promoted),
                            });
                        }
                        await verifyPromotedWinner();
                        await cardPutSmart(base, cleanB64, {
                            expectedSnapshot: preHandoverMirrorSnap,
                            verifyBeforeCommit: verifyPromotedWinner,
                            forceVersioned: handoverForceVersioned,
                        });
                        // 共用写后复核：确认未换代或已按当前赢家自愈后才清待办；复核 503 或修复失败则保留待办！
                        const postRes = await runPostWriteVerify(promoted.id, promoted);
                        if (postRes && postRes.confirmed) {
                            if (typeof clearPendingCardOp === 'function') await clearPendingCardOp(handoverKey);
                        } else {
                            warnings.push('主卡镜像交接后复核未确认（已保留恢复任务，下次同步或重载后自动核实修复）');
                        }
                    }
                } catch (e) {
                    let superseded = Boolean(e && e.code === 'CARD_MIRROR_SUPERSEDED');
                    try {
                        const latestIdxOnErr = await cardsLoad(charName, true, { strict: true });
                        const latestP = (latestIdxOnErr && latestIdxOnErr.primary === promoted.id)
                            ? entryOf(latestIdxOnErr, promoted.id)
                            : null;
                        if (!latestIdxOnErr || latestIdxOnErr.primary !== promoted.id || !latestP || !isSameCardVersion(latestP, promoted)) {
                            superseded = true;
                        }
                    } catch { /* 保持原判定 */ }
                    if (superseded) {
                        const postRes = await runPostWriteVerify(promoted.id, promoted);
                        if (postRes && postRes.confirmed) {
                            if (typeof clearPendingCardOp === 'function') await clearPendingCardOp(handoverKey);
                        } else {
                            warnings.push('主卡交接换代后镜像复核失败（已保留恢复任务）');
                        }
                    } else {
                        let mirrorActuallyDone = false;
                        if (promotedShaActual && typeof readCardAuthoritySha === 'function') {
                            try {
                                const liveMirSha = await readCardAuthoritySha(`${base}/character.png`);
                                const hasMirMan = Boolean(await transport.getText(`${base}/character.png.manifest.json`));
                                if (liveMirSha === promotedShaActual && (!handoverForceVersioned || hasMirMan)) {
                                    const postRes = await runPostWriteVerify(promoted.id, promoted);
                                    if (postRes && postRes.confirmed) mirrorActuallyDone = true;
                                }
                            } catch { mirrorActuallyDone = false; }
                        }
                        if (mirrorActuallyDone) {
                            if (typeof clearPendingCardOp === 'function') await clearPendingCardOp(handoverKey);
                        } else {
                            warnings.push('重写主卡镜像失败（已保留恢复任务，下次同步或重载后自动补齐）：' + String((e && e.message) || e));
                            recordDiag('warn', 'card-delete', '重写主卡镜像失败', { charName, error: String((e && e.message) || e) });
                        }
                    }
                }
            } else if (!mirrorCleanedBeforeIndexDelete && (mirrorGroup.manifest || mirrorGroup.single)) {
                // 极罕见分支：开始时并非唯一卡、但在 CAS 前另一张卡也被并发删掉导致索引归零。
                // 绝不重新 listEntries 拿新版本 SHA；仅按删除开始时绑定的快照版本条件删除，若已换代/重建(409)直接停止保留新版！
                await deleteGroupSafely(mirrorGroup, 'card mirror');
            }
        }

        // 5) 独立 world 文件清理：再次确认云端最新索引无任何剩余卡引用、且无未绑独立世界书的并发单卡重建；无法确认则保守保留！
        if (worldTarget && !worldSharedInFinal) {
            let safeToDeleteWorld = false;
            try {
                const latestAfterIdx = await cardsLoad(charName, true, { strict: true });
                const latestCards = (latestAfterIdx && Array.isArray(latestAfterIdx.cards)) ? latestAfterIdx.cards : [];
                const stillShared = Boolean(latestCards.some((c) => c && c.world === origWorld));
                const emptiedByThisDelete = Boolean(updatedIdx && Array.isArray(updatedIdx.cards) && updatedIdx.cards.length === 0);
                let recreatedUnboundLegacyWorld = false;
                if (origWorld === 'world.json') {
                    // 若删空后立刻有新卡重建且未指定独立版本化 world（如仅导卡未重传世界书），保守保留原 world.json
                    recreatedUnboundLegacyWorld = Boolean(
                        emptiedByThisDelete && latestCards.length > 0 && latestCards.some((c) => c && !c.world)
                    );
                    // 仅在真正无 cards.json（!latestAfterIdx）时才把目录里的 character.png 视为无索引单卡；版本化空索引下残留镜像不算卡！
                    if (!recreatedUnboundLegacyWorld && !latestAfterIdx) {
                        const baseNow = await transport.listEntries(base, { fresh: true });
                        recreatedUnboundLegacyWorld = baseNow.some((e) => e && e.type === 'file' && (e.name === 'character.png' || e.name === 'character.png.manifest.json'));
                    }
                }
                safeToDeleteWorld = !stillShared && !recreatedUnboundLegacyWorld;
            } catch (wCheckErr) {
                safeToDeleteWorld = false;
                warnings.push('无法确认世界书是否被其它卡共享，已保守保留：' + origWorld);
                recordDiag('warn', 'card-delete', '核验世界书共享状态失败，保守保留', { charName, origWorld, error: String((wCheckErr && wCheckErr.message) || wCheckErr) });
            }
            if (safeToDeleteWorld) {
                try {
                    await transport.deleteFile(worldTarget.path, worldTarget.sha, `delete card world ${worldTarget.path}`, {
                        requireConditional: true,
                        ...(worldTarget.lastCommitId ? { expectedCommitId: worldTarget.lastCommitId } : {}),
                    });
                    deleted++;
                } catch (e) {
                    if (isConflictErr(e)) {
                        warnings.push('世界书已被并发更新，已保留新版：' + worldTarget.path);
                    } else {
                        failedFiles.push({ path: worldTarget.path, error: String((e && e.message) || e) });
                        recordDiag('warn', 'card-delete', '删除卡片世界书失败', { path: worldTarget.path, error: String((e && e.message) || e) });
                        // 清理中断时持久化世界书清理待办，重载后安全续清且绝不误删任何仍在引用的对象！
                        if (typeof setPendingCardOp === 'function') {
                            const wKey = `${charName}#world#${origWorld}#${now()}`;
                            await setPendingCardOp(wKey, {
                                stage: 'cleanup_world',
                                charName,
                                cardId,
                                ver: `cw-${now().toString(36)}`,
                                file: '',
                                worldFile: origWorld,
                                worldSha: worldTarget.sha || '',
                                worldCommitId: worldTarget.lastCommitId || '',
                                hadOrigin: false,
                                isPrimary: false,
                                forceVersioned: false,
                            }, { strict: false, label: '保存世界书清理待办' }).catch(() => {});
                        }
                    }
                }
            }
        }

        // 6) 清理本机记忆（精确匹配卡文件路径及 .manifest.json / .parts/，绝不误伤前缀相近路径！）
        for (const key of Object.keys(settings.lastCloudSha || {})) {
            if (key === cardFile || key.startsWith(cardFile + '.')) delete settings.lastCloudSha[key];
        }
        if (settings.cardBind) {
            for (const [av, id] of Object.entries(settings.cardBind)) {
                if (id === cardId) {
                    delete settings.cardBind[av];
                    delete cardIdCache[av];
                }
            }
        }
        saveDebounced();

        const label = entry.hint ? stemOf(entry.hint) : cardId;
        if (failedFiles.length) {
            const msg = `卡片记录已移除，但部分收尾文件清理失败（${failedFiles.length} 个残留）：${failedFiles[0].path}`;
            if (!silent) emitNotify('warning', msg);
            return { deleted, missing: false, partial: true, failedFiles, warnings, error: msg };
        }
        if (warnings.length) {
            if (!silent) emitNotify('warning', `已删除「${charName}」的一张卡（卡面 ${label}），但有提示：${warnings.join('；')}`);
            return { deleted, missing: false, partial: true, warnings };
        }
        if (!silent) emitNotify('success', `已从云端删除「${charName}」的一张卡（卡面 ${label}）✅`);
        return { deleted, missing: false };
    }

    return {
        stemOf,
        cardIdGen: idGen,
        cardsPath,
        entryPath,
        cardFileOf,
        entryOf,
        entryCloudSha,
        cardKeyLocal,
        cardKeyCloud,
        cardShaOfB64,
        cardsNamed,
        charByAvatar,
        getAvatarFor,
        cardBindOf,
        cardBindSet,
        cardBindClear,
        cardPendingOf,
        cardPendingMark,
        cardPendingClear,
        cardsLoad,
        cardsLoadRaw,
        cardsDropCache,
        cardsSave,
        mutateCardsIndex,
        isSameCardVersion,
        isMultiCard,
        resolveCard,
        cardIdForAvatar,
        chatOwnerSet,
        ensureChatAccessForCard,
        localAvatarForCardId,
        filterChatsForCard,
        parseCardKey,
        labelForCard,
        localCardForEntry,
        legacyMaterialize,
        deleteCardFromCloud,
        resetCaches,
        getCardsCache: () => cardsCache,
    };
}
