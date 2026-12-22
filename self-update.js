/* 一键云同步自更新 v1.0.4：融合余温工具箱 v1.0.4 与一键云同步防循环/同步互斥护栏。
   - 升级只走宿主已安装仓库的 Git 更新接口（/api/extensions/discover + /api/extensions/update），远端查询绝不阻塞本地更新。
   - 消灭旧版 20 分钟 pending 死锁：60 秒 AbortController 真超时、失败后允许立即手动重试，并自动清理历史遗留 pending 锁。
   - 补齐远端官方版本探针（Gitee master + GitHub release main + jsDelivr 兜底，5 分钟缓存 / 5 秒超时）：
     * 宿主返回 up-to-date 但官方已有新版 → 精准提示「官方已有 vX.Y.Z，当前源未同步，建议用官方链接重装」；
     * 远端不可达时不瞎报「已是最新」，改报「当前安装源未发现更新 vX.Y.Z」；
     * 确认与官方一致才报「已是最新 vX.Y.Z」。
   - 保留一键云同步全部严格护栏：manifest version + js 双校验、磁盘领先安全自愈、会话级防刷新循环（每版本最多自动刷新一次 + 60s 间隔）、
     不回退、isBusy 异常按忙处理（绝不打断正在进行的云同步或 AI 生成）。 */
export const SELF_UPDATE_VERSION = '1.0.4';
const REQUEST_WAIT_MS = 60000;
const START_GAP_MS = 60000;
const RELOAD_GAP_MS = 60000;
const RELOAD_BACK_MS = 2 * 60 * 1000;
const REMOTE_PROBE_TIMEOUT_MS = 5000;
const REMOTE_PROBE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REMOTE_MANIFESTS = [
    { kind: 'gitee_api', url: 'https://gitee.com/api/v5/repos/satosaki/tavern-synchronization-plugin/contents/manifest.json?ref=master' },
    { kind: 'raw', url: 'https://raw.githubusercontent.com/SakiPr1me/st-chat-sync-release/main/manifest.json' },
    { kind: 'raw', fallback: true, url: 'https://testingcf.jsdelivr.net/gh/SakiPr1me/st-chat-sync-release@main/manifest.json' },
];

export function compareVersions(a, b) {
    const pa = String(a ?? '').trim().split('.').map(Number);
    const pb = String(b ?? '').trim().split('.').map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const na = Number.isFinite(pa[i]) ? pa[i] : 0;
        const nb = Number.isFinite(pb[i]) ? pb[i] : 0;
        if (na !== nb) return na > nb ? 1 : -1;
    }
    return 0;
}

function decodeBase64Utf8(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
}

