// st-chat-sync / src/transport/cf-backend.js
// Isolated Cloudflare Pages/D1 compatibility adapter (zero DOM dependency).

import { SyncError, recordDiag, recordNetStat } from '../shared/errors.js?b=0.15.4';
import { b64Encode, b64Decode, bytesToB64 } from '../shared/codec.js?b=0.15.4';

export const CF_NET = { stallMs: 20000, capMs: 120000, maxTry: 3, waitMinMs: 1000, waitMaxMs: 3000 };

function cfNetRetryWaitMs() {
    const a = Math.max(0, Number(CF_NET.waitMinMs) || 0);
    const b = Math.max(a, Number(CF_NET.waitMaxMs) || a);
    return a + Math.floor(Math.random() * (b - a + 1));
}

export function __csCfApiMsg(status, bodyText) {
    let code = '', msg = '';
    try {
        const j = JSON.parse(String(bodyText || '') || '{}');
        code = String((j && j.error) || '');
        msg = String((j && j.message) || '');
    } catch { /* non-JSON body */ }
    const tail = msg
        ? ' · 后端原话：' + msg.replace(/\s+/g, ' ').slice(0, 150)
        : (bodyText ? ' · 后端原话：' + String(bodyText).replace(/\s+/g, ' ').slice(0, 150) : '');
    if (status === 401) {
        if (code === 'no_key') return '这个后端要访问码：插件里没带上（或没填）——回「设置 → 云平台 → 访问码」填上';
        return '访问码不对：整段重新贴一遍（注意首尾空格 / 别漏字符）；要是刚改过码，另一台设备也要改' + tail;
    }
    if (status === 403) return '后端拒绝了（403）：访问码不对这个部署、或这个部署被限制' + tail;
    if (status === 404) return '云端没有这个文件 / 地址' + tail;
    if (status === 409) return '云端这份已经被另一端改过（或正在被写）⇒ 先重新读一遍再点一次，别覆盖掉另一台设备的更新';
    if (status === 413) return '这个文件太大，后端不收（413）' + tail;
    if (status === 429) return '请求太密被限流（429）· 等 5~10 秒再点一次';
    if (status === 502 || status === 503 || status === 504) return '自建后端临时故障（HTTP ' + status + '）· 已自动重试过一轮 · 稍等几秒再点一次';
    if (status === 500) {
        if (code === 'no_key_configured') return '后端还没设访问码 ⇒ 回部署脚本最后一步，把 access_key 写进 D1（写好了再点「连接」）';
        if (code === 'no_d1') return '这个部署还没绑 D1 数据库（绑定名必须是 DB）⇒ 去它的设置里加一个 D1 绑定';
        if (code === 'db_not_migrated') return '后端数据库还没建表 ⇒ 跑一遍 schema.sql（部署脚本里那一步）';
        return '自建后端内部出错（HTTP 500）· 稍等几秒再点一次；反复如此就把这行诊断发给开发者' + tail;
    }
    if (status === 400) return '后端拒绝了这个请求（400）' + tail;
    return '自建后端返回 HTTP ' + status + tail;
}

export function __csCfNetFailMsg(lastErr, retries, isRead) {
    const aborted = !!(lastErr && lastErr.name === 'AbortError');
    const how = isRead ? '已自动重试 ' + retries + ' 次仍没通' : '写请求不重复提交（只有无 sha 的覆盖式写会自动重试一次；带 sha 的条件写不重试）';
    const raw = String((lastErr && lastErr.message) || lastErr || '').replace(/\s+/g, ' ').slice(0, 60);
    return aborted
        ? '超时（自己等太久）：请求一直没响应 · 这是"你到 Cloudflare 的一跳"不稳，不是地址 / 访问码的问题 · ' + how + ' ⇒ 过一会儿再点一次；经常这样就把「云平台」换成 Gitee/GitHub'
        : '连接被掐（Failed to fetch）：网络 / 运营商 / 代理把这条连接掐了 · ' + how + ' ⇒ 过一会儿再点一次；经常这样就把「云平台」换成 Gitee/GitHub' + (raw && !/failed to fetch/i.test(raw) ? ' · 原始信息：' + raw : '');
}

