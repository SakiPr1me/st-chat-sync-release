// 整包归档换设备适配器（ST 官方导出 zip ↔ TT 导入；零 DOM 依赖）
// 云端布局：sync-config/full/<ts>/part-NNNN + sync-config/full-latest.json（向后兼容旧 tar.gz 清单）
// Phase 4 P0 修复：
//   1. 读取旧指针 FULL_ARCHIVE_LATEST 时不再吞掉网络/5xx 异常（避免 cur.sha 退化为 undefined 浪费几十 MB 分块上传或破坏 CAS）；
//   2. 清理旧归档目录传真实 f.sha（修复 GitHub/Gitee 清理失败），且清理异常写入脱敏诊断日志并返回明细，不破坏已提交的新指针。

import { bytesToB64, gitBlobSha } from '../shared/codec.js?b=0.14.0';
import { recordDiag } from '../shared/errors.js?b=0.14.0';
import { csMapLimit } from '../core/sync-engine.js?b=0.14.0';

export const FULL_ARCHIVE_LATEST = 'sync-config/full-latest.json';

// 本地时间戳（与「酒馆配置备份」同一形态：2026-10-10T22-41-07）
export function localStamp(date = new Date()) {
    const p2 = (n) => String(n).padStart(2, '0');
    return [date.getFullYear(), p2(date.getMonth() + 1), p2(date.getDate())].join('-')
        + 'T'
        + [p2(date.getHours()), p2(date.getMinutes()), p2(date.getSeconds())].join('-');
}

// 清单 → 喂给官方导入的文件名/类型（纯函数，供探针与单测直驱）
export function csArchiveFeedMeta(meta) {
    const m = meta || {};
    const isZip = String(m.format || '').toLowerCase() === 'zip';
    const ts = String(m.ts || '');
    const file = String(m.file || '').trim() || (isZip ? 'st-data-' + ts + '.zip' : 'st-data-' + ts + '.tar.gz');
    return { isZip, file, type: isZip ? 'application/zip' : 'application/gzip' };
}

// zip 内容指纹（忽略时间戳与 settings.json）：走中央目录提取 (名字|crc32|压缩大小|原始大小|标志位) 排序拼接
export function fullArchiveFp(u8) {
    try {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        let eocd = -1;
        for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
            if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) return '';
        const n = dv.getUint16(eocd + 10, true);
        let off = dv.getUint32(eocd + 16, true);
        const rows = [];
        for (let k = 0; k < n && off + 46 <= u8.length; k++) {
            if (dv.getUint32(off, true) !== 0x02014b50) return '';
            const crc = dv.getUint32(off + 16, true);
            const cs = dv.getUint32(off + 20, true);
            const us = dv.getUint32(off + 24, true);
            const flags = dv.getUint16(off + 8, true);
            const nameLen = dv.getUint16(off + 28, true);
            const extraLen = dv.getUint16(off + 30, true);
            const cmtLen = dv.getUint16(off + 32, true);
            const name = new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(off + 46, off + 46 + nameLen));
            if (/(^|\/)settings\.json$/i.test(name)) { off += 46 + nameLen + extraLen + cmtLen; continue; }
            rows.push(name + '|' + crc + '|' + cs + '|' + us + '|' + flags);
            off += 46 + nameLen + extraLen + cmtLen;
        }
        rows.sort();
        return rows.join('\n');
    } catch {
        return '';
    }
}

export function fullArchiveRetryable(e, isCfWriteRetryable) {
    try { if (typeof isCfWriteRetryable === 'function' && isCfWriteRetryable(e)) return true; } catch { }
    const m = String((e && e.message) || e || '');
    if (/^连不上云端/.test(m)) return true;
    if (/^请求超时（/.test(m)) return true;
    if (/HTTP (429|500|502|503|504)/.test(m)) return true;
    return false;
}

