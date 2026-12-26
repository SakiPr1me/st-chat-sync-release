// 独立「全局世界书」选择同步适配器（零 DOM 依赖）
// 云端命名空间：worldbooks/<书名>.json （与绑卡世界书 sync/<角色>/world.json 分开）
// 绑定卡的世界书 = 任一角色卡 data.extensions.world 引用过的 → 跳过，由角色包管理。

import { gitBlobSha, jsonStableString } from '../shared/codec.js?b=0.15.4';
import { recordDiag } from '../shared/errors.js?b=0.15.4';
import { runBoundedGitHubBatchUpload } from '../transport/github-batch.js?b=0.15.4';

export function skipLocalWorldbook(fail, failReasons, name, reason) {
    fail.push(name);
    failReasons.push({ name, reason });
}

export function textToFile(text, fileName, mime = 'application/json') {
    return new File([text], fileName, { type: mime });
}

export function createWorldbookAdapter(deps) {
    const {
        getContext,
        getWorldNames,
        deleteWorldInfo,
        readHostWorld,
        listHostWorldIds,
        validateNativeWorldbookText,
        worldContentMatchesExpected,
        importHostWorldAtomic,
        resolveCfgImportConflict,
        uniqueCfgName,
        caseFileKey,
        Gitee,
        settings,
        saveSettingsDebounced,
        tryBusy,
        releaseBusy,
        showBusy,
        hideBusy,
        notify,
        shortList,
    } = deps;

    const toast = (level, msg) => {
        try { if (typeof notify === 'function') notify(level, msg); } catch { }
    };

    // 一个世界书是否被任一角色卡绑定（绑定→归角色包管，不作独立全局书）
    function isWorldbookBound(name) {
        try {
            const chars = (getContext() && getContext().characters) || [];
            return chars.some((c) => c && c.data && c.data.extensions && String(c.data.extensions.world || '') === String(name));
        } catch {
            return false;
        }
    }

    // 本地「全局(非绑定)」世界书名列表
    function listGlobalWorldbookNames() {
        const names = typeof getWorldNames === 'function' ? getWorldNames() : [];
        if (!Array.isArray(names)) return [];
        return names.filter((n) => n && !isWorldbookBound(n));
    }

    // 云端「全局世界书」文件名列表（worldbooks/ 下的 *.json）
    async function listCloudWorldbooks() {
        try {
            const entries = await Gitee.listEntries('worldbooks');
            return entries.filter((e) => e.type === 'file' && e.name.endsWith('.json')).map((e) => e.name.replace(/\.json$/, ''));
        } catch (e) {
            recordDiag('worldbook.listCloud', '读取云端全局世界书目录失败', e);
            return [];
        }
    }

    // 上传选中本地全局世界书（增量：本地===云端则跳过；GitHub 批量原子提交启用时按有界批次合并提交）
    async function pushSelectedWorldbooks(names) {
        if (!Array.isArray(names) || !names.length) { toast('warning', '未选择要上传的世界书'); return null; }
        const __lockTok = tryBusy('op_2405');
        if (!__lockTok) { toast('warning', '已有同步在进行中，本次跳过，稍后再试'); return null; }
        try {
            const ok = [], skipped = [], fail = []; const failReasons = [];
            showBusy(0, names.length, '上传全局世界书');
            const pushOneSingle = async (name) => {
                try {
                    const wRead = await readHostWorld(name, { syncCache: true });
                    if (wRead.status === 'missing') { skipLocalWorldbook(fail, failReasons, name, '本地无该世界书'); return; }
                    if (wRead.status !== 'ok') { skipLocalWorldbook(fail, failReasons, name, `无法确认本地世界书（${wRead.reason}）`); return; }
                    const wc = wRead.text;
                    const p = `worldbooks/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    if (cloud && String(wc) === String(cloud.content)) {
                        settings.lastCloudSha[p] = cloud.sha;
                        skipped.push(name);
                        return;
                    }
                    const writtenSha = await Gitee.putText(p, wc, cloud?.sha, `sync worldbook ${name}`);
                    settings.lastCloudSha[p] = (typeof writtenSha === 'string' && writtenSha)
                        ? writtenSha
                        : await gitBlobSha(new TextEncoder().encode(String(wc)));
                    ok.push(name);
                } catch (e) {
                    recordDiag('worldbook.push', '上传全局世界书失败', e);
                    fail.push(name);
                    failReasons.push({ name, reason: (e && e.message) || String(e) });
                }
            };

            const canBatch = Boolean(
                typeof Gitee.isBatchCommitEnabled === 'function'
                && Gitee.isBatchCommitEnabled()
                && typeof Gitee.captureBatchBase === 'function'
                && typeof Gitee.commitBatch === 'function'
            );
            if (canBatch) {
                const preparedItems = [];
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    try {
                        const wRead = await readHostWorld(name, { syncCache: true });
                        if (wRead.status === 'missing') { skipLocalWorldbook(fail, failReasons, name, '本地无该世界书'); continue; }
                        if (wRead.status !== 'ok') { skipLocalWorldbook(fail, failReasons, name, `无法确认本地世界书（${wRead.reason}）`); continue; }
                        const wc = String(wRead.text);
                        const localBlobSha = (await gitBlobSha(new TextEncoder().encode(wc))).toLowerCase();
                        preparedItems.push({
                            name,
                            label: name,
                            path: `worldbooks/${name}.json`,
                            text: wc,
                            localBlobSha,
                        });
                    } catch (e) {
                        recordDiag('worldbook.push', '读取本地全局世界书失败', e);
                        fail.push(name);
                        failReasons.push({ name, reason: (e && e.message) || String(e) });
                    }
                }
                if (preparedItems.length) {
                    await runBoundedGitHubBatchUpload({
                        transport: Gitee,
                        items: preparedItems,
                        batchMessage: (batch) => `sync ${batch.length} worldbook(s)`,
                        onProgress: (done, total, label) => showBusy(done, total, `上传全局世界书 ${label}`, label),
                        checkItemAtBase: async (item, base, meta) => {
                            if (meta.exists && meta.sha && meta.sha.toLowerCase() === item.localBlobSha) {
                                return { action: 'skip', cloudSha: meta.sha };
                            }
                            if (meta.exists) {
                                const cloud = await Gitee.readTextAtBase(base, item.path, meta);
                                if (cloud && String(item.text) === String(cloud.content)) {
                                    return { action: 'skip', cloudSha: cloud.sha };
                                }
                                return { action: 'upload', text: item.text, expectedSha: meta.sha };
                            }
                            return { action: 'upload', text: item.text, expectedSha: null };
                        },
                        onItemCommitted: (item, sha) => {
                            settings.lastCloudSha[item.path] = (typeof sha === 'string' && sha) ? sha : item.localBlobSha;
                            ok.push(item.name);
                        },
                        onItemSkipped: (item, cloudSha) => {
                            if (cloudSha) settings.lastCloudSha[item.path] = cloudSha;
                            skipped.push(item.name);
                        },
                        onItemFailed: (item, reason) => {
                            fail.push(item.name);
                            failReasons.push({ name: item.name, reason });
                        },
                        onItemFallbackSingle: async (item) => {
                            await pushOneSingle(item.name);
                        },
                    });
                }
            } else {
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    showBusy(i + 1, names.length, `上传全局世界书 ${name}`, name);
                    await pushOneSingle(name);
                }
            }
            saveSettingsDebounced();
            hideBusy();
            const sum = `上传选中世界书：成功 ${ok.length} / 共 ${names.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${shortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`;
            toast('info', sum);
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { releaseBusy(__lockTok); }
    }

    // 导入选中云端全局世界书（增量：本地===云端则跳过；与角色卡世界书共用无预删原子导入与最终正文确认！）
    async function importSelectedWorldbooks(names) {
        if (!Array.isArray(names) || !names.length) { toast('warning', '未选择要导入的世界书'); return null; }
        const __lockTok = tryBusy('op_2440');
        if (!__lockTok) { toast('warning', '已有同步在进行中，本次跳过，稍后再试'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            const batchMode = { applyAll: false, decision: null };
            showBusy(0, names.length, '导入全局世界书');
            for (let i = 0; i < names.length; i++) {
                const name = names[i];
                showBusy(i + 1, names.length, `导入全局世界书 ${name}`, name);
                try {
                    const p = `worldbooks/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    if (!cloud) { fail.push(name); failReasons.push({ name, reason: '云端无该世界书' }); continue; }
                    // 写前先校验云端原生世界书结构：不合格立即零写零删中止，不弹冲突框也不推进基线！
                    const cloudValid = validateNativeWorldbookText(cloud.content);
                    if (!cloudValid.ok) {
                        fail.push(name); failReasons.push({ name, reason: `云端世界书格式不合格（${cloudValid.reason}）` }); continue;
                    }
                    const localRead = await readHostWorld(name, { syncCache: true });
                    const isCaseVariant = localRead.status === 'unconfirmed' && localRead.reason === 'case_variant_conflict';
                    if (localRead.status === 'unconfirmed' && !isCaseVariant) {
                        fail.push(name); failReasons.push({ name, reason: `无法确认本地世界书状态（${localRead.reason}）` }); continue;
                    }
                    const hasLocal = localRead.status === 'ok';
                    let importName = name;
                    let isCopy = false;
                    if (hasLocal && worldContentMatchesExpected(localRead.data, cloud.content)) {
                        skipped.push(name); settings.lastCloudSha[p] = cloud.sha; continue;
                    }
                    if (hasLocal || isCaseVariant) {
                        const conflictLabel = isCaseVariant
                            ? `${name}（本机已有大小写变体：${(localRead.caseVariants || []).join(' / ')}）`
                            : name;
                        const decision = await resolveCfgImportConflict('全局世界书', conflictLabel, batchMode);
                        if (decision === 'cancel') { skippedManual.push(name); continue; }
                        if (decision === 'copy') {
                            const listRes = await listHostWorldIds();
                            if (listRes.state !== 'ok') {
                                fail.push(name); failReasons.push({ name, reason: `无法确认本地已有世界书列表（${listRes.reason}），已停止另存以防覆盖` }); continue;
                            }
                            const wNames = typeof getWorldNames === 'function' ? getWorldNames() : [];
                            const occupied = new Set([name, ...(Array.isArray(wNames) ? wNames : []), ...listRes.ids].map(caseFileKey));
                            importName = uniqueCfgName(name, (cand) => occupied.has(caseFileKey(cand)));
                            isCopy = true;
                        } else if (isCaseVariant) {
                            fail.push(name); failReasons.push({ name, reason: `本机存在大小写变体「${(localRead.caseVariants || []).join(' / ')}」，请先统一文件名或选择另存副本` }); continue;
                        }
                    }
                    const impRes = await importHostWorldAtomic(importName, cloud.content, {
                        ...(isCopy
                            ? { requireAbsent: true }
                            : (hasLocal ? { preRead: localRead, expectedLocalData: localRead.data } : { preRead: localRead })),
                    });
                    if (!impRes.ok) {
                        fail.push(name); failReasons.push({ name, reason: impRes.error || impRes.reason || '导入核验失败' }); continue;
                    }
                    if (importName === name) {
                        settings.lastCloudSha[p] = cloud.sha;
                    }
                    ok.push(importName === name ? name : `${name}→另存「${importName}」`);
                } catch (e) {
                    recordDiag('worldbook.import', '导入全局世界书失败', e);
                    fail.push(name);
                    failReasons.push({ name, reason: (e && e.message) || String(e) });
                }
            }
            saveSettingsDebounced();
            hideBusy();
            const sum = `导入选中世界书：成功 ${ok.length} / 共 ${names.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${skippedManual.length ? `，手动跳过 ${skippedManual.length}（${shortList(skippedManual)}）` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${shortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`;
            toast('info', sum);
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, skippedManual: skippedManual.length, failReasons };
        } finally { releaseBusy(__lockTok); }
    }

    // 删除选中世界书（本地/云端分开，mode='local'删本地 deleteWorldInfo，'cloud'删云端 Gitee）
    async function deleteSelectedWorldbooks(names, mode) {
        mode = mode || 'local';
        if (!Array.isArray(names) || !names.length) return null;
        const ok = [], fail = []; const failReasons = [];
        try { showBusy(0, names.length, mode === 'cloud' ? '正在删除云端世界书' : '正在删除本地世界书'); } catch { }
        try {
            for (let i = 0; i < names.length; i++) {
                const name = names[i];
                try { showBusy(i + 1, names.length, `正在删除世界书「${name}」`, name); } catch { }
                try {
                    if (mode === 'cloud') {
                        const p = `worldbooks/${name}.json`;
                        const cloud = await Gitee.getText(p);
                        if (!cloud) { fail.push(name); failReasons.push({ name, reason: '云端无该世界书' }); continue; }
                        await Gitee.deleteFile(p, cloud.sha, `delete worldbook ${name}`);
                        if (settings.lastCloudSha && settings.lastCloudSha[p] !== undefined) delete settings.lastCloudSha[p];
                    } else {
                        const wNames = typeof getWorldNames === 'function' ? getWorldNames() : [];
                        const existed = Array.isArray(wNames) && wNames.includes(name);
                        await deleteWorldInfo(name);
                        if (!existed) { fail.push(name); failReasons.push({ name, reason: '本地无该世界书' }); continue; }
                    }
                    ok.push(name);
                } catch (e) {
                    recordDiag('worldbook.delete', `删除世界书失败(${mode})`, e);
                    fail.push(name);
                    failReasons.push({ name, reason: (e && e.message) || String(e) });
                }
            }
            saveSettingsDebounced();
            hideBusy();
            return { ok: ok.length, fail: fail.length, failReasons };
        } finally { hideBusy(); }
    }

    // 双端删除全局世界书：先本地后云端；仅一端存在→删存在端，另一端跳过(不计失败)；单名失败不中断。
    async function deleteBothSidesWorldbooks(names) {
        const ok = [], skipLocal = [], skipCloud = [], fail = [];
        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            try { showBusy(i + 1, names.length, `正在删除双端世界书「${name}」`, name); } catch { }
            try {
                const wNames = typeof getWorldNames === 'function' ? getWorldNames() : [];
                const existed = Array.isArray(wNames) && wNames.includes(name);
                if (existed) {
                    await deleteWorldInfo(name);
                } else {
                    skipLocal.push(name);
                }
                const p = `worldbooks/${name}.json`;
                const cloud = await Gitee.getText(p);
                if (cloud) {
                    await Gitee.deleteFile(p, cloud.sha, `delete worldbook ${name}`);
                    if (settings.lastCloudSha && settings.lastCloudSha[p] !== undefined) delete settings.lastCloudSha[p];
                } else {
                    skipCloud.push(name);
                }
                ok.push(name);
            } catch (e) {
                recordDiag('worldbook.deleteBoth', '双端删除世界书失败', e);
                fail.push({ name, reason: (e && e.message) || String(e) });
            }
        }
        saveSettingsDebounced();
        hideBusy();
        return { ok: ok.length, skipLocal, skipCloud, fail };
    }

    return {
        isWorldbookBound,
        listGlobalWorldbookNames,
        listCloudWorldbooks,
        pushSelectedWorldbooks,
        skipLocalWorldbook,
        importSelectedWorldbooks,
        deleteSelectedWorldbooks,
        deleteBothSidesWorldbooks,
    };
}