export function __csCfWriteRetryable(e) {
    const m = String((e && e.message) || e || '');
    if (/^自建后端临时故障（HTTP (502|503|504)）/.test(m)) return true;
    if (/^自建后端内部出错（HTTP 500）/.test(m)) return true;
    if (/^超时（自己等太久）/.test(m)) return true;
    if (/^连接被掐（Failed to fetch）/.test(m)) return true;
    return false;
}

export function createCFBackend({ settings, getCfRoot, encPath, evictChatsDirOf, onDbQueries }) {
    const secrets = () => [settings.cfKey];
    let serverCaps = { base: '', version: '', createOnly: false, atomicDelete: false };

    let generation = 0;
    const validVersion = v => typeof v === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v) ? v : '';
    function versionAtLeast(ver, minTuple) {
        if (!validVersion(ver)) return false;
        const parts = String(ver || '').trim().split('.').map((x) => Number(x));
        if (!parts.length || parts.some((n) => !Number.isFinite(n))) return false;
        for (let i = 0; i < minTuple.length; i++) {
            const a = parts[i] || 0;
            const b = minTuple[i] || 0;
            if (a > b) return true;
            if (a < b) return false;
        }
        return true;
    }

    const CFBackend = {
        get base() { return getCfRoot(); },
        get capabilities() {
            return serverCaps.base === this.base ? { ...serverCaps } : { version: '', createOnly: false, atomicDelete: false };
        },
        resetCapabilities() {
            generation++;
            serverCaps = { base: this.base, version: '', createOnly: false, atomicDelete: false };
            try { this.onCapabilities?.(); } catch { /* UI must not affect transport */ }
        },
        protectionMessage(deleting) {
            const reason = deleting ? '为避免误删云端的新内容，已暂停这次删除。' : '为避免覆盖云端已有内容，已暂停这次上传。';
            const v = this.capabilities.version;
            return reason + (v && !versionAtLeast(v, [1,0,deleting ? 3 : 2])
                ? 'Cloudflare 同步服务版本较旧（' + v + '）。请打开「连接配置」查看「如何更新」，更新后点「重新检测」。'
                : '暂时无法确认 Cloudflare 的保护功能。请在「连接配置」点「重新检测」，先不用重新部署。');
        },
        supportsCreateOnly() {
            return serverCaps.base === this.base && serverCaps.createOnly === true;
        },
        supportsAtomicDelete() {
            return serverCaps.base === this.base && serverCaps.atomicDelete === true;
        },
        assertWritePrecondition(path, opts = {}) {
            if (opts && opts.createOnly && !opts.sha && !this.supportsCreateOnly()) {
                const er = new SyncError(
                    this.protectionMessage(false),
                    { category: 'conflict', code: 'CF_CREATE_ONLY_UNSUPPORTED', path },
                );
                recordDiag('warn', 'cf-create-only', er.message, { path, serverVersion: serverCaps.version || 'unknown' }, secrets());
                throw er;
            }
            if (opts && opts.requireAtomicDelete && !this.supportsAtomicDelete()) {
                const er = new SyncError(
                    this.protectionMessage(true),
                    { category: 'conflict', code: 'CF_ATOMIC_DELETE_UNSUPPORTED', path },
                );
                recordDiag('warn', 'cf-atomic-delete', er.message, { path, serverVersion: serverCaps.version || 'unknown' }, secrets());
                throw er;
            }
        },
        captureCapabilities(r, identity, base = this.base) {
            if (base !== this.base || (!r.ok && r.status !== 404)) return;
            const header = (r.headers.get('x-ywp-version') || '').trim();
            const tokens = (r.headers.get('x-ywp-capabilities') || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
            if (!identity && !header && !tokens.length) return;
            if (identity && (identity.ok !== true || identity.service !== 'ywp-sync-cf')) {
                this.resetCapabilities();
                return;
            }
            const body = identity?.ok === true && identity.service === 'ywp-sync-cf' ? identity.version : '';
            const mismatch = header && body && header !== body;
            const version = mismatch ? '' : validVersion(header || body);
            serverCaps = {
                base, version,
                createOnly: !mismatch && (tokens.includes('create-only') || versionAtLeast(version, [1,0,2])),
                atomicDelete: !mismatch && (tokens.includes('atomic-delete') || versionAtLeast(version, [1,0,3])),
            };
            try { this.onCapabilities?.(); } catch { /* UI must not affect transport */ }
        },
        isCf() { return true; },
        isGithub() { return false; },
        isGitlab() { return false; },
        encPath(p) { return encPath(p); },
        url(path) { return `${this.base}/api/${this.encPath(path)}`; },
        listUrl(dir, recursive) { return `${this.base}/api-list/${this.encPath(dir)}?recursive=${recursive ? 1 : 0}`; },
        rawUrl(path) { return `${this.url(path)}?raw=1&key=${encodeURIComponent(String(settings.cfKey || ''))}`; },
        auth(extra = {}) { return { 'Content-Type': 'application/json', 'X-YWP-KEY': String(settings.cfKey || ''), ...extra }; },
        async readGuarded(url, method) {
            const ctl = new AbortController();
            let stallTimer = 0;
            const clearAll = () => { clearTimeout(stallTimer); clearTimeout(capTimer); };
            const arm = () => {
                clearTimeout(stallTimer);
                stallTimer = setTimeout(() => { try { ctl.abort(); } catch { } }, Math.max(50, Number(CF_NET.stallMs) || 20000));
            };
            const capTimer = setTimeout(() => { try { ctl.abort(); } catch { } }, Math.max(100, Number(CF_NET.capMs) || 120000));
            arm();
            let r = null;
            try { r = await fetch(url, { method: method || 'GET', headers: this.auth(), cache: 'no-store', signal: ctl.signal }); }
            catch (e) { clearAll(); throw e; }
            if (!r.body) { clearAll(); return r; }
            const reader = r.body.getReader();
            const chunks = [];
            let total = 0;
            try {
                for (;;) {
                    arm();
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value && value.length) { chunks.push(value); total += value.length; }
                }
            } catch (e) { clearAll(); throw e; }
            clearAll();
            try {
                const all = new Uint8Array(total);
                let off = 0;
                for (const c of chunks) { all.set(c, off); off += c.length; }
                return new Response(all, { status: r.status, statusText: r.statusText, headers: r.headers });
            } catch {
                return r;
            }
        },
        async req(path, opts = {}) {
            const base = this.base, epoch = generation;
            const method = opts.method || 'GET';
            const isRead = (method === 'GET' || method === 'HEAD');
            const timeout = opts.timeout || 45000;
            const url = opts.absUrl ? String(opts.absUrl) : this.url(path);
            const doFetchWrite = () => {
                const ctl = new AbortController();
                const timer = setTimeout(() => ctl.abort(), timeout);
                return fetch(url, { method, headers: this.auth(opts.extraHeaders || {}), body: opts.body, cache: 'no-store', signal: ctl.signal })
                    .finally(() => clearTimeout(timer));
            };
            const maxTry = (isRead && !opts.noRetry) ? Math.max(1, Number(CF_NET.maxTry) || 3) : 1;
            const upBytes = typeof opts.body === 'string' ? opts.body.length : ((opts.body && Number(opts.body.byteLength)) || 0);
            let r = null, lastErr = null, tries = 0;
            for (let attempt = 0; attempt < maxTry; attempt++) {
                tries++;
                const t0 = Date.now();
                try {
                    r = isRead ? await this.readGuarded(url, method) : await doFetchWrite();
                    let downBytes = 0;
                    try { downBytes = Number(r && r.headers && r.headers.get && r.headers.get('content-length')) || 0; } catch { }
                    recordNetStat({ method, status: r && r.status, upBytes, downBytes, ms: Date.now() - t0 });
                }
                catch (e) {
                    recordNetStat({ method, status: 0, upBytes, downBytes: 0, ms: Date.now() - t0, networkError: true });
                    lastErr = e; r = null;
                    if (attempt < maxTry - 1) await new Promise((rs) => setTimeout(rs, cfNetRetryWaitMs()));
                    continue;
                }
                if (r.ok) break;
                const retryable = isRead && (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504);
                if (!retryable || attempt >= maxTry - 1) break;
                const w = this.retryWaitMs(r);
                if (w > 8000) break;
                await new Promise((rs) => setTimeout(rs, Math.max(600, w)));
            }
            if (!r) {
                const er = new SyncError(__csCfNetFailMsg(lastErr, Math.max(0, tries - 1), isRead), {
                    category: 'network', retryable: isRead, path, csNetErr: true, cause: lastErr,
                });
                recordDiag('warn', 'cf-net', er.message, { method, path }, secrets());
                throw er;
            }
            this.captureQuota(r);
            if (epoch === generation && base === this.base && url !== base + '/api-test') this.captureCapabilities(r, undefined, base);
            if (!r.ok && r.status !== 404) {
                const txt = await r.clone().text().catch(() => '');
                const er = this.errOf(r, path, txt);
                recordDiag('warn', 'cf-http', er.message, { method, status: r.status, path }, secrets());
                throw er;
            }
            if (!r.ok && r.status === 404 && method !== 'GET' && method !== 'HEAD' && method !== 'DELETE') {
                const txt = await r.clone().text().catch(() => '');
                const er = this.errOf(r, path, txt);
                recordDiag('warn', 'cf-http', er.message, { method, status: 404, path }, secrets());
                throw er;
            }
            return r;
        },
        async rawBytes(path) {
            const r = await this.req('', { absUrl: `${this.url(path)}?raw=1` });
            if (r.status === 404) return null;
            const sha = this.requireFileSha(r.headers.get('X-YWP-SHA'));
            const bytes = new Uint8Array(await r.arrayBuffer());
            return { bytes, sha, size: bytes.length };
        },
        async rawText(path) {
            const g = await this.rawBytes(path);
            if (!g) return null;
            try {
                const s = new TextDecoder('utf-8', { fatal: true }).decode(g.bytes);
                return { content: s, sha: g.sha };
            } catch (e) {
                const er = new SyncError(`自建云端文件 UTF-8 解码失败（数据可能损坏）：${path}`, {
                    category: 'integrity', path, cause: e,
                });
                recordDiag('error', 'cf-decode', er.message, { path, bytes: g.bytes.length }, secrets());
                throw er;
            }
        },
        async headMeta(path) {
            const r = await this.req('', { absUrl: this.url(path), method: 'HEAD' });
            if (r.status === 404) return null;
            return { sha: this.requireFileSha(r.headers.get('X-YWP-SHA')), size: Number(r.headers.get('X-YWP-SIZE')) || 0 };
        },
        errOf(r, path, bodyText) {
            const st = r && r.status;
            const base = __csCfApiMsg(st, bodyText);
            const p = String(path || '');
            const msg = p && p.length <= 120 && !base.includes(p) ? base + '（路径 ' + p + '）' : base;
            const cat = st === 401 || st === 403 ? 'auth'
                : (st === 409 ? 'conflict'
                    : (st === 429 ? 'rate_limit'
                        : (st === 404 ? 'not_found'
                            : (st === 502 || st === 503 || st === 504 ? 'network' : 'unknown'))));
            return new SyncError(msg, { category: cat, status: st || 0, path });
        },
        captureQuota(r) {
            try {
                const n = Number(r.headers.get('x-ywp-db-queries')) || 0;
                if (typeof onDbQueries === 'function') onDbQueries(n);
            } catch { /* non-critical */ }
        },
        rateHeaders() { return { remaining: '', limit: '', reset: 0, retryAfter: 0 }; },
        isRateLimit() { return false; },
        retryWaitMs() { return 1800; },
        requireFileSha(sha, operation = '读取', status = 0) {
            if (!/^[a-f0-9]{40}$/i.test(sha || '')) {
                throw new SyncError(`自建云端${operation}没有返回有效的文件确认，请检查后端地址和部署`, {
                    category: 'integrity',
                    ...(status ? { status } : {}),
                });
            }
            return sha;
        },
        async getText(path) {
            const r = await this.req(path);
            if (r.status === 404) return null;
            const j = await r.json().catch(() => null);
            if (typeof j?.content !== 'string' || !['base64', 'utf8'].includes(j.encoding)) {
                throw new SyncError('自建云端没有返回文件内容，请检查后端地址和部署', { category: 'integrity', path });
            }
            this.requireFileSha(j.sha);
            if (j.encoding === 'base64') return { content: b64Decode(j.content), sha: j.sha };
            return { content: String(j.content == null ? '' : j.content), sha: j.sha };
        },
        async getBase64(path) {
            const g = await this.rawBytes(path);
            if (!g) return null;
            return { b64: bytesToB64(g.bytes), sha: g.sha };
        },
        async putText(path, content, sha, message, opts = {}) {
            const body = { content: b64Encode(content), message: message || `sync ${path}` };
            const extraHeaders = {};
            let noIdempotentRetry = false;
            if (sha) {
                body.sha = sha;
            } else if (opts && opts.createOnly) {
                if (!this.supportsCreateOnly()) {
                    const er = new SyncError(
                        this.protectionMessage(false),
                        { category: 'conflict', code: 'CF_CREATE_ONLY_UNSUPPORTED', path },
                    );
                    recordDiag('warn', 'cf-create-only', er.message, { path, serverVersion: serverCaps.version || 'unknown' }, secrets());
                    throw er;
                }
                body.createOnly = true;
                extraHeaders['If-None-Match'] = '*';
                noIdempotentRetry = true;
            }
            const r = await this.putIdempotent(path, body, { extraHeaders, noIdempotentRetry });
            const j = await r.json().catch(() => null);
            const newSha = this.requireFileSha(j?.content?.sha || j?.sha, '上传', r.status);
            if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
            return newSha;
        },
        async putIdempotent(path, bodyObj, opts = {}) {
            const body = JSON.stringify(bodyObj);
            const one = () => this.req(path, { method: 'PUT', body, noRetry: true, extraHeaders: opts.extraHeaders });
            try {
                return await one();
            } catch (e) {
                if ((bodyObj && (bodyObj.sha || bodyObj.createOnly)) || opts.noIdempotentRetry) throw e;
                if (!__csCfWriteRetryable(e)) throw e;
                recordDiag('warn', 'cf-retry', '写请求遇到瞬时错误，自动重试一次', { path, error: String((e && e.message) || e).slice(0, 140) }, secrets());
                try { console.warn('[chat-sync] 写 ' + path + ' 遇到瞬时错误，自动重试一次：' + String((e && e.message) || e).slice(0, 140)); } catch { }
                await new Promise((rs) => setTimeout(rs, 1200));
                try { return await one(); }
                catch (e2) {
                    const m = String((e2 && e2.message) || e2);
                    const err = new SyncError(m + '（这个写已自动重试一次，仍失败）', { category: 'network', path, cause: e2 });
                    throw err;
                }
            }
        },
        async putBase64(path, b64, sha, message, opts = {}) {
            const body = { content: String(b64 || '').replace(/\s/g, ''), message: message || `sync ${path}` };
            const extraHeaders = {};
            let noIdempotentRetry = false;
            if (sha) {
                body.sha = sha;
            } else if (opts && opts.createOnly) {
                if (!this.supportsCreateOnly()) {
                    const er = new SyncError(
                        this.protectionMessage(false),
                        { category: 'conflict', code: 'CF_CREATE_ONLY_UNSUPPORTED', path },
                    );
                    recordDiag('warn', 'cf-create-only', er.message, { path, serverVersion: serverCaps.version || 'unknown' }, secrets());
                    throw er;
                }
                body.createOnly = true;
                extraHeaders['If-None-Match'] = '*';
                noIdempotentRetry = true;
            }
            const r = await this.putIdempotent(path, body, { extraHeaders, noIdempotentRetry });
            const j = await r.json().catch(() => null);
            const newSha = this.requireFileSha(j?.content?.sha || j?.sha, '上传', r.status);
            if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
            return newSha;
        },
        async listDir(path) {
            const arr = await this.listEntries(path);
            return arr.filter((x) => x.type === 'dir').map((x) => x.name);
        },
        async listEntries(path) {
            const abs = this.listUrl(path, false);
            const r = await this.req('', { absUrl: abs });
            if (r.status === 404) return [];
            const j = await r.json().catch(() => null);
            if (!Array.isArray(j)) throw new SyncError('自建云端没有返回目录，请检查后端地址和部署', { category: 'integrity', path });
            return j.map((x) => ({
                name: x.name,
                path: x.path,
                type: x.type === 'dir' ? 'dir' : 'file',
                sha: x.type === 'dir' ? '' : (x.sha || ''),
                size: Number(x.size) || 0,
            }));
        },
        async listAllFiles(path, acc = []) {
            const abs = this.listUrl(path, true);
            const r = await this.req('', { absUrl: abs });
            if (r.status === 404) return acc;
            const j = await r.json().catch(() => null);
            if (!Array.isArray(j)) throw new SyncError('自建云端没有返回目录，请检查后端地址和部署', { category: 'integrity', path });
            const out = j.filter((x) => x.type === 'file').map((x) => ({ path: x.path, sha: x.sha || '', size: Number(x.size) || 0 }));
            return acc.concat(out);
        },
        async deleteFile(path, sha, _message = 'delete', opts = {}) {
            if (opts && opts.requireConditional && sha && !this.supportsAtomicDelete()) {
                const er = new SyncError(
                    this.protectionMessage(true),
                    { category: 'conflict', code: 'CF_ATOMIC_DELETE_UNSUPPORTED', path },
                );
                recordDiag('warn', 'cf-atomic-delete', er.message, { path, serverVersion: serverCaps.version || 'unknown' }, secrets());
                throw er;
            }
            const url = `${this.url(path)}${sha ? '?sha=' + encodeURIComponent(String(sha)) : ''}`;
            let r = null;
            try {
                const ctl = new AbortController();
                const timer = setTimeout(() => ctl.abort(), 45000);
                try { r = await fetch(url, { method: 'DELETE', headers: this.auth(), cache: 'no-store', signal: ctl.signal }); }
                finally { clearTimeout(timer); }
            } catch (e) {
                const er = new SyncError(__csCfNetFailMsg(e, 0, false), { category: 'network', path, csNetErr: true, cause: e });
                recordDiag('warn', 'cf-del', er.message, { path }, secrets());
                throw er;
            }
            if (r.status === 404) {
                if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
                return;
            }
            if (!r.ok) {
                const txt = await r.text().catch(() => '');
                const er = this.errOf(r, path, txt);
                recordDiag('warn', 'cf-del', er.message, { status: r.status, path }, secrets());
                throw er;
            }
            if (typeof evictChatsDirOf === 'function') evictChatsDirOf(path);
        },
        async history() { return []; },
        async test() {
            const base = this.base, epoch = generation;
            const r = await this.req('', { absUrl: base + '/api-test' });
            if (!r.ok) throw this.errOf(r, '/api-test', await r.text().catch(() => ''));
            const j = await r.json().catch(() => ({}));
            if (epoch === generation) this.captureCapabilities(r, j, base);
            return j.username || j.login || j.service || 'OK';
        },
        async usage() {
            const base = this.base, epoch = generation;
            const r = await this.req('', { absUrl: base + '/api-test' });
            if (!r.ok) return null;
            const j = await r.json().catch(() => ({}));
            if (epoch === generation) this.captureCapabilities(r, j, base);
            return { bytes: Number(j.bytes) || 0, files: Number(j.files) || 0 };
        },
    };

    return CFBackend;
}