export function createArchiveBundleAdapter(deps) {
    const {
        Gitee,
        settings,
        saveSettingsDebounced,
        isConfigured,
        isCf,
        cfShaOnly,
        isCfWriteRetryable,
        writeConc,
        cardChunkChars,
        fetchImpl = (...a) => globalThis.fetch(...a),
        getRequestHeaders,
        showBusy,
        hideBusy,
        notify,
        retryDelays = [1000, 2000, 4000, 4000],
    } = deps;

    const toast = (level, msg) => {
        try { if (typeof notify === 'function') notify(level, msg); } catch { }
    };

    // 当前用户 handle：官方 /api/users/me（拿不到返回 ''）
    async function csCurrentUserHandle() {
        try {
            const r = await fetchImpl('/api/users/me', {
                method: 'GET',
                headers: getRequestHeaders({ omitContentType: true }),
                cache: 'no-store',
            });
            if (r.ok) {
                const j = await r.json().catch(() => null);
                if (j && j.handle) return String(j.handle);
            }
        } catch (e) {
            recordDiag('archive.userHandle', '读取 /api/users/me 失败', e);
        }
        return '';
    }

    // 官方整包导出：POST /api/users/backup {handle} → zip 字节 + 官方文件名
    async function csFetchOfficialBackupZip(handle) {
        const r = await fetchImpl('/api/users/backup', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });
        if (!r.ok) {
            if (r.status === 403) throw new Error('酒馆官方导出被拒（403）：这台酒馆关了"允许整包备份"，或这个账号没权限');
            throw new Error('酒馆官方导出失败 HTTP ' + r.status + '：' + String(await r.text().catch(() => '')).slice(0, 160));
        }
        const cd = String(r.headers.get('Content-Disposition') || '');
        let file = '';
        const m1 = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(cd);
        const m2 = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
        try { file = decodeURIComponent(String((m1 && m1[1]) || (m2 && m2[1]) || '').trim()); }
        catch { file = String((m2 && m2[1]) || '').trim(); }
        const bytes = new Uint8Array(await r.arrayBuffer());
        return { bytes, file: file || (handle + '-' + localStamp() + '.zip') };
    }

    // 单块上传（最多 5 次尝试 = 1 首发 + 4 重试；非瞬时类当场抛）
    async function fullArchivePutChunk(p, text, sha0, i, chunks, stat) {
        const tries = retryDelays.length + 1;
        let last = null;
        for (let k = 1; k <= tries; k++) {
            try {
                return await Gitee.putText(p, text, sha0, 'full archive chunk ' + i + '/' + chunks);
            } catch (e) {
                last = e;
                if (!fullArchiveRetryable(e, isCfWriteRetryable) || k >= tries) throw e;
                const baseDelay = retryDelays[Math.min(k - 1, retryDelays.length - 1)] || 0;
                const wait = baseDelay > 0 ? baseDelay + Math.floor(Math.random() * Math.min(500, baseDelay)) : 0;
                try { stat('第 ' + i + '/' + chunks + ' 块重试 ' + k + '/' + (tries - 1) + '（' + String((e && e.message) || e).slice(0, 36) + '）…'); } catch { }
                if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            }
        }
        throw last;
    }

    // 指针写成功后清理 sync-config/full/ 下除 keepTs 外的旧目录
    // Phase 4 修复：传真实 f.sha（GitHub/Gitee 必选），且记录清理失败明细不静默吞错
    async function fullArchiveCleanOld(keepTs) {
        const failedDirs = [];
        const failedFiles = [];
        let dirs = [];
        try {
            const entries = await Gitee.listEntries('sync-config/full');
            dirs = (entries || [])
                .filter((e) => e && e.type === 'dir' && String(e.name) !== String(keepTs))
                .map((e) => e.name);
        } catch (e) {
            recordDiag('archive.cleanOld.list', '枚举旧整包归档目录失败', e);
            return { cleaned: 0, failedDirs: ['<list>:' + String((e && e.message) || e)], failedFiles };
        }
        let cleaned = 0;
        for (const nm of dirs) {
            const dp = 'sync-config/full/' + nm;
            try {
                if (isCf()) {
                    await Gitee.deleteFile(dp, null, 'clean stale full archive ' + nm);
                    cleaned++;
                    continue;
                }
                const files = await Gitee.listAllFiles(dp);
                let dirHadErr = false;
                for (const f of (files || [])) {
                    try {
                        await Gitee.deleteFile(f.path, f.sha || null, 'clean stale full archive ' + nm);
                    } catch (fe) {
                        dirHadErr = true;
                        failedFiles.push(`${f.path}: ${String((fe && fe.message) || fe)}`);
                        recordDiag('archive.cleanOld.file', `清理旧整包分块失败: ${f.path}`, fe);
                    }
                }
                if (!dirHadErr) cleaned++;
                else failedDirs.push(nm);
            } catch (de) {
                failedDirs.push(`${nm}: ${String((de && de.message) || de)}`);
                recordDiag('archive.cleanOld.dir', `清理旧整包目录失败: ${dp}`, de);
            }
        }
        return { cleaned, failedDirs, failedFiles };
    }

    async function backupFullArchiveToCloud(onStat) {
        if (!isConfigured()) { toast('error', '请先配置云端仓库'); return false; }
        const stat = (m) => { try { onStat && onStat(m); } catch { } };
        stat('正在用酒馆官方导出打整包…');
        const handle = await csCurrentUserHandle();
        if (!handle) throw new Error('读不到当前用户名（官方 /api/users/me 没回应）⇒ 这一步先跳过（其余几类不受影响）');
        const zb = await csFetchOfficialBackupZip(handle);
        const bytes = zb.bytes.length;
        const sha = await gitBlobSha(zb.bytes);

        // Phase 4 P0 修复：读取云端指针不再吞掉网络/5xx 异常（避免丢失 cur.sha 浪费整包上传或破坏 CAS）
        // 仅 null(404) 视为首次上传；指针 JSON 损坏时保留 c.sha 并记录诊断，以便覆盖修复。
        let cur = { ptr: null, sha: undefined };
        const latestObj = await Gitee.getText(FULL_ARCHIVE_LATEST);
        if (latestObj) {
            cur.sha = latestObj.sha;
            if (latestObj.content) {
                try {
                    cur.ptr = JSON.parse(latestObj.content);
                } catch (parseErr) {
                    recordDiag('archive.pointerParse', '云端整包指针 JSON 损坏，将以原 SHA 覆盖重建', parseErr);
                }
            }
        }
        if (cur.ptr && String(cur.ptr.format || '').toLowerCase() === 'zip' && cur.ptr.sha && String(cur.ptr.sha) === sha) {
            stat('整包内容没变（' + (bytes / 1048576).toFixed(1) + ' MB），已跳过上传');
            return { skipped: true, bytes, sha, file: cur.ptr.file || zb.file, ts: cur.ptr.ts };
        }

        const __rs0 = (settings.__fullArchiveResume && typeof settings.__fullArchiveResume === 'object') ? settings.__fullArchiveResume : null;
        const __fp = fullArchiveFp(zb.bytes);
        const __resume = !!(__rs0 && __rs0.ts && (String(__rs0.sha) === String(sha) || (!!__fp && String(__rs0.fp || '') === __fp)));
        const ts = __resume ? String(__rs0.ts) : localStamp();
        const dir = 'sync-config/full/' + ts;
        const b64 = bytesToB64(zb.bytes);
        const chunks = Math.max(1, Math.ceil(b64.length / cardChunkChars));
        settings.__fullArchiveResume = { sha, ts, chunks, fp: __fp };
        try { saveSettingsDebounced(); } catch { }
        try { showBusy(0, chunks, '正在上传整包归档'); } catch { }
        let done = 0, skippedN = 0, putN = 0;
        const mbTxt = () => (bytes / 1048576).toFixed(1);
        try {
            if (__resume) stat('续传：接着上次那份传（共 ' + chunks + ' 块 / ' + mbTxt() + ' MB），已传过的块会自动跳过…');
            const __idxs = Array.from({ length: chunks }, (_, i) => i);
            const __res = await csMapLimit(__idxs, writeConc(), async (i) => {
                const p = dir + '/part-' + String(i).padStart(4, '0');
                const chunkText = b64.slice(i * cardChunkChars, (i + 1) * cardChunkChars);
                let sha0 = undefined;
                try { sha0 = (await cfShaOnly(p, () => Gitee.getText(p)))?.sha || undefined; }
                catch (e) { recordDiag('archive.chunkSha', `探测分块 SHA 失败(${p})`, e); sha0 = undefined; }
                if (sha0) {
                    try {
                        const localSha = await gitBlobSha(new TextEncoder().encode(chunkText));
                        if (localSha === sha0) {
                            done++; skippedN++;
                            try { showBusy(done, chunks, '正在上传整包归档'); } catch { }
                            return 'skip';
                        }
                    } catch { }
                }
                await fullArchivePutChunk(p, chunkText, sha0, i + 1, chunks, stat);
                done++; putN++;
                try { showBusy(done, chunks, '正在上传整包归档'); } catch { }
                stat('正在上传整包归档：已处理 ' + done + '/' + chunks + ' 块（共 ' + mbTxt() + ' MB）');
                return 'put';
            });
            const __err = (__res || []).find((r) => r && r.e);
            if (__err) throw __err.e;
        } catch (e) {
            try { hideBusy(); } catch { }
            throw new Error(String((e && e.message) || e) + ' · 进度已保留（这份的 ' + done + '/' + chunks + ' 块已经在云端），再点一次会从刚才的位置继续');
        }

        const man = JSON.stringify({ ts, chunks, bytes, sha, format: 'zip', file: zb.file, savedAt: new Date().toISOString() }, null, 2);
        await Gitee.putText(FULL_ARCHIVE_LATEST, man, cur.sha, 'full archive pointer');
        const cleanRes = await fullArchiveCleanOld(ts);
        try {
            if (settings.__fullArchiveResume && String(settings.__fullArchiveResume.ts) === String(ts)) {
                delete settings.__fullArchiveResume;
                saveSettingsDebounced();
            }
        } catch { }
        try { hideBusy(); } catch { }
        return {
            skipped: false,
            ts,
            chunks,
            bytes,
            sha,
            file: zb.file,
            skippedChunks: skippedN,
            putChunks: putN,
            cleanedOldDirs: cleanRes.cleaned,
            cleanWarnings: [...cleanRes.failedDirs, ...cleanRes.failedFiles],
        };
    }

    return {
        FULL_ARCHIVE_LATEST,
        csCurrentUserHandle,
        csFetchOfficialBackupZip,
        csArchiveFeedMeta,
        fullArchiveFp,
        fullArchiveRetryable: (e) => fullArchiveRetryable(e, isCfWriteRetryable),
        fullArchivePutChunk,
        fullArchiveCleanOld,
        backupFullArchiveToCloud,
    };
}