// 文件身份大小写归一化键（用于检测 Windows/macOS 大小写不敏感文件系统上的同名变体；严禁剥离重音符号以免把 café 与 cafe 误合并！）
export function __csCaseFileKey(s) {
    return String(s || '').toLowerCase();
}

// 统一原生世界书结构校验（上传、导入写前、回读核验共用唯一标准）：
// - 根对象必须为纯对象、entries 必须为纯对象；
// - entries 内逐条成员必须为非 null 的非数组对象（拦截 null / [] / boolean / string 等 ST /import 会盲写落盘但 world-info.js 会崩溃的坏条目）；
// - 允许合法空书 { entries: {} }、未知扩展字段（extensions 等）与旧版兼容字段。
export function __csValidateNativeWorldbookData(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return { ok: false, data: null, reason: 'invalid_root' };
    }
    if (!obj.entries || typeof obj.entries !== 'object' || Array.isArray(obj.entries)) {
        return { ok: false, data: null, reason: 'invalid_entries' };
    }
    for (const [entryKey, entryVal] of Object.entries(obj.entries)) {
        if (!entryVal || typeof entryVal !== 'object' || Array.isArray(entryVal)) {
            return { ok: false, data: null, reason: `invalid_entry_${entryKey}` };
        }
    }
    return { ok: true, data: obj, reason: '' };
}

