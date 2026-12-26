// st-chat-sync / src/transport/github-batch.js
// GitHub Git Data API atomic batch publisher (zero DOM dependency).
// Enforces all 8 safety invariants:
//   1. Plans & preconditions pinned to ONE explicit baseCommitSha + baseTreeSha + branch.
//   2. Incremental tree only (always sets base_tree; never rebuilds/overwrites untouched repo paths).
//   3. Invalidates ghTree cache on failure/conflict so callers re-fetch fresh remote state.
//   4. Never bypasses business conflict checks (callers re-run full conflict checks on fallback).
//   5. Never rebases an old write plan onto a newer commit (422/moved-head aborts & returns conflict).
//      Note on GitHub REST PATCH /git/refs protocol boundary:
//        GitHub's REST endpoint only accepts { sha, force: false } and has NO expectedOldSha CAS parameter.
//        Our pre-PATCH GET /git/ref check blocks any branch movement or force-rewind occurring before that read,
//        and force:false atomically rejects normal concurrent commits (422). However, an external force-push
//        rewinding the branch to an ancestor of baseCommitSha *after* the pre-PATCH read and *before* PATCH
//        arrives at GitHub remains a known REST API protocol limitation (fast-forward check succeeds from ancestor).
//   6. Resolves lost-ack on PATCH /git/refs via GET /git/ref + GET /compare BEFORE any fallback;
//      if probe itself fails, returns BATCH_REF_AMBIGUOUS (never silently overwrites).
//   7. Callers update local sync baselines ONLY after confirmed applied: true.
//   8. Experimental toggle (settings.ghBatchCommit === true) + automatic Contents API fallback
//      when disabled, on non-GitHub backends, on empty 0-commit repositories, or when a single
//      object exceeds hard transaction bounds (GH_BATCH_LARGE_MAX_FILES / GH_BATCH_LARGE_MAX_BYTES).

import { SyncError, recordDiag, extractSafeErrorMeta } from '../shared/errors.js?b=0.15.4';
import { b64Encode, b64Decode, gitBlobSha } from '../shared/codec.js?b=0.15.4';

export const GH_BATCH_MAX_FILES = 20;
export const GH_BATCH_MAX_BYTES = 16 * 1024 * 1024;
export const GH_BATCH_LARGE_MAX_FILES = 128;
export const GH_BATCH_LARGE_MAX_BYTES = 64 * 1024 * 1024;
export const GH_BATCH_DEFAULT_CONCURRENCY = 1;
export const GH_BATCH_MAX_CONCURRENCY = 2;
const BRANCH_CACHE_TTL_MS = 10 * 60 * 1000;
const HEX40_RE = /^[0-9a-f]{40}$/i;

function isHex40(v) {
    return typeof v === 'string' && HEX40_RE.test(v);
}

function normalizeRepoPath(p) {
    const s = String(p || '').replace(/\\/g, '/').trim();
    if (!s || s.startsWith('/') || s.endsWith('/') || s.includes('//') || /[\r\n\0]/.test(s)) {
        return '';
    }
    const segs = s.split('/');
    for (const seg of segs) {
        if (!seg || seg === '.' || seg === '..') return '';
    }
    return s;
}

function encRefSegment(branch) {
    return String(branch || '').split('/').map(encodeURIComponent).join('/');
}

