/* 一键云同步自更新：只走宿主已安装仓库的 Git 更新接口，远端网页查询不再是启动更新的前提。
   以工具箱 self-update.js 1.0.0 为基础适配：命名空间 cs-self-update，存储与文案不带其他插件标记。
   在原行为之上补严：manifest 版本 + 入口 js 双校验；一切升级/自愈判定只看磁盘真实版本与运行版本的
   比较（version > loaded 才刷新，version == loaded 一律 no-op，version < loaded 不回退）；
   运行版本落后于磁盘时安全刷新自愈（自动更新关闭也自愈），所有入口共用同一 flight 队列，
   会话内每版本只自动刷新一次（deps.sessionStorage 标记）+ 60 秒刷新间隔，防刷新循环。 */
export const SELF_UPDATE_VERSION = '1.0.0';
const REQUEST_WAIT_MS = 60000;            // 界面等待上限：超时转不确定态，但不取消服务器任务、不释放本页 flight
const UNCERTAIN_HOLD_MS = 20 * 60 * 1000; // 更新结果未确认时的最长持有窗，期间不重复提交
const START_GAP_MS = 60000;               // 启动自动检查的最小间隔
const FAIL_COOLDOWN_MS = 5 * 60 * 1000;   // 自动更新失败后的冷却窗（手动不受限）
const RELOAD_GAP_MS = 60000;              // 两次自动刷新的最小间隔（防刷新循环）
const RELOAD_BACK_MS = 2 * 60 * 1000;     // 识别“自家刷新回跳”的时间窗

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
    // 运行版本非法时按 0.0.0 处理：磁盘上有合法版本即触发一次安全刷新自愈（会话内每版本只试一次）。
    const rawLoaded = typeof deps.loadedVersion === 'number' ? String(deps.loadedVersion) : deps.loadedVersion;
    const loadedVersion = validVersion(rawLoaded) ? rawLoaded.trim() : '0.0.0';
    const buttons = new Set();
    const listeners = new Set();
    let flight = null, started = false, sequence = 0, reloadTimer = null;
    let state = { stage: 'idle', label: '尚未检查', installed: loadedVersion, elapsedMs: 0, startedAt: 0, updated: false };

    function read(key, fallback = null) {
        try { return JSON.parse(storage.getItem(namespace + ':' + key) || 'null') ?? fallback; } catch (e) { return fallback; }
    }
    function write(key, value) {
        try { storage.setItem(namespace + ':' + key, JSON.stringify(value)); } catch (e) { }
    }
    function remove(key) {
        try { storage.removeItem(namespace + ':' + key); } catch (e) { }
    }
    // 会话级“该版本已自动刷新过”标记：刷新回跳后若运行版本仍落后，不再重复自动刷新。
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
    // 入口字段必须是非空字符串或单元素非空字符串数组，防止把无关 JSON 当成版本依据。
    function validJsField(js) {
        if (typeof js === 'string') return js.trim().length > 0;
        return Array.isArray(js) && js.length === 1 && typeof js[0] === 'string' && js[0].trim().length > 0;
    }
    function compareVersions(a, b) {
        const left = String(a).trim().split('.').map(part => Number(part) || 0);
        const right = String(b).trim().split('.').map(part => Number(part) || 0);
        const total = Math.max(left.length, right.length);
        for (let index = 0; index < total; index++) {
            const diff = (left[index] || 0) - (right[index] || 0);
            if (diff !== 0) return diff > 0 ? 1 : -1;
        }
        return 0;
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
    function releaseButtons() {
        for (const button of buttons) {
            button.disabled = false;
            button.textContent = state.label;
            delete button.dataset.busy;
        }
        buttons.clear();
    }
    function notify(kind, text, automatic) {
        if (automatic && kind === 'success') return;
        try { deps.notify?.(kind, text); } catch (e) { }
    }
    function autoUpdateEnabled() {
        try { return deps.getAutoUpdate?.() === true; } catch (e) { return false; }
    }
    function coolingDown() {
        const at = read('failCool', 0);
        return typeof at === 'number' && at > 0 && now() - at < FAIL_COOLDOWN_MS;
    }
    function markFailure(automatic) {
        if (automatic) write('failCool', now());
    }
    function recentlyReloaded() {
        const at = read('lastReload', 0);
        return typeof at === 'number' && at > 0 && now() - at < RELOAD_GAP_MS;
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
        // 版本与入口 js 都合法才认：js 必须是字符串或单元素数组。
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
            // 宿主发现接口会优先本地同名安装；两种安装共享URL，不能靠URL猜global。
            found.sort((a, b) => Number(a.type !== 'local') - Number(b.type !== 'local'));
            return [...new Set(found.map(item => item.type === 'global'))];
        }
        // 发现失败时不使用可能属于另一用户/旧安装的记忆去更新同名目录。
        throw new Error('无法确认当前插件的安装位置，请稍后重试');
    }
    function scheduleReload(version) {
        if (reloadTimer !== null) cancel(reloadTimer);
        sessionMark(version); // 本会话对该版本只自动刷新一次
        const tryReload = () => {
            let busy = true;
            try { busy = deps.isBusy ? deps.isBusy() === true : false; } catch (e) { busy = true; } // isBusy 异常按忙处理，安全等待、可重试
            if (busy || flight) {
                publish('ready', '已更新，等待空闲后刷新');
                reloadTimer = delay(tryReload, 1000);
                return;
            }
            // 仅自己的刷新回跳跳过一次启动拉取，不抑制之后正常重新打开。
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
    // 统一出口：拿到磁盘真实版本后与运行版本比较。
    // version > loaded：待刷新（升级或自愈，同一出口）；== loaded：一律 no-op，不自动刷新；
    // < loaded：不回退。result 仅用于提示语与“git 有变更但版本未变”的手动刷新提示。
    function settle(version, result, automatic, options = {}) {
        const marker = read('pending');
        if (!options.keepPending) remove('pending');
        if (!options.keepCooldown) remove('failCool');
        write('installation', { name: folder, global: marker?.global ?? false });
        const storedHash = read('commit', '');
        if (result?.shortCommitHash && result.shortCommitHash !== storedHash) write('commit', result.shortCommitHash);
        const gap = compareVersions(version, loadedVersion);
        if (gap > 0) {
            if (reloadTimer !== null) {
                return publish('ready', '已更新 v' + version + '，等待空闲后刷新', { installed: version, updated: true });
            }
            if (sessionMarked(version) || recentlyReloaded()) {
                const repeated = state.stage === 'manual';
                publish('manual', '新版本 v' + version + ' 待载入，请手动刷新', { installed: version });
                if (!repeated) notify('warning', state.label, automatic);
                return snapshot();
            }
            const pulled = result?.isUpToDate === false;
            notify('success', pulled
                ? '一键云同步已更新到 v' + version + '，空闲后自动刷新'
                : '一键云同步发现新版本 v' + version + '，将自动刷新', false);
            publish('ready', '已更新 v' + version + '，等待空闲后刷新', { installed: version, updated: true });
            scheduleReload(version);
            return snapshot();
        }
        if (gap === 0) {
            // 版本未变绝不自动刷新；git 确有变更（本轮拉取过，或提交号相对上次变化）时明确提示手动刷新。
            const gitChanged = result?.isUpToDate === false
                || (typeof result?.shortCommitHash === 'string' && storedHash && result.shortCommitHash !== storedHash);
            if (gitChanged) {
                publish('current', '代码已更新但版本号未变，请手动刷新一次', { installed: version, updated: false });
                notify('warning', state.label, automatic);
                return snapshot();
            }
            publish('current', '已是最新 v' + version, { installed: version, updated: false });
            notify('success', '当前插件文件为 v' + version, automatic);
            return snapshot();
        }
        publish('current', '当前 v' + loadedVersion + '（磁盘 v' + version + '，未回退）', { installed: version, updated: false });
        return snapshot();
    }
    async function verifyResult(result, automatic) {
        publish('verifying', '正在核实安装版本…');
        let version;
        try { version = await installedVersion(); } catch (e) {
            publish('uncertain', '已收到更新结果，但版本未能核实');
            notify('warning', state.label, automatic);
            return snapshot();
        }
        return settle(version, result, automatic);
    }
    async function recover(automatic) {
        const pending = read('pending');
        if (!pending) return null;
        try {
            const version = await installedVersion();
            if (pending.before && version !== pending.before) {
                publish('verifying', '正在核实安装版本…');
                return settle(version, null, automatic);
            }
        } catch (e) { }
        if (now() - pending.at < UNCERTAIN_HOLD_MS) {
            return publish('uncertain', '上次更新结果未确认，暂不重复提交');
        }
        // 超过宿主数条git命令的最长等待窗，允许后续显式/新启动尝试；不删用户文件。
        remove('pending');
        return null;
    }
    // 只读盘核对，不发任何更新请求：运行版本落后于磁盘就安全刷新自愈（自动更新关闭也一样）。
    async function selfCheck(automatic) {
        publish('checking', '正在核对版本…', { updated: false });
        let version;
        try { version = await installedVersion(); } catch (e) {
            // 读盘失败不做任何判定，按当前版本继续，不打崩核心。
            return publish('current', '已载入 v' + loadedVersion);
        }
        return settle(version, null, automatic, { keepPending: true, keepCooldown: true });
    }
    async function pull(automatic) {
        state.startedAt = now();
        const recovery = await recover(automatic);
        if (recovery) return recovery;
        publish('locating', '正在定位插件…', { updated: false });
        let before = loadedVersion;
        try { before = await installedVersion(); } catch (e) { }
        let scopes;
        try { scopes = await locate(); } catch (error) {
            publish('failed', error.message);
            notify('warning', state.label, automatic);
            markFailure(automatic);
            return snapshot();
        }
        for (const global of scopes) {
            publish('updating', '正在获取 Git 更新…');
            write('pending', { at: now(), before, global });
            let headers;
            try { headers = deps.getRequestHeaders(); } catch (e) { headers = null; }
            if (!headers) {
                remove('pending');
                publish('failed', '无法准备更新请求');
                notify('error', state.label, automatic);
                markFailure(automatic);
                return snapshot();
            }
            let waitTimer, releaseTimer;
            // UI等待超时不取消服务器git任务，也不释放本页flight；晚到响应不污染状态，只留待下次核盘。
            const operation = (async () => {
                const response = await request('/api/extensions/update', {
                    method: 'POST', headers, credentials: 'same-origin',
                    body: JSON.stringify({ extensionName: folder, global }),
                });
                if (response.status === 404) return { missing: true };
                if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
                const result = await response.json();
                if (!result || typeof result !== 'object' || typeof result.isUpToDate !== 'boolean'
                    || typeof result.shortCommitHash !== 'string' || !/^[a-f0-9]{7,40}$/i.test(result.shortCommitHash)) {
                    throw new Error('更新接口返回不完整');
                }
                return { result };
            })();
            operation.catch(() => { }); // 吞掉晚到失败的拒绝，避免未处理 Promise 噪声
            waitTimer = delay(() => publish('uncertain', '服务器仍在处理，暂不重复提交'), REQUEST_WAIT_MS);
            let answer;
            const release = new Promise((_, reject) => {
                releaseTimer = delay(() => reject(new Error('更新等待已超过宿主任务上限')), UNCERTAIN_HOLD_MS);
            });
            try { answer = await Promise.race([operation, release]); } catch (error) {
                const status = error.status;
                if (status === 400 || status === 403 || status === 500) {
                    // 宿主已明确结束本次请求；下一次显式操作先核盘，不在本轮连发重试。
                    remove('pending');
                    const label = status === 403 ? '没有更新此安装的权限'
                        : status === 500 ? 'Git 更新失败，请检查网络或仓库后重试' : '插件安装信息不正确';
                    publish('failed', label);
                    notify('error', label, automatic);
                    markFailure(automatic);
                } else {
                    publish('uncertain', '更新结果未确认，稍后核对；暂不重复提交');
                    notify('warning', state.label, automatic);
                }
                return snapshot();
            } finally { cancel(waitTimer); cancel(releaseTimer); }
            if (answer.missing) { remove('pending'); continue; }
            try { return await verifyResult(answer.result, automatic); } catch (error) {
                publish('uncertain', '已收到更新结果，但版本未能核实');
                notify('warning', state.label, automatic);
                return snapshot();
            }
        }
        remove('pending');
        publish('failed', '找不到当前插件的 Git 安装');
        notify('error', state.label, automatic);
        markFailure(automatic);
        return snapshot();
    }
    // 所有入口（start/update/checkLoadedVersion）共用同一 flight：同页去重，跨页由 WebLocks 互斥。
    function launch(task, automatic) {
        state.startedAt = now();
        const locks = deps.locks;
        flight = Promise.resolve().then(() => locks?.request
            ? locks.request(namespace, { ifAvailable: true }, lock => lock ? task() : publish('busy', '另一页面正在更新'))
            : task()).catch(error => {
                publish('failed', '更新检查未完成，可稍后重试');
                notify('warning', state.label, automatic);
                markFailure(automatic);
                return snapshot();
            }).finally(() => {
                flight = null;
                releaseButtons();
                for (const listener of listeners) { try { listener(snapshot()); } catch (e) { } }
            });
        return flight;
    }
    function update(button, automatic = false) {
        if (button) { buttons.add(button); button.textContent = '更新处理中…'; button.disabled = true; }
        if (flight) {
            if (state.stage === 'uncertain') publish('uncertain', state.label);
            return flight;
        }
        if (automatic && coolingDown()) {
            publish('cooldown', '更新失败后暂停自动重试，可手动更新');
            releaseButtons();
            return Promise.resolve(snapshot());
        }
        return launch(() => pull(automatic), automatic);
    }
    // 单独读盘核对并安全自愈，不发更新请求（不 POST），供宿主在任意时机调用。
    function checkLoadedVersion() {
        if (flight) return flight;
        return launch(() => selfCheck(true), true);
    }
    function start() {
        if (started) return flight || Promise.resolve(snapshot());
        started = true;
        if (flight) return flight;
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
            if (coolingDown()) return publish('cooldown', '更新失败后暂停自动重试，可手动更新');
            const last = read('lastStart', 0);
            if (typeof last === 'number' && last > 0 && now() - last < START_GAP_MS) {
                return publish('cooldown', '刚检查过更新，可手动重试');
            }
            write('lastStart', now());
            return pull(true);
        }, true);
    }
    function subscribe(listener) {
        listeners.add(listener);
        listener(snapshot());
        return () => listeners.delete(listener);
    }
    return { start, update, snapshot, subscribe, installedVersion, folder, checkLoadedVersion };
}
