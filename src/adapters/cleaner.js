// 聊天记录清理器适配器（零 DOM 依赖：列表聚合 + 预览提取 + 双向归属预检/CAS墓碑/精确续删）
// 完整保留关口① 15 轮独立审计验证的全部删除安全与宿主落盘回读核验机制。

import { SyncError, recordDiag } from '../shared/errors.js?b=0.14.0';
import { EXTENSION_NAME as extensionName } from '../shared/state.js?b=0.14.0';
import {
    classifyChatCloudFile,
    chatFileBelongsToStem,
    parseCloudChatManifest,
    parseDeletingChatManifest,
} from '../core/chat-storage.js?b=0.14.0';
import { parseJsonlMessages } from '../core/chat-merge.js?b=0.14.0';

function escapeHtmlBasic(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// 取某条聊天的"最新一楼(非user)"预览全文：本地走官方 /api/chats/get；仅云端走 Gitee 下载。
// 预览规则(用户要求)：只显示 <content> 之后的内容（预设类聊天把正文装在 <content> 标签里，之前才是状态栏等）
// 大小统一显示 MB（用户要求: KB 全部并成 MB, 不再出现 KB 单位）
export function humanBytes(n) {
    const v = Number(n);
    if (!isFinite(v) || v < 0) return '?';
    const mb = v / 1024 / 1024;
    return (mb < 10 ? mb.toFixed(2) : mb.toFixed(1)) + 'MB';
}
// 官方 file_size 是格式化字符串("661.83KB"/"11.6MB"/"540B") → 解析回字节数再统一 MB
export function parseSizeStr(str) {
    const m = String(str || '').trim().match(/^([\d.]+)\s*(B|KB|MB|GB)$/i);
    if (!m) return null;
    const v = parseFloat(m[1]);
    const unit = m[2].toUpperCase();
    const mult = unit === 'B' ? 1 : unit === 'KB' ? 1024 : unit === 'MB' ? 1024 * 1024 : 1024 * 1024 * 1024;
    return v * mult;
}
// 预览正文格式化: 与聊天页同款着色 —— *斜体*→主题斜体色, “引用”/"引用"→引用色, __下划线__→下划线色
export function fmtPrevText(t, escFn = escapeHtmlBasic) {
    let h = escFn(String(t || ''));
    h = h.replace(/__([^_\n]{1,300}?)__/g, '<u class="cs-prev-u">$1</u>');
    h = h.replace(/\*([^*\n]{1,300}?)\*/g, '<em class="cs-prev-em">$1</em>');
    h = h.replace(/“([^”\n]{1,300}?)”/g, '<span class="cs-prev-q">“$1”</span>');
    h = h.replace(/&quot;([^\n]{1,300}?)&quot;/g, '<span class="cs-prev-q">&quot;$1&quot;</span>');
    return h;
}
export function previewAfterContent(mes) {
    let t = String(mes || '');
    const i = t.indexOf('<content>');
    if (i >= 0) t = t.slice(i + '<content>'.length);
    const j = t.lastIndexOf('</content>');
    if (j >= 0) t = t.slice(0, j);
    return t.trim();
}

export function createCleanerAdapter(deps) {
    const {
        Gitee,
        settings,
        getContext,
        getAvatarFor,
        getRequestHeaders,
        fetchImpl,
        cachedListEntries: __cachedListEntries,
        cardsLoad: __cardsLoad,
        cardIdForAvatar: __cardIdForAvatar,
        currentCharName,
        currentChatFileName,
        readLocalChatMsgs,
        readLocalChatMsgsWithRetry,
        getCloudChat,
        syncMapFor,
        evictChatsDirOf: __evictChatsDirOf,
        mergeCloudChatList,
        deleteCharacterChatByName,
        saveSettings,
        saveSettingsDebounced,
        invalidateSettingsCache,
        getCleanerRows,
        onPreviewRetry,
        showBusy,
        hideBusy,
    } = deps;

    const fetch = typeof fetchImpl === 'function' ? fetchImpl : ((...a) => globalThis.fetch(...a));

    // ============ 聊天记录清理器（2026-08-23 用户需求：选角色→列历史(预览/时间)→勾选→本地+云端同名同删） ============
    // 列出某角色 本地+云端 全部聊天（本地走官方 /api/characters/chats 一次拿全: 楼数/大小/最后一楼预览/mtime；
    // 云端走目录列表拿 name/size/sha；按文件名对齐，同名=双端都有）
    async function listCleanerRows(charName, avatarHint) {
        const avatar = getAvatarFor(charName, avatarHint);
        let localRows = [];
        if (avatar) {
            try {
                const r = await fetch('/api/characters/chats', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
                if (r.ok) { const arr = await r.json(); if (Array.isArray(arr)) localRows = arr.filter((x) => x && x.file_name); }
            } catch (e) { recordDiag('cleaner.listLocal', '读取本地聊天列表失败: ' + charName, e); }
        }
        const cloudEntries = await __cachedListEntries(`sync/${charName}/chats`).catch((e) => { recordDiag('cleaner.listCloud', '读取云端聊天目录失败: ' + charName, e); return []; });
        // 读取已登记清单（用于识别历史遗留的独立数字后缀聊天如 one.p1.jsonl，避免被隐藏）
        const registeredLogical = new Set();
        try {
            const regFile = await Gitee.getText(`sync/${charName}/chat-list.json`).catch(() => null);
            if (regFile && regFile.content) {
                const parsedReg = JSON.parse(regFile.content);
                if (Array.isArray(parsedReg?.files)) {
                    for (const nm of parsedReg.files) {
                        const s = String(nm || '');
                        if (s && /\.jsonl$/i.test(s) && !/\.manifest\.json$/i.test(s) && !/\.meta(?:\.[a-z0-9]+)?\.json$/i.test(s)) {
                            registeredLogical.add(s);
                        }
                    }
                }
            }
        } catch { }
        // 0.13.0 卡级：同名多卡时，云端按「逻辑聊天名」判断归属（归属未知的老聊天照列，避免"看不见"）
        let cardOwners = null;
        let cardCid = '';
        try {
            const idxC = await __cardsLoad(charName);
            if (idxC && Array.isArray(idxC.cards) && idxC.cards.length > 1 && avatarHint) {
                cardCid = await __cardIdForAvatar(charName, avatarHint);
                cardOwners = idxC.chatOwners || {};
            }
        } catch { }
        // 将物理文件归并为唯一逻辑聊天名：manifest、旧整文件、以及显式登记在 chat-list 的历史单文件产生逻辑行，隐藏内部文件
        const cloudLogical = new Map(); // logicalName -> { wholeSize, partSize, hasManifest }
        const partSizeByLogical = new Map();
        for (const c of cloudEntries) {
            if (!c || c.type !== 'file') continue;
            const info = classifyChatCloudFile(c.name);
            if (info.kind === 'part' && registeredLogical.has(c.name)) {
                const logicalName = c.name;
                if (cardOwners && cardOwners[logicalName] && cardOwners[logicalName] !== cardCid) continue;
                const rec = cloudLogical.get(logicalName) || { wholeSize: 0, hasManifest: false };
                rec.wholeSize = Number(c.size) || 0;
                cloudLogical.set(logicalName, rec);
                continue;
            }
            if (info.kind === 'part' || info.kind === 'meta') {
                if (info.logicalName) {
                    partSizeByLogical.set(info.logicalName, (partSizeByLogical.get(info.logicalName) || 0) + (Number(c.size) || 0));
                }
                continue;
            }
            if (info.kind !== 'manifest' && info.kind !== 'whole') continue;
            const logicalName = info.logicalName;
            if (cardOwners && cardOwners[logicalName] && cardOwners[logicalName] !== cardCid) continue;
            const rec = cloudLogical.get(logicalName) || { wholeSize: 0, hasManifest: false };
            if (info.kind === 'manifest') rec.hasManifest = true;
            else rec.wholeSize = Number(c.size) || 0;
            cloudLogical.set(logicalName, rec);
        }
        const byName = new Map();
        for (const [logicalName, rec] of cloudLogical.entries()) {
            const sizeBytes = rec.hasManifest
                ? (partSizeByLogical.get(logicalName) || rec.wholeSize || 0)
                : rec.wholeSize;
            byName.set(logicalName, { cloudSize: sizeBytes, where: 'cloud' });
        }
        for (const l of localRows) {
            const e = byName.get(l.file_name);
            if (e) { e.local = l; e.where = 'both'; }
            else byName.set(l.file_name, { local: l, where: 'local' });
        }
        return [...byName.entries()].map(([fileName, e]) => ({
            fileName,
            where: e.where, // local=仅本地 cloud=仅云端 both=双端
            mesCount: e.local ? e.local.chat_items : null,
            preview: e.local ? String(e.local.mes || '').replace(/\s+/g, ' ').slice(0, 60) : '（仅云端，未下载）',
            lastTime: e.local ? new Date(Number(e.local.last_mes) || Date.parse(e.local.last_mes) || 0).toLocaleString() : '',
            size: e.local ? (() => { const b = parseSizeStr(e.local.file_size); return b != null ? humanBytes(b) : String(e.local.file_size || ''); })() : (e.cloudSize != null ? humanBytes(e.cloudSize) : ''),
        })).sort((a, b) => String(b.lastTime).localeCompare(String(a.lastTime)));
    }

    async function getCleanerPreviewFull(charName, fileName, avatarHint) {
        const avatar = getAvatarFor(charName, avatarHint);
        let msgs = null;
        // 0.12.29 本地读取复用 readLocalChatMsgs(自动补.png——TT /api/chats/get 严格校验 avatar_url, 裸stem会返回空数组=读不到;
        // 内部已兼容两端返回形态)。此前裸 fetch 用未补.png 的 avatar → 本地有内容也"读不到"。
        if (avatar) {
            try {
                const m0 = await readLocalChatMsgsWithRetry(avatar, fileName, 40, (i, n) => {
                    if (typeof onPreviewRetry === 'function') onPreviewRetry(fileName, i, n);
                }, 4000);
                if (Array.isArray(m0) && m0.length) msgs = m0;
            } catch { }
        }
        if (!msgs || !msgs.length) { // 仅云端 → 统一走权威清单优先读法（getCloudChat），禁止绕过清单回落到旧单文件；清单损坏显式抛错
            const c = await getCloudChat(`sync/${charName}/chats/${fileName}`);
            if (c && c.content) { const m2 = parseJsonlMessages(c.content); if (m2.length) msgs = m2; }
        }
        if (!msgs || !msgs.length) return null;
        // 返回全部楼层(截断单楼超长文本防内存爆) —— 弹窗里 上一楼/下一楼/跳转 用；默认楼层=最新一层非 user
        const floors = msgs.map((m) => ({ is_user: !!(m && m.is_user), name: String((m && m.name) || ''), mes: String((m && m.mes) || '').slice(0, 20000) }));
        let defIdx = floors.length - 1;
        for (let i = floors.length - 1; i >= 0; i--) { if (!floors[i].is_user) { defIdx = i; break; } }
        return { charName, fileName, mesCount: floors.length, floors, defIdx };
    }
    // 删除选中聊天：双向归属预检 + 全量版本核实 → 本地 /api/chats/delete + CAS 删除墓碑互斥 + 先子文件后清单精确续删 → 更新 chat-list.json + 清 syncMap/lastCloudSha 记忆
    async function deleteChatsBothSides(charName, fileNames, avatarHint) {
        if (!Array.isArray(fileNames) || !fileNames.length) return null;
        // 0.12.133 逐条进度(每条涉及本地+云端多次请求, 可能耗时): 让用户知道删到第几条
        try { showBusy(0, fileNames.length, `正在删除「${charName}」的聊天`); } catch { }
        const avatar = getAvatarFor(charName, avatarHint);   // ★0.13.59：调用方给了卡面就按卡面精确定位（同名卡不会删错/删不掉）
        const base = `sync/${charName}/chats/`;
        const ok = [], fail = []; const failReasons = [];
        const affectedItems = []; // { fn, stem }：记录已完成云端文件删除的条目，供第 5 步复核重建并精确更新登记表
        let partial = false;
        const partialDeletedNames = [];
        const isDefinitelyUnappliedError = (err) => {
            if (!err || typeof err !== 'object') return false;
            const status = Number(err.status || err.httpStatus || 0);
            // 仅凭明确的结构化 HTTP 4xx 拒绝证据解除保护；绝不依据 2xx 确认缺失/损坏、5xx 异常或任意错误正文推断未执行！
            if ([400, 401, 403, 404, 409, 412, 422].includes(status)) return true;
            if (status > 0) return false;
            // 无 HTTP 状态码时仅接受适配器前置校验或显式结构化冲突/鉴权分类（绝不包含 integrity / network / unknown）
            const cat = String(err.category || '');
            return cat === 'conflict' || cat === 'auth' || cat === 'permission';
        };
        const isGitlabBackend = Boolean(typeof Gitee.isGitlab === 'function' && Gitee.isGitlab());
        const listPath = `sync/${charName}/chat-list.json`;
        const dirNoSlash = `sync/${charName}/chats`;
        let __pendingSaveSeq = 0;
        const nextPendingSaveNonce = () => `${Date.now()}_${++__pendingSaveSeq}_${Math.floor(Math.random() * 1e9)}`;
        function pendingDeleteRecordMatches(actual, expected) {
            if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
            if (String(actual.stage || '') !== String(expected.stage || '')) return false;
            if (String(actual.logicalFn || '') !== String(expected.logicalFn || '')) return false;
            if (String(actual.saveNonce || '') !== String(expected.saveNonce || '')) return false;
            if (String(actual.originSha || '') !== String(expected.originSha || '')) return false;
            if (String(actual.tombstoneSha || '') !== String(expected.tombstoneSha || '')) return false;
            if (String(actual.deleteToken || '') !== String(expected.deleteToken || '')) return false;
            if (String(actual.legacySha || '') !== String(expected.legacySha || '')) return false;
            if (!Array.isArray(actual.targets) || actual.targets.length !== expected.targets.length) return false;
            for (let i = 0; i < expected.targets.length; i++) {
                const a = actual.targets[i];
                const e = expected.targets[i];
                if (!a || typeof a !== 'object') return false;
                if (String(a.path || '') !== String(e.path || '') || String(a.sha || '') !== String(e.sha || '')) return false;
                if (String(a.expectedCommitId || '') !== String(e.expectedCommitId || '')) return false;
            }
            return true;
        }
        function pendingListRestoreMatches(actual, expected) {
            if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
            if (String(actual.saveNonce || '') !== String(expected.saveNonce || '')) return false;
            if (!Array.isArray(actual.names) || actual.names.length !== expected.names.length) return false;
            return expected.names.every((nm, i) => String(actual.names[i] || '') === String(nm));
        }
        async function readPersistedSyncSettings() {
            let r;
            try {
                r = await fetch('/api/settings/get', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({}),
                    cache: 'no-store',
                });
            } catch (readErr) {
                throw new SyncError(`回读酒馆已保存设置失败，无法确认待办已落盘：${String((readErr && readErr.message) || readErr)}`, {
                    category: 'persistence', code: 'SETTINGS_READBACK_FAILED', cause: readErr,
                });
            }
            if (!r || !r.ok) {
                throw new SyncError(`回读酒馆已保存设置失败（HTTP ${r ? r.status : 'unknown'}），无法确认待办已落盘`, {
                    category: 'persistence', code: 'SETTINGS_READBACK_HTTP_ERROR',
                });
            }
            let raw;
            try {
                raw = await r.json();
            } catch (jsonErr) {
                throw new SyncError('回读酒馆设置响应解析失败，无法确认待办已落盘', {
                    category: 'persistence', code: 'SETTINGS_READBACK_INVALID', cause: jsonErr,
                });
            }
            let root = null;
            if (raw && typeof raw.settings === 'string') {
                try { root = JSON.parse(raw.settings); } catch { root = null; }
            } else if (raw && raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)) {
                root = raw.settings;
            } else if (raw && raw.extension_settings && typeof raw.extension_settings === 'object' && !Array.isArray(raw.extension_settings)) {
                root = raw;
            }
            if (!root || typeof root !== 'object' || Array.isArray(root) || !root.extension_settings || typeof root.extension_settings !== 'object' || Array.isArray(root.extension_settings)) {
                throw new SyncError('回读酒馆设置缺少有效的 extension_settings 数据，无法确认待办已落盘', {
                    category: 'persistence', code: 'SETTINGS_READBACK_INVALID',
                });
            }
            const syncObj = root.extension_settings[extensionName];
            return (syncObj && typeof syncObj === 'object' && !Array.isArray(syncObj)) ? syncObj : {};
        }
        async function persistPendingNow(label = '保存删除恢复记录', verifyDisk = null, unverifiedCode = 'SETTINGS_SAVE_UNVERIFIED') {
            if (typeof saveSettings !== 'function') {
                throw new SyncError(`${label}失败：当前宿主不支持立即保存设置，已中止删除以保护数据`, {
                    category: 'persistence', code: 'SETTINGS_SAVE_UNSUPPORTED',
                });
            }
            let res;
            try {
                res = await saveSettings();
            } catch (saveErr) {
                throw new SyncError(`${label}失败，已停止后续删除操作以防误删新版：${String((saveErr && saveErr.message) || saveErr)}`, {
                    category: 'persistence', code: 'SETTINGS_SAVE_FAILED', cause: saveErr,
                });
            }
            if (res === false) {
                throw new SyncError(`${label}未确认成功，已停止后续删除操作以防误删新版`, {
                    category: 'persistence', code: 'SETTINGS_SAVE_FAILED',
                });
            }
            if (typeof invalidateSettingsCache === 'function') invalidateSettingsCache();
            const diskSync = await readPersistedSyncSettings();
            if (typeof verifyDisk === 'function' && !verifyDisk(diskSync)) {
                throw new SyncError(`${label}未在酒馆持久化存储中核实生效（宿主可能捕获了保存错误或推迟了保存），已停止后续操作以保护数据`, {
                    category: 'persistence', code: unverifiedCode,
                });
            }
        }
        const getPendingListRestores = () => {
            const bag = settings && settings.pendingCloudListRestores;
            if (!bag || typeof bag !== 'object') return [];
            const rec = bag[charName];
            return (rec && Array.isArray(rec.names)) ? rec.names.map(String).filter(Boolean) : [];
        };
        const setPendingListRestores = async (names) => {
            const clean = [...new Set((names || []).map(String).filter(Boolean))];
            const prevBag = settings.pendingCloudListRestores;
            const hadPrev = Boolean(prevBag && typeof prevBag === 'object' && Object.prototype.hasOwnProperty.call(prevBag, charName));
            const prevVal = hadPrev ? prevBag[charName] : undefined;
            const restorePrev = () => {
                if (hadPrev) {
                    if (!settings.pendingCloudListRestores || typeof settings.pendingCloudListRestores !== 'object') settings.pendingCloudListRestores = {};
                    settings.pendingCloudListRestores[charName] = prevVal;
                } else if (settings.pendingCloudListRestores && typeof settings.pendingCloudListRestores === 'object') {
                    delete settings.pendingCloudListRestores[charName];
                    if (!Object.keys(settings.pendingCloudListRestores).length) delete settings.pendingCloudListRestores;
                }
            };
            if (!clean.length) {
                if (!hadPrev) return;
                delete settings.pendingCloudListRestores[charName];
                if (!Object.keys(settings.pendingCloudListRestores).length) delete settings.pendingCloudListRestores;
                try {
                    await persistPendingNow(
                        '清除已完成登记补回待办',
                        (diskSync) => !(diskSync?.pendingCloudListRestores && Object.prototype.hasOwnProperty.call(diskSync.pendingCloudListRestores, charName)),
                        'SETTINGS_CLEAR_UNVERIFIED',
                    );
                } catch (clearErr) {
                    restorePrev();
                    throw clearErr;
                }
            } else {
                if (!settings.pendingCloudListRestores || typeof settings.pendingCloudListRestores !== 'object') settings.pendingCloudListRestores = {};
                const rec = { names: clean, saveNonce: nextPendingSaveNonce(), updatedAt: Date.now() };
                settings.pendingCloudListRestores[charName] = rec;
                try {
                    await persistPendingNow(
                        '保存登记补回待办',
                        (diskSync) => pendingListRestoreMatches(diskSync?.pendingCloudListRestores?.[charName], rec),
                        'SETTINGS_SAVE_UNVERIFIED',
                    );
                } catch (saveErr) {
                    restorePrev();
                    throw saveErr;
                }
            }
        };
        const pendingKeyOf = (logicalFn) => `${charName}\0${logicalFn}`;
        const getPendingRecord = (logicalFn) => {
            const bag = settings && settings.pendingCloudDeletes;
            if (!bag || typeof bag !== 'object') return null;
            const rec = bag[pendingKeyOf(logicalFn)];
            return (rec && Array.isArray(rec.targets)) ? rec : null;
        };
        const clearPendingRecord = async (logicalFn, opts = {}) => {
            const strict = opts.strict !== false;
            const key = pendingKeyOf(logicalFn);
            const bag = settings && settings.pendingCloudDeletes;
            const hadPrev = Boolean(bag && typeof bag === 'object' && Object.prototype.hasOwnProperty.call(bag, key));
            const prevVal = hadPrev ? bag[key] : undefined;
            if (!hadPrev) return true;
            delete settings.pendingCloudDeletes[key];
            if (!Object.keys(settings.pendingCloudDeletes).length) delete settings.pendingCloudDeletes;
            try {
                await persistPendingNow(
                    '清除已完成删除待办',
                    (diskSync) => !(diskSync?.pendingCloudDeletes && Object.prototype.hasOwnProperty.call(diskSync.pendingCloudDeletes, key)),
                    'SETTINGS_CLEAR_UNVERIFIED',
                );
                return true;
            } catch (clearErr) {
                if (!settings.pendingCloudDeletes || typeof settings.pendingCloudDeletes !== 'object') settings.pendingCloudDeletes = {};
                settings.pendingCloudDeletes[key] = prevVal;
                if (strict) throw clearErr;
                console.warn('[chat-sync] 清除已完成删除待办未核实落盘，已保留内存记录与磁盘一致', clearErr);
                return false;
            }
        };
        const setPendingRecord = async (logicalFn, targets, meta = null, stage = 'files', opts = {}) => {
            if (stage !== 'registry' && (!targets || !targets.length)) {
                await clearPendingRecord(logicalFn);
                return;
            }
            if (!settings.pendingCloudDeletes || typeof settings.pendingCloudDeletes !== 'object') settings.pendingCloudDeletes = {};
            const key = pendingKeyOf(logicalFn);
            const hadPrev = Object.prototype.hasOwnProperty.call(settings.pendingCloudDeletes, key);
            const prevVal = hadPrev ? settings.pendingCloudDeletes[key] : undefined;
            const rec = {
                stage,
                logicalFn,
                saveNonce: nextPendingSaveNonce(),
                originSha: String(meta?.originSha || ''),
                tombstoneSha: String(meta?.tombstoneSha || ''),
                deleteToken: String(meta?.deleteToken || ''),
                legacySha: String(meta?.legacySha || ''),
                targets: (targets || []).map((t) => ({
                    path: t.path,
                    sha: t.sha,
                    ...(t.expectedCommitId ? { expectedCommitId: t.expectedCommitId } : {}),
                })),
                updatedAt: Date.now(),
            };
            settings.pendingCloudDeletes[key] = rec;
            try {
                await persistPendingNow(
                    stage === 'registry' ? '保存登记清理待办' : '保存删除恢复待办',
                    (diskSync) => pendingDeleteRecordMatches(diskSync?.pendingCloudDeletes?.[key], rec),
                    'SETTINGS_SAVE_UNVERIFIED',
                );
            } catch (persistErr) {
                if (opts && opts.rollbackOnFail) {
                    if (hadPrev) settings.pendingCloudDeletes[key] = prevVal;
                    else {
                        delete settings.pendingCloudDeletes[key];
                        if (!Object.keys(settings.pendingCloudDeletes).length) delete settings.pendingCloudDeletes;
                    }
                }
                throw persistErr;
            }
        };
        // 目录与登记表读取只作为辅助信息，不把读取失败当“不存在”；目标对象与归属校验一律直读且错误必上抛
        let listObj = null;
        let listReadErr = null;
        try {
            const lc = await Gitee.getText(listPath);
            if (lc) listObj = JSON.parse(lc.content || '{}');
        } catch (e) { listReadErr = e; }
        let cloudEntries = [];
        try {
            cloudEntries = await Gitee.listEntries(dirNoSlash);
        } catch { cloudEntries = []; }
        const entryShaOf = (p) => {
            const hit = cloudEntries.find((x) => x && x.type === 'file' && x.path === p);
            return hit && hit.sha ? hit.sha : '';
        };
        const registeredFiles = new Set(Array.isArray(listObj?.files) ? listObj.files.map(String) : []);
        // 若上次清理登记后曾发生重建补回失败（pendingCloudListRestores），先修复待补回登记；
        // 对其中仍在云端存活的同名新版聊天，本轮重试仅补回登记而绝不误删新版！
        const restoredThisRun = new Set();
        const pendingRestoreSet = new Set(getPendingListRestores());
        if (pendingRestoreSet.size) {
            const stillLiveToRestore = [];
            let restoreCheckErr = null;
            try {
                for (const nm of pendingRestoreSet) {
                    const st = nm.replace(/\.jsonl$/i, '');
                    const mfAlive = await Gitee.getText(base + st + '.manifest.json');
                    const mfTomb = mfAlive ? parseDeletingChatManifest(base + st + '.jsonl', mfAlive) : null;
                    const baseAlive = mfAlive ? null : await Gitee.getText(base + st + '.jsonl');
                    if ((mfAlive && !mfTomb) || baseAlive) stillLiveToRestore.push(st + '.jsonl');
                }
                if (stillLiveToRestore.length) {
                    await mergeCloudChatList(charName, stillLiveToRestore);
                    for (const nm of stillLiveToRestore) {
                        registeredFiles.add(nm);
                        restoredThisRun.add(nm);
                    }
                }
                await setPendingListRestores([]);
            } catch (rErr) {
                restoreCheckErr = rErr;
            }
            if (restoreCheckErr) {
                // 补偿恢复仍失败时，拒绝删除队列里任何与待恢复名单重名的聊天，避免误删已重建的新版
                for (const nm of pendingRestoreSet) restoredThisRun.add(nm);
            }
            // 保存可能发生的恢复失败原因供逐条回报
            var __pendingRestoreErrMsg = restoreCheckErr ? String((restoreCheckErr && restoreCheckErr.message) || restoreCheckErr) : '';
        }
        for (const fn of fileNames) {
            try { showBusy(fileNames.indexOf(fn) + 1, fileNames.length, `正在删除聊天「${fn}」(本地+云端)`, fn); } catch { }
            try {
                const stem = String(fn || '').replace(/\.jsonl$/i, '');
                const logicalFn = stem + '.jsonl';
                if (restoredThisRun.has(logicalFn)) {
                    if (typeof __pendingRestoreErrMsg === 'string' && __pendingRestoreErrMsg) {
                        partial = true;
                        if (!partialDeletedNames.includes(fn)) partialDeletedNames.push(fn);
                        fail.push(fn);
                        failReasons.push({ name: fn, reason: `「${logicalFn}」有待补回的新版登记且本次补回仍失败（已跳过删除以保护新版）：${__pendingRestoreErrMsg}` });
                    } else {
                        await clearPendingRecord(logicalFn);
                        fail.push(fn);
                        failReasons.push({ name: fn, reason: `已为另一台设备重建的「${logicalFn}」补回云端登记（未删除新版）；如需删除新版请刷新核对后再点删除` });
                    }
                    continue;
                }
                const ownManifestPath = base + stem + '.manifest.json';
                const isAlwaysInternal = /\.manifest\.json$/i.test(String(fn || '')) || /\.meta(?:\.[a-z0-9]+)?\.json$/i.test(String(fn || ''));
                const hasOwnManifestInList = cloudEntries.some((e) => e && e.type === 'file' && e.name === stem + '.manifest.json');
                const isUnbackedPartName = /\.p\d+\.jsonl$/i.test(String(fn || ''))
                    && !hasOwnManifestInList && !registeredFiles.has(String(fn));
                // 拒绝直接删除内部存储文件（.manifest.json / .meta*.json / 未对应独立清单或登记的 .pNNN.jsonl）
                if (!fn || isAlwaysInternal || isUnbackedPartName) {
                    fail.push(fn);
                    failReasons.push({ name: fn, reason: '内部存储文件不允许单独删除，请按聊天逻辑名称删除' });
                    continue;
                }
                // ═══ 1) 删除前双向归属预检 + 版本绑定校验 + 全量目标版本核实（任意失败保持零写入零删除） ═══
                const prevPending = getPendingRecord(logicalFn);
                // 1.0) 登记收尾续传阶段（上次物理文件已删完，仅剩登记清理待收尾）：
                //      绝不再次进入实体删除或写墓碑！只核实云端是否已有新版：
                //      - 有新版存活 → 保留新版并条件补齐登记、清旧待办、报重建冲突；
                //      - 确认无新版（404）→ 直接进入第 5 步条件清理过期登记；
                //      - 核实或补回失败 → 保留待办并报 partial，绝不误删！
                if (prevPending && prevPending.stage === 'registry') {
                    const mfRegCheck = await Gitee.getText(ownManifestPath);
                    const mfRegTomb = mfRegCheck ? parseDeletingChatManifest(base + logicalFn, mfRegCheck) : null;
                    const baseRegCheck = mfRegCheck ? null : await Gitee.getText(base + logicalFn);
                    if ((mfRegCheck && !mfRegTomb) || baseRegCheck) {
                        try {
                            await mergeCloudChatList(charName, [logicalFn]);
                            await clearPendingRecord(logicalFn);
                            fail.push(fn);
                            failReasons.push({ name: fn, reason: `云端聊天「${logicalFn}」在登记清理重试前已被另一台设备重新创建，已保留新版内容并确保登记存在（未删除新版）；如需删除新版请刷新核对后再点删除` });
                        } catch (regFixErr) {
                            partial = true;
                            if (!partialDeletedNames.includes(fn)) partialDeletedNames.push(fn);
                            fail.push(fn);
                            failReasons.push({ name: fn, reason: `「${logicalFn}」已由另一台设备重建，补齐登记失败（已跳过删除以保护新版，可重试）：${String((regFixErr && regFixErr.message) || regFixErr)}` });
                        }
                        continue;
                    }
                    if (mfRegCheck && mfRegTomb) {
                        // 极少数情况云端仍有残留墓碑：交给正常墓碑续删，不盲清登记
                    } else {
                        affectedItems.push({ fn, stem });
                        ok.push(fn);
                        continue;
                    }
                }
                // 1a) 反向核实：若目标本身带 .p<数字> 后缀，必须反查潜在父清单是否把 base + logicalFn 当作其分段引用！
                const parentMatch = stem.match(/^(.+)\.p(\d+)$/i);
                if (parentMatch) {
                    const parentStem = parentMatch[1];
                    const parentLogical = parentStem + '.jsonl';
                    const parentManifestPath = base + parentStem + '.manifest.json';
                    const parentMfFile = await Gitee.getText(parentManifestPath); // 不吞错：503/断网直接中止
                    if (parentMfFile) {
                        const parentTombstone = parseDeletingChatManifest(base + parentLogical, parentMfFile);
                        let parentParts = null;
                        if (parentTombstone) {
                            parentParts = parentTombstone.parts;
                        } else {
                            try {
                                parentParts = parseCloudChatManifest(base + parentLogical, parentMfFile).parts;
                            } catch (parentErr) {
                                throw new SyncError('父聊天清单损坏，无法确认分段归属，为防误删已停止删除：' + logicalFn, {
                                    category: 'integrity', path: parentManifestPath, cause: parentErr,
                                });
                            }
                        }
                        if (parentParts.some((pt) => pt.file === base + logicalFn)) {
                            throw new SyncError(`该聊天路径与「${parentLogical}」的分段文件重名冲突，为防误删或内容串读已停止删除：${logicalFn}`, {
                                category: 'integrity', path: base + logicalFn,
                            });
                        }
                    }
                }

                // 1b) 直读目标自身清单与基础单文件（严禁 .catch(() => null)，404 才返回 null）
                const ownMfFile = await Gitee.getText(ownManifestPath);
                const baseFile = await Gitee.getText(base + logicalFn);
                const ownTombstone = ownMfFile ? parseDeletingChatManifest(base + logicalFn, ownMfFile) : null;

                const resolvedTargets = []; // [{ path, sha, expectedCommitId? }]
                const resolvedSeen = new Set();
                let needsTombstone = false;
                let parsedOwnForTombstone = null;
                let activeMeta = {
                    originSha: ownMfFile ? ownMfFile.sha : '',
                    tombstoneSha: ownTombstone && ownMfFile ? ownMfFile.sha : '',
                    deleteToken: ownTombstone ? ownTombstone.deleteToken : '',
                    legacySha: baseFile ? baseFile.sha : '',
                };

                const isPreTombstonePlan = Boolean(
                    prevPending && (prevPending.stage === 'plan' || (prevPending.originSha && !prevPending.tombstoneSha))
                );
                const versionChangedErr = async () => {
                    const cleared = await clearPendingRecord(logicalFn, { strict: false });
                    const extra = cleared ? '' : '（注：旧待办清除暂未确认落盘，可稍后重试清除）';
                    return new SyncError(`云端聊天「${logicalFn}」已出现新版本，旧的续删任务已自动停止（新版本未删除）；请刷新核对后再决定是否删除新版本${extra}`, {
                        category: 'conflict', code: 'DELETE_RESUME_VERSION_CHANGED', path: ownManifestPath,
                    });
                };
                let runFreshPreflight = !prevPending;
                if (isPreTombstonePlan) {
                    // 预删计划阶段（尚未取得云端墓碑保护）：绝不能把原活清单按普通待删文件直接删子段！
                    if (ownMfFile && !ownTombstone) {
                        if (prevPending.originSha && ownMfFile.sha !== prevPending.originSha) {
                            throw await versionChangedErr();
                        }
                        // 原活清单仍在且版本未变 → 强制重新走完整预检 + 条件 CAS 墓碑写入 + 墓碑落盘核验，才允许删任何子文件！
                        runFreshPreflight = true;
                    } else if (!ownMfFile && baseFile && (!prevPending.legacySha || baseFile.sha !== prevPending.legacySha)) {
                        throw await versionChangedErr();
                    }
                }

                if (prevPending && !runFreshPreflight) {
                    // ═══ 已取得保护后的续删模式：严格绑定原逻辑版本（发现新版立即中止旧任务、清旧待办，绝不误删新版本！） ═══
                    let resumingOwnTombstone = false;
                    if (prevPending.tombstoneSha) {
                        if (ownMfFile) {
                            const tokenMatch = Boolean(ownTombstone && prevPending.deleteToken && ownTombstone.deleteToken === prevPending.deleteToken);
                            if (ownMfFile.sha !== prevPending.tombstoneSha || !tokenMatch) {
                                throw await versionChangedErr();
                            }
                        }
                    } else if (prevPending.originSha) {
                        // 仅记录 originSha 的旧待办且云端已是我们自己的删除墓碑（originSha 匹配）→ 接管墓碑并在删子文件前先持久化 tombstoneSha+deleteToken
                        resumingOwnTombstone = Boolean(ownMfFile && ownTombstone && ownTombstone.originSha === prevPending.originSha);
                        if (ownMfFile && !resumingOwnTombstone) {
                            throw await versionChangedErr();
                        }
                    } else if (prevPending.legacySha) {
                        if (ownMfFile || (baseFile && baseFile.sha !== prevPending.legacySha)) {
                            throw await versionChangedErr();
                        }
                    }
                    // 若存在新的未记录清单（原待办来自旧单文件或无清单），同样按换代中止
                    if (!prevPending.tombstoneSha && !prevPending.originSha && ownMfFile && !ownTombstone) {
                        throw await versionChangedErr();
                    }
                    activeMeta = {
                        originSha: prevPending.originSha || activeMeta.originSha,
                        tombstoneSha: prevPending.tombstoneSha || activeMeta.tombstoneSha,
                        deleteToken: prevPending.deleteToken || activeMeta.deleteToken,
                        legacySha: prevPending.legacySha || activeMeta.legacySha,
                    };
                    // 只核实并续删 prevPending.targets 中的精确路径与精确预期版本（子文件先删、清单最后删）
                    let mfPendingItem = null;
                    for (const pt of prevPending.targets) {
                        if (!pt || !pt.path || !pt.sha || resolvedSeen.has(pt.path)) continue;
                        let curSha = entryShaOf(pt.path);
                        let curCommitId = pt.expectedCommitId || '';
                        let fetchedMeta = null;
                        let expectedSha = pt.sha;
                        if (pt.path === ownManifestPath) {
                            curSha = ownMfFile ? ownMfFile.sha : '';
                            fetchedMeta = ownMfFile;
                            if (resumingOwnTombstone && ownMfFile) {
                                expectedSha = ownMfFile.sha;
                                curCommitId = ownMfFile.lastCommitId || '';
                            } else if (!curCommitId && ownMfFile && ownMfFile.lastCommitId && ownMfFile.sha === pt.sha) {
                                // 续删墓碑清单必须沿用已绑定的原墓碑提交号；若待办中尚未记录则仅在当前仍是同一墓碑且含有效提交号时采纳
                                curCommitId = ownMfFile.lastCommitId;
                            }
                        } else if (pt.path === base + logicalFn) {
                            curSha = baseFile ? baseFile.sha : '';
                            fetchedMeta = baseFile;
                            if (isGitlabBackend && !curCommitId) {
                                throw new SyncError('GitLab 续删旧单文件缺少已绑定的提交号（last_commit_id），禁止无条件删除：' + pt.path, {
                                    category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: pt.path,
                                });
                            }
                        } else if (!curSha || isGitlabBackend) {
                            fetchedMeta = await csCfShaOnly(pt.path, () => Gitee.getText(pt.path)); // 不吞错：503 立即中止且零删除
                            curSha = fetchedMeta ? fetchedMeta.sha : '';
                        }
                        if (!curSha) continue; // 已在云端不存在（404），无需重复删
                        if (curSha !== expectedSha) {
                            // 若仍是同一路径但版本已变：如果属于新上传版本，绝不误删；清单或旧单文件版本变化直接报换代冲突
                            if (pt.path === ownManifestPath || pt.path === base + logicalFn) throw await versionChangedErr();
                            continue;
                        }
                        if (isGitlabBackend) {
                            if (!curCommitId) {
                                throw new SyncError('GitLab 续删目标缺少已绑定的提交号（last_commit_id），禁止无条件删除：' + pt.path, {
                                    category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: pt.path,
                                });
                            }
                            if (fetchedMeta && fetchedMeta.lastCommitId && fetchedMeta.lastCommitId !== curCommitId) {
                                if (pt.path === ownManifestPath || pt.path === base + logicalFn) throw await versionChangedErr();
                                continue;
                            }
                        }
                        const entry = {
                            path: pt.path,
                            sha: curSha,
                            requireConditional: true,
                            ...(curCommitId ? { expectedCommitId: curCommitId } : {}),
                        };
                        resolvedSeen.add(pt.path);
                        if (pt.path === ownManifestPath) mfPendingItem = entry;
                        else resolvedTargets.push(entry);
                    }
                    if (mfPendingItem) resolvedTargets.push(mfPendingItem);
                } else {
                    // ═══ 新删除（或接管云端遗留墓碑） ═══
                    const plannedPaths = []; // [{ path, sha, expectedCommitId? }]
                    const plannedSeen = new Set();
                    const addPlanned = (p, sha, expectedCommitId = '') => {
                        if (!p || plannedSeen.has(p)) return;
                        plannedSeen.add(p);
                        plannedPaths.push({ path: p, sha: sha || '', ...(expectedCommitId ? { expectedCommitId } : {}) });
                    };
                    if (baseFile && baseFile.sha) {
                        addPlanned(base + logicalFn, baseFile.sha, baseFile.lastCommitId || '');
                    }
                    if (ownTombstone && ownMfFile) {
                        // 云端已是合法删除墓碑（如其他设备中断或本机待办丢失），按墓碑记录续清
                        for (const pt of ownTombstone.parts) {
                            if (!chatFileBelongsToStem(pt.file, stem)) {
                                throw new SyncError('删除墓碑分段归属校验失败，已停止删除：' + pt.file, { category: 'integrity', path: pt.file });
                            }
                            addPlanned(pt.file, entryShaOf(pt.file));
                        }
                        if (ownTombstone.metaFile) {
                            const mp = base + ownTombstone.metaFile;
                            if (!chatFileBelongsToStem(ownTombstone.metaFile, stem)) {
                                throw new SyncError('删除墓碑聊天头归属校验失败，已停止删除：' + ownTombstone.metaFile, { category: 'integrity', path: mp });
                            }
                            addPlanned(mp, entryShaOf(mp));
                        }
                        addPlanned(ownManifestPath, ownMfFile.sha, ownMfFile.lastCommitId || '');
                    } else if (ownMfFile) {
                        // 正常活清单：严格归属预检 + 正向撞名核实
                        let parsedOwn;
                        try {
                            parsedOwn = parseCloudChatManifest(base + logicalFn, ownMfFile);
                        } catch (manifestErr) {
                            throw new SyncError('云端分段清单损坏或归属错配，为防误删其他聊天已停止删除：' + logicalFn, {
                                category: 'integrity', path: ownManifestPath, cause: manifestErr,
                            });
                        }
                        for (const pt of parsedOwn.parts) {
                            if (!chatFileBelongsToStem(pt.file, stem)) {
                                throw new SyncError('分段归属校验失败，已停止删除：' + pt.file, { category: 'integrity', path: pt.file });
                            }
                            // 正向双向核实：若该分段路径恰与另一条已登记聊天（或有独立清单的同名聊天）撞名，确认对方有独立有效清单承载其内容；否则拒绝删毁共享单文件
                            const ptName = pt.file.split('/').pop() || '';
                            const peerStem = ptName ? ptName.replace(/\.jsonl$/i, '') : '';
                            const hasPeerManifestInList = Boolean(peerStem && cloudEntries.some((e) => e && e.type === 'file' && e.name === peerStem + '.manifest.json'));
                            if (ptName && ptName !== logicalFn && (registeredFiles.has(ptName) || hasPeerManifestInList)) {
                                const peerMfPath = base + peerStem + '.manifest.json';
                                const peerMfFile = await Gitee.getText(peerMfPath); // 不吞错
                                if (!peerMfFile) {
                                    throw new SyncError(`分段文件与已登记聊天「${ptName}」重名冲突，为防误删已停止删除：${logicalFn}`, {
                                        category: 'integrity', path: pt.file,
                                    });
                                }
                                const peerTomb = parseDeletingChatManifest(base + ptName, peerMfFile);
                                let peerParts = null;
                                if (peerTomb) {
                                    peerParts = peerTomb.parts;
                                } else {
                                    try {
                                        peerParts = parseCloudChatManifest(base + ptName, peerMfFile).parts;
                                    } catch (peerErr) {
                                        throw new SyncError(`同名聊天「${ptName}」清单损坏，无法确认分段独立性，已停止删除：${logicalFn}`, {
                                            category: 'integrity', path: peerMfPath, cause: peerErr,
                                        });
                                    }
                                }
                                if (peerParts.some((x) => x.file === pt.file)) {
                                    throw new SyncError(`分段文件同时被「${ptName}」引用，为防误删已停止删除：${pt.file}`, {
                                        category: 'integrity', path: pt.file,
                                    });
                                }
                            }
                            addPlanned(pt.file, entryShaOf(pt.file));
                        }
                        if (parsedOwn.v >= 2 && parsedOwn.metaFile) {
                            const mp = base + parsedOwn.metaFile;
                            if (!chatFileBelongsToStem(parsedOwn.metaFile, stem)) {
                                throw new SyncError('聊天头归属校验失败，已停止删除：' + parsedOwn.metaFile, { category: 'integrity', path: mp });
                            }
                            addPlanned(mp, entryShaOf(mp));
                        }
                        needsTombstone = true;
                        parsedOwnForTombstone = parsedOwn;
                    }
                    // ⚠️ 禁止做宽泛目录扫描删除“未引用的 .pNNN.jsonl / .meta*.json”：
                    //    未被引用的数字后缀文件可能是独立旧版聊天（如 one.p1.jsonl），归属无法确认时宁可保留，绝不误删！

                    // 1c) 全量预检补读版本（所有目标的 SHA 与 GitLab 提交号必须在开始任何本地/云端写删之前全部拿齐！）
                    for (const item of plannedPaths) {
                        let shaToUse = item.sha;
                        let commitIdToUse = item.expectedCommitId || '';
                        if (!shaToUse || (isGitlabBackend && !commitIdToUse)) {
                            const meta = await csCfShaOnly(item.path, () => Gitee.getText(item.path)); // 不吞错：503 立即中止且零删除
                            shaToUse = meta ? meta.sha : '';
                            if (!commitIdToUse && meta && meta.lastCommitId) commitIdToUse = meta.lastCommitId;
                        }
                        if (shaToUse) {
                            if (isGitlabBackend && !commitIdToUse) {
                                throw new SyncError(`GitLab 未返回文件提交号（last_commit_id），禁止无条件删除，已停止：${item.path}`, {
                                    category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: item.path,
                                });
                            }
                            resolvedTargets.push({
                                path: item.path,
                                sha: shaToUse,
                                requireConditional: true,
                                ...(commitIdToUse ? { expectedCommitId: commitIdToUse } : {}),
                            });
                            resolvedSeen.add(item.path);
                        }
                    }
                }

                // 1d) 只要计划对云端执行删除或写墓碑，必须在本地删除与任何云端请求之前核验后端安全删除能力（含单文件聊天与续删！）
                if ((resolvedTargets.length || needsTombstone) && typeof Gitee.assertWritePrecondition === 'function') {
                    const checkTarget = ownMfFile ? ownManifestPath : (resolvedTargets[0]?.path || (base + logicalFn));
                    const checkSha = ownMfFile ? ownMfFile.sha : (resolvedTargets[0]?.sha || '');
                    const checkCommitId = ownMfFile ? ownMfFile.lastCommitId : (resolvedTargets[0]?.expectedCommitId || '');
                    Gitee.assertWritePrecondition(checkTarget, {
                        requireConditional: true,
                        requireAtomicDelete: true,
                        ...(checkCommitId ? { expectedCommitId: checkCommitId } : {}),
                        ...(checkSha ? { sha: checkSha } : {}),
                    });
                }

                // 1e) 只读前置检查：正在打开的本地聊天在落盘待办与任何破坏性操作前跳过
                const rowInfo = (typeof getCleanerRows === 'function' ? getCleanerRows() : []).find((x) => x.fileName === fn);
                const isCloudOnly = rowInfo && rowInfo.where === 'cloud';
                if (!isCloudOnly && charName === (currentCharName() || '') && currentChatFileName() === fn) {
                    fail.push(fn);
                    failReasons.push({ name: fn, reason: '正在打开，先切换到别的聊天再删' });
                    continue;
                }

                // ═══ 2a) 首个持久化保护点（必须在本地删除与任何云端写/删之前落盘并回读核实！） ═══
                // 若保存未确认生效（包括宿主内部捕获 503 或推迟保存），立即回滚内存并中止，保持本地与云端双端零删除！
                // 严格区分阶段：未写入云端墓碑前的预删计划一律记为 stage='plan'（绝不与已取得墓碑保护的 stage='files' 混用）！
                const hasCloudRegWork = Boolean(registeredFiles.has(logicalFn) || registeredFiles.has(stem + '.manifest.json') || listReadErr);
                const hasCloudWork = Boolean(resolvedTargets.length || needsTombstone || prevPending || hasCloudRegWork);
                let createdFreshPrePending = false;
                if (needsTombstone && ownMfFile) {
                    const preTargets = [...resolvedTargets, { path: ownManifestPath, sha: ownMfFile.sha, requireConditional: true, ...(ownMfFile.lastCommitId ? { expectedCommitId: ownMfFile.lastCommitId } : {}) }];
                    await setPendingRecord(logicalFn, preTargets, activeMeta, 'plan', { rollbackOnFail: true });
                    if (!prevPending) createdFreshPrePending = true;
                } else if (resolvedTargets.length) {
                    await setPendingRecord(logicalFn, resolvedTargets, activeMeta, 'files', { rollbackOnFail: true });
                    if (!prevPending) createdFreshPrePending = true;
                } else if (!resolvedTargets.length && !needsTombstone && hasCloudRegWork && (!prevPending || prevPending.stage !== 'registry')) {
                    await setPendingRecord(logicalFn, [], activeMeta, 'registry', { rollbackOnFail: true });
                    if (!prevPending) createdFreshPrePending = true;
                }

                // ═══ 2b) 本地删除（全部云端归属预检、版本核实与首个待办持久化均确认通过后才执行） ═══
                if (!isCloudOnly) {
                    const __stillLocal = async () => {
                        try {
                            const rr = await fetch('/api/chats/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar || (charName + '.png'), ch_name: charName, file_name: stem }) });
                            const jj = await rr.json();
                            return Array.isArray(jj) && jj.length > 0;
                        } catch { return false; }
                    };
                    const cIdxQa = getContext().characters.findIndex((x) => x && x.name === charName);
                    if (cIdxQa >= 0 && typeof deleteCharacterChatByName === 'function') await deleteCharacterChatByName(cIdxQa, stem).catch(() => { });
                    if (await __stillLocal()) {
                        await fetch('/api/chats/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar || (charName + '.png'), chatfile: fn }) }).catch(() => { });
                    }
                    if (await __stillLocal()) {
                        if (createdFreshPrePending) await clearPendingRecord(logicalFn, { strict: false });
                        fail.push(fn);
                        failReasons.push({ name: fn, reason: '本地删除未生效（没找到这张卡的头像或文件）' });
                        continue;
                    }
                }

                // ═══ 3a) CAS 删除墓碑互斥 ═══
                // 若并发上传已抢先提交新清单，墓碑 CAS 立刻冲突中止，保持零文件删除；
                // 若墓碑 CAS 成功，立即再次持久化并回读核实带 tombstoneSha+deleteToken 的精确待删表，再删任何子文件！
                let tombstoneCommitted = false;
                if (needsTombstone && ownMfFile && parsedOwnForTombstone) {
                    const deleteToken = `${Date.now()}_${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
                    const tombstoneObj = {
                        v: 3,
                        deleting: true,
                        deleteToken,
                        originSha: ownMfFile.sha,
                        parts: parsedOwnForTombstone.parts,
                        total: 0,
                        metaFile: parsedOwnForTombstone.metaFile || '',
                        metaSha: parsedOwnForTombstone.metaSha || '',
                        mtime: new Date().toISOString(),
                    };
                    let tombstoneCommitId = '';
                    const tombstoneOpts = {
                        requireConditional: true,
                        requireAtomicDelete: true,
                        expectedCommitId: ownMfFile.lastCommitId,
                        sha: ownMfFile.sha,
                        onCommitId: (cid) => { tombstoneCommitId = String(cid || '').trim(); },
                    };
                    let tombstoneSha;
                    try {
                        tombstoneSha = await Gitee.putText(
                            ownManifestPath,
                            JSON.stringify(tombstoneObj, null, 2),
                            ownMfFile.sha,
                            'mark chat deleting ' + logicalFn,
                            tombstoneOpts,
                        );
                    } catch (tombErr) {
                        if (isDefinitelyUnappliedError(tombErr)) {
                            if (!prevPending || isPreTombstonePlan) await clearPendingRecord(logicalFn, { strict: false });
                            throw tombErr;
                        }
                        // 网络中断/超时/5xx 等提交结果不明：云端可能已接受删除标记而丢失响应！
                        // 严禁清掉已落盘的原版本 plan；保留版本约束并标 partial，重试时若发现新版将立即中止并提示换代！
                        partial = true;
                        if (!partialDeletedNames.includes(fn)) partialDeletedNames.push(fn);
                        const em = String((tombErr && tombErr.message) || tombErr || '提交删除标记时网络中断');
                        throw new SyncError(`提交云端删除标记结果未确认（可能已部分提交，已保留原删除计划供核对重试）：${em}`, {
                            category: (tombErr && tombErr.category) || 'network',
                            code: 'DELETE_TOMBSTONE_OUTCOME_UNCERTAIN',
                            path: ownManifestPath,
                            cause: tombErr,
                        });
                    }
                    // 若后端需要提交号（如 GitLab）且写墓碑未直接回传提交号，才执行严格回读核验：
                    // 必须核实仍是同一墓碑（deleting:true + deleteToken + sha）且带有效提交号；缺号、读错或已换代一律立即停止，绝不降级成无条件删除！
                    const needsCommitId = Boolean(ownMfFile.lastCommitId || (typeof Gitee.isGitlab === 'function' && Gitee.isGitlab()));
                    if (needsCommitId && !tombstoneCommitId) {
                        let tombHead;
                        try {
                            tombHead = await Gitee.getText(ownManifestPath);
                        } catch (rbErr) {
                            partial = true;
                            partialDeletedNames.push(fn);
                            await setPendingRecord(logicalFn, [
                                ...resolvedTargets,
                                { path: ownManifestPath, sha: tombstoneSha, requireConditional: true },
                            ], {
                                originSha: ownMfFile.sha,
                                tombstoneSha,
                                deleteToken,
                                legacySha: baseFile ? baseFile.sha : '',
                            }).catch(() => { });
                            throw new SyncError(`回读删除标记提交号失败，已停止删除（可重试续删）：${String((rbErr && rbErr.message) || rbErr)}`, {
                                category: 'network', path: ownManifestPath, cause: rbErr,
                            });
                        }
                        const parsedHeadTomb = tombHead ? parseDeletingChatManifest(base + logicalFn, tombHead) : null;
                        if (!tombHead || tombHead.sha !== tombstoneSha || !parsedHeadTomb || parsedHeadTomb.deleteToken !== deleteToken) {
                            await clearPendingRecord(logicalFn, { strict: false });
                            throw new SyncError(`云端聊天「${logicalFn}」在标记删除后已被另一台设备写入新版本，旧删除任务已停止（新版本已保留）`, {
                                category: 'conflict', code: 'DELETE_SUPERSEDED_BY_NEW_UPLOAD', path: ownManifestPath,
                            });
                        }
                        if (!tombHead.lastCommitId) {
                            partial = true;
                            partialDeletedNames.push(fn);
                            await setPendingRecord(logicalFn, [
                                ...resolvedTargets,
                                { path: ownManifestPath, sha: tombstoneSha, requireConditional: true },
                            ], {
                                originSha: ownMfFile.sha,
                                tombstoneSha,
                                deleteToken,
                                legacySha: baseFile ? baseFile.sha : '',
                            }).catch(() => { });
                            throw new SyncError(`GitLab 未返回删除标记的提交号（last_commit_id），禁止无条件删除，已停止：${logicalFn}`, {
                                category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path: ownManifestPath,
                            });
                        }
                        tombstoneCommitId = tombHead.lastCommitId;
                    }
                    resolvedTargets.push({
                        path: ownManifestPath,
                        sha: tombstoneSha,
                        requireConditional: true,
                        ...(tombstoneCommitId ? { expectedCommitId: tombstoneCommitId } : {}),
                    });
                    activeMeta = {
                        originSha: ownMfFile.sha,
                        tombstoneSha,
                        deleteToken,
                        legacySha: baseFile ? baseFile.sha : '',
                    };
                    tombstoneCommitted = true;
                }

                // ═══ 3b) 执行云端精确删除（回读核实落盘后再删，子文件先删、墓碑清单最后删） ═══
                const deletedPaths = new Set();
                const remaining = resolvedTargets.slice();
                if (remaining.length && ownMfFile && !ownTombstone && !tombstoneCommitted) {
                    throw new SyncError('安全断言拦截：云端仍为活清单且未取得删除墓碑保护，禁止直接删除任何文件', {
                        category: 'integrity', code: 'DELETE_WITHOUT_TOMBSTONE_FORBIDDEN', path: ownManifestPath,
                    });
                }
                if (remaining.length && tombstoneCommitted) {
                    try {
                        await setPendingRecord(logicalFn, remaining, activeMeta, 'files', { rollbackOnFail: true });
                    } catch (saveBeforeDelErr) {
                        partial = true;
                        partialDeletedNames.push(fn);
                        throw saveBeforeDelErr;
                    }
                }
                try {
                    while (remaining.length) {
                        const cur = remaining[0];
                        await Gitee.deleteFile(cur.path, cur.sha, 'delete chat ' + logicalFn, {
                            requireConditional: true,
                            ...(cur.expectedCommitId ? { expectedCommitId: cur.expectedCommitId } : {}),
                        });
                        deletedPaths.add(cur.path);
                        remaining.shift();
                        if (remaining.length) {
                            await setPendingRecord(logicalFn, remaining, activeMeta, 'files', { rollbackOnFail: true }).catch(() => { });
                        }
                    }
                } catch (delErr) {
                    const failedCur = remaining[0];
                    // 若在最后删墓碑清单时发生版本冲突（说明另一台设备已基于空状态提交了全新版本），清掉过期待办并中止，绝不破坏新版与登记！
                    if (failedCur && failedCur.path === ownManifestPath && activeMeta.tombstoneSha) {
                        const latestMf = await Gitee.getText(ownManifestPath).catch(() => null);
                        if (latestMf && latestMf.sha !== activeMeta.tombstoneSha) {
                            await clearPendingRecord(logicalFn, { strict: false });
                            throw new SyncError(`云端聊天「${logicalFn}」在删除收尾期间被另一台设备写入了新版本，旧删除任务已停止（新版本已保留）`, {
                                category: 'conflict', code: 'DELETE_SUPERSEDED_BY_NEW_UPLOAD', path: ownManifestPath, cause: delErr,
                            });
                        }
                    }
                    if (tombstoneCommitted || deletedPaths.size > 0 || prevPending || !isDefinitelyUnappliedError(delErr)) {
                        // 已有墓碑写入、部分文件删除或首次删除响应丢失（结果不明）：保留版本绑定的剩余精确 { path, sha } 待续删并标 partial，严禁盲清！
                        await setPendingRecord(logicalFn, remaining, activeMeta, 'files', { rollbackOnFail: true }).catch(() => { });
                        partial = true;
                        if (!partialDeletedNames.includes(fn)) partialDeletedNames.push(fn);
                        const em = String((delErr && delErr.message) || delErr || '云端删除中断');
                        throw new SyncError(`云端删除中断（已删 ${deletedPaths.size} 个文件，仍有 ${remaining.length} 个残留，请重试续删）：${em}`, {
                            category: (delErr && delErr.category) || 'network', path: failedCur?.path || ownManifestPath, cause: delErr,
                        });
                    }
                    await clearPendingRecord(logicalFn, { strict: false });
                    throw delErr;
                }
                // 物理文件已全部删除完毕：若有云端登记清理工作，必须先可靠保存 stage='registry' 待办并回读核实落盘，才允许进入第 5 步！
                // 若保存失败则回滚内存并安全中止，不发出登记写请求且报 partial（持久层仍保有删除前落盘的待办记录，重试绝不误删新版）。
                if (hasCloudWork) {
                    try {
                        await setPendingRecord(logicalFn, [], activeMeta, 'registry', { rollbackOnFail: true });
                    } catch (regSaveErr) {
                        partial = true;
                        partialDeletedNames.push(fn);
                        throw regSaveErr;
                    }
                }

                // ═══ 4) 清理本机同步记忆（按精确逻辑名与实际已删路径，不误伤邻名） ═══
                let changed = false;
                const sm = syncMapFor(charName);
                for (const k of Object.keys(sm)) {
                    const kn = String(k).split('/').pop() || '';
                    if (kn === logicalFn || kn === fn || deletedPaths.has(k)) { delete sm[k]; changed = true; }
                }
                for (const mapKey of ['lastCloudSha', 'lastLocalMTime', 'lastCloudMsgSha']) {
                    const bag = settings[mapKey];
                    if (!bag) continue;
                    for (const k of Object.keys(bag)) {
                        if (k === base + logicalFn || k === base + fn || k === ownManifestPath || deletedPaths.has(k)) {
                            delete bag[k];
                            changed = true;
                        }
                    }
                }
                if (changed) saveSettingsDebounced();
                __evictChatsDirOf(base + logicalFn);
                if (hasCloudWork) affectedItems.push({ fn, stem });
                ok.push(fn);
            } catch (e) { fail.push(fn); failReasons.push({ name: fn, reason: (e && e.message) || String(e) }); }
        }

        // ═══ 5) 更新云端登记表（复核删除后是否已被重建 + 条件 CAS 回写；遇重建保留新版登记并如实报错） ═══
        if (ok.length && affectedItems.length) {
            let stillToRemove = affectedItems.slice();
            try {
                for (let regTry = 0; regTry < 2 && stillToRemove.length; regTry++) {
                    const lc2 = await Gitee.getText(listPath); // 404 -> null（无登记表不算错）；503/断网抛错
                    if (!lc2) {
                        if (listReadErr) throw listReadErr;
                        for (const it of stillToRemove) await clearPendingRecord(it.stem + '.jsonl');
                        stillToRemove = [];
                        break;
                    }
                    let lo2;
                    try { lo2 = JSON.parse(lc2.content || '{}'); }
                    catch (parseErr) { throw new SyncError('云端聊天登记表损坏，无法移除已删条目', { category: 'integrity', path: listPath, cause: parseErr }); }
                    if (!lo2 || !Array.isArray(lo2.files)) {
                        throw new SyncError('云端聊天登记表格式无效，无法移除已删条目', { category: 'integrity', path: listPath });
                    }
                    const regNameSet = new Set(lo2.files.map((nm) => String(nm)));
                    // 逐条复核待从登记表剔除的聊天是否已被并发设备重建（清单或单文件重现即视为新版，保留其登记！）
                    const nextToRemove = [];
                    for (const item of stillToRemove) {
                        const listedNow = regNameSet.has(item.stem + '.jsonl') || regNameSet.has(item.stem + '.manifest.json');
                        if (!listedNow) {
                            await clearPendingRecord(item.stem + '.jsonl');
                            continue;
                        }
                        const mfNow = await Gitee.getText(base + item.stem + '.manifest.json');
                        const baseNow = mfNow ? null : await Gitee.getText(base + item.stem + '.jsonl');
                        if (mfNow || baseNow) {
                            await clearPendingRecord(item.stem + '.jsonl');
                            const idxOk = ok.indexOf(item.fn);
                            if (idxOk >= 0) ok.splice(idxOk, 1);
                            fail.push(item.fn);
                            failReasons.push({ name: item.fn, reason: `云端聊天「${item.fn}」在删除后已被另一台设备重新创建，已保留新版内容与登记` });
                        } else {
                            nextToRemove.push(item);
                        }
                    }
                    stillToRemove = nextToRemove;
                    if (!stillToRemove.length) break;
                    const hitSet = new Set();
                    for (const item of stillToRemove) {
                        hitSet.add(item.stem + '.jsonl');
                        hitSet.add(item.stem + '.manifest.json');
                    }
                    const before = lo2.files.length;
                    lo2.files = lo2.files.filter((nm) => !hitSet.has(String(nm)));
                    if (lo2.files.length !== before) {
                        let wroteList = false;
                        try {
                            await Gitee.putText(listPath, JSON.stringify(lo2, null, 2), lc2.sha, 'update chat list after clean', {
                                requireConditional: true,
                                ...(lc2.lastCommitId ? { expectedCommitId: lc2.lastCommitId } : {}),
                                sha: lc2.sha,
                            });
                            wroteList = true;
                            console.log('[chat-sync] chat-list 已剔除', before - lo2.files.length, '条');
                        } catch (putErr) {
                            const isConflict = (putErr && putErr.category === 'conflict') || /conflict|409/i.test(String((putErr && putErr.message) || putErr));
                            if (isConflict && regTry === 0) continue; // 写回期间登记表被并发更新 → 重读登记表并重新逐条复核是否重建！
                            throw putErr;
                        }
                        if (wroteList) {
                            // ═══ 写后复核 + 条件合并补回：彻底关闭“复核文件后至登记写回前，写方同名重建并跳过登记更新”窗口 ═══
                            const recreatedAfterWrite = [];
                            const cleanAfterWrite = [];
                            try {
                                for (const item of stillToRemove) {
                                    const mfAfter = await Gitee.getText(base + item.stem + '.manifest.json');
                                    const mfAfterTomb = mfAfter ? parseDeletingChatManifest(base + item.stem + '.jsonl', mfAfter) : null;
                                    const baseAfter = mfAfter ? null : await Gitee.getText(base + item.stem + '.jsonl');
                                    if ((mfAfter && !mfAfterTomb) || baseAfter) {
                                        recreatedAfterWrite.push(item);
                                    } else {
                                        cleanAfterWrite.push(item);
                                    }
                                }
                            } catch (postCheckErr) {
                                // 写后复核本身遇网络失败：记入待核验恢复名单并立即落盘，下次重试若发现同名新版在云端会优先补回登记而不误删
                                await setPendingListRestores([...getPendingListRestores(), ...stillToRemove.map((it) => it.stem + '.jsonl')]).catch(() => { });
                                throw postCheckErr;
                            }
                            for (const item of cleanAfterWrite) {
                                await clearPendingRecord(item.stem + '.jsonl');
                                stillToRemove = stillToRemove.filter((x) => x !== item);
                            }
                            if (recreatedAfterWrite.length) {
                                const restoreNames = recreatedAfterWrite.map((it) => it.stem + '.jsonl');
                                try {
                                    await mergeCloudChatList(charName, restoreNames);
                                    for (const it of recreatedAfterWrite) {
                                        await clearPendingRecord(it.stem + '.jsonl');
                                        stillToRemove = stillToRemove.filter((x) => x !== it);
                                        const idxOk = ok.indexOf(it.fn);
                                        if (idxOk >= 0) ok.splice(idxOk, 1);
                                        fail.push(it.fn);
                                        failReasons.push({ name: it.fn, reason: `云端聊天「${it.fn}」在清理登记期间被另一台设备重建，已自动补回登记并保留新版内容` });
                                    }
                                } catch (compErr) {
                                    // 补偿合并失败：立即落盘待恢复名单、标 partial，绝不误报成功！
                                    await setPendingListRestores([...getPendingListRestores(), ...restoreNames]).catch(() => { });
                                    partial = true;
                                    const em = String((compErr && compErr.message) || compErr || '补回登记失败');
                                    for (const it of recreatedAfterWrite) {
                                        stillToRemove = stillToRemove.filter((x) => x !== it);
                                        const idxOk = ok.indexOf(it.fn);
                                        if (idxOk >= 0) ok.splice(idxOk, 1);
                                        if (!partialDeletedNames.includes(it.fn)) partialDeletedNames.push(it.fn);
                                        fail.push(it.fn);
                                        failReasons.push({ name: it.fn, reason: `云端聊天「${it.fn}」已被另一台设备重建，自动补回登记失败（已记入待恢复队列，重试即可补回）：${em}` });
                                    }
                                }
                            }
                            stillToRemove = [];
                            break;
                        }
                    } else {
                        for (const it of stillToRemove) await clearPendingRecord(it.stem + '.jsonl');
                        stillToRemove = [];
                        console.log('[chat-sync] chat-list 无变更', before, '条');
                        break;
                    }
                }
            } catch (e) {
                console.warn('[chat-sync] 清单重传失败', e);
                partial = true;
                for (const item of stillToRemove) {
                    const idxOk = ok.indexOf(item.fn);
                    if (idxOk >= 0) ok.splice(idxOk, 1);
                    if (!partialDeletedNames.includes(item.fn)) partialDeletedNames.push(item.fn);
                    fail.push(item.fn);
                    failReasons.push({ name: item.fn, reason: `云端聊天文件已删，但登记表更新失败（可重试）：${String((e && e.message) || e || '登记表更新失败')}` });
                }
            }
        }
        saveSettingsDebounced();
        hideBusy(); // 0.12.133 结束进度
        return {
            ok: ok.length,
            fail: fail.length,
            okNames: ok,
            failReasons,
            ...(partial ? { partial: true, partialDeletedNames } : {}),
        };
    }

    return {
        listCleanerRows,
        getCleanerPreviewFull,
        deleteChatsBothSides,
        humanBytes,
        parseSizeStr,
        fmtPrevText,
        previewAfterContent,
    };
}
