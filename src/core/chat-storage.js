// st-chat-sync / src/core/chat-storage.js
// Adaptive segmented cloud chat storage, manifest validation, syncMap identity mapping, and chat-list maintenance (zero DOM dependency).

import { SyncError, recordDiag } from '../shared/errors.js?b=0.15.3';
import { sha1Text, gitBlobSha } from '../shared/codec.js?b=0.15.3';
import { isBatchFallbackableError, isBatchAmbiguousError } from '../transport/github-batch.js?b=0.15.3';

export const SEG_MIN_MSGS = 200;
export const SEG_TARGET_BYTES = 1024 * 1024;

export function manifestPathOf(chatPath) {
    return String(chatPath).replace(/\.jsonl$/i, '.manifest.json');
}

export function __csChatStemOf(name) {
    return String(name || '')
        .replace(/^chats\//, '')
        .replace(/\.meta(?:\.[a-z0-9]+)?\.json$/i, '')
        .replace(/\.manifest\.json$/i, '')
        .replace(/(\.p\d+\.jsonl|\.jsonl)+$/i, '');
}

export function isChatInternalFileName(name) {
    const n = String(name || '').split('/').pop() || '';
    if (!n) return false;
    return /\.manifest\.json$/i.test(n)
        || /\.meta(?:\.[a-z0-9]+)?\.json$/i.test(n)
        || /\.p\d+\.jsonl$/i.test(n);
}

export function classifyChatCloudFile(name) {
    const n = String(name || '').replace(/^chats\//, '').split('/').pop() || '';
    if (!n) return { kind: 'other', stem: '', logicalName: '' };
    if (/\.manifest\.json$/i.test(n)) {
        const stem = n.replace(/\.manifest\.json$/i, '');
        return { kind: 'manifest', stem, logicalName: stem + '.jsonl' };
    }
    if (/\.meta(?:\.[a-z0-9]+)?\.json$/i.test(n)) {
        const stem = n.replace(/\.meta(?:\.[a-z0-9]+)?\.json$/i, '');
        return { kind: 'meta', stem, logicalName: stem + '.jsonl' };
    }
    if (/\.p\d+\.jsonl$/i.test(n)) {
        const stem = n.replace(/\.p\d+\.jsonl$/i, '');
        return { kind: 'part', stem, logicalName: stem + '.jsonl' };
    }
    if (/\.jsonl$/i.test(n)) {
        const stem = n.replace(/\.jsonl$/i, '');
        return { kind: 'whole', stem, logicalName: n };
    }
    return { kind: 'other', stem: '', logicalName: '' };
}

export function chatFileBelongsToStem(name, targetStem) {
    const n = String(name || '').split('/').pop() || '';
    const st = String(targetStem || '');
    if (!n || !st) return false;
    if (n === st + '.jsonl') return true;
    if (n === st + '.manifest.json') return true;
    if (n === st + '.meta.json') return true;
    if (n.startsWith(st + '.meta.') && /^[a-z0-9]+\.json$/i.test(n.slice(st.length + 6))) return true;
    if (n.startsWith(st + '.p') && /^\d+\.jsonl$/i.test(n.slice(st.length + 2))) return true;
    return false;
}

export function partFileName(stem, i, stamp = '') {
    return `${stem}.p${stamp}${String(i + 1).padStart(3, '0')}.jsonl`;
}

export function splitChatSegmentsBySize(lines, targetBytes = SEG_TARGET_BYTES) {
    const enc = new TextEncoder();
    const out = [];
    let cur = [], curLen = 0;
    for (const line of (lines || [])) {
        const len = enc.encode(String(line)).length + 1;
        if (cur.length && curLen + len > targetBytes) { out.push(cur); cur = []; curLen = 0; }
        cur.push(String(line));
        curLen += len;
    }
    if (cur.length) out.push(cur);
    return out;
}

export function assembleChatText(headerObj, partTexts) {
    const headerLine = (headerObj !== undefined && headerObj !== null) ? JSON.stringify(headerObj) : '';
    return (headerLine ? headerLine + '\n' : '') + partTexts.map((t) => String(t).replace(/\s+$/, '')).filter(Boolean).join('\n') + '\n';
}

export function cloudChatLocation(chatPath) {
    const dir = chatPath.slice(0, chatPath.lastIndexOf('/') + 1);
    const stem = chatPath.slice(dir.length).replace(/\.jsonl$/i, '');
    return { dir, stem };
}

export function parseDeletingChatManifest(chatPath, file) {
    if (!file || typeof file.content !== 'string') return null;
    const { dir, stem } = cloudChatLocation(chatPath);
    const partPrefix = `${dir}${stem}.p`;
    let manifest;
    try { manifest = JSON.parse(file.content); } catch { return null; }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.deleting !== true) return null;
    if (typeof manifest.deleteToken !== 'string' || !manifest.deleteToken.trim()) return null;
    const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
    for (const part of parts) {
        if (!part || typeof part.file !== 'string' || !part.file.startsWith(partPrefix)
            || !/^\d+\.jsonl$/i.test(part.file.slice(partPrefix.length))) {
            return null;
        }
    }
    const metaFile = typeof manifest.metaFile === 'string' ? manifest.metaFile : '';
    if (metaFile && (!metaFile.startsWith(`${stem}.meta`) || !/^(?:\.[a-z0-9]+)?\.json$/i.test(metaFile.slice(stem.length + 5)))) {
        return null;
    }
    return {
        v: Number(manifest.v) || 3,
        deleting: true,
        deleteToken: manifest.deleteToken,
        originSha: typeof manifest.originSha === 'string' ? manifest.originSha : '',
        parts,
        metaFile,
        metaSha: typeof manifest.metaSha === 'string' ? manifest.metaSha : '',
    };
}

export function parseCloudChatManifest(chatPath, file) {
    const { dir, stem } = cloudChatLocation(chatPath);
    const partPrefix = `${dir}${stem}.p`;
    const invalid = () => new SyncError(`云端聊天「${stem}」的分段清单损坏，本次同步已停止`, { category: 'integrity', path: chatPath });
    let manifest;
    try { manifest = JSON.parse(file.content); } catch { throw invalid(); }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw invalid();
    if (manifest.deleting === true) {
        throw new SyncError(`云端聊天「${stem}」正在删除中，请先完成或重新同步`, { category: 'conflict', code: 'CHAT_DELETING', path: chatPath });
    }
    if (!Number.isInteger(manifest.v) || manifest.v < 1 || manifest.v > 3) throw invalid();
    if (!Array.isArray(manifest.parts) || !manifest.parts.length) throw invalid();
    let total = 0;
    for (const part of manifest.parts) {
        if (!part || typeof part.file !== 'string' || !part.file.startsWith(partPrefix)
            || !/^\d+\.jsonl$/i.test(part.file.slice(partPrefix.length)) || !Number.isInteger(part.count)
            || part.count < 1 || !/^[a-f0-9]{40}$/i.test(part.sha || '')
            || (part.start !== undefined && part.start !== total)) throw invalid();
        total += part.count;
    }
    if (new Set(manifest.parts.map((part) => part.file)).size !== manifest.parts.length
        || (manifest.total !== undefined && manifest.total !== total)) throw invalid();
    if (manifest.v >= 2 && (typeof manifest.metaFile !== 'string' || !manifest.metaFile.startsWith(`${stem}.meta`)
        || !/^(?:\.[a-z0-9]+)?\.json$/i.test(manifest.metaFile.slice(stem.length + 5)))) throw invalid();
    if (manifest.v === 3 && !/^[a-f0-9]{40}$/i.test(manifest.metaSha || '')) throw invalid();
    return manifest;
}

export async function planPartialDownload(lines, manifest) {
    const reuseIdx = [], downloadIdx = [], localSegs = [];
    for (const [i, part] of manifest.parts.entries()) {
        const segment = part.start !== undefined && part.start + part.count <= lines.length
            ? lines.slice(part.start, part.start + part.count) : null;
        if (segment && await sha1Text(segment.join('\n')) === part.sha) {
            reuseIdx.push(i);
            localSegs.push(segment);
        } else {
            downloadIdx.push(i);
            localSegs.push(null);
        }
    }
    return { reuseIdx, downloadIdx, localSegs };
}

export function createChatStorage({
    transport,
    csReadBigText,
    csCfShaOnly,
    cachedListEntries,
    settings,
    saveSettingsDebounced,
    getCardIdForAvatar,
    setChatOwner,
    segMinMsgs = SEG_MIN_MSGS,
    segTargetBytes = SEG_TARGET_BYTES,
}) {
    async function readCloudChatHeader(chatPath, manifest) {
        if (!(manifest.v >= 2)) return manifest.header ?? null;
        const { dir, stem } = cloudChatLocation(chatPath);
        const meta = await transport.getText(dir + manifest.metaFile);
        if (meta?.content && (!manifest.metaSha || await sha1Text(meta.content) === manifest.metaSha)) {
            try { return JSON.parse(meta.content); } catch { /* fall through to unified error */ }
        }
        throw new SyncError(`云端聊天「${stem}」的聊天信息缺失或校验失败，本次同步已停止`, { category: 'integrity', path: chatPath });
    }

    async function readCloudChatPart(chatPath, part, index) {
        for (let attempt = 0; attempt < 2; attempt++) {
            const file = await csReadBigText(part.file);
            if (file?.content && await sha1Text(file.content) === part.sha
                && file.content.split('\n').filter((line) => line.trim()).length === part.count) return file.content;
        }
        throw new SyncError(`云端聊天「${cloudChatLocation(chatPath).stem}」第 ${index + 1} 段缺失或校验失败，本次同步已停止`, {
            category: 'integrity', path: part.file,
        });
    }

    async function readCloudChatSnapshot(chatPath, localMsgLines, opts = {}) {
        const manifestPath = manifestPathOf(chatPath);
        const readOpts = (opts && opts.allowTreeMiss) ? { allowTreeMiss: true } : undefined;
        let mf = readOpts ? await transport.getText(manifestPath, readOpts) : await transport.getText(manifestPath);
        if (!mf) return readOpts ? csReadBigText(chatPath, readOpts) : csReadBigText(chatPath);
        for (let attempt = 0; ; attempt++) {
            try {
                if (parseDeletingChatManifest(chatPath, mf)) return null;
                const manifest = parseCloudChatManifest(chatPath, mf);
                const partTexts = new Array(manifest.parts.length);
                const normLines = (localMsgLines || []).map((line) => typeof line === 'string' ? line : JSON.stringify(line));
                const parallel = transport.isBatchCommitEnabled?.() || (settings.ghBatchCommit === 'auto' && transport.isGithub?.());
                const header = parallel ? null : await readCloudChatHeader(chatPath, manifest);
                const plan = await planPartialDownload(normLines, manifest);
                for (const i of plan.reuseIdx) partTexts[i] = plan.localSegs[i].join('\n');
                let next = 0;
                const worker = async () => {
                    while (next < plan.downloadIdx.length) {
                        const i = plan.downloadIdx[next++];
                        partTexts[i] = await readCloudChatPart(chatPath, manifest.parts[i], i);
                    }
                };
                const pending = Array.from({ length: Math.min(3, plan.downloadIdx.length) }, worker);
                if (parallel) pending.push(readCloudChatHeader(chatPath, manifest));
                const workers = await Promise.allSettled(pending);
                const problem = workers.find((result) => result.status === 'rejected');
                if (problem) throw problem.reason;
                return {
                    content: assembleChatText(parallel ? workers.at(-1).value : header, partTexts),
                    sha: mf.sha,
                    manifestText: mf.content,
                    ...(localMsgLines ? { partial: { reused: plan.reuseIdx.length, downloaded: plan.downloadIdx.length } } : {}),
                };
            } catch (error) {
                if (attempt > 0) throw error;
                const latest = await transport.getText(manifestPath);
                if (!latest || latest.content === mf.content) throw error;
                mf = latest;
            }
        }
    }

    async function getCloudChat(chatPath, opts) {
        // Only the preliminary comparison can reuse local lines. The locked read still fetches every part.
        if (typeof opts?.compareText === 'string' && transport.isBatchCommitEnabled?.(true)) {
            const lines = opts.compareText.split('\n').filter(line => line.trim());
            if (lines.length) {
                const first = JSON.parse(lines[0]);
                if (first && typeof first === 'object' && !('mes' in first)) lines.shift();
                return readCloudChatSnapshot(chatPath, lines, opts);
            }
        }
        return readCloudChatSnapshot(chatPath, undefined, opts);
    }

    async function getCloudChatSmart(chatPath, localMsgLines, opts) {
        return readCloudChatSnapshot(chatPath, localMsgLines, opts);
    }

    async function isReusableCloudText(filePath, expectedText, expectedTextSha) {
        const remote = await csCfShaOnly(filePath, () => transport.getText(filePath));
        if (!remote) return false;
        if (typeof remote.content === 'string') {
            return (await sha1Text(remote.content)) === expectedTextSha;
        }
        if (typeof remote.sha === 'string' && /^[a-f0-9]{40}$/i.test(remote.sha)) {
            const expectedBlobSha = await gitBlobSha(new TextEncoder().encode(expectedText));
            return remote.sha.toLowerCase() === expectedBlobSha.toLowerCase();
        }
        return false;
    }

    async function putCloudChat(chatPath, jsonlText, message, expectedCloud, current) {
        return writeChat(chatPath, jsonlText, message, expectedCloud, null, current);
    }

    // New, unmapped chats only. Prepare with the same validation and segmentation as a single chat.
    async function putNewChatGroup(charName, jobs, checkTarget) {
        if (!transport.isBatchCommitEnabled?.(true) || jobs.length < 2 || jobs.length > 6
            || !charName || /[\\/\r\n\0]/.test(charName) || charName === '.' || charName === '..') return null;
        checkTarget();
        const base = await transport.captureBatchBase({group:true});
        checkTarget();
        if (!base?.treeComplete || !(base.treeMap instanceof Map)) return null;
        const dir = 'sync/' + charName;
        const index = dir + '/cards.json';
        if (base.treeMap.has(index)) return null;
        const cardPath = dir + '/character.png';
        const lastCard = settings.lastCloudSha?.[cardPath];
        if (base.treeMap.has(cardPath + '.manifest.json')) return null;
        if (lastCard && base.treeMap.get(cardPath)?.sha !== lastCard) {
            throw new SyncError('云端角色已变化，已暂停聊天上传', { category: 'conflict', path: cardPath });
        }
        const files = [], preconditions = [{ path: index, expectedSha: null }];
        const paths = new Set();
        for (const job of jobs) {
            const p = job.p;
            if (job.cloud || job.plan.mapped || job.decision !== 'new' || p !== dir + '/chats/' + job.plan.localName
                || !/^[^\\/\r\n\0]+\.jsonl$/i.test(job.plan.localName) || isChatInternalFileName(p)
                || paths.has(p) || settings.lastCloudSha?.[p]) return null;
            paths.add(p);
            if (base.treeMap.has(p) || base.treeMap.has(manifestPathOf(p))) {
                throw new SyncError('云端已出现同名聊天，已停止批量上传', { category: 'conflict', path: p });
            }
            const plan = await writeChat(p, job.text, '', null, base);
            files.push(...plan.batchFiles);
            preconditions.push(...plan.preconditions);
        }
        // Each successful group publishes its list together with its chat manifests.
        const listPath = dir + '/chat-list.json';
        const listMeta = await transport.getMetaAtBase(base,listPath);
        const currentList = listMeta.exists ? await transport.readTextAtBase(base,listPath,listMeta) : null;
        const prior = currentList ? JSON.parse(currentList.content) : {files:[]};
        if (!Array.isArray(prior?.files)) throw new Error('云端聊天列表无法读取，请先检查云端。');
        const merged = [...new Set([...prior.files,...jobs.map(j=>j.plan.localName)])];
        preconditions.push({path:listPath,expectedSha:listMeta.sha || null});
        files.push({path:listPath,kind:'text',content:JSON.stringify({...prior,files:merged},null,2)});
        if (files.length > 20 || files.reduce((n,f) => n + new TextEncoder().encode(f.content).length, 0) > 4 * 1024 * 1024) return null;
        checkTarget();
        const res = await transport.commitBatch({ group:true, baseSnapshot: base, files, preconditions, checkTarget,
            inlineChatText: true, message: 'sync new chats' });
        checkTarget();
        const shas = jobs.map(j => res?.fileShas?.[manifestPathOf(j.p)]);
        if (!res?.applied || shas.some(s => !/^[a-f0-9]{40}$/i.test(s))) throw new Error('未确认聊天保存结果');
        return shas;
    }

    async function writeChat(chatPath, jsonlText, message, expectedCloud, prepareBase, current) {
        const lines = String(jsonlText).split('\n').filter((line) => line.trim());
        let first = null;
        if (lines.length) {
            try { first = JSON.parse(lines[0]); }
            catch (e) { throw new SyncError('本机聊天首行格式损坏，已停止上传', { category: 'validation', path: chatPath, cause: e }); }
            if (!first || typeof first !== 'object' || Array.isArray(first)) {
                throw new SyncError('本机聊天首行不是有效对象，已停止上传', { category: 'validation', path: chatPath });
            }
        }
        const hasHeader = first && typeof first === 'object' && !('mes' in first);
        const header = hasHeader ? first : null;
        const msgLines = hasHeader ? lines.slice(1) : lines;
        if (!msgLines.length) throw new SyncError('本机聊天没有有效楼层，已停止上传', { category: 'validation', path: chatPath });
        for (let idx = 0; idx < msgLines.length; idx++) {
            let parsed;
            try { parsed = JSON.parse(msgLines[idx]); }
            catch (e) { throw new SyncError(`本机聊天第 ${idx + 1} 行格式损坏，已停止上传`, { category: 'validation', path: chatPath, cause: e }); }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new SyncError(`本机聊天第 ${idx + 1} 行不是有效消息对象，已停止上传`, { category: 'validation', path: chatPath });
            }
        }
        const manifestPath = manifestPathOf(chatPath);
        const { dir, stem } = cloudChatLocation(chatPath);
        const conflict = () => new SyncError(`云端聊天「${stem}」刚被另一台设备更新，请重新同步以比较两边的新内容`, {
            category: 'conflict', path: chatPath,
        });

        // Stage 3: GitHub Git Data API atomic per-chat commit (new parts + meta + manifest + superseded GC in 1 commit).
        // Pinned to ONE explicit baseCommitSha with full preconditions on manifest, legacy .jsonl, and createOnly new paths.
        if (
            typeof transport.isBatchCommitEnabled === 'function'
            && transport.isBatchCommitEnabled(Boolean(prepareBase))
            && typeof transport.captureBatchBase === 'function'
            && typeof transport.commitBatch === 'function'
        ) {
            let useSingleFallback = false;
            for (let batchAttempt = 0; batchAttempt < 2; batchAttempt++) {
                current?.checkTarget();
                const early = current?.pending ? await current.pending : null;
                current?.checkTarget();
                const reuse = early?.scopedChat && !early.emptyRepo;
                const base = prepareBase || (reuse && batchAttempt === 0 ? early : await transport.captureBatchBase({scopedChat:true}));
                // A concurrent owner change invalidates single-card permission, including on retry.
                if (current?.indexPath && base && !base.disabled && !base.emptyRepo) {
                    const index = await transport.getMetaAtBase(base, current.indexPath);
                    if (index.exists ? index.type !== 'blob' || !index.sha || index.sha !== current.indexSha : current.indexSha) throw conflict();
                }
                current?.checkTarget();
                if (!base || base.disabled || base.emptyRepo) {
                    useSingleFallback = true;
                    break;
                }
                const prevMeta = await transport.getMetaAtBase(base, manifestPath);
                const known = expectedCloud?.manifestText;
                const exact = prevMeta.type === 'blob' && typeof known === 'string'
                    && prevMeta.sha === expectedCloud.sha && prevMeta.sha === await gitBlobSha(new TextEncoder().encode(known));
                const previousAtBase = exact ? { content: known, sha: prevMeta.sha }
                    : prevMeta.exists ? await transport.readTextAtBase(base, manifestPath, prevMeta) : null;
                const prevTombstoneAtBase = previousAtBase ? parseDeletingChatManifest(chatPath, previousAtBase) : null;
                if (prevTombstoneAtBase) {
                    if (expectedCloud !== undefined && expectedCloud !== null) throw conflict();
                } else if (expectedCloud !== undefined && (previousAtBase?.content ?? null) !== (expectedCloud?.manifestText ?? null)) {
                    throw conflict();
                }
                const oldManifestAtBase = (previousAtBase && !prevTombstoneAtBase) ? parseCloudChatManifest(chatPath, previousAtBase) : null;
                const legacyMetaAtBase = !previousAtBase ? await transport.getMetaAtBase(base, chatPath) : { exists: false, sha: null };
                const legacyShaAtBase = legacyMetaAtBase.exists ? legacyMetaAtBase.sha : null;
                if (expectedCloud !== undefined && !previousAtBase && legacyShaAtBase !== (expectedCloud?.sha ?? null)) {
                    throw conflict();
                }

                const stamp = `${Date.now()}${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
                const segs = splitChatSegmentsBySize(msgLines, segTargetBytes);
                const parts = [];
                const batchFiles = [];
                const preconditions = [
                    { path: manifestPath, expectedSha: previousAtBase ? previousAtBase.sha : null },
                ];
                if (!previousAtBase) {
                    preconditions.push({ path: chatPath, expectedSha: legacyShaAtBase });
                }

                const isReusableAtBase = async (filePath, expectedText, expectedSha) => {
                    try {
                        const fm = await transport.getMetaAtBase(base, filePath);
                        if (!fm.exists) return false;
                        if (fm.type === 'blob' && fm.sha === await gitBlobSha(new TextEncoder().encode(expectedText))) return true;
                        const ft = await transport.readTextAtBase(base, filePath, fm);
                        if (!ft || typeof ft.content !== 'string') return false;
                        return (await sha1Text(ft.content)) === expectedSha && ft.content === expectedText;
                    } catch {
                        return false;
                    }
                };

                let start = 0;
                for (const [i, segment] of segs.entries()) {
                    const text = segment.join('\n');
                    const sha = await sha1Text(text);
                    const old = oldManifestAtBase?.parts[i];
                    let reusable = false;
                    if (old && old.sha === sha && old.file) {
                        reusable = await isReusableAtBase(old.file, text, sha);
                    }
                    const file = reusable ? old.file : `${dir}${partFileName(stem, i, stamp)}`;
                    if (!reusable) {
                        batchFiles.push({ path: file, kind: 'text', content: text });
                        preconditions.push({ path: file, expectedSha: null });
                    }
                    parts.push({ file, start, count: segment.length, sha });
                    start += segment.length;
                }
                const metaText = JSON.stringify(header);
                const metaSha = await sha1Text(metaText);
                let sameMeta = Boolean(oldManifestAtBase?.metaSha === metaSha && oldManifestAtBase.metaFile);
                if (sameMeta) {
                    sameMeta = await isReusableAtBase(dir + oldManifestAtBase.metaFile, metaText, metaSha);
                }
                const metaFile = sameMeta ? oldManifestAtBase.metaFile : `${stem}.meta.${stamp}.json`;
                if (!sameMeta) {
                    batchFiles.push({ path: dir + metaFile, kind: 'text', content: metaText });
                    preconditions.push({ path: dir + metaFile, expectedSha: null });
                }
                const manifest = { v: 3, parts, total: msgLines.length, metaFile, metaSha, mtime: new Date().toISOString() };
                batchFiles.push({ path: manifestPath, kind: 'text', content: JSON.stringify(manifest, null, 2) });

                // Atomically garbage-collect superseded parts/meta from oldManifest in the same commit.
                const used = new Set([...parts.map((part) => part.file), dir + metaFile]);
                const oldFiles = (oldManifestAtBase?.parts || []).map((part) => part.file);
                if (oldManifestAtBase?.metaFile) oldFiles.push(dir + oldManifestAtBase.metaFile);
                for (const oldFile of oldFiles) {
                    if (used.has(oldFile)) continue;
                    batchFiles.push({ path: oldFile, kind: 'delete' });
                }

                if (prepareBase) return { batchFiles, preconditions };
                try {
                    const res = await transport.commitBatch({
                        baseSnapshot: base,
                        message: `${message} (atomic chat)`,
                        files: batchFiles,
                        inlineChatText: batchFiles.length <= 20,
                        checkTarget: current?.checkTarget,
                        preconditions,
                        allowLargeSingleObject: true,
                    });
                    if (res && res.applied) {
                        return (res.fileShas && res.fileShas[manifestPath]) || '';
                    }
                } catch (batchErr) {
                    if (batchErr && (batchErr.code === 'BATCH_EMPTY_REPO' || batchErr.code === 'BATCH_DISABLED' || batchErr.code === 'BATCH_LIMIT_EXCEEDED')) {
                        useSingleFallback = true;
                        break;
                    }
                    if (isBatchAmbiguousError(batchErr)) {
                        throw batchErr;
                    }
                    if (isBatchFallbackableError(batchErr)) {
                        // Rule 3, 4, 5: Never rebase! Re-read fresh manifestPath & legacy; if either changed => conflict immediately.
                        const freshMan = await transport.getText(manifestPath);
                        const freshManSame = (freshMan?.content ?? null) === (previousAtBase?.content ?? null)
                            && (freshMan?.sha ?? null) === (previousAtBase?.sha ?? null);
                        let freshLegacySame = true;
                        if (!previousAtBase) {
                            const freshLegacy = await csCfShaOnly(chatPath, () => transport.getText(chatPath));
                            freshLegacySame = (freshLegacy?.sha ?? null) === legacyShaAtBase;
                        }
                        if (!freshManSame || !freshLegacySame || batchAttempt >= 1) {
                            throw conflict();
                        }
                        // Unrelated file moved HEAD while this chat remained strictly untouched: replan from fresh base once.
                        continue;
                    }
                    throw batchErr;
                }
            }
            if (!useSingleFallback) {
                throw conflict();
            }
        }
        current?.checkTarget();
        if (prepareBase) throw new Error('批量上传已关闭，已停止准备聊天');

        const previous = await transport.getText(manifestPath);
        const prevTombstone = previous ? parseDeletingChatManifest(chatPath, previous) : null;
        if (prevTombstone) {
            // Tombstone mutual exclusion: any stale writer holding a pre-delete snapshot MUST fail immediately.
            // A fresh writer (expectedCloud === null or undefined) may atomically CAS-replace the tombstone
            // with ZERO part/meta reuse (oldManifest = null), keeping all new files strictly disjoint from the old delete task.
            if (expectedCloud !== undefined && expectedCloud !== null) throw conflict();
        } else if (expectedCloud !== undefined && (previous?.content ?? null) !== (expectedCloud?.manifestText ?? null)) {
            throw conflict();
        }
        const oldManifest = (previous && !prevTombstone) ? parseCloudChatManifest(chatPath, previous) : null;
        const legacy = !previous ? await csCfShaOnly(chatPath, () => transport.getText(chatPath)) : null;
        if (expectedCloud !== undefined && !previous && (legacy?.sha ?? null) !== (expectedCloud?.sha ?? null)) throw conflict();
        // Unified single authoritative commit pointer (manifestPath) for all chat sizes:
        // prevents short (.jsonl) vs segmented (.manifest.json) split-brain races across 199/200-floor or 1 MiB boundaries,
        // while keeping full read compatibility with legacy whole-file chats and preserving legacy files on interrupted upgrade.
        const manifestOpts = previous
            ? { requireConditional: true, expectedCommitId: previous.lastCommitId, sha: previous.sha }
            : { createOnly: true, requireConditional: true };
        if (typeof transport.assertWritePrecondition === 'function') {
            transport.assertWritePrecondition(manifestPath, manifestOpts);
        }
        const stamp = `${Date.now()}${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
        const segs = splitChatSegmentsBySize(msgLines, segTargetBytes);
        const parts = [];
        let start = 0;
        for (const [i, segment] of segs.entries()) {
            const text = segment.join('\n');
            const sha = await sha1Text(text);
            const old = oldManifest?.parts[i];
            let reusable = false;
            if (old && old.sha === sha && old.file) {
                reusable = await isReusableCloudText(old.file, text, sha);
            }
            const file = reusable ? old.file : `${dir}${partFileName(stem, i, stamp)}`;
            if (!reusable) await transport.putText(file, text, undefined, `${message} part ${i + 1}`);
            parts.push({ file, start, count: segment.length, sha });
            start += segment.length;
        }
        const metaText = JSON.stringify(header);
        const metaSha = await sha1Text(metaText);
        let sameMeta = Boolean(oldManifest?.metaSha === metaSha && oldManifest.metaFile);
        if (sameMeta) {
            sameMeta = await isReusableCloudText(dir + oldManifest.metaFile, metaText, metaSha);
        }
        const metaFile = sameMeta ? oldManifest.metaFile : `${stem}.meta.${stamp}.json`;
        if (!sameMeta) await transport.putText(dir + metaFile, metaText, undefined, `${message} (meta)`);
        const manifest = { v: 3, parts, total: msgLines.length, metaFile, metaSha, mtime: new Date().toISOString() };
        const latest = await transport.getText(manifestPath);
        if ((latest?.content ?? null) !== (previous?.content ?? null)) throw conflict();
        if (!previous) {
            const currentLegacy = await csCfShaOnly(chatPath, () => transport.getText(chatPath));
            if ((currentLegacy?.sha ?? null) !== (legacy?.sha ?? null)) throw conflict();
        }
        const result = await transport.putText(manifestPath, JSON.stringify(manifest, null, 2), previous?.sha, `${message} (manifest)`, manifestOpts);
        const used = new Set([...parts.map((part) => part.file), dir + metaFile]);
        const oldFiles = (oldManifest?.parts || []).map((part) => part.file);
        if (oldManifest?.metaFile) oldFiles.push(dir + oldManifest.metaFile);
        for (const file of oldFiles) {
            if (used.has(file)) continue;
            try {
                const old = await csCfShaOnly(file, () => transport.getText(file));
                if (old) await transport.deleteFile(file, old.sha, 'clean previous chat segment');
            } catch (error) {
                recordDiag('warn', 'chat-gc', '已提交聊天，旧分段稍后可清理', { file, error: String((error && error.message) || error) });
                try { console.warn('[chat-sync] 已提交聊天，旧分段稍后可清理', error); } catch { }
            }
        }
        return result;
    }

    async function __cleanupSegmentFiles(chatPath, keepParts, protectedPaths = null) {
        try {
            const dir = chatPath.slice(0, chatPath.lastIndexOf('/') + 1);
            const stem = String(chatPath).replace(/\.jsonl$/i, '').split('/').pop();
            const entries = await transport.listEntries(dir);
            const keep = new Set((keepParts || []).map((x) => x.file.split('/').pop()));
            const prot = protectedPaths instanceof Set ? protectedPaths : null;
            for (const e of entries) {
                if (e.type !== 'file') continue;
                if (prot && (prot.has(e.path) || prot.has(e.name))) continue;
                const isPart = e.name.startsWith(stem + '.p') && /^\d+\.jsonl$/i.test(e.name.slice(stem.length + 2));
                const isMf = e.name === stem + '.manifest.json';
                const isMeta = e.name.startsWith(stem + '.meta') && /^(?:\.[a-z0-9]+)?\.json$/i.test(e.name.slice(stem.length + 5));
                if (!isPart && !isMf && !isMeta) continue;
                if (keepParts && isPart && keep.has(e.name)) continue;
                if (keepParts && isMf) continue;
                if (keepParts && e.name === stem + '.meta.json') continue;
                await transport.deleteFile(e.path, e.sha, 'clean segment file ' + e.name);
            }
        } catch (e) {
            recordDiag('warn', 'chat-gc', '清理分段文件失败', { chatPath, error: String((e && e.message) || e) });
            try { console.warn('[chat-sync] 清理分段文件失败', e); } catch { }
        }
    }

    function syncMapFor(charName) {
        if (!settings.syncMap) settings.syncMap = {};
        if (!settings.syncMap[charName]) settings.syncMap[charName] = {};
        return settings.syncMap[charName];
    }

    function localNameOf(charName, cloudPath) {
        return syncMapFor(charName)[cloudPath];
    }

    function setLocalName(charName, cloudPath, localName) {
        if (!localName) return;
        syncMapFor(charName)[cloudPath] = localName;
        if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced();
    }

    function cloudPathOfLocal(charName, localName) {
        const map = syncMapFor(charName);
        for (const [p, ln] of Object.entries(map)) {
            if (String(ln || '').toLowerCase() === String(localName || '').toLowerCase()) return p;
        }
        return null;
    }

    function planPushTargets(charName, localFileNames) {
        const plans = [];
        const seenPaths = new Set();
        for (const ln of localFileNames) {
            const existing = cloudPathOfLocal(charName, ln);
            const p = existing || `sync/${charName}/chats/${ln.replace(/[\\/]/g, '_')}`;
            if (existing) {
                if (!seenPaths.has(p)) { plans.push({ localName: ln, path: p, mapped: true }); seenPaths.add(p); }
            } else {
                plans.push({ localName: ln, path: p, mapped: false });
                seenPaths.add(p);
            }
        }
        return plans;
    }

    async function listCloudChatFiles(charName) {
        const entries = await cachedListEntries(`sync/${charName}/chats`);
        const stems = new Set();
        for (const entry of entries) {
            if (entry?.type !== 'file') continue;
            const name = String(entry.name || '');
            if (/\.manifest\.json$/i.test(name)) stems.add(name.replace(/\.manifest\.json$/i, ''));
            else if (/\.jsonl$/i.test(name) && !/\.p\d+\.jsonl$/i.test(name)) stems.add(name.replace(/\.jsonl$/i, ''));
        }
        return [...stems].map((stem) => stem + '.jsonl');
    }

    async function mergeCloudChatList(charName, names) {
        if (!charName || !names.length) return;
        const path = `sync/${charName}/chat-list.json`;
        let current = await transport.getText(path, { allowTreeMiss: true });
        for (let attempt = 0; ; attempt++) {
            const prior = current ? JSON.parse(current.content) : {};
            if (current && !Array.isArray(prior?.files)) {
                throw new SyncError('云端聊天列表损坏，聊天文件已单独保存', { category: 'integrity', path });
            }
            const files = [...new Set([...(prior.files || []), ...names])];
            if (current && files.length === prior.files.length) return;
            try {
                const putOpts = current
                    ? { requireConditional: true, ...(current.lastCommitId ? { expectedCommitId: current.lastCommitId } : {}), sha: current.sha }
                    : undefined;
                const sha = putOpts
                    ? await transport.putText(path, JSON.stringify({ ...prior, files }, null, 2), current?.sha, 'chat list', putOpts)
                    : await transport.putText(path, JSON.stringify({ ...prior, files }, null, 2), current?.sha, 'chat list');
                if (sha) {
                    settings.lastCloudSha = settings.lastCloudSha || {};
                    settings.lastCloudSha[path] = sha;
                }
                return;
            } catch (error) {
                if (attempt >= 3) throw error;
                const latest = await transport.getText(path);
                const same = (latest?.content ?? null) === (current?.content ?? null)
                    && (latest?.sha ?? null) === (current?.sha ?? null)
                    && (latest?.lastCommitId ?? null) === (current?.lastCommitId ?? null);
                if (same) throw error;
                current = latest;
            }
        }
    }

    async function upsertCloudChatList(charName, cloudName, avatar = '') {
        await mergeCloudChatList(charName, [cloudName]);
        if (avatar && typeof getCardIdForAvatar === 'function' && typeof setChatOwner === 'function') {
            try {
                const card = await getCardIdForAvatar(charName, avatar);
                if (card) await setChatOwner(charName, cloudName, card);
            } catch (error) {
                recordDiag('warn', 'chat-owner', '记录聊天归属失败', { error: String((error && error.message) || error) });
                try { console.warn('[chat-sync] 记录聊天归属失败', error); } catch { }
            }
        }
    }

    async function saveCloudChatCopy(charName, cloudPath, cloud, avatar) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const suffix = Math.random().toString(36).slice(2, 9);
        const copyPath = cloudPath.replace(/\.jsonl$/i, `-另行保存-${stamp}-${suffix}.jsonl`);
        await putCloudChat(copyPath, cloud.content, 'preserve cloud chat before conflict resolution', null);
        await upsertCloudChatList(charName, copyPath.split('/').pop(), avatar);
    }

    return {
        readCloudChatHeader,
        readCloudChatPart,
        readCloudChatSnapshot,
        getCloudChat,
        getCloudChatSmart,
        putCloudChat,
        putNewChatGroup,
        __cleanupSegmentFiles,
        syncMapFor,
        localNameOf,
        setLocalName,
        cloudPathOfLocal,
        planPushTargets,
        listCloudChatFiles,
        mergeCloudChatList,
        upsertCloudChatList,
        saveCloudChatCopy,
    };
}
