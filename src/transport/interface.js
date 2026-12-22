// st-chat-sync / src/transport/interface.js
// Unified backend router, directory/tree caches, and Gitee compatibility facade (zero DOM dependency).

import { recordDiag } from '../shared/errors.js?b=0.14.0';
import { createGitBackend } from './git-backend.js?b=0.14.0';
import { createCFBackend, CF_NET, __csCfApiMsg, __csCfWriteRetryable } from './cf-backend.js?b=0.14.0';

export { CF_NET, __csCfApiMsg, __csCfWriteRetryable };

export function createTransport({
    settings,
    saveSettingsDebounced,
    onQuota,
    onDbQueries,
    onExtraClearCaches,
}) {
    const __dirEntryCache = {};
    let __ghTreeCache = { ts: 0, arr: null };

    function __csCfRoot() { return String(settings.cfUrl || '').trim().replace(/\/+$/, ''); }
    function __csCfEncPath(p) { return String(p).split('/').map(encodeURIComponent).join('/'); }
    function csIsCF() { return String(settings.backend || '') === 'cf'; }

    function __csBase() {
        if (csIsCF()) return __csCfRoot();
        const v = String(settings.server || '').trim();
        if (v) return v.replace(/\/$/, '');
        return (String(settings.owner || '').trim() ? 'https://gitee.com/api/v5' : 'https://api.github.com');
    }

    function csPlatformName() {
        if (csIsCF()) return 'Cloudflare(自建)';
        const b = __csBase();
        return b.includes('gitlab.com') ? 'GitLab' : (b.includes('github') ? 'GitHub' : 'Gitee');
    }

    function csConfigured() {
        return csIsCF()
            ? !!(__csCfRoot() && String(settings.cfKey || '').trim())
            : !!(settings.owner && settings.repo && settings.token);
    }

    function csBackendLabel() {
        if (csIsCF()) {
            return String(settings.cfName || '').trim() || (() => {
                try { return new URL(__csCfRoot()).host; }
                catch { return __csCfRoot() || '（未配置）'; }
            })();
        }
        return (settings.owner && settings.repo) ? `${settings.owner}/${settings.repo}` : '（未配置）';
    }

    function csNetHint() {
        if (csIsCF()) return '连不上这个自建后端（地址打不开 / 部署还没生效，Pages 首次约 1 分钟 / 域名被拦截）';
        return '网络 / 代理问题（不是令牌）· 连 GitHub：国内常被墙，开代理；连 Gitee：相反，请关代理';
    }

    function __evictChatsDirOf(filePath) {
        try {
            const p = String(filePath || '');
            const i = p.indexOf('/chats/');
            if (i < 0) return;
            const dir = p.slice(0, i + 6);
            delete __dirEntryCache[dir];
            for (const k of Object.keys(__dirEntryCache)) {
                if (k.startsWith(dir + '/')) delete __dirEntryCache[k];
            }
        } catch { /* non-critical cache eviction */ }
    }

    const GitBackend = createGitBackend({
        settings,
        getBase: __csBase,
        getPlatformName: csPlatformName,
        getNetHint: csNetHint,
        saveSettingsDebounced,
        onQuota,
        evictChatsDirOf: __evictChatsDirOf,
        getGhTreeCache: () => __ghTreeCache,
        setGhTreeCache: (v) => { __ghTreeCache = v; },
    });

    const CFBackend = createCFBackend({
        settings,
        getCfRoot: __csCfRoot,
        encPath: __csCfEncPath,
        evictChatsDirOf: __evictChatsDirOf,
        onDbQueries,
    });

    function csBackend() { return csIsCF() ? CFBackend : GitBackend; }

    // Mutable facade preserving full compatibility with existing callers & window.__stChatSyncDebug.Gitee stubs.
    const Gitee = {
        get base() { return csBackend().base; },
        isGithub() { return !csIsCF() && GitBackend.isGithub(); },
        isGitlab() { return !csIsCF() && GitBackend.isGitlab(); },
        isCf() { return csIsCF(); },
        getText: (...a) => csBackend().getText(...a),
        getBase64: (...a) => csBackend().getBase64(...a),
        putText: (...a) => csBackend().putText(...a),
        putBase64: (...a) => csBackend().putBase64(...a),
        listDir: (...a) => csBackend().listDir(...a),
        listEntries: (...a) => csBackend().listEntries(...a),
        listAllFiles: (...a) => csBackend().listAllFiles(...a),
        deleteFile: (...a) => csBackend().deleteFile(...a),
        history: (...a) => csBackend().history(...a),
        test: (...a) => csBackend().test(...a),
        usage: (...a) => csBackend().usage(...a),
        assertWritePrecondition: (...a) => csBackend().assertWritePrecondition && csBackend().assertWritePrecondition(...a),
        cfRawUrl(path) { return csIsCF() ? CFBackend.rawUrl(path) : ''; },
    };

    async function csReadBigText(path) {
        if (!Gitee.isCf()) return Gitee.getText(path);
        return await CFBackend.rawText(path);
    }

    async function csCfShaOnly(path, gitGetter) {
        if (!Gitee.isCf()) return await gitGetter();
        return await CFBackend.headMeta(path);
    }

    function csClearCaches() {
        try { for (const k of Object.keys(__dirEntryCache)) delete __dirEntryCache[k]; } catch { }
        __ghTreeCache = { ts: 0, arr: null };
        if (typeof onExtraClearCaches === 'function') {
            try { onExtraClearCaches(); } catch { }
        }
    }

    function csSwitchBackendReset() {
        settings.lastCloudSha = {};
        settings.lastLocalMTime = {};
        settings.lastCloudMsgSha = {};
        settings.cardPending = {};
        settings.__csHealSeen = {};
        delete settings.pendingCloudDeletes;
        delete settings.pendingCloudListRestores;
        if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced();
    }

    async function __cachedListEntries(dir) {
        const hit = __dirEntryCache[dir];
        const ttl = /\/chats\/?$/.test(String(dir)) ? 20000 : 300000;
        if (hit && Date.now() - hit.ts < ttl) return hit.arr;
        const arr = await Gitee.listEntries(dir);
        __dirEntryCache[dir] = { ts: Date.now(), arr };
        return arr;
    }

    // P0/P1 fix: listEntries already returns [] for 404. Non-404 network/auth/500 errors MUST propagate
    // instead of returning a bogus empty Map that causes false diffing or N redundant downloads.
    async function cloudShaMap(dirPath) {
        try {
            const m = new Map();
            for (const e of await __cachedListEntries(dirPath)) {
                if (e && e.type === 'file') m.set(e.path, e.sha);
            }
            return m;
        } catch (err) {
            recordDiag('error', 'cloudShaMap', String((err && err.message) || err), { dirPath }, [settings.token, settings.cfKey]);
            throw err;
        }
    }

    return {
        GitBackend,
        CFBackend,
        CF_NET,
        Gitee,
        __csBase,
        __csCfRoot,
        __csCfEncPath,
        csIsCF,
        csBackend,
        csConfigured,
        csPlatformName,
        csBackendLabel,
        csNetHint,
        csClearCaches,
        csSwitchBackendReset,
        csReadBigText,
        csCfShaOnly,
        __dirEntryCache,
        __cachedListEntries,
        __evictChatsDirOf,
        cloudShaMap,
    };
}
