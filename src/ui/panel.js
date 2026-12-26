// 设置面板 UI 渲染、差异徽章、云端占用、连接槽位管理、事件接线与一键脱敏诊断入口
// 保持全部原有交互、DOM ID 与 #cs_pull_sel / #cs_pull_all 按钮覆盖授权语义。

import { createSelfUpdater } from '../../self-update.js?b=0.15.4';
import { recordDiag } from '../shared/errors.js?b=0.15.4';
import { sha1Text, gitBlobSha, jsonStableString, safeName as __safeName, csCfgDecode } from '../shared/codec.js?b=0.15.4';
import {
    EXTENSION_NAME as extensionName, PLUGIN_VERSION,
    CS_CF_DEPLOY_CMD_WIN, CS_CF_DEPLOY_CMD_SH,
} from '../shared/state.js?b=0.15.4';
import { createCFBackend } from '../transport/cf-backend.js?b=0.15.4';
import { SEG_MIN_MSGS, SEG_TARGET_BYTES, __csChatStemOf, splitChatSegmentsBySize } from '../core/chat-storage.js?b=0.15.4';
import { __csFloorCount } from '../core/chat-merge.js?b=0.15.4';
import { stemOf as __stemOf, entryOf as __entryOf, cardKeyLocal as __cardKeyLocal, cardKeyCloud as __cardKeyCloud } from '../core/card-identity.js?b=0.15.4';
import { CARD_CHUNK_CHARS } from '../adapters/char-chat.js?b=0.15.4';
import {
    CONN_PRESET_GROUPS, THEME_CLOUD_DIR, REGEX_CLOUD_DIR, API_CLOUD_DIR,
} from '../adapters/config-items.js?b=0.15.4';
import { FULL_ARCHIVE_LATEST } from '../adapters/archive-bundle.js?b=0.15.4';