function b64ToBytes(cleanB64) {
    const clean = String(cleanB64 || '').replace(/\s/g, '');
    if (!clean) return new Uint8Array(0);
    const bin = atob(clean);
    const len = bin.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function utf8Bytes(text) {
    return new TextEncoder().encode(String(text === undefined || text === null ? '' : text));
}

function sanitizeDiagPath(p) {
    // Never leak character names / chat titles / private filenames into diagnostic payloads.
    const s = String(p || '');
    if (!s) return '';
    const segs = s.split('/');
    if (segs.length <= 1) return '[root-file]';
    return `${segs[0]}/[${segs.length - 1} segs]`;
}

export function createGitHubBatchPublisher({
    bindCommitProgress,
    settings,
    gitBackend,
    evictChatsDirOf,
}) {
    let __branchCache = { repoKey: '', branch: '', ts: 0 };
    const secrets = () => [settings && settings.token];

    function repoApiBase() {
        return `${gitBackend.base}/repos/${settings.owner}/${settings.repo}`;
    }

    function isEnabled(group = false) {
        return Boolean(
            gitBackend
            && typeof gitBackend.isGithub === 'function'
            && gitBackend.isGithub()
            && settings
            && (settings.ghBatchCommit === true || (group === true && settings.ghBatchCommit === "auto"))
        );
    }

    function clearCache() {
        __branchCache = { repoKey: '', branch: '', ts: 0 };
    }

    async function rawFetch(absUrl, opts = {}) {
        const method = opts.method || 'GET';
        const body = opts.body;
        const bodyLen = typeof body === 'string' ? body.length : 0;
        const timeout = opts.timeout || (bodyLen > 2 * 1024 * 1024 ? 180000 : 45000);
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeout);
        try {
            const r = await gitBackend.fetchWrapped(absUrl, {
                method,
                headers: gitBackend.auth(),
                body,
                cache: 'no-store',
                signal: ctl.signal,
            });
            if (typeof gitBackend.captureQuota === 'function') gitBackend.captureQuota(r);
            return r;
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchJsonChecked(absUrl, opts = {}) {
        const method = opts.method || 'GET';
        const allow404 = Boolean(opts.allow404);
        const allow409 = Boolean(opts.allow409);
        const maxTry = Number(opts.maxTry) || (method === 'GET' && !opts.noRetry ? 3 : 1);
        let r = null;
        let lastErr = null;
        for (let attempt = 0; attempt < maxTry; attempt++) {
            try {
                r = await rawFetch(absUrl, opts);
            } catch (e) {
                lastErr = e;
                r = null;
                if (e && e.name === 'AbortError') break;
                if (attempt < maxTry - 1) {
                    await new Promise((rs) => setTimeout(rs, 1000));
                    continue;
                }
                break;
            }
            if (r.ok || (allow404 && r.status === 404) || (allow409 && r.status === 409)) break;
            const retryable = (opts.retryOnRateLimit || method === 'GET')
                && (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504 || (r.status === 403 && gitBackend.isRateLimit(r)));
            if (!retryable || attempt >= maxTry - 1) break;
            const waitMs = Math.min(15000, Math.max(800, gitBackend.retryWaitMs(r)));
            await new Promise((rs) => setTimeout(rs, waitMs));
        }
        if (!r) {
            throw lastErr || new SyncError('GitHub 批量接口网络请求失败', { category: 'network', retryable: true });
        }
        if ((allow404 && r.status === 404) || (allow409 && r.status === 409)) {
            return { status: r.status, ok: false, json: null, response: r };
        }
        if (!r.ok) {
            const txt = await r.clone().text().catch(() => '');
            throw gitBackend.errOf(r, opts.diagLabel || 'git-data', txt);
        }
        const json = await r.json().catch(() => null);
        return { status: r.status, ok: true, json, response: r };
    }

    async function getDefaultBranch(opts = {}) {
        const repoKey = gitBackend.ghRepoKey();
        const now = Date.now();
        if (!opts.fresh && __branchCache.repoKey === repoKey && __branchCache.branch && (now - __branchCache.ts) < BRANCH_CACHE_TTL_MS) {
            return __branchCache.branch;
        }
        const res = await fetchJsonChecked(repoApiBase(), { method: 'GET', diagLabel: 'repo-meta' });
        const branch = res.json && typeof res.json.default_branch === 'string' ? res.json.default_branch.trim() : '';
        if (!branch) {
            throw new SyncError('无法获取 GitHub 仓库默认分支名', { category: 'integrity', code: 'BATCH_NO_BRANCH' });
        }
        __branchCache = { repoKey, branch, ts: Date.now() };
        return branch;
    }

    async function getLiveHeadSha(branch) {
        const refUrl = `${repoApiBase()}/git/ref/heads/${encRefSegment(branch)}`;
        const res = await fetchJsonChecked(refUrl, { method: 'GET', allow404: true, allow409: true, diagLabel: 'git-ref' });
        if (!res.ok) {
            return { emptyRepo: true, status: res.status, headSha: null };
        }
        const sha = res.json && res.json.object ? res.json.object.sha : '';
        if (!isHex40(sha)) {
            throw new SyncError('GitHub 返回的分支头提交号无效', { category: 'integrity', code: 'BATCH_INVALID_REF' });
        }
        return { emptyRepo: false, status: res.status, headSha: String(sha).toLowerCase() };
    }

    async function captureBatchBase(opts = {}) {
        const allowGroup = opts?.group === true;
        if (!isEnabled(allowGroup)) {
            return { disabled: true, emptyRepo: false };
        }
        const branch = (opts && opts.branch) ? String(opts.branch).trim() : await getDefaultBranch({ fresh: Boolean(opts && opts.freshBranch) });
        const head = await getLiveHeadSha(branch);
        if (head.emptyRepo) {
            return {
                emptyRepo: true,
                branch,
                repoKey: gitBackend.ghRepoKey(),
                baseCommitSha: null,
                baseTreeSha: null,
                treeComplete: false,
                treeMap: null,
            };
        }
        const baseCommitSha = head.headSha;
        const commitUrl = `${repoApiBase()}/git/commits/${encodeURIComponent(baseCommitSha)}`;
        const commitRes = await fetchJsonChecked(commitUrl, { method: 'GET', diagLabel: 'git-commit' });
        const baseTreeSha = commitRes.json && commitRes.json.tree ? commitRes.json.tree.sha : '';
        if (!isHex40(baseTreeSha)) {
            throw new SyncError('GitHub 返回的基准提交目录树摘要无效', { category: 'integrity', code: 'BATCH_INVALID_COMMIT' });
        }
        let treeComplete = false;
        let treeMap = null;
        if (!opts?.skipTree && !opts?.scopedChat) {
            try {
                const treeUrl = `${repoApiBase()}/git/trees/${encodeURIComponent(baseTreeSha)}?recursive=1`;
                const treeRes = await fetchJsonChecked(treeUrl, { method: 'GET', diagLabel: 'git-tree-base' });
                const j = treeRes.json;
                if (j && typeof j === 'object' && !Array.isArray(j) && Array.isArray(j.tree) && j.truncated === false) {
                    const m = new Map();
                    let valid = true;
                    for (const item of j.tree) {
                        if (!item || typeof item !== 'object' || typeof item.path !== 'string' || !item.path) { valid = false; break; }
                        if (item.type !== 'blob' && item.type !== 'tree' && item.type !== 'commit') { valid = false; break; }
                        if (item.type === 'blob' && !isHex40(item.sha)) { valid = false; break; }
                        m.set(item.path, {
                            type: item.type,
                            sha: item.sha ? String(item.sha).toLowerCase() : '',
                            size: Number(item.size) || 0,
                        });
                    }
                    if (valid) {
                        treeComplete = true;
                        treeMap = m;
                    }
                }
            } catch (treeErr) {
                recordDiag('info', 'gh-batch-tree', '基准目录树不可用，将按固定提交逐路径核验', extractSafeErrorMeta(treeErr), secrets());
            }
        }
        return {
            emptyRepo: false,
            branch,
            repoKey: gitBackend.ghRepoKey(),
            baseCommitSha,
            baseTreeSha: String(baseTreeSha).toLowerCase(),
            treeComplete,
            scopedChat: opts?.scopedChat === true,
            treeMap,
        };
    }

    // Read only directories along this path, pinned to immutable tree IDs.
    // Keep partial results separate from a complete repository snapshot.
    const chatTrees = new Map();
    async function chatEntry(root, path) {
        let sha = root;
        const segments = path.split('/');
        for (let i = 0; i < segments.length; i++) {
            const key = gitBackend.ghRepoKey() + '|' + sha;
            let entries = chatTrees.get(key);
            if (!entries) {
                const {json} = await fetchJsonChecked(repoApiBase()+'/git/trees/'+sha,{method:'GET',diagLabel:'chat-directory'});
                const invalid = () => new SyncError('无法完整核对聊天目录，已停止上传',{category:'integrity',code:'BATCH_CHAT_VERIFY'});
                if (json?.sha !== sha || json.truncated !== false || !Array.isArray(json.tree)) throw invalid();
                entries = new Map();
                for (const e of json.tree) {
                    if (!e || typeof e.path !== 'string' || !e.path || e.path.includes('/') || entries.has(e.path)
                        || !isHex40(e.sha) || !['tree','blob','commit'].includes(e.type)) throw invalid();
                    entries.set(e.path,e);
                }
                if (entries.size <= 2048) {
                    if (chatTrees.size >= 12) chatTrees.delete(chatTrees.keys().next().value);
                    chatTrees.set(key,entries);
                }
            }
            const entry = entries.get(segments[i]);
            if (!entry || i === segments.length-1) return entry;
            if (entry.type !== 'tree') throw new SyncError('聊天目录已被其他文件占用',{category:'conflict',code:'BATCH_CHAT_VERIFY'});
            sha = entry.sha;
        }
    }

    async function getMetaAtBase(base, path) {
        const norm = normalizeRepoPath(path);
        if (!norm) throw new SyncError('文件路径无效', { category: 'integrity', code: 'BATCH_INVALID_PATH' });
        if (base?.scopedChat) {
            const e = await chatEntry(base.baseTreeSha,norm);
            return e ? {exists:true,type:e.type,sha:e.sha,size:Number(e.size)||0} : {exists:false,type:null,sha:null,size:0};
        }
        if (base && base.treeComplete && base.treeMap instanceof Map) {
            const e = base.treeMap.get(norm);
            if (!e) return { exists: false, type: null, sha: null, size: 0 };
            return { exists: true, type: e.type, sha: e.sha || null, size: Number(e.size) || 0 };
        }
        const url = `${repoApiBase()}/contents/${gitBackend.encPath(norm)}?ref=${encodeURIComponent(base.baseCommitSha)}`;
        const res = await fetchJsonChecked(url, { method: 'GET', allow404: true, diagLabel: 'contents-at-ref' });
        if (!res.ok) return { exists: false, type: null, sha: null, size: 0 };
        if (Array.isArray(res.json)) return { exists: true, type: 'tree', sha: null, size: 0 };
        if (!res.json || typeof res.json !== 'object' || !isHex40(res.json.sha)) {
            throw new SyncError('GitHub 固定提交文件元数据无效', { category: 'integrity', code: 'BATCH_INVALID_META' });
        }
        return {
            exists: true,
            type: res.json.type === 'dir' ? 'tree' : 'blob',
            sha: String(res.json.sha).toLowerCase(),
            size: Number(res.json.size) || 0,
        };
    }

    async function readTextAtBase(base, path, metaHint = null) {
        const norm = normalizeRepoPath(path);
        if (!norm) throw new SyncError('文件路径无效', { category: 'integrity', code: 'BATCH_INVALID_PATH' });
        const meta = metaHint || await getMetaAtBase(base, norm);
        if (!meta || !meta.exists) return null;
        if (meta.type !== 'blob' || !isHex40(meta.sha)) {
            throw new SyncError('云端目标不是有效文件', { category: 'integrity', code: 'BATCH_NOT_BLOB' });
        }
        const blobUrl = `${repoApiBase()}/git/blobs/${encodeURIComponent(meta.sha)}`;
        const blobTimeout = Number(meta.size) > 2 * 1024 * 1024 ? 180000 : 45000;
        const res = await fetchJsonChecked(blobUrl, { method: 'GET', timeout: blobTimeout, diagLabel: 'git-blob-read' });
        const blob = res.json;
        if (!blob || blob.encoding !== 'base64' || typeof blob.content !== 'string' || (!blob.content && blob.size !== 0)) {
            throw new SyncError('GitHub 返回的文件对象内容无效', { category: 'integrity', code: 'BATCH_INVALID_BLOB' });
        }
        return { content: b64Decode(blob.content), sha: meta.sha };
    }

    async function verifyPreconditionsAtBase(base, preconditions) {
        if (!Array.isArray(preconditions) || !preconditions.length) return;
        for (const pre of preconditions) {
            if (!pre || typeof pre !== 'object') {
                throw new SyncError('批量前置条件格式无效', { category: 'integrity', code: 'BATCH_INVALID_PRECONDITION' });
            }
            const norm = normalizeRepoPath(pre.path);
            if (!norm) {
                throw new SyncError('批量前置条件路径无效', { category: 'integrity', code: 'BATCH_INVALID_PRECONDITION' });
            }
            const meta = await getMetaAtBase(base, norm);
            if (pre.expectedSha === null) {
                if (meta.exists) {
                    gitBackend.invalidateGhTree();
                    throw new SyncError('云端目标文件已被另一端抢先创建，已中止本次批量提交', {
                        category: 'conflict',
                        code: 'BATCH_PRECONDITION_FAILED',
                        status: 409,
                        path: norm,
                    });
                }
            } else if (typeof pre.expectedSha === 'string' && isHex40(pre.expectedSha)) {
                if (!meta.exists || meta.type !== 'blob' || !meta.sha || meta.sha.toLowerCase() !== pre.expectedSha.toLowerCase()) {
                    gitBackend.invalidateGhTree();
                    throw new SyncError('云端文件版本在批量提交前已被另一端修改，已中止覆盖以保护新版', {
                        category: 'conflict',
                        code: 'BATCH_PRECONDITION_FAILED',
                        status: 409,
                        path: norm,
                    });
                }
            } else {
                throw new SyncError('批量前置条件版本摘要无效', { category: 'integrity', code: 'BATCH_INVALID_PRECONDITION' });
            }
        }
    }

    async function createBlobVerified(rawBase64, expectedSha, diagPath) {
        const blobUrl = `${repoApiBase()}/git/blobs`;
        const body = JSON.stringify({ content: rawBase64, encoding: 'base64' });
        const res = await fetchJsonChecked(blobUrl, {
            method: 'POST',
            body,
            maxTry: 3,
            retryOnRateLimit: true,
            diagLabel: 'git-blob-create',
        });
        const gotSha = res.json && typeof res.json.sha === 'string' ? res.json.sha.toLowerCase() : '';
        if (!isHex40(gotSha) || gotSha !== String(expectedSha).toLowerCase()) {
            gitBackend.invalidateGhTree();
            throw new SyncError('GitHub 创建文件对象返回校验值不匹配，已中止提交', {
                category: 'integrity',
                code: 'BATCH_BLOB_SHA_MISMATCH',
                diagPath: sanitizeDiagPath(diagPath),
            });
        }
        return gotSha;
    }

    async function probeRefOutcome(branch, baseCommitSha, newCommitSha) {
        let head;
        try {
            head = await getLiveHeadSha(branch);
        } catch (probeErr) {
            return { state: 'ambiguous', reason: 'ref_probe_failed', error: probeErr };
        }
        if (head.emptyRepo || !isHex40(head.headSha)) {
            return { state: 'ambiguous', reason: 'ref_probe_empty_or_invalid' };
        }
        const liveSha = head.headSha.toLowerCase();
        const wantSha = String(newCommitSha).toLowerCase();
        const oldSha = String(baseCommitSha).toLowerCase();
        if (liveSha === wantSha) {
            return { state: 'applied', headSha: liveSha, via: 'ref_exact' };
        }
        if (liveSha === oldSha) {
            return { state: 'not_applied', headSha: liveSha, via: 'ref_unchanged' };
        }
        // Branch moved to another commit: use GitHub /compare/{newCommitSha}...{liveSha}
        // to prove whether newCommitSha is an ancestor of liveSha (ahead/identical => applied;
        // diverged/behind => not applied).
        try {
            const cmpUrl = `${repoApiBase()}/compare/${encodeURIComponent(wantSha)}...${encodeURIComponent(liveSha)}`;
            const cmpRes = await fetchJsonChecked(cmpUrl, { method: 'GET', diagLabel: 'git-compare' });
            const st = cmpRes.json && typeof cmpRes.json.status === 'string' ? cmpRes.json.status.toLowerCase() : '';
            if (st === 'ahead' || st === 'identical') {
                return { state: 'applied', headSha: liveSha, via: `compare_${st}` };
            }
            if (st === 'diverged' || st === 'behind') {
                return { state: 'conflict', headSha: liveSha, via: `compare_${st}` };
            }
            return { state: 'ambiguous', reason: `compare_unknown_status_${st}` };
        } catch (cmpErr) {
            return { state: 'ambiguous', reason: 'compare_probe_failed', error: cmpErr };
        }
    }

    async function commitBatch(plan) {
        let observer;
        try { observer = bindCommitProgress?.(); } catch { }
        const report = value => { try { observer?.(value); } catch { } };
        try { return await publish(plan,report); }
        finally { report(''); }
    }

    async function publish(plan,report) {
        report('正在核对云端版本');
        const checkTarget = () => plan?.checkTarget?.();
        if (!isEnabled(plan?.group === true && !!plan.baseSnapshot)) {
            throw new SyncError('GitHub 批量提交未启用', { category: 'unknown', code: 'BATCH_DISABLED', fallbackSingle: true });
        }
        if (!plan || !Array.isArray(plan.files) || !plan.files.length) {
            throw new SyncError('批量提交计划为空', { category: 'integrity', code: 'BATCH_EMPTY_PLAN' });
        }
        const allowLargeSingleObject = Boolean(plan.allowLargeSingleObject);
        const hardMaxFiles = allowLargeSingleObject ? GH_BATCH_LARGE_MAX_FILES : GH_BATCH_MAX_FILES;
        const hardMaxBytes = allowLargeSingleObject ? GH_BATCH_LARGE_MAX_BYTES : GH_BATCH_MAX_BYTES;
        const reqMaxFiles = Number(plan.maxFiles);
        const reqMaxBytes = Number(plan.maxBytes);
        const maxFiles = (Number.isFinite(reqMaxFiles) && reqMaxFiles > 0) ? Math.min(reqMaxFiles, hardMaxFiles) : hardMaxFiles;
        const maxBytes = (Number.isFinite(reqMaxBytes) && reqMaxBytes > 0) ? Math.min(reqMaxBytes, hardMaxBytes) : hardMaxBytes;
        if (plan.files.length > maxFiles) {
            throw new SyncError(`单次批量提交文件数超限（${plan.files.length} > ${maxFiles}）`, {
                category: 'integrity', code: 'BATCH_LIMIT_EXCEEDED', fallbackSingle: true, limit: maxFiles, actual: plan.files.length,
            });
        }
        if (Array.isArray(plan.preconditions) && plan.preconditions.length > hardMaxFiles * 2) {
            throw new SyncError(`单次批量提交前置条件数量超限（${plan.preconditions.length} > ${hardMaxFiles * 2}）`, {
                category: 'integrity', code: 'BATCH_LIMIT_EXCEEDED', fallbackSingle: true, limit: hardMaxFiles * 2, actual: plan.preconditions.length,
            });
        }

        // Normalize and validate file operations + compute deterministic expected blob SHAs upfront.
        // Reject oversized payloads BEFORE making any GitHub API call (0 GET / 0 POST /git/blobs).
        const seenPaths = new Set();
        const prepared = [];
        let totalRawBytes = 0;
        for (const f of plan.files) {
            if (!f || typeof f !== 'object') throw new SyncError('批量文件项无效', { category: 'integrity', code: 'BATCH_INVALID_FILE' });
            const norm = normalizeRepoPath(f.path);
            if (!norm) throw new SyncError('批量文件路径无效', { category: 'integrity', code: 'BATCH_INVALID_PATH' });
            if (seenPaths.has(norm)) throw new SyncError('批量提交包含重复路径', { category: 'integrity', code: 'BATCH_DUPLICATE_PATH', path: norm });
            seenPaths.add(norm);
            if (f.kind === 'delete') {
                prepared.push({ path: norm, kind: 'delete' });
            } else if (f.kind === 'text') {
                const bytes = utf8Bytes(f.content);
                totalRawBytes += bytes.byteLength;
                if (totalRawBytes > maxBytes) {
                    throw new SyncError(`单次批量提交体积超限（${totalRawBytes} > ${maxBytes}）`, {
                        category: 'integrity', code: 'BATCH_LIMIT_EXCEEDED', fallbackSingle: true, limit: maxBytes, actual: totalRawBytes,
                    });
                }
                const expectedSha = (await gitBlobSha(bytes)).toLowerCase();
                const rawB64 = b64Encode(String(f.content === undefined || f.content === null ? '' : f.content));
                prepared.push({ path: norm, kind: 'text', rawB64, expectedSha, byteLength: bytes.byteLength,
                    inline: plan.inlineChatText === true && typeof f.content === 'string' ? f.content : undefined });
            } else if (f.kind === 'base64') {
                const cleanB64 = String(f.content || '').replace(/\s/g, '');
                const estBytes = Math.floor((cleanB64.length * 3) / 4);
                if ((totalRawBytes + estBytes) > maxBytes) {
                    const realLen = b64ToBytes(cleanB64).byteLength;
                    if ((totalRawBytes + realLen) > maxBytes) {
                        throw new SyncError(`单次批量提交体积超限（${totalRawBytes + realLen} > ${maxBytes}）`, {
                            category: 'integrity', code: 'BATCH_LIMIT_EXCEEDED', fallbackSingle: true, limit: maxBytes, actual: totalRawBytes + realLen,
                        });
                    }
                }
                const bytes = b64ToBytes(cleanB64);
                totalRawBytes += bytes.byteLength;
                if (totalRawBytes > maxBytes) {
                    throw new SyncError(`单次批量提交体积超限（${totalRawBytes} > ${maxBytes}）`, {
                        category: 'integrity', code: 'BATCH_LIMIT_EXCEEDED', fallbackSingle: true, limit: maxBytes, actual: totalRawBytes,
                    });
                }
                const expectedSha = (await gitBlobSha(bytes)).toLowerCase();
                prepared.push({ path: norm, kind: 'base64', rawB64: cleanB64, expectedSha, byteLength: bytes.byteLength });
            } else {
                throw new SyncError('批量文件类型不支持', { category: 'integrity', code: 'BATCH_INVALID_KIND' });
            }
        }

        // Step 1: Pin exact remote baseCommitSha + baseTreeSha + branch.
        let base = plan.baseSnapshot || null;
        if (base) {
            if (base.emptyRepo) {
                throw new SyncError('空仓库尚未初始化分支，已回退普通单文件写入', { category: 'not_found', code: 'BATCH_EMPTY_REPO', fallbackSingle: true });
            }
            if (!base.branch || !isHex40(base.baseCommitSha) || !isHex40(base.baseTreeSha)) {
                throw new SyncError('批量基准快照不完整', { category: 'integrity', code: 'BATCH_INVALID_BASE' });
            }
            // Verify live HEAD still matches pinned baseCommitSha BEFORE creating any blobs!
            const liveCheck = await getLiveHeadSha(base.branch);
            if (liveCheck.emptyRepo) {
                gitBackend.invalidateGhTree();
                throw new SyncError('空仓库尚未初始化分支，已回退普通单文件写入', { category: 'not_found', code: 'BATCH_EMPTY_REPO', fallbackSingle: true });
            }
            if (liveCheck.headSha !== base.baseCommitSha.toLowerCase()) {
                gitBackend.invalidateGhTree();
                throw new SyncError('云端分支在准备提交前已发生变动，已中止旧计划并重新检查', {
                    category: 'conflict',
                    code: 'BATCH_BASE_MOVED',
                    status: 409,
                    baseCommitSha: base.baseCommitSha,
                    liveCommitSha: liveCheck.headSha,
                });
            }
        } else {
            base = await captureBatchBase({ branch: plan.branch });
            if (base.emptyRepo) {
                throw new SyncError('空仓库尚未初始化分支，已回退普通单文件写入', { category: 'not_found', code: 'BATCH_EMPTY_REPO', fallbackSingle: true });
            }
            if (plan.baseCommitSha && String(plan.baseCommitSha).toLowerCase() !== base.baseCommitSha) {
                gitBackend.invalidateGhTree();
                throw new SyncError('云端分支已偏离指定基准提交，已中止旧计划', {
                    category: 'conflict',
                    code: 'BATCH_BASE_MOVED',
                    status: 409,
                    baseCommitSha: String(plan.baseCommitSha).toLowerCase(),
                    liveCommitSha: base.baseCommitSha,
                });
            }
        }

        // Step 2: Verify ALL file-level preconditions against exact baseCommitSha BEFORE uploading any blob.
        report('正在检查文件是否有改动');
        await verifyPreconditionsAtBase(base, plan.preconditions || []);

        // Step 3: Filter deletes against base (GitHub rejects sha:null on non-existent paths with 422)
        // and upload new/changed blobs with bounded concurrency (default 1, hard cap 2).
        const upserts = prepared.filter((x) => x.kind !== 'delete');
        const deletes = prepared.filter((x) => x.kind === 'delete');
        const effectiveDeletes = [];
        for (const d of deletes) {
            const meta = await getMetaAtBase(base, d.path);
            if (meta.exists && meta.type === 'blob') {
                effectiveDeletes.push(d);
            }
        }

        const conc = Math.max(1, Math.min(GH_BATCH_MAX_CONCURRENCY, Number(plan.maxBlobConcurrency) || GH_BATCH_DEFAULT_CONCURRENCY));
        const fileShas = {};
        const blobsToCreate = [];
        const inline = new Map();
        for (const u of upserts) {
            const existingAtBase = (base.treeComplete && base.treeMap instanceof Map) ? base.treeMap.get(u.path) : null;
            if (existingAtBase && existingAtBase.type === 'blob' && existingAtBase.sha === u.expectedSha) {
                // Exact identical blob already exists at this path in baseTreeSha: reuse without redundant POST /git/blobs.
                fileShas[u.path] = u.expectedSha;
            } else if (u.inline !== undefined && totalRawBytes <= 4 * 1024 * 1024 && (base.treeComplete || base.scopedChat)) {
                inline.set(u.path, u.inline);
                fileShas[u.path] = u.expectedSha;
            } else {
                blobsToCreate.push(u);
            }
        }

        if (blobsToCreate.length) {
            let nextIdx = 0;
            let firstErr = null;
            const worker = async () => {
                while (nextIdx < blobsToCreate.length && !firstErr) {
                    const idx = nextIdx++;
                    const u = blobsToCreate[idx];
                    try {
                        checkTarget();
                        report('正在上传文件内容');
                        const sha = await createBlobVerified(u.rawB64, u.expectedSha, u.path);
                        fileShas[u.path] = sha;
                    } catch (e) {
                        if (!firstErr) firstErr = e;
                    }
                }
            };
            const workers = [];
            for (let w = 0; w < Math.min(conc, blobsToCreate.length); w++) workers.push(worker());
            await Promise.all(workers);
            if (firstErr) {
                gitBackend.invalidateGhTree();
                throw firstErr;
            }
        }

        // Step 4: Build incremental tree using base_tree (NEVER rebuilds/wipes untouched repository files!).
        const treeEntries = [];
        for (const u of upserts) {
            const existingAtBase = (base.treeComplete && base.treeMap instanceof Map) ? base.treeMap.get(u.path) : null;
            if (existingAtBase && existingAtBase.type === 'blob' && existingAtBase.sha === fileShas[u.path]) {
                continue;
            }
            treeEntries.push({
                path: u.path,
                mode: '100644',
                type: 'blob',
                ...(inline.has(u.path) ? { content: inline.get(u.path) } : { sha: fileShas[u.path] }),
            });
        }
        for (const d of effectiveDeletes) {
            treeEntries.push({
                path: d.path,
                mode: '100644',
                type: 'blob',
                sha: null,
            });
        }

        if (!treeEntries.length) {
            return {
                applied: true,
                noop: true,
                recoveredFromLostAck: false,
                commitSha: base.baseCommitSha,
                treeSha: base.baseTreeSha,
                baseCommitSha: base.baseCommitSha,
                branch: base.branch,
                fileShas,
            };
        }

        checkTarget();
        report('正在上传文件清单和内容');
        const treeRes = await fetchJsonChecked(`${repoApiBase()}/git/trees`, {
            method: 'POST',
            noRetry: true,
            diagLabel: 'git-tree-create',
            body: JSON.stringify({
                base_tree: base.baseTreeSha,
                tree: treeEntries,
            }),
        });
        const newTreeSha = treeRes.json && typeof treeRes.json.sha === 'string' ? treeRes.json.sha.toLowerCase() : '';
        if (!isHex40(newTreeSha)) {
            gitBackend.invalidateGhTree();
            throw new SyncError('GitHub 创建增量目录树未返回有效校验值', { category: 'integrity', code: 'BATCH_INVALID_TREE' });
        }

        // Inline text has no individual blob receipt. Verify the new tree before publishing it.
        if (inline.size && base.scopedChat) {
            for (const item of [...upserts,...effectiveDeletes]) {
                checkTarget();
                const entry = await chatEntry(newTreeSha,item.path);
                if (effectiveDeletes.includes(item) ? !!entry : entry?.type !== 'blob' || entry.mode !== '100644' || entry.sha !== item.expectedSha) {
                    throw new SyncError('聊天文件核对失败，未发布到云端',{category:'integrity',code:'BATCH_CHAT_VERIFY'});
                }
            }
        } else if (inline.size) {
            checkTarget();
            const { json } = await fetchJsonChecked(`${repoApiBase()}/git/trees/${newTreeSha}?recursive=1`, {
                method: 'GET', diagLabel: 'git-tree-verify',
            });
            const entries = json?.sha === newTreeSha && json.truncated === false && Array.isArray(json.tree) ? json.tree : [];
            if (!entries.length || entries.some(e => !e?.path) || entries.length > 100000) {
                throw new SyncError('聊天目录核验失败，已停止发布', { category: 'integrity', code: 'BATCH_CHAT_VERIFY' });
            }
            const seen = new Map(entries.map(e => [e.path, e]));
            if (seen.size !== entries.length || effectiveDeletes.some(d => seen.has(d.path)) || upserts.some(u => {
                const e = seen.get(u.path);
                return e?.type !== 'blob' || e.mode !== '100644' || e.sha !== u.expectedSha;
            })) throw new SyncError('聊天内容回读不一致，已停止发布', { category: 'integrity', code: 'BATCH_CHAT_VERIFY' });
        }
        // Step 5: Create commit pinned to parents: [base.baseCommitSha].
        checkTarget();
        report('正在保存到 GitHub');
        const commitRes = await fetchJsonChecked(`${repoApiBase()}/git/commits`, {
            method: 'POST',
            noRetry: true,
            diagLabel: 'git-commit-create',
            body: JSON.stringify({
                message: String(plan.message || 'sync batch'),
                tree: newTreeSha,
                parents: [base.baseCommitSha],
            }),
        });
        const newCommitSha = commitRes.json && typeof commitRes.json.sha === 'string' ? commitRes.json.sha.toLowerCase() : '';
        if (!isHex40(newCommitSha)) {
            gitBackend.invalidateGhTree();
            throw new SyncError('GitHub 创建批量提交未返回有效提交号', { category: 'integrity', code: 'BATCH_INVALID_NEW_COMMIT' });
        }

        // Step 6: Pre-PATCH live head check — blocks concurrent branch advance OR earlier force-rewind before PATCH.
        // Note: GitHub REST PATCH /git/refs only accepts { sha, force: false } (no expectedOldSha CAS parameter),
        // so this narrows but cannot eliminate a force-push rewind to an ancestor occurring AFTER this read and BEFORE PATCH arrives.
        report('正在确认其他设备有没有更新');
        const prePatchHead = await getLiveHeadSha(base.branch);
        if (prePatchHead.emptyRepo || prePatchHead.headSha !== base.baseCommitSha) {
            gitBackend.invalidateGhTree();
            throw new SyncError('云端分支在提交前已被另一端修改，已中止旧提交计划并重新检查', {
                category: 'conflict',
                code: 'BATCH_BASE_MOVED',
                status: 409,
                baseCommitSha: base.baseCommitSha,
                liveCommitSha: prePatchHead.headSha || null,
                newCommitSha,
            });
        }

        // Step 7: Fast-forward branch ref update (force: false, noRetry: true) + lost-ack proof.
        const refPatchUrl = `${repoApiBase()}/git/refs/heads/${encRefSegment(base.branch)}`;
        let patchResp = null;
        let patchErr = null;
        checkTarget();
        try {
            report('正在等待 GitHub 确认');
            patchResp = await rawFetch(refPatchUrl, {
                method: 'PATCH',
                body: JSON.stringify({ sha: newCommitSha, force: false }),
            });
        } catch (e) {
            patchErr = e;
        }

        const finalizeApplied = (recoveredFromLostAck) => {
            gitBackend.invalidateGhTree();
            if (typeof evictChatsDirOf === 'function') {
                for (const item of prepared) evictChatsDirOf(item.path);
            }
            recordDiag('info', 'gh-batch-ok', recoveredFromLostAck ? '批量提交丢回执后经云端核实已生效' : 'GitHub 批量原子提交完成', {
                files: prepared.length,
                recoveredFromLostAck: Boolean(recoveredFromLostAck),
            }, secrets());
            return {
                applied: true,
                noop: false,
                recoveredFromLostAck: Boolean(recoveredFromLostAck),
                commitSha: newCommitSha,
                treeSha: newTreeSha,
                baseCommitSha: base.baseCommitSha,
                branch: base.branch,
                fileShas,
            };
        };

        if (patchResp && patchResp.ok) {
            const pj = await patchResp.json().catch(() => null);
            const landedSha = pj && pj.object && typeof pj.object.sha === 'string' ? pj.object.sha.toLowerCase() : '';
            if (landedSha === newCommitSha) {
                return finalizeApplied(false);
            }
            // Malformed or unexpected 200 payload: resolve via authoritative ref/compare probe.
        } else if (patchResp && (patchResp.status === 422 || patchResp.status === 409)) {
            gitBackend.invalidateGhTree();
            const txt = await patchResp.clone().text().catch(() => '');
            recordDiag('warn', 'gh-batch-conflict', 'GitHub 批量分支更新被拒绝（并发变动）', { status: patchResp.status }, secrets());
            throw new SyncError('云端分支在批量提交期间已被另一端更新（无法快进），已中止旧计划并重新检查' + (txt ? '' : ''), {
                category: 'conflict',
                code: 'BATCH_REF_CONFLICT',
                status: patchResp.status,
                baseCommitSha: base.baseCommitSha,
                newCommitSha,
            });
        } else if (patchResp && (patchResp.status === 401 || patchResp.status === 403 || patchResp.status === 404)) {
            gitBackend.invalidateGhTree();
            const txt = await patchResp.clone().text().catch(() => '');
            throw gitBackend.errOf(patchResp, 'git-refs-patch', txt);
        }

        // Lost-ack / 5xx / timeout / network drop / malformed 200 after newCommitSha was created:
        // Probe GET /git/ref + GET /compare BEFORE returning or falling back!
        gitBackend.invalidateGhTree();
        report('未收到确认，正在核对云端结果');
        const probe = await probeRefOutcome(base.branch, base.baseCommitSha, newCommitSha);
        if (probe.state === 'applied') {
            return finalizeApplied(true);
        }
        if (probe.state === 'not_applied') {
            recordDiag('warn', 'gh-batch-not-applied', '批量分支更新中断，核实云端未生效', { via: probe.via }, secrets());
            throw new SyncError('批量提交网络中断，经核实云端尚未生效，将重新核对后再同步', {
                category: 'network',
                code: 'BATCH_REF_NOT_APPLIED',
                retryable: true,
                baseCommitSha: base.baseCommitSha,
                newCommitSha,
                cause: patchErr || undefined,
            });
        }
        if (probe.state === 'conflict') {
            recordDiag('warn', 'gh-batch-lost-conflict', '批量分支更新回执丢失，核实已被另一端抢先提交且原提交未生效', { via: probe.via }, secrets());
            throw new SyncError('云端分支在网络波动期间已被另一端更新且原批量提交未生效，将重新检查冲突', {
                category: 'conflict',
                code: 'BATCH_REF_CONFLICT',
                status: 409,
                baseCommitSha: base.baseCommitSha,
                newCommitSha,
            });
        }
        recordDiag('error', 'gh-batch-ambiguous', '批量提交回执丢失且无法核实是否生效，已停止覆盖以保护数据', { reason: probe.reason }, secrets());
        throw new SyncError('批量提交回执丢失且暂时无法核实云端是否已生效，已停止重复覆盖以保护数据，请稍后刷新状态重试', {
            category: 'network',
            code: 'BATCH_REF_AMBIGUOUS',
            ambiguous: true,
            retryable: false,
            baseCommitSha: base.baseCommitSha,
            newCommitSha,
            cause: patchErr || probe.error || undefined,
        });
    }

    return {
        isEnabled,
        clearCache,
        getDefaultBranch,
        getLiveHeadSha,
        captureBatchBase,
        getMetaAtBase,
        readTextAtBase,
        verifyPreconditionsAtBase,
        commitBatch,
        probeRefOutcome,
    };
}

export function isBatchFallbackableError(err) {
    const code = err && err.code;
    return code === 'BATCH_EMPTY_REPO'
        || code === 'BATCH_BASE_MOVED'
        || code === 'BATCH_REF_CONFLICT'
        || code === 'BATCH_PRECONDITION_FAILED'
        || code === 'BATCH_REF_NOT_APPLIED'
        || code === 'BATCH_DISABLED';
}

export function isBatchAmbiguousError(err) {
    return Boolean(err && (err.code === 'BATCH_REF_AMBIGUOUS' || err.ambiguous === true));
}

// Shared bounded batch upload helper for independent config/worldbook items.
// Guarantees:
//   - Chunks into <= maxFiles (20) & <= maxBytes (16 MiB) independent transactions.
//   - Evaluates all items in a chunk against ONE explicit baseCommitSha (Rule 1).
//   - Updates local baselines ONLY after confirmed applied: true (Rule 7).
//   - Never rebases on conflict/moved-head: falls back per-item to fresh single-file conflict checks (Rules 3, 4, 5, 8).
//   - Never overwrites or updates local baselines on BATCH_REF_AMBIGUOUS (Rule 6 & 7).
export async function runBoundedGitHubBatchUpload({
    transport,
    items,
    maxFiles = GH_BATCH_MAX_FILES,
    maxBytes = GH_BATCH_MAX_BYTES,
    batchMessage,
    checkItemAtBase,
    onItemCommitted,
    onItemSkipped,
    onItemFailed,
    onItemFallbackSingle,
    onProgress,
}) {
    if (!Array.isArray(items) || !items.length) return { usedBatch: false, ambiguous: false };
    const chunks = [];
    const oversizedSingles = [];
    let cur = [];
    let curBytes = 0;
    const effMaxFiles = Math.min(Math.max(1, Number(maxFiles) || GH_BATCH_MAX_FILES), GH_BATCH_MAX_FILES);
    const effMaxBytes = Math.min(Math.max(1, Number(maxBytes) || GH_BATCH_MAX_BYTES), GH_BATCH_MAX_BYTES);
    for (const item of items) {
        const sz = utf8Bytes(item.text || '').byteLength;
        if (sz > effMaxBytes) {
            oversizedSingles.push(item);
            continue;
        }
        if (cur.length && (cur.length >= effMaxFiles || (curBytes + sz) > effMaxBytes)) {
            chunks.push(cur);
            cur = [];
            curBytes = 0;
        }
        cur.push(item);
        curBytes += sz;
    }
    if (cur.length) chunks.push(cur);

    let processed = 0;
    for (const bigItem of oversizedSingles) {
        processed++;
        if (typeof onProgress === 'function') onProgress(processed, items.length, bigItem.label);
        await onItemFallbackSingle(bigItem);
    }
    let ambiguousStopped = false;
    for (const chunk of chunks) {
        if (ambiguousStopped) {
            for (const item of chunk) {
                processed++;
                if (typeof onProgress === 'function') onProgress(processed, items.length, item.label);
                onItemFailed(item, '前一批次提交回执不明，为保护数据安全已暂停后续批次，请刷新后重试');
            }
            continue;
        }

        let base = null;
        try {
            base = await transport.captureBatchBase();
        } catch (baseErr) {
            // Unable to capture base snapshot (network/auth error) => record failure without silent overwrite.
            for (const item of chunk) {
                processed++;
                if (typeof onProgress === 'function') onProgress(processed, items.length, item.label);
                onItemFailed(item, (baseErr && baseErr.message) || String(baseErr));
            }
            continue;
        }

        if (!base || base.disabled || base.emptyRepo) {
            // Empty 0-commit repo or disabled: cleanly fall back to existing per-item Contents API.
            for (const item of chunk) {
                processed++;
                if (typeof onProgress === 'function') onProgress(processed, items.length, item.label);
                await onItemFallbackSingle(item);
            }
            continue;
        }

        const toCommit = [];
        for (const item of chunk) {
            processed++;
            if (typeof onProgress === 'function') onProgress(processed, items.length, item.label);
            try {
                const meta = await transport.getMetaAtBase(base, item.path);
                const decision = await checkItemAtBase(item, base, meta);
                if (!decision || decision.action === 'skip') {
                    onItemSkipped(item, decision && decision.cloudSha);
                } else if (decision.action === 'fail') {
                    onItemFailed(item, decision.reason || '已跳过上传');
                } else if (decision.action === 'upload') {
                    toCommit.push({
                        item,
                        text: decision.text !== undefined ? decision.text : item.text,
                        expectedSha: decision.expectedSha !== undefined ? decision.expectedSha : (meta.exists ? meta.sha : null),
                    });
                }
            } catch (chkErr) {
                onItemFailed(item, (chkErr && chkErr.message) || String(chkErr));
            }
        }

        if (!toCommit.length) continue;

        try {
            const res = await transport.commitBatch({
                baseSnapshot: base,
                message: typeof batchMessage === 'function' ? batchMessage(toCommit) : `sync batch (${toCommit.length} files)`,
                files: toCommit.map((x) => ({ path: x.item.path, kind: 'text', content: x.text })),
                preconditions: toCommit.map((x) => ({ path: x.item.path, expectedSha: x.expectedSha })),
                maxFiles,
                maxBytes,
            });
            if (res && res.applied) {
                for (const x of toCommit) {
                    onItemCommitted(x.item, res.fileShas && res.fileShas[x.item.path]);
                }
            }
        } catch (batchErr) {
            if (isBatchAmbiguousError(batchErr)) {
                ambiguousStopped = true;
                for (const x of toCommit) {
                    onItemFailed(x.item, batchErr.message);
                }
            } else if (isBatchFallbackableError(batchErr)) {
                // Rule 3, 4, 5, 8: Never rebase! Re-read fresh remote state & re-run full conflict checks per item.
                for (const x of toCommit) {
                    await onItemFallbackSingle(x.item);
                }
            } else {
                const msg = (batchErr && batchErr.message) || String(batchErr);
                for (const x of toCommit) {
                    onItemFailed(x.item, msg);
                }
            }
        }
    }
    return { usedBatch: true, ambiguous: ambiguousStopped };
}
