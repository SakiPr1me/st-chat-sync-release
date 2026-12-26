// st-chat-sync / src/transport/gitlab-backend.js
// Isolated GitLab v4 compatibility adapter (no DOM dependency).

import { SyncError, recordDiag } from '../shared/errors.js?b=0.15.4';
import { bytesToB64, b64ToBytes, gitBlobSha } from '../shared/codec.js?b=0.15.4';

export function createGitLabAdapter({ settings, saveSettingsDebounced, fetchWrapped, evictChatsDirOf }) {
    const baseOf = () => String(settings.server || '').replace(/\/$/, '');
    const projOf = () => encodeURIComponent(`${settings.owner}/${settings.repo}`);
    const secrets = () => [settings.token];

    function auth(extra = {}) {
        return { 'Content-Type': 'application/json', 'PRIVATE-TOKEN': settings.token, ...extra };
    }

    async function fetchWithTimeout(url, opts = {}, timeoutMs = 45000) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        try {
            return await fetchWrapped(url, { ...opts, signal: ctl.signal });
        } finally {
            clearTimeout(timer);
        }
    }

    async function glEnsureBranch() {
        if (settings.gitlabBranch) return settings.gitlabBranch;
        const url = `${baseOf()}/projects/${projOf()}`;
        const r = await fetchWithTimeout(url, { headers: auth(), cache: 'no-store' }, 20000);
        if (!r.ok) {
            const txt = await r.text().catch(() => '');
            const err = new SyncError(`GitLab 获取默认分支失败 HTTP ${r.status}` + (txt ? ' ' + txt.slice(0, 90) : ''), {
                category: r.status === 401 || r.status === 403 ? 'auth' : 'network',
                status: r.status,
            });
            recordDiag('error', 'gitlab', err.message, { status: r.status }, secrets());
            throw err;
        }
        const p = await r.json().catch(() => null);
        const hasBranch = p && typeof p === 'object' && !Array.isArray(p) && typeof p.default_branch === 'string' && p.default_branch.trim().length > 0;
        const isValidEmptyProject = p && typeof p === 'object' && !Array.isArray(p) && !p.error && Number.isFinite(p.id);
        if (!hasBranch && !isValidEmptyProject) {
            const err = new SyncError('GitLab 项目信息格式无效（请检查仓库地址、权限或代理）', { category: 'integrity', status: r.status });
            recordDiag('error', 'gitlab', err.message, { status: r.status }, secrets());
            throw err;
        }
        settings.gitlabBranch = hasBranch ? p.default_branch.trim() : 'main';
        if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced();
        return settings.gitlabBranch;
    }

    async function glCommit(actions, message) {
        const branch = await glEnsureBranch();
        const url = `${baseOf()}/projects/${projOf()}/repository/commits`;
        const r = await fetchWithTimeout(url, {
            method: 'POST',
            headers: auth(),
            body: JSON.stringify({ branch, commit_message: message || 'sync', actions }),
        });
        if (!r.ok) {
            const txt = await r.text().catch(() => '');
            const isConflict = r.status === 409 || (r.status === 400 && /already exists|commit|conflict|changed|mismatch/i.test(txt));
            const err = new SyncError('GitLab写入失败 HTTP ' + r.status + ' ' + txt.slice(0, 90), {
                category: r.status === 401 || r.status === 403 ? 'auth' : (isConflict ? 'conflict' : 'unknown'),
                status: r.status,
            });
            recordDiag('error', 'gitlab', err.message, { status: r.status }, secrets());
            throw err;
        }
        const j = await r.json().catch(() => null);
        if (!j || typeof j !== 'object' || j.error || typeof j.id !== 'string' || !/^[a-f0-9]{7,64}$/i.test(j.id.trim())) {
            const err = new SyncError('GitLab 提交未返回有效提交确认（id 缺失或响应异常）', { category: 'integrity', status: r.status });
            recordDiag('error', 'gitlab', err.message, { status: r.status }, secrets());
            throw err;
        }
        return j;
    }

    function readLastCommitId(r) {
        try {
            const cid = String(r.headers.get('X-Gitlab-Last-Commit-Id') || r.headers.get('x-gitlab-last-commit-id') || '').trim();
            return /^[a-f0-9]{7,64}$/i.test(cid) ? cid : '';
        } catch {
            return '';
        }
    }

    async function getText(path) {
        const branch = await glEnsureBranch();
        const url = `${baseOf()}/projects/${projOf()}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(branch)}`;
        const r = await fetchWithTimeout(url, { headers: { 'PRIVATE-TOKEN': settings.token }, cache: 'no-store' });
        if (r.status === 404) return null;
        if (!r.ok) throw new SyncError('HTTP ' + r.status, { status: r.status, path, category: r.status === 401 || r.status === 403 ? 'auth' : 'network' });
        const bytes = new Uint8Array(await r.arrayBuffer());
        const lastCommitId = readLastCommitId(r);
        return { content: new TextDecoder().decode(bytes), sha: await gitBlobSha(bytes), ...(lastCommitId ? { lastCommitId } : {}) };
    }

    async function getBase64(path) {
        const branch = await glEnsureBranch();
        const url = `${baseOf()}/projects/${projOf()}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(branch)}`;
        const r = await fetchWithTimeout(url, { headers: { 'PRIVATE-TOKEN': settings.token }, cache: 'no-store' });
        if (r.status === 404) return null;
        if (!r.ok) throw new SyncError('HTTP ' + r.status, { status: r.status, path, category: r.status === 401 || r.status === 403 ? 'auth' : 'network' });
        const buf = new Uint8Array(await r.arrayBuffer());
        const lastCommitId = readLastCommitId(r);
        return { b64: bytesToB64(buf), sha: await gitBlobSha(buf), ...(lastCommitId ? { lastCommitId } : {}) };
    }

    function assertWritePrecondition(path, opts = {}) {
        const isUpdate = Boolean(opts && opts.sha) && !(opts && opts.createOnly);
        if (isUpdate && opts && opts.requireConditional) {
            const cid = typeof opts.expectedCommitId === 'string' ? opts.expectedCommitId.trim() : '';
            if (!cid) {
                throw new SyncError('GitLab 未返回文件提交号（last_commit_id），无法校验并发版本，本次更新已停止：' + path, {
                    category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path,
                });
            }
        }
    }

    function buildWriteAction(path, content, sha, opts = {}, encoding = undefined) {
        const isUpdate = Boolean(sha) && !(opts && opts.createOnly);
        const action = { action: isUpdate ? 'update' : 'create', file_path: path, content };
        if (encoding) action.encoding = encoding;
        if (isUpdate) {
            const cid = opts && typeof opts.expectedCommitId === 'string' ? opts.expectedCommitId.trim() : '';
            if (cid) {
                action.last_commit_id = cid;
            } else if (opts && opts.requireConditional) {
                throw new SyncError('GitLab 未返回文件提交号（last_commit_id），无法校验并发版本，本次更新已停止：' + path, {
                    category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path,
                });
            }
        }
        return action;
    }

    async function putText(path, content, sha, message, opts = {}) {
        const action = buildWriteAction(path, content, sha, opts);
        const commit = await glCommit([action], message || `sync ${path}`);
        if (opts && typeof opts.onCommitId === 'function') opts.onCommitId(String(commit.id || '').trim());
        if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
        const bytes = new TextEncoder().encode(String(content));
        return await gitBlobSha(bytes);
    }

    async function putBase64(path, b64, sha, message, opts = {}) {
        const clean = String(b64 || '').replace(/\s/g, '');
        const action = buildWriteAction(path, clean, sha, opts, 'base64');
        const commit = await glCommit([action], message || `sync ${path}`);
        if (opts && typeof opts.onCommitId === 'function') opts.onCommitId(String(commit.id || '').trim());
        if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
        return await gitBlobSha(b64ToBytes(clean));
    }

    async function listEntries(path) {
        const enc = String(path).length ? '&path=' + String(path).split('/').map(encodeURIComponent).join('/') : '';
        const all = [];
        for (let page = 1; page <= 100; page++) {
            const url = `${baseOf()}/projects/${projOf()}/repository/tree?per_page=100&page=${page}${enc}`;
            const r = await fetchWithTimeout(url, { headers: auth(), cache: 'no-store' });
            if (r.status === 404) {
                if (page === 1) return [];
                throw new SyncError(`GitLab 目录分页中断（第 ${page} 页返回 404）：${path}`, { category: 'integrity', status: 404, path });
            }
            if (!r.ok) throw new SyncError('HTTP ' + r.status, { status: r.status, path, category: r.status === 401 || r.status === 403 ? 'auth' : 'network' });
            const j = await r.json().catch(() => null);
            if (!Array.isArray(j)) {
                throw new SyncError('GitLab 目录返回格式异常（非数组）：' + path, { category: 'integrity', status: r.status, path });
            }
            const seg = j.map((x) => ({ name: x.name, path: x.path, type: x.type === 'tree' ? 'dir' : 'file', sha: x.id || '' }));
            all.push(...seg);
            if (j.length < 100) break;
        }
        return all;
    }

    async function deleteFile(path, _sha, message = 'delete', opts = {}) {
        const action = { action: 'delete', file_path: path };
        const cid = opts && typeof opts.expectedCommitId === 'string' ? opts.expectedCommitId.trim() : '';
        if (cid) {
            action.last_commit_id = cid;
        } else if (opts && opts.requireConditional) {
            throw new SyncError('GitLab 未提供文件提交号（last_commit_id），禁止无条件删除，已停止：' + path, {
                category: 'conflict', code: 'GITLAB_LAST_COMMIT_ID_MISSING', path,
            });
        }
        await glCommit([action], message);
        if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
    }

    async function history() {
        return [];
    }

    return {
        auth,
        assertWritePrecondition,
        glEnsureBranch,
        glCommit,
        getText,
        getBase64,
        putText,
        putBase64,
        listEntries,
        deleteFile,
        history,
    };
}