export function __csValidateNativeWorldbookText(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
        return { ok: false, data: null, reason: 'cloud_empty_text' };
    }
    let obj;
    try {
        obj = JSON.parse(rawText);
    } catch {
        return { ok: false, data: null, reason: 'cloud_invalid_json' };
    }
    const v = __csValidateNativeWorldbookData(obj);
    if (!v.ok) {
        return { ok: false, data: null, reason: `cloud_${v.reason}` };
    }
    return { ok: true, data: obj, reason: '' };
}

// 完整持久化语义比对（键顺序无关，覆盖 entries、extensions 及所有顶层持久化字段；绝不只比对 entries 而漏掉 extensions！）
export function __csWorldContentMatchesExpected(actualObj, expectedStr) {
    if (!__csValidateNativeWorldbookData(actualObj).ok) return false;
    const valid = __csValidateNativeWorldbookText(String(expectedStr || ''));
    if (!valid.ok) return false;
    return jsonStableString(actualObj) === jsonStableString(valid.data);
}

// 宿主世界书原子 I/O 原语（供全局世界书适配器与角色卡绑定世界书共用；支持直接注入 fetchImpl 以便单测）
export function createHostWorldbookIO(deps) {
    const {
        wiCompat: __wiCompat,
        getWorldNames,
        getRequestHeaders,
        fetchImpl,
    } = deps;

    const fetch = typeof fetchImpl === 'function' ? fetchImpl : ((...args) => globalThis.fetch(...args));
    const world_names = typeof getWorldNames === 'function' ? getWorldNames() : [];

    // 同步刷新 ST/TT 前端 worldInfoCache（避免 importWorldInfo 或磁盘恢复后页面缓存滞留旧书，下次上传把旧内容覆写到云端）
    function __csSyncWorldInfoCache(name, dataObj) {
        if (!name) return;
        try {
            const cache = __wiCompat && __wiCompat.worldInfoCache;
            if (!cache || typeof cache.set !== 'function') return;
            if (dataObj && typeof dataObj === 'object' && !Array.isArray(dataObj)) {
                cache.set(name, structuredClone(dataObj));
            } else if (typeof cache.delete === 'function') {
                cache.delete(name);
            }
        } catch { }
    }

    // 严格读取宿主 /api/worldinfo/list 文件标识列表（ST 真实契约返回 { file_id, name, extensions }）：
    // - 每一项必须为非空字符串，或含非空字符串 file_id 的纯对象；
    // - 列表中出现任何缺失/非字符串 file_id 的异常条目（如 { file_id: null, name: 'book' }）一律立即判 unconfirmed，绝不静默丢弃后误判“不存在”，也绝不按显示名猜测！
    // - 非 2xx、断网、非法 JSON 或非数组响应一律返回 { state: 'unconfirmed' }。
    async function __csListHostWorldIds() {
        try {
            const r = await fetch('/api/worldinfo/list', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({}),
                cache: 'no-store',
            });
            if (!r || !r.ok) {
                return { state: 'unconfirmed', ids: [], reason: `list_http_${r ? r.status : 0}` };
            }
            let arr;
            try {
                arr = await r.json();
            } catch {
                return { state: 'unconfirmed', ids: [], reason: 'list_invalid_json' };
            }
            if (!Array.isArray(arr)) {
                return { state: 'unconfirmed', ids: [], reason: 'list_invalid_shape' };
            }
            const ids = [];
            for (const item of arr) {
                if (typeof item === 'string') {
                    if (!item.trim()) return { state: 'unconfirmed', ids: [], reason: 'list_invalid_item' };
                    ids.push(item);
                } else if (item && typeof item === 'object' && !Array.isArray(item)
                    && typeof item.file_id === 'string' && item.file_id.trim()) {
                    ids.push(item.file_id);
                } else {
                    return { state: 'unconfirmed', ids: [], reason: 'list_invalid_item' };
                }
            }
            return { state: 'ok', ids };
        } catch (e) {
            return { state: 'unconfirmed', ids: [], reason: `list_network_${(e && e.message) || 'error'}` };
        }
    }

    // 按文件身份核对 /api/worldinfo/list：
    // - exists：精确 file_id 命中；
    // - case_variant：精确名未命中，但存在仅大小写不同的 file_id（如 Windows 上 CaseBook.json vs casebook.json），须消除歧义或停止，绝不按 missing 绕过冲突保护；
    // - missing：精确与大小写变体均未命中（绝不按显示名 name 匹配，也不合并不同重音文件）；
    // - unconfirmed：列表不可用。
    async function __csCheckHostWorldExistsInList(targetName) {
        if (!targetName) return { state: 'missing', reason: 'empty_name' };
        const listRes = await __csListHostWorldIds();
        if (listRes.state !== 'ok') return { state: 'unconfirmed', reason: listRes.reason };
        if (listRes.ids.includes(targetName)) return { state: 'exists', matchedId: targetName };
        const lowerTarget = __csCaseFileKey(targetName);
        const variants = listRes.ids.filter((id) => id !== targetName && __csCaseFileKey(id) === lowerTarget);
        if (variants.length) return { state: 'case_variant', variants };
        return { state: 'missing' };
    }

    // 单次直读 /api/worldinfo/get 并严格校验 JSON 与结构（永不回退 loadWorldInfo 旧缓存）
    async function __csFetchHostWorldOnce(name) {
        let r;
        try {
            r = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ name }),
                cache: 'no-store',
            });
        } catch (e) {
            return { ok: false, reason: `get_network_${(e && e.message) || 'error'}` };
        }
        if (!r || !r.ok) {
            return { ok: false, reason: `get_http_${r ? r.status : 0}`, httpStatus: r ? r.status : 0 };
        }
        let fresh;
        try {
            fresh = await r.json();
        } catch {
            return { ok: false, reason: 'get_invalid_json' };
        }
        const v = __csValidateNativeWorldbookData(fresh);
        if (!v.ok) {
            return { ok: false, reason: `get_${v.reason}` };
        }
        return { ok: true, data: fresh, hasEntries: Object.keys(fresh.entries).length > 0 };
    }

    // 统一宿主世界书三态直读与文件身份核验原语（上传、导入核验、缓存刷新、状态徽章共用唯一入口）：
    // 返回三态：
    // - { status: 'ok', data, text, isEmpty }：已确认真实落盘的世界书；
    //   · 非空 entries：单次 GET 即确认（ST 占位空壳始终为 { entries: {} }）；
    //   · 疑似空书 { entries: {} }：执行 GET₁ → LIST₁ → GET₂ → LIST₂ 三明治夹核：
    //     - 精确 file_id 未命中但命中大小写变体（如 CaseBook vs casebook）→ 返回 { status: 'unconfirmed', reason: 'case_variant_conflict', caseVariants }，绝不误判 missing 绕过冲突保护！
    //     - 拦截 GET₁ 缺文件占位与 LIST₁ 之间并发重建（GET₂ 读到新正文/变化即中止本次确认，绝不把旧占位当空书上传或写进缓存！）；
    //     - 拦截 LIST₁ 与 GET₂ 之间文件消失（LIST₂ 确认缺项即判 missing 并清缓存）；
    //     - 任一步复读或列表异常即判 unconfirmed，绝不推进基线、绝不写假空缓存；
    //     - 仅当 GET₁ === GET₂（稳定空书）且 LIST₁/LIST₂ 均按精确 file_id 实证存在时才返回 ok(isEmpty:true)！
    // - { status: 'missing', reason }：已确认磁盘无该文件（同步清理前端旧缓存）；
    // - { status: 'unconfirmed', reason, caseVariants? }：HTTP 非 2xx / 断网 / 截断 JSON / 结构不符 / 列表不可用 / 大小写变体歧义 / 核验期间正文变化。
    async function __csReadHostWorld(name, opts = {}) {
        const syncCache = opts.syncCache !== false;
        if (!name) return { status: 'missing', reason: 'empty_name' };
        // ★0.15.2：先查 /api/worldinfo/list 确认精确 file_id 是否在盘：
        // - 明确 missing 时直接返回 missing 并清缓存（不发 /api/worldinfo/get，避免 TT 对不存在的外置世界书弹红框「World info file doesn't exist」）；
        // - 命中大小写变体直接按 case_variant_conflict 拦截，绝不误读同名异大小写文件；
        // - 列表不可用（unconfirmed）时回落一次 GET₁：若读到非空合法书仍判 ok，读到空壳则继续保守判 unconfirmed（绝不误传占位空壳）。
        const l0 = await __csCheckHostWorldExistsInList(name);
        if (l0.state === 'missing') {
            if (syncCache) __csSyncWorldInfoCache(name, null);
            return { status: 'missing', reason: 'not_in_host_list' };
        }
        if (l0.state === 'case_variant') {
            return { status: 'unconfirmed', reason: 'case_variant_conflict', caseVariants: l0.variants };
        }
        const g1 = await __csFetchHostWorldOnce(name);
        if (!g1.ok) {
            return { status: 'unconfirmed', reason: g1.reason, ...(g1.httpStatus !== undefined ? { httpStatus: g1.httpStatus } : {}) };
        }
        if (g1.hasEntries) {
            if (syncCache) __csSyncWorldInfoCache(name, g1.data);
            return { status: 'ok', data: g1.data, text: JSON.stringify(g1.data), isEmpty: false };
        }
        if (l0.state !== 'exists') {
            return { status: 'unconfirmed', reason: l0.reason };
        }
        // 疑似 ST allowDummy=true 占位空壳或合法空书 ⇒ 执行 LIST₁ → GET₂ → LIST₂ 夹核，杜绝把占位空壳与后建文件或大小写变体混为一谈！
        const l1 = await __csCheckHostWorldExistsInList(name);
        if (l1.state === 'missing') {
            if (syncCache) __csSyncWorldInfoCache(name, null);
            return { status: 'missing', reason: 'not_in_host_list' };
        }
        if (l1.state === 'case_variant') {
            return { status: 'unconfirmed', reason: 'case_variant_conflict', caseVariants: l1.variants, observedData: g1.data };
        }
        if (l1.state !== 'exists') {
            return { status: 'unconfirmed', reason: l1.reason };
        }
        const g2 = await __csFetchHostWorldOnce(name);
        if (!g2.ok) {
            return { status: 'unconfirmed', reason: `recheck_${g2.reason}` };
        }
        if (g2.hasEntries || jsonStableString(g2.data) !== jsonStableString(g1.data)) {
            if (syncCache && g2.hasEntries) __csSyncWorldInfoCache(name, g2.data);
            return { status: 'unconfirmed', reason: 'changed_during_verify', observedData: g2.hasEntries ? g2.data : null };
        }
        const l2 = await __csCheckHostWorldExistsInList(name);
        if (l2.state === 'missing') {
            if (syncCache) __csSyncWorldInfoCache(name, null);
            return { status: 'missing', reason: 'vanished_during_verify' };
        }
        if (l2.state === 'case_variant') {
            return { status: 'unconfirmed', reason: 'case_variant_conflict', caseVariants: l2.variants, observedData: g2.data };
        }
        if (l2.state !== 'exists') {
            return { status: 'unconfirmed', reason: `recheck_${l2.reason}` };
        }
        if (syncCache) __csSyncWorldInfoCache(name, g2.data);
        return { status: 'ok', data: g2.data, text: JSON.stringify(g2.data), isEmpty: true };
    }

    // 刷新宿主世界书名称列表、前端缓存与编辑器下拉（写入确认后最佳努力刷新，绝不触发删除副作用）
    async function __csRefreshHostWorldUI(targetName, confirmedData) {
        __csSyncWorldInfoCache(targetName, confirmedData);
        try {
            if (__wiCompat && typeof __wiCompat.updateWorldInfoList === 'function') {
                await __wiCompat.updateWorldInfoList();
            }
        } catch { }
        try {
            if (Array.isArray(world_names) && targetName && !world_names.includes(targetName)) {
                world_names.push(targetName);
            }
        } catch { }
        try {
            if (typeof $ === 'function' && Array.isArray(world_names)) {
                const newIdx = world_names.indexOf(targetName);
                const sel = $('#world_editor_select');
                if (newIdx >= 0 && sel && typeof sel.val === 'function' && String(sel.val()) === String(newIdx)) {
                    sel.trigger('change');
                }
            }
        } catch { }
    }

    // 角色卡与全局世界书共用的「写前校验 + 无删除副作用直写 /api/worldinfo/import + 完整持久化回读核验」原语：
    // - 不再调用 ST 前端 importWorldInfo()（彻底绕开其异步 checkOverwriteExistingData → 未 await 的 deleteWorldInfo 隐式/延迟删除路径，也不再临时修改共享 world_names 数组！）；
    // - 写入前先通过 __csValidateNativeWorldbookText 严格校验云端文本为合格原生世界书（拒绝 entries 为 null/数组/字符串/损坏 JSON），不合格一律零写零删；
    // - 写入前核对本机状态：preRead 为 unconfirmed（含大小写变体歧义）或另存目标已存在（requireAbsent）时立即零写零删中止；
    // - 直调宿主原子落盘端点 POST /api/worldinfo/import（ST/TT 后端均走 writeFileAtomicSync，无任何删除副作用）；
    //   · 显式 HTTP 4xx/5xx 拒绝：绝不误报成功，仅回读刷新真实缓存；
    //   · 网络异常/回执丢失（writeStatus===0）：通过回读核验最终落盘内容是否已实际生效；
    // - 回读核验使用完整持久化语义比对（含 entries 与 extensions 等全部字段），通过后统一刷新列表、缓存与界面！
    async function __csImportHostWorldAtomic(targetName, expectedText, opts = {}) {
        if (!targetName) return { ok: false, reason: 'empty_name', error: '世界书名为空' };
        const valid = __csValidateNativeWorldbookText(expectedText);
        if (!valid.ok) {
            return {
                ok: false,
                reason: valid.reason,
                error: `云端世界书「${targetName}」内容损坏或格式不合格（${valid.reason}），已停止写入以保护本地数据`,
            };
        }
        const preRead = opts.preRead || await __csReadHostWorld(targetName, { syncCache: false });
        if (preRead.status === 'unconfirmed') {
            const detail = preRead.reason === 'case_variant_conflict'
                ? `本机存在大小写不同但可能指向同一文件的世界书「${(preRead.caseVariants || []).join(' / ')}」`
                : preRead.reason;
            return {
                ok: false,
                reason: preRead.reason || 'pre_unconfirmed',
                error: `导入世界书「${targetName}」前无法确认本机状态（${detail}），已停止操作以保护本地数据`,
            };
        }
        if (opts.requireAbsent && preRead.status !== 'missing') {
            return {
                ok: false,
                reason: 'copy_target_exists',
                error: `另存目标世界书「${targetName}」已存在，已停止写入以避免覆盖原件`,
            };
        }
        // 替换确认后、真正发出写请求前，按原文件身份与完整内容重新核对：
        // 若用户确认期间本地文件已被修改（editorChanged）、已被删除（vanished）、或列表与读取互相矛盾，一律安全中止零写入！
        if (opts.expectedLocalData) {
            const freshLocal = await __csReadHostWorld(targetName, { syncCache: false });
            if (freshLocal.status === 'missing') {
                __csSyncWorldInfoCache(targetName, null);
                return {
                    ok: false,
                    reason: 'local_vanished_before_write',
                    error: `确认替换期间本地世界书「${targetName}」已消失，已停止写入以避免误重建`,
                };
            }
            if (freshLocal.status !== 'ok') {
                return {
                    ok: false,
                    reason: freshLocal.reason || 'local_recheck_unconfirmed',
                    error: `确认替换后无法重新核实本地世界书「${targetName}」（${freshLocal.reason}），已停止写入以保护本地数据`,
                };
            }
            const freshIdCheck = await __csCheckHostWorldExistsInList(targetName);
            if (freshIdCheck.state !== 'exists') {
                return {
                    ok: false,
                    reason: `local_identity_${freshIdCheck.state}`,
                    error: `确认替换后本地文件列表与目标「${targetName}」不符（${freshIdCheck.state}），已停止写入以保护本地数据`,
                };
            }
            if (jsonStableString(freshLocal.data) !== jsonStableString(opts.expectedLocalData)) {
                __csSyncWorldInfoCache(targetName, freshLocal.data);
                return {
                    ok: false,
                    reason: 'local_changed_before_write',
                    error: `确认替换期间本地世界书「${targetName}」已被修改，已停止覆盖以保护最新本地内容`,
                };
            }
        } else if (preRead.status === 'ok' && !opts.allowCaseVariantOverwrite) {
            // 防御非空大小写变体在无明确授权时被覆盖（例如磁盘有非空 CaseBook.json，但目标名为 casebook）：
            const idCheck = await __csCheckHostWorldExistsInList(targetName);
            if (idCheck.state === 'unconfirmed') {
                return {
                    ok: false,
                    reason: idCheck.reason,
                    error: `导入世界书「${targetName}」前无法核对本地文件列表（${idCheck.reason}），已停止操作以保护本地数据`,
                };
            }
            if (idCheck.state === 'case_variant') {
                return {
                    ok: false,
                    reason: 'case_variant_conflict',
                    error: `本机存在大小写不同的世界书「${(idCheck.variants || []).join(' / ')}」，已停止直接覆写「${targetName}」`,
                };
            }
        }

        const formData = new FormData();
        formData.append('avatar', textToFile(expectedText, `${targetName}.json`));
        let writeHttpOk = false;
        let writeStatus = 0;
        let writeErr = '';
        try {
            const res = await fetch('/api/worldinfo/import', {
                method: 'POST',
                headers: getRequestHeaders({ omitContentType: true }),
                body: formData,
                cache: 'no-cache',
            });
            writeStatus = res ? res.status : 0;
            writeHttpOk = Boolean(res && res.ok);
            if (writeHttpOk) {
                await res.json().catch(() => null);
            } else {
                writeErr = `HTTP ${writeStatus}`;
            }
        } catch (e) {
            writeErr = String((e && e.message) || e);
        }

        const verifiedRead = await __csReadHostWorld(targetName, { syncCache: false });
        const contentVerified = Boolean(
            verifiedRead.status === 'ok'
            && __csWorldContentMatchesExpected(verifiedRead.data, expectedText)
        );
        // 显式 HTTP 4xx/5xx 拒绝绝不判成功；仅当 HTTP 2xx 或网络丢回执(writeStatus===0)且最终落盘完整内容核验一致才确认成功！
        if (contentVerified && (writeHttpOk || writeStatus === 0)) {
            await __csRefreshHostWorldUI(targetName, verifiedRead.data);
            return {
                ok: true,
                data: verifiedRead.data,
                text: verifiedRead.text,
                recoveredFromLostAck: !writeHttpOk && writeStatus === 0,
            };
        }
        if (verifiedRead.status === 'ok') {
            __csSyncWorldInfoCache(targetName, verifiedRead.data);
        } else if (verifiedRead.status === 'missing') {
            __csSyncWorldInfoCache(targetName, null);
        } else if (verifiedRead.observedData) {
            __csSyncWorldInfoCache(targetName, verifiedRead.observedData);
        }
        const failReason = !writeHttpOk && writeStatus >= 400
            ? `write_http_${writeStatus}`
            : (verifiedRead.status === 'ok' ? 'content_mismatch' : (verifiedRead.reason || 'verify_failed'));
        return {
            ok: false,
            reason: failReason,
            verifiedRead,
            error: `世界书「${targetName}」写入或回读核验未通过（${writeErr ? writeErr + ' / ' : ''}${failReason}），已保留磁盘现存内容与原同步基线`,
        };
    }

    // 取世界书内容（json 文本）：复用统一原语，绝不回退 loadWorldInfo 旧缓存
    async function getWorldContent(name) {
        const res = await __csReadHostWorld(name, { syncCache: true });
        return res.status === 'ok' ? res.text : null;
    }

    // 世界书"本地到底还有没有"：复用统一原语（合法空书亦判 true；确认缺失判 false；读失败保守判 true 避免误跳冲突提示）
    async function worldInfoExistsOnServer(name) {
        if (!name) return true;
        const res = await __csReadHostWorld(name, { syncCache: false });
        return res.status !== 'missing';
    }

    // 取完整角色卡 PNG base64（走 ST 官方 export 接口）

    return {
        __csSyncWorldInfoCache,
        __csListHostWorldIds,
        __csCheckHostWorldExistsInList,
        __csFetchHostWorldOnce,
        __csReadHostWorld,
        __csRefreshHostWorldUI,
        __csImportHostWorldAtomic,
        getWorldContent,
        worldInfoExistsOnServer,
    };
}
