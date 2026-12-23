// st-chat-sync / src/transport/git-backend.js
// First-class GitHub + Gitee backend (delegates GitLab v4 calls to isolated gitlab-backend.js; zero DOM dependency).

import { SyncError, recordDiag, recordNetStat, extractSafeErrorMeta } from '../shared/errors.js?b=0.15.2';
import { b64Encode, b64Decode } from '../shared/codec.js?b=0.15.2';
import { createGitLabAdapter } from './gitlab-backend.js?b=0.15.2';

export const GH_TREE_FRESH_TTL_MS = 15000;
export const GH_TREE_LIST_TTL_MS = 300000;
export const GH_TREE_BACKOFF_MS = 30000;

export function createGitBackend({
    settings,
    getBase,
    getPlatformName,
    getNetHint,
    saveSettingsDebounced,
    onQuota,
    evictChatsDirOf,
    getGhTreeCache,
    setGhTreeCache,
    getGhTreeEpoch,
    bumpGhTreeEpoch,
}) {
    let __localGhTreeEpoch = 0;
    const readGhTreeEpoch = () => (typeof getGhTreeEpoch === 'function' ? getGhTreeEpoch() : __localGhTreeEpoch);
    const nextGhTreeEpoch = () => (typeof bumpGhTreeEpoch === 'function' ? bumpGhTreeEpoch() : (++__localGhTreeEpoch));
    const secrets = () => [settings.token];
    const bodyBytes = (b) => (typeof b === 'string' ? b.length : ((b && Number(b.byteLength)) || 0));
    const respBytes = (r) => {
        try { return Number(r && r.headers && r.headers.get && r.headers.get('content-length')) || 0; }
        catch { return 0; }
    };

    async function fetchWrapped(url, opts) {
        const method = (opts && opts.method) || 'GET';
        const upBytes = bodyBytes(opts && opts.body);
        const t0 = Date.now();
        try {
            const res = await fetch(url, opts);
            recordNetStat({ method, status: res && res.status, upBytes, downBytes: respBytes(res), ms: Date.now() - t0 });
            return res;
        } catch (e) {
            recordNetStat({ method, status: 0, upBytes, downBytes: 0, ms: Date.now() - t0, networkError: true });
            const raw = String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 60);
            const plat = (typeof getPlatformName === 'function') ? getPlatformName() : '云端';
            if (e && e.name === 'AbortError') {
                const er = new SyncError(
                    '超时（自己等太久）：' + plat + ' 一直没响应 · 这是「你到云端的这一跳」不稳（不是仓库名/令牌的问题）⇒ 过一会儿再点一次；反复如此就点「连接」自查 · 原始信息：' + raw,
                    { category: 'network', retryable: true, csNetErr: true, cause: e },
                );
                recordDiag('warn', 'git-net', er.message, { plat }, secrets());
                throw er;
            }
            if (/failed to fetch|network|load failed|err_/i.test(raw)) {
                const er = new SyncError(
                    '连接被掐（Failed to fetch）：网络 / 运营商 / 代理把这条连接掐了 · 云端（' + plat + '）本身没故障 ⇒ 过一会儿再点一次；反复如此就点「连接」自查（开/关代理、换网络）· 原始信息：' + raw,
                    { category: 'network', retryable: true, csNetErr: true, cause: e },
                );
                recordDiag('warn', 'git-net', er.message, { plat }, secrets());
                throw er;
            }
            const er = new SyncError('请求失败（' + plat + '）：' + raw, { category: 'network', cause: e });
            recordDiag('warn', 'git-net', er.message, { plat }, secrets());
            throw er;
        }
    }

    const gitlab = createGitLabAdapter({
        settings,
        saveSettingsDebounced,
        fetchWrapped,
        evictChatsDirOf,
    });

    const GitBackend = {
        get base() { return getBase(); },
        isGithub() { return getBase().includes('github'); },
        isGitlab() { return getBase().includes('gitlab.com'); },
        glPath(raw) {
            const base = (settings.server || '').replace(/\/$/, '');
            const proj = encodeURIComponent(`${settings.owner}/${settings.repo}`);
            return `${base}/projects/${proj}/repository/contents/${String(raw).split('/').map(encodeURIComponent).join('/')}`;
        },
        auth(extra = {}) {
            if (this.isGitlab()) return gitlab.auth(extra);
            return {
                'Content-Type': 'application/json',
                ...(settings.token ? { 'Authorization': (this.isGithub() ? 'Bearer ' : 'token ') + settings.token } : {}),
                ...(this.isGithub() ? { 'Accept': 'application/vnd.github+json' } : {}),
                ...extra,
            };
        },
        encPath(p) { return String(p).split('/').map(encodeURIComponent).join('/'); },
        url(path) {
            const base = this.base;
            if (this.isGitlab()) return `${base}/projects/${encodeURIComponent(`${settings.owner}/${settings.repo}`)}/repository/contents/${this.encPath(path)}`;
            return `${base}/repos/${settings.owner}/${settings.repo}/contents/${this.encPath(path)}`;
        },
        rateHeaders(r) {
            const h = (k) => { try { return String(r.headers.get(k) || ''); } catch { return ''; } };
            return {
                remaining: h('x-ratelimit-remaining'),
                limit: h('x-ratelimit-limit'),
                reset: Number(h('x-ratelimit-reset')) || 0,
                retryAfter: Number(h('retry-after')) || 0,
            };
        },
        isRateLimit(r) {
            try {
                const i = this.rateHeaders(r);
                return String(i.remaining) === '0' || i.retryAfter > 0 || (r && r.status === 429);
            } catch {
                return false;
            }
        },
        retryWaitMs(r) {
            try {
                const i = this.rateHeaders(r);
                if (i.retryAfter) return i.retryAfter * 1000;
                if (i.reset) {
                    const ms = i.reset * 1000 - Date.now();
                    return ms > 0 ? ms : 1800;
                }
            } catch { /* ignore invalid header */ }
            return 1800;
        },
        errOf(r, path, bodyText) {
            const n = r && r.status;
            const txt = String(bodyText || '').replace(/\s+/g, ' ').slice(0, 160);
            if (n === 401) {
                return new SyncError('令牌无效（401）· 多半是过期 / 被撤销 / 复制时缺了字符 · 到上面「设置」里整段重贴，或重新生成一个令牌再贴', {
                    category: 'auth', status: 401, path,
                });
            }
            if (this.isRateLimit(r) || /rate limit|too many requests|频繁|超出限制/i.test(txt)) {
                const i = this.rateHeaders(r);
                const mins = i.reset ? Math.max(1, Math.ceil((i.reset * 1000 - Date.now()) / 60000)) : 0;
                return new SyncError(
                    '云端额度用完 / 被限流（HTTP ' + n + '）'
                    + (String(i.remaining) === '0' ? ' · 本小时 ' + (i.limit || 5000) + ' 次已用尽' : ' · 刚才请求太密')
                    + (mins ? ' · 约 ' + mins + ' 分钟后自动恢复' : ' · 等几秒再点一次')
                    + ' · 不是令牌问题（别换令牌）；恢复前少做「上传全部 / 导入全部」',
                    { category: 'rate_limit', status: n, retryable: true, path },
                );
            }
            if (n === 403) {
                return new SyncError('云端拒绝（403）· 这个令牌没有该仓库的读写权限 · 重新生成令牌时勾上仓库读写（私有库还要授权给该仓库），并确认仓库是你自己的' + (txt ? ' · 云端原话：' + txt : ''), {
                    category: 'auth', status: 403, path,
                });
            }
            if (n === 409 || (n === 422 && /\\?"?sha\\?"?\s*wasn't supplied|sha.*(?:not|doesn't).*match|already exists/i.test(txt))) {
                return new SyncError(`云端文件冲突（${n}）· ` + (txt || '已被另一端更新') + (path ? '（' + path + '）' : ''), {
                    category: 'conflict', status: n, path,
                });
            }
            if (n === 429) {
                return new SyncError('请求太密被限流（429）· 等 5~10 秒再点一次', {
                    category: 'rate_limit', status: 429, retryable: true, path,
                });
            }
            if (n === 503 || n === 502 || n === 504) {
                return new SyncError('云端临时故障（HTTP ' + n + '）· 已自动重试过一轮 · 稍等几秒再点一次', {
                    category: 'network', status: n, retryable: true, path,
                });
            }
            return new SyncError('云端返回 HTTP ' + n + (txt ? ' · ' + txt : '') + (path ? '（' + path + '）' : ''), {
                category: n === 404 ? 'not_found' : 'unknown', status: n || 0, path,
            });
        },
        captureQuota(r) {
            if (!this.isGithub()) return;
            try {
                const i = this.rateHeaders(r);
                if (!i.limit && !i.remaining) return;
                const q = { remaining: Number(i.remaining), limit: Number(i.limit) || 5000, reset: i.reset || 0, ts: Date.now() };
                if (!Number.isFinite(q.remaining)) return;
                if (typeof onQuota === 'function') onQuota(q);
            } catch { /* non-critical quota header */ }
        },
        fetchWrapped,
        async req(path, opts = {}) {
            const method = opts.method || 'GET';
            const upBytes = bodyBytes(opts.body);
            const timeout = opts.timeout || (upBytes > 2 * 1024 * 1024 ? 180000 : 45000);
            const url = opts.absUrl
                ? String(opts.absUrl)
                : `${this.url(path)}${this.isGithub() || this.isGitlab() ? '' : '?access_token=' + encodeURIComponent(settings.token)}${this.isGithub() || this.isGitlab() ? '' : '&_=' + Date.now()}`;
            const doFetch = async () => {
                const ctl = new AbortController();
                const timer = setTimeout(() => ctl.abort(), timeout);
                const t0 = Date.now();
                try {
                    const res = await fetch(url, { method, headers: this.auth(), body: opts.body, cache: 'no-store', signal: ctl.signal });
                    recordNetStat({ method, status: res && res.status, upBytes, downBytes: respBytes(res), ms: Date.now() - t0 });
                    return res;
                } catch (e) {
                    recordNetStat({ method, status: 0, upBytes, downBytes: 0, ms: Date.now() - t0, networkError: true });
                    throw e;
                } finally {
                    clearTimeout(timer);
                }
            };
            const maxTry = (method === 'GET' && !opts.noRetry) ? 3 : 1;
            let r = null, lastErr = null;
            for (let attempt = 0; attempt < maxTry; attempt++) {
                try { r = await doFetch(); }
                catch (e) {
                    lastErr = e; r = null;
                    if (e && e.name === 'AbortError') break;
                    if (attempt < maxTry - 1) await new Promise((rs) => setTimeout(rs, 1200));
                    continue;
                }
                if (r.ok) break;
                const retryable = (method === 'GET') && (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504 || (r.status === 403 && this.isRateLimit(r)));
                if (!retryable || attempt >= maxTry - 1) break;
                const w = this.retryWaitMs(r);
                if (w > 8000) break;
                await new Promise((rs) => setTimeout(rs, Math.max(600, w)));
            }
            if (!r) {
                if (this.isGithub() && method !== 'GET') this.invalidateGhTree();
                const er = (lastErr && lastErr.name === 'AbortError')
                    ? new SyncError('请求超时（' + Math.round(timeout / 1000) + ' 秒）· 网络慢或云端文件多 · 稍后再点一次；反复超时点「连接」自查', {
                        category: 'network', retryable: true, path, csNetErr: true, cause: lastErr,
                    })
                    : new SyncError('连不上云端 · ' + getNetHint() + ' · 原始信息：' + (((lastErr && lastErr.message) || lastErr) + '').slice(0, 60), {
                        category: 'network', retryable: true, path, csNetErr: true, cause: lastErr,
                    });
                recordDiag('warn', 'git-req', er.message, { method, path }, secrets());
                throw er;
            }
            this.captureQuota(r);
            if (!r.ok && r.status !== 404) {
                if (!opts.noInvalidateTree && this.isGithub() && (r.status === 409 || r.status === 422 || r.status >= 500 || r.status === 401 || r.status === 403)) {
                    this.invalidateGhTree();
                }
                const txt = await r.clone().text().catch(() => '');
                const er = this.errOf(r, path, txt);
                recordDiag('warn', 'git-http', er.message, { method, status: r.status, path }, secrets());
                throw er;
            }
            if (!r.ok && r.status === 404 && method !== 'GET' && method !== 'DELETE') {
                const txt = await r.clone().text().catch(() => '');
                const er = this.errOf(r, path, txt);
                recordDiag('warn', 'git-http', er.message, { method, status: 404, path }, secrets());
                throw er;
            }
            return r;
        },
        ghRepoKey() {
            return `${this.base}|${String(settings.owner || '').trim()}|${String(settings.repo || '').trim()}`;
        },
        invalidateGhTree(extra = {}) {
            const ep = nextGhTreeEpoch();
            setGhTreeCache({
                ts: 0,
                arr: null,
                complete: false,
                truncated: Boolean(extra && extra.truncated),
                repoKey: extra && extra.repoKey ? String(extra.repoKey) : '',
                pathMap: null,
                backoffUntil: Number(extra && extra.backoffUntil) || 0,
                epoch: ep,
            });
            return ep;
        },
        ghTreeLookupFresh(path) {
            if (!this.isGithub()) return { usable: false };
            const cur = getGhTreeCache();
            const now = Date.now();
            const age = cur ? (now - Number(cur.ts)) : NaN;
            if (
                !cur
                || !Array.isArray(cur.arr)
                || cur.complete !== true
                || cur.truncated !== false
                || cur.epoch !== readGhTreeEpoch()
                || cur.repoKey !== this.ghRepoKey()
                || !Number.isFinite(age)
                || age < 0
                || age >= GH_TREE_FRESH_TTL_MS
            ) {
                return { usable: false };
            }
            const norm = String(path || '').replace(/^\/+/, '');
            if (!norm) return { usable: false };
            const entry = cur.pathMap instanceof Map
                ? cur.pathMap.get(norm)
                : cur.arr.find((e) => e && String(e.path || '') === norm);
            if (entry) {
                if (entry.type !== 'blob') return { usable: false };
                return { usable: true, exists: true, entry };
            }
            return { usable: true, exists: false, entry: null };
        },
        ghTreeHasPrefixFresh(dirPrefix) {
            if (!this.isGithub()) return { usable: false };
            const cur = getGhTreeCache();
            const now = Date.now();
            const age = cur ? (now - Number(cur.ts)) : NaN;
            if (
                !cur
                || !Array.isArray(cur.arr)
                || cur.complete !== true
                || cur.truncated !== false
                || cur.epoch !== readGhTreeEpoch()
                || cur.repoKey !== this.ghRepoKey()
                || !Number.isFinite(age)
                || age < 0
                || age >= GH_TREE_FRESH_TTL_MS
            ) {
                return { usable: false };
            }
            const norm = String(dirPrefix || '').replace(/^\/+|\/+$/g, '');
            if (!norm) return { usable: false };
            const pfx = norm + '/';
            const exists = (cur.pathMap instanceof Map && cur.pathMap.has(norm))
                || cur.arr.some((e) => {
                    const p = String((e && e.path) || '');
                    return p === norm || p.startsWith(pfx);
                });
            return { usable: true, exists };
        },
        async warmGhTree(opts = {}) {
            if (!this.isGithub()) return null;
            const fresh = Boolean(opts && opts.fresh);
            const cur = getGhTreeCache();
            const now = Date.now();
            const repoKey = this.ghRepoKey();
            const age = cur ? (now - Number(cur.ts)) : NaN;
            if (!fresh && cur && cur.repoKey === repoKey && cur.epoch === readGhTreeEpoch()) {
                if (cur.arr && cur.complete === true && cur.truncated === false && Number.isFinite(age) && age >= 0 && age < GH_TREE_FRESH_TTL_MS) {
                    return cur.arr;
                }
                if (cur.backoffUntil && now < cur.backoffUntil) {
                    return null;
                }
            }
            return await this.ghTree({ fresh: true });
        },
        async getMeta(path, opts = {}) {
            if (!this.isGithub()) return null;
            if (opts && opts.allowTreeMiss) {
                const hit = this.ghTreeLookupFresh(path);
                if (hit.usable && !hit.exists) return null;
                if (hit.usable && hit.exists && opts.allowTreeSha && hit.entry && /^[0-9a-f]{40}$/i.test(String(hit.entry.sha || ''))) {
                    return { sha: hit.entry.sha, size: Number(hit.entry.size) || 0 };
                }
            }
            const j = await this._ghContentsGet(path);
            if (!j) return null;
            if (!j.sha) throw new SyncError('GitHub 返回的文件信息不完整：' + path, { category: 'integrity', path });
            return { sha: j.sha, size: Number(j.size) || 0 };
        },
        async getText(path, opts = {}) {
            if (this.isGitlab()) return gitlab.getText(path);
            if (this.isGithub()) {
                if (opts && opts.allowTreeMiss) {
                    const hit = this.ghTreeLookupFresh(path);
                    if (hit.usable && !hit.exists) return null;
                }
                const j = await this._ghContentsGet(path);
                if (!j) return null;
                const b64 = await this.githubFileBase64(path, j);
                return { content: b64Decode(b64), sha: j.sha };
            }
            const r = await this.req(path);
            if (r.status === 404) return null;
            const j = await r.json();
            if (!j || typeof j !== 'object' || Array.isArray(j) || j.content === undefined) return null;
            return { content: b64Decode(j.content), sha: j.sha };
        },
        async getBase64(path, opts = {}) {
            if (this.isGitlab()) return gitlab.getBase64(path);
            if (this.isGithub()) {
                if (opts && opts.allowTreeMiss) {
                    const hit = this.ghTreeLookupFresh(path);
                    if (hit.usable && !hit.exists) return null;
                }
                const j = await this._ghContentsGet(path);
                if (!j) return null;
                return { b64: await this.githubFileBase64(path, j), sha: j.sha };
            }
            const r = await this.req(path);
            if (r.status === 404) return null;
            const j = await r.json();
            if (!j || typeof j !== 'object' || Array.isArray(j) || j.content === undefined) return null;
            return { b64: j.content, sha: j.sha };
        },
        async githubFileBase64(path, entry) {
            if (!entry.sha) throw new SyncError('GitHub 返回的文件信息不完整：' + path, { category: 'integrity', path });
            if (entry.size === 0 && entry.content === '') return '';
            if (typeof entry.content === 'string' && entry.content && entry.encoding === 'base64') return entry.content;
            const url = `${this.base}/repos/${settings.owner}/${settings.repo}/git/blobs/${encodeURIComponent(entry.sha)}`;
            const blobTimeout = Number(entry.size) > 2 * 1024 * 1024 ? 180000 : 45000;
            const response = await this.req(path, { absUrl: url, timeout: blobTimeout });
            if (!response.ok) throw new SyncError(`GitHub 大文件读取失败（HTTP ${response.status}）：${path}`, { category: 'network', status: response.status, path });
            const blob = await response.json().catch(() => null);
            if (blob?.encoding !== 'base64' || typeof blob.content !== 'string' || (!blob.content && blob.size !== 0)) {
                throw new SyncError('GitHub 返回的大文件内容无效：' + path, { category: 'integrity', path });
            }
            return blob.content;
        },
        async _ghContentsGet(path) {
            const r = await this.req(path);
            if (r.status === 404) return null;
            const j = await r.json().catch(() => null);
            if (!j || typeof j !== 'object' || Array.isArray(j)) {
                throw new SyncError('GitHub 返回的文件信息不完整：' + path, { category: 'integrity', path });
            }
            return j;
        },
        glEnsureBranch() { return gitlab.glEnsureBranch(); },
        glCommit(actions, message) { return gitlab.glCommit(actions, message); },
        assertWritePrecondition(path, opts = {}) {
            if (this.isGitlab()) return gitlab.assertWritePrecondition(path, opts);
        },
        async putText(path, content, sha, message, opts = {}) {
            if (this.isGitlab()) return gitlab.putText(path, content, sha, message, opts);
            const body = { content: b64Encode(content), message: message || `sync ${path}` };
            if (sha) body.sha = sha;
            const method = (this.isGithub() || sha) ? 'PUT' : 'POST';
            const r = await this.req(path, { method, body: JSON.stringify(body), noRetry: true });
            const j = await r.json().catch(() => null);
            const newSha = j && j.content ? j.content.sha : (j && j.sha ? j.sha : undefined);
            if (!newSha) throw new SyncError('云端写入未返回保存校验值：' + path, { category: 'integrity', status: r.status, path });
            this.ghTreePatch(path, newSha);
            if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
            return newSha;
        },
        async putBase64(path, b64, sha, message, opts = {}) {
            if (this.isGitlab()) return gitlab.putBase64(path, b64, sha, message, opts);
            const body = { content: b64, message: message || `sync ${path}`, encoding: 'base64' };
            if (sha) body.sha = sha;
            const method = (this.isGithub() || sha) ? 'PUT' : 'POST';
            const r = await this.req(path, { method, body: JSON.stringify(body), noRetry: true });
            const j = await r.json().catch(() => null);
            const newSha = j && j.content ? j.content.sha : (j && j.sha ? j.sha : undefined);
            if (!newSha) throw new SyncError('云端写入未返回保存校验值：' + path, { category: 'integrity', status: r.status, path });
            this.ghTreePatch(path, newSha);
            if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
            return newSha;
        },
        async listDir(path, opts = {}) {
            const arr = await this.listEntries(path, opts);
            return arr.filter((x) => x.type === 'dir').map((x) => x.name);
        },
        async ghTree(opts = {}) {
            const startedAt = Date.now();
            const fresh = Boolean(opts && opts.fresh);
            const repoKey = this.ghRepoKey();
            const cur = getGhTreeCache();
            const curAge = cur ? (startedAt - Number(cur.ts)) : NaN;
            if (!fresh && cur && cur.repoKey === repoKey && cur.epoch === readGhTreeEpoch()) {
                if (cur.arr && cur.complete === true && cur.truncated === false && Number.isFinite(curAge) && curAge >= 0 && curAge < GH_TREE_LIST_TTL_MS) {
                    return cur.arr;
                }
                if (cur.backoffUntil && startedAt < cur.backoffUntil) return null;
            }
            const reqEpoch = nextGhTreeEpoch();
            const isStillCurrent = () => (reqEpoch === readGhTreeEpoch() && this.ghRepoKey() === repoKey);
            try {
                const url = `${this.base}/repos/${settings.owner}/${settings.repo}/git/trees/HEAD?recursive=1`;
                const r = await this.req('', { absUrl: url, noInvalidateTree: true });
                if (!isStillCurrent()) return null;
                if (!r.ok) {
                    this.invalidateGhTree({ repoKey, backoffUntil: 0 });
                    return null;
                }
                const j = await r.json().catch(() => null);
                if (!isStillCurrent()) return null;
                // 严格准入：必须显式声明 truncated === false 且 tree 结构合法，任何缺标志/截断/畸形项一律拒收并回源！
                if (!j || typeof j !== 'object' || Array.isArray(j) || !Array.isArray(j.tree)) {
                    this.invalidateGhTree({ repoKey, backoffUntil: Date.now() + GH_TREE_BACKOFF_MS });
                    return null;
                }
                if (j.truncated !== false) {
                    const isTrunc = j.truncated === true;
                    this.invalidateGhTree({ repoKey, truncated: isTrunc, backoffUntil: Date.now() + GH_TREE_BACKOFF_MS });
                    recordDiag('info', 'gh-tree', isTrunc ? 'GitHub 目录树已截断，已回退普通目录接口' : 'GitHub 目录树缺少完整标志，已回退普通目录接口', { truncated: isTrunc }, secrets());
                    return null;
                }
                const pathMap = new Map();
                for (const item of j.tree) {
                    if (!item || typeof item !== 'object' || typeof item.path !== 'string' || !item.path) {
                        this.invalidateGhTree({ repoKey, backoffUntil: Date.now() + GH_TREE_BACKOFF_MS });
                        return null;
                    }
                    if (item.type !== 'blob' && item.type !== 'tree' && item.type !== 'commit') {
                        this.invalidateGhTree({ repoKey, backoffUntil: Date.now() + GH_TREE_BACKOFF_MS });
                        return null;
                    }
                    if (item.type === 'blob' && (typeof item.sha !== 'string' || !item.sha)) {
                        this.invalidateGhTree({ repoKey, backoffUntil: Date.now() + GH_TREE_BACKOFF_MS });
                        return null;
                    }
                    pathMap.set(item.path, item);
                }
                if (!isStillCurrent()) return null;
                const finishedAt = Date.now();
                // 拒绝异常时钟回退或已超过列表有效期的极端慢响应；按请求发起时间 startedAt 记录快照新鲜度（慢响应自动过期）
                if (!Number.isFinite(finishedAt) || finishedAt < startedAt || (finishedAt - startedAt) >= GH_TREE_LIST_TTL_MS) {
                    this.invalidateGhTree({ repoKey, backoffUntil: 0 });
                    return null;
                }
                setGhTreeCache({
                    ts: startedAt,
                    arr: j.tree,
                    complete: true,
                    truncated: false,
                    repoKey,
                    pathMap,
                    backoffUntil: 0,
                    epoch: reqEpoch,
                });
                return j.tree;
            } catch (e) {
                if (isStillCurrent()) {
                    const status = Number((e && e.status) || 0);
                    // 空仓库（409/404）不设长退避，首次写入后即可生效；其它故障设短期退避并立即回退普通 Contents API
                    const backoffUntil = (status === 409 || status === 404) ? 0 : (Date.now() + GH_TREE_BACKOFF_MS);
                    this.invalidateGhTree({ repoKey, backoffUntil });
                }
                recordDiag('info', 'gh-tree', 'GitHub 目录树不可用，已回退普通目录接口', extractSafeErrorMeta(e), secrets());
                return null;
            }
        },
        async ghListFromTree(dir, opts = {}) {
            const tree = await this.ghTree(opts);
            if (!tree) return null;
            const d = String(dir || '').replace(/^\/+|\/+$/g, '');
            const pre = d ? d + '/' : '';
            const seen = new Set();
            const out = [];
            for (const e of tree) {
                const p = String(e.path || '');
                if (pre && !p.startsWith(pre)) continue;
                const rest = pre ? p.slice(pre.length) : p;
                if (!rest) continue;
                const i = rest.indexOf('/');
                if (i < 0) {
                    if (seen.has(rest)) continue;
                    seen.add(rest);
                    out.push({ name: rest, path: p, type: e.type === 'tree' ? 'dir' : 'file', sha: e.sha || '' });
                } else {
                    const nm = rest.slice(0, i);
                    if (!seen.has(nm)) {
                        seen.add(nm);
                        out.push({ name: nm, path: pre + nm, type: 'dir', sha: '' });
                    }
                }
            }
            return out;
        },
        ghTreePatch(path, sha) {
            try {
                // 每次成功写入均递增代次，使此前所有在途旧目录树请求自动失效、不得回填或返回！
                const prevEpoch = readGhTreeEpoch();
                const newEpoch = nextGhTreeEpoch();
                const c = getGhTreeCache();
                if (!c || !Array.isArray(c.arr) || c.complete !== true || c.truncated !== false || c.epoch !== prevEpoch || c.repoKey !== this.ghRepoKey() || !path) return;
                const p = String(path).replace(/^\/+/, '');
                let hit = c.pathMap instanceof Map ? c.pathMap.get(p) : c.arr.find((e) => e.path === p);
                if (hit) {
                    if (sha) hit.sha = sha;
                    hit.type = 'blob';
                } else {
                    hit = { path: p, mode: '100644', type: 'blob', sha: sha || '' };
                    c.arr.push(hit);
                    if (c.pathMap instanceof Map) c.pathMap.set(p, hit);
                }
                const segs = p.split('/');
                let acc = '';
                for (let i = 0; i < segs.length - 1; i++) {
                    acc = acc ? acc + '/' + segs[i] : segs[i];
                    const hasDir = c.pathMap instanceof Map
                        ? Boolean(c.pathMap.get(acc))
                        : c.arr.some((e) => e.path === acc && e.type === 'tree');
                    if (!hasDir) {
                        const dirNode = { path: acc, mode: '040000', type: 'tree', sha: '' };
                        c.arr.push(dirNode);
                        if (c.pathMap instanceof Map) c.pathMap.set(acc, dirNode);
                    }
                }
                c.epoch = newEpoch;
            } catch { /* non-critical cache patch */ }
        },
        ghTreeDrop(path) {
            try {
                const prevEpoch = readGhTreeEpoch();
                const newEpoch = nextGhTreeEpoch();
                const c = getGhTreeCache();
                if (!c || !Array.isArray(c.arr) || c.epoch !== prevEpoch || !path) return;
                const p = String(path).replace(/^\/+/, '');
                c.arr = c.arr.filter((e) => !(e.path === p || String(e.path).startsWith(p + '/')));
                if (c.pathMap instanceof Map) {
                    c.pathMap.delete(p);
                    const pre = p + '/';
                    for (const k of Array.from(c.pathMap.keys())) {
                        if (k.startsWith(pre)) c.pathMap.delete(k);
                    }
                }
                c.epoch = newEpoch;
            } catch { /* non-critical cache drop */ }
        },
        async listEntries(path, opts = {}) {
            if (this.isGitlab()) return gitlab.listEntries(path, opts);
            const fresh = Boolean(opts && opts.fresh);
            if (this.isGithub() && !fresh) {
                const arr = await this.ghListFromTree(path).catch(() => null);
                if (arr) return arr;
            }
            const r = await this.req(path);
            if (r.status === 404) return [];
            const j = await r.json().catch(() => null);
            if (!Array.isArray(j)) {
                throw new SyncError('云端目录返回格式异常（非数组）：' + path, { category: 'integrity', status: r.status, path });
            }
            return j;
        },
        async listAllFiles(path, acc = []) {
            if (this.isGithub()) {
                const tree = await this.ghTree().catch(() => null);
                if (tree) {
                    const pre = String(path || '').replace(/^\/+|\/+$/g, '');
                    const out = [];
                    for (const e of tree) {
                        if (e.type !== 'blob') continue;
                        const p = String(e.path || '');
                        if (pre && !p.startsWith(pre + '/')) continue;
                        out.push({ path: p, sha: e.sha || '' });
                    }
                    return acc.concat(out);
                }
            }
            const entries = await this.listEntries(path);
            for (const e of entries) {
                if (e.type === 'file') acc.push({ path: e.path, sha: e.sha });
                else if (e.type === 'dir') await this.listAllFiles(e.path, acc);
            }
            return acc;
        },
        async deleteFile(path, sha, message = 'delete', opts = {}) {
            if (this.isGitlab()) return gitlab.deleteFile(path, sha, message, opts);
            const baseUrl = this.url(path);
            const isGh = this.isGithub();
            let url;
            let fetchOpts;
            if (isGh) {
                url = baseUrl;
                fetchOpts = {
                    method: 'DELETE',
                    headers: this.auth(),
                    body: JSON.stringify({ message: message || 'delete', sha: String(sha || '') }),
                    cache: 'no-store',
                };
            } else {
                const sep = baseUrl.includes('?') ? '&' : '?';
                url = `${baseUrl}${sep}access_token=${encodeURIComponent(settings.token)}&sha=${encodeURIComponent(String(sha || ''))}&message=${encodeURIComponent(message || 'delete')}&_=${Date.now()}`;
                fetchOpts = { method: 'DELETE', headers: this.auth(), cache: 'no-store' };
            }
            const ctl = new AbortController();
            const timer = setTimeout(() => ctl.abort(), 45000);
            let r;
            try {
                r = await this.fetchWrapped(url, { ...fetchOpts, signal: ctl.signal });
            } catch (delNetErr) {
                if (isGh) this.invalidateGhTree();
                throw delNetErr;
            } finally {
                clearTimeout(timer);
            }
            if (r.status === 404) {
                this.ghTreeDrop(path);
                if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
                return;
            }
            if (!r.ok) {
                if (isGh) this.invalidateGhTree();
                const txt = await r.text().catch(() => '');
                const er = this.errOf(r, path, txt);
                recordDiag('warn', 'git-del', er.message, { status: r.status, path }, secrets());
                throw er;
            }
            this.ghTreeDrop(path);
            if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
        },
        async history(path) {
            if (this.isGitlab()) return gitlab.history(path);
            const url = `${this.base}/repos/${settings.owner}/${settings.repo}/commits/${encodeURIComponent(path)}?access_token=${encodeURIComponent(settings.token)}`;
            const r = await this.fetchWrapped(url, { headers: this.auth(), cache: 'no-store' });
            if (!r.ok) return [];
            const j = await r.json().catch(() => ({}));
            return j.history || [];
        },
        async test() {
            const base = this.base;
            const isGh = this.isGithub(), isGl = this.isGitlab();
            const url = `${base}/user${isGh ? '' : (isGl ? '?private_token=' : '?access_token=') + encodeURIComponent(settings.token)}`;
            const headers = isGl
                ? { 'PRIVATE-TOKEN': settings.token }
                : (isGh ? { 'Authorization': 'Bearer ' + settings.token, 'Accept': 'application/vnd.github+json' } : { 'Authorization': 'token ' + settings.token });
            const r = await this.fetchWrapped(url, { headers, cache: 'no-store' });
            if (!r.ok) throw new SyncError('HTTP ' + r.status, { status: r.status, category: r.status === 401 || r.status === 403 ? 'auth' : 'network' });
            const u = await r.json();
            return u.login || u.username || 'OK';
        },
    };

    return GitBackend;
}
