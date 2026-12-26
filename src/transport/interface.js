// st-chat-sync / src/transport/interface.js
// Unified backend router, directory/tree caches, and Gitee compatibility facade (zero DOM dependency).

import { recordDiag, extractSafeErrorMeta } from '../shared/errors.js?b=0.15.4';
import { createGitBackend } from './git-backend.js?b=0.15.4';
import { createGitHubBatchPublisher } from './github-batch.js?b=0.15.4';
import { createCFBackend, CF_NET, __csCfApiMsg, __csCfWriteRetryable } from './cf-backend.js?b=0.15.4';

export { CF_NET, __csCfApiMsg, __csCfWriteRetryable };

export function createTransport({
    bindCommitProgress,
    settings,
    saveSettingsDebounced,
    onQuota,
    onDbQueries,
    onExtraClearCaches,
}) {
    const __dirEntryCache = {};
    let __ghTreeEpoch = 0;
    let __ghTreeCache = { ts: 0, arr: null, complete: false, truncated: false, repoKey: '', pathMap: null, backoffUntil: 0, epoch: 0 };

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
        getGhTreeEpoch: () => __ghTreeEpoch,
        bumpGhTreeEpoch: () => { __ghTreeEpoch += 1; return __ghTreeEpoch; },
    });

    const CFBackend = createCFBackend({
        settings,
        getCfRoot: __csCfRoot,
        encPath: __csCfEncPath,
        evictChatsDirOf: __evictChatsDirOf,
        onDbQueries,
    });

    const GitHubBatch = createGitHubBatchPublisher({
        bindCommitProgress,
        settings,
        gitBackend: GitBackend,
        evictChatsDirOf: __evictChatsDirOf,
    });

    function csBackend() { return csIsCF() ? CFBackend : GitBackend; }

    // Mutable facade preserving full compatibility with existing callers & window.__stChatSyncDebug.Gitee stubs.
    const __defaultGetBase64 = (...a) => csBackend().getBase64(...a);
    const __defaultGetMeta = (...a) => (csBackend().getMeta ? csBackend().getMeta(...a) : null);
    const Gitee = {
        get base() { return csBackend().base; },
        isGithub() { return !csIsCF() && GitBackend.isGithub(); },
        isGitlab() { return !csIsCF() && GitBackend.isGitlab(); },
        isCf() { return csIsCF(); },
        getText: (...a) => csBackend().getText(...a),
        getBase64: __defaultGetBase64,
        getMeta: __defaultGetMeta,
        putText: (...a) => csBackend().putText(...a),
        putBase64: (...a) => csBackend().putBase64(...a),
        listDir: (...a) => csBackend().listDir(...a),
        listEntries: (...a) => csBackend().listEntries(...a),
        listAllFiles: (...a) => csBackend().listAllFiles(...a),
        deleteFile: (...a) => csBackend().deleteFile(...a),
        history: (...a) => csBackend().history(...a),
        test: (...a) => csBackend().test(...a),
        usage: (...a) => csBackend().usage(...a),
        warmGhTree: (...a) => (!csIsCF() && GitBackend.warmGhTree ? GitBackend.warmGhTree(...a) : Promise.resolve(null)),
        invalidateGhTree: (...a) => (!csIsCF() && GitBackend.invalidateGhTree ? GitBackend.invalidateGhTree(...a) : undefined),
        ghTreeLookupFresh: (...a) => (!csIsCF() && GitBackend.ghTreeLookupFresh ? GitBackend.ghTreeLookupFresh(...a) : { usable: false }),
        ghTreeHasPrefixFresh: (...a) => (!csIsCF() && GitBackend.ghTreeHasPrefixFresh ? GitBackend.ghTreeHasPrefixFresh(...a) : { usable: false }),
        isBatchCommitEnabled: (group = false) => (!csIsCF() && GitHubBatch.isEnabled(group)),
        captureBatchBase: (...a) => (!csIsCF() ? GitHubBatch.captureBatchBase(...a) : Promise.resolve({ disabled: true, emptyRepo: false })),
        getMetaAtBase: (...a) => GitHubBatch.getMetaAtBase(...a),
        readTextAtBase: (...a) => GitHubBatch.readTextAtBase(...a),
        commitBatch: (...a) => GitHubBatch.commitBatch(...a),
        clearBatchCache: () => GitHubBatch.clearCache(),
        assertWritePrecondition: (...a) => csBackend().assertWritePrecondition && csBackend().assertWritePrecondition(...a),
        cfRawUrl(path) { return csIsCF() ? CFBackend.rawUrl(path) : ''; },
    };

    async function csReadBigText(path, opts) {
        if (!Gitee.isCf()) return Gitee.getText(path, opts);
        return await CFBackend.rawText(path);
    }

    async function csCfShaOnly(path, gitGetter, opts) {
        if (Gitee.isCf()) return await CFBackend.headMeta(path);
        if (
            Gitee.isGithub && Gitee.isGithub()
            && typeof Gitee.getMeta === 'function'
            && (Gitee.getMeta !== __defaultGetMeta || Gitee.getBase64 === __defaultGetBase64)
        ) {
            return await Gitee.getMeta(path, opts);
        }
        return await gitGetter();
    }

    function csClearCaches() {
        try { for (const k of Object.keys(__dirEntryCache)) delete __dirEntryCache[k]; } catch { }
        __ghTreeEpoch += 1;
        __ghTreeCache = { ts: 0, arr: null, complete: false, truncated: false, repoKey: '', pathMap: null, backoffUntil: 0, epoch: __ghTreeEpoch };
        GitHubBatch.clearCache();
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
        GitHubBatch.clearCache();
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
            recordDiag('error', 'cloudShaMap', '读取云端目录摘要失败', { ...extractSafeErrorMeta(err), dirPath }, [settings.token, settings.cfKey]);
            throw err;
        }
    }

    return {
        GitBackend,
        GitHubBatch,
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