export function createPanelUi(deps) {
    const {
        entryUrl,
        Gitee,
        settings,
        getContext,
        getRequestHeaders,
        getCharacters,
        saveSettingsDebounced,
        saveSettings,
        Popup,
        world_names,
        deleteWorldInfo,
        power_user,
        currentCharName,
        currentWorldName,
        csReadHostWorld: __csReadHostWorld,
        getCharacterCardB64,
        csSumToast,
        csCardRecheck: __csCardRecheck,
        csPopupChoice: __csPopupChoice,
        getChatContent,
        chatLocalNewByMemory: __chatLocalNewByMemory,
        pushCurrentCharacter,
        pushAllCharacters,
        importAllCharacters,
        pushSelectedCharacters,
        importSelectedCharacters,
        pullCurrentCharacter,
        pushCurrentChat,
        pullCurrentChat,
        csShortList,
        escapeHtml,
        csProbeNativeImport: __csProbeNativeImport,
        csApplyPkgGate: __csApplyPkgGate,
        csIsAndroidTt: __csIsAndroidTt,
        csAndroidManualText: __csAndroidManualText,
        csAndroidManualHtml: __csAndroidManualHtml,
        csAndroidHint: __csAndroidHint,
        csTryBusy: __csTryBusy,
        csReleaseBusy: __csReleaseBusy,
        showBusy,
        hideBusy,
        csSetStatus: __csSetStatus,
        csConfirm,
        isWorldbookBound,
        listGlobalWorldbookNames,
        listCloudWorldbooks,
        pushSelectedWorldbooks,
        importSelectedWorldbooks,
        deleteSelectedWorldbooks,
        deleteBothSidesWorldbooks,
        listCleanerRows,
        fmtPrevText: __fmtPrevText,
        previewAfterContent,
        getCleanerPreviewFull,
        deleteChatsBothSides,
        backupUserToCloud,
        restoreUserFromCloud,
        csArchiveFeedMeta,
        backupFullArchiveToCloud,
        invalidateCfgAfterOp: __invalidateCfgAfterOp,
        evictDirCacheItems: __evictDirCacheItems,
        readLocalChatMsgsWithRetry,
        deleteCharFromCloud,
        deleteLocalCharacter,
        thPresence: __thPresence,
        thPresenceHint: __thPresenceHint,
        extMetaFillKick: __extMetaFillKick,
        updateCurrentCharDisplay,
        autoConnectIfConfigured,
        csHealStuckSwipeHide: __csHealStuckSwipeHide,
        csBranchSwipeSweep: __csBranchSwipeSweep,
        csBranchHudUpdate: __csBranchHudUpdate,
        csUpdateFloat: __csUpdateFloat,
        csUpdateMenuEntries: __csUpdateMenuEntries,
        secretCanView: __secretCanView,
        csCfNameFromCfg: __csCfNameFromCfg,
        syncEngine: __syncEngine,
        CS_FLOAT_PAGES,
        csBase: __csBase,
        csCfRoot: __csCfRoot,
        csIsCF, CFBackend,
        csConfigured,
        csPlatformName,
        csBackendLabel,
        csClearCaches,
        csSwitchBackendReset,
        csReadBigText,
        dirEntryCache: __dirEntryCache,
        cachedListEntries: __cachedListEntries,
        cardsNamed: __cardsNamed,
        charByAvatar: __charByAvatar,
        getAvatarFor,
        cardBindSet: __cardBindSet,
        cardPendingOf: __cardPendingOf,
        cardPendingClear: __cardPendingClear,
        cardsLoad: __cardsLoad,
        cardsDropCache: __cardsDropCache,
        cardIdForAvatar: __cardIdForAvatar,
        localAvatarForCardId: __localAvatarForCardId,
        parseCardKey: __parseCardKey,
        labelForCard: __labelForCard,
        configItemsAdapter: __configItemsAdapter,
        invalidateSettingsJsonCache: __invalidateSettingsJsonCache,
        openDiagReportDialog,
        toastrObj,
    } = deps;

    const toastr = toastrObj || (typeof globalThis !== 'undefined' && globalThis.toastr) || {
        info() {}, success() {}, warning() {}, error() {},
    };

    // (parseJsonlMessages / jsonStableString 已抽离至 src/core/chat-merge.js & src/shared/codec.js)
    // 内容差异判定: 'same'=指纹一致(同步跳过) | 'local'=本地较新 | 'cloud'=云端较新(别处改过) | null=云端缺失
    const __diffCache = {}; // {path: {val, ts}} 5分钟复用(上传/导入实时判断用)
    // 0.12.116 语义复核缓存【独立于 __diffCache】: 0.12.114 复核曾复用 __diffCache 同 key → 复核写的 {val,ts,sha} 会被
    //   上传流程 __diffOf 读到(val 语义不同), 反之 __diffOf 写的 5 分钟短缓存也可能让复核跳过——互相污染。
    //   独立缓存带云端 sha 校验: 云端未变(sha 同)则 30 分钟内直接复用, 不重复下载; 云端变(sha 不同)立即失效重核。
    const __recheckCache = {}; // {path: {val, ts, sha}} 30分钟复用
    function __diffOf(cloudObj, localText, path) {
        if (!cloudObj || cloudObj.content === undefined) return null; // 云端缺失 → 存在性徽章已说明
        const now = Date.now();
        const hit = __diffCache[path];
        if (hit && now - hit.ts < 300000) return hit.val;
        let r;
        if (String(cloudObj.content) === String(localText === undefined ? '' : localText)) r = 'same';
        else {
            const mem = settings.lastCloudSha && settings.lastCloudSha[path];
            r = (mem && cloudObj.sha !== mem) ? 'cloud' : 'local'; // 上次同步后云端被改过 → 云端新
        }
        __diffCache[path] = { val: r, ts: now };
        return r;
    }
    const DIFF_LABEL = { same: '✓', local: '本地新', cloud: '云端新', diff: '两边不同', broken: '云端不完整' };   // ★0.13.38：缺清单/主文件
    const DIFF_TITLE = {
        same: '内容指纹一致，勾选同步时会自动跳过',
        local: '本地内容较新（云端未被别处改过），上传会更新云端',
        cloud: '云端内容较新（别处上传过或尚未拉取），导入会更新本地',
        diff: '两边内容不同，且无法判断哪边更新',
        broken: '云端缺清单/主文件（换设备导入会读不到这一维）⇒ 在本机把这一个重新上传一次即可补齐',   // ★0.13.38
    };
    // 渲染后异步补齐差异徽章(存在性徽章先出, 内容位后补; 并发3防限流)
    // 批量差异比对: 一次目录请求(拿sha=内容哈希) + 本地算 blob sha 对比, 不再逐项下载云端内容
    async function __diffMapOf(dir, localTextOf, remapKey = null) {
        const arr = await __cachedListEntries(dir);
        const shaMap = new Map(arr.filter((e2) => e2.type === 'file' && e2.name.endsWith('.json')).map((e2) => [e2.name.replace(/\.json$/, ''), e2.sha]));
        const out = new Map();
        // 0.12.115 并发4处理(原串行逐项): 复核需下载云端内容, 串行在"多个字节不同项"时慢——worker池压延迟;
        //   每项逻辑与原一致(缓存命中/语义复核/方向判定), out.set 与 __diffCache 写按 path 独立, 无竞态。
        const __one = async (key) => {
            const sha = shaMap.get(key);
            const localText = await localTextOf(key, remapKey);
            if (localText === null) return; // 仅云端: 无"谁新"可比(存在性徽章已表达)
            const lb = await gitBlobSha(new TextEncoder().encode(localText));
            if (lb === sha) { out.set(key, 'same'); return; }
            // 0.12.114 语义复核(修键序漂移误报): 字节不同可能是 JSON 键序变化(内容一致)——theme/conn/regex 的
            //   本地对象经官方保存/导入/应用后键序可能重排, 字节 sha 恒不同 → 曾误判"本地新/云端新"且两视图矛盾。
            //   下载云端内容做 jsonStableString(键序无关)复核: 语义一致 → same; 真不同才走 lastCloudSha 方向。
            //   (api/thp 早已语义比较; 本函数补齐 theme/conn/regex/user 共用路径)
            const p = `${dir}/${key}.json`;
            // 0.12.116 复核缓存(独立 __recheckCache, 30分钟): 字节不同项已复核过且云端sha未变 → 直接复用, 不重复下载
            const __dcHit = __recheckCache[p];
            if (__dcHit && Date.now() - __dcHit.ts < 1800000 && __dcHit.sha === sha) {
                if (__dcHit.val === 'same') { settings.lastCloudSha = settings.lastCloudSha || {}; settings.lastCloudSha[p] = sha; out.set(key, 'same'); return; }
                out.set(key, __dcHit.val); return;
            }
            try {
                const cc = await Gitee.getText(p).catch(() => null);
                if (cc && cc.content) {
                    let localNode = null, cloudNode = null;
                    try { localNode = JSON.parse(localText); cloudNode = JSON.parse(cc.content); } catch { }
                    if (localNode !== null && cloudNode !== null && jsonStableString(localNode) === jsonStableString(cloudNode)) {
                        settings.lastCloudSha = settings.lastCloudSha || {};
                        settings.lastCloudSha[p] = sha; // 记住当前已一致版本, 方向判定不再误判
                        __recheckCache[p] = { val: 'same', ts: Date.now(), sha };
                        out.set(key, 'same');
                        return;
                    }
                    // 语义不同但下载过 → 缓存方向判定(带sha防过期)
                    const __mem2 = settings.lastCloudSha && settings.lastCloudSha[p];
                    const __rv = (__mem2 && sha !== __mem2) ? 'cloud' : 'local';
                    __recheckCache[p] = { val: __rv, ts: Date.now(), sha };
                    out.set(key, __rv);
                    return;
                }
            } catch { }
            // 0.12.117 复核下载/解析失败: 无法证实内容关系时【不猜方向】——旧实现落进 lastCloudSha 启发式:
            //   下载失败不写缓存、每次刷新重试, 网络抖动时同键可在本地/云端两视图渲染间取到相反结果(用户实测"本地新/云端新打架")。
            //   如实标 'diff'(两边不同, DIFF_LABEL.diff), 绝不冒充"本地新/云端新"。若云端sha与记忆同=本地后来改过才是可信的local。
            const __mem3 = settings.lastCloudSha && settings.lastCloudSha[p];
            if (__mem3 && sha !== __mem3) { out.set(key, 'cloud'); return; } // 云端sha≠我上次传的 → 云端确实被别端改过(可信方向)
            out.set(key, 'diff'); // 其余(无记忆/记忆==当前sha但复核失败)无法判断 → 两边不同
        };
        const keys = [...shaMap.keys()];
        let __i = 0;
        async function __worker() {
            while (__i < keys.length) {
                const k = keys[__i++];
                try { await __one(k); } catch { /* 单项失败不拖垮整体 */ }
            }
        }
        await Promise.all([__worker(), __worker(), __worker(), __worker()]);
        return out;
    }
    // 仅当首段是已知 apiId(openai等)时才剥离, 预设名自身含'|'不会被误剥
    function __stripApiId(v) {
        const s = String(v);
        const i = s.indexOf('|');
        if (i > 0) {
            const head = s.slice(0, i);
            if (typeof CONN_PRESET_GROUPS !== 'undefined' && CONN_PRESET_GROUPS.some((g) => g.apiId === head)) return s.slice(i + 1);
        }
        return s;
    }
    function __valueOf(cbValue) { return __stripApiId(cbValue); }
    async function __fillDiffBadges() {
        const drv = window.__cfgDrivers && window.__cfgDrivers[window.__cfgTab];
        if (!drv || typeof drv.diffMap !== 'function') return;
        const rows = [...document.querySelectorAll('#cs_cfg_list label.cs-role-item')];
        if (!rows.length) return;
        const dm = await drv.diffMap().catch(() => null);
        if (!dm) return;
        rows.forEach((row) => {
            try {
                const cb = row.querySelector('input[type="checkbox"]');
                if (!cb) return;
                const key0 = __valueOf(cb.value);
                let r = dm.get(key0);
                if (r === undefined) { // 大小写兜底(扩展目录改名/大小写漂移时仍能对上)
                    const kl = String(key0).toLowerCase();
                    for (const [k2, v2] of dm) if (String(k2).toLowerCase() === kl) { r = v2; break; }
                }
                const sp = row.querySelector('.cs-where-diff');
                if (!sp) return;
                if (!r || r === 'same') { sp.textContent = ''; sp.title = ''; return; } // 一致/无云端: 不占位
                // 有差异: 徽章直接显示差异词(去掉「双端/仅本地」前缀与「·」), 更简洁
                sp.textContent = DIFF_LABEL[r];
                sp.title = DIFF_TITLE[r];
                const wb = sp.closest('.cs-cln-where');
                if (wb) { for (const n of [...wb.childNodes]) if (n.nodeType === 3) n.textContent = ''; }
            } catch { }
        });
        __applyCfgFilter(); // 差异徽章填充完重放筛选(本地新/云端新)
    }
    // (messageSignature / __csBranchSet / __csBranchMergeInfo / sameMessageSequence / classifyChatDiff / __classifyChatDiffCore / serializeChatJsonl / __csAdoptCloudGreeting 已抽离至 src/core/chat-merge.js)

    // (打开聊天同步/读取与角色删除已抽离至 src/adapters/char-chat.js)
    // 解析用户输入的仓库值 → {owner, repo}
    // 支持：完整URL(https://gitee.com/owner/repo) | owner/repo | 纯仓库名(repo)
    function parseRepoInput(input) {
        input = (input || '').trim().replace(/\/+$/, '');
        if (!input) return { owner: '', repo: '' };
        // 去掉协议和域名后按 / 拆分
        const parts = input.replace(/^https?:\/\/[^/]+\//, '').split('/');
        if (parts.length >= 2) {
            return { owner: parts[0], repo: parts.slice(1).join('/') };
        }
        return { owner: '', repo: parts[0] };
    }

    // 用 token 拿当前 Gitee 用户名；失败返回 ''
    async function fetchLogin(token) {
        try {
            const base = __csBase();
            const isGh = base.includes('github');
            const isGl = base.includes('gitlab.com');
            const r = await fetch(`${base}/user?${isGl ? 'private_token' : 'access_token'}=${encodeURIComponent(token)}`, { headers: isGl ? { 'PRIVATE-TOKEN': token } : ({ 'Authorization': (isGh ? 'Bearer ' : 'token ') + token, ...(isGh ? { 'Accept': 'application/vnd.github+json' } : {}) }) });
            if (!r.ok) return '';
            const u = await r.json();
            return u.login || u.username || '';
        } catch { return ''; }
    }

    // 0.12.54 令牌类型识别: 按令牌前缀判断属于哪个平台(GitHub ghp_/github_pat_, GitLab glpat-, Gitee 无固定前缀)
    // 用途: 连接测试检测"令牌与云平台不匹配"(如把 GitHub 令牌填进 Gitee→恒 401), 自动校正平台
    function __csTokenType(tok) {
        const t = String(tok || '').trim();
        if (/^ghp_/i.test(t) || /^github_pat_/i.test(t)) return 'github';
        if (/^glpat-/i.test(t)) return 'gitlab';
        return '';
    }

    // 完整解析：给定 token + 仓库输入，返回可用的 {owner, repo}
    async function resolveRepo(token, input) {
        let { owner, repo } = parseRepoInput(input);
        if (!owner) {
            // 只填了仓库名 → 用 token 自动推断用户名
            owner = await fetchLogin(token);
        }
        return { owner, repo };
    }

    // ===================== 设置面板 =====================
    // 云端占用统计: 递归树全文件 size 求和(实测 Gitee tree 每项带 size; 配额 Gitee/GitHub 均不开放, 只报已用不报百分比)
    function __fmtBytes(n) {
        if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
        if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
        return n + ' B';
    }
    async function __cloudUsage() {
        // M2-CF：CF 后端一次 api-test 直接给 {files,bytes}（比树遍历更省；设计 §1 第 7 条）
        if (csIsCF()) { try { return await Gitee.usage(); } catch { return null; } }
        if (!csConfigured()) return null;
        const base = __csBase();
        const isGh = base.includes('github');
        const isGl = base.includes('gitlab.com');
        let tree = [];
        const tryBranch = async (br) => {
            if (isGl) {
                const proj = encodeURIComponent(`${settings.owner}/${settings.repo}`);
                const all = [];
                for (let page = 1; page <= 100; page++) {
                    const r = await fetch(`${base}/projects/${proj}/repository/tree?per_page=100&page=${page}&recursive=true&ref=${encodeURIComponent(br)}`, { headers: { 'PRIVATE-TOKEN': settings.token }, cache: 'no-store' });
                    if (!r.ok) return [];
                    const j = await r.json();
                    if (!Array.isArray(j)) return [];
                    all.push(...j);
                    if (j.length < 100) return all;
                }
                return all;
            }
            const q = `recursive=1${isGh ? '' : '&access_token=' + encodeURIComponent(settings.token)}`;
            const r = await fetch(`${base}/repos/${settings.owner}/${settings.repo}/git/trees/${encodeURIComponent(br)}?${q}`, { headers: isGh ? { 'Authorization': 'Bearer ' + settings.token, 'Accept': 'application/vnd.github+json' } : {} });
            if (!r.ok) return [];
            return (await r.json()).tree || [];
        };
        tree = await tryBranch('master');
        if (!tree.length) tree = await tryBranch('main');
        const blobs = tree.filter((x) => x.type === 'blob');
        const total = blobs.reduce((s, x) => s + (typeof x.size === 'number' ? x.size : 0), 0);
        return { bytes: total, files: blobs.length };
    }
    async function __fillCloudUsage() {
        const el = document.getElementById('cs_usage');
        if (!el) return;
        try {
            const u = await __cloudUsage();
            if (!u) { el.textContent = ''; return; }
            el.textContent = `📦 云端已用 ${__fmtBytes(u.bytes)} · ${u.files} 个文件`;
        } catch (e) {
            el.textContent = '📦 云端占用读取失败：' + ((e && e.message) || e);
        }
    }
    // 刷新「当前云端仓库/插件版本」行(保存配置、「连接」成功后即时更新, 不必重开面板)
    function __refreshCurRepoLine() {
        const el = document.getElementById('cs_cur_repo');
        if (!el) return;
        const curRepo = csIsCF() ? csBackendLabel() : (settings.owner && settings.repo ? `${settings.owner}/${settings.repo}` : '（未配置）');
        const platName = csPlatformName();
        let lastConn = '—';
        try { if (settings.lastConnectAt) { const d = new Date(settings.lastConnectAt); lastConn = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; } } catch { }
        el.innerHTML = `<b>🌐 当前云端连接：</b>${escapeHtml(platName)} · ${escapeHtml(curRepo)} · 最近连接 ${lastConn}<br><div id="cs_usage" style="opacity:.75;margin-top:5px">📦 云端占用统计中…</div><div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:5px"><b style="color:var(--SmartThemeQuoteColor,#f0a35e)">🟢 插件版本 v${PLUGIN_VERSION}</b><span id="${'cs_upd_slot'}"></span><button id="cs_chk_manual" class="cs-chk-btn" type="button" title="手动检测是否有新版本">检测更新</button><button id="cs_recent_notes" type="button" class="cs-chk-btn">最近同步提醒</button></div><label style="display:flex!important;align-items:center;gap:4px;font-size:1em;margin-top:5px;white-space:nowrap;width:auto;cursor:pointer" title="启动时自动更新，聊天或同步结束后刷新页面"><input type="checkbox" id="cs_auto_upd" style="margin:0;flex:none;accent-color:var(--SmartThemeQuoteColor,#f0a35e)" ${settings.autoUpdate ? 'checked' : ''}><span>自动更新云同步插件</span></label><div class="cs-hint" style="white-space:normal">开启后，插件更新成功会在聊天和同步结束后自动刷新页面。想自己决定何时更新，可以关闭。</div>`;
        const slot2 = document.getElementById('cs_slot2');
        if (slot2) {
            const arr = Array.isArray(settings.connSlots) ? settings.connSlots : [];
            const cur = csIsCF() ? csBackendLabel() : `${settings.owner}/${settings.repo}`;
            const curKey = (csIsCF() ? ('cf:' + __csCfRoot()) : String(settings.server || '')) + '|' + cur;
            // 0.12.73 槽位改回下拉式(用户要求), 放大字号与删除按钮; 原生 select 弹出层已配 color-scheme:dark + option 深底浅字
            const opts = arr.map((x, i) => {
                const nm = (String(x.platform || '').startsWith('cf:') ? 'Cloudflare(自建)' : (String(x.platform || '').includes('gitlab.com') ? 'GitLab' : (String(x.platform || '').includes('github') ? 'GitHub' : 'Gitee'))) + ' · ' + x.repo;
                const key = String(x.platform || '') + '|' + x.repo;
                return `<option value="${i}" ${key === curKey ? 'selected' : ''}>${escapeHtml(nm)}</option>`;
            }).join('');
            slot2.innerHTML = `<b>切换已保存的连接</b>` +
                (arr.length ? `<div style="display:flex;align-items:center;gap:8px;margin-top:4px;flex-wrap:nowrap">
                    <select id="cs_slot_sel" style="flex:1;min-width:0;font-size:.95em;padding:6px 10px">${opts}</select>
                    <button type="button" id="cs_slot_del" class="cs-btn" style="padding:7px 14px;font-size:.9em;flex:none" title="删除这个连接记录">🗑 删除</button>
                </div>` : '<div style="font-size:.8em;opacity:.7;margin-top:2px">保存后会记住这个连接，方便以后切换。</div>');
            const ss2 = document.getElementById('cs_slot_sel');
            if (ss2) ss2.addEventListener('change', () => window.__csApplySlot(Number(ss2.value)));
            const sd2 = document.getElementById('cs_slot_del');
            if (sd2) sd2.addEventListener('click', () => window.__csDeleteSlot(Number((document.getElementById('cs_slot_sel') || {}).value)));
        }
        try { if (typeof window.__csSyncBackendRows === 'function') window.__csSyncBackendRows(); } catch { } // CF 行显隐（模块级看不到 wirePanelEvents 里的函数，走 window）
        __fillCloudUsage();
        try {
            __csPaintUpdateStatus();
            const notes = document.getElementById('cs_recent_notes');
            if (notes) notes.onclick = () => deps.viewSyncNotes();
            const _ck = document.getElementById('cs_chk_manual');
            if (_ck && !_ck.dataset.bound) {
                _ck.dataset.bound = '1';
                _ck.addEventListener('click', () => { try { window.__csManualCheck(_ck); } catch (e) { console.warn(e); } });
            }
        } catch { }
    }
    // ── 自更新：所有入口共用宿主 Git 更新、版本核验与安全刷新 ──
    function __csUpdateStorage(kind) {
        return {
            getItem(key) { try { return window[kind].getItem(key); } catch { return null; } },
            setItem(key, value) { try { window[kind].setItem(key, value); } catch { } },
            removeItem(key) { try { window[kind].removeItem(key); } catch { } },
        };
    }
    function __csUpdateReloadBusy() {
        if (__syncEngine.isBusy() || window.__csAllPushRunning || window.__csConflictBusy || __csBusyEl) return true;
        if (typeof __stCompat.isGenerating === 'function') return !!__stCompat.isGenerating();
        return !!__stCompat.is_send_press || !!getContext()?.streamingProcessor;
    }
    const pluginEntryUrl = entryUrl || new URL('../../index.js', import.meta.url).href;
    const csSelfUpdater = createSelfUpdater({
        entryUrl: pluginEntryUrl, loadedVersion: PLUGIN_VERSION,
        storage: __csUpdateStorage('localStorage'), sessionStorage: __csUpdateStorage('sessionStorage'),
        fetch: (...args) => fetch(...args), getRequestHeaders,
        getAutoUpdate: () => settings.autoUpdate === true,
        isBusy: __csUpdateReloadBusy, reload: () => location.reload(),
        locks: typeof navigator !== 'undefined' ? navigator.locks : null,
        notify: (kind, message) => { try { toastr[kind]?.(message, null, { timeOut: 6000 }); } catch { } },
    });
    function __csPaintUpdateStatus() {
        const status = csSelfUpdater.snapshot();
        const slot = document.getElementById('cs_upd_slot');
        if (slot) {
            const quiet = ['idle', 'current', 'disabled', 'cooldown'].includes(status.stage);
            const txt = quiet
                ? (status.hasUpdate && status.remoteVersion ? ('发现新版本 v' + status.remoteVersion) : '')
                : status.label;
            slot.textContent = txt ? (' · ' + txt) : '';
            slot.style.color = status.stage === 'failed'
                ? '#e66'
                : (status.hasUpdate ? '#6fce6f' : 'var(--SmartThemeBodyColor,#ccc)');
            slot.style.fontSize = '.85em';
            slot.title = status.label + ' · ' + Math.round((status.elapsedMs || 0) / 1000) + '秒';
        }
        const button = document.getElementById('cs_chk_manual');
        if (!button) return;
        button.disabled = status.pending;
        const quietBtn = status.stage === 'idle' || status.stage === 'disabled' || status.stage === 'cooldown';
        button.textContent = quietBtn
            ? (status.hasUpdate && status.remoteVersion ? ('更新至 v' + status.remoteVersion) : '检测更新')
            : status.label;
        if (status.stage === 'failed') button.dataset.result = 'fail';
        else if (status.hasUpdate) button.dataset.result = 'newer';
        else delete button.dataset.result;
        button.title = '检查并更新当前安装的插件（同时对照官方最新版本），同步或聊天结束后自动刷新';
    }
    csSelfUpdater.subscribe(__csPaintUpdateStatus);
    window.__csSelfUpdateStatus = () => csSelfUpdater.snapshot();
    window.__csCheckUpdate = () => csSelfUpdater.start();
    window.__csManualCheck = button => { csSelfUpdater.checkRemote?.(true); return csSelfUpdater.update(button, false); };
    function renderSettingsPanel() {
        const container = document.getElementById('chat_sync_settings');
        if (!container) return;
        const worldName = currentWorldName();
        const charName = currentCharName();
        const id = 'cs'; // 前缀=cs，与 wirePanelEvents 里的 cs_* 事件 id 对齐；容器 id 仍用 chat_sync_settings
        const curRepo = settings.owner && settings.repo ? `${settings.owner}/${settings.repo}` : '（未配置）';
        container.innerHTML = `
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header" id="${id}_toggle">
                    <b>🌐 一键云同步</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content" id="${id}_content" style="display:none">

                    <p id="${id}_cur_repo" class="cs-hint" style="margin:0 0 6px;padding:6px 10px;border:1px solid var(--SmartThemeBorderColor,#333);border-radius:8px;background:rgba(128,128,128,0.08)"></p>

                    <div class="cs-card">
                        <details class="cs-fold" ${!csConfigured() ? 'open' : ''}>
                        <summary><i class="fa-solid fa-plug cs-ico" aria-hidden="true"></i>连接配置</summary>
                        <div class="cs-body">
                            <div id="${id}_slot2" class="cs-hint" style="margin:0 0 6px;padding:6px 10px;border:1px solid var(--SmartThemeBorderColor,#333);border-radius:8px;background:rgba(128,128,128,0.08)"></div>
                            <label class="cs-label" for="${id}_platform">云平台：</label>
                            <select id="${id}_platform" class="text_pole" style="width:100%;box-sizing:border-box">
                                <option value="cf" ${String(settings.backend || '') === 'cf' ? 'selected' : ''}>自建Cloudflare（脚本一键部署·速度更快；国内直连，单仓库上限500M）</option>
                                <option value="https://api.github.com" ${String(settings.backend || '') !== 'cf' && (String(settings.server || '').includes('github') || (!settings.server && !settings.owner)) ? 'selected' : ''}>GitHub（需能访问外网·推荐用这个；单仓库建议&lt;1GB，上限约100GB）</option>
                                <option value="https://gitee.com/api/v5" ${String(settings.backend || '') !== 'cf' && (String(settings.server || '').includes('gitee') || (!settings.server && settings.owner)) ? 'selected' : ''}>Gitee（国内直连·单仓库约500MB）</option>
                                <option value="https://gitlab.com/api/v4" ${String(settings.backend || '') !== 'cf' && String(settings.server || '').includes('gitlab.com') ? 'selected' : ''}>GitLab（需能访问外网·单仓库10GiB）</option>
                            </select>
                            <div class="cs-sep"></div>
                            <div id="${id}_repo_row">
                            <label class="cs-label" for="${id}_repoinput">云数据仓库（私有空仓库；先建一个）</label>
                            <input id="${id}_repoinput" class="text_pole" style="width:100%;box-sizing:border-box" placeholder="如 satosaki/chat-sync 或 chat-sync" value="${escapeHtml(settings.owner && settings.repo ? settings.owner + '/' + settings.repo : '')}">
                            </div>
                            <div class="cs-sep" id="${id}_sep_before_token"></div>
                            <div id="${id}_token_row">
                            <label class="cs-label" for="${id}_token">访问令牌（点右侧 ❓ 查看获取方法）</label>
                            <div style="display:flex;gap:4px;align-items:center">
                                <input id="${id}_token" type="password" class="text_pole" style="flex:1;min-width:0;box-sizing:border-box" placeholder="粘贴你的私人令牌" value="${escapeHtml(settings.token)}" autocomplete="off">
                                <button id="${id}_token_eye" type="button" class="cs-btn" style="flex:none;padding:2px 8px" title="点击查看/隐藏令牌（检查有没有复制漏/多）">👁</button>
                                <button id="${id}_token_copy" type="button" class="cs-btn" style="flex:none;padding:2px 8px" title="复制当前令牌到剪贴板">📋</button>
                                <button id="${id}_token_help" type="button" class="cs-btn" style="flex:none;padding:2px 8px" title="查看访问令牌获取方法（含各平台直达链接与最长有效期）">❓</button>
                            </div>
                            </div>
                            <div id="${id}_cf_row" style="display:none">
                            <div id="${id}_cf_status" style="margin:8px 0 12px;padding:12px;border:1px solid var(--SmartThemeBorderColor,#8886);border-inline-start:3px solid #8797ab;border-radius:12px;background:rgba(128,145,170,.08);line-height:1.55;overflow-wrap:anywhere">
                                <div role="status" aria-live="polite">
                                    <strong id="${id}_cf_title">Cloudflare 同步服务</strong>
                                    <div id="${id}_cf_note" style="font-size:.91em;margin:4px 0 9px"></div>
                                </div>
                                <button type="button" class="cs-btn" id="${id}_cf_check" style="min-height:44px">重新检测</button>
                                <details style="margin-top:6px;font-size:.92em">
                                    <summary style="cursor:pointer;padding:10px 0">如何更新已有的云端服务？</summary>
                                    <p>只更新酒馆插件不会更新云端。请让当初搭建服务的人操作，别把访问码或配置串发给别人。</p>
                                    <ol style="padding-inline-start:1.4em">
                                        <li>先备份原数据库。用原来的设备和 Cloudflare 账号，核对原站点（Pages）和数据库（D1）。不要删除或新建。</li>
                                        <li>使用下方对应的部署命令。Windows 请在原来有 deploy-state.json 的文件夹打开 CMD。手机请用原来的 Termux 环境。找不到原部署记录或名称对不上，先停下。</li>
                                        <li>确认脚本已下载新版并更新原站点。沿用原固定地址和访问码，点「重新检测」。如果仍显示旧版，请核对地址和下载结果。</li>
                                    </ol>
                                    <b>检测通过后，请手动重试刚才的操作。</b>
                                </details>
                            </div>
                            <div id="${id}_cf_deploy">
                            <div class="cs-group-title">部署命令 · 点一下复制（已有云端请先看上方更新说明）</div>
                            <button id="${id}_cf_cmd_win" type="button" class="cs-btn cs-btn-cmd" title="点一下就是复制这行命令（Windows：粘进 CMD 窗口按回车）"><span class="cs-cmd-tag">Windows（CMD）</span>${escapeHtml(CS_CF_DEPLOY_CMD_WIN)}</button>
                            <button id="${id}_cf_cmd_sh" type="button" class="cs-btn cs-btn-cmd" title="点一下就是复制这行命令（手机 Termux / Linux / macOS）"><span class="cs-cmd-tag">手机/Linux/macOS</span>${escapeHtml(CS_CF_DEPLOY_CMD_SH)}</button>
                            </div>
                            <div class="cs-sep"></div>
                            <label class="cs-label" for="${id}_cf_cfg">配置串（贴进来自动填好下面两栏）</label>
                            <input id="${id}_cf_cfg" class="text_pole" style="width:100%;box-sizing:border-box" placeholder="粘贴 ywp1: 开头的那一整行" value="" autocomplete="off">
                            <div class="cs-sep"></div>
                            <label class="cs-label" for="${id}_cf_url">云端地址（请用原站点的固定地址）</label>
                            <input id="${id}_cf_url" class="text_pole" style="width:100%;box-sizing:border-box" placeholder="https://ywp-sync-xxxxxx.pages.dev（固定地址）" value="${escapeHtml(settings.cfUrl || '')}" autocomplete="off">
                            <div class="cs-sep"></div>
                            <label class="cs-label" for="${id}_cf_key">访问码（部署脚本给你的那串）</label>
                            <div style="display:flex;gap:4px;align-items:center">
                                <input id="${id}_cf_key" type="password" class="text_pole" style="flex:1;min-width:0;box-sizing:border-box" placeholder="粘贴访问码" value="${escapeHtml(settings.cfKey || '')}" autocomplete="off">
                                <button id="${id}_cf_key_eye" type="button" class="cs-btn" style="flex:none;padding:2px 8px" title="点击查看/隐藏访问码（检查有没有复制漏/多）">👁</button>
                                <button id="${id}_cf_key_copy" type="button" class="cs-btn" style="flex:none;padding:2px 8px;min-height:24px" title="复制当前访问码到剪贴板">📋</button>
                                <button id="${id}_cf_help" type="button" class="cs-btn" style="flex:none;padding:2px 8px" title="怎么弄：注册 → 拿部署令牌 → 跑部署脚本 → 把打印出的整行配置串贴进上面的「配置串」框（会自动填好地址和访问码）">❓</button>
                            </div>
                            </div>
                            <div id="${id}_gh_batch_row" style="margin-top:6px;display:${String(settings.backend || '') !== 'cf' && (String(settings.server || '').includes('github') || (!settings.server && !settings.owner)) ? '' : 'none'}">
                                <label for="cs_gh_batch_commit">GitHub 上传方式</label>
                                <select id="cs_gh_batch_commit" class="text_pole" style="width:100%;max-width:100%">
                                  <option value="auto" ${settings.ghBatchCommit === 'auto' ? 'selected' : ''}>智能选择（推荐）</option>
                                  <option value="off" ${settings.ghBatchCommit === false ? 'selected' : ''}>普通上传</option>
                                  <option value="on" ${settings.ghBatchCommit === true ? 'selected' : ''}>尽量合并上传（试用）</option>
                                </select>
                                <div style="font-size:.85em;margin-top:4px">智能选择会在上传多张角色卡或多份新聊天时，尽量把文件合在一起传。日常聊天用普通上传。试用模式也会合并单聊文件，可能更慢。<br>换设备后，用智能选择批量上传时，如果角色卡版本不同，会先保留云端的卡。请打开对应角色，单独上传并确认是否覆盖。</div>
                            </div>
                            <div class="cs-row" style="margin-top:8px">
                                <button id="${id}_test" type="button" class="cs-btn">连接</button>
                                <button id="${id}_save" type="button" class="cs-btn cs-primary">保存配置</button>
                            </div>
                            <p id="${id}_testresult" class="cs-hint"></p>
                        </div>
                        </details>
                    </div>

                    <div class="cs-card">
                        <details class="cs-fold" ${settings.floatEnabled === false ? 'open' : ''}>
                        <summary><i class="fa-solid fa-wand-magic-sparkles cs-ico" aria-hidden="true"></i>快捷入口</summary>
                        <div class="cs-body">
                            <label style="display:flex!important;align-items:center;gap:6px;font-size:.92em;margin-bottom:4px;cursor:pointer"><input type="checkbox" id="cs_float_enabled" style="margin:0;accent-color:var(--SmartThemeQuoteColor,#f0a35e)" ${settings.floatEnabled === false ? '' : 'checked'}><span>开启悬浮球🌐</span></label>
                            <label style="display:flex!important;align-items:center;gap:6px;font-size:.92em;margin-bottom:4px;cursor:pointer"><input type="checkbox" id="cs_branch_hud_enabled" style="margin:0;accent-color:var(--SmartThemeQuoteColor,#f0a35e)" ${settings.branchHud === false ? '' : 'checked'}><span>常驻分支悬浮条（聊天区左下角 ‹数字›）</span></label>
                            <p class="cs-hint" style="margin:6px 0 10px;line-height:1.6;overflow-wrap:anywhere">常用快捷操作可以打开悬浮球。分支条用于切换同一楼的不同回复，不用这个功能可以关闭。</p>
                            <div class="cs-sep"></div>
                            <div style="font-size:.85em;font-weight:700;margin:4px 0 2px;opacity:.9">直接操作 · 点击就开始同步，担心误触可取消勾选</div>
                            <label style="display:flex!important;align-items:center;gap:5px;font-size:.85em;margin:2px 0;cursor:pointer"><input type="checkbox" id="cs_float_upload" style="margin:0" ${settings.floatUploadChat === false ? '' : 'checked'}><span style="color:#6fce6f;font-weight:600">悬浮球「上传当前聊天」</span></label>
                            <label style="display:flex!important;align-items:center;gap:5px;font-size:.85em;margin:2px 0;cursor:pointer"><input type="checkbox" id="cs_float_import" style="margin:0" ${settings.floatImportChat === false ? '' : 'checked'}><span style="color:#6fbcf6;font-weight:600">悬浮球「导入至当前聊天」</span></label>
                            <div class="cs-sep"></div>
                            <div style="font-size:.85em;font-weight:700;margin:4px 0 2px;opacity:.9">打开面板 · 只打开对应页面，不会立即同步</div>
                            ${CS_FLOAT_PAGES.map((p) => `<label style="display:flex!important;align-items:center;gap:5px;font-size:.85em;margin:2px 0;cursor:pointer"><input type="checkbox" id="cs_fpg_${p.key}" style="margin:0" ${settings.floatPages && settings.floatPages[p.key] === false ? '' : 'checked'}><span>悬浮球「${p.label}」</span></label>`).join('')}
                            <div class="cs-sep"></div>
                            <div style="font-size:.85em;font-weight:700;margin:4px 0 2px;opacity:.9">左下角扩展菜单 · 不用悬浮球也能添加快捷入口</div>
                            <label style="display:flex!important;align-items:center;gap:5px;font-size:.85em;margin:2px 0;cursor:pointer"><input type="checkbox" id="cs_menu_upload" style="margin:0" ${settings.menuUploadChat === false ? '' : 'checked'}><span style="color:#6fce6f;font-weight:600">菜单「上传当前聊天」</span></label>
                            <label style="display:flex!important;align-items:center;gap:5px;font-size:.85em;margin:2px 0;cursor:pointer"><input type="checkbox" id="cs_menu_import" style="margin:0" ${settings.menuImportChat === false ? '' : 'checked'}><span style="color:#6fbcf6;font-weight:600">菜单「导入至当前聊天」</span></label>
                        </div>
                        </details>
                    </div>

                    <div class="cs-card">
                        <details class="cs-fold">
                        <summary><i class="fa-solid fa-comments cs-ico" aria-hidden="true"></i>当前聊天 / 角色</summary>
                        <div class="cs-body">
                            <div id="${id}_char_display" class="cs-current">当前角色：<b>${escapeHtml(charName || '（未打开单人角色）')}</b>${worldName ? `<br>绑定世界书：<b>${escapeHtml(worldName)}</b>` : ''}</div>
                            <p class="cs-hint" style="margin:6px 0 2px">只同步当前这份聊天。上传到云端，或从云端下载并合并到本机。</p>
                            <div class="cs-row" style="margin-top:4px">
                                <button id="${id}_push_chat" type="button" class="cs-btn cs-eq">📤 上传当前聊天</button>
                                <button id="${id}_pull_chat" type="button" class="cs-btn cs-eq">📥 导入至当前聊天</button>
                            </div>
                            <p class="cs-hint" style="margin:6px 0 2px">上传包含角色卡、关联世界书和全部聊天。导入只取回这位角色的聊天。</p>
                            <div class="cs-row" id="${id}_char_actions" style="margin-top:4px">
                                <button id="${id}_push_char" type="button" class="cs-btn cs-eq">📤 上传角色和聊天</button>
                                <button id="${id}_pull_char" type="button" class="cs-btn cs-eq">📥 导入角色全部聊天</button>
                            </div>
                        </div>
                        </details>
                    </div>

                    <div class="cs-card">
                        <details class="cs-fold">
                        <summary><i class="fa-solid fa-cloud-arrow-up cs-ico" aria-hidden="true"></i>批量管理角色</summary>
                        <div class="cs-body">
                            <p class="cs-hint" style="margin-bottom:4px">换设备时可导入全部角色、关联世界书和聊天。同名的关联世界书可能被覆盖，建议先备份。只同步几张卡请在下方勾选。</p>
                            <div class="cs-row" style="margin-top:6px">
                                <button id="${id}_push_all" type="button" class="cs-btn cs-eq">📤 上传全部角色</button>
                                <button id="${id}_pull_all" type="button" class="cs-btn cs-eq">📥 导入全部云端角色</button>
                            </div>
                            <div class="cs-sep"></div>
                            <p class="cs-hint" style="margin-bottom:4px">【选择部分角色】刷新列出本地/云端角色，拖动划选勾选，再操作</p>
                            <div class="cs-row" style="align-items:center;margin-top:4px;flex-wrap:wrap">
                                <button id="${id}_refresh_local" type="button" class="cs-btn cs-btn-local"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 本地角色</button>
                                <button id="${id}_refresh_cloud2" type="button" class="cs-btn cs-btn-cloud"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 云端角色</button>
                                <button id="${id}_roles_selall" type="button" class="cs-btn" title="全选">全选</button>
                                <button id="${id}_roles_clr" type="button" class="cs-btn" title="清空选择">清空</button>
                            </div>
                            <div id="${id}_roles_list" class="cs-roles cs-sellect" style="max-height:150px;overflow:auto;border:1px solid var(--SmartThemeBorderColor,#333);border-radius:4px;padding:4px;margin-top:4px;user-select:none"></div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap">
                                <button id="${id}_push_sel" type="button" class="cs-btn cs-eq">📤 上传选中角色</button>
                                <button id="${id}_pull_sel" type="button" class="cs-btn cs-eq" title="导入勾选的云端角色；若本地已存在内容不同的关联世界书会逐书确认是否覆盖">📥 导入选中角色</button>
                            </div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <button id="${id}_del_sel" type="button" class="cs-btn cs-danger-btn cs-eq" title="删除选中的角色(本地视图删本地/云端视图删云端)">🗑 删除选中</button>
                                <button id="${id}_del_both" type="button" class="cs-btn cs-danger-btn cs-eq" title="永久删除本机角色卡、全部聊天和独占的关联世界书，以及该角色的整个云端目录。无法恢复。">🗑 本机和云端一起删</button>
                            </div>
                            <p id="${id}_delete_target" class="cs-hint" style="margin:3px 0 0"></p>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <span style="display:inline-flex;gap:4px;flex-wrap:wrap">
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_roles_list" data-flt="全部" style="padding:1px 8px;font-size:.72em">全部</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_roles_list" data-flt="双端" style="padding:1px 8px;font-size:.72em">两边都有</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_roles_list" data-flt="仅本地" style="padding:1px 8px;font-size:.72em">仅本地</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_roles_list" data-flt="仅云端" style="padding:1px 8px;font-size:.72em">仅云端</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_roles_list" data-flt="本地新" style="padding:1px 8px;font-size:.72em" title="本机内容比云端新(需差异徽章支持的分项)">本地新</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_roles_list" data-flt="云端新" style="padding:1px 8px;font-size:.72em" title="云端被另一端改过(需差异徽章支持的分项)">云端新</button>
                                </span>
                                <input type="text" id="cs_search_roles" class="text_pole" placeholder="🔍搜索…" style="width:120px;font-size:.78em;padding:1px 6px;margin-left:4px;flex:none" data-kw-target="cs_roles_list" title="按名字快速过滤（可与上方筛选叠加）">
                            </div>
                            <p id="${id}_delete_status" class="cs-hint" style="margin-top:4px"></p>
                        </div>
                        </details>
                    </div>

                    <div class="cs-card">
                        <details class="cs-fold">
                        <summary><i class="fa-solid fa-book cs-ico" aria-hidden="true"></i>独立全局世界书</summary>
                        <div class="cs-body">
                            <div class="cs-row" style="align-items:center;margin-top:4px;flex-wrap:wrap">
                                <button id="${id}_wb_local" type="button" class="cs-btn cs-btn-local"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 本地世界书</button>
                                <button id="${id}_wb_cloud" type="button" class="cs-btn cs-btn-cloud"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 云端世界书</button>
                                <button id="${id}_wb_selall" type="button" class="cs-btn" title="全选">全选</button>
                                <button id="${id}_wb_clr" type="button" class="cs-btn" title="清空选择">清空</button>
                                <span id="${id}_wb_target" class="cs-hint" style="margin-left:6px"></span>
                            </div>
                            <div id="${id}_wb_list" class="cs-roles cs-sellect" style="max-height:140px;overflow:auto;border:1px solid var(--SmartThemeBorderColor,#333);border-radius:4px;padding:4px;margin-top:4px;user-select:none"></div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap">
                                <button id="${id}_wb_push" type="button" class="cs-btn cs-eq">📤 上传选中世界书</button>
                                <button id="${id}_wb_pull" type="button" class="cs-btn cs-eq">📥 导入选中世界书</button>
                            </div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <button id="${id}_wb_del" type="button" class="cs-btn cs-danger-btn cs-eq" title="删除选中的全局世界书(本地视图删本地/云端视图删云端)">🗑 删除选中世界书</button>
                                <button id="${id}_wb_del_both" type="button" class="cs-btn cs-danger-btn cs-eq" title="永久删除本机和云端选中的世界书，无法恢复。">🗑 本机和云端一起删</button>
                            </div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <span style="display:inline-flex;gap:4px;flex-wrap:wrap">
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_wb_list" data-flt="全部" style="padding:1px 8px;font-size:.72em">全部</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_wb_list" data-flt="双端" style="padding:1px 8px;font-size:.72em">两边都有</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_wb_list" data-flt="仅本地" style="padding:1px 8px;font-size:.72em">仅本地</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_wb_list" data-flt="仅云端" style="padding:1px 8px;font-size:.72em">仅云端</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_wb_list" data-flt="本地新" style="padding:1px 8px;font-size:.72em" title="本机内容比云端新(需差异徽章支持的分项)">本地新</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_wb_list" data-flt="云端新" style="padding:1px 8px;font-size:.72em" title="云端被另一端改过(需差异徽章支持的分项)">云端新</button>
                                </span>
                                <input type="text" id="cs_search_wb" class="text_pole" placeholder="🔍搜索…" style="width:120px;font-size:.78em;padding:1px 6px;margin-left:4px;flex:none" data-kw-target="cs_wb_list" title="按名字快速过滤（可与上方筛选叠加）">
                            </div>
                            <p id="${id}_wb_status" class="cs-hint" style="margin-top:4px"></p>
                        </div>
                        </details>
                    </div>

                    <div class="cs-card">
                        <details class="cs-fold">
                        <summary><i class="fa-solid fa-broom cs-ico" aria-hidden="true"></i>聊天记录清理器</summary>
                        <div class="cs-body">
                            <label class="cs-label" for="${id}_cln_char">选择角色（切换后自动列出该角色的聊天记录）：</label>
                            <select id="${id}_cln_char" class="text_pole" style="width:100%;box-sizing:border-box"></select>
                            <div class="cs-row" style="margin-top:6px;flex-wrap:wrap">
                                <button id="${id}_cln_local" type="button" class="cs-btn cs-btn-local"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 本地聊天</button>
                                <button id="${id}_cln_cloud" type="button" class="cs-btn cs-btn-cloud"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 云端聊天</button>
                                <button id="${id}_cln_selall" type="button" class="cs-btn" title="全选">全选</button>
                                <button id="${id}_cln_clr" type="button" class="cs-btn" title="清空选择">清空</button>
                                <button id="${id}_cln_sort" type="button" class="cs-btn" title="按最新修改时间 正序/倒序 切换">⇅ 时间倒序</button>
                            </div>
                            <div id="${id}_cln_listbox" class="cs-roles cs-sellect" style="max-height:230px;overflow:auto;border:1px solid var(--SmartThemeBorderColor,#333);border-radius:4px;padding:4px;margin-top:4px"><p class="cs-hint">（先选角色，列表自动出现）</p></div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap">
                                <button id="${id}_cln_del" type="button" class="cs-btn cs-danger-btn" title="删除勾选的聊天：本地+云端同名一起删">🗑 删除选中（本地+云端同名同删）</button>
                            </div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <input type="text" id="cs_search_cln" class="text_pole" placeholder="🔍搜索…" style="width:120px;font-size:.78em;padding:1px 6px;margin-left:4px;flex:none" data-kw-target="cs_cln_listbox" title="按聊天名快速过滤">
                                <input type="text" id="cs_search_content" class="text_pole" placeholder="🔍搜内容…" style="width:140px;font-size:.78em;padding:1px 6px;margin-left:4px;flex:none" title="扫该角色全部本地聊天文件内容，列出命中聊天+楼层+片段">
                            </div>
                            <p id="${id}_cln_status" class="cs-hint" style="margin-top:4px"></p>
                            <div id="${id}_cln_content_results" class="cs-hint" style="margin-top:4px"></div>
                        </div>
                        </details>
                    </div>

                    <div class="cs-card">
                        <details class="cs-fold">
                        <summary><i class="fa-solid fa-database cs-ico" aria-hidden="true"></i>酒馆配置</summary>
                        <div class="cs-body">
                            <p id="${id}_cfg_status" class="cs-hint" style="margin-top:4px"></p>
                            <div class="cs-label">分项部分同步（内容一致自动跳过；不同时可选 替换/另存副本）：</div>
                            <!-- 0.12.137 7个分项 tab 拆 4+3 两行, 各按钮等宽铺满整齐 -->
                            <div class="cs-row" style="align-items:center;margin-top:4px">
                                <button id="${id}_cfg_tab_conn" type="button" class="cs-btn cs-tab cs-eq" data-cfgtab="conn">预设</button>
                                <button id="${id}_cfg_tab_user" type="button" class="cs-btn cs-tab cs-eq" data-cfgtab="user">我的人设</button>
                                <button id="${id}_cfg_tab_regex" type="button" class="cs-btn cs-tab cs-eq" data-cfgtab="regex">全局正则</button>
                                <button id="${id}_cfg_tab_theme" type="button" class="cs-btn cs-tab cs-eq" data-cfgtab="theme">主题</button>
                            </div>
                            <div class="cs-row" style="align-items:center;margin-top:4px">
                                <button id="${id}_cfg_tab_ext" type="button" class="cs-btn cs-tab cs-eq" data-cfgtab="ext">拓展插件</button>
                                <button id="${id}_cfg_tab_thp" type="button" class="cs-btn cs-tab cs-eq" data-cfgtab="thp">酒馆助手</button>
                                <button id="${id}_cfg_tab_api" type="button" class="cs-btn cs-tab cs-eq" data-cfgtab="api" title="API连接配置(新建API配置保存的那份: 端点/模型/密钥引用等)">API 连接</button>
                            </div>
                            <div class="cs-row" style="align-items:center;margin-top:4px;flex-wrap:wrap">
                                <button id="${id}_cfg_local" type="button" class="cs-btn cs-btn-local"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 本地配置</button>
                                <button id="${id}_cfg_cloud" type="button" class="cs-btn cs-btn-cloud"><i class="fa-solid fa-rotate" aria-hidden="true"></i> 云端配置</button>
                                <button id="${id}_cfg_selall" type="button" class="cs-btn" title="全选">全选</button>
                                <button id="${id}_cfg_clr" type="button" class="cs-btn" title="清空选择">清空</button>
                                <span id="${id}_cfg_target" class="cs-hint" style="margin-left:6px"></span>
                            </div>
                            <div id="${id}_cfg_list" class="cs-roles cs-sellect" style="max-height:150px;overflow:auto;border:1px solid var(--SmartThemeBorderColor,#333);border-radius:4px;padding:4px;margin-top:4px;user-select:none"></div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap">
                                <button id="${id}_cfg_push" type="button" class="cs-btn cs-eq">📤 上传选中</button>
                                <button id="${id}_cfg_pull" type="button" class="cs-btn cs-eq">📥 导入选中</button>
                                <button id="${id}_cfg_updall" type="button" class="cs-btn cs-eq" style="display:none" title="按顺序更新选中的拓展(仅本地视图, 多个可连点, 最后刷新页面一次生效)">⬆ 更新选中</button>
                            </div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <button id="${id}_cfg_del" type="button" class="cs-btn cs-danger-btn cs-eq" title="删除选中的配置项(本地视图删本地/云端视图删云端)">🗑 删除选中</button>
                                <button id="${id}_cfg_del_both" type="button" class="cs-btn cs-danger-btn cs-eq" title="同时删除本地与云端选中的配置项(当前分项)。仅一端存在的自动删存在端，另一端跳过。删除后无法恢复">🗑 本机和云端一起删</button>
                            </div>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <span id="${id}_cfg_filter" style="display:inline-flex;gap:4px;flex-wrap:wrap">
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_cfg_list" data-flt="全部" style="padding:1px 8px;font-size:.72em">全部</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_cfg_list" data-flt="双端" style="padding:1px 8px;font-size:.72em">两边都有</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_cfg_list" data-flt="仅本地" style="padding:1px 8px;font-size:.72em">仅本地</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_cfg_list" data-flt="仅云端" style="padding:1px 8px;font-size:.72em">仅云端</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_cfg_list" data-flt="本地新" style="padding:1px 8px;font-size:.72em" title="本机内容比云端新(需差异徽章支持的分项)">本地新</button>
                                    <button type="button" class="cs-btn cs-flt" data-target="cs_cfg_list" data-flt="云端新" style="padding:1px 8px;font-size:.72em" title="云端被另一端改过(需差异徽章支持的分项)">云端新</button>
                                </span><input type="text" id="cs_search_cfg" class="text_pole" placeholder="🔍搜索…" style="width:120px;font-size:.78em;padding:1px 6px;margin-left:4px;flex:none" data-kw-target="cs_cfg_list" title="按名字快速过滤（可与上方筛选叠加）">
                            </div>
                            <div class="cs-row" style="margin-top:2px;flex-wrap:wrap;align-items:center">
                                <button id="${id}_cfg_user_br" type="button" class="cs-btn" style="display:none" title="一键备份：用户名+全部人设+全部头像照片">💾 一键备份全部</button>
                                <button id="${id}_cfg_user_rr" type="button" class="cs-btn" style="display:none" title="一键恢复：从云端取回全部用户资料与头像照片">📥 一键恢复全部</button>
                                                        </div>
                            <!-- 0.13.28（作者拍板，二稿）：这一组只做「换设备」——两个按钮都走酒馆官方接口：
                                 ⬆ ST 打包（官方导出 zip → 传云端）/ ⬇ TT 下载并导入（取回 → 交 TT 官方导入）。
                                 ★二稿删掉「⬆ 一键全量云端上传」（作者实测多类没传上去、还干扰选择；各分页的「上传选中/全选」
                                 照旧可用，六步底层函数一个没动）。ST 1.19 上「TT 下载并导入」仍探测判死 → disabled + 人话。 -->
                            <!-- ★0.13.42（作者拍板：**只隐藏、代码全留**）：ST → TT 转移这一小节先从界面撤掉（两颗按钮 + 那行说明 +
                                 提示位一起藏进这个 wrapper）。handler / 整包机器 / 探针闸门 / 安卓兜底全部保活 —— 以后可能恢复：
                                 把下面这行的 display:none 去掉即可（DOM 结构一字节没删）。 -->
                            <div id="${id}_pkg_section" style="display:none">
                            <div class="cs-sep"></div>
                            <div class="cs-label">ST → TT 转移</div>
                            <p class="cs-hint" style="margin:6px 0 10px;line-height:1.6;overflow-wrap:anywhere">换设备时使用。整包包含聊天、角色、设置和旧备份。导入会覆盖本机同路径文件，请先备份。日常同步不需要打包。</p>
                            <div class="cs-row" style="margin-top:4px;flex-wrap:wrap;align-items:center">
                                <button id="${id}_cfg_pack_upload" type="button" class="cs-btn cs-eq" title="打包的是 ST 整套数据（角色卡/聊天/世界书/预设/主题/界面设置），会连 ST 自己的旧备份一起打进去、所以包比较大（常见几百 MB）；介意占空间就用上面各分页手动勾选上传/导入。">⬆ ST 打包</button>
                                <button id="${id}_cfg_full_restore" type="button" class="cs-btn cs-danger-btn cs-eq" title="打包的是 ST 整套数据（角色卡/聊天/世界书/预设/主题/界面设置），会连 ST 自己的旧备份一起打进去、所以包比较大（常见几百 MB）；介意占空间就用上面各分页手动勾选上传/导入。">⬇ TT 下载并导入</button>
                            </div>
                            <div id="${id}_pack_foldbox">
                                <button id="${id}_pack_fold" type="button" class="cs-tellbtn" aria-expanded="false" title="点开看：打包的是什么、为什么包大、介意占空间怎么办">❓ 点我查看说明</button>
                                <div id="${id}_pack_foldbody" style="display:none;margin-top:2px">
                                    <p id="${id}_pack_tell" class="cs-hint" style="margin:2px 0 0">打包的是 ST 的整套数据：角色卡、聊天、世界书、预设、主题、界面设置等（连酒馆设置一起打包，到 TT 会按同名覆盖）。<br>它是酒馆自带的打包功能，会连 ST 自己的 backups（旧备份）一起打进去，所以包比较大（常见几百 MB）。<br>如果你觉得旧的 backups 没必要留着占空间，用上面各分页手动勾选上传 / 导入更合适（只传你要的那部分）。</p>
                                    <p id="${id}_pkg_hint" class="cs-hint" style="margin:2px 0 0">⬇ 从云端取回整包，交给 TT 官方导入（会合并、同名覆盖）</p>
                                </div>
                            </div>
                            </div><!-- /cs_pkg_section -->
                            <p id="${id}_backup_status" class="cs-hint" style="margin-top:4px"></p>
                            <p id="${id}_cfg2_status" class="cs-hint" style="margin-top:4px"></p>
                        </div>
                        </details>
                    </div>

                    <div class="cs-card cs-last">
                        <details class="cs-fold">
                        <summary><i class="fa-solid fa-gear cs-ico" aria-hidden="true"></i>自动同步/备份</summary>
                        <div class="cs-body">
                            <div class="cs-group-title">· 自动下载当前聊天</div>
                            <div style="display:flex;flex-direction:column;gap:6px">
                                <label class="checkbox_label"><input id="${id}_chk_open" type="checkbox" ${settings.autoSyncOnOpen ? 'checked' : ''}> 打开角色或切换聊天时检查云端更新</label>
                            <p class="cs-hint" style="margin:6px 0 10px;line-height:1.6;overflow-wrap:anywhere">经常换设备，建议开启。打开聊天时会尝试取回云端新消息。只想手动导入就关闭。</p>
                            </div>
                            <div class="cs-sep"></div>
                            <div class="cs-group-title">· 自动上传当前聊天</div>
                            <div style="display:flex;flex-direction:column;gap:6px">
                                <label class="checkbox_label"><input id="${id}_chk_switch" type="checkbox" ${settings.autoSyncOnSwitch ? 'checked' : ''}> 打开聊天时自动上传本机内容</label>
                                <label class="checkbox_label"><input id="${id}_chk_send" type="checkbox" ${settings.autoSyncOnSend ? 'checked' : ''}> 我发出消息后上传</label>
                                <label class="checkbox_label"><input id="${id}_chk_reply" type="checkbox" ${settings.autoSyncOnReply ? 'checked' : ''}> AI 回复后等待 <input id="${id}_reply_wait" type="number" min="1" max="600" step="1" value="${Number(settings.autoSyncReplyWaitSec) || 20}" style="width:64px;font-size:.85em;text-align:center;padding:0 4px;margin:0 3px" title="等待时间可设为 1 到 600 秒"> 秒再上传</label>
                            <p class="cs-hint" style="margin:6px 0 10px;line-height:1.6;overflow-wrap:anywhere">日常聊天建议只开「AI 回复后上传」。经常重新生成，可以多等几秒。想把自己刚发的消息也及时备份，再开发送后上传。切换时上传新打开的聊天。要备份刚聊完的消息，请等上传结束再切换。</p>
                            </div>
                            <div class="cs-sep"></div>
                            <div class="cs-row" style="margin-top:4px;align-items:center">
                                <button id="${id}_copy_diag" type="button" class="cs-btn cs-eq" title="一键复制脱敏诊断报告（仅含版本、宿主、后端类型、绑定统计与最近异常，不含令牌、密钥或聊天正文）">🩺 一键复制脱敏诊断报告</button>
                            </div>
                            <p id="${id}_status" class="cs-hint" style="margin-top:6px"></p>
                        </div>
                        </details>
                    </div>

                </div>
            </div>
        `;
        // 折叠：ST 全局委托 $(document).on('click','.inline-drawer-toggle') 自动处理展开/收起，无需自绑
        wirePanelEvents();
        try { __csApplyPkgGate(); __csAndroidHint(); __csProbeNativeImport(); } catch { }   // 0.13.26：整包恢复的可用性闸门（0.13.42：安卓 TT 静态提示）
        // 0.12.108 手风琴初始收敛: 模板默认可能同时 open 多张(如未配置时 连接配置 + 快捷入口都开)——
        //   手风琴语义下首次只留第一张开, 其余收起(用 requestAnimationFrame 等 details 初始 toggle 落定后再收)
        try {
            const __accBox0 = document.getElementById('chat_sync_settings');
            if (__accBox0) {
                requestAnimationFrame(() => {
                    const opened0 = __accBox0.querySelectorAll('details.cs-fold[open]');
                    if (opened0.length > 1) { for (let i = 1; i < opened0.length; i++) opened0[i].open = false; }
                });
            }
        } catch { }
        // 初始按当前角色状态显示对应操作区块
        updateCurrentCharDisplay();
    }

    function wirePanelEvents() {
        const $ = (id) => document.getElementById(id);
        // 0.12.108 折叠卡手风琴(用户需求): 点开任一卡, 其它卡自动收起, 面板不会拉很长。挂容器委托一次
        //   (data-cs-acc=1 防重复); details 展开/收起会触发原生 toggle 事件并冒泡, 捕获阶段拦下。
        //   注意: 只能在「某个卡新展开」时关别的, 展开中的那张自身要保留——用 e.target.open 判断。
        const accBox = document.getElementById('chat_sync_settings');
        if (accBox && !accBox.dataset.csAcc) {
            accBox.dataset.csAcc = '1';
            accBox.addEventListener('toggle', (e) => {
                const opened = e.target;
                if (!opened || opened.tagName !== 'DETAILS' || !opened.classList || !opened.classList.contains('cs-fold')) return;
                if (!opened.open) return; // 只处理展开动作
                // 关掉同容器里其它已展开的折叠卡(保留当前正要开的)
                for (const d of accBox.querySelectorAll('details.cs-fold[open]')) {
                    if (d !== opened) d.open = false;
                }
            }, true);
        }
        // 幂等保护：ensurePanel/renderSettingsPanel 可能被重复调用，否则 addEventListener 会重复绑定 →
        // 点一次删除会触发多次，第一次删除成功、第二次因文件已删返回 400（用户见"一边失败HTTP400一边成功"）
        // 渲染「选择部分角色」多选列表：mode='local' 列本地角色，'cloud' 列云端角色；紧凑排版（checkbox 前置、名字在右）
        window.__csListMode = 'local';
        window.__renderRoleMultiList = async function (mode) {
            mode = mode || window.__csListMode;
            window.__csListMode = mode;
            const list = $('cs_roles_list');
            const src = $('cs_delete_target');
            if (!list) return;
            // 0.13.0 卡级列表：一行 = 一张卡（同名卡各占一行，靠卡面缩略图 + 「卡面 xxx」分辨，勾选也精确到卡）
            let rows = [];          // { key, name, avatar?, cardId?, hint?, primary?, legacy?, cloudFile? }
            let cloudFiles = null;  // 云端文件列表（云端视图拉一次，徽章复用，避免每名字一个请求）
            if (mode === 'cloud') {
                // 立即给出可见反馈(用户点名要的"获取中"), 慢网络不再像"没反应/啥也不出"
                list.innerHTML = '<p class="cs-hint">⏳ 获取云端角色中…（云端响应慢时请稍候，最多约 45 秒）</p>';
                let names = [];
                try { names = await Gitee.listDir('sync'); }
                catch (e) {
                    const why = (e && e.message) || e;
                    if (src) src.textContent = '（读取云端失败）';
                    list.innerHTML = `<p class="cs-hint" style="color:#e66">⚠ 读取云端失败：${escapeHtml(why)}<br>请点设置里的「连接」自查（网络/仓库/token），修好后再点「云端角色」</p>`;
                    return;
                }
                if (src) src.textContent = '当前为云端视图，将导入云端选中的卡 ｜ 🗑 删除云端（只删这一张）';
                cloudFiles = await Gitee.listAllFiles('sync').catch((e) => { recordDiag('panel.listAllSync', '读取云端角色列表失败', e); return []; });
                // 只有存在 cards/ 或 cards.json 的名字才需要拉卡级索引（单卡用户零额外请求）
                const withCards = new Set();
                for (const f of cloudFiles) {
                    const m = String(f.path).match(/^sync\/([^/]+)\/(.+)$/);
                    if (!m) continue;
                    if (m[2] === 'cards.json' || m[2].startsWith('cards/')) withCards.add(m[1]);
                }
                for (const nm of names) {
                    if (withCards.has(nm)) {
                        const idx = await __cardsLoad(nm).catch((e) => { recordDiag('panel.cardsLoad', '读取云端卡索引失败', e); return null; });
                        const cards = (idx && Array.isArray(idx.cards)) ? idx.cards.filter((c) => c.id) : [];
                        if (cards.length) {
                            for (const c of cards) rows.push({ key: __cardKeyCloud(nm, c.id), name: nm, cardId: c.id, hint: c.hint || '', primary: idx.primary === c.id, cloudFile: c.file || `cards/${c.id}.png` });
                            continue;
                        }
                        // 版本化空索引权威宣告该目录无卡，即便残留旧镜像也不得显示幽灵老行
                        if (idx) continue;
                    }
                    rows.push({ key: __cardKeyCloud(nm, 'character.png'), name: nm, legacy: true, cloudFile: 'character.png' });
                }
            } else {
                const chars = (getContext().characters || []).filter((x) => x && x.name && !String(x.name).startsWith('Group'));
                for (const ch of chars) rows.push({ key: __cardKeyLocal(ch.avatar), name: ch.name, avatar: __stemOf(ch.avatar) + '.png', hint: __stemOf(ch.avatar) });
                if (src) src.textContent = '当前为本地视图，将上传本地选中的卡 ｜ 🗑 删除本地（只删这一张）';
            }
            const delBtn = $('cs_del_sel');
            if (delBtn) delBtn.title = mode === 'cloud' ? '删除云端选中的卡（只删这一张：卡+它自己的世界书；同名卡不受影响）' : '删除本地选中的卡（只删这一张卡及其聊天）';
            // 【勾选记忆】渲染前保留当前已勾选的卡键，渲染后按卡键回填，刷新不丢勾选
            const prevChecked = new Set([...document.querySelectorAll('input[name="cs_role_sel"]:checked')].map((c) => c.value));
            // 存在性徽章: 拿对侧名单做交集(仅本地/仅云端/双端), 列目录一次不下载内容
            let sideSet = new Set();
            let sideErr = false;   // ★0.13.38-⑤（§21.2 反向骗人）：云端列目录失败**不许当成"没有"**（原来 catch{} ⇒ 全行"仅本地"）
            if (mode === 'local') {
                try { sideSet = new Set(await Gitee.listDir('sync')); } catch { sideErr = true; }
            } else {
                sideSet = new Set((getContext().characters || []).filter((x) => x && x.name && !String(x.name).startsWith('Group')).map((x) => x.name));
            }
            // 行内头像: 本地卡→官方缩略图; 云端卡→仓库卡PNG直链(分块卡没有单文件→占位); 加载失败→占位
            const isGh = String(settings.server || '').includes('github');
            // M2-CF：CF 档直链 = <root>/api/<路径>?raw=1&key=<访问码>（<img> 带不了自定义头）；分块卡仍走占位图（没有单文件直链）
            // ★p 是"已逐段编码"的路径（调用处 encodeURIComponent(r.name)），这里不能再编码一次（会变双编码 → 404）
            const rawUrl = (p) => (csIsCF()
                ? `${__csCfRoot()}/api/${p}?raw=1&key=${encodeURIComponent(String(settings.cfKey || ''))}`
                : (isGh
                    ? `https://raw.githubusercontent.com/${settings.owner}/${settings.repo}/master/${p}`
                    : `https://gitee.com/${settings.owner}/${settings.repo}/raw/master/${p}?access_token=${encodeURIComponent(settings.token || '')}`));
            const chunkedSet = new Set();
            // ★键必须是「<角色>/<文件>」整条：原来只存文件名（'character.png'）⇒ 只要**任何一个**角色有大卡分块，
            //   别的角色的同名单文件也会被误判成"分块"（0.13.26 把分块判据铺到老数据行后当场把这条照出来）
            for (const f of (cloudFiles || [])) { const m = String(f.path).match(/^sync\/([^/]+)\/(.+)\.manifest\.json$/); if (m) chunkedSet.add(m[1] + '/' + m[2]); }
            // 本机这张卡的缩略图文件名（同名多卡先按卡面文件名精确对，对不上再按名字取第一张）；取不到 ⇒ ''
            const localThumbOf = (r) => {
                try {
                    const chars = (getContext().characters || []).filter((x) => x && x.avatar && x.name === r.name);
                    if (!chars.length) return '';
                    let hit = null;
                    if (r.hint) { const hs = __stemOf(r.hint); hit = chars.find((x) => __stemOf(x.avatar) === hs); }
                    if (!hit) hit = chars[0];
                    return __stemOf(hit.avatar) + '.png';
                } catch { return ''; }
            };
            const thumbUrl = (f) => '/thumbnail?type=avatar&file=' + encodeURIComponent(f);
            // 行内头像：{src, fb[]（失败兜底链）, ph（没有可显示的图时给占位图的说明）}
            // 0.13.26：★分块卡（含老数据行 legacy）云端**没有**单文件 —— 那个直链真发出去是 404（浏览器按 ORB 整条拦掉，
            //   图整块不显、占位也没有）。所以分块一律不拼直链：有本机同名卡就显本机缩略图，没有才显示占位图。
            const rowImg = (r) => {
                if (r.avatar) return { src: thumbUrl(r.avatar), fb: [] };
                const loc = localThumbOf(r);
                if (chunkedSet.has(r.name + '/' + r.cloudFile)) {
                    return loc ? { src: thumbUrl(loc), fb: [], localThumb: true } : { src: '', fb: [], ph: '分块存储的大卡（没有单文件直链）' };
                }
                const s0 = rawUrl(`sync/${encodeURIComponent(r.name)}/${r.cloudFile}`);
                const fb = [];
                if (!csIsCF() && /\/master\//.test(s0)) fb.push(s0.replace('/master/', '/main/'));   // git 档专属回退（原行为第一步）；CF 直链不套（角色名里也可能出现 /master/，回退会拼出假地址）
                if (loc) fb.push(thumbUrl(loc));                                        // 再退：本机这张卡的缩略图
                return { src: s0, fb };
            };
            // 同名分组：同名的卡挨着排 + 按卡面文件名稳定编号（只影响同名组，其它行保持原顺序）
            const ordered = []; const seenName = new Set();
            for (const r of rows) {
                if (seenName.has(r.name)) continue;
                seenName.add(r.name);
                const grp = rows.filter((x) => x.name === r.name);
                if (grp.length > 1) grp.sort((a, b) => String(a.hint || a.key).localeCompare(String(b.hint || b.key), undefined, { numeric: true }));
                grp.forEach((x, i) => { x.idxInGroup = i + 1; x.groupSize = grp.length; ordered.push(x); });
            }
            rows = ordered;
            // ★0.13.38-⑤：列目录失败 ⇒ 顶部一行可读标记（这屏不算数，别拿"仅本地"当真）
            const __sideErrLine = sideErr ? ('<p class="cs-hint" style="margin:0 0 8px;padding:6px 10px;border:1px solid var(--SmartThemeBorderColor,#333);border-radius:8px">⚠ 云端清单读取失败（多半是网络/代理）—— 这一屏的「仅本地 / 双端」暂时不可信（不代表云端没有），点上面的「🔄 刷新」重试一次</p>') : '';
            list.innerHTML = __sideErrLine + (rows.length
                ? rows.map((r) => {
                    const both = sideSet.has(r.name);
                    const __whereTxt = sideErr ? '云端读取失败' : (both ? '双端' : (mode === 'local' ? '仅本地' : '仅云端'));   // ★0.13.38-⑤
                    const whereCls = mode === 'local' ? (both ? 'both' : 'local') : (both ? 'both' : 'cloud');
                    const grpSize = r.groupSize || 1;
                    const pend = r.avatar && __cardPendingOf(r.name, r.avatar);
                    const chipPend = pend ? `<span class="cs-cln-tag cs-cln-tag-warn" data-pair="${escapeHtml(r.key)}" title="这张卡分不清对应云端哪一张，点这里确认配对">⚠ 待确认配对</span>` : '';
                    const ri = rowImg(r);
                    const avTip = (r.hint || r.name) + (ri.localThumb ? '（云端分块存储，这行缩略图取自本机这张卡）' : '');
                    const img = ri.src
                        ? `<img class="cs-role-avatar" loading="lazy" src="${escapeHtml(ri.src)}" data-fb="${escapeHtml((ri.fb || []).join('|'))}" title="${escapeHtml(avTip)}" onerror="window.__csAvatarOnErr&&window.__csAvatarOnErr(this)">`
                        : `<span class="cs-role-avatar cs-av-ph" title="${escapeHtml(ri.ph || '分块存储的大卡（没有单文件直链）')}">🖼</span>`;
                    // 同名卡：名字后跟紧凑序号「·2/5」（第几张/共几张），完整卡面文件名放悬浮提示
                    const label = grpSize > 1 ? `${r.name} ·${r.idxInGroup}/${grpSize}` : r.name;
                    const tip = `${r.name}${grpSize > 1 ? `（同名第 ${r.idxInGroup}/共 ${grpSize} 张）` : ''} · 卡面文件 ${r.hint || r.name}.png${r.primary ? ' · 主卡' : ''}`;
                    const hidden = r.hint ? `<span style="display:none">${escapeHtml(r.hint)} ${escapeHtml(r.hint)}.png</span>` : '';
                    return `<label class="cs-role-item" data-name="${escapeHtml(r.name)}"><input type="checkbox" value="${escapeHtml(r.key)}" name="cs_role_sel" ${prevChecked.has(r.key) ? 'checked' : ''}>${img}<b class="cs-cln-where cs-cln-where-${whereCls}">${__whereTxt}<span class="cs-where-diff" data-where-diff=""></span></b>${chipPend}<span title="${escapeHtml(tip)}">${escapeHtml(label)}</span>${hidden}</label>`;
                }).join('')
                : `<p class="cs-hint">（无${mode === 'cloud' ? '云端' : '本地'}角色）</p>`);
            // 待确认配对：点标记 → 选这张卡对应云端哪一条 → 记绑定（之后上传/导入都按它走）
            if (!list.dataset.pairBound) {
                list.dataset.pairBound = '1';
                list.addEventListener('click', async (ev) => {
                    const el = ev.target && ev.target.closest && ev.target.closest('[data-pair]');
                    if (!el) return;
                    ev.preventDefault(); ev.stopPropagation();
                    const kk = __parseCardKey(el.getAttribute('data-pair'));
                    if (!kk || !kk.avatar) return;
                    const idx = await __cardsLoad(kk.name, true);
                    const cards = (idx && Array.isArray(idx.cards)) ? idx.cards.filter((c) => c.id) : [];
                    if (!cards.length) { toastr.info('云端这个角色还没有卡片记录，重新上传一次即可'); return; }
                    const buttons = cards.slice(0, 4).map((c, i) => ({ text: `${i + 1}. 卡面 ${c.hint ? __stemOf(c.hint) : c.id}${idx.primary === c.id ? '（主卡）' : ''}`, result: 4100 + i, classes: ['popup-button-ok'] }));
                    buttons.push({ text: '取消', result: 4999, classes: ['popup-button-cancel'] });
                    const ch2 = await __csPopupChoice('🔗 确认配对', `本地卡「${escapeHtml(kk.name)}（卡面 ${escapeHtml(__stemOf(kk.avatar))}）」对应云端哪一条记录？<br><small>配对只记在本机，决定这张卡上传到哪条记录 / 从哪条记录导入。</small>`, buttons, 4100);
                    if (ch2 >= 4100 && ch2 < 4100 + cards.length) {
                        __cardBindSet(kk.avatar, cards[ch2 - 4100].id);
                        __cardPendingClear(kk.name, kk.avatar);
                        __cardsDropCache(kk.name);
                        toastr.success('✅ 已配对，再点一次「上传选中角色」即可');
                        try { window.__renderRoleMultiList(window.__csListMode); } catch { }
                    }
                }, true);
            }
            // ── 卡级差异徽章(卡+绑定世界书+聊天): 与上传侧同构口径(卡字节/世界书文本/聊天段sha1Text) ──
            (async () => {
                try {
                    const NL = String.fromCharCode(10);
                    const rowsAll = [...list.querySelectorAll('label.cs-role-item')].filter((r) => r.querySelector('input[name=cs_role_sel]'));
                    if (!rowsAll.length) return;
                    const files = cloudFiles || await Gitee.listAllFiles('sync');
                    const byChar = {};
                    for (const f of files) {
                        const m2 = String(f.path).match(/^sync\/([^/]+)\/(.*)$/);
                        if (!m2) continue;
                        const e = (byChar[m2[1]] = byChar[m2[1]] || { cardSha: '', cardMan: false, chunks: [], chats: [], cards: {}, cardsByFile: {}, chatStems: new Set(), chatMan: {}, chatManPath: {}, chatParts: {}, chatSeg: {}, chatWhole: {}, chatPath: {}, chatFilePaths: new Set(), hasChatList: false, chatList: null });
                        const rest = m2[2];
                        if (rest === 'character.png') e.cardSha = f.sha;
                        else if (rest === 'character.png.manifest.json') e.cardMan = true;
                        else if (rest.startsWith('character.png.parts/')) e.chunks.push({ rest, sha: f.sha });
                        else if (rest === 'chat-list.json') e.hasChatList = true;
                        else if (rest.startsWith('chats/')) {
                            e.chatFilePaths.add(f.path);
                            const stem = __csChatStemOf(rest);   // ★0.13.38/0.14.0：含带戳 .meta.<stamp>.json 全部归到同一逻辑名
                            if (stem && !stem.startsWith('.')) {
                                if (/\.manifest\.json$/i.test(rest)) { e.chatStems.add(stem); e.chats.push({ rest, sha: f.sha }); e.chatMan[stem] = true; e.chatManPath[stem] = f.path; }
                                else if (/\.p\d+\.jsonl$/i.test(rest)) { e.chatStems.add(stem); e.chatParts[stem] = (e.chatParts[stem] || 0) + 1; e.chatSeg[stem] = (e.chatSeg[stem] || 0) + 1; }
                                else if (/\.meta(?:\.[a-z0-9]+)?\.json$/i.test(rest)) { /* 内部元数据头，不单独产生逻辑聊天行 */ }
                                else if (/\.jsonl$/i.test(rest)) { e.chatStems.add(stem); e.chatParts[stem] = (e.chatParts[stem] || 0) + 1; e.chatWhole[stem] = true; e.chatPath[stem] = f.path; }   // ★0.13.45-badge：整文件聊天记下真实云路径（徽章方向记忆的键）
                            }
                        }
                        else {
                            const mc = rest.match(/^cards\/([^/]+)\.png$/);
                            const mp = rest.match(/^cards\/([^/]+)\.png\.parts\//);
                            const mm = rest.match(/^cards\/([^/]+)\.png\.manifest\.json$/);
                            if (mc) {
                                const fRel = `cards/${mc[1]}.png`;
                                const bf = (e.cardsByFile[fRel] = e.cardsByFile[fRel] || { chunks: [], file: fRel });
                                bf.sha = f.sha; bf.file = fRel;
                                const b = (e.cards[mc[1]] = e.cards[mc[1]] || { chunks: [] }); b.sha = f.sha; b.file = rest;
                            } else if (mp) {
                                const fRel = `cards/${mp[1]}.png`;
                                const bf = (e.cardsByFile[fRel] = e.cardsByFile[fRel] || { chunks: [], file: fRel });
                                bf.chunks.push({ rest, sha: f.sha });
                                const b = (e.cards[mp[1]] = e.cards[mp[1]] || { chunks: [] }); b.chunks.push({ rest, sha: f.sha });
                            } else if (mm) {
                                const fRel = `cards/${mm[1]}.png`;
                                const bf = (e.cardsByFile[fRel] = e.cardsByFile[fRel] || { chunks: [], file: fRel });
                                bf.man = true;
                                const b = (e.cards[mm[1]] = e.cards[mm[1]] || { chunks: [] }); b.man = true;
                            }
                        }
                    }
                    // ★0.13.45-badge：「普通聊天多聊几楼」也该出"本地新"——整文件/短聊天没有段级清单可逐段比，
                    //   用"方向记忆（settings.lastLocalMTime[云路径] = 上次把它传上去的时刻）+ 本地聊天列表里那条的最后一条消息时间"做
                    //   **零云请求**判定：最后一条消息明显晚于上次同步 ⇒ 本地新。没记忆/查不到 ⇒ 一律不猜（维持现状）。
                    // ★0.13.46：锚点（lastLocalMTime）缺失时再补一层**零猜回退**（allowSha）——存量聊天（0.13.45 之前批量上传的）
                    //   只有 lastCloudSha、没有锚点 ⇒ 原来永远不显「本地新」。回退 = 懒算本地指纹（与上传同口径）比 lastCloudSha：
                    //   不同 ⇒ 本地新；相同 ⇒ 一致（顺手补锚点）。只有"整文件聊天（云端没有分段清单）"这一档才允许走（分段时
                    //   lastCloudSha 记的是清单 sha，拿内容指纹去比会假报"本地新"）。完全无任何记忆 ⇒ 继续不猜。
                    let cursor2 = 0;
                    const worker2 = async () => {
                        while (cursor2 < rowsAll.length) {
                            const row = rowsAll[cursor2++];
                            try {
                                const kk = __parseCardKey((row.querySelector('input[type=checkbox]') || {}).value);
                                if (!kk) continue;
                                const name = kk.name;
                                const e = byChar[name];
                                if (!e) continue;
                                const det = {};
                                // 这一行对应的本地卡 / 云端卡记录（云端"仅云端"行没有本地卡）
                                let lAvatar = kk.kind === 'local' ? kk.avatar : '';
                                let cid = kk.kind === 'cloud' ? (kk.cardId || '') : '';
                                if (!lAvatar && cid) lAvatar = __localAvatarForCardId(name, cid);
                                if (!lAvatar && !cid) { const same = __cardsNamed(name); if (same.length === 1) lAvatar = __stemOf(same[0].avatar) + '.png'; }
                                if (!cid && lAvatar) { try { cid = await __cardIdForAvatar(name, lAvatar); } catch { } }
                                let side = null;
                                if (cid) {
                                    let entFile = '';
                                    try {
                                        const idxCur = await __cardsLoad(name, false, { strict: false });
                                        const entCur = __entryOf(idxCur, cid);
                                        if (entCur && entCur.file) entFile = String(entCur.file);
                                    } catch { }
                                    side = (entFile && e.cardsByFile && e.cardsByFile[entFile]) || e.cards[cid] || null;
                                } else {
                                    side = { sha: e.cardSha, chunks: e.chunks, man: e.cardMan, file: 'character.png' };   // ★0.13.38：带上 manifest 事实
                                }
                                const ch = lAvatar ? __charByAvatar(lAvatar) : null;
                                try {
                                    if (lAvatar && side) {
                                        const b64 = await getCharacterCardB64(name, lAvatar, { preferRaw: true });
                                        if (b64) {
                                            const clean = String(b64).replace(/\s/g, '');
                                            const bin = atob(clean);
                                            const u8 = new Uint8Array(bin.length);
                                            for (let i2 = 0; i2 < bin.length; i2++) u8[i2] = bin.charCodeAt(i2);
                                            if (side.chunks && side.chunks.length) {
                                                const cparts = side.chunks.slice().sort((a2, b2) => a2.rest.localeCompare(b2.rest, undefined, { numeric: true }));
                                                const localShas = [];
                                                for (let i2 = 0; i2 < clean.length; i2 += CARD_CHUNK_CHARS) localShas.push(await gitBlobSha(new TextEncoder().encode(clean.slice(i2, i2 + CARD_CHUNK_CHARS))));
                                                const bytesSame = (localShas.length === cparts.length && localShas.every((sh, i3) => sh === cparts[i3].sha));
                                                if (bytesSame) { det.card = 'same'; }
                                                else {
                                                    // 0.12.128 字节不同 → 复核: 拼云端分块 PNG, 与本地卡剥"运行时噪音"后比语义
                                                    const csig = cparts.map((p2) => p2.sha).join(',');
                                                    det.card = (await __csCardRecheck(u8, cparts, null, csig, side.file ? `sync/${name}/${side.file}` : null)) ? 'same' : 'local';
                                                }
                                            } else if (side.sha) {
                                                const bytesSame = ((await gitBlobSha(u8)) === side.sha);
                                                if (bytesSame) { det.card = 'same'; }
                                                else { det.card = (await __csCardRecheck(u8, null, name, side.sha, `sync/${name}/${side.file}`)) ? 'same' : 'local'; }
                                            }
                                        }
                                    }
                                } catch { }
                                // ★0.13.38（§21.1-3）：卡这一维"完整"判据 —— 分块卡**必须有 manifest**（读卡器按 manifest 读）；
                                //   有分块、无 manifest ⇒ 云端读不出来，绝不许报"卡:一致"（判 broken，title 点名）。
                                if (det.card === 'same' && side && side.chunks && side.chunks.length && !side.man) { det.card = 'broken'; det.cardWhy = '清单缺'; }
                                try {
                                    const wname = ch && ch.data && ch.data.extensions && ch.data.extensions.world;
                                    if (wname) {
                                        // ★0.13.38（§21.1-7）：优先按索引当前版本化 entry.world 匹配，同时兼容旧路径 world.json / cards/<id>.world.json
                                        const entWCur = (idxCur && cid) ? __entryOf(idxCur, cid) : null;
                                        const wf = (entWCur && entWCur.world ? files.find((f) => f.path === 'sync/' + name + '/' + entWCur.world) : null)
                                            || files.find((f) => f.path === 'sync/' + name + '/world.json')
                                            || (cid ? files.find((f) => f.path === 'sync/' + name + '/cards/' + cid + '.world.json') : null);
                                        if (wname && !wf) {
                                            const book0 = ch && ch.data && ch.data.character_book;
                                            const hasEmbeddedBook = Boolean(
                                                book0 && typeof book0 === 'object' && (
                                                    Array.isArray(book0.entries)
                                                        ? book0.entries.length > 0
                                                        : (book0.entries && typeof book0.entries === 'object' && Object.keys(book0.entries).length > 0)
                                                )
                                            );
                                            let isEmbeddedOnly = false;
                                            if (hasEmbeddedBook) {
                                                try {
                                                    const wMiss = await __csReadHostWorld(wname, { syncCache: true });
                                                    if (wMiss && wMiss.status === 'missing') isEmbeddedOnly = true;
                                                } catch { }
                                            }
                                            if (!isEmbeddedOnly) { det.wb = 'broken'; det.wbWhy = '文件缺'; }
                                        }
                                        if (wf) {
                                            const wfPath = wf.path;
                                            const wRead = await __csReadHostWorld(wname, { syncCache: true });
                                            if (wRead.status === 'ok') {
                                                const wc = wRead.text;
                                                const bytesSame = ((await gitBlobSha(new TextEncoder().encode(String(wc)))) === wf.sha);
                                                if (bytesSame) det.wb = 'same';
                                                else {
                                                    // 0.13.16：字节不同不等于内容不同——ST 导入/保存世界书会重排 JSON（键序/格式），
                                                    //   与云端原始字节恒不同 → 会假报"本地新"。下载云端世界书，比【语义】（键序无关）。
                                                    //   ★0.13.38：读的就是**这一维命中的那条路径**（主卡/非主卡两种），不再写死 sync/<名>/world.json
                                                    try {
                                                        const __cw = await Gitee.getText(wfPath);
                                                        const __a = jsonStableString(JSON.parse(String(wc)));
                                                        const __b = jsonStableString(JSON.parse(String(__cw.content)));
                                                        det.wb = (__a === __b) ? 'same' : 'local';
                                                    } catch { det.wb = 'local'; }
                                                }
                                            } else if (wRead.status === 'missing') {
                                                det.wb = 'cloud'; det.wbWhy = '本地缺';
                                            } else {
                                                det.wb = 'broken'; det.wbWhy = '读本地失败';
                                            }
                                        }
                                    }
                                } catch { }
                                try {
                                    const av = (ch && ch.avatar) || lAvatar || '';
                                    let chatState = ''; let chatWhy = '';
                                    // ★0.13.38（§21.1-5/6）：聊天这一维先查"云端这套聊天完不完整"：
                                    //   缺 chat-list / 某条缺 manifest / 段数与清单不符 / 没登记进 chat-list —— 一律 broken；
                                    //   自洽时才走原来的（各段 sha 串）对比。缺了就"整条不出现"或报"聊天:一致"，都是骗人。
                                    const chatStems = Array.from(e.chatStems || []);
                                    if (chatStems.length) {
                                        if (!e.hasChatList) { chatState = 'broken'; chatWhy = '清单缺（chat-list）'; }
                                        else if (e.chatList === null) {
                                            try { const __cl = await Gitee.getText('sync/' + name + '/chat-list.json'); e.chatList = (__cl && __cl.content) ? (JSON.parse(__cl.content) || {}) : {}; }
                                            catch { e.chatList = undefined; }
                                            if (e.chatList === undefined) { chatState = 'broken'; chatWhy = '清单读不到'; }
                                        }
                                        // ★清单格式是 { files: [...] }（upsertCloudChatList 原话）——按 chats 读会假报"未登记"（0.13.38 踩过）
                                        const __listedArr = (e.chatList && Array.isArray(e.chatList.files)) ? e.chatList.files : ((e.chatList && Array.isArray(e.chatList.chats)) ? e.chatList.chats : null);
                                        const __listed = new Set((__listedArr || []).map((x) => __csChatStemOf(typeof x === 'string' ? x : (x && (x.file || x.name)) || '')));
                                        for (const stem of (chatState ? [] : chatStems)) {
                                            // ★权威清单优先判定：只要清单存在，就按清单实际引用的每个段与头文件核实存在性（忽略未引用的孤立残件）；
                                            //   无清单时若只有分段没有整文件 ⇒ 判清单缺；有整文件 ⇒ 正常旧格式。
                                            const __segN = e.chatSeg[stem] || 0;
                                            let man = null;
                                            if (e.chatMan[stem]) {
                                                const mc = await Gitee.getText(e.chatManPath[stem]).catch((err) => { recordDiag('panel.chatManifestCheck', '核对聊天清单失败', err); return null; });
                                                if (!mc || !mc.content) { chatState = 'broken'; chatWhy = '清单读不到'; break; }
                                                try { man = JSON.parse(mc.content); } catch { man = null; }
                                                if (man && man.deleting === true) {
                                                    chatState = 'broken'; chatWhy = '待续删（上次删除中断）'; break;
                                                }
                                                if (!man || !Number.isInteger(man.v) || man.v < 1 || man.v > 3 || !Array.isArray(man.parts) || !man.parts.length) {
                                                    chatState = 'broken'; chatWhy = '清单损坏'; break;
                                                }
                                                const missingPart = man.parts.some((pt) => !pt || !pt.file || !(e.chatFilePaths && e.chatFilePaths.has(pt.file)));
                                                if (missingPart) { chatState = 'broken'; chatWhy = '缺分段'; break; }
                                                if (man.v >= 2) {
                                                    const metaPath = 'sync/' + name + '/chats/' + String(man.metaFile || '');
                                                    if (!man.metaFile || !(e.chatFilePaths && e.chatFilePaths.has(metaPath)) || (man.v === 3 && !/^[a-f0-9]{40}$/i.test(man.metaSha || ''))) {
                                                        chatState = 'broken'; chatWhy = '缺聊天头'; break;
                                                    }
                                                }
                                            } else if (__segN > 0 && !e.chatWhole[stem]) {
                                                chatState = 'broken'; chatWhy = '清单缺'; break;
                                            } else if (!e.chatWhole[stem]) {
                                                chatState = 'broken'; chatWhy = '文件缺'; break;
                                            }
                                            const __listedOk = !!__listedArr;   // ★0.13.38：清单在但没有 files 数组 = 坏清单，同样不完整
                                            if (!__listedOk || !__listed.has(stem)) { chatState = 'broken'; chatWhy = '未登记（chat-list）'; break; }
                                            const chatName = stem;
                                        if (!man) {   // ★0.13.45-badge：整文件聊天（<200 楼，没段级清单）——零云请求方向判定（没记忆时与改前逐字同）
                                            // ★0.13.46：这一档允许"锚点缺 + 有 lastCloudSha"的指纹回退（真·整文件 ⇒ 记忆里的 sha 就是内容 sha）
                                            if (chatState !== 'broken' && await __chatLocalNewByMemory(name, av, stem, e.chatPath && e.chatPath[stem], true)) { chatState = 'local'; break; }
                                            continue;
                                        }
                                        let chatText = '';
                                        try { chatText = await getChatContent(chatName, name, av); } catch { continue; }
                                        const lines = String(chatText).split(NL).filter((l) => l.trim());
                                        const msgLines = [];
                                        lines.forEach((l, idx) => {
                                            if (idx === 0) { try { const o = JSON.parse(l); if (o && typeof o === 'object' && !('mes' in o)) return; } catch { } }
                                            msgLines.push(l);
                                        });
                                        if (msgLines.length < SEG_MIN_MSGS) {   // ★0.13.45-badge：短聊天（没分段）同样补"本地新"判定（与上面整文件那条同源；无记忆=不猜）
                                            // ★0.13.46：这里不传 allowSha —— 云端这一档是分段聊天（man 非空），lastCloudSha 记的是**清单 sha**，
                                            //   拿内容指纹去比会假报"本地新" ⇒ 只走原 mtime 路（cpath 在这档本来也拿不到，双保险）。
                                            if (chatState !== 'broken' && await __chatLocalNewByMemory(name, av, stem, e.chatPath && e.chatPath[stem], false)) { chatState = 'local'; break; }
                                            continue;
                                        }
                                        const segs = splitChatSegmentsBySize(msgLines, SEG_TARGET_BYTES);
                                        const localJoin = (await Promise.all(segs.map((sg) => sha1Text(sg.join(NL))))).join('|');
                                        const cloudJoin = (man.parts || []).map((pp) => pp.sha).join('|');
                                        if (localJoin !== cloudJoin) { chatState = 'local'; break; }
                                        chatState = chatState || 'same';
                                    }
                                    }   // ★0.13.38：闭 if (chatStems.length)
                                    if (chatState) { det.chat = chatState; if (chatWhy) det.chatWhy = chatWhy; }
                                } catch { }
                                const parts2 = [];
                                // ★0.13.38：三维各自的"完整"都先过一遍（broken 优先于本地新——缺清单是更该先修的那档）
                                const __dimTxt = (v, why, label) => v === 'same' ? (label + ':一致') : (v === 'broken' ? (label + ':云端不完整（' + (why || '缺清单') + '）') : (label + ':本地新'));
                                if (det.card) parts2.push(__dimTxt(det.card, det.cardWhy, '卡'));
                                if (det.wb) parts2.push(__dimTxt(det.wb, det.wbWhy, '世界书'));
                                if (det.chat) parts2.push(__dimTxt(det.chat, det.chatWhy, '聊天'));
                                const __anyBroken = (det.card === 'broken' || det.wb === 'broken' || det.chat === 'broken');
                                const dir2 = __anyBroken ? 'broken' : ((det.card === 'local' || det.wb === 'local' || det.chat === 'local') ? 'local' : '');
                                const sp2 = row.querySelector('.cs-where-diff');
                                if (sp2) {
                                    sp2.textContent = dir2 ? DIFF_LABEL[dir2] : '';
                                    sp2.title = parts2.join('；');
                                    if (dir2) { const wb3 = sp2.closest('.cs-cln-where'); if (wb3) for (const n3 of [...wb3.childNodes]) if (n3.nodeType === 3) n3.textContent = ''; }
                                }
                            } catch { }
                        }
                    };
                    await Promise.all(Array.from({ length: 2 }, worker2));
                    hideBusy();
                    if (window.__applyCfgFilter) window.__applyCfgFilter();
                } catch { hideBusy(); }
            })();
            __applyRowFilter('cs_roles_list', window.__rowFilter_cs_roles_list || '全部');
        };
        $('cs_refresh_local')?.addEventListener('click', () => window.__renderRoleMultiList('local'));
        $('cs_refresh_cloud2')?.addEventListener('click', () => window.__renderRoleMultiList('cloud'));
        $('cs_roles_selall')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_role_sel"]').forEach((c) => { if (c.closest('label') && c.closest('label').style.display === 'none') return; c.checked = true; }));
        $('cs_roles_clr')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_role_sel"]').forEach((c) => { c.checked = false; }));
        $('cs_push_sel')?.addEventListener('click', async () => {
            const sel = [...document.querySelectorAll('input[name="cs_role_sel"]:checked')].map((c) => c.value);
            // 0.12.133 去重: 结果汇总由 pushSelectedCharacters 内部统一给(函数可能被多处调用), 按钮层不再重复弹
            try { await pushSelectedCharacters(sel); try { window.__renderRoleMultiList(window.__csListMode); } catch { } }
            catch (e) { toastr.error('❌ 上传选中角色失败：' + (e.message || e)); }
        });
        $('cs_pull_sel')?.addEventListener('click', async () => {
            const sel = [...document.querySelectorAll('input[name="cs_role_sel"]:checked')].map((c) => c.value);
            // 0.12.133 去重同上(importSelectedCharacters 内部统一汇总)；选中入口显式开启逐书覆盖确认
            try { await importSelectedCharacters(sel, { worldConflict: 'prompt' }); try { window.__renderRoleMultiList(window.__csListMode); } catch { } }
            catch (e) { toastr.error('❌ 导入选中角色失败：' + (e.message || e)); }
        });
        // 拖拽划选：按住左键拖动，经过的 checkbox 切换（首次经过=勾选；再次经过同一项=取消）。同一项一次拖动只toggle一次。
        // ⚠️ 绑定幂等: TT 手机端切换界面会【销毁重建】扩展面板 DOM, 重建出的按钮无事件。
        //    以 cs_cfg_restore 为哨兵——它带 csWired 标记说明本轮 DOM 已绑定; 否则(含外部重建后)完整重绑。
        const __sentinel = $('cs_cfg_tab_conn');
        if (__sentinel && __sentinel.dataset.csWired) return;
        // 关键：区分「单击」与「拖拽」——位移 <4px 视为单击，完全交给 <label> 原生勾选（一次点击一次切换，绝无双翻）；
        // 位移 ≥4px 视为拖拽，程序化翻转经过项，并在 mouseup 后阻止原生 label click 对已翻转项二次翻转。
        (function bindDragSelect() {
            const list = $('cs_roles_list');
            if (!list || list.getAttribute('data-dragbound')) return;
            list.setAttribute('data-dragbound', '1');
            let dragging = false, dragMoved = false, startX = 0, startY = 0;
            const toggled = new Set(); // 本次拖拽中已翻转的 checkbox
            list.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return;
                dragging = true; dragMoved = false;
                startX = e.clientX; startY = e.clientY;
                toggled.clear();
            });
            list.addEventListener('mousemove', (e) => {
                if (!dragging) return;
                if (!dragMoved) {
                    // 未超过阈值 = 仍在「单击」阶段，不翻转，避免微小晃动引起双触发
                    if (Math.abs(e.clientX - startX) < 4 && Math.abs(e.clientY - startY) < 4) return;
                    dragMoved = true;
                }
                const el = document.elementFromPoint(e.clientX, e.clientY);
                const label = el && el.closest('.cs-role-item');
                if (label) {
                    const cb = label.querySelector('input[type="checkbox"]');
                    if (cb && !toggled.has(cb)) {
                        toggled.add(cb);
                        cb.checked = !cb.checked; // 首次经过=勾选；拖动到已勾=取消
                    }
                }
            });
            window.addEventListener('mouseup', () => {
                const wasDrag = dragging && dragMoved;
                dragging = false;
                if (!wasDrag) { toggled.clear(); return; } // 单击：交给原生 label click，不再干预
                // 是拖拽：mouseup 后原生 label click 会对刚翻转过的项再翻一次 → 拦截本次 click
                document.addEventListener('click', function oneShot(ev) {
                    const cb2 = ev.target.closest && ev.target.closest('label') ? ev.target.closest('label').querySelector('input[type="checkbox"]') : null;
                    if (cb2 && toggled.has(cb2)) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        toggled.delete(cb2); // 该次已拦，移除避免误拦后续
                    }
                    if (!toggled.size) document.removeEventListener('click', oneShot, true);
                }, true);
            });
        })();
        // 0.15.2：不再在启动时主动扫描全部角色卡（避免一开 TT 就后台触发大量 /api/characters/export 与云端请求）；
        // 角色多选列表由下方 card:roles（展开「其它聊天 / 角色」卡片）按需懒加载。
        // 平台选择(Gitee/GitHub/GitLab/自建CF)即时生效并保存
        $('cs_platform')?.addEventListener('change', () => {
            const v = String($('cs_platform').value || '').trim();
            const wasCF = csIsCF();
            if (wasCF || v === 'cf') {
                cloudRevision++;
                $('cs_testresult').textContent = '';
                CFBackend.resetCapabilities();
            }
            if (v === 'cf') { settings.backend = 'cf'; settings.server = ''; }
            else { settings.backend = ''; settings.server = v; }
            try { __csSyncBackendRows(); } catch { }
            // 切平台 = 换后端 ⇒ 清缓存 + 清"云端 sha 记忆"（硬坑③：不清就会拿上一个后端的 sha 当"我上次传的"）
            if (wasCF !== (v === 'cf')) { try { csClearCaches(); csSwitchBackendReset(); } catch { } }
            saveSettingsDebounced();
        });

        // M2-CF-UI：CF 档的界面逻辑（显隐 / 👁 / 说明折叠 / 帮助 / 连接自检）
        function __csSyncBackendRows() {
            const sel = document.getElementById('cs_platform');
            const isCF = sel ? String(sel.value || '') === 'cf' : csIsCF();
            const rr = document.getElementById('cs_repo_row');
            const tr = document.getElementById('cs_token_row');
            const ts = document.getElementById('cs_sep_before_token');
            const cr = document.getElementById('cs_cf_row');
            const gbr = document.getElementById('cs_gh_batch_row');
            const isGH = !isCF && (sel ? String(sel.value || '').includes('github') : Gitee.isGithub());
            if (rr) rr.style.display = isCF ? 'none' : '';
            if (tr) tr.style.display = isCF ? 'none' : '';
            if (ts) ts.style.display = isCF ? 'none' : '';
            if (cr) cr.style.display = isCF ? '' : 'none';
            if (isCF) renderCloudStatus();
            if (gbr) gbr.style.display = isGH ? '' : 'none';
        }
        window.__csSyncBackendRows = __csSyncBackendRows;
        // CF 档：👁 看/藏访问码
        $('cs_cf_key_eye')?.addEventListener('click', () => {
            const inp = document.getElementById('cs_cf_key');
            const eye = document.getElementById('cs_cf_key_eye');
            if (!inp || !eye) return;
            const show = inp.type !== 'text';
            inp.type = show ? 'text' : 'password';
            eye.textContent = show ? '🙈' : '👁';
            eye.title = show ? '点击隐藏访问码' : '点击查看访问码';
        });
        // 0.13.33/0.13.34（作者 2026-10-10 / 2026-10-11）：
        //   ① 「后端地址」框里贴/敲含 ywp1: 的整段 ⇒ 自动拆成地址 + 访问码（0.13.33）
        //   ② 「配置串」专用小框（0.13.34，就在两栏上面）：贴进去 ⇒ 自动填好下面两栏，
        //      实现作者那句"直接给出这个框 然后直接复制进去 就会变成下面两个同时好了的样子"
        //   ★作者明确删过「📋 粘贴配置串一键填」按钮，这里**不加按钮**：只认"往框里贴/敲"这个动作。
        //   解析用现成的 csCfgDecode（不新写一套解析）；解析失败给一句人话，不刷屏、不乱填。
        (function __csBindCfgSplit() {
            const urlInp = document.getElementById('cs_cf_url');
            const cfgInp = document.getElementById('cs_cf_cfg');
            const keyInp = document.getElementById('cs_cf_key');
            if ((!urlInp && !cfgInp) || (!urlInp && !keyInp)) return;
            if (cfgInp && cfgInp.dataset.csCfgSplitBound) return;
            if (cfgInp) cfgInp.dataset.csCfgSplitBound = '1';
            const hint = (t) => { const o = document.getElementById('cs_testresult'); if (o) o.textContent = t; };
            /** 把"一整段"（可能带着「配置串：」前缀）拆好填进两个栏；成功 true。
             *  fromDedicatedBox=true 时（配置串框），连 ywp1: 都没有的串也要给一句人话。 */
            const fillFrom = (text, fromDedicatedBox) => {
                const raw = String(text == null ? '' : text).trim();
                // 容错：整行复制时可能把脚本那行的前缀一起带上（"配置串：ywp1:…"）⇒ 从 ywp1: 处起算
                const at = raw.indexOf('ywp1:');
                if (at < 0) {
                    if (fromDedicatedBox) hint('这不像配置串：应该是 ywp1: 开头的一整行（部署脚本最后打印的那行）');
                    return false;
                }
                let cfg = null;
                try { cfg = csCfgDecode(raw.slice(at)); }
                catch (err) { hint(String((err && err.message) || err)); return false; }
                if (urlInp) urlInp.value = cfg.u;
                if (keyInp) keyInp.value = cfg.k;
                __csCfNameFromCfg = String(cfg.n || '');
                cloudEdited();
                hint('✅ 已自动填写地址和访问码');
                return true;
            };
            // ① 地址框：只认"含 ywp1: 的整段"，普通地址（手输/粘贴）绝不插手
            if (urlInp) {
                urlInp.addEventListener('paste', (e) => {
                    const t = (e.clipboardData && e.clipboardData.getData && e.clipboardData.getData('text')) || '';
                    if (t.indexOf('ywp1:') < 0) return;   // 普通粘贴（地址之类）：照旧
                    e.preventDefault();                    // 别把整段配置串原样留在地址框里
                    fillFrom(t, false);
                });
                // 兜底：别的途径进来的一整行（右键菜单粘贴 / 拖进来 / 手敲）
                urlInp.addEventListener('input', () => { if (String(urlInp.value || '').indexOf('ywp1:') >= 0) fillFrom(urlInp.value, false); });
            }
            // ② 配置串专用小框：贴进去 ⇒ 填好下面两栏，然后把小框清干净（成功时）
            if (cfgInp) {
                cfgInp.addEventListener('paste', (e) => {
                    const t = (e.clipboardData && e.clipboardData.getData && e.clipboardData.getData('text')) || '';
                    e.preventDefault();                    // 别让整段留在小框里（成功与否都靠下面两栏说话）
                    if (fillFrom(t, true)) cfgInp.value = '';
                });
                // ★0.13.36-②（§20 观察 1）：手敲分支原来只认"含 ywp1:"的串 —— 用户把一长串垃圾整段插/敲进来时一声不吭
                //   （paste 分支有护栏会给一句人话）⇒ 口径统一：看起来是"一次性塞进来的一长串"（含换行 / 单次新增 ≥8 字符 /
                //   已累积 ≥40 字符）且不含 ywp1: ⇒ 给与 paste 分支**同一句**人话；逐字符敲正常短输入不打扰（3~5 个字符那种）。
                let __cfgPrevLen = 0;
                cfgInp.addEventListener('input', () => {
                    const v = String(cfgInp.value || '');
                    if (v.indexOf('ywp1:') >= 0) { __cfgPrevLen = v.length; if (fillFrom(v, true)) { cfgInp.value = ''; __cfgPrevLen = 0; } return; }
                    const added = v.length - __cfgPrevLen;
                    __cfgPrevLen = v.length;
                    const looksBulk = added >= 8 || /[\r\n]/.test(v) || v.length >= 40;
                    if (looksBulk && v.trim()) hint('这不像配置串：应该是 ywp1: 开头的一整行（部署脚本最后打印的那行）');
                });
            }
        })();
        // 0.13.31 说明折叠：自管显隐（不走 <details>——手风琴会把外层「酒馆配置」卡一起关了；
        //   也不靠默认行为：ST 全局"点外面收抽屉"看的是 mousedown，mousedown / click 都要拦住）。
        const tellBtn = $('cs_pack_fold'), tellBody = $('cs_pack_foldbody');
        if (tellBtn && tellBody && !tellBtn.dataset.csTellBound) {
            tellBtn.dataset.csTellBound = '1';
            const setTell = (open) => {
                tellBody.style.display = open ? '' : 'none';
                tellBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
            };
            const stopTell = (e) => { try { e.preventDefault(); e.stopPropagation(); } catch { } };
            const stopTellTouch = (e) => { try { e.stopPropagation(); } catch { } };   // 触屏只拦冒泡：preventDefault(touchstart) 会把随后的 click 一起掐掉、手机就点不开了
            tellBtn.addEventListener('mousedown', stopTell);
            tellBtn.addEventListener('touchstart', stopTellTouch, { passive: false });
            tellBtn.addEventListener('click', (e) => { stopTell(e); setTell(tellBody.style.display === 'none'); });
        }
        $('cs_cf_help')?.addEventListener('click', () => __csCfGuide());
        function __csCfGuide() {
            try { if (window.__csCfGuideOpen) return; } catch { }
            const m = __csOpenMask(() => { try { window.__csCfGuideOpen = false; } catch { } __csUnlockBgScroll(); });
            m.id = 'cs_cf_guide_modal';
            m.innerHTML = `<div style="position:relative;width:min(620px,94vw);max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);display:flex;flex-direction:column;background:var(--SmartThemeBlurTintColor,#1b1b1b);border:1px solid var(--SmartThemeBorderColor,#333);border-radius:12px;padding:14px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.5)">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--SmartThemeBorderColor,#333)">
                    <b style="font-size:.95em">❓ 自建 Cloudflare 后端怎么弄</b>
                    <button id="__cfg_close" style="padding:3px 14px;border-radius:8px;border:1px solid var(--SmartThemeBorderColor,#555);background:rgba(255,255,255,0.05);color:var(--SmartThemeBodyColor,#eee);cursor:pointer;font-size:.9em">✕ 关闭</button>
                </div>
                <div style="flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;font-size:.86em;line-height:1.7">
                    <div style="border:1px solid var(--SmartThemeBorderColor,#333);border-radius:10px;padding:8px 10px">
                        ① 复制上面那行适合你的命令（电脑选「Windows（CMD）」那条、手机选另一条），粘进去跑；<br>
                        ② 它会带你注册、拿令牌、自动部署，最后把地址和访问码（连成一行的配置串）打给你；<br>
                        ③ 把那一整行配置串贴进下面的「配置串」框——会自动填好地址和访问码，再点「连接」。
                    </div>
                </div>
            </div>`;
            __csLockBgScroll();
            window.__csCfGuideOpen = true;
            m.addEventListener('click', (ev) => { ev.stopPropagation(); });
            document.getElementById('__cfg_close').addEventListener('click', () => { try { window.__csCfGuideOpen = false; } catch { } __csCloseMask(m); __csUnlockBgScroll(); });
        }
        let checkingCloud = false, cloudRevision = 0;
        function cloudForm() {
            return [String($('cs_cf_url')?.value || '').trim().replace(/\/+$/, ''), String($('cs_cf_key')?.value || '').trim()];
        }
        function renderCloudStatus(title, note, tone = '#8797ab') {
            const box = $('cs_cf_status');
            if (!box) return;
            if (!title) {
                const [url, key] = cloudForm();
                const caps = url && key && url === __csCfRoot() && key === settings.cfKey ? CFBackend.capabilities : {};
                const v = caps.version ? ' · ' + caps.version : '';
                if (caps.createOnly && caps.atomicDelete) {
                    title = '云端保护已就绪' + v;
                    note = '支持安全上传和删除。如果刚更新过，请手动重试之前的操作。';
                    tone = '#46b995';
                } else if (caps.version && (!caps.createOnly || !caps.atomicDelete)) {
                    title = '请更新 Cloudflare 同步服务' + v;
                    note = (caps.createOnly ? '可以上传。为避免误删，部分删除操作会暂停。' : '为避免覆盖已有内容，新文件上传会暂停。') + ' 请按下方说明更新原站点，建议使用 1.0.3 或更高版本。';
                    tone = '#da993e';
                } else {
                    title = 'Cloudflare 同步服务';
                    note = !url || !key ? '填好地址和访问码，点「连接」就会自动检查云端版本。' : '尚未确认全部保护功能。请点「重新检测」，先不用重新部署。';
                }
            }
            box.style.borderInlineStartColor = tone;
            $('cs_cf_title').textContent = title;
            $('cs_cf_note').textContent = note;
        }
        function cloudEdited() {
            cloudRevision++;
            if ($('cs_testresult')) $('cs_testresult').textContent = '';
            renderCloudStatus();
        }
        for (const id of ['cs_cf_url','cs_cf_key']) $(id)?.addEventListener('input', cloudEdited);
        CFBackend.onCapabilities = () => { if (csIsCF() && !checkingCloud) renderCloudStatus(); };
        $('cs_cf_check')?.addEventListener('click', () => __csCfConnect(true));
        renderCloudStatus();
        async function __csCfConnect(recheck = false) {
            if (checkingCloud || $('cs_platform')?.value !== 'cf') return;
            const [root, key] = cloudForm();
            const revision = cloudRevision;
            const savedRoot = __csCfRoot(), savedKey = settings.cfKey;
            const changed = !csIsCF() || savedRoot !== root || savedKey !== key;
            const current = () => revision === cloudRevision && $('cs_platform')?.value === 'cf' && cloudForm()[0] === root && cloudForm()[1] === key
                && savedRoot === __csCfRoot() && savedKey === settings.cfKey;
            const out = $('cs_testresult');
            const buttons = [$('cs_test'), $('cs_cf_check')].filter(Boolean);
            checkingCloud = true;
            buttons.forEach(b => b.disabled = true);
            out.textContent = '';
            renderCloudStatus('正在检查云端…', '只读取服务信息，不会上传或删除文件。');
            let advice = '请检查网络和云端固定地址，稍后重新检测。';
            try {
                if (!root || !key) { advice = '请先填写云端地址和访问码，再点「连接」。'; return; }
                if (recheck && changed) { advice = '连接信息有变化，请先点下方「连接」确认新地址和访问码。'; return; }
                let url;
                try { url = new URL(root); } catch {}
                if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
                    advice = '请填写以 https:// 或 http:// 开头的云端地址，不要附带访问码或其他参数。'; return;
                }
                if (!changed) CFBackend.resetCapabilities();
                const read = (path, auth) => fetch(root + path, {
                    headers: auth ? { 'X-YWP-KEY': key } : {}, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000),
                });
                const probe = await read('/', false);
                const alive = probe.ok && await probe.json().catch(() => null);
                if (!alive?.ok || alive.service !== 'ywp-sync-cf') {
                    advice = '没有找到一键云同步服务。请核对原站点的固定地址，刚部署完可稍等再试。'; return;
                }
                if (!current()) return;
                const r = await read('/api-test', true);
                if (!r.ok) {
                    advice = [401,403].includes(r.status) ? '访问验证未通过。请核对原站点和完整访问码，别把访问码发给别人。'
                        : '云端暂时无法完成检查（' + r.status + '）。请稍后重试。';
                    return;
                }
                const j = await r.json().catch(() => null);
                if (j?.ok !== true || j.service !== 'ywp-sync-cf') {
                    advice = '云端返回的信息不完整。请核对地址，再重新检测。'; return;
                }
                if (!current()) return;
                let summary = '已连接 Cloudflare';
                if (Number.isSafeInteger(j.files) && Number.isSafeInteger(j.bytes)) summary += ' · 云端共 ' + j.files + ' 个文件（' + __fmtBytes(j.bytes) + '）';
                // 用独立只读实例盘点，连接验证期间不改变其他同步任务的目标。
                if (!recheck) {
                    const reader = createCFBackend({ settings: { cfKey: key }, getCfRoot: () => root, encPath: p => p.split('/').map(encodeURIComponent).join('/') });
                    const dirs = ['sync','config-sync/connections/openai','config-sync/themes','config-sync/regex','config-sync/user/personas'];
                    const labels = ['角色','预设','主题','全局正则','人设'];
                    for (const [i,dir] of dirs.entries()) {
                        if (!current()) return;
                        let n = '暂时无法读取';
                        try { n = (await reader.listEntries(dir)).filter(x => x.type === (i ? 'file' : 'dir')).length; } catch {}
                        summary += '\n' + labels[i] + ' · ' + n;
                    }
                }
                if (!current()) return;
                if (!recheck) {
                    settings.backend = 'cf';
                    settings.cfUrl = root;
                    settings.cfKey = key;
                    settings.cfName = String(__csCfNameFromCfg || (savedRoot === root && settings.cfName) || url.host).trim().slice(0,64) || url.host;
                    settings.lastConnectAt = Date.now();
                    saveSettingsDebounced();
                    __csUpsertSlot('cf:' + root, settings.cfName, key);
                    if (changed) { try { csClearCaches(); csSwitchBackendReset(); } catch {} }
                    __refreshCurRepoLine();
                }
                CFBackend.resetCapabilities();
                CFBackend.captureCapabilities(r, j, root);
                renderCloudStatus();
                if (!CFBackend.capabilities.version && (!CFBackend.supportsCreateOnly() || !CFBackend.supportsAtomicDelete())) {
                    renderCloudStatus('已连接，暂时无法确认保护功能', '请核对原站点的固定地址。如果重新检测仍无结果，请让搭建者检查云端版本。先不用重新部署。', '#da993e');
                }
                out.textContent = summary;
                advice = '';
                const ready = CFBackend.supportsCreateOnly() && CFBackend.supportsAtomicDelete();
                if (ready) toastr.success(recheck ? '检测通过，可以手动重试之前的操作。' : '已连接 Cloudflare，云端保护已就绪。');
                else toastr.warning(CFBackend.capabilities.version ? '云端服务需要更新，请在「连接配置」查看步骤。' : '保护功能尚未确认，请查看「连接配置」。');
            } catch { /* 不展示访问码、服务器原文或请求地址 */ }
            finally {
                checkingCloud = false;
                buttons.forEach(b => b.disabled = false);
                if (advice && current()) {
                    renderCloudStatus('暂未完成检测', advice, '#da993e');
                    out.textContent = advice;
                }
                else if (advice) renderCloudStatus();
            }
        }
        window.__csCfConnect = __csCfConnect;

        // 0.12.48 令牌👁显示/隐藏(用户反馈: 常有人复制错口令看不出问题)
        $('cs_token_eye')?.addEventListener('click', () => {
            const inp = document.getElementById('cs_token');
            const eye = document.getElementById('cs_token_eye');
            if (!inp || !eye) return;
            const show = inp.type !== 'text';
            inp.type = show ? 'text' : 'password';
            eye.textContent = show ? '🙈' : '👁';
            eye.title = show ? '点击隐藏令牌' : '点击查看令牌';
        });
        // 0.12.49 复制令牌 + 查看访问令牌获取方法
        $('cs_token_copy')?.addEventListener('click', async () => {
            const v = (document.getElementById('cs_token') || {}).value || '';
            if (!v) { toastr.warning('令牌是空的——先粘贴/填写令牌再复制'); return; }
            try { await navigator.clipboard.writeText(v); toastr.success('✅ 令牌已复制；粘贴时注意别多/少空格'); }
            catch (e) {
                const ta = document.createElement('textarea');
                ta.value = v; document.body.appendChild(ta); ta.select();
                try { document.execCommand('copy'); toastr.success('✅ 令牌已复制'); } catch (e2) { toastr.error('复制失败，请手动选中复制'); }
                ta.remove();
            }
        });
        // 0.13.32：一键部署两行命令块 —— 点哪行就复制哪行（与令牌复制同一套：clipboard + execCommand 兜底，手机也能用；
        //   复制源是常量、不是屏幕上的字 —— 就算界面被改字也复制不错）
        const __csBindCopyCmd = (btnId, text, tipOk) => $(btnId)?.addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(text); toastr.success(tipOk); }
            catch (e) {
                const ta = document.createElement('textarea');
                ta.value = text; document.body.appendChild(ta); ta.select();
                try { document.execCommand('copy'); toastr.success('✅ 已复制'); } catch (e2) { toastr.error('复制失败，请手动选中复制'); }
                ta.remove();
            }
        });
        __csBindCopyCmd('cs_cf_cmd_win', CS_CF_DEPLOY_CMD_WIN, '✅ 已复制 Windows 命令：粘进 CMD 窗口按回车');
        __csBindCopyCmd('cs_cf_cmd_sh', CS_CF_DEPLOY_CMD_SH, '✅ 已复制手机/Linux 命令：粘进 Termux（或 Linux/macOS 命令行）按回车');
        // 0.13.32：访问码「点击即复制」（与令牌/命令同一套；框里空的时候给人话、不复制空、不报错）
        $('cs_cf_key_copy')?.addEventListener('click', async () => {
            const v = String((document.getElementById('cs_cf_key') || {}).value || '');
            if (!v.trim()) { toastr.warning('先填访问码，再点复制'); return; }
            try { await navigator.clipboard.writeText(v); toastr.success('✅ 访问码已复制'); }
            catch (e) {
                const ta = document.createElement('textarea');
                ta.value = v; document.body.appendChild(ta); ta.select();
                try { document.execCommand('copy'); toastr.success('✅ 访问码已复制'); } catch (e2) { toastr.error('复制失败，请手动选中复制'); }
                ta.remove();
            }
        });
        $('cs_token_help')?.addEventListener('click', () => __csTokenGuide());
        window.__csTokenGuide = function () {
            try { if (window.__csTokenGuideOpen) return; } catch { }
            const m = __csOpenMask(() => { try { window.__csTokenGuideOpen = false; } catch { } __csUnlockBgScroll(); });
            m.id = 'cs_token_guide_modal';
            // 平台按 settings.server 高亮当前（server 存 gitee/github/gitlab，未选默认 Gitee；仅输出「（当前）」，布尔不外露）
            const cur = String(settings.server || '').toLowerCase();
            const curKey = cur.includes('gitlab') ? 'gitlab' : cur.includes('github') ? 'github' : cur.includes('gitee') ? 'gitee' : '';
            const row = (name, url, steps) => {
                const key = url.includes('gitlab.com') ? 'gitlab' : url.includes('github.com') ? 'github' : 'gitee';
                const isCur = curKey ? curKey === key : key === 'gitee';
                return `<div style="border:1px solid var(--SmartThemeBorderColor,#333);border-radius:10px;padding:8px 10px;margin-bottom:8px">
                    <b>${name}</b>${isCur ? ' <small>（当前）</small>' : ''}：${steps}<br>
                    <a href="${url}" target="_blank" rel="noopener" style="color:var(--SmartThemeQuoteColor,#f0a35e)">👉 打开创建口令页面</a></div>`;
            };
            m.innerHTML = `<div style="position:relative;width:min(620px,94vw);max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);display:flex;flex-direction:column;background:var(--SmartThemeBlurTintColor,#1b1b1b);border:1px solid var(--SmartThemeBorderColor,#333);border-radius:12px;padding:14px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.5)">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--SmartThemeBorderColor,#333)">
                    <b style="font-size:.95em">❓ 获取私人令牌（口令）</b>
                    <button id="__tg_close" style="padding:3px 14px;border-radius:8px;border:1px solid var(--SmartThemeBorderColor,#555);background:rgba(255,255,255,0.05);color:var(--SmartThemeBodyColor,#eee);cursor:pointer;font-size:.9em">✕ 关闭</button>
                </div>
                <div style="flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;font-size:.86em;line-height:1.7">
                    <p style="opacity:.9">口令是你在平台账号里创建的一串密钥，插件用它读写你的云端仓库。<b>插件无法替你创建</b>——必须在平台网站登录后自己点一次生成。跟着下面做（三选一，和顶上「云平台」选的一致）：</p>
                    ${row('GitHub', 'https://github.com/settings/tokens/new', '<br>进页面后选 <b>Generate new token (classic)</b>：勾选 <b>repo</b> 权限，有效期选 <b>No expiration</b>，生成后复制（只显示一次）。<small>（别选 Fine-grained——还需逐个仓库授权，容易漏）</small>')}
                    ${row('Gitee（国内直连）', 'https://gitee.com/personal_access_tokens/new', '<br>右上头像 → 设置 → 私人令牌 → 生成新令牌：<b>全选权限</b>，有效期选<b>永久</b>，生成后立即复制（只显示一次）')}
                    ${row('GitLab', 'https://gitlab.com/-/user_settings/personal_access_tokens', '<br>Name 随意，Scopes 勾 <b>api</b>（或全选），有效期改到<b>最长（365天）</b>后重新生成，生成后复制（用完新口令后旧的作废）')}
                    <div style="border:1px dashed var(--SmartThemeBorderColor,#444);border-radius:8px;padding:8px 10px;opacity:.9">完成后把口令粘贴到上面「私人令牌」输入框 → 点「连接」验证 → 成功再点「保存配置」。</div>
                </div>
            </div>`;
            __csLockBgScroll();
            window.__csTokenGuideOpen = true;
            m.addEventListener('click', (ev) => { ev.stopPropagation(); });
            document.getElementById('__tg_close').addEventListener('click', () => { try { window.__csTokenGuideOpen = false; } catch { } __csCloseMask(m); __csUnlockBgScroll(); });
        };
        $('cs_save')?.addEventListener('click', async () => {
            // M2-CF：CF 档不解析仓库（resolveRepo/parseRepoInput 会去请求 <root>/user，CF 后端没有那个路由）
            if (String($('cs_platform')?.value || '') === 'cf') {
                const root = String($('cs_cf_url')?.value || '').trim().replace(/\/+$/, '');
                const key = String($('cs_cf_key')?.value || '').trim();
                if (!root) { toastr.error('请填后端地址：部署脚本打印的那一行里的 https://…pages.dev（去掉开头随机码的 https://项目名.pages.dev 是固定地址，示例 = ' + CS_CF_ADDR_FIXED_EXAMPLE + '）'); return; }
                if (!/^https?:\/\//i.test(root)) { toastr.error('后端地址要以 http:// 或 https:// 开头（整段复制部署脚本打印的那一行）'); return; }
                if (!key) { toastr.error('请填访问码（部署脚本给你的那串）'); return; }
                let host = ''; try { host = new URL(root).host; } catch { }
                settings.backend = 'cf'; settings.cfUrl = root; settings.cfKey = key;
                CFBackend.resetCapabilities();
                cloudEdited();
                settings.cfName = String(__csCfNameFromCfg || settings.cfName || host || '').slice(0, 64) || host;
                __csUpsertSlot('cf:' + root, settings.cfName, key);
                try { __csSyncBackendRows(); } catch { }
                __refreshCurRepoLine();
                saveSettingsDebounced();
                __refreshCurRepoLine();
                toastr.success('配置已保存（自建后端：' + (settings.cfName || host) + '）');
                return;
            }
            const repoInput = $('cs_repoinput').value.trim();
            const token = $('cs_token').value;
            settings.server = String($('cs_platform')?.value || '').trim();
            // 解析仓库；若只填了仓库名，用 token 自动推断用户名
            const { owner, repo } = await resolveRepo(token, repoInput);
            if (!repo) { toastr.error('请填写仓库地址或仓库名'); return; }
            settings.owner = owner;
            settings.repo = repo;
            settings.token = token;
            __refreshCurRepoLine();
            saveSettingsDebounced();
            __refreshCurRepoLine();
            __csUpsertSlot(settings.server || '', `${settings.owner}/${settings.repo}`, settings.token);
            __refreshCurRepoLine();
            toastr.success(owner ? `配置已保存（用户识别为：${owner}/${repo}）` : '配置已保存');
        });
        $('cs_test')?.addEventListener('click', async () => {
            // M2-CF：CF 档走独立自检（先分清"地址不对"与"码不对"，再盘点五目录；设计 §2.6）
            if (String($('cs_platform')?.value || '') === 'cf') { await __csCfConnect(); return; }
            const repoInput = $('cs_repoinput').value.trim();
            const token = $('cs_token').value;
            const out = $('cs_testresult');
            out.textContent = '测试中…';
            // 0.12.54 令牌类型识别 + 平台自动校正(根因: 把 GitHub 令牌填进 Gitee 平台 → 恒 401)
            const __csOrigServer = settings.server || '';
            try {
                const tokType = __csTokenType(token);
                // 0.12.57 平台以界面「云平台」下拉当前值为准(所见即所得)——不因 settings.server 残留旧值/槽位切换后的值而误报
                //   "你选了Gitee"(用户下拉明明GitHub)。下拉空(未配置)时才回退 __csBase() 推断(默认GitHub/老Gitee)。
                const __platSel = ($('cs_platform') && $('cs_platform').value) || '';
                let base = (__platSel || __csBase()).replace(/\/$/, '');
                let isGh = base.includes('github');
                let isGl = base.includes('gitlab.com');
                let platformNote = '';
                if (tokType === 'github' && !isGh) { settings.server = base = 'https://api.github.com'; isGh = true; isGl = false; platformNote = '⚠️ 令牌是 GitHub 的，但「云平台」当前是 Gitee——GitHub 令牌在 Gitee 上必然 401。已自动按 GitHub 连接。'; }
                else if (tokType === 'gitlab' && !isGl) { settings.server = base = 'https://gitlab.com/api/v4'; isGl = true; isGh = false; platformNote = '⚠️ 令牌是 GitLab 的，但「云平台」当前不是 GitLab——已自动按 GitLab 连接。'; }
                const { owner, repo } = await resolveRepo(token, repoInput);
                if (!owner) throw new Error('无法识别用户名（检查令牌）');
                if (!repo) throw new Error('请填写仓库地址或仓库名');
                const ah = isGl ? { 'PRIVATE-TOKEN': token } : ({ 'Authorization': (isGh ? 'Bearer ' : 'token ') + token, ...(isGh ? { 'Accept': 'application/vnd.github+json' } : {}) });
                const u = await fetch(`${base}/user${isGh ? '' : isGl ? '?private_token=' + encodeURIComponent(token) : '?access_token=' + encodeURIComponent(token)}`, { headers: ah });
                if (!u.ok) {
                    const platName = isGh ? 'GitHub' : isGl ? 'GitLab' : 'Gitee';
                    const tokName = isGh ? 'token' : '私人令牌';
                    // 0.12.53 诊断: 401 时把实际请求细节带上(旧版/脏字符/平台判定一次看清)
                    const e = new Error(`令牌没通过(HTTP ${u.status})——${tokName}可能没填、被重置、过期或复制漏了。去 ${platName} 重新生成一个, 再粘贴到这里保存；若另一台设备连同一个仓库正常，多半是两边${tokName}不一致(多/少字符或带空格)，整段删掉重贴一次`);
                    e.csDiag = { url: u.url || '', status: u.status, statusText: u.statusText || '', server: String(settings.server || ''), tokenLen: token.length, tokenHead: token.slice(0, 4), tokenTail: token.slice(-4), body: '' };
                    try { e.csDiag.body = (await u.text()).slice(0, 200); } catch { }
                    throw e;
                }
                const userData = await u.json();
                out.textContent = `✅ 连接成功：${userData.login || userData.username}（已识别为用户名）`
                    + (() => { try { const q = window.__csQuota; return (q && Number.isFinite(q.remaining)) ? `\n本小时云端额度：剩余 ${q.remaining} / ${q.limit}${q.reset ? '（约 ' + new Date(q.reset * 1000).toLocaleTimeString().slice(0, 5) + ' 恢复）' : ''}` : ''; } catch { return ''; } })();
                // 仓库可达性: Gitee/GitHub 用 contents 列举; GitLab 用 GET /projects/{proj} 探测
                const rr = isGl
                    ? await fetch(`${base}/projects/${encodeURIComponent(owner + '/' + repo)}`, { headers: ah })
                    : await fetch(`${base}/repos/${owner}/${repo}/contents`, { headers: ah });
                out.textContent += rr.ok ? `｜仓库 ${owner}/${repo} 可访问` : '｜⚠️ 仓库不存在或没权限，请先建私有仓库';
                if (rr.ok && isGl) { try { const pj = await rr.json(); settings.gitlabBranch = pj.default_branch || 'main'; saveSettingsDebounced(); } catch { } }
                if (rr.ok) {
                    settings.owner = owner; settings.repo = repo; settings.server = base; settings.token = token; settings.lastConnectAt = Date.now(); saveSettingsDebounced(); __refreshCurRepoLine();
                    // ↑ settings.server=base: 0.12.56 修——连接成功必须固化本次解析出的平台, 否则 owner 被写入后
                    //   __csBase() 的"owner 非空→老 Gitee"推断会把 GitHub 配置误判成 Gitee, 目录盘点全部 401
                    __csUpsertSlot(settings.server || '', `${settings.owner}/${settings.repo}`, settings.token); // 连接成功即入槽位(不必另点保存), 下次下拉一键切回
                    if (platformNote) { const _selp = document.getElementById('cs_platform'); if (_selp) _selp.value = base; out.textContent += '\n' + platformNote + ' 平台已自动切到 ' + (isGh ? 'GitHub' : 'GitLab') + ' 并保存，无需再改。'; }
                    // 目录盘点: 与"云端角色/云端预设/云端正则/云端人设"按钮用同一套读取方法, 直证各列表链路
                    const parts = ['角色(sync)', '预设(connections/openai)', '主题(themes)', '全局正则(regex)', '人设(personas)'];
                    const dirs = ['sync', 'config-sync/connections/openai', 'config-sync/themes', 'config-sync/regex', 'config-sync/user/personas'];
                    for (let i = 0; i < parts.length; i++) {
                        try {
                            const arr = await Gitee.listEntries(dirs[i]);
                            // sync 下是角色文件夹(dir), 其余目录下是配置文件(file) → 按类型计数
                            const n = Array.isArray(arr) ? arr.filter((x) => x.type === (dirs[i] === 'sync' ? 'dir' : 'file')).length : 0;
                            out.textContent += `\n${parts[i]}: ${n} 个${dirs[i] === 'sync' ? '角色' : '文件'}`;
                        } catch (e2) {
                            out.textContent += `\n${parts[i]}: ❌ ${(e2 && e2.message) || e2}`;
                        }
                    }
                }
            } catch (e) {
                if (settings.server !== __csOrigServer) settings.server = __csOrigServer; // 校正失败→还原平台, 避免留下半切换状态
                out.textContent = '❌ 连接失败：' + e.message;
                if (e && e.csDiag) {
                    const d = e.csDiag;
                    console.log('[chat-sync 连接诊断]', d);
                    out.textContent += (() => { try { const q = window.__csQuota; return (q && Number.isFinite(q.remaining)) ? `\n本小时云端额度：剩余 ${q.remaining} / ${q.limit}` : ''; } catch { return ''; } })()
                    + `\n\n📋 诊断信息（复制发给开发者）：\n请求地址: ${d.url}\nHTTP ${d.status} ${d.statusText}\n平台判定: ${d.server}\n令牌长度: ${d.tokenLen}（首 ${d.tokenHead}… 尾 ${d.tokenTail}）\n响应: ${d.body}`;
                }
            }
        });
        $('cs_push_chat')?.addEventListener('click', async (event) => {
            const button = event.currentTarget;
            if (button.disabled) return;
            button.disabled = true;
            try {
            showBusy(0, 0, '上传当前聊天', undefined, {step:'正在比对本地和云端记录'});
            const st = $('cs_status'); if (st) st.textContent = '同步当前聊天中…';
            try { const ok = await pushCurrentChat(); if (st) st.textContent = ok === false ? (toastr.last?.() || '本次同步已停止，重新打开目标聊天后再试。') : '完成'; }
            catch (e) { toastr.error('同步失败：' + e.message); if (st) st.textContent = '同步失败'; }
            finally { hideBusy(); } // 0.12.64: 取消/跳过/成功都必须清浮层, 否则"上传中请稍后"残留
            } finally { button.disabled = false; }
        });
        $('cs_pull_chat')?.addEventListener('click', async () => {
            showBusy(0, 0, '导入当前聊天…');
            const st = $('cs_status'); if (st) st.textContent = '正在下载当前聊天…';
            try { const ok = await pullCurrentChat(); if (st) st.textContent = ok === false ? (toastr.last?.() || '本次同步已停止，重新打开目标聊天后再试。') : '完成'; }
            catch (e) { toastr.error('拉取失败：' + e.message); if (st) st.textContent = '下载失败'; }
            finally { hideBusy(); }
        });
        $('cs_push_char')?.addEventListener('click', async () => {
            showBusy(0, 0, '上传角色全部聊天…');
            const st = $('cs_status'); if (st) st.textContent = '同步中…';
            try { const ok = await pushCurrentCharacter(); if (st) st.textContent = ok === false ? (toastr.last?.() || '本次同步已停止，重新打开目标聊天后再试。') : '完成'; }
            catch (e) { toastr.error('同步失败：' + e.message); if (st) st.textContent = '同步失败'; }
            finally { hideBusy(); }
        });
        $('cs_pull_char')?.addEventListener('click', async () => {
            showBusy(0, 0, '导入角色全部聊天…');
            const st = $('cs_status'); if (st) st.textContent = '拉取中…';
            try { await pullCurrentCharacter(); if (st) st.textContent = toastr.last?.() || '本次没有导入新的聊天'; }
            catch (e) { toastr.error('拉取失败：' + e.message); if (st) st.textContent = '下载失败'; }
            finally { hideBusy(); }
        });
        $('cs_push_all')?.addEventListener('click', async () => {
            try { await pushAllCharacters(true, 'save_elsewhere'); } // 免二次确认; 分叉聊天统一「另行保存」零丢失
            catch (e) { toastr.error('批量上传失败：' + e.message); }
        });
        $('cs_copy_diag')?.addEventListener('click', async () => {
            try { await openDiagReportDialog(); }
            catch (e) { recordDiag('ui.diagDialog', '打开脱敏诊断报告弹窗失败', e); toastr.error('生成诊断报告失败：' + String((e && e.message) || e)); }
        });
        $('cs_pull_all')?.addEventListener('click', async () => {
            try { await importAllCharacters(); }
            catch (e) { toastr.error('批量导入失败：' + e.message); }
        });
        // 酒馆配置一键保存 / 一键恢复
        // 0.13.27：作者拍板删掉「⬆ 备份设置到云端 / ⬇ 从云端恢复设置」这一对按钮（"想不到任何使用场景"）——
        //   界面入口与它的绑定都在本轮移除；★底层函数 backupConfigToCloud / restoreConfigFromCloud 保留（仍挂在调试出口、
        //   被「ST 上传」的 ⑥ 与 run-cf-core 的 Y 阶段直驱调用）⇒ 别删、别给别处加调用。
        // ── ⬆ ST 打包（换设备用的一半）: 酒馆官方导出打整包 → 传云端 ──
        $('cs_cfg_pack_upload')?.addEventListener('click', async () => {
            const st = $('cs_backup_status');
            const setStat = (m) => { if (st) st.textContent = m; };
            const __lockTok = __csTryBusy('op_7680');
            if (!__lockTok) { toastr.warning('已有同步在进行中'); return; }
            try {
                const r = await backupFullArchiveToCloud(setStat);
                if (r === false) { setStat(''); return; }
                if (r && r.skipped) { setStat('整包内容没变，已跳过上传（云端留的还是那一份）'); toastr.info('整包内容没变，已跳过上传'); return; }
                setStat('✅ 整包已传到云端（' + r.chunks + ' 块 · ' + (r.bytes / 1048576).toFixed(1) + ' MB）');
                toastr.success('✅ 整包已传到云端（' + (r.bytes / 1048576).toFixed(1) + ' MB）', null, { timeOut: 6000 });
            } catch (e) { setStat(''); toastr.error('ST 打包失败：' + ((e && e.message) || e)); }
            finally { __csReleaseBusy(__lockTok); }
        });
        // ── ⬇ TT 下载并导入（换设备的另一半）: 云端整包 → 交给 TT 官方导入（吃 zip/tar/tar.gz/tgz；合并 + 同名覆盖 + 标识统一 default-user）──
        $('cs_cfg_full_restore')?.addEventListener('click', async () => {
            const st = $('cs_backup_status');
            const setStat = (m) => { if (st) st.textContent = m; };
            // ★0.13.42：安卓版 TT —— 它的政策是整包导入必走系统文件选择器（网页直传必 400）⇒ 在**任何下载请求之前**拦下，
            //   别让用户白等 115MB（零请求）。不硬 disable 按钮（安卓各版本没法穷举；拦截 + 人话足够）。
            if (__csIsAndroidTt()) {
                setStat('安卓版 TT 走不了网页一键导入（系统限制）⇒ 请按提示手动三步');
                try { const h = $('cs_pkg_hint'); if (h) { h.textContent = '⚠ 安卓版 TT 限制：整包导入必须用它的系统文件选择器（网页一键导入会被拒）。'; h.title = __csAndroidManualText(); } } catch { }
                toastr.warning(__csAndroidManualHtml(), null, { timeOut: 20000, extendedTimeOut: 8000 });
                return;
            }
            // 0.13.26：探测已判死 ⇒ 直接给人话（按钮通常已 disabled，这里是兜底）
            if (window.__csImportProbe && window.__csImportProbe.state === 'no') { toastr.info('这台酒馆没有官方导入接口（需要 TauriTavern 或更新版酒馆）⇒「TT 下载并导入」用不了'); return; }
            // 0.13.28：文案按 TT 内置导入页的原话对齐 —— 是**合并**（同名文件被覆盖），不是"整个替换"
            const okc = await csConfirm('⚠ TT 下载并导入（会合并进本机）', '会把云端那份整包交给 TauriTavern 官方导入，<b>合并</b>进本机：<br>· 归档里的数据与本机合并，<b>同名文件（同一路径）会被归档里那份覆盖</b>；<br>· 用户标识会统一成 <b>default-user</b>；<br>· 本机多出来的数据不会被删。<br>确认要继续吗？');
            if (!okc) return;
            const __lockTok = __csTryBusy('op_7707');
            if (!__lockTok) { toastr.warning('已有同步在进行中'); return; }
            try {
                // ① 读指针
                setStat('正在读取云端整包指针…');
                const lc = await Gitee.getText(FULL_ARCHIVE_LATEST);
                if (!lc || !lc.content) { toastr.error('云端还没有整包归档——先在 ST 上点「⬆ ST 打包」传一份上去'); return; }
                const meta = JSON.parse(lc.content);
                const dir = `sync-config/full/${meta.ts}`;
                // ② 分块下载拼装
                const parts = [];
                for (let i = 0; i < (meta.chunks || 0); i++) {
                    showBusy(i+1,meta.chunks,'下载整包备份',undefined,{step:'正在下载备份分块'});
                    setStat(`正在下载全量归档：第 ${i + 1}/${meta.chunks} 块…`);
                    const pc = await csReadBigText(`${dir}/part-${String(i).padStart(4, '0')}`);   // 0.13.28：大文件专线（CF 档 = ?raw=1；git 档逐字还是 getText）
                    if (!pc) { throw new Error(`归档分块 part-${i} 缺失(上传不完整?)`); }
                    const bin = atob(String(pc.content).replace(/\s/g, ''));
                    const u8 = new Uint8Array(bin.length);
                    for (let j = 0; j < bin.length; j++) u8[j] = bin.charCodeAt(j);
                    parts.push(u8);
                }
                hideBusy();
                let totalLen = 0; parts.forEach((u) => totalLen += u.length);
                // ③ 按清单里的格式投喂：format:'zip'（ST 官方导出）⇒ zip 名 + application/zip；老清单（tar.gz/没写 format）⇒ 逐字照旧
                const feed = csArchiveFeedMeta(meta);
                const archiveBlob = new Blob(parts, { type: feed.type });
                const mb = (totalLen / 1048576).toFixed(1);
                // 新清单带 sha ⇒ 逐字节核对（sha 算法与云端一致 = git blob sha1）；对不上 = 云端这份不是当初传上去的那份 ⇒ 不喂给 TT
                if (feed.isZip && meta.sha) {
                    const got = await gitBlobSha(new Uint8Array(await archiveBlob.arrayBuffer()));
                    if (got !== String(meta.sha)) { throw new Error('云端整包和上传时对不上（sha 不符）⇒ 先别导入，回 ST 重新点一次「⬆ ST 打包」'); }
                    setStat(`整包取回并核对通过（${mb} MB），正在交给官方导入…`);
                } else {
                    setStat(`整包取回（${mb} MB），正在交给官方导入…`);
                }
                // ④ 官方 data-migration import(multipart)
                const file = new File([archiveBlob], feed.file, { type: feed.type });
                const fd = new FormData(); fd.append('archive', file);
                const resp = await fetch('/api/extensions/data-migration/import', { method: 'POST', body: fd });
                if (!resp.ok) {
                    // 0.13.26：404/403 = 这台的酒馆没有官方导入接口（ST 1.19 实测）⇒ 给人话 + 把按钮永久禁掉
                    if (resp.status === 404 || resp.status === 403) {
                        try { window.__csImportProbe.state = 'no'; __csApplyPkgGate(); } catch { }
                        throw new Error('这台酒馆没有官方导入接口（需要 TauriTavern 或更新版酒馆）⇒「TT 下载并导入」用不了');
                    }
                    // ★0.13.42：安卓版 TT 的政策性 400（native archive picker）—— 别把裸 JSON 甩给用户，给同一句人话
                    if (resp.status === 400) {
                        const bt = await resp.text();
                        if (/native archive picker|Android/i.test(bt)) { throw new Error(__csAndroidManualText()); }
                        throw new Error('导入任务启动失败 HTTP 400：' + bt.slice(0, 200));
                    }
                    throw new Error('导入任务启动失败 HTTP ' + resp.status + '：' + (await resp.text()).slice(0, 200));
                }
                const jobPayload = await resp.json();
                const jobId = String(jobPayload.job_id || '');
                if (!jobId) { throw new Error('迁移任务未返回 job_id'); }
                setStat('官方导入已受理（任务 ' + jobId + '），正在等它跑完…');
                // ⑤ 轮询到完成
                let done = false;
                for (let tick = 0; tick < 400; tick++) {
                    await new Promise((r) => setTimeout(r, 1500));
                    const sr = await fetch(`/api/extensions/data-migration/job?id=${encodeURIComponent(jobId)}`, { cache: 'no-store' });
                    if (!sr.ok) continue;
                    const status = await sr.json();
                    const stage = [status.stage, status.message].filter(Boolean).join(' | ');
                    const pct = Number.isFinite(Number(status.progress_percent)) ? Number(status.progress_percent).toFixed(0) + '%' : '';
                    setStat(`官方迁移进行中 ${stage ? '｜ ' + stage : ''}${pct ? ' ｜ ' + pct : ''}`);
                    if (['completed', 'failed', 'cancelled'].includes(String(status.state))) {
                        if (String(status.state) === 'completed') done = true;
                        else throw new Error('官方迁移未成功: ' + (status.error || status.state));
                    }
                    if (done) break;
                }
                setStat(done ? '✅ 整包已导入完成！页面将自动刷新…' : '迁移超时未确认，请稍后刷新查看');
                toastr.success('✅ 全量数据迁移完成，即将刷新酒馆', null, { timeOut: 6000 });
                setTimeout(() => location.reload(), 2500);
            } catch (e) {
                setStat('');
                toastr.error('TT 下载并导入失败：' + ((e && e.message) || e));
            } finally { hideBusy(); __csReleaseBusy(__lockTok); }
        });
        // 0.13.27：作者拍板删掉「⬇ 从云端恢复设置」按钮（与它的绑定）；★底层函数 restoreConfigFromCloud 保留
        //   （仍挂在调试出口、被 run-cf-core 的 Y 阶段直驱调用）⇒ 别删、别给别处加调用。
        // ── 聊天记录清理器 ──
        window.__clnView = window.__clnView || 'local';
        window.__clnDesc = window.__clnDesc !== false; // 默认按最新修改时间倒序(最新在前)
        window.__clnRows = [];
        window.__clnChar = '';
        async function __fillCleanerChars() {
            const sel = $('cs_cln_char'); if (!sel) return;
            const cur = sel.value;
            // 0.12.137 修: 下拉曾只有1个角色——TT/面板渲染早期 getContext().characters 可能未全量(只含当前)。
            //   先 getCharacters() 强制重拉官方全量角色, 确保所有角色进下拉。
            try { await getCharacters(); } catch { /* 忽略: 失败则用现有数组 */ }
            // 0.13.0 卡级：本地下拉按「卡」列（同名卡各占一项，值用卡键），避免只列出第一张/选不中第二张
            const localCards = (getContext().characters || []).filter((x) => x && x.name && !String(x.name).startsWith('Group'));
            const localNames = [...new Set(localCards.map((x) => x.name))];
            // 0.12.118 云端角色只列"确实有聊天"的: 用户用「删除选中文件」删本地后, 云端 sync/名/ 目录仍在(设计如此, 清理器用于清云端残留),
            //   但若该目录只剩角色卡没聊天, 下拉出现空壳 → 过滤掉。listEntries sync/名/chats 探测有无聊天文件(并发4)。
            let cloudNames = [];
            try { const allCloud = await Gitee.listDir('sync'); cloudNames = allCloud; } catch (e) { recordDiag('panel.cleanerListSync', '清理器读取云端角色目录失败', e); }
            const hasCloudChats = async (nm) => {
                try {
                    const es = await Gitee.listEntries(`sync/${nm}/chats`).catch((e) => { recordDiag('panel.cleanerListChats', '清理器读取云端聊天目录失败', e); return []; });
                    return es.some((e) => e.type === 'file' && /\.jsonl$/i.test(e.name) && !/\.p\d+\.jsonl$/i.test(e.name) && !/\.manifest\.json$/i.test(e.name));
                } catch { return false; }
            };
            const cloudKeep = [];
            {
                let ci = 0;
                const workers = Array.from({ length: 4 }, async () => { while (ci < cloudNames.length) { const nm = cloudNames[ci++]; if (await hasCloudChats(nm)) cloudKeep.push(nm); } });
                await Promise.all(workers);
            }
            // 本地侧: 已删卡的角色不在 characters 里(不会出现); 还在的本地角色保留(可能含本地聊天, 即便空也便于后续清理)
            const all = [...new Set([...localNames, ...cloudKeep])];
            const opts = [];
            for (const nm of all) {
                const cs = localCards.filter((x) => x.name === nm);
                if (cs.length > 1) { for (const c of cs) opts.push({ value: __cardKeyLocal(c.avatar), label: `${nm}（卡面 ${__stemOf(c.avatar)}）` }); }
                else if (cs.length === 1) opts.push({ value: __cardKeyLocal(cs[0].avatar), label: nm });
                else opts.push({ value: __cardKeyCloud(nm, 'character.png'), label: nm });
            }
            sel.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
            if (cur && opts.some((o) => o.value === cur)) sel.value = cur;
        }
        function __clnRowHtml(r) {
            const whereTag = { both: '<b class="cs-cln-where cs-cln-where-both">双端</b>', local: '<b class="cs-cln-where cs-cln-where-local">仅本地</b>', cloud: '<b class="cs-cln-where cs-cln-where-cloud">仅云端</b>' };
            return `<div class="cs-role-item cs-cln-row" data-file="${escapeHtml(r.fileName)}">
                <input type="checkbox" value="${escapeHtml(r.fileName)}" name="cs_cln_sel">
                ${whereTag[r.where] || ''}
                <span class="cs-cln-fname" title="${escapeHtml(r.fileName)}">${escapeHtml(r.fileName)}</span>
                <b style="color:var(--SmartThemeQuoteColor,#f0a35e);font-size:.82em;flex:none" title="楼层数">${r.mesCount ?? '?'}楼</b>
                <b class="cs-cln-size">${escapeHtml(String(r.size || '?'))}</b>
                <small class="cs-cln-date">最新: ${escapeHtml(r.lastTime || '?')}</small>
            </div>`;
        }
        function __filterClnRows() {
            const rows = window.__clnRows.filter((r) => window.__clnView === 'local' ? (r.where !== 'cloud') : (r.where !== 'local'));
            const key = (r) => String(r.lastTime || '');
            return window.__clnDesc === false ? [...rows].sort((a, b) => key(a).localeCompare(key(b))) : [...rows].sort((a, b) => key(b).localeCompare(key(a)));
        }
        async function __renderCleanerList() {
            const box = $('cs_cln_listbox'); const st = $('cs_cln_status'); const sel = $('cs_cln_char');
            if (!box || !sel) return;
            const kkCln = __parseCardKey(sel.value);
            const charName = kkCln ? kkCln.name : sel.value;
            const clnAvatar = (kkCln && kkCln.kind === 'local') ? kkCln.avatar : '';
            window.__clnAvatar = clnAvatar;
            if (!charName) { box.innerHTML = '<p class="cs-hint">（请先选择角色）</p>'; return; }
            if (st) st.textContent = '读取中…';
            showBusy(0, 0, '正在获取聊天列表…');
            const prevChecked = new Set([...document.querySelectorAll('input[name="cs_cln_sel"]:checked')].map((c) => c.value));
            let rows = [];
            try { rows = await listCleanerRows(charName, clnAvatar); }
            catch (e) { hideBusy(); if (st) st.textContent = '读取失败：' + (e && e.message || e); return; }
            window.__clnRows = rows; window.__clnChar = charName;
            const shown = __filterClnRows();
            hideBusy();
            if (st) st.textContent = `${window.__clnView === 'local' ? '本地' : '云端'}视图：${shown.length} 条（该角色总共 ${rows.length} 条：双端 ${rows.filter(r=>r.where==='both').length} / 仅本地 ${rows.filter(r=>r.where==='local').length} / 仅云端 ${rows.filter(r=>r.where==='cloud').length}）`;
            box.innerHTML = shown.length ? shown.map(__clnRowHtml).join('')
                : `<p class="cs-hint">（${window.__clnView === 'local' ? '本地' : '云端'}没有该角色的聊天记录）</p>`;
            try { __applyRowFilter('cs_cln_listbox', '全部'); } catch { } // 0.12.22 渲染后再套搜索关键词
        }
        // 角色切换 → 自动列出
        $('cs_cln_char')?.addEventListener('change', async () => { await __renderCleanerList(); });
        $('cs_cln_local')?.addEventListener('click', async () => { window.__clnView = 'local'; await __renderCleanerList(); });
        $('cs_cln_cloud')?.addEventListener('click', async () => { window.__clnView = 'cloud'; await __renderCleanerList(); });
        $('cs_cln_selall')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_cln_sel"]').forEach((c) => { c.checked = true; }));
        $('cs_cln_clr')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_cln_sel"]').forEach((c) => { c.checked = false; }));
        $('cs_cln_sort')?.addEventListener('click', async () => {
            window.__clnDesc = !window.__clnDesc;
            const b = $('cs_cln_sort'); if (b) b.textContent = window.__clnDesc ? '⇅ 时间倒序' : '⇅ 时间正序';
            await __renderCleanerList();
        });

        // ── 预览弹窗（左=最新一楼(非user)预览 / 右=列表，点选切换、划选、全选清空删除） ──
        // 背景滚动锁: 弹窗打开时锁住背后页面滚动(防手机拖弹窗外围带动页面), 关闭恢复; 幂等可重入
        function __csLockBgScroll() { if (window.__csBodyOverflow == null) { window.__csBodyOverflow = document.body.style.overflow || ''; document.body.style.overflow = 'hidden'; } }
        function __csUnlockBgScroll() { if (window.__csBodyOverflow != null) { document.body.style.overflow = window.__csBodyOverflow; window.__csBodyOverflow = null; } }
        // 弹窗掩码: 挂 body + absolute 视口坐标校正(html 全局缩放时 position:fixed 会退化成半个视口大小,
        // 弹窗被裁到左上、关闭按钮跑出屏幕——TT 手机端"无法关闭/关闭在页面外"的真凶, 已实测证实)。
        // 三事件防关面板(TT 关 drawer 监听的是 touchstart+mousedown, 只拦 click 无效)。
        function __csOpenMask(onMaskClick) {
            const m = document.createElement('div');
            m.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:100000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center';
            document.body.appendChild(m);
            const apply = () => {
                if (!m.isConnected) return;
                m.style.left = window.scrollX + 'px';
                m.style.top = window.scrollY + 'px';
                m.style.width = window.innerWidth + 'px';
                m.style.height = window.innerHeight + 'px';
            };
            const refresh = () => requestAnimationFrame(apply);
            window.addEventListener('scroll', refresh, { passive: true });
            window.addEventListener('resize', refresh, { passive: true });
            window.addEventListener('orientationchange', refresh, { passive: true });
            apply();
            requestAnimationFrame(apply);
            m.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
            m.addEventListener('mousedown', (e) => e.stopPropagation());
            m.addEventListener('click', (e) => { e.stopPropagation(); if (onMaskClick && e.target === m) onMaskClick(); });
            m.__csDestroy = () => {
                window.removeEventListener('scroll', refresh);
                window.removeEventListener('resize', refresh);
                window.removeEventListener('orientationchange', refresh);
            };
            return m;
        }
        function __csCloseMask(m) { if (m && m.__csDestroy) m.__csDestroy(); if (m && m.isConnected) m.remove(); }
        function __clnCloseModal() { const m3 = document.getElementById('cs_cln_modal'); if (m3) { __csCloseMask(m3); __csUnlockBgScroll(); } }
        window.__clnPreview = null; // {fileName, floors, idx}
        function __clnRenderFloor() {
            const pane = document.getElementById('cs_cln_preview');
            const pv = window.__clnPreview;
            if (!pane || !pv || !pv.floors || !pv.floors.length) return;
            const f = pv.floors[pv.idx];
            const r = window.__clnRows.find((x) => x.fileName === pv.fileName);
            const who = f.is_user ? `${f.name || 'user'}（你）` : (f.name || 'AI');
            const nav = `<div class="cs-cln-fnav">
                <button class="cs-btn" id="cs_cln_f_prev" type="button"${pv.idx <= 0 ? ' disabled' : ''}>⬅ 上一楼</button>
                <span class="cs-cln-fnum">第 ${pv.idx} / ${__csFloorCount(pv.floors)} 楼 · ${escapeHtml(who)}</span>
                <button class="cs-btn" id="cs_cln_f_next" type="button"${pv.idx >= pv.floors.length - 1 ? ' disabled' : ''}>下一楼 ➡</button>
                <input id="cs_cln_f_jump" type="number" min="0" max="${Math.max(0, __csFloorCount(pv.floors))}" placeholder="楼层号(开场白=0楼)" style="width:100px" class="text_pole">
                <button class="cs-btn" id="cs_cln_f_go" type="button">跳转</button>
            </div>`;
            // nav 为预览框固定头部(flex:none), 标题+正文放独立滚动区 fbody —— 导航物理贴顶, 不依赖 sticky
            pane.innerHTML = nav
                + `<div class="cs-cln-fbody" id="cs_cln_fbody"><div class="cs-cln-ptitle"><b>${escapeHtml(pv.fileName)}</b><br><small>最新: ${escapeHtml(r ? r.lastTime : '?')} ｜ 大小 <b class="cs-cln-size">${escapeHtml(String(r ? r.size : '?'))}</b> ｜ 共 ${__csFloorCount(pv.floors)} 楼</small></div>`
                + `<div class="cs-cln-ptext cs-cln-fl ${f.is_user ? 'cs-cln-fl-user' : 'cs-cln-fl-ai'}">${__fmtPrevText(previewAfterContent(f.mes).slice(0, 6000)) || '（这层楼没有文字内容）'}</div></div>`;
            pane.innerHTML += '<button class="cs-top-fab" type="button">↑ 回顶部</button>';
            const fbody = pane.querySelector('#cs_cln_fbody');
            fbody.scrollTop = 0; // 每次切楼都定位在这层楼内容的最上面
            requestAnimationFrame(() => { fbody.scrollTop = 0; }); // 手机 WebView 布局时序兜底
            // 回顶部按钮: 滚过一屏才出现(scroll 委托只绑一次, 楼层重渲染不叠加监听)
            if (!pane.dataset.csFabBound) {
                pane.dataset.csFabBound = '1';
                pane.addEventListener('scroll', () => {
                    const fb2 = pane.querySelector('.cs-top-fab');
                    const fbod = pane.querySelector('#cs_cln_fbody');
                    if (fb2 && fbod) fb2.style.display = fbod.scrollTop > 300 ? 'block' : 'none';
                }, { passive: true });
            }
            pane.querySelector('.cs-top-fab')?.addEventListener('click', () => fbody.scrollTo({ top: 0, behavior: 'smooth' }));
            document.getElementById('cs_cln_f_prev')?.addEventListener('click', () => { if (pv.idx > 0) { pv.idx--; __clnRenderFloor(); } });
            document.getElementById('cs_cln_f_next')?.addEventListener('click', () => { if (pv.idx < pv.floors.length - 1) { pv.idx++; __clnRenderFloor(); } });
            const go = () => {
                const v = Number(document.getElementById('cs_cln_f_jump')?.value);
                if (v >= 0 && v <= __csFloorCount(pv.floors)) { pv.idx = v; __clnRenderFloor(); } // 0.12.76 楼号=消息索引(开场白=0楼)
            };
            document.getElementById('cs_cln_f_go')?.addEventListener('click', go);
            document.getElementById('cs_cln_f_jump')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        }
        async function __clnShowPreview(fileName) {
            const pane = document.getElementById('cs_cln_preview');
            if (!pane) return;
            if (window.__clnPreviewInflight === fileName) return; // 0.12.36: 同文件已在读取中(双击/竞态)→跳过
            window.__clnPreviewInflight = fileName;
            // 0.12.35 双向联动: 弹窗里预览谁, 外面清理器列表就持久标记谁(关掉弹窗也能看出当前是哪条)
            try {
                const outerBox = document.getElementById('cs_cln_listbox');
                if (outerBox) {
                    outerBox.querySelectorAll('.cs-role-item.cs-cln-current').forEach((el) => el.classList.remove('cs-cln-current'));
                    const orow = [...outerBox.querySelectorAll('.cs-role-item')].find((x) => (x.dataset.file || '') === fileName);
                    if (orow) { orow.classList.add('cs-cln-current'); orow.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
                }
            } catch { }
            pane.dataset.retryFile = fileName;
            if (!pane.dataset.retryBound) {
                pane.dataset.retryBound = '1';
                pane.addEventListener('click', (e) => {
                    if (e.target && e.target.id === 'cs_cln_preview_retry') {
                        const f = pane.dataset.retryFile;
                        if (f) { pane.dataset.cur = ''; __clnShowPreview(f); }
                    }
                });
            }
            const r = window.__clnRows.find((x) => x.fileName === fileName);
            pane.dataset.cur = fileName;
            document.querySelectorAll('#cs_cln_modal .cs-cln-mrow').forEach((el) => el.classList.toggle('cs-cln-active', el.dataset.file === fileName));
            // 同文件已缓存 → 直接切(楼层位置重置到默认楼)
            const cached = window.__clnPreview && window.__clnPreview.fileName === fileName ? window.__clnPreview : null;
            if (cached) { cached.idx = cached.defIdx != null ? cached.defIdx : cached.floors.length - 1; __clnRenderFloor(); return; }
            pane.innerHTML = '<div class="cs-cln-ptext">读取中…</div>';
            let previewErr = '';
            const d = await getCleanerPreviewFull(window.__clnChar, fileName, window.__clnAvatar || '').catch((e) => { previewErr = String((e && e.message) || e || ''); return null; });
            if (pane.dataset.cur !== fileName) return; // 已切到别的行, 丢弃过期结果
            if (window.__clnPreviewInflight === fileName) window.__clnPreviewInflight = null;
            if (pane.querySelector('.cs-cln-fbody') && window.__clnPreview && window.__clnPreview.fileName === fileName) return; // 并发先行者已渲染本文件
            if (!d || !d.floors || !d.floors.length) {
                if (window.__clnPreviewInflight === fileName) window.__clnPreviewInflight = null;
                const r2 = window.__clnRows.find((x) => x.fileName === fileName);
                const errNote = previewErr ? `⚠ ${escapeHtml(previewErr)}` : '（读取失败或该聊天为空——酒馆后端偶发返回空，会自动重试；若长时间未恢复，点下面按钮手动重试）';
                pane.innerHTML = `<div class="cs-cln-ptitle"><b>${escapeHtml(fileName)}</b><br><small>最新: ${escapeHtml(r2 ? r2.lastTime : '?')}</small></div><div class="cs-cln-ptext">${errNote}</div>
                <button class="cs-btn" id="cs_cln_preview_retry" type="button" style="margin-top:6px">↻ 重试读取</button>`;
                return;
            }
            window.__clnPreview = { fileName, floors: d.floors, idx: d.defIdx, defIdx: d.defIdx };
            __clnRenderFloor();
        }
        function __clnOpenModal() {
            __clnCloseModal();
            const shown = __filterClnRows();
            if (!shown.length) { toastr.info('当前视图没有聊天记录'); return; }
            const m = __csOpenMask(() => __clnCloseModal()); m.id = 'cs_cln_modal';
            m.innerHTML = `
                <div class="cs-cln-modal">
                    <div class="cs-cln-left" id="cs_cln_preview" style="user-select:text"></div>
                    <div class="cs-cln-right">
                        <div class="cs-cln-mbar">
                            <div class="cs-cln-mbar-title">聊天列表 <small>点行＝只预览；勾选框＝选中</small></div>
                            <div class="cs-cln-mbar-btns">
                                <button class="cs-btn" id="cs_cln_m_selall" type="button">☑ 全选</button>
                                <button class="cs-btn" id="cs_cln_m_clr" type="button">☐ 清空</button>
                                <button class="cs-btn cs-danger-btn" id="cs_cln_m_del" type="button">🗑 删除选中</button>
                                <button class="cs-btn" id="cs_cln_m_close" type="button">✕ 关闭</button>
                            </div>
                        </div>
                        <div id="cs_cln_mlist" class="cs-roles cs-sellect" style="flex:1;overflow:auto;padding:4px;user-select:none"></div>
                    </div>
                </div>`;
            // 挂 body: fixed 相对视口(挂面板容器在手机端遇 transform 祖先会吸附到页面顶部)
            // ⚠️ TT 自动关 drawer 的监听是 $('html').on('touchstart mousedown')(TT源码 script.js:14028) —— 必须三事件全拦, 只拦 click 无效(0.2.8/0.2.14 两轮实证)
            // 挂 body + 掩码由 __csOpenMask 管理(absolute 视口校正 + 三事件防关面板), 这里不再重复绑定
            __csLockBgScroll();
            document.getElementById('cs_cln_m_close').addEventListener('click', __clnCloseModal);
            document.getElementById('cs_cln_m_selall').addEventListener('click', () => document.querySelectorAll('#cs_cln_modal input[name="cs_cln_msel"]').forEach((c) => { c.checked = true; }));
            document.getElementById('cs_cln_m_clr').addEventListener('click', () => document.querySelectorAll('#cs_cln_modal input[name="cs_cln_msel"]').forEach((c) => { c.checked = false; }));
            const list = document.getElementById('cs_cln_mlist');
            list.innerHTML = shown.map((r) => `<div class="cs-role-item cs-cln-mrow" data-file="${escapeHtml(r.fileName)}" title="${escapeHtml(r.fileName)} ｜ 最新: ${escapeHtml(r.lastTime || '?')}">
                <input type="checkbox" value="${escapeHtml(r.fileName)}" name="cs_cln_msel">
                <span class="cs-cln-fname">${escapeHtml(r.fileName)}</span>
                <b style="color:var(--SmartThemeQuoteColor,#f0a35e);font-size:.82em;flex:none" title="楼层数">${r.mesCount ?? '?'}楼</b>
                <b class="cs-cln-size">${escapeHtml(String(r.size || '?'))}</b>
            </div>`).join('');
            // 点行(非勾选框) → 切换预览
            list.addEventListener('click', (e) => {
                if (e.target instanceof HTMLInputElement) return;
                const row = e.target.closest('.cs-cln-mrow'); if (row) __clnShowPreview(row.dataset.file);
            });
            // 弹窗内拖拽划选（与角色/世界书列表同一套防双击实现：<4px 交给原生一次翻转，≥4px 拖拽+toggled 去重+one-shot 拦截）
            (function bindModalDrag() {
                let dragging = false, dragMoved = false, startX = 0, startY = 0;
                const toggled = new Set();
                list.addEventListener('mousedown', (e) => { if (e.button !== 0) return; dragging = true; dragMoved = false; startX = e.clientX; startY = e.clientY; toggled.clear(); });
                list.addEventListener('mousemove', (e) => {
                    if (!dragging) return;
                    if (!dragMoved) { if (Math.abs(e.clientX - startX) < 4 && Math.abs(e.clientY - startY) < 4) return; dragMoved = true; }
                    const el = document.elementFromPoint(e.clientX, e.clientY);
                    const rowEl = el && el.closest('.cs-cln-mrow'); // ⚠️ 弹窗行类名是 mrow, 主列表才是 row
                    if (rowEl) { const cb = rowEl.querySelector('input[type="checkbox"]'); if (cb && !toggled.has(cb)) { toggled.add(cb); cb.checked = !cb.checked; } }
                });
                window.addEventListener('mouseup', () => {
                    if (dragging && dragMoved) {
                        const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
                        list.querySelectorAll('input[name="cs_cln_msel"]').forEach((cb) => { if (toggled.has(cb)) cb.addEventListener('click', swallow, { once: true, capture: true }); });
                    }
                    dragging = false; dragMoved = false;
                });
            })();
            // 弹窗内删除
            document.getElementById('cs_cln_m_del').addEventListener('click', async () => {
                const chosen = [...document.querySelectorAll('#cs_cln_modal input[name="cs_cln_msel"]:checked')].map((c) => c.value);
                if (!chosen.length) { toastr.warning('请先勾选要删除的聊天'); return; }
                const okc = await csConfirm('⚠ 永久删除聊天记录', `将删除「${escapeHtml(window.__clnChar)}」的 <b>${chosen.length}</b> 条聊天，<b>本地和云端一起删，删了就找不回来</b>：<br>${escapeHtml(csShortList(chosen, 8))}`);
                if (!okc) return;
                const __lockTok = __csTryBusy('op_8070');
                if (!__lockTok) { toastr.warning('已有同步在进行中'); return; }
                try { const r = await deleteChatsBothSides(window.__clnChar, chosen, window.__clnAvatar || ''); csSumToast(`删除完成：成功 ${r ? r.ok : 0} / 共 ${chosen.length}${r && r.fail ? `，失败 ${r.fail}（${csShortList(r.failReasons.map(x => x.name + ':' + x.reason))}）` : ''}`, r ? r.fail : 0); }
                finally { __csReleaseBusy(__lockTok); }
                __clnCloseModal(); await __renderCleanerList();
            });
            const pane0 = document.getElementById('cs_cln_preview');
            if (pane0) pane0.innerHTML = '<div class="cs-cln-ptext" style="opacity:.8">👈 点击左侧聊天名，直接查看内容</div>'; // 0.12.33: 不再自动预览第一条(打开瞬间读=空窗期, 会卡重试), 由用户点选即时加载
        }
        // 主列表：点行(非勾选框)打开预览弹窗 + 主列表拖拽划选（同一套防双击）
        (function bindClnList() {
            const box2 = $('cs_cln_listbox'); if (!box2 || box2.getAttribute('data-clndragbound')) return;
            box2.setAttribute('data-clndragbound', '1');
            // 0.12.33: 点行 = 打开弹窗并直接预览"点击的那一行"(不再只开弹窗看第一条)
            const __clnOpenAndPreview = (fileName) => { __clnOpenModal(); __clnShowPreview(fileName); };
            box2.addEventListener('click', (e) => {
                if (e.target instanceof HTMLInputElement) return;
                const row = e.target.closest('.cs-cln-row'); if (row) __clnOpenAndPreview(row.dataset.file);
            });
            let dragging = false, dragMoved = false, startX = 0, startY = 0;
            const toggled = new Set();
            box2.addEventListener('mousedown', (e) => { if (e.button !== 0) return; dragging = true; dragMoved = false; startX = e.clientX; startY = e.clientY; toggled.clear(); });
            box2.addEventListener('mousemove', (e) => {
                if (!dragging) return;
                if (!dragMoved) { if (Math.abs(e.clientX - startX) < 4 && Math.abs(e.clientY - startY) < 4) return; dragMoved = true; }
                const el = document.elementFromPoint(e.clientX, e.clientY);
                const label = el && el.closest('.cs-role-item');
                if (label) { const cb = label.querySelector('input[type="checkbox"]'); if (cb && !toggled.has(cb)) { toggled.add(cb); cb.checked = !cb.checked; } }
            });
            window.addEventListener('mouseup', () => {
                if (dragging && dragMoved) {
                    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
                    box2.querySelectorAll('input[name="cs_cln_sel"]').forEach((cb) => { if (toggled.has(cb)) cb.addEventListener('click', swallow, { once: true, capture: true }); });
                }
                dragging = false; dragMoved = false;
            });
        })();
        $('cs_cln_del')?.addEventListener('click', async () => {
            const sel = $('cs_cln_char'); const st = $('cs_cln_status');
            // ★0.13.59：下拉值是「卡键」(L:<卡面> / C:<名>)，不是角色名 —— 直接当名字用会让本地删除拿不到头像（静默不删还报成功）
            const kkDel = sel ? __parseCardKey(sel.value) : null;
            const charName = kkDel ? kkDel.name : (sel ? sel.value : '');
            const avatarDel = (kkDel && kkDel.kind === 'local') ? (kkDel.avatar || '') : (window.__clnAvatar || '');
            const chosen = [...document.querySelectorAll('input[name="cs_cln_sel"]:checked')].map((c) => c.value);
            if (!charName) { if (st) st.textContent = '请先选择角色'; return; }
            if (!chosen.length) { if (st) st.textContent = '请先勾选要删除的聊天'; return; }
            const okc = await csConfirm('⚠ 永久删除聊天记录', `将删除「${escapeHtml(charName)}」的 <b>${chosen.length}</b> 条聊天，<b>本地和云端一起删，删了就找不回来</b>：<br>${escapeHtml(csShortList(chosen, 8))}`);
            if (!okc) { if (st) st.textContent = '已取消'; return; }
            const __lockTok = __csTryBusy('op_8117');
            if (!__lockTok) { if (st) st.textContent = '已有同步在进行中，稍后再试'; return; }
            let msg = '';
            try {
                if (st) st.textContent = '删除中…';
                const r = await deleteChatsBothSides(charName, chosen, avatarDel);
                msg = `删除完成：成功 ${r ? r.ok : 0} / 共 ${chosen.length}${r && r.fail ? `，失败 ${r.fail}（${csShortList(r.failReasons.map(x => x.name + ':' + x.reason))}）` : ''}`;
                if (r && r.fail) csSumToast(msg, r.fail);
            } catch (e) {
                msg = '删除失败：' + ((e && e.message) || String(e));
            } finally { __csReleaseBusy(__lockTok); }
            try { await __renderCleanerList(); } catch { }   // 重画会把状态行盖成"本地视图：N 条"
            if (st && msg) st.textContent = msg;             // ★画完再写一遍，否则结果（尤其失败原因）用户根本看不见
        });
        // 面板打开时初始化角色下拉并自动列一次
        __fillCleanerChars().then(() => { if ($('cs_cln_char') && $('cs_cln_char').value) __renderCleanerList(); }).catch(() => { });

        // ── 酒馆配置 分项部分同步（多选选择单） ──
        window.__cfgTab = window.__cfgTab || 'conn';
        window.__cfgMode = window.__cfgMode || 'local';
        // 列表数据缓存(每分项 tab): {local:[]|null, cloud:[]|null, ts} —— 命中则秒开; 「刷新」按钮/增删改后强制重拉
        window.__cfgListCache = window.__cfgListCache || {};
        // 每类: {label, listLocal(), listCloud(), push(names), pull(names), del(names, mode)}
        // ═══ 第五/第六/第七分项与 __cfgDrivers 已抽离至 src/adapters/config-items.js ═══
        window.__cfgDrivers = __configItemsAdapter().cfgDrivers;
        window.__cfgRenderGen = 0;
        // 列表缓存取数: 命中缓存直接返回; 未命中或 force 才真拉并写缓存。永不抛错(失败返回 null)。
        async function __cfgGetList(tab, drv, which, force) {
            try {
                const c = window.__cfgListCache[tab];
                if (!force && c && Array.isArray(c[which])) return c[which];
                // 0.13.11：「刷新本地」= 强制取实时数据 —— 连 /api/settings/get 的快照缓存一起清，
                //   否则酒馆里刚改名/新建的预设，回退路径仍会读到旧快照（作者实报"刷新没用、只能刷新酒馆"）
                if (force && which === 'local') {
                    try { __invalidateSettingsJsonCache(); } catch { } // 设置快照
                    // 0.13.12：拓展插件的 discover 结果也有 60s 缓存——刷新时一并清，新装的扩展立即可见
                    try { window.__extListAt = 0; window.__extListCache = null; window.__extMetaFetchedAt = 0; } catch { }
                }
                const v = await (which === 'cloud' ? drv.listCloud() : drv.listLocal());
                const prev = window.__cfgListCache[tab] || { local: null, cloud: null };
                window.__cfgListCache[tab] = { local: prev.local, cloud: prev.cloud, [which]: v, ts: Date.now() };
                return v;
            } catch { return null; }
        }
        // ★0.13.44 防烧穿闸（作者 CF 免费额度被烧穿）：同一 tab 10 秒滑窗内 force（含 force 云拉取）超过 6 次 ⇒
        //   自动降级为"不带 force"（只用缓存）+ 一次 console.warn；窗口滑出自动恢复。正常手动点「刷新」连点几下不会触发。
        const CS_FORCE_MAX = 6, CS_FORCE_WIN = 10000;
        window.__csForceWin = window.__csForceWin || {};
        function __csForceGuard(tab) {
            try {
                const now = Date.now();
                const arr = (window.__csForceWin[tab] = (window.__csForceWin[tab] || []).filter((t) => now - t < CS_FORCE_WIN));
                if (arr.length >= CS_FORCE_MAX) {
                    if (!window.__csForceWarnedAt || now - window.__csForceWarnedAt > CS_FORCE_WIN) {
                        window.__csForceWarnedAt = now;
                        try { console.warn('检测到异常高频刷新，已自动放慢（防额度被烧）'); } catch { }
                    }
                    return false;
                }
                arr.push(now);
                return true;
            } catch { return true; }   // fail-open：闸本身出错绝不拦人
        }
        window.__renderCfgList = async function (mode, opts) {
            let __force = !!(opts && opts.force);
            if (__force && !__csForceGuard(window.__cfgTab || '?')) __force = false;   // ★0.13.44：超频 ⇒ 降级为只读缓存
            mode = mode || window.__cfgMode;
            window.__cfgMode = mode;
            const list = $('cs_cfg_list'); const tgt = $('cs_cfg_target'); const st2 = $('cs_cfg2_status');
            if (!list) return;
            // 切分项时提示"正在切换至XX分页"(渲染完成后被列表内容覆盖)
            const TAB_NAMES = { conn: '预设', theme: '主题', regex: '全局正则', user: '我的人设', ext: '拓展插件', thp: '酒馆助手', api: 'API 连接' };
            // 0.13.23：切分页/刷新时在这行上打"已等 N 秒"（作者报"只显示一句静态文字，像卡死"）
            if (st2) { st2.textContent = '正在切换至「' + (TAB_NAMES[window.__cfgTab] || window.__cfgTab) + '」分页… v' + PLUGIN_VERSION; st2.style.color = ''; }
            const __csTabSwitchedAt = Date.now();
            const tab = window.__cfgTab;
            const drv = window.__cfgDrivers[tab];
            __updateCfgViewBtns();
            const prevChecked = new Set([...document.querySelectorAll('input[name="cs_cfg_sel"]:checked')].map((c) => c.value));
            // ⚠️ 竞态防护: 快速切tab/切视图时, 旧请求返回不应覆盖新渲染
            // ⚠️ 竞态: whereSets 的 listLocal/listCloud 是异步的, renderId 必须先于它生效——否则快速切换时
            //    旧集合会被渲染到新列表上("点了预设没出双端, 再点一次就好了")
            const renderId = ++window.__cfgRenderGen;
            // ★0.13.43：本地拓展这一页要逐项查版本（慢）⇒ 立刻把忙碌条亮起来（角上那条自带'已 N 秒'），别等列表拉完才亮
            try { if (tab === 'ext' && mode !== 'cloud') showBusy(0, 0, '正在逐个读取拓展的版本信息…'); } catch { }
            // 0.13.23：无条件起表（每 500ms 刷一次，0.x 秒也显示）；若此刻"忙碌条"正在镜像这条状态行（以 🔄 开头），就让位给它
            try {
                if (window.__csTabTick2) { clearInterval(window.__csTabTick2); window.__csTabTick2 = null; }
                // ★0.13.43：清"陈旧批量进度"——没有真在跑的忙碌条/批量操作却留着 __csProgState ⇒ 计秒器永久让位 ⇒ 那句静态文字冻住
                try { if (window.__csProgState && !__syncEngine.isBusy() && !__csBusyEl) window.__csProgState = null; } catch { }
                if (st2) {
                    let __t0b = Date.now(); let __genB = renderId;
                    window.__csTabTick2 = setInterval(() => {
                        try {
                            const el = document.getElementById('cs_cfg2_status');   // ★实时取（元素被换掉也不停表）
                            if (!el) { clearInterval(window.__csTabTick2); window.__csTabTick2 = null; return; }
                            if (window.__cfgRenderGen !== __genB) { __genB = window.__cfgRenderGen; __t0b = Date.now(); }   // ★有更新的渲染 ⇒ 接管（不自杀；新一轮渲染本来会清掉本表）
                            if (String(el.textContent || '').startsWith('🔄 ') || window.__csProgState) return;   // 让位给忙碌条/批量进度行（那两处的秒数在角上忙碌条里）
                            const sec = (Date.now() - __t0b) / 1000;
                            el.textContent = '正在切换至「' + (TAB_NAMES[window.__cfgTab] || window.__cfgTab) + '」分页… 已 ' + Math.floor(sec) + ' 秒' + (sec >= 4 ? '（在拉云端目录、逐条比对；慢一点属正常，不是卡住）' : '');
                        } catch { }
                    }, CS_TICK_MS);
                }
            } catch { }
            const whereSets = { localSet: new Set(), cloudSet: new Set() };
            let __lc = null, __cc = null; // 本 tab 的 本地/云端 列表(供随后列表渲染复用, 免重复拉取)
            try {
                const __needCloud = (tab !== 'user');
                const __r = await Promise.all([
                    __cfgGetList(tab, drv, 'local', __force),
                    __needCloud ? __cfgGetList(tab, drv, 'cloud', __force) : Promise.resolve(null),
                ]);
                __lc = __r[0]; __cc = __r[1];
            } catch { }
            try {
                if (tab !== 'user') {
                    // 0.12.102 统一归一: 剥 apiId|/third-party/ 前缀 + 剥 thp 类型前缀; 仅 thp 额外过 __safeName——
                    //   云端文件存的是 __safeName(原始名).json(特殊字符转 _), 本地行值是 [脚本]原始名, 不转 safeName 则
                    //   含空格/符号的脚本两边永远对不上(用户实测"部分插件仍仅本地/仅云端")
                    const _thpNorm = (v) => __safeName(String(v).replace(/^\[(脚本|文件夹)\]/, ''));
                    const _nm = (v) => (tab === 'thp' ? _thpNorm(v) : __stripApiId(String(v).replace(/^third-party\//, '').replace(/^\[(脚本|文件夹)\]/, ''))).toLowerCase();
                    const lc = __lc, cc = __cc;
                    if (lc) lc.forEach((n) => whereSets.localSet.add(_nm(n)));
                    if (cc) cc.forEach((n) => whereSets.cloudSet.add(_nm(n)));
                    if (lc && cc) { // 双边都成功才更新缓存
                        window.__cfgWhereCache = window.__cfgWhereCache || {};
                        window.__cfgWhereCache[tab] = { local: [...whereSets.localSet], cloud: [...whereSets.cloudSet] };
                    } else {
                        const c = window.__cfgWhereCache && window.__cfgWhereCache[tab];
                        if (c) { if (!lc) c.local.forEach((x) => whereSets.localSet.add(x)); if (!cc) c.cloud.forEach((x) => whereSets.cloudSet.add(x)); }
                    }
                }
            } catch { }
            window.__cfgWhereSets = { tab, localSet: whereSets.localSet, cloudSet: whereSets.cloudSet }; // rowHtml 分项(api)取存在性徽章
            // 存在性徽章: 本地视图=双端/仅本地; 云端视图=(用户方案)【仅预设 conn】不显示 双端/仅云端 字样、双端项显示框内差异;
            //   主题/正则的云端视图照常显示 双端/仅云端 徽章(差异在框内), 与本地视图一致。
            // 统一名规范化(集合与行值都走同一规则, 否则第三分项带 third-party/ 前缀永不匹配)
            const _thpNorm2 = (v) => __safeName(String(v).replace(/^\[(脚本|文件夹)\]/, ''));
            const _nm2 = (v) => (tab === 'thp' ? _thpNorm2(v) : __stripApiId(String(v).replace(/^third-party\//, '').replace(/^\[(脚本|文件夹)\]/, ''))).toLowerCase(); // 0.12.102 thp 额外过 safeName(对齐云端文件名)
            const __whereOf = (n) => {
                if (tab === 'user') return '';
                const nn = _nm2(n);
                if (mode === 'cloud') {
                    if (tab === 'conn') {
                        if (!whereSets.localSet.has(nn)) return '<b class="cs-cln-where cs-cln-where-cloud">仅云端</b>'; // 预设·仅云端: 也有徽章(与双端/差异一样整齐)
                        return '<b class="cs-cln-where cs-cln-where-both">双端<span class="cs-where-diff" data-where-diff=""></span></b>'; // 预设·双端: 一致显示双端, 有差异时由差异词替换(不出现空框绿线)
                    }
                    return whereSets.localSet.has(nn) ? '<b class="cs-cln-where cs-cln-where-both">双端<span class="cs-where-diff" data-where-diff=""></span></b>' : '<b class="cs-cln-where cs-cln-where-cloud">仅云端</b>';
                }
                return whereSets.cloudSet.has(nn) ? '<b class="cs-cln-where cs-cln-where-both">双端<span class="cs-where-diff" data-where-diff=""></span></b>' : '<b class="cs-cln-where cs-cln-where-local">仅本地</b>';
            };
            // 开/关状态芯片: 本地=可点按钮, 云端=只读(数据为云端记录)
            function __cfgTypeTag(drv, n) { // 拓展行显示安装类型(全局/用户), 来自 discover 的 type
            try {
                if (drv !== window.__cfgDrivers.ext) return '';
                const t = (window.__extType && window.__extType[String(n)]) || '';
                if (!t) return '';
                return `<b class="cs-cln-en" style="cursor:default;opacity:.8" title="安装类型(为所有人=全局 / 仅为用户)">${t === 'global' ? '全局' : '用户'}</b>`;
            } catch { return ''; }
        }
        const __cfgUpdTag = (drv, n, mode) => { // 拓展行"⬆更新"按钮: version.isUpToDate=false 时显示
            try {
                if (drv !== window.__cfgDrivers.ext || mode !== 'local') return '';
                const meta = (window.__extMeta && window.__extMeta[String(n)]) || {};
                if (meta.upToDate !== false) return '';
                return `<button type="button" class="cs-btn cs-upd-row" data-upd-n="${escapeHtml(n)}" style="padding:1px 8px;font-size:.72em;flex:none" title="检测到远端有新版本, 点击更新(多个可一起点, 最后刷新页面生效)" style="padding:0 6px;color:#6fce6f;border-color:rgba(111,206,111,.55)">新版</button>`;
            } catch { return ''; }
        };
        function __cfgStatusChip(drv, n, mode) {
                if (typeof drv.statusOf !== 'function') return '';
                let st;
                try { st = drv.statusOf(n, mode); } catch { return ''; }
                if (!st) return '';
                // 0.12.130 主题行的"切"按钮: 文字恒为'切'(当前用中高亮+不同title), 点击=应用该主题
                const isTheme = drv === window.__cfgDrivers.theme;
                const txt = isTheme ? '切' : (st.on ? '开' : '关');
                if (mode === 'cloud') return `<b class="cs-cln-en" style="cursor:default" data-on="${st.on ? '1' : '0'}" title="${isTheme ? '主题(云端视图无切换)' : '云端记录的状态'}">${txt}</b>`;
                const tip = isTheme ? (st.on ? '使用中（点击其它行即切换主题）' : '点击切换到此主题') : '点击切换开/关';
                return `<button type="button" class="cs-cln-en" data-en-n="${escapeHtml(n)}" data-on="${st.on ? '1' : '0'}" title="${tip}">${txt}</button>`;
            };
            if (renderId !== window.__cfgRenderGen) return; // whereSets 过期(期间有新请求) → 丢弃, 等最新渲染
            // 0.12.105 加载提示: 云端视图(网络慢)已有; 拓展的【本地】视图也要——__discoverExts 逐个查 manifest/version/.git,
            //   很慢(正常), 必须让用户知道在加载, 否则像卡死/以为只显示部分
            const slowLocal = (mode !== 'cloud' && tab === 'ext');
            if (mode === 'cloud' || slowLocal) {
                // ★0.13.43：本地拓展的忙碌条已在上面提前亮起（角上那条自带'已 N 秒'）⇒ 这里只管列表里那句等待文案
                if (mode === 'cloud') showBusy(0, 0, '正在获取云端列表…');
                list.innerHTML = mode === 'cloud'
                    ? '<p class="cs-hint">⏳ 正在获取云端列表…（云端响应慢时请稍候，最多约 45 秒）</p>'
                    : '<p class="cs-hint">⏳ 正在逐个读取拓展的版本信息（拓展多时稍慢），请稍候…</p>';
            }
            let names = (mode === 'cloud' ? __cc : __lc);
            try { if (!Array.isArray(names)) names = mode === 'cloud' ? await drv.listCloud() : await drv.listLocal(); }
            catch (e) {
                const why = (e && e.message) || e;
                try { if (window.__csTabTick2) { clearInterval(window.__csTabTick2); window.__csTabTick2 = null; } } catch { }
                if (st2) __csSetStatus(st2, '读取失败：' + why, 'err');
                list.innerHTML = `<p class="cs-hint" style="color:#e66">⚠ ${mode === 'cloud' ? '读取云端失败' : '读取本地失败'}：${escapeHtml(why)}<br>${mode === 'cloud' ? '请点设置里的「连接」自查（网络/仓库/token）' : '请确认酒馆扩展目录可访问后重试'}</p>`;
                hideBusy(); return;
            }
            hideBusy();
            try { if (window.__csTabTick2) { clearInterval(window.__csTabTick2); window.__csTabTick2 = null; } } catch { }   // 0.13.23：渲染完停表
            if (st2 && st2.textContent.startsWith('正在切换至')) { st2.textContent = ''; }
            // 0.13.22：酒馆助手分页——本机没装"酒馆助手"时，状态行直接写"去哪儿装"（别让人对着空列表点）
            try {
                if (window.__cfgTab === 'thp' && String(mode) === 'local' && st2 && !String(st2.textContent || '').trim()) {
                    const __p3 = await __thPresence();
                    if (!__p3.ok) st2.textContent = __thPresenceHint();
                }
            } catch { }
            // 0.13.3：Api 分页常驻提示——密钥能不能随行取决于酒馆的 allowKeysExposure（默认关），用户实报"导入没有 key"就是这里
            try {
                if (st2 && window.__cfgTab === 'api' && !st2.textContent) {
                    st2.innerHTML = '检测中…';
                    // 0.13.7：改成真检测（原来这句是静态文案 → 用户以为"改了也没用"）
                    (async () => {
                        try {
                            const can = await __secretCanView();
                            if (window.__cfgTab !== 'api') return;
                            st2.innerHTML = can === true
                                ? '✅ 已检测到酒馆允许显示密钥：上传 Api 配置时会自动带上密钥（无需任何操作）。'
                                : '密钥要一起备份：ST 酒馆 → 把根目录 <b>config.yaml</b> 的 <b>allowKeysExposure</b> 改成 <b>true</b> 并重启；TT 酒馆 → 用户设置 → TauriTavern 设置 → 允许显示密钥 → 打开保存。未开启时只同步配置、密钥需每台设备手动选一次。';
                        } catch { st2.innerHTML = '（检测密钥可见性失败，可忽略）'; }
                    })();
                } else if (st2 && window.__cfgTab !== 'api' && st2.textContent.startsWith('密钥随行需')) {
                    st2.textContent = '';
                }
            } catch { }
            if (st2) st2.style.color = '';
            if (renderId !== window.__cfgRenderGen) return; // 已被更新的请求取代, 丢弃本次结果
            if (tgt) tgt.textContent = (mode === 'cloud' ? '当前为云端视图，将导入云端选中 ｜ 🗑 删除云端' : '当前为本地视图，将上传本地选中 ｜ 🗑 删除本地') + (__force ? '' : '（缓存 · 点上方「刷新」获取最新）');
            list.innerHTML = names.length
                ? names.map((n) => `<label class="cs-role-item" data-id="${escapeHtml(n)}"><input type="checkbox" value="${escapeHtml(n)}" name="cs_cfg_sel" ${prevChecked.has(n) ? 'checked' : ''}>${drv.rowHtml ? drv.rowHtml(n, mode) : `${__whereOf(n)}${__cfgStatusChip(drv, n, mode)}${__cfgTypeTag(drv, n)}${__cfgUpdTag(drv, n, mode)}<span>${escapeHtml(drv.displayOf ? drv.displayOf(n) : (drv.label === '预设' ? __stripApiId(n) : n))}</span>`}</label>`).join('')
                : `<p class="cs-hint">${mode === 'cloud' ? '✅ 云端确实没有' + drv.label + '（不是获取失败）——切「本地' + drv.label + '」勾选后点「📤 上传选中」即可传上去' : '（无本地' + drv.label + '）'}</p>`;
            __applyCfgFilter(); // 应用当前筛选(徽章已就位)
            __fillDiffBadges(); // 异步补差异徽章(存在性先行, 内容位渐进显示, 不阻塞列表)
            if (tab === 'ext' && mode !== 'cloud') __extMetaFillKick();   // ★0.13.43：列表已画完才踢 meta 填充（限流+只在拓展页）
        };
        // 分类切换
        // 分项视图按钮文案跟随 tab(用户要求: 本地预设/云端预设、本地主题/云端主题、本地正则/云端正则; User 栏隐藏)
        function __updateCfgViewBtns() {
            const map = { conn: ['本地预设', '云端预设'], theme: ['本地主题', '云端主题'], regex: ['本地正则', '云端正则'], user: ['本地人设', '云端人设'], ext: ['本地拓展', '云端拓展'], thp: ['本地酒馆助手', '云端酒馆助手'], api: ['本地Api', '云端Api'] };
            const t = window.__cfgTab;
            const l = document.getElementById('cs_cfg_local'), c = document.getElementById('cs_cfg_cloud');
            if (!l || !c) return;

            l.style.display = ''; c.style.display = '';
            const labels = map[t] || ['本地配置', '云端配置'];
            l.innerHTML = '<i class="fa-solid fa-rotate" aria-hidden="true"></i> ' + labels[0];
            c.innerHTML = '<i class="fa-solid fa-rotate" aria-hidden="true"></i> ' + labels[1];
            // user tab: 显示 一键备份/恢复全部(灾难恢复整包); 其余 tab 隐藏
            const brn = document.getElementById('cs_cfg_user_br'), rrn = document.getElementById('cs_cfg_user_rr');
            const ua = document.getElementById('cs_cfg_updall');
            if (ua) ua.style.display = t === 'ext' ? '' : 'none';
            if (brn) brn.style.display = t === 'user' ? '' : 'none';
            if (rrn) rrn.style.display = t === 'user' ? '' : 'none';


        }
        window.__updateCfgViewBtns = __updateCfgViewBtns;
        document.querySelectorAll('#chat_sync_settings .cs-tab').forEach((b) => {
            // 切分页: 保持当前视图(本地/云端), 仅按需拉取(命中缓存则秒开); 「自动切到本地」只在"卡片首次展开"时发生一次
            b.addEventListener('click', () => { window.__cfgTab = b.getAttribute('data-cfgtab'); window.__renderCfgList(window.__cfgMode); __updateCfgViewBtns(); });
        });
        __updateCfgViewBtns();
        // 展开卡片: 仅"首次展开"时自动切到本地并获取一次; 之后不再自动切换(保持用户当前视图)
        window.__csFirst = window.__csFirst || {};
        window.__csOnce = window.__csOnce || function (key) { if (window.__csFirst[key]) return false; window.__csFirst[key] = 1; return true; };
        (function () {
            const box = $('chat_sync_settings'); if (!box) return;
            if (box.dataset.csToggleHook === '1') return; // 防重复安装
            box.dataset.csToggleHook = '1';
            box.addEventListener('toggle', (e) => {
                const d = e.target;
                if (!d || d.tagName !== 'DETAILS' || !d.open || !d.classList || !d.classList.contains('cs-fold')) return;
                if (d.querySelector('#cs_cfg_list')) { // 酒馆配置卡
                    if (window.__csOnce('card:cfg')) { window.__cfgMode = 'local'; try { __updateCfgViewBtns(); } catch { } try { window.__renderCfgList('local'); } catch { } }
                    return;
                }
                if (d.querySelector('#cs_roles_list')) { // 其它聊天 / 角色卡
                    if (window.__csOnce('card:roles')) { window.__csListMode = 'local'; try { window.__renderRoleMultiList && window.__renderRoleMultiList('local'); } catch { } }
                    return;
                }
                if (d.querySelector('#cs_wb_list')) { // 独立全局世界书卡
                    if (window.__csOnce('card:wb')) { window.__wbListMode = 'local'; try { window.__renderWorldbookList && window.__renderWorldbookList('local'); } catch { } }
                }
            }, true);
        })();
        if (__sentinel) __sentinel.dataset.csWired = '1'; // 本轮 DOM 绑定完成
        window.__csWireNow = () => { const r2 = $('chat_sync_settings'); wirePanelEvents(); if (r2) r2.dataset.wired = r2.dataset.wired || '1'; };
        $('cs_cfg_local')?.addEventListener('click', () => window.__renderCfgList('local', { force: true }));
        $('cs_cfg_cloud')?.addEventListener('click', () => window.__renderCfgList('cloud', { force: true }));
        $('cs_cfg_selall')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_cfg_sel"]').forEach((c) => { if (c.closest('label') && c.closest('label').style.display === 'none') return; c.checked = true; })); // 筛选隐藏的不勾
        $('cs_cfg_clr')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_cfg_sel"]').forEach((c) => { c.checked = false; }));
        // User tab: 点行(非勾选框) → 人设描述预览弹窗
        $('cs_cfg_list')?.addEventListener('click', async (e) => {
            if (window.__cfgTab !== 'user') return;
            if (e.target instanceof HTMLInputElement) return;
            const row = e.target.closest('.cs-role-item');
            if (!row) return;
            e.preventDefault(); // 阻止 label→checkbox 默认翻转(user 点行=看预览, 不是勾选; 其它 tab 不受影响)
            const file = row.querySelector('input[type="checkbox"]')?.value;
            const r = (window.__userPersonaCache || []).find(x => x.file === file);
            if (!r) return;
            let desc = (power_user.persona_descriptions && power_user.persona_descriptions[file] && power_user.persona_descriptions[file].description) || '';
            // 仅云端: 从云端 meta 取描述
            if (!desc) {
                try {
                    const mc = await Gitee.getText(`config-sync/user/personas/${file}.meta.json`);
                    if (mc && mc.content) desc = JSON.parse(mc.content).description || '';
                } catch { }
            }
            desc = previewAfterContent(desc);
            // 连点另一行人设时先移除旧弹窗(防叠层)
            const oldM = document.getElementById('cs_user_modal'); if (oldM) { __csCloseMask(oldM); __csUnlockBgScroll(); }
            const m = __csOpenMask(); m.id = 'cs_user_modal';
            // ⚠️ 挂 body(同 cs_cln_modal): 掩码 absolute+视口坐标校正(html 缩放时 fixed 退化); stopPropagation 防关面板
            m.innerHTML = `<div style="position:relative;width:min(640px,92vw);max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);display:flex;flex-direction:column;background:var(--SmartThemeBlurTintColor,#1b1b1b);border:1px solid var(--SmartThemeBorderColor,#333);border-radius:12px;padding:14px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.5)">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--SmartThemeBorderColor,#333)">
                    <b style="font-size:.95em">${escapeHtml(r.name || file)} <small style="opacity:.6;font-weight:400">（人设预览）</small></b>
                    <button id="__qa_pclose" style="padding:3px 14px;border-radius:8px;border:1px solid var(--SmartThemeBorderColor);background:rgba(255,255,255,0.05);color:var(--SmartThemeBodyColor,#eee);cursor:pointer;font-size:.9em">✕ 关闭</button>
                </div>
                <div id="__qa_pbody" style="flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;white-space:pre-wrap;word-break:break-word;font-size:.88em;line-height:1.7;color:var(--SmartThemeBodyColor,#e1e1e1)">${__fmtPrevText(desc.slice(0, 8000)) || '（该人设暂无描述内容）'}</div>
                <button class="cs-top-fab" id="__qa_top" type="button">↑ 回顶部</button>
            </div>`;
            // 挂 body + 掩码管理/防关面板已由 __csOpenMask 完成
            __csLockBgScroll();
            const pbody = m.querySelector('#__qa_pbody');
            if (pbody) {
                pbody.scrollTop = 0;
                requestAnimationFrame(() => { pbody.scrollTop = 0; });
                pbody.addEventListener('scroll', () => {
                    const fb = m.querySelector('#__qa_top');
                    if (fb) fb.style.display = pbody.scrollTop > 300 ? 'block' : 'none';
                }, { passive: true });
            }
            m.querySelector('#__qa_top')?.addEventListener('click', () => pbody && pbody.scrollTo({ top: 0, behavior: 'smooth' }));
            const closeUserPop = () => { __csCloseMask(m); __csUnlockBgScroll(); };
            m.addEventListener('click', (ev) => { ev.stopPropagation(); if (ev.target === m) closeUserPop(); });
            document.getElementById('__qa_pclose').addEventListener('click', closeUserPop);
        });
        // 开/关状态按钮委托(本地列表行内): 阻止冒泡防勾选/防关面板, 翻状态后整表重渲染
        $('cs_cfg_list')?.addEventListener('click', async (ev) => {
            const btn = ev.target && ev.target.closest ? ev.target.closest('.cs-cln-en') : null;
            if (!btn) return;
            if (btn.dataset && btn.dataset.enN === undefined) return; // 云端只读徽章
            ev.preventDefault();
            ev.stopPropagation();
            const n = btn.dataset.enN;
            const drv = window.__cfgDrivers[window.__cfgTab];
            if (!drv || typeof drv.toggleStatus !== 'function') return;
            btn.disabled = true;
            try { await drv.toggleStatus(n); } catch (e) { console.warn('[chat-sync] 开关切换失败', e); }
            try { window.__renderCfgList(window.__cfgMode, { force: true }); } catch (e2) { console.warn(e2); }
        });
        // 筛选: 按行内徽章文本过滤(与显示一致, 不重算); 差异徽章异步填充后需重放
        window.__cfgFilter = '全部';
        function __applyRowFilter(targetId, kind) {
            try {
                const host = document.getElementById(targetId);
                if (!host) return;
                const rows = [...host.querySelectorAll('.cs-role-item')]; // 0.12.25: 含清理器用div.cs-role-item cs-cln-row(此前只认label, 清理器搜索失效)
                const kw = String(window['__rowKw_' + targetId] || '').toLowerCase(); // 0.12.18 搜索: 行文本包含关键词才可见
                for (const r of rows) {
                    let kwHit = true;
                    if (kw) kwHit = (r.textContent || '').toLowerCase().includes(kw);
                    if (!kwHit) { r.style.display = 'none'; continue; }
                    if (kind === '全部') { r.style.display = ''; continue; }
                    const wEl = r.querySelector('.cs-cln-where');
                    const dEl = r.querySelector('.cs-where-diff');
                    const w = wEl ? wEl.textContent.trim().split('·')[0] : '';
                    const d = dEl ? dEl.textContent.trim() : '';
                    const hit = (kind === '双端' && w === '双端') || (kind === '仅本地' && w === '仅本地') || (kind === '仅云端' && w === '仅云端') || (kind === '本地新' && d === '本地新') || (kind === '云端新' && d === '云端新');
                    r.style.display = hit ? '' : 'none';
                }
                // 0.12.136 筛选/搜索无命中 → 提示(有行但全隐藏时显示占位, 不覆盖真正的空列表文案)
                if (rows.length) {
                    const anyVisible = rows.some((r) => r.style.display !== 'none');
                    let ph = host.querySelector(':scope > .cs-filter-empty');
                    if (!anyVisible) {
                        if (!ph) { ph = document.createElement('p'); ph.className = 'cs-hint cs-filter-empty'; ph.style.cssText = 'margin:6px 0 0;text-align:center'; host.appendChild(ph); }
                        ph.textContent = '（无匹配项，试试清除筛选/搜索）';
                    } else if (ph) { ph.remove(); }
                }
            } catch { }
        }
        function __applyCfgFilter() { __applyRowFilter('cs_cfg_list', window.__cfgFilter || '全部'); }
        window.__applyCfgFilter = __applyCfgFilter;
    // 连接槽位: 保存自动去重入库 / 下拉秒切 / 删除
        function __csUpsertSlot(platform, repo, token) {
            try {
                if (!repo) return;
                const arr = (settings.connSlots = Array.isArray(settings.connSlots) ? settings.connSlots : []);
                const same = arr.find((x) => x.platform === platform && x.repo === repo);
                if (same) { same.token = token; same.lastConnectAt = settings.lastConnectAt || same.lastConnectAt; }
                else arr.push({ platform, repo, token, lastConnectAt: settings.lastConnectAt || 0 });
                saveSettingsDebounced();
            } catch { }
        }
        window.__csApplySlot = async function (idx) {
            try {
                const arr = (settings.connSlots = Array.isArray(settings.connSlots) ? settings.connSlots : []);
                const sl = arr[idx];
                if (!sl) return;
                const wasCF = csIsCF(), prevRoot = __csCfRoot();
                // M2-CF：CF 槽位（platform = 'cf:<root>'，repo = 显示名，token = 访问码）
                if (String(sl.platform || '').startsWith('cf:')) {
                    settings.backend = 'cf';
                    settings.cfUrl = String(sl.platform).slice(3);
                    settings.cfName = String(sl.repo || '');
                    settings.cfKey = String(sl.token || '');
                    settings.lastConnectAt = Date.now();
                    saveSettingsDebounced();
                    const sel = document.getElementById('cs_platform'); if (sel) sel.value = 'cf';
                    const ui = document.getElementById('cs_cf_url'); if (ui) ui.value = settings.cfUrl;
                    const ki = document.getElementById('cs_cf_key'); if (ki) ki.value = settings.cfKey;
                    try { __csSyncBackendRows(); } catch { }
                    CFBackend.resetCapabilities();
                    cloudEdited();
                    if (!wasCF || prevRoot !== String(settings.cfUrl)) { try { csClearCaches(); csSwitchBackendReset(); } catch { } }
                    __refreshCurRepoLine();
                    autoConnectIfConfigured();
                    toastr.success('已切换云端服务：' + (settings.cfName || settings.cfUrl));
                    return;
                }
                const [o, r] = String(sl.repo || '').split('/');
                if (wasCF) { try { csClearCaches(); csSwitchBackendReset(); } catch { } } // CF → git：清残留（硬坑③）
                settings.backend = '';
                settings.server = sl.platform || ''; settings.owner = o || ''; settings.repo = r || ''; settings.token = sl.token || '';
                settings.lastConnectAt = Date.now();
                saveSettingsDebounced();
                const sel = document.getElementById('cs_platform'); if (sel) sel.value = __csBase(); // 0.12.57 老槽位 server='' 也能选中正确平台项
                const ri = document.getElementById('cs_repoinput'); if (ri) ri.value = settings.owner + '/' + settings.repo;
                const ti = document.getElementById('cs_token'); if (ti) ti.value = settings.token;
                __refreshCurRepoLine();
                autoConnectIfConfigured();
                toastr.success('已切换仓库：' + sl.repo);
            } catch (e) { toastr.error('切换槽位失败：' + ((e && e.message) || e)); }
        };
        window.__csDeleteSlot = async function (idx) {
            try {
                const arr = (settings.connSlots = Array.isArray(settings.connSlots) ? settings.connSlots : []);
                if (!arr[idx]) return;
                const ok = await csConfirm('删除连接记录', `只从列表移除 <b>${escapeHtml(arr[idx].repo)}</b>，不会删除云端文件，也不影响当前连接。`);
                if (!ok) return;
                arr.splice(idx, 1);
                saveSettingsDebounced();
                __refreshCurRepoLine();
            } catch { }
        };
    // 上传诊断: URL缺失原因(供源头设备定位为何新设备无法重装)
        function urlNotesTxt(r2) {
            try {
                const un = (r2 && r2.urlNotes) || {};
                const ks = Object.keys(un);
                if (!ks.length) return '';
                const first = ks.slice(0, 3).map(k => k + ':' + un[k]).join('、');
                return `｜⚠ 无仓库URL ${ks.length}个（${first}${ks.length > 3 ? '…' : ''}）`;
            } catch { return ''; }
        }
        $('cs_cfg_push')?.addEventListener('click', async () => {
            const sel = [...document.querySelectorAll('input[name="cs_cfg_sel"]:checked')].map((c) => c.value);
            const st2 = $('cs_cfg2_status');
            if (!sel.length) { if (st2) st2.textContent = '请先勾选要上传的项'; return; }
            if (window.__cfgMode !== 'local') {
                if (st2) { __csSetStatus(st2, '当前是云端视图——「上传选中」上传的是本机内容，请切到「本地」视图再点', 'err'); setTimeout(() => { if (st2.textContent.startsWith('当前是云端视图')) __csSetStatus(st2, '', ''); }, 4000); }
                return;
            }
            if (st2) st2.style.color = '';
            if (st2) st2.textContent = '上传中…';
            showBusy(0, 0, '📤 上传' + (window.__cfgDrivers[window.__cfgTab].label || '') + '中…');
            try {
                const r = await window.__cfgDrivers[window.__cfgTab].push(sel);
                hideBusy();
                if (!(r && typeof r.ok === 'number')) { if (st2) __csSetStatus(st2, '❌ 上传出错：没有返回结果', 'err'); return; }
                __invalidateCfgAfterOp(); // 0.13.13：先失效缓存，重渲染才会即时重新比对（否则刚传的仍显示本地新）
                try { await window.__renderCfgList(window.__cfgMode, { force: true }); } catch { } // 先刷新(刷新会清状态行), 再写完成文案
                if (st2) __csSetStatus(st2, `上传完成：成功 ${r.ok}${r.fail ? `，失败 ${r.fail}` : ''}${urlNotesTxt(r)}`, r.fail ? 'err' : 'ok');
            } catch (e) {
                hideBusy();
                if (st2) __csSetStatus(st2, '❌ 上传异常：' + ((e && e.message) || e), 'err');
                console.warn('[chat-sync] 上传异常', e);
            }
        });
        $('cs_cfg_pull')?.addEventListener('click', async () => {
            const sel = [...document.querySelectorAll('input[name="cs_cfg_sel"]:checked')].map((c) => c.value);
            const st2 = $('cs_cfg2_status');
            if (!sel.length) { if (st2) st2.textContent = '请先勾选要导入的项'; return; }
            if (window.__cfgMode !== 'cloud') {
                if (st2) { __csSetStatus(st2, '当前是本地视图——「导入选中」导入的是云端内容，请切到「云端」视图再点', 'err'); setTimeout(() => { if (st2.textContent.startsWith('当前是本地视图')) __csSetStatus(st2, '', ''); }, 4000); }
                return;
            }
            if (st2) st2.style.color = '';
            if (st2) st2.textContent = '导入中…';
            showBusy(0, 0, '📥 导入' + (window.__cfgDrivers[window.__cfgTab].label || '') + '中…');
            try {
                const r = await window.__cfgDrivers[window.__cfgTab].pull(sel);
                hideBusy();
                if (!(r && typeof r.ok === 'number')) { if (st2) __csSetStatus(st2, '❌ 导入出错：没有返回结果', 'err'); return; }
                __invalidateCfgAfterOp(); // 0.13.13：同上
                try { await window.__renderCfgList(window.__cfgMode, { force: true }); } catch { }
                if (st2) __csSetStatus(st2, `导入完成：成功 ${r.ok}${r.fail ? `，失败 ${r.fail}` : ''}${r.failReasons && r.failReasons.length ? '（' + csShortList(r.failReasons.map(x => x.reason)) + '）' : ''}`, r.fail ? 'err' : 'ok');
            } catch (e) {
                hideBusy();
                if (st2) __csSetStatus(st2, '❌ 导入异常：' + ((e && e.message) || e), 'err');
                console.warn('[chat-sync] 导入异常', e);
            }
        });
        // 筛选 chips 点击(document委托, 面板重渲染不失效)
        document.addEventListener('click', (ev) => {
            const ub = ev.target && ev.target.closest ? ev.target.closest('.cs-upd-row') : null;
            if (ub) {
                ev.preventDefault(); ev.stopPropagation();
                const full = ub.dataset.updN;
                showBusy(0, 0, '更新扩展 ' + String(full).split('/').pop() + '…');
                const pure2 = String(full).split('/').pop();
                const gFirst2 = (window.__extType && window.__extType[full]) === 'global';
                const combos2 = [{ n: pure2, g: gFirst2 }, { n: pure2, g: !gFirst2 }];
                const tryUpd = async (c) => {
                    const r2 = await fetch('/api/extensions/update', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ extensionName: c.n, global: c.g }) });
                    if (r2.status === 404) return null;
                    const j2 = await r2.json().catch(() => ({}));
                    return { ok: r2.ok, j: j2 };
                };
                (async () => {
                    let lastErr = '';
                    for (const c of combos2) {
                        try {
                            const res = await tryUpd(c);
                            if (!res) { lastErr = '404'; continue; }
                            hideBusy();
                            if (!res.ok) { toastr.error('更新失败 HTTP ' + lastErr); return; }
                            ub.textContent = '✓';
                            ub.style.color = '#6fce6f';
                            toastr.success('✅ 扩展已更新——可继续点其它 New, 全部完成后刷新一次页面生效');
                            return;
                        } catch (e3) { lastErr = String(e3).slice(0, 80); }
                    }
                    hideBusy();
                    toastr.error('更新失败：本插件目录缺少 git 更新元数据——请在扩展管理删除后用 URL 重装一次(' + lastErr + ')');
                })();
            }
            const b = ev.target && ev.target.closest ? ev.target.closest('.cs-flt') : null;
            if (!b) return;
            const tgt = b.dataset.target || 'cs_cfg_list';
            const grp = b.closest('span') || b.parentElement;
            if (grp) grp.querySelectorAll('.cs-flt').forEach((x) => { const on = x.dataset.flt === b.dataset.flt; x.style.opacity = on ? '1' : '.55'; x.style.fontWeight = on ? '700' : '400'; });
            if (tgt === 'cs_cfg_list') window.__cfgFilter = b.dataset.flt || '全部';
            window['__rowFilter_' + tgt] = b.dataset.flt || '全部';
            __applyRowFilter(tgt, b.dataset.flt || '全部');
        });
        // 启动自动更新勾选: 元素由 __refreshCurRepoLine 动态创建(晚于直接绑定) → 用 document 委托, 永不失绑
        // 0.12.18 搜索框(与筛选chips叠加; 防抖 + 重放筛选)
        document.addEventListener('input', (e) => {
            const kwTgt = e.target && e.target.dataset && e.target.dataset.kwTarget;
            if (!kwTgt) return;
            window['__rowKw_' + kwTgt] = String(e.target.value || '').trim().toLowerCase();
            clearTimeout(window.__csKwTimer);
            window.__csKwTimer = setTimeout(() => {
                __applyRowFilter(kwTgt, window['__rowFilter_' + kwTgt] || '全部');
            }, 200);
        });
        // 0.12.26 清理器内容搜索: 扫该角色全部本地聊天文件楼层文本(500ms防抖)
        document.addEventListener('input', (e) => {
            if (e.target && e.target.id === 'cs_search_content') {
                clearTimeout(window.__csContentTimer);
                window.__csContentTimer = setTimeout(() => { try { __clnContentSearch(e.target.value); } catch (ex) { console.warn('[chat-sync] 内容搜索异常', ex); } }, 500);
            }
        });
        window.__clnContentSearch = async function (kw) {
            const res = document.getElementById('cs_cln_content_results');
            if (!res) return;
            kw = String(kw || '').trim().toLowerCase();
            if (!kw) { res.innerHTML = ''; return; }
            const rows = (window.__clnRows || []).filter((r) => r.where !== 'cloud'); // 只扫可读的本地文件
            if (!rows.length) { res.innerHTML = '（该角色无本地聊天文件——内容搜索只看本地文件）'; return; }
            const av = getAvatarFor(window.__clnChar || '', window.__clnAvatar || ''); // 与清理器列表同源(characterId取不到时为空)
            const hits = [];
            res.innerHTML = '🔎 扫描中 ' + rows.length + ' 个聊天…';
            const LIMIT = 80;
            const slice = rows.slice(0, LIMIT);
            for (let i = 0; i < slice.length; i++) {
                const r = slice[i];
                if ((i + 1) % 10 === 0) res.innerHTML = '🔎 扫描中 ' + (i + 1) + '/' + rows.length + '…';
                try {
                    const msgs = await readLocalChatMsgsWithRetry(av, r.fileName, 3);
                    const floors = [];
                    let snippet = '';
                    (Array.isArray(msgs) ? msgs : []).forEach((m, idx) => {
                        const txt = (m && typeof m.mes === 'string') ? m.mes : '';
                        if (txt && txt.toLowerCase().includes(kw)) {
                            floors.push(idx + 1);
                            if (!snippet) snippet = txt.replace(/\s+/g, ' ').slice(0, 90);
                        }
                    });
                    if (floors.length) hits.push({ name: String(r.fileName).replace(/\.jsonl$/i, ''), file: r.fileName, floors, snippet });
                } catch { }
            }
            if (!hits.length) { res.innerHTML = '🔎 未命中：' + slice.length + ' 个本地聊天里没有包含「' + kw + '」的内容'; return; }
            res.innerHTML = '<div style="opacity:.9;margin-bottom:2px">🔎 命中 ' + hits.length + '/' + slice.length + ' 个聊天（含「' + kw + '」；点卡片定位到列表）：</div>' +
                hits.map((h) => '<div class="cs-cln-cres" data-file="' + escapeHtml(h.file) + '" data-floors="' + h.floors.slice(0, 40).join(',') + '" data-kw="' + escapeHtml(kw) + '" style="cursor:pointer;padding:3px 6px;border:1px solid var(--SmartThemeBorderColor);border-radius:6px;margin-bottom:4px;background:rgba(255,255,255,0.04)">' +
                    '<b style="font-size:.82em">' + escapeHtml(h.name) + '</b> <span style="font-size:.75em;color:var(--SmartThemeQuoteColor,#f0a35e)">' + h.floors.slice(0, 20).join(',') + (h.floors.length > 20 ? '…' : '') + '</span>' +
                    '<div style="font-size:.72em;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escapeHtml(h.snippet) + '</div></div>').join('');
        };
        // 点结果卡片 → 列表定位该聊天行并高亮 + 打开预览弹窗直达命中楼层 + 关键词高亮(0.12.28)
        const __clnHighlightKw = (root, kw) => {
            if (!root || !kw) return;
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
            const targets = [];
            let n;
            while ((n = walker.nextNode())) {
                const t = n.nodeValue;
                if (t && t.toLowerCase().includes(kw)) targets.push(n);
            }
            targets.forEach((node) => {
                const frag = document.createDocumentFragment();
                let rest = node.nodeValue;
                let li = rest.toLowerCase().indexOf(kw);
                if (li < 0) { return; }
                while (li >= 0) {
                    frag.appendChild(document.createTextNode(rest.slice(0, li)));
                    const mk = document.createElement('mark');
                    mk.style.cssText = 'background:#f0a35e;color:#111;border-radius:2px';
                    mk.textContent = rest.slice(li, li + kw.length);
                    frag.appendChild(mk);
                    rest = rest.slice(li + kw.length);
                    li = rest.toLowerCase().indexOf(kw);
                }
                frag.appendChild(document.createTextNode(rest));
                node.parentNode.replaceChild(frag, node);
            });
        };
        document.addEventListener('click', (e) => {
            const cr = e.target && e.target.closest ? e.target.closest('.cs-cln-cres') : null;
            if (!cr) return;
            const file = cr.dataset.file;
            const kw = (cr.dataset.kw || '').toLowerCase();
            const floors = (cr.dataset.floors || '').split(',').map(Number).filter((x) => x >= 1);
            const box = document.getElementById('cs_cln_listbox');
            const row = box && [...box.querySelectorAll('.cs-role-item')].find((x) => (x.dataset.file || '') === file);
            if (row) { row.scrollIntoView({ behavior: 'smooth', block: 'center' }); row.style.background = 'rgba(240,163,94,.35)'; setTimeout(() => { row.style.background = ''; }, 1600); }
            // 打开弹窗并直达命中楼层(0.12.28)
            (async () => {
                __clnOpenModal();
                await __clnShowPreview(file);
                const pv = window.__clnPreview;
                if (pv && pv.fileName === file && floors.length) {
                    pv.idx = Math.min(Math.max(floors[0] - 1, 0), pv.floors.length - 1);
                    __clnRenderFloor();
                }
                if (kw) setTimeout(() => __clnHighlightKw(document.querySelector('#cs_cln_fbody .cs-cln-ptext'), kw), 60);
            })().catch((ex) => console.warn('[chat-sync] 定位楼层失败', ex));
        });
        // 切换角色/视图时清空内容结果
        document.addEventListener('change', (e) => {
            if (e.target && (e.target.id === 'cs_cln_char' || e.target.id === 'cs_cln_view')) {
                const rr = document.getElementById('cs_cln_content_results');
                if (rr) rr.innerHTML = '';
            }
        });
        document.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'cs_auto_upd') {
                settings.autoUpdate = e.target.checked;
                saveSettingsDebounced();
                try { if (typeof saveSettings === 'function') saveSettings().catch(() => { }); } catch { }
            }
            if (e.target && e.target.id === 'cs_gh_batch_commit') {
                settings.ghBatchCommit = e.target.value === 'auto' ? 'auto' : e.target.value === 'on';
                csClearCaches();
                saveSettingsDebounced();
                try { if (typeof saveSettings === 'function') saveSettings().catch(() => { }); } catch { }
            }
            if (e.target && ['cs_float_enabled', 'cs_float_upload', 'cs_float_import', 'cs_menu_upload', 'cs_menu_import', 'cs_branch_hud_enabled'].includes(e.target.id)) {
                const k = { cs_float_enabled: 'floatEnabled', cs_float_upload: 'floatUploadChat', cs_float_import: 'floatImportChat', cs_menu_upload: 'menuUploadChat', cs_menu_import: 'menuImportChat', cs_branch_hud_enabled: 'branchHud' }[e.target.id];
                settings[k] = !!e.target.checked;
                saveSettingsDebounced();
                __csUpdateFloat();
                __csUpdateMenuEntries();
                try { __csHealStuckSwipeHide(); } catch { }
                try { __csBranchSwipeSweep(); } catch { }   // ★0.13.60 拨这个开关＝立刻重扫楼内箭头（不再"等它自己冒出来"）
                try { __csBranchHudUpdate(); } catch { }
            }
            if (e.target && e.target.id && String(e.target.id).startsWith('cs_fpg_')) {
                const k2 = String(e.target.id).slice(7); // conn/roles/wb/cfg
                settings.floatPages = settings.floatPages || {};
                settings.floatPages[k2] = !!e.target.checked;
                saveSettingsDebounced();
                __csUpdateFloat();
            }
        });
        $('cs_cfg_updall')?.addEventListener('click', async () => {
            const sel = [...document.querySelectorAll('input[name="cs_cfg_sel"]:checked')].map((c) => c.value);
            const st2 = $('cs_cfg2_status');
            if (!sel.length) { if (st2) st2.textContent = '请先勾选要更新的拓展'; return; }
            let okN = 0, failN = 0;
            for (let i = 0; i < sel.length; i++) {
                const full = sel[i];
                const pure = String(full).split('/').pop();
                showBusy(i + 1, sel.length, '更新拓展 ' + pure + '…', pure);
                try {
                    const gF = (window.__extType && window.__extType[full]) === 'global';
                    const combos = [{ n: pure, g: gF }, { n: pure, g: !gF }];
                    let done = false;
                    for (const c of combos) {
                        const r = await fetch('/api/extensions/update', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ extensionName: c.n, global: c.g }) });
                        if (r.status === 404) continue;
                        if (r.ok) { okN++; } else { failN++; }
                        done = true;
                        break;
                    }
                    if (!done) failN++;
                } catch { failN++; }
            }
            hideBusy();
            if (st2) st2.textContent = `更新完成：成功 ${okN} / 共 ${sel.length}${failN ? `，失败 ${failN}` : ''}——刷新页面后生效`;
            toastr.success(`✅ 拓展更新完成(成功 ${okN}/${sel.length})——刷新一次页面全部生效`);
        });
        $('cs_cfg_del')?.addEventListener('click', async () => {
            const st2 = $('cs_cfg2_status');
            const mode = window.__cfgMode || 'local';
            const sel = [...document.querySelectorAll('input[name="cs_cfg_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { if (st2) st2.textContent = '请先在上方勾选要删除的项'; return; }
            let ok;
            const disp = (v) => escapeHtml(__stripApiId(v)); // 显示剥掉 apiId| 前缀(仅已知apiId)
            const isExtTab = window.__cfgTab === 'ext';
            const dispN = (v) => isExtTab ? escapeHtml(String(v).split('/').pop()) : disp(v); // ext 行值带 third-party/ 前缀 → 显示纯名
            if (mode === 'cloud') ok = await csConfirm('⚠ 永久删除云端配置项', `将永久删除云端配置项：<b>${sel.map(dispN).join('、')}</b>。<br>删除后无法直接找回，确定删除「${sel.length}」个吗？`);
            else if (isExtTab) ok = await csConfirm('⚠ 卸载拓展', `将卸载（删除本地目录）拓展：<b>${sel.map(dispN).join('、')}</b>。<br>卸载成功后页面会自动刷新（拓展的注册/菜单/设置随刷新移除）。<br>确定卸载「${sel.length}」个吗？`);
            else ok = await csConfirm('⚠ 删除本地配置项', `将删除本地配置项：<b>${sel.map(dispN).join('、')}</b>。<br>确定删除「${sel.length}」个吗？`);
            if (!ok) { if (st2) st2.textContent = '已取消'; return; }
            if (st2) st2.textContent = '删除中…';
            const r = await window.__cfgDrivers[window.__cfgTab].del(sel, mode);
            try { await window.__renderCfgList(window.__cfgMode, { force: true }); } catch { } // 先刷新
            if (st2) __csSetStatus(st2, `删除完成：成功 ${r ? r.ok : 0} / 共 ${sel.length}${r && r.fail ? `，失败 ${r.fail}` : ''}`, (r && r.fail) ? 'err' : 'ok');
            // 精确失效(不整清缓存): 云端删→目录剔除被删文件; 本地删→只清差异缓存
            const DIR_BY_TAB = { conn: () => CONN_PRESET_GROUPS[0].cloudDir, theme: () => THEME_CLOUD_DIR, regex: () => REGEX_CLOUD_DIR, user: () => 'config-sync/user/personas', api: () => API_CLOUD_DIR };
            try {
                const t2 = window.__cfgTab || '';
                const dir = DIR_BY_TAB[t2] && DIR_BY_TAB[t2]();
                if (mode === 'cloud' && dir) {
                    __evictDirCacheItems(dir, sel, t2);
                    for (const it of sel) {
                        const pure = __stripApiId(it);
                        delete __diffCache[`${dir}/${t2 === 'user' ? pure + '.meta.json' : (t2 === 'api' ? __safeName(pure) + '.json' : pure + '.json')}`];
                    }
                } else {
                    for (const k of Object.keys(__diffCache)) delete __diffCache[k];
                }
            } catch { }
            window.__renderCfgList(mode === 'cloud' ? 'cloud' : 'local', { force: true });
        });
        // 删除双端配置项（0.12.99）：当前分项 tab 下，勾选项 本地+云端 一并删。
        // 口径与角色/世界书双端一致：先本地后云端；仅一端存在→删存在端，另一端 del 返回"该端无"→跳过(不计失败)。
        // 各 driver.del(items, mode) 对"该端不存在"项返回 fail + reason 含「本地无/云端无」→ 解析 reason 归为跳过。
        // ext/thp 不支持双端(本地是官方卸载语义, 非纯配置清理) → 明确提示。
        $('cs_cfg_del_both')?.addEventListener('click', async () => {
            const st2 = $('cs_cfg2_status');
            const mode = window.__cfgMode || 'local';
            const tab = window.__cfgTab || 'conn';
            const drv = window.__cfgDrivers && window.__cfgDrivers[tab];
            const sel = [...document.querySelectorAll('input[name="cs_cfg_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { if (st2) st2.textContent = '请先在上方勾选要删除的项'; return; }
            if (!csConfigured()) {
                if (st2) __csSetStatus(st2, '⚠ 未完成连接配置(token+仓库)，无法删除云端。请先配置；只想删本地请用上方「删除选中」', 'err');
                return;
            }
            if (tab === 'ext' || tab === 'thp') {
                if (st2) { st2.style.color = ''; st2.textContent = '⚠ 拓展/酒馆助手分项不支持双端删除（本地删除是官方卸载/重装语义）——请用上方「删除选中」在对应视图分别删'; }
                return;
            }
            const disp = (v) => escapeHtml(__stripApiId(v));
            const shown = sel.length > 8 ? sel.slice(0, 5).map(disp).join('、') + ` 等共 ${sel.length} 个` : sel.map(disp).join('、');
            const tabLbl = (drv && drv.label) || tab;
            const ok = await csConfirm('⚠ 永久删除双端配置项', `将<b>同时删除本地与云端</b>的「${tabLbl}」配置项：<b>${shown}</b><br>` +
                `· 本地：当前分项本地配置<br>· 云端：config-sync 对应目录<br>` +
                `<span style="color:#e66">仅一端存在的自动删存在端、另一端跳过。双端均无法找回，确定删除「${sel.length}」个吗？</span>`);
            if (!ok) { if (st2) st2.textContent = '已取消'; return; }
            if (st2) st2.textContent = '双端删除中…';
            const __lockTok = __csTryBusy('op_10214');
            if (!__lockTok) { if (st2) st2.textContent = '已有同步在进行中，稍后再试'; return; }
            try {
                showBusy(0, sel.length, `删除双端${tabLbl}`);
                const isMissingReason = (r2) => { const s = String(r2 || ''); return /无|不存在|未找到|该端/.test(s); };
                let okN = 0, skipLocalN = 0, skipCloudN = 0, failN = 0; const failed = [];
                for (let i = 0; i < sel.length; i++) {
                    const item = sel[i];
                    showBusy(i + 1, sel.length, `删除双端${tabLbl} ${String(item).split('|').pop()}`, String(item).split('|').pop());
                    let localOk = true, cloudOk = true;
                    // ── 本地 ──
                    try {
                        const rl = await drv.del([item], 'local');
                        if (rl) {
                            const noL = (rl.failReasons || []).some((x) => isMissingReason(x.reason));
                            if (rl.fail && !noL) { localOk = false; failed.push(`${String(item).split('|').pop()} 本地删失败`); }
                            else if (rl.fail && noL) { skipLocalN++; }
                        }
                    } catch (e) { localOk = false; failed.push(`${String(item).split('|').pop()} 本地删失败:${(e && e.message) || e}`); }
                    // ── 云端 ──
                    if (localOk) {
                        try {
                            const rc = await drv.del([item], 'cloud');
                            if (rc) {
                                const noC = (rc.failReasons || []).some((x) => isMissingReason(x.reason));
                                if (rc.fail && !noC) { cloudOk = false; failed.push(`${String(item).split('|').pop()} 云端删失败`); }
                                else if (rc.fail && noC) { skipCloudN++; }
                            }
                        } catch (e) { cloudOk = false; failed.push(`${String(item).split('|').pop()} 云端删失败:${(e && e.message) || e}`); }
                    } else { skipCloudN++; } // 本地失败则不尝试云端, 该项云侧留待重试(记跳过不误报)
                    if (localOk && cloudOk) okN++;
                    else failN++;
                }
                try { await window.__renderCfgList(window.__cfgMode, { force: true }); } catch { }
                // 缓存失效: 云端删 → 目录剔除; 本地删 → 清差异缓存(同 cfg_del 惯例)
                const DIR_BY_TAB = { conn: () => CONN_PRESET_GROUPS[0].cloudDir, theme: () => THEME_CLOUD_DIR, regex: () => REGEX_CLOUD_DIR, user: () => 'config-sync/user/personas', api: () => API_CLOUD_DIR };
                try {
                    const dir = DIR_BY_TAB[tab] && DIR_BY_TAB[tab]();
                    if (dir) { __evictDirCacheItems(dir, sel, tab); for (const it of sel) { const pure = __stripApiId(it); delete __diffCache[`${dir}/${tab === 'user' ? pure + '.meta.json' : (tab === 'api' ? __safeName(pure) + '.json' : pure + '.json')}`]; } }
                    else { for (const k of Object.keys(__diffCache)) delete __diffCache[k]; }
                } catch { }
                const noteParts = [];
                if (skipLocalN) noteParts.push(`仅云端 ${skipLocalN} 跳过本地`);
                if (skipCloudN) noteParts.push(`仅本地/本地失败 ${skipCloudN} 跳过云端`);
                if (st2) __csSetStatus(st2, `双端删除完成：成功 ${okN} / 共 ${sel.length}${noteParts.length ? '；' + noteParts.join('；') : ''}${failed.length ? `，失败 ${failN}（${failed.join('、')}）` : ''}`, failed.length ? 'err' : 'ok');
                window.__renderCfgList(mode === 'cloud' ? 'cloud' : 'local', { force: true });
            } finally { __csReleaseBusy(__lockTok); }
        });
        function __bindCfgDragSelect(box2, chkName) {
            if (!box2 || box2.getAttribute('data-csdragbound')) return;
            box2.setAttribute('data-csdragbound', '1');
            let dragging = false, dragMoved = false, startX = 0, startY = 0;
            const toggled = new Set();
            box2.addEventListener('mousedown', (e) => { if (e.button !== 0) return; dragging = true; dragMoved = false; startX = e.clientX; startY = e.clientY; toggled.clear(); });
            box2.addEventListener('mousemove', (e) => {
                if (!dragging) return;
                if (!dragMoved) { if (Math.abs(e.clientX - startX) < 4 && Math.abs(e.clientY - startY) < 4) return; dragMoved = true; }
                const el = document.elementFromPoint(e.clientX, e.clientY);
                const row = el && el.closest('label,.cs-cln-row');
                const cb = row && row.querySelector('input[type="checkbox"]');
                if (cb && !toggled.has(cb)) { toggled.add(cb); cb.checked = !cb.checked; }
            });
            window.addEventListener('mouseup', () => {
                if (dragging && dragMoved) {
                    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
                    box2.querySelectorAll('input[name="' + chkName + '"]').forEach((cb) => { if (toggled.has(cb)) cb.addEventListener('click', swallow, { once: true, capture: true }); });
                }
                dragging = false; dragMoved = false;
            });
        }
        // 应用: 分项列表(预设/主题/正则共用) + 我的人设列表
        __bindCfgDragSelect(document.getElementById('cs_cfg_list'), 'cs_cfg_sel');

        $('cs_cfg_user_br')?.addEventListener('click', async () => { const st2 = $('cs_cfg2_status'); if (st2) st2.textContent = '备份中…'; const r = await backupUserToCloud(); if (st2) st2.textContent = r ? '' : '备份失败'; });
        $('cs_cfg_user_rr')?.addEventListener('click', async () => {
            const st2 = $('cs_cfg2_status');
            const ok = await csConfirm('恢复用户资料', '云端备份将覆盖本机当前的用户资料。要保留现有资料，请先另存一份。');
            if (!ok) return;
            if (st2) st2.textContent = '恢复中…'; const r = await restoreUserFromCloud(); if (st2) st2.textContent = r ? '恢复完成(刷新生效)' : '恢复失败';
        });
        // 分项列表 拖拽划选（同角色/世界书实现, 防双击双翻）
        (function bindCfgDragSelect() {
            const list = $('cs_cfg_list');
            if (!list || list.getAttribute('data-cfgdragbound')) return;
            list.setAttribute('data-cfgdragbound', '1');
            let dragging = false, dragMoved = false, startX = 0, startY = 0;
            const toggled = new Set();
            list.addEventListener('mousedown', (e) => { if (e.button !== 0) return; dragging = true; dragMoved = false; startX = e.clientX; startY = e.clientY; toggled.clear(); });
            list.addEventListener('mousemove', (e) => {
                if (!dragging) return;
                if (!dragMoved) { if (Math.abs(e.clientX - startX) < 4 && Math.abs(e.clientY - startY) < 4) return; dragMoved = true; }
                const el = document.elementFromPoint(e.clientX, e.clientY);
                const label = el && el.closest('.cs-cln-row');
                if (label) { const cb = label.querySelector('input[type="checkbox"]'); if (cb && !toggled.has(cb)) { toggled.add(cb); cb.checked = !cb.checked; } }
            });
            window.addEventListener('mouseup', () => {
                const wasDrag = dragging && dragMoved;
                dragging = false;
                if (!wasDrag) { toggled.clear(); return; }
                document.addEventListener('click', function oneShot(ev) {
                    const cb2 = ev.target.closest && ev.target.closest('label') ? ev.target.closest('label').querySelector('input[type="checkbox"]') : null;
                    if (cb2 && toggled.has(cb2)) { ev.preventDefault(); ev.stopPropagation(); toggled.delete(cb2); }
                    if (!toggled.size) document.removeEventListener('click', oneShot, true);
                }, true);
            });
        })();
        if (window.__renderCfgList) window.__renderCfgList('local');
        // ── 独立全局世界书 选择同步 ──
        window.__wbListMode = window.__wbListMode || 'local';
        window.__renderWorldbookList = async function (mode) {
            mode = mode || window.__wbListMode;
            window.__wbListMode = mode;
            const list = $('cs_wb_list'); const tgt = $('cs_wb_target');
            if (!list) return;
            const prevChecked = new Set([...document.querySelectorAll('input[name="cs_wb_sel"]:checked')].map((c) => c.value));
            // 存在性徽章集合
            let wbLocalSet = new Set(), wbCloudSet = new Set();
            try { listGlobalWorldbookNames().forEach((n) => wbLocalSet.add(n)); } catch { }
            try { (await __cachedListEntries('worldbooks')).filter((e) => e.type === 'file' && e.name.endsWith('.json')).forEach((e) => wbCloudSet.add(e.name.replace(/\.json$/, ''))); } catch { }
            let names = [];
            if (mode === 'cloud') {
                list.innerHTML = '<p class="cs-hint">⏳ 获取云端世界书中…（云端响应慢时请稍候，最多约 45 秒）</p>';
                try { names = await listCloudWorldbooks(); }
                catch (e) {
                    const why = (e && e.message) || e;
                    if (tgt) tgt.textContent = '（读取云端失败）';
                    list.innerHTML = `<p class="cs-hint" style="color:#e66">⚠ 读取云端失败：${escapeHtml(why)}<br>请点设置里的「连接」自查（网络/仓库/token）</p>`;
                    return;
                }
                if (tgt) tgt.textContent = '当前为云端视图，将导入云端选中 ｜ 🗑 删除云端';
            } else {
                names = listGlobalWorldbookNames();
                if (tgt) tgt.textContent = '当前为本地视图（已跳过绑定卡世界书），将上传本地选中 ｜ 🗑 删除本地';
            }
            list.innerHTML = names.length
                ? names.map((n) => {
                    const both = wbLocalSet.has(n) && wbCloudSet.has(n);
                    const wcls = both ? 'both' : (mode === 'cloud' ? 'cloud' : 'local');
                    const whereB = both ? '<b class="cs-cln-where cs-cln-where-both">双端<span class="cs-where-diff" data-where-diff=""></span></b>' : (mode === 'cloud' ? '<b class="cs-cln-where cs-cln-where-cloud">仅云端<span class="cs-where-diff" data-where-diff=""></span></b>' : '<b class="cs-cln-where cs-cln-where-local">仅本地<span class="cs-where-diff" data-where-diff=""></span></b>');
                    return `<label class="cs-role-item" data-wb="${escapeHtml(n)}"><input type="checkbox" value="${escapeHtml(n)}" name="cs_wb_sel" ${prevChecked.has(n) ? 'checked' : ''}>${whereB}<span>${escapeHtml(n)}</span></label>`;
                }).join('')
                : `<p class="cs-hint">（无${mode === 'cloud' ? '云端' : '本地全局'}世界书）</p>`;
            __applyRowFilter('cs_wb_list', window.__rowFilter_cs_wb_list || '全部');
            // 差异徽章: 目录sha一次拿全 vs 本地内容指纹
            (async () => {
                try {
                    const arr = await __cachedListEntries('worldbooks');
                    const shaMap = new Map(arr.filter((e) => e.type === 'file' && e.name.endsWith('.json')).map((e) => [e.name.replace(/\.json$/, ''), e.sha]));
                    const rows2 = [...list.querySelectorAll('label.cs-role-item[data-wb]')];
                    for (const row of rows2) {
                        const name = row.getAttribute('data-wb');
                        const sha = shaMap.get(name);
                        const sp = row.querySelector('.cs-where-diff');
                        if (!sha) { if (sp) { sp.textContent = ''; sp.title = ''; } continue; } // 云端没有
                        let localTxt = null;
                        let localUnconfirmed = '';
                        try {
                            const wRead = await __csReadHostWorld(name, { syncCache: true });
                            if (wRead.status === 'ok') localTxt = wRead.text;
                            else if (wRead.status === 'unconfirmed') localUnconfirmed = wRead.reason;
                        } catch { localUnconfirmed = 'read_error'; }
                        if (localUnconfirmed) {
                            if (sp) { sp.textContent = '·读失败'; sp.title = '无法确认本地世界书状态：' + localUnconfirmed; }
                            continue;
                        }
                        if (localTxt === null) { if (sp) { sp.textContent = ''; sp.title = ''; } continue; } // 仅云端: 存在性徽章表达, 无谁新
                        const lb = await gitBlobSha(new TextEncoder().encode(localTxt));
                        const p2 = `worldbooks/${name}.json`;
                        const mem = settings.lastCloudSha && settings.lastCloudSha[p2];
                        const r2 = (lb === sha) ? 'same' : ((mem && sha !== mem) ? 'cloud' : 'local');
                        if (sp) { sp.textContent = r2 === 'same' ? '' : '·' + DIFF_LABEL[r2]; sp.title = r2 === 'same' ? '' : DIFF_TITLE[r2]; }
                    }
                } catch { }
            })();
        };
        $('cs_wb_local')?.addEventListener('click', () => window.__renderWorldbookList('local'));
        $('cs_wb_cloud')?.addEventListener('click', () => window.__renderWorldbookList('cloud'));
        $('cs_wb_selall')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_wb_sel"]').forEach((c) => { if (c.closest('label') && c.closest('label').style.display === 'none') return; c.checked = true; }));
        $('cs_wb_clr')?.addEventListener('click', () => document.querySelectorAll('input[name="cs_wb_sel"]').forEach((c) => { c.checked = false; }));
        // 世界书列表 拖拽划选（与角色列表同款实现，含<4px单击/≥4px拖拽防翻、one-shot拦截防双击双翻）
        (function bindWbDragSelect() {
            const list = $('cs_wb_list');
            if (!list || list.getAttribute('data-wbdragbound')) return;
            list.setAttribute('data-wbdragbound', '1');
            let dragging = false, dragMoved = false, startX = 0, startY = 0;
            const toggled = new Set(); // 本次拖拽中已翻转的 checkbox
            list.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return;
                dragging = true; dragMoved = false;
                startX = e.clientX; startY = e.clientY;
                toggled.clear();
            });
            list.addEventListener('mousemove', (e) => {
                if (!dragging) return;
                if (!dragMoved) {
                    // 未超过阈值 = 仍在「单击」阶段，不翻转，避免微小晃动引起双触发
                    if (Math.abs(e.clientX - startX) < 4 && Math.abs(e.clientY - startY) < 4) return;
                    dragMoved = true;
                }
                const el = document.elementFromPoint(e.clientX, e.clientY);
                // 0.12.135 修: 世界书行是 label.cs-role-item, 误写成 .cs-cln-row(清理器聊天行) → 永远匹配不到 → 不能拖动划选
                const label = el && el.closest('label.cs-role-item');
                if (label) {
                    const cb = label.querySelector('input[type="checkbox"]');
                    if (cb && !toggled.has(cb)) {
                        toggled.add(cb);
                        cb.checked = !cb.checked; // 首次经过=勾选；拖动到已勾=取消
                    }
                }
            });
            window.addEventListener('mouseup', () => {
                const wasDrag = dragging && dragMoved;
                dragging = false;
                if (!wasDrag) { toggled.clear(); return; } // 单击：交给原生 label click，不再干预
                // 是拖拽：mouseup 后原生 label click 会对刚翻转过的项再翻一次 → 拦截本次 click
                document.addEventListener('click', function oneShot(ev) {
                    const cb2 = ev.target.closest && ev.target.closest('label') ? ev.target.closest('label').querySelector('input[type="checkbox"]') : null;
                    if (cb2 && toggled.has(cb2)) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        toggled.delete(cb2); // 该次已拦，移除避免误拦后续
                    }
                    if (!toggled.size) document.removeEventListener('click', oneShot, true);
                }, true);
            });
        })();
        $('cs_wb_push')?.addEventListener('click', async () => {
            try { await new Promise(r2 => setTimeout(r2, 500)); window.__renderWorldbookList(window.__wbListMode); } catch { } // 即时刷新(内部 toastr 汇总)
            const sel = [...document.querySelectorAll('input[name="cs_wb_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { toastr.warning('请先勾选要上传的世界书'); return; }
            const st = $('cs_wb_status'); if (st) st.textContent = '上传中…';
            await pushSelectedWorldbooks(sel);
            // 0.13.13：操作后失效缓存并重渲染（原来只在操作前渲染 → 刚传的世界书仍显示"本地新"）
            try { delete __dirEntryCache['worldbooks']; for (const k of Object.keys(__diffCache)) delete __diffCache[k]; } catch { }
            try { window.__renderWorldbookList(window.__wbListMode); } catch { }
            if (st) st.textContent = '';
        });
        $('cs_wb_pull')?.addEventListener('click', async () => {
            try { await new Promise(r2 => setTimeout(r2, 800)); window.__renderWorldbookList(window.__wbListMode); } catch { } // 即时刷新
            const sel = [...document.querySelectorAll('input[name="cs_wb_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { toastr.warning('请先勾选要导入的世界书'); return; }
            const st = $('cs_wb_status'); if (st) st.textContent = '导入中…';
            await importSelectedWorldbooks(sel);
            try { delete __dirEntryCache['worldbooks']; for (const k of Object.keys(__diffCache)) delete __diffCache[k]; } catch { }
            try { window.__renderWorldbookList(window.__wbListMode); } catch { }
            if (st) st.textContent = '';
        });
        // 删除选中世界书：目标随当前列表视图（本地视图→删本地全局书，云端视图→删云端全局书），逻辑同角色删除选中
        $('cs_wb_del')?.addEventListener('click', async () => {
            const st = $('cs_wb_status');
            const mode = window.__wbListMode || 'local';
            const sel = [...document.querySelectorAll('input[name="cs_wb_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { if (st) st.textContent = '请先在上方勾选要删除的世界书'; return; }
            // 确认在拿锁前
            let ok;
            if (mode === 'cloud') {
                ok = await csConfirm('⚠ 永久删除云端全局世界书', `将永久删除云端全局世界书：<b>${sel.map(escapeHtml).join('、')}</b>。<br>删除后无法直接找回，确定删除「${sel.length}」个吗？`);
            } else {
                ok = await csConfirm('⚠ 删除本地全局世界书', `将删除本地全局世界书：<b>${sel.map(escapeHtml).join('、')}</b>。<br>若未上传备份将无法找回，确定删除「${sel.length}」个吗？`);
            }
            if (!ok) { if (st) st.textContent = '已取消'; return; }
            if (st) st.textContent = '删除中…';
            const __lockTok = __csTryBusy('op_10466');
            if (!__lockTok) { if (st) st.textContent = '已有同步在进行中，稍后再试'; return; }
            try {
                showBusy(0, sel.length, mode === 'cloud' ? '删除云端世界书' : '删除本地世界书');
                // 批量删除世界书时，本地删的确认弹窗已在上方一次性取得同意，临时接管 ST 删除可能的确认(它可能弹)。
                const P = window.Popup || Popup;
                const origConfirm = P && P.show && P.show.confirm ? P.show.confirm.bind(P.show) : null;
                const origPopupConfirm = P && P.confirm ? P.confirm.bind(P) : null;
                if (origConfirm) P.show.confirm = () => Promise.resolve(1 /* AFFIRMATIVE=确定 */);
                else if (origPopupConfirm) P.confirm = () => true;
                const r = await deleteSelectedWorldbooks(sel, mode);
                if (origConfirm) P.show.confirm = origConfirm;
                else if (origPopupConfirm) P.confirm = origPopupConfirm;
                const failTxt = r && r.failReasons && r.failReasons.length ? `，失败 ${r.fail}（${r.csShortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : (r && r.fail ? `，失败 ${r.fail}` : '');
                if (st) __csSetStatus(st, `删除完成：成功 ${r ? r.ok : 0} / 共 ${sel.length}${failTxt}`, (r && r.fail) ? 'err' : 'ok');
                for (const k of Object.keys(__dirEntryCache)) delete __dirEntryCache[k];
            window.__renderWorldbookList && window.__renderWorldbookList(mode === 'cloud' ? 'cloud' : 'local');
            } finally { __csReleaseBusy(__lockTok); }
        });
        // 删除双端全局世界书（0.12.99）：本地 deleteWorldInfo + 云端 worldbooks/名.json 一并删。
        $('cs_wb_del_both')?.addEventListener('click', async () => {
            const st = $('cs_wb_status');
            const mode = window.__wbListMode || 'local';
            const sel = [...document.querySelectorAll('input[name="cs_wb_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { if (st) st.textContent = '请先在上方勾选要删除的世界书'; return; }
            if (!csConfigured()) {
                if (st) __csSetStatus(st, '⚠ 未完成连接配置(token+仓库)，无法删除云端。请先配置；只想删本地请用上方「删除选中世界书」', 'err');
                return;
            }
            const shown = sel.length > 8 ? sel.slice(0, 5).map(escapeHtml).join('、') + ` 等共 ${sel.length} 个` : sel.map(escapeHtml).join('、');
            const ok = await csConfirm('⚠ 永久删除双端全局世界书', `将<b>同时删除本地与云端</b>的全局世界书：<b>${shown}</b><br>` +
                `· 本地：deleteWorldInfo（独立全局世界书文件）<br>` +
                `· 云端：worldbooks/角色名.json<br>` +
                `<span style="color:#e66">仅一端存在的自动删存在端、另一端跳过。双端均无法找回，确定删除「${sel.length}」个吗？</span>`);
            if (!ok) { if (st) st.textContent = '已取消'; return; }
            if (st) st.textContent = '双端删除中…';
            const __lockTok = __csTryBusy('op_10501');
            if (!__lockTok) { if (st) st.textContent = '已有同步在进行中，稍后再试'; return; }
            try {
                showBusy(0, sel.length, '删除双端世界书');
                // 本地 deleteWorldInfo 可能需要确认(官方删除可能弹) → 临时接管确认弹窗
                const P = window.Popup || Popup;
                const origConfirm = P && P.show && P.show.confirm ? P.show.confirm.bind(P.show) : null;
                const origPopupConfirm = P && P.confirm ? P.confirm.bind(P) : null;
                if (origConfirm) P.show.confirm = () => Promise.resolve(1);
                else if (origPopupConfirm) P.confirm = () => true;
                let r;
                try { r = await deleteBothSidesWorldbooks(sel); }
                finally {
                    if (origConfirm) P.show.confirm = origConfirm;
                    else if (origPopupConfirm) P.confirm = origPopupConfirm;
                }
                const noteParts = [];
                if (r.skipLocal.length) noteParts.push(`仅云端 ${r.skipLocal.length} 跳过本地`);
                if (r.skipCloud.length) noteParts.push(`仅本地 ${r.skipCloud.length} 跳过云端`);
                const failTxt = r.fail.length ? `，失败 ${r.fail.length}（${r.fail.map((x) => `${escapeHtml(x.name)}:${escapeHtml(x.reason)}`).join('、')}）` : '';
                if (st) __csSetStatus(st, `双端删除完成：成功 ${r.ok} / 共 ${sel.length}${noteParts.length ? '；' + noteParts.join('；') : ''}${failTxt}`, r.fail.length ? 'err' : 'ok');
                for (const k of Object.keys(__dirEntryCache)) delete __dirEntryCache[k];
                window.__renderWorldbookList && window.__renderWorldbookList(mode === 'cloud' ? 'cloud' : 'local');
            } finally { __csReleaseBusy(__lockTok); }
        });
        if (window.__renderWorldbookList) window.__renderWorldbookList('local');
        // 删除选中文件：删除对象随当前列表视图（本地视图→删本地，云端视图→删云端）
        $('cs_del_sel')?.addEventListener('click', async () => {
            const st = $('cs_delete_status');
            const mode = window.__csListMode || 'local';
            const sel = [...document.querySelectorAll('input[name="cs_role_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { if (st) st.textContent = '请先在上方勾选要删除的文件'; return; }
            // 0.13.0 卡级：勾的是「卡键」→ 只删选中的那几张卡，同名卡的另一张不连坐
            const items = sel.map((k) => {
                const kk = __parseCardKey(k);
                if (!kk || !kk.name) return null;
                return { name: kk.name, avatar: kk.avatar || '', cardId: kk.cardId || '', label: kk.avatar ? __labelForCard(kk.name, kk.avatar) : kk.name };
            }).filter(Boolean);
            if (!items.length) { if (st) st.textContent = '（选中的卡已经不在本地了，点上面「本地角色」刷新一下）'; return; }
            const selTxt = items.map((x) => escapeHtml(x.label)).join('、');
            // 确认在拿锁之前进行，避免「弹窗等待期间持锁」卡住后续所有同步
            let ok;
            if (mode === 'cloud') {
                ok = await csConfirm('⚠ 永久删除云端卡', `将从云端永久删除：<b>${selTxt}</b><br>只删选中的这 <b>${items.length}</b> 张卡（卡文件 + 它自己的世界书；同名卡的另一张不受影响；聊天不跟着删）。<br>删除后无法直接找回，确定吗？`);
            } else {
                ok = await csConfirm('⚠ 删除本地卡', `将删除本地卡：<b>${selTxt}</b> 及其全部聊天。<br>若还没上传备份，将无法找回，确定删除「${items.length}」张吗？`);
            }
            if (!ok) { if (st) st.textContent = '已取消'; return; }
            if (st) st.textContent = '删除中…';
            const __lockTok = __csTryBusy('op_10549');
            if (!__lockTok) { if (st) st.textContent = '已有同步在进行中，稍后再试'; return; }
            try {
                showBusy(0, items.length, mode === 'cloud' ? '删除云端' : '删除本地');
                let okCount = 0, failCount = 0; const failed = [];
                // ⚠️ ST 官方 deleteCharacter 会在「处于临时聊天」时对【每个】被删角色各弹一次
                //   「您当前处于临时聊天中…将丢失未保存的消息」确认框（script.js:10773 inTempChat）。
                //   批量删除已在下方 csConfirm 取得用户一次性同意，故遍历期间临时接管确认弹窗：
                //   让官方这次临时聊天提示自动通过，避免「删 N 个角色弹 N 次窗」。
                //   仅接管本次批量遍历；结束后立即恢复，不影响其它弹窗。被删的是所选角色，与当前临时聊天无关，不会丢其消息。
                const P = window.Popup || Popup;
                const origConfirm = P && P.show && P.show.confirm ? P.show.confirm.bind(P.show) : null;
                const origPopupConfirm = P && P.confirm ? P.confirm.bind(P) : null;
                if (origConfirm) P.show.confirm = () => Promise.resolve(1 /* AFFIRMATIVE=确定 */);
                else if (origPopupConfirm) P.confirm = () => true;
                for (let i = 0; i < items.length; i++) {
                    const it = items[i];
                    showBusy(i + 1, items.length, mode === 'cloud' ? '删除云端' : '删除本地', it.name);
                    try {
                        if (mode === 'cloud') {
                            // 有 cardId → 只删那一张卡；老数据行（无 cardId）→ 仍按整名字删（与旧行为一致）
                            if (it.cardId) await deleteCharFromCloud(it.name, true, { cardId: it.cardId });
                            else await deleteCharFromCloud(it.name, true);
                        } else await deleteLocalCharacter(it.name, true, true, it.avatar); // 批量: 静默(已有汇总提示)
                        okCount++;
                    }
                    catch (e) { failCount++; failed.push(it.label); console.warn('[chat-sync] 删除失败', it.label, e); }
                }
                if (origConfirm) P.show.confirm = origConfirm;
                else if (origPopupConfirm) P.confirm = origPopupConfirm;
                if (st) __csSetStatus(st, `删除完成：成功 ${okCount}，失败 ${failCount}${failed.length ? `（${failed.join('、')}）` : ''}`, failCount ? 'err' : 'ok');
                window.__renderRoleMultiList && window.__renderRoleMultiList(mode === 'cloud' ? 'cloud' : 'local');
            } finally { __csReleaseBusy(__lockTok); }
        });
        // 删除双端（0.12.97）：本地(卡+全部聊天+绑定世界书[未被其他角色引用时]) 与 云端(sync/名/ 整目录) 一并删。
        // 口径(用户确认)：每角色先本地后云端；任一端失败即计入失败点名，不中断其余角色。
        $('cs_del_both')?.addEventListener('click', async () => {
            const st = $('cs_delete_status');
            const mode = window.__csListMode || 'local';
            const sel = [...document.querySelectorAll('input[name="cs_role_sel"]:checked')].map((c) => c.value);
            if (!sel.length) { if (st) st.textContent = '请先在上方勾选要删除的角色'; return; }
            // 防呆：双端删除依赖云端可用。未配置则阻止并指引(否则会出现"本地删了云端没删"的假双删)。
            if (!csConfigured()) {
                if (st) __csSetStatus(st, '⚠ 未完成连接配置(token+仓库)，无法删除云端。请先配置；只想删本地请用上方「删除选中」', 'err');
                return;
            }
            // 0.13.0 卡级：勾的是「卡键」——同名卡只删勾中的那张；整名字删除只在勾了老数据行(无 cardId)时发生
            const items = sel.map((k) => {
                const kk = __parseCardKey(k);
                if (!kk || !kk.name) return null;
                return { name: kk.name, avatar: kk.avatar || '', cardId: kk.cardId || '', legacy: !!kk.legacy, label: kk.avatar ? __labelForCard(kk.name, kk.avatar) : kk.name };
            }).filter(Boolean);
            if (!items.length) { if (st) st.textContent = '（选中的卡已经不在本地了，点上面「本地角色」刷新一下）'; return; }
            const anyLegacy = items.some((x) => !x.cardId && !x.avatar);
            const shown = items.length > 8 ? items.slice(0, 5).map((x) => escapeHtml(x.label)).join('、') + ` 等共 ${items.length} 个` : items.map((x) => escapeHtml(x.label)).join('、');
            const ok = await csConfirm('⚠ 永久删除双端卡', `将<b>同时删除本地与云端</b>：<b>${shown}</b><br>` +
                `· 本地：角色卡 + 全部聊天记录 + 绑定世界书（绑定世界书仅当未被其它角色引用时删除，被引用则保留并提示）<br>` +
                `· 云端：只删这些卡对应的卡片文件${anyLegacy ? '（含老数据行的整目录保留语义）' : '（同名卡的另一张不受影响）'}；聊天不跟着删<br>` +
                `<span style="color:#e66">本地聊天记录会一并删除、云端卡片备份删除后无法找回，确定删除「${items.length}」张吗？</span>`);
            if (!ok) { if (st) st.textContent = '已取消'; return; }
            if (st) st.textContent = '双端删除中…';
            const __lockTok = __csTryBusy('op_10609');
            if (!__lockTok) { if (st) st.textContent = '已有同步在进行中，稍后再试'; return; }
            try {
                showBusy(0, sel.length, '删除双端');
                let okCount = 0, failCount = 0; const failed = []; const notes = [];
                for (let i = 0; i < items.length; i++) {
                    const it = items[i];
                    const name = it.name;
                    showBusy(i + 1, items.length, `删除双端 ${it.label}`, it.label);
                    const reasons = [];
                    try {
                        // ── 本地：先删角色(卡+全部聊天)，成功后再处理绑定世界书 ──
                        const localChar = it.avatar ? __charByAvatar(it.avatar) : (getContext().characters || []).find((c) => c && String(c.name) === String(name));
                        const boundW = localChar && localChar.data && localChar.data.extensions ? String(localChar.data.extensions.world || '') : '';
                        let localOk = true;
                        if (!localChar) { reasons.push('本地无(跳过)'); }
                        else {
                            localOk = await deleteLocalCharacter(name, true, true, it.avatar); // 静默: 已有汇总, 且内部已接管临时聊天确认
                            if (!localOk) reasons.push('本地删除失败');
                        }
                        // ── 绑定世界书连带：角色已删，重查是否仍被其它角色引用 ──
                        if (localOk && boundW) {
                            if (isWorldbookBound(boundW)) { notes.push(`绑定世界书「${boundW}」仍被其它角色引用，已保留`); }
                            else if (Array.isArray(world_names) && world_names.includes(boundW)) {
                                try { await deleteWorldInfo(boundW); }
                                catch (e) { notes.push(`本地绑定世界书「${boundW}」删除失败：${(e && e.message) || e}（可去世界书面板单独删）`); }
                            }
                        }
                        // ── 云端：整目录删（silent，汇总由本行给）──
                        let cloudOk = true;
                        try {
                            const cr = it.cardId ? await deleteCharFromCloud(name, true, { cardId: it.cardId }) : await deleteCharFromCloud(name, true);
                            if (cr && cr.unconfigured) { cloudOk = false; reasons.push('云端未配置'); }
                            else if (cr && cr.missing) { reasons.push('云端无(跳过)'); }
                            else if (cr && cr.deleted === 0) { cloudOk = false; reasons.push('云端删除失败(文件全部删除未成功)'); }
                        } catch (e) { cloudOk = false; reasons.push('云端删除失败:' + ((e && e.message) || e)); }
                        if (localOk && cloudOk) okCount++;
                        else { failCount++; failed.push(reasons.length ? `${it.label}(${reasons.join(';')})` : it.label); }
                    } catch (e) { failCount++; failed.push(`${it.label}(${(e && e.message) || e})`); console.warn('[chat-sync] 双端删除失败', it.label, e); }
                }
                if (st) st.textContent = `双端删除完成：成功 ${okCount}，失败 ${failCount}${failed.length ? `（${failed.join('、')}）` : ''}${notes.length ? '；' + notes.join('；') : ''}`;
                // 清云端目录/差异缓存避免徽章幽灵残留，再重渲染当前视图
                for (const k of Object.keys(__dirEntryCache)) { if (k === 'sync' || k.startsWith('sync/')) delete __dirEntryCache[k]; }
                for (const k of Object.keys(__diffCache)) { if (k === 'sync' || k.startsWith('sync/')) delete __diffCache[k]; }
                window.__renderRoleMultiList && window.__renderRoleMultiList(mode === 'cloud' ? 'cloud' : 'local');
            } finally { __csReleaseBusy(__lockTok); }
        });
        $('cs_chk_open')?.addEventListener('change', (e) => { settings.autoSyncOnOpen = e.target.checked; saveSettingsDebounced(); });
        // 切换角色/聊天自动推送开关
        $('cs_chk_switch')?.addEventListener('change', (e) => { settings.autoSyncOnSwitch = e.target.checked; saveSettingsDebounced(); });
        $('cs_chk_send')?.addEventListener('change', (e) => { settings.autoSyncOnSend = e.target.checked; saveSettingsDebounced(); });
        $('cs_chk_reply')?.addEventListener('change', (e) => { settings.autoSyncOnReply = e.target.checked; saveSettingsDebounced(); });
        // 0.12.100 可填秒数: 无重roll判定窗口(1-600, 非法回落20)
        $('cs_reply_wait')?.addEventListener('change', (e) => {
            let v = Math.round(Number(e.target.value));
            if (!Number.isFinite(v) || v < 1 || v > 600) { v = 20; e.target.value = 20; }
            settings.autoSyncReplyWaitSec = v; saveSettingsDebounced();
        });
    }

    // 挂到扩展设置面板（幂等：已存在则直接渲染，不重复创建）
    function ensurePanel() {
        const container = document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
        if (!container) return;
        let div = document.getElementById('chat_sync_settings');
        if (!div) {
            div = document.createElement('div');
            div.id = 'chat_sync_settings';
            div.className = 'extension-settings';
            container.appendChild(div);
        }
        injectSettingsCss();
        renderSettingsPanel();
    }

    // ===== 面板卡片样式（参照余温工具箱的卡片化折叠块：主题变量 + 圆角 + hover，差异化非搬运）=====
    const CHAT_SYNC_CSS = `
    .cs-card { border:1px solid var(--SmartThemeBorderColor); border-left:3px solid var(--SmartThemeQuoteColor); border-radius:12px; overflow:hidden; background:rgba(255,255,255,0.03); margin-top:10px; }
    #cs_float_win .cs-card { margin-top:0; border:0; background:transparent; }
    .cs-card.cs-last { margin-bottom:28px; }
    .cs-fold > summary { display:flex; align-items:center; gap:8px; padding:9px 12px; cursor:pointer; user-select:none; font-size:13px; font-weight:700; color:var(--SmartThemeBodyColor, inherit); background:rgba(255,255,255,0.03); border-bottom:1px solid var(--SmartThemeBorderColor); list-style:none; outline:none; }
    .cs-fold > summary::-webkit-details-marker { display:none; }
    .cs-fold > summary::after { content:'▸'; transition:transform .18s ease; opacity:.7; font-size:13px; margin-left:auto; line-height:1; }
    .cs-fold[open] > summary::after { transform:rotate(90deg); }
    .cs-fold > summary:hover { filter:brightness(1.08); }
    .cs-ico { font-size:13px; color:var(--SmartThemeQuoteColor); opacity:.85; }
    .cs-body { padding:10px 12px; }
    .cs-label { display:block; margin-bottom:4px; font-size:.88em; font-weight:600; color:var(--SmartThemeBodyColor,var(--grey_color)); opacity:.9; }
    .cs-hint { font-size:.78em; color:var(--SmartThemeBodyColor,var(--grey_color)); opacity:.82; line-height:1.5; margin:4px 0 0; } /* 0.12.136 提示字号 .72→.78 可读性(仍小于正文保持层级) */
    /* 0.13.31 说明折叠：一行小字（视觉小、热区 24+；点开才见三行 + ⚠） */
    .cs-tellbtn { display:inline-flex; align-items:center; gap:3px; margin:2px 0 0; padding:4px 8px; border:0; background:transparent; box-shadow:none; color:var(--SmartThemeBodyColor,var(--grey_color)); opacity:.85; font-size:12px; line-height:1.4; cursor:pointer; border-radius:6px; text-align:left; }
    .cs-tellbtn:hover { opacity:1; background:rgba(128,128,128,.12); }
    .cs-tellbtn:focus-visible { outline:1px solid var(--SmartThemeBorderColor,#666); }
    .cs-ok { color:#6fce6f !important; }   /* 0.12.136 成功状态统一色 */
    .cs-err { color:#e66 !important; }     /* 0.12.136 失败状态统一色(替换散落的内联 #e66) */
    .cs-stack { margin-top:6px; } .cs-stack-sm { margin-top:4px; } /* 0.12.136 间距两档 */
    .cs-sep { height:1px; background:var(--SmartThemeBorderColor); margin:9px 0; }
    .cs-role-item { display:flex; align-items:center; gap:6px; padding:1px 4px; cursor:pointer; border-radius:3px; }
    .cs-role-item:hover { background:var(--SmartThemeBlurTintColor,rgba(0,0,0,.08)); } /* 0.12.136 归并重复的 hover 定义 */
    .cs-role-item span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:.85em; }
    .cs-role-item input { transform:scale(.85); flex:none; }
    .cs-group-title { font-size:.78em; font-weight:700; color:var(--SmartThemeBodyColor,var(--grey_color)); margin:6px 0 3px; }
    .cs-row { display:flex; gap:8px; align-items:center; }
    /* 0.12.103 操作/删除按钮行内均分等宽(仅打 cs-eq 的按钮参与): 上传/导入 与 删除选中/双端 两行按钮等宽铺满, 上下行右缘对齐成列; 过滤chips(.cs-flt)不加不受影响 */
    .cs-row > button.cs-eq { flex:1 1 0; min-width:0; white-space:nowrap; }
    .cs-btn { padding:3px 10px; border-radius:8px; border:1px solid var(--SmartThemeBorderColor); background:rgba(255,255,255,0.05); color:var(--SmartThemeBodyColor, inherit); cursor:pointer; font-size:.85em; transition:filter .15s ease; }
    .cs-btn:hover { filter:brightness(1.15); }
    .cs-btn.cs-primary { border-color:var(--SmartThemeQuoteColor); color:var(--SmartThemeQuoteColor); }
    /* 0.13.30 一键部署命令块：等宽小字、整行铺满、可换行（长 URL 手机不横溢）；点击＝复制
       0.13.32：一条变两条（Windows 那条 / 手机那条），每条带一枚平台小标签 —— 点哪条复制哪条 */
    .cs-btn.cs-btn-cmd { display:block; width:100%; box-sizing:border-box; text-align:left; white-space:normal; word-break:break-all; font-family:monospace; font-size:.72em; line-height:1.55; padding:6px 8px; }
    .cs-btn.cs-btn-cmd + .cs-btn.cs-btn-cmd { margin-top:4px; }
    .cs-cmd-tag { display:inline-block; margin-right:6px; padding:0 5px; border-radius:6px; border:1px solid var(--SmartThemeBorderColor,#444); background:rgba(128,128,128,.14); font-size:.95em; white-space:nowrap; }
    .cs-current { font-size:.9em; color:var(--SmartThemeBodyColor,inherit); }
    /* 0.13.30 危险红跟主题走：旧值 #ff8787 硬编码，浅色主题下与卡片底只有 2.32:1（正文/控件需 ≥3.0）。
       与主题正文色混合 ⇒ 深色主题混出浅红、浅色主题混出深红，一个公式两边都够对比度（同余温商店 -ink 那套）。
       :root 这一层 = ST 自己声明 --SmartTheme* 的那一层（style.css 的 :root + 主题走 documentElement 内联）。
       实测（家族口径/复合口径）：浅色 7.11 / 5.59（弹窗 4.77）；深色 9.82 / 8.26 —— 改前 2.32 / 1.82 与 7.12 / 5.99（读数与三档几何见 CF后端-M2进展.md §17）。 */
    :root { --cs-danger-ink: color-mix(in srgb, #ff8787 35%, var(--SmartThemeBodyColor, #e1e1e1)); }
    .cs-danger { border:1px solid #a33; border-radius:10px; padding:8px 10px; background:rgba(170,51,51,.08); }
    .cs-danger-title { color:var(--cs-danger-ink); font-weight:600; font-size:.88em; display:flex; align-items:center; gap:6px; margin-bottom:4px; }
    .cs-btn.cs-danger-btn { border-color:#a33; color:var(--cs-danger-ink); background:rgba(170,51,51,.15); font-weight:400 !important; }
    .cs-btn.cs-danger-btn:hover { filter:brightness(1.2); }
    /* 刷新按钮配色：本地=绿 / 云端=蓝（用户要求与 emoji 一样有辨识色） */
    .cs-btn.cs-btn-local { color:#6fce6f; border-color:rgba(111,206,111,.55); }
    .cs-btn.cs-btn-cloud { color:#6fb7f0; border-color:rgba(111,183,240,.55); }
    .cs-cln-row .cs-cln-size { color:#e8a44c; font-size:.95em; font-weight:700; }
    .cs-cln-row .cs-cln-date { color:var(--SmartThemeBodyColor,var(--grey_color)); opacity:.65; }
    .cs-cln-modal { display:flex; width:min(940px,94vw); height:min(640px, calc(100vh - 24px)); height:min(640px, calc(100dvh - 24px)); background:var(--SmartThemeBlurTintColor,#1b1b1b); border:1px solid var(--SmartThemeBorderColor,#333); border-radius:12px; overflow:hidden; box-shadow:0 8px 32px rgba(0,0,0,.5); }
    @media (max-width: 700px) { .cs-cln-modal { flex-direction:column; height:calc(100vh - 24px); height:calc(100dvh - 24px); } .cs-cln-left { flex:none; max-height:48%; } .cs-cln-right { flex:1; border-left:none; border-top:1px solid var(--SmartThemeBorderColor,#333); } }
    .cs-cln-left { flex:1.5; display:flex; flex-direction:column; overflow:hidden; padding:0; position:relative; }
    .cs-cln-right { flex:1; display:flex; flex-direction:column; border-left:1px solid var(--SmartThemeBorderColor,#333); min-width:0; }
    .cs-cln-ptitle { margin-bottom:8px; font-size:.85em; line-height:1.6; }
    .cs-role-avatar { width:30px; height:30px; border-radius:50%; object-fit:cover; flex:none; background:rgba(128,128,128,0.16); border:1px solid var(--SmartThemeBorderColor,#333); }
    .cs-role-avatar.cs-av-ph { display:inline-flex; align-items:center; justify-content:center; font-size:.9em; opacity:.55; }
    .cs-cln-tag { flex:none; font-size:.68em; line-height:1.6; padding:0 5px; border-radius:999px; border:1px solid rgba(128,128,128,.45); opacity:.85; white-space:nowrap; }
    .cs-cln-tag-warn { color:#e6b34d; border-color:rgba(230,179,77,.6); cursor:pointer; }
    .cs-key-chip { flex:none; font-size:.72em; line-height:1.5; padding:0 3px; border-radius:4px; border:1px solid rgba(126,200,255,.55); color:#7ec8ff; background:rgba(126,200,255,.08); }
    .cs-key-chip-warn { border-color:rgba(230,179,77,.6); color:#e6b34d; background:rgba(230,179,77,.08); }
    .cs-cln-ptext { white-space:pre-wrap; word-break:break-word; font-size:.85em; line-height:1.7; color:var(--SmartThemeBodyColor,#e1e1e1); }
    /* 预览正文格式着色: 与聊天页同款主题变量(斜体/引用/下划线) */
    .cs-cln-ptext em.cs-prev-em { color: var(--SmartThemeEmColor, #7f9cf5); font-style: italic; }
    .cs-cln-ptext .cs-prev-q { color: var(--SmartThemeQuoteColor, #f0a35e); }
    .cs-cln-ptext u.cs-prev-u { color: var(--SmartThemeUnderlineColor, inherit); }
    #cs_user_modal em.cs-prev-em { color: var(--SmartThemeEmColor, #7f9cf5); font-style: italic; }
    #cs_user_modal .cs-prev-q { color: var(--SmartThemeQuoteColor, #f0a35e); }
    #cs_user_modal u.cs-prev-u { color: var(--SmartThemeUnderlineColor, inherit); }
    /* 楼层正文块: 用户/AI 消息分别铺主题消息色调(同聊天页) */
    .cs-cln-fl { border-radius: 10px; padding: 10px 12px; }
    .cs-cln-fl-user { background: var(--SmartThemeUserMesBlurTintColor, transparent); }
    .cs-cln-fl-ai { background: var(--SmartThemeAiMesBlurTintColor, transparent); }
    .cs-cln-mrow.cs-cln-active { background:rgba(111,183,240,.15); border-radius:4px; }
    /* 回顶部浮动按钮: 滚过一屏才出现, 平滑回顶 */
    .cs-top-fab { position:absolute; right:14px; bottom:14px; z-index:4; display:none; padding:6px 16px; border-radius:999px; border:1px solid var(--SmartThemeBorderColor,#555); background:rgba(22,22,26,.88); color:var(--SmartThemeBodyColor,#eee); cursor:pointer; font-size:.85em; box-shadow:0 4px 14px rgba(0,0,0,.45); backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px); transition:filter .15s ease; }
    .cs-top-fab:hover { filter:brightness(1.3); }
    .cs-cln-modal .cs-cln-size { color:#e8a44c; font-weight:700; }
    /* 人设管理·表格行: 每列定宽对齐 */
    .cs-prow { display:flex; align-items:center; gap:10px; padding:2px 4px; }
    .cs-prow:hover { background:rgba(128,128,128,0.14); border-radius:3px; }
    .cs-prow .cs-pcol-name { flex:0 1 auto !important; max-width:110px; font-size:.85em; }
    .cs-prow .cs-pcol-count { flex:none !important; font-size:.82em; font-weight:700; color:var(--SmartThemeQuoteColor,#f0a35e); }
    .cs-prow .cs-pcol-desc { flex:1 1 0% !important; min-width:60px; font-size:.78em; opacity:.72; }
    .cs-cln-row { display:flex; align-items:center; gap:6px; padding:2px 4px; border-radius:3px; cursor:pointer; flex-wrap:nowrap; }
    .cs-cln-row:hover { background:var(--SmartThemeBlurTintColor,rgba(0,0,0,.06)); }
    .cs-cln-row .cs-cln-fname { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:.85em; }
    .cs-cln-row .cs-cln-date { white-space:nowrap; opacity:.65; font-size:.7em; }
    .cs-cln-where { flex:none; display:inline-flex; align-items:center; justify-content:center; font-size:.72em; line-height:1.6; padding:0 2px; border-radius:999px; border:1px solid; margin-right:0; box-sizing:border-box; white-space:nowrap; width:4.4em; text-align:center; overflow:hidden; font-weight:600; } /* 0.12.113 恢复固定4.4em(用户刻意: 徽章列对齐); 去margin-right——徽章右边框到开/关chip的空隙=行flex gap(6px)不再叠加 */
    .cs-cln-where .cs-where-diff { flex:none; font-size:1em !important; line-height:inherit; font-family:inherit; font-weight:inherit; color:inherit; margin:0; }
    .cs-chk-btn { flex:none; margin-left:8px; padding:2px 10px; font-size:.8em; font-weight:700; border-radius:999px; border:1px solid rgba(111,183,240,.6); background:rgba(111,183,240,.1); color:var(--SmartThemeBodyColor,#ddd); cursor:pointer; animation:cs_chk_pulse 2.6s ease-in-out infinite; }
    .cs-chk-btn:hover { filter:brightness(1.35); }
    @keyframes cs_chk_pulse { 0%,100% { box-shadow:0 0 0 rgba(111,183,240,.15); } 50% { box-shadow:0 0 9px rgba(111,183,240,.5); } }
    #cs_chk_manual[data-result="newer"] { color:#6fce6f !important; border-color:rgba(111,206,111,.6) !important; }
    #cs_chk_manual[data-result="fail"] { color:#e66 !important; border-color:rgba(230,102,102,.6) !important; }
    #cs_chk_manual[data-result="higher"] { color:#c9b458 !important; border-color:rgba(201,180,88,.6) !important; }
    .cs-upd-btn { padding:2px 6px; font-size:.75em; font-weight:700; margin-left:10px; color:#6fce6f !important; border-color:rgba(111,206,111,.6) !important; background:rgba(111,206,111,.08) !important; animation:cs_upd_pulse 2.4s ease-in-out infinite; }
    @keyframes cs_upd_pulse { 0%,100% { box-shadow:0 0 0 rgba(111,206,111,.3); } 50% { box-shadow:0 0 10px rgba(111,206,111,.4); } }
    .cs-cln-where-both { color:#6fce6f; border-color:rgba(111,206,111,.55); }
    .cs-cln-where-local { color:#c9b458; border-color:rgba(201,180,88,.55); }
    .cs-cln-where-cloud { color:#6fb7f0; border-color:rgba(111,183,240,.55); }
    /* 开/关状态徽章(拓展/酒馆助手): 本地可点击切换, 云端只读(数据来自云端记录) */
    .cs-cln-en { flex:none; display:inline-flex; align-items:center; margin-left:0; padding:0 8px; font-size:.72em; font-weight:700; border-radius:999px; border:1px solid; line-height:1.6; font-family:inherit; background:transparent; cursor:pointer; } /* 0.12.113 去margin-left: 徽章与开关空隙=行gap统一 */
    .cs-cln-en[data-on="1"] { color:#6fce6f; border-color:rgba(111,206,111,.55); }
    .cs-cln-en[data-on="0"] { color:#c9b458; border-color:rgba(201,180,88,.55); }
    .cs-cln-en:hover { filter:brightness(1.3); }
    /* 内容差异徽章: 同步时会跳过的引用与本地/云端新的一眼可见 */
    .cs-diff-badge { flex:none; font-size:.7em; padding:1px 6px; border-radius:8px; border:1px solid; margin-left:5px; opacity:.95; }
    .cs-diff-badge[data-diff="same"] { color:#6fce6f; border-color:rgba(111,206,111,.55); }
    .cs-diff-badge[data-diff="local"] { color:#6fb7f0; border-color:rgba(111,183,240,.55); }
    .cs-diff-badge[data-diff="cloud"] { color:#f0a35e; border-color:rgba(240,163,94,.55); }
    .cs-diff-badge[data-diff="diff"] { color:#e66; border-color:rgba(230,102,102,.55); }
    .cs-where-diff { flex:none !important; font-weight:700; margin-left:4px; color:inherit; }
    .cs-cln-where ~ .cs-where-diff { margin-left:2px; }
    .cs-where-diff[data-where-diff="cloud"] { color:#f0a35e; }
    .cs-where-diff[data-where-diff="local"] { color:#6fb7f0; }
    .cs-where-diff[data-where-diff="same"] { color:#6fce6f; }
    .cs-cln-mbar { display:flex; flex-direction:column; gap:6px; padding:8px 10px; border-bottom:1px solid var(--SmartThemeBorderColor,#333); background:rgba(128,128,128,0.08); }
    .cs-cln-mbar-title { font-size:.88em; font-weight:700; }
    .cs-cln-mbar-title small { font-weight:400; opacity:.65; font-size:.85em; }
    .cs-cln-mbar-btns { display:flex; gap:8px; flex-wrap:wrap; }
    .cs-cln-modal .cs-cln-mrow { display:flex; align-items:center; gap:6px; padding:2px 4px; border-radius:3px; cursor:pointer; }
    .cs-cln-modal .cs-cln-mrow:hover { background:rgba(128,128,128,0.14); }
    .cs-cln-modal .cs-cln-mrow .cs-cln-fname { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:.85em; }
    /* 弹窗挂在 body 下，吃不到 作用域 → 按钮/输入样式单独给（否则白底灰字原生样式） */
    .cs-cln-modal .cs-btn { padding:3px 10px; border-radius:8px; border:1px solid var(--SmartThemeBorderColor); background:rgba(255,255,255,0.05); color:var(--SmartThemeBodyColor, inherit); cursor:pointer; font-size:.85em; transition:filter .15s ease; }
    .cs-cln-modal .cs-btn:hover:not(:disabled) { filter:brightness(1.25); }
    .cs-cln-modal .cs-btn:disabled { opacity:.4; cursor:not-allowed; }
    .cs-cln-modal .cs-btn.cs-danger-btn { border-color:#a33; color:var(--cs-danger-ink); background:rgba(170,51,51,.2); }
    .cs-cln-modal .text_pole { background:rgba(0,0,0,.25); border:1px solid var(--SmartThemeBorderColor,#555); border-radius:6px; color:var(--SmartThemeBodyColor,#eee); padding:2px 6px; font-size:.85em; }
    .cs-cln-fnav { flex:none; display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 12px 6px; border-bottom:1px solid var(--SmartThemeBorderColor,#333); background:linear-gradient(var(--SmartThemeBlurTintColor,#1b1b1b), var(--SmartThemeBlurTintColor,#1b1b1b)), rgb(22,22,26); box-shadow:0 2px 8px rgba(0,0,0,.3); }
    /* 正文独立滚动区: 导航物理固定在其上方, 不依赖 sticky */
    .cs-cln-fbody { flex:1; min-height:0; overflow:auto; padding:12px; overscroll-behavior:contain; -webkit-overflow-scrolling:touch; }
    .cs-cln-fnum { font-size:.82em; font-weight:700; opacity:.9; white-space:nowrap; }
    /* 0.12.12: 整个面板板块不透明白: 面板/卡/全部文字固色深底浅字, 彻底不依赖主题半透明 */
    #chat_sync_settings, #cs_float_win, #cs_quick_float, .cs-cln-modal { color:var(--SmartThemeBodyColor, inherit); }
    #chat_sync_settings small, #cs_float_win small, #cs_quick_float small, .cs-cln-modal small { color:var(--SmartThemeBodyColor, inherit); opacity:.75; }
    /* 0.12.136 原重复 hover(.cs-role-item:hover 0.18)删除——上方统一为 BlurTint .08 */
    /* 0.12.11: 面板内所有原生控件统一深色(浅色主题下 .text_pole/select/checkbox 原生就是白色, 一并压掉) */
    #chat_sync_settings .text_pole, #cs_float_win .text_pole, #cs_quick_float .text_pole, .cs-cln-modal .text_pole, #chat_sync_settings select, #cs_float_win select, #cs_quick_float select, .cs-cln-modal select, #chat_sync_settings input[type='text'], #cs_float_win input[type='text'], #cs_quick_float input[type='text'], .cs-cln-modal input[type='text'], #chat_sync_settings input[type='password'], #cs_float_win input[type='password'], #cs_quick_float input[type='password'], .cs-cln-modal input[type='password'], #chat_sync_settings textarea, #cs_float_win textarea, #cs_quick_float textarea, .cs-cln-modal textarea { background:rgba(255,255,255,0.05); color:var(--SmartThemeBodyColor, inherit); border:1px solid var(--SmartThemeBorderColor); border-radius:8px; padding:3px 8px; }
    #chat_sync_settings select, #cs_float_win select, #cs_quick_float select, .cs-cln-modal select { color-scheme:dark; }
    #chat_sync_settings select option, #cs_float_win select option, #cs_quick_float select option, .cs-cln-modal select option { background:var(--SmartThemeBlurTintColor,rgba(0,0,0,0.08)); color:var(--SmartThemeBodyColor, inherit); }
    /* 0.12.59 槽位自定义列表(替代原生 select 弹出层: hover 对比度固定, 文字永远清楚) */
    .cs-slot-item { display:flex; align-items:center; gap:6px; padding:2px 6px; border-radius:4px; cursor:pointer; font-size:.78em; color:var(--SmartThemeBodyColor, inherit); }
    .cs-slot-item:hover { background:rgba(128,128,128,0.18); }
    .cs-slot-item.cs-slot-cur { background:rgba(240,163,94,0.16); color:var(--SmartThemeQuoteColor,#f0a35e); font-weight:600; }
    .cs-slot-del { cursor:pointer; opacity:.75; font-size:.85em; padding:0 2px; flex:none; }
    .cs-slot-del:hover { opacity:1; color:var(--SmartThemeQuoteColor,#f0a35e); }
    #chat_sync_settings input[type='checkbox'], #cs_float_win input[type='checkbox'], #cs_quick_float input[type='checkbox'], .cs-cln-modal input[type='checkbox'] { accent-color:var(--SmartThemeQuoteColor,#f0a35e); }

    /* 0.12.35: 弹窗当前预览行 → 外面列表持久标记(橙色淡底) */
    .cs-cln-row.cs-cln-current { background: rgba(128, 128, 128, 0.16); border-radius: 4px; }
    /* 0.12.28: 手机端嵌套滚动(touch-action 声明纵向平移由本容器处理, 防止滑动被外层抽走) */
    .cs-roles, .cs-cln-fbody, #cs_cln_mlist, #cs_cln_preview { touch-action: pan-y; -webkit-overflow-scrolling: touch; }

    /* 0.12.40: 手机窄屏下多按钮弹窗(分支抉择等)换行不截断 */
    .popup .popup-controls { flex-wrap: wrap; row-gap: 8px; column-gap: 10px; }
    .popup .popup-controls .menu_button { white-space: normal; text-align: center; min-width: 0; }
    .popup { max-width: 94vw; max-height: 92vh; overflow-y: auto; }
    /* ★0.13.49 前面楼层切换分支：只做"显隐"——箭头/计数的尺寸/颜色/位置/形状全部沿用原生（同一批原生 class、同一批原生规则）。
       ① 原生只给最后一楼显示（style.css:1351 的 body:not(.swipeAllMessages) 那条 + .mes:not(.swipes_visible) 那条）⇒ 这里只把"我们标记的非最后一楼"从隐藏里放出来；
       ② body:not(.hideAllSwipeButtons) 前缀 = 生成中/酒馆主动藏箭头时本规则自动失效（跟随原生、fail-closed）；
       ③ opacity 需要 !important 是因为原生隐藏规则就用了 !important（opacity:0 !important）；.swipes-counter 的 hover 亮起按原生数值(0.7)补回。 */
    /* ★0.13.61 只跟「真的在生成」走（body.cs-gen-active = 插件自己监听生成事件维护）：
       酒馆的 hideAllSwipeButtons 一旦卡住（生成报错/中断后没摘）会把原生箭头/我们补的箭头/悬浮条一起藏死，
       那不该连累我们自己的控件 —— 我们只在「确实在生成」时藏。 */
    body:not(.cs-gen-active) .mes.cs-branch-swipe:not(.last_mes) :is(.swipe_left, .swipe_right, .swipes-counter) { opacity:.3 !important; visibility:visible; pointer-events:auto; interactivity:auto; }
    body:not(.cs-gen-active) .mes.cs-branch-swipe:not(.last_mes) .swipes-counter.swipe-picker-enabled:hover,
    body:not(.cs-gen-active) .mes.cs-branch-swipe:not(.last_mes) .swipes-counter.swipe-picker-enabled:focus-visible { opacity:.7 !important; }
    /* ★0.13.50 中间楼底部预留：三件套聚到右下角后，正文最后一行可能贴到它们（原生靠"最后一楼的底部预留"避开，中间楼没有）
       ⇒ 按主题给最后一楼的同款量(50px)留白；只加空白，不改颜色/尺寸。选择器用 #chat 前缀压过主题的 documentstyle 规则。 */
    #chat .mes.cs-branch-swipe:not(.last_mes) .mes_block { padding-bottom: 50px; }
    /* ★0.13.51 左箭头字形居中：右箭头（.swipe_right）是 display:flex 居中的；左箭头是 display:block，雪佛龙会贴着自己 25px 框的左缘
       ⇒ 造成"框缝相等但肉眼左缝更宽"的不对称（像素级实测 30px vs 21px）。这里补上同款居中，两侧墨迹才对称。 */
    #chat .mes.cs-branch-swipe:not(.last_mes) .swipe_left { display: flex; align-items: center; justify-content: center; }
    /* ★0.13.52/0.13.53 常驻分支悬浮条（作者：0.13.52"常驻在画面右下角 点击就在当前位置换分支"；0.13.53"太大 弄小一点再小一点 + 放左下角 + 快捷入口里开关"）——
       钉在聊天区左下、输入栏上方；目标 = 视口里可见面积最大的"可切楼"（复用 __csBranchSwipeOk 判据）；
       没有可切目标 ⇒ .cs-hud-off（淡 32% 且不可点）；生成中 body.hideAllSwipeButtons ⇒ 整条隐藏（跟随原生）。
       颜色全走主题变量（浅/深主题都适配）；0.13.53 尺寸再降一档：chevron 13px 视觉 + 10px 内垫 ⇒ 热区 33px（触摸达标），计数器 9px。 */
    #cs_branch_hud { position:fixed; left:14px; top:calc(100vh - 92px); z-index:9400; display:flex; align-items:center; gap:0;
      padding:1px 3px; border-radius:999px; border:1px solid var(--SmartThemeBorderColor,#555);
      background: color-mix(in srgb, var(--SmartThemeBlurTintColor,#1c1c20) 84%, transparent);
      color: var(--SmartThemeBodyColor,#eee); backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px);
      box-shadow:0 4px 14px rgba(0,0,0,.35); opacity:.9; transition:opacity .15s ease; user-select:none; -webkit-user-select:none; }
    #cs_branch_hud.cs-hud-off { opacity:.32; pointer-events:none; }
    body.cs-gen-active #cs_branch_hud { display:none; }   /* ★0.13.61 同上：只跟真生成走，不再被酒馆卡住的类连累 */
    #cs_branch_hud .cs-hud-btn { width:13px; height:13px; font-size:10px; line-height:1; display:flex; align-items:center; justify-content:center;
      cursor:pointer; border-radius:50%; padding:10px; margin:-10px; box-sizing:content-box; opacity:.78; }
    #cs_branch_hud .cs-hud-btn:hover, #cs_branch_hud .cs-hud-btn:focus-visible { opacity:1; background: color-mix(in srgb, var(--SmartThemeQuoteColor,#f0a35e) 20%, transparent); }
    #cs_branch_hud .cs-hud-cnt { min-width:20px; text-align:center; font-size:9px; opacity:.92; font-family:var(--mainFontFamily, inherit); padding:0 1px; white-space:nowrap; }
    `;
    function injectSettingsCss() {
        if (document.getElementById('chat-sync-settings-style')) return;
        const s = document.createElement('style');
        s.id = 'chat-sync-settings-style';
        s.textContent = CHAT_SYNC_CSS;
        document.head.appendChild(s);
    }


    return {
        __diffCache,
        __recheckCache,
        __diffOf,
        __diffMapOf,
        __fillDiffBadges,
        parseRepoInput,
        fetchLogin,
        __csTokenType,
        resolveRepo,
        __fmtBytes,
        __cloudUsage,
        __fillCloudUsage,
        __refreshCurRepoLine,
        csSelfUpdater,
        __csPaintUpdateStatus,
        renderSettingsPanel,
        wirePanelEvents,
        ensurePanel,
        injectSettingsCss,
    };
}
