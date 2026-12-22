// st-chat-sync / src/transport/git-backend.js
// First-class GitHub + Gitee backend (delegates GitLab v4 calls to isolated gitlab-backend.js; zero DOM dependency).

import { SyncError, recordDiag } from '../shared/errors.js?b=0.14.0';
import { b64Encode, b64Decode } from '../shared/codec.js?b=0.14.0';
import { createGitLabAdapter } from './gitlab-backend.js?b=0.14.0';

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
}) {
    const secrets = () => [settings.token];

    async function fetchWrapped(url, opts) {
        try {
            return await fetch(url, opts);
        } catch (e) {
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
            if (n === 409) {
                return new SyncError('云端文件冲突（409）· ' + (txt || '已被另一端更新') + (path ? '（' + path + '）' : ''), {
                    category: 'conflict', status: 409, path,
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
            const timeout = opts.timeout || 45000;
            const url = opts.absUrl
                ? String(opts.absUrl)
                : `${this.url(path)}${this.isGithub() || this.isGitlab() ? '' : '?access_token=' + encodeURIComponent(settings.token)}${this.isGithub() || this.isGitlab() ? '' : '&_=' + Date.now()}`;
            const doFetch = () => {
                const ctl = new AbortController();
                const timer = setTimeout(() => ctl.abort(), timeout);
                return fetch(url, { method, headers: this.auth(), body: opts.body, cache: 'no-store', signal: ctl.signal })
                    .finally(() => clearTimeout(timer));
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
        async getText(path) {
            if (this.isGitlab()) return gitlab.getText(path);
            if (this.isGithub()) {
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
        async getBase64(path) {
            if (this.isGitlab()) return gitlab.getBase64(path);
            if (this.isGithub()) {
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
            const response = await this.req(path, { absUrl: url });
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
            if (!newSha) throw new SyncError('云端写入未返回文件确认（SHA 缺失）：' + path, { category: 'integrity', status: r.status, path });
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
            if (!newSha) throw new SyncError('云端写入未返回文件确认（SHA 缺失）：' + path, { category: 'integrity', status: r.status, path });
            this.ghTreePatch(path, newSha);
            if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
            return newSha;
        },
        async listDir(path) {
            const arr = await this.listEntries(path);
            return arr.filter((x) => x.type === 'dir').map((x) => x.name);
        },
        async ghTree() {
            const now = Date.now();
            const cur = getGhTreeCache();
            if (cur && cur.arr && now - cur.ts < 300000) return cur.arr;
            try {
                const url = `${this.base}/repos/${settings.owner}/${settings.repo}/git/trees/HEAD?recursive=1`;
                const r = await this.req('', { absUrl: url });
                if (!r.ok) return null;
                const j = await r.json().catch(() => null);
                if (!j || !Array.isArray(j.tree)) return null;
                if (j.truncated) return null;
                setGhTreeCache({ ts: now, arr: j.tree });
                return j.tree;
            } catch (e) {
                recordDiag('info', 'gh-tree', 'git tree fallback to contents API: ' + String(e && e.message || e), null, secrets());
                return null;
            }
        },
        async ghListFromTree(dir) {
            const tree = await this.ghTree();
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
                const c = getGhTreeCache();
                if (!c || !Array.isArray(c.arr) || !path) return;
                const p = String(path).replace(/^\/+/, '');
                const hit = c.arr.find((e) => e.path === p);
                if (hit) { if (sha) hit.sha = sha; }
                else c.arr.push({ path: p, mode: '100644', type: 'blob', sha: sha || '' });
                const segs = p.split('/');
                let acc = '';
                for (let i = 0; i < segs.length - 1; i++) {
                    acc = acc ? acc + '/' + segs[i] : segs[i];
                    if (!c.arr.some((e) => e.path === acc && e.type === 'tree')) {
                        c.arr.push({ path: acc, mode: '040000', type: 'tree', sha: '' });
                    }
                }
            } catch { /* non-critical cache patch */ }
        },
        ghTreeDrop(path) {
            try {
                const c = getGhTreeCache();
                if (!c || !Array.isArray(c.arr) || !path) return;
                const p = String(path).replace(/^\/+/, '');
                c.arr = c.arr.filter((e) => !(e.path === p || String(e.path).startsWith(p + '/')));
            } catch { /* non-critical cache drop */ }
        },
        async listEntries(path) {
            if (this.isGitlab()) return gitlab.listEntries(path);
            if (this.isGithub()) {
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
            } finally {
                clearTimeout(timer);
            }
            if (r.status === 404) {
                this.ghTreeDrop(path);
                if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
                return;
            }
            if (!r.ok) {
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