export function createSelfUpdater(deps) {
    const request = deps.fetch;
    const now = deps.now || Date.now;
    const delay = deps.setTimeout || setTimeout;
    const cancel = deps.clearTimeout || clearTimeout;
    const controller = deps.AbortController || AbortController;
    const selfUrl = new URL(deps.entryUrl);
    const folder = decodeURIComponent(selfUrl.pathname.split('/').filter(Boolean).slice(-2, -1)[0] || '');
    if (!folder || /[\\/\0]/.test(folder)) throw new Error('插件目录名称不正确');
    const manifestUrl = new URL('./manifest.json', selfUrl);
    const namespace = 'cs-self-update:' + selfUrl.pathname.slice(0, selfUrl.pathname.lastIndexOf('/'));
    const storage = deps.storage;
    const rawLoaded = typeof deps.loadedVersion === 'number' ? String(deps.loadedVersion) : deps.loadedVersion;
    const loadedVersion = validVersion(rawLoaded) ? rawLoaded.trim() : '0.0.0';
    const remoteSources = Array.isArray(deps.remoteManifests) ? deps.remoteManifests : DEFAULT_REMOTE_MANIFESTS;
    const buttons = new Set();
    const listeners = new Set();
    let flight = null, remoteFlight = null, remoteSeq = 0, started = false, sequence = 0, reloadTimer = null;
    let state = {
        stage: 'idle',
        label: '尚未检查',
        installed: loadedVersion,
        remoteVersion: '',
        hasUpdate: false,
        elapsedMs: 0,
        startedAt: 0,
        updated: false,
    };
    let hostCheckResult = { checked: false, changed: false, version: loadedVersion, automatic: true, staleNotified: false };

    function read(key, fallback = null) {
        try { return JSON.parse(storage.getItem(namespace + ':' + key) || 'null') ?? fallback; } catch (e) { return fallback; }
    }
    function write(key, value) {
        try { storage.setItem(namespace + ':' + key, JSON.stringify(value)); } catch (e) { }
    }
    function remove(key) {
        try { storage.removeItem(namespace + ':' + key); } catch (e) { }
    }
    function sessionMarked(version) {
        try { return !!deps.sessionStorage?.getItem(namespace + ':reloaded:' + version); } catch (e) { return false; }
    }
    function sessionMark(version) {
        try { deps.sessionStorage?.setItem(namespace + ':reloaded:' + version, String(now())); } catch (e) { }
    }
    function sessionClear(version) {
        try { deps.sessionStorage?.removeItem(namespace + ':reloaded:' + version); } catch (e) { }
    }
    function validVersion(version) {
        return typeof version === 'string' && /^\d+(?:\.\d+){1,3}$/.test(version.trim())
            && version.trim().split('.').every(part => Number.isSafeInteger(Number(part)));
    }
    function validJsField(js) {
        if (typeof js === 'string') return js.trim().length > 0;
        return Array.isArray(js) && js.length === 1 && typeof js[0] === 'string' && js[0].trim().length > 0;
    }
    function autoUpdateEnabled() {
        try { return deps.getAutoUpdate?.() === true; } catch (e) { return false; }
    }
    function recentlyReloaded() {
        const at = read('lastReload', 0);
        return typeof at === 'number' && at > 0 && now() - at < RELOAD_GAP_MS;
    }
    function snapshot() { return { ...state, pending: !!flight }; }
    function publish(stage, label, extra = {}) {
        state = { ...state, stage, label, ...extra };
        state.elapsedMs = state.startedAt ? Math.max(0, now() - state.startedAt) : 0;
        for (const button of buttons) {
            button.textContent = label;
            button.disabled = stage === 'locating' || stage === 'updating' || stage === 'verifying';
            delete button.dataset.busy;
        }
        write('last', { ...state });
        for (const listener of listeners) {
            try { listener(snapshot()); } catch (e) { }
        }
        return snapshot();
    }
    function notify(kind, text, automatic) {
        if (automatic && kind === 'success') return;
        try { deps.notify?.(kind, text); } catch (e) { }
    }
    async function timedJson(url, options = {}, timeout = 6000) {
        const aborter = new controller();
        const timer = delay(() => aborter.abort(), timeout);
        try {
            const response = await request(url, { ...options, signal: aborter.signal });
            if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
            return await response.json();
        } finally { cancel(timer); }
    }
    async function installedVersion() {
        const url = new URL(manifestUrl);
        url.searchParams.set('_cs_verify', now() + '-' + (++sequence));
        const manifest = await timedJson(url.href, { cache: 'no-store', credentials: 'same-origin' });
        if (!manifest || !validVersion(manifest.version) || !validJsField(manifest.js)) throw new Error('版本文件无法读取');
        return manifest.version.trim();
    }
    async function locate() {
        let found;
        try {
            const list = await timedJson('/api/extensions/discover', { cache: 'no-store', credentials: 'same-origin' });
            if (Array.isArray(list)) {
                found = list.filter(item => item && (item.name === 'third-party/' + folder || item.name === folder)
                    && (item.type === 'global' || item.type === 'local'));
            }
        } catch (e) { }
        if (found?.length) {
            // 宿主发现接口优先本地同名安装；两种安装共享 URL，不能靠 URL 猜 global。
            found.sort((a, b) => Number(a.type !== 'local') - Number(b.type !== 'local'));
            return [...new Set(found.map(item => item.type === 'global'))];
        }
        throw new Error('无法确认当前插件的安装位置，请稍后重试');
    }
    function scheduleReload(version) {
        if (reloadTimer !== null) cancel(reloadTimer);
        sessionMark(version); // 本会话对该版本最多自动刷新一次，防刷新循环
        const tryReload = () => {
            let busy = true;
            try { busy = deps.isBusy ? deps.isBusy() === true : false; } catch (e) { busy = true; }
            if (busy || flight) {
                publish('ready', '已更新，等待同步/聊天空闲后刷新');
                reloadTimer = delay(tryReload, 1000);
                return;
            }
            write('reload', { installed: version, at: now() });
            write('lastReload', now());
            try { deps.reload(); } catch (e) {
                remove('reload');
                sessionClear(version);
                publish('ready', '已更新，请手动刷新');
            }
            reloadTimer = null;
        };
        reloadTimer = delay(tryReload, 3000);
    }
    function computeDerivedStatus(next) {
        const installed = validVersion(next.installed) ? next.installed.trim() : loadedVersion;
        const remoteKnown = validVersion(next.remoteVersion) ? next.remoteVersion.trim() : '';
        const hasNewerRemote = Boolean(remoteKnown && compareVersions(remoteKnown, loadedVersion) > 0);
        const hasUpdate = hasNewerRemote || (next.stage === 'ready' && next.updated === true) || (next.stage === 'manual' && compareVersions(installed, loadedVersion) > 0);
        let stage = next.stage;
        let label = next.label;
        let staleSource = false;

        // 宿主已检查且未发现更新时，结合官方远端版本校正展示文案（学习余温工具箱 v1.0.4）
        if (hostCheckResult.checked && !hostCheckResult.changed && (stage === 'current' || stage === 'failed')) {
            const ver = validVersion(hostCheckResult.version) ? hostCheckResult.version.trim() : installed;
            if (remoteKnown && compareVersions(remoteKnown, ver) > 0) {
                stage = 'failed';
                label = '官方已有 v' + remoteKnown + '，当前源未同步，建议用官方链接重装';
                staleSource = true;
            } else if (!remoteKnown) {
                stage = 'current';
                label = '当前安装源未发现更新 v' + ver;
            } else {
                stage = 'current';
                label = '已是最新 v' + ver;
            }
        }
        return { stage, label, remoteVersion: remoteKnown, hasUpdate, staleSource };
    }
    function applyRemoteVersion(version) {
        if (!validVersion(version)) return false;
        const clean = version.trim();
        const best = (validVersion(state.remoteVersion) && compareVersions(state.remoteVersion, clean) > 0)
            ? state.remoteVersion
            : clean;
        const derived = computeDerivedStatus({ ...state, remoteVersion: best });
        if (state.stage === derived.stage && state.label === derived.label
            && state.remoteVersion === derived.remoteVersion && state.hasUpdate === derived.hasUpdate) {
            return true;
        }
        publish(derived.stage, derived.label, { remoteVersion: derived.remoteVersion, hasUpdate: derived.hasUpdate });
        if (derived.staleSource && !hostCheckResult.staleNotified) {
            hostCheckResult.staleNotified = true;
            notify('warning', derived.label, hostCheckResult.automatic);
        }
        return true;
    }
    async function fetchRemoteManifestVersion(source) {
        const aborter = new controller();
        const timer = delay(() => aborter.abort(), REMOTE_PROBE_TIMEOUT_MS);
        try {
            const response = await request(source.url, { cache: 'no-store', signal: aborter.signal });
            if (!response.ok) throw new Error('HTTP ' + response.status);
            let manifest;
            if (source.kind === 'gitee_api') {
                const payload = await response.json();
                if (!payload || typeof payload.content !== 'string') throw new Error('missing content');
                manifest = JSON.parse(decodeBase64Utf8(payload.content));
            } else {
                manifest = JSON.parse(await response.text());
            }
            if (!manifest || !validVersion(manifest.version)) throw new Error('invalid version');
            return manifest.version.trim();
        } finally { cancel(timer); }
    }
    async function probeRemoteHighest(list, onEachValid) {
        if (!list.length) return '';
        const results = await Promise.allSettled(list.map(src =>
            fetchRemoteManifestVersion(src).then(version => {
                if (validVersion(version)) onEachValid?.(version);
                return version;
            })
        ));
        let highest = '';
        for (const r of results) {
            if (r.status === 'fulfilled' && validVersion(r.value)) {
                if (!highest || compareVersions(r.value, highest) > 0) highest = r.value;
            }
        }
        return highest;
    }
    function checkRemote(force = false) {
        if (remoteFlight && !force) return remoteFlight;
        if (!force) {
            const cached = read('remote');
            if (cached && validVersion(cached.version) && typeof cached.at === 'number' && now() - cached.at < REMOTE_PROBE_TTL_MS) {
                applyRemoteVersion(cached.version);
                return Promise.resolve(cached.version);
            }
        }
        const primary = remoteSources.filter(s => s && !s.fallback);
        const fallback = remoteSources.filter(s => s && s.fallback);
        const seq = ++remoteSeq;
        const onValid = version => {
            if (seq === remoteSeq) applyRemoteVersion(version);
        };
        const job = (async () => {
            let latest = await probeRemoteHighest(primary, onValid);
            if (!latest && fallback.length) latest = await probeRemoteHighest(fallback, onValid);
            if (latest && seq === remoteSeq) {
                write('remote', { version: latest, at: now() });
                applyRemoteVersion(latest);
            }
            return latest;
        })().catch(() => '').finally(() => { if (remoteFlight === job) remoteFlight = null; });
        remoteFlight = job;
        return job;
    }
    function settle(version, result, automatic, scopeGlobal = false) {
        remove('pending');
        remove('failCool');
        if (scopeGlobal !== null) write('installation', { name: folder, global: !!scopeGlobal });
        const storedHash = read('commit', '');
        if (result?.shortCommitHash && result.shortCommitHash !== storedHash) write('commit', result.shortCommitHash);
        const gap = compareVersions(version, loadedVersion);
        const remoteKnown = validVersion(state.remoteVersion) ? state.remoteVersion.trim() : '';

        if (gap > 0) {
            hostCheckResult = { checked: true, changed: true, version, automatic: !!automatic, staleNotified: false };
            const updatedRemote = (!remoteKnown || compareVersions(version, remoteKnown) > 0) ? version : remoteKnown;
            if (reloadTimer !== null) {
                return publish('ready', '已更新 v' + version + '，等待空闲后刷新', { installed: version, updated: true, remoteVersion: updatedRemote, hasUpdate: true });
            }
            if (sessionMarked(version) || recentlyReloaded()) {
                const repeated = state.stage === 'manual';
                publish('manual', '新版本 v' + version + ' 待载入，请手动刷新', { installed: version, updated: false, remoteVersion: updatedRemote, hasUpdate: true });
                if (!repeated) notify('warning', state.label, automatic);
                return snapshot();
            }
            const pulled = result?.isUpToDate === false;
            notify('success', pulled
                ? '一键云同步已更新到 v' + version + '，空闲后自动刷新'
                : '一键云同步发现新版本 v' + version + '，将自动刷新', false);
            publish('ready', '已更新 v' + version + '，等待空闲后刷新', { installed: version, updated: true, remoteVersion: updatedRemote, hasUpdate: true });
            scheduleReload(version);
            return snapshot();
        }
        if (gap === 0) {
            const gitChanged = result?.isUpToDate === false
                || (typeof result?.shortCommitHash === 'string' && storedHash && result.shortCommitHash !== storedHash);
            if (gitChanged) {
                hostCheckResult = { checked: true, changed: true, version, automatic: !!automatic, staleNotified: false };
                publish('current', '代码已更新但版本号未变，请手动刷新一次', { installed: version, updated: false });
                notify('warning', state.label, automatic);
                return snapshot();
            }
            // 若是来自真正的宿主更新检查（result 存在），启用官方远端对照；单纯 selfCheck 不覆盖成 stale failed
            if (result) {
                hostCheckResult = { checked: true, changed: false, version, automatic: !!automatic, staleNotified: false };
                const derived = computeDerivedStatus({
                    ...state,
                    stage: 'current',
                    label: '',
                    installed: version,
                    updated: false,
                    remoteVersion: remoteKnown,
                });
                publish(derived.stage, derived.label, {
                    installed: version,
                    updated: false,
                    remoteVersion: derived.remoteVersion,
                    hasUpdate: derived.hasUpdate,
                });
                if (derived.staleSource) {
                    hostCheckResult.staleNotified = true;
                    notify('warning', derived.label, automatic);
                } else {
                    notify('success', '当前插件文件为 v' + version, automatic);
                }
                return snapshot();
            }
            const derivedIdle = computeDerivedStatus({
                ...state,
                stage: 'current',
                label: '已载入 v' + version,
                installed: version,
                updated: false,
                remoteVersion: remoteKnown,
            });
            publish('current', derivedIdle.label, { installed: version, updated: false, remoteVersion: derivedIdle.remoteVersion, hasUpdate: derivedIdle.hasUpdate });
            return snapshot();
        }
        publish('current', '当前 v' + loadedVersion + '（磁盘 v' + version + '，未回退）', { installed: version, updated: false });
        return snapshot();
    }
    async function selfCheck(automatic) {
        publish('checking', '正在核对版本…', { updated: false });
        let version;
        try { version = await installedVersion(); } catch (e) {
            return publish('current', '已载入 v' + loadedVersion);
        }
        return settle(version, null, automatic, null);
    }
    async function run(automatic) {
        state.startedAt = now();
        // 清理旧版本可能遗留的 20 分钟 pending 死锁，避免阻断后续手动/自动更新。
        remove('pending');
        publish('locating', '正在定位插件…', { updated: false });
        try { await installedVersion(); } catch (e) { }
        let scopes;
        try { scopes = await locate(); } catch (error) {
            publish('failed', error.message);
            notify('warning', state.label, automatic);
            return snapshot();
        }
        for (const global of scopes) {
            publish('updating', '正在获取 Git 更新…');
            let headers;
            try { headers = deps.getRequestHeaders(); } catch (e) { headers = null; }
            if (!headers) {
                publish('failed', '无法准备更新请求');
                notify('error', state.label, automatic);
                return snapshot();
            }
            const aborter = new controller();
            const timer = delay(() => aborter.abort(), REQUEST_WAIT_MS);
            let answer;
            try {
                const response = await request('/api/extensions/update', {
                    method: 'POST', headers, credentials: 'same-origin',
                    body: JSON.stringify({ extensionName: folder, global }),
                    signal: aborter.signal,
                });
                if (response.status === 404) { answer = { missing: true }; }
                else if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
                else {
                    const result = await response.json();
                    if (!result || typeof result !== 'object' || typeof result.isUpToDate !== 'boolean'
                        || typeof result.shortCommitHash !== 'string' || !/^[a-f0-9]{7,40}$/i.test(result.shortCommitHash)) {
                        throw new Error('更新接口返回不完整');
                    }
                    answer = { result };
                }
            } catch (error) {
                const status = error.status;
                const aborted = error?.name === 'AbortError';
                const label = status === 403 ? '没有更新此安装的权限'
                    : status === 500 ? 'Git 更新失败，请检查网络或仓库后重试'
                    : status === 400 ? '插件安装信息不正确'
                    : aborted ? '更新请求超时，请稍后手动重试'
                    : (error?.message || '更新请求失败，请稍后重试');
                publish('failed', label);
                notify(status === 403 || status === 500 ? 'error' : 'warning', label, automatic);
                return snapshot();
            } finally { cancel(timer); }
            if (answer.missing) continue;
            publish('verifying', '正在核实安装版本…');
            let version;
            try { version = await installedVersion(); } catch (error) {
                publish('failed', '已收到更新结果，但版本未能核实，可刷新确认');
                notify('warning', state.label, automatic);
                return snapshot();
            }
            return settle(version, answer.result, automatic, global);
        }
        publish('failed', '找不到当前插件的 Git 安装');
        notify('error', state.label, automatic);
        return snapshot();
    }
    function launch(task, automatic) {
        const locks = deps.locks;
        flight = Promise.resolve().then(() => locks?.request
            ? locks.request(namespace, { ifAvailable: true }, lock => lock ? task() : publish('busy', '另一页面正在更新'))
            : task()).catch(() => {
                publish('failed', '更新检查未完成，可稍后重试');
                notify('warning', state.label, automatic);
                return snapshot();
            }).finally(() => {
                flight = null;
                for (const btn of buttons) { btn.disabled = false; btn.textContent = state.label; delete btn.dataset.busy; }
                buttons.clear();
                for (const listener of listeners) { try { listener(snapshot()); } catch (e) { } }
            });
        return flight;
    }
    function update(button, automatic = false) {
        if (button) { buttons.add(button); button.textContent = '更新处理中…'; button.disabled = true; }
        if (flight) return flight;
        return launch(() => run(automatic), automatic);
    }
    function checkLoadedVersion() {
        if (flight) return flight;
        return launch(() => selfCheck(true), true);
    }
    function start() {
        if (started) return flight || Promise.resolve(snapshot());
        started = true;
        if (flight) return flight;
        checkRemote(false);
        const reloadBack = read('reload');
        remove('reload');
        const jumped = !!(reloadBack && typeof reloadBack.at === 'number'
            && now() - reloadBack.at < RELOAD_BACK_MS && reloadBack.installed === loadedVersion);
        return launch(async () => {
            // 先自愈：运行版本落后于磁盘就安全刷新，自动更新关闭也一样。
            const healed = await selfCheck(true);
            if (healed.stage === 'ready' || healed.stage === 'manual') return healed;
            if (jumped && healed.installed === loadedVersion) {
                return publish('current', '已载入更新 v' + loadedVersion);
            }
            if (jumped) return healed;
            if (!autoUpdateEnabled()) return publish('disabled', '自动更新已关闭');
            const last = read('lastStart', 0);
            if (typeof last === 'number' && last > 0 && now() - last < START_GAP_MS) {
                return publish('cooldown', '刚检查过更新，可手动重试');
            }
            write('lastStart', now());
            return run(true);
        }, true);
    }
    function subscribe(listener) {
        listeners.add(listener);
        listener(snapshot());
        return () => listeners.delete(listener);
    }
    return { start, update, checkRemote, snapshot, subscribe, installedVersion, folder, checkLoadedVersion };
}
