// UI 弹窗、忙碌进度条、上传冲突抉择与「一键复制脱敏诊断报告」模块
// 严禁包含聊天正文、角色私密内容、令牌/密钥/CF 访问码；所有输出均经 redactSecrets 双重脱敏。

import { redactSecrets, formatDiagReport, getDiagLog } from '../shared/errors.js?b=0.14.0';
import { PLUGIN_VERSION } from '../shared/state.js?b=0.14.0';
import { classifyChatDiff, parseJsonlMessages } from '../core/chat-merge.js?b=0.14.0';
import { stemOf as __stemOf } from '../core/card-identity.js?b=0.14.0';

export const CONFLICT_OVERWRITE = 3001;
export const CONFLICT_SAVE_ELSEWHERE = 3002;
export const CONFLICT_CANCEL = 3003;

export function __csCloudChatRevision(cloud) {
    return cloud ? (cloud.manifestText ?? cloud.sha) : null;
}

export function __csVerbOf(msg) {
    const m = String(msg || '');
    for (const v of ['导入', '下载', '拉取', '恢复', '备份', '删除', '更新', '上传']) {
        if (m.indexOf(v) >= 0) return v;
    }
    return '处理';
}

export function __csSetStatus(el, text, kind) {
    if (!el) return;
    if (el.style) el.style.color = '';
    el.classList.remove('cs-ok', 'cs-err');
    if (kind === 'ok') el.classList.add('cs-ok');
    else if (kind === 'err') el.classList.add('cs-err');
    el.textContent = text;
}

export function setStatus(text) {
    const st = typeof document !== 'undefined' && document.getElementById('cs_status');
    if (st) st.textContent = text;
}

export function createDialogsUi(deps) {
    const {
        Popup,
        settings,
        extension_settings,
        getContext,
        escapeHtml,
        csPlatformName,
        csConfigured,
        csIsCF,
        planPushTargets,
        getChatContent,
        getCloudChat,
        getDiagState,
        toastrObj,
    } = deps;

    const toastr = toastrObj || (typeof globalThis !== 'undefined' && globalThis.toastr) || {
        info() {}, success() {}, warning() {}, error() {},
    };

    // ── 顶部悬浮忙碌进度条（1 秒一跳计时 + 批量简洁进度行） ──
    let __csBusyEl = null;
    const CS_TICK_MS = 1000;

    function __csProgPaint(verb, done, total, name) {
        try {
            if (!(total > 0)) { window.__csProgState = null; return; }
            const text = '已' + verb + ' ' + done + '/' + total + (name ? ' · 当前：' + name : '');
            window.__csProgState = { verb, done, total, name: String(name || ''), painted: text };
            const s2 = document.getElementById('cs_cfg2_status');
            if (!s2) return;
            s2.textContent = text;
            s2.style.color = '';
            s2.classList.remove('cs-ok', 'cs-err');
        } catch { }
    }

    function __csProgClear() {
        try {
            const st = window.__csProgState;
            if (!st) return;
            window.__csProgState = null;
            const s2 = document.getElementById('cs_cfg2_status');
            if (s2 && st.painted && String(s2.textContent || '') === st.painted) {
                s2.textContent = '';
                s2.style.color = '';
            }
        } catch { }
    }

    function __csBusyTickPaint() {
        const base = String(window.__csBusyText || '');
        if (!base) return;
        const secs = Math.max(0, (Date.now() - (window.__csBusyT0 || Date.now())) / 1000);
        const txt = base + ' · 已 ' + Math.floor(secs) + ' 秒';
        try { if (__csBusyEl) __csBusyEl.textContent = txt; } catch { }
        try {
            const s2 = document.getElementById('cs_cfg2_status');
            if (s2 && String(s2.textContent || '').startsWith('🔄 ')) {
                s2.textContent = txt;
                s2.style.color = '';
            }
        } catch { }
    }

    function showBusy(page, total, msg, progName) {
        if (!__csBusyEl) {
            __csBusyEl = document.createElement('div');
            __csBusyEl.id = 'cs_busy_bar';
            __csBusyEl.style.cssText = 'position:fixed;top:14px;right:14px;z-index:99999;max-width:320px;'
                + 'background:rgba(20,20,24,.82);color:#eee;padding:8px 14px;font-weight:600;font-size:13px;'
                + 'text-align:left;border-radius:10px;border:1px solid rgba(255,255,255,.15);'
                + 'box-shadow:0 4px 16px rgba(0,0,0,.5);pointer-events:none;';
            document.body.appendChild(__csBusyEl);
            try {
                window.__csBusyT0 = Date.now();
                if (window.__csBusyTick) { clearInterval(window.__csBusyTick); window.__csBusyTick = null; }
                window.__csBusyTick = setInterval(() => { try { __csBusyTickPaint(); } catch { } }, CS_TICK_MS);
            } catch { }
        }
        const label = msg || '同步';
        window.__csBusyText = (total && total > 0)
            ? `🔄 ${label}中：${page}/${total}，请稍后…`
            : `🔄 ${label}中，请稍后…`;
        if (progName !== undefined) __csProgPaint(__csVerbOf(label), page, total, progName);
        __csBusyTickPaint();
    }

    function hideBusy() {
        if (__csBusyEl) { __csBusyEl.remove(); __csBusyEl = null; }
        __csProgClear();
        try {
            if (window.__csBusyTick) { clearInterval(window.__csBusyTick); window.__csBusyTick = null; }
            window.__csBusyText = '';
        } catch { }
        try {
            const s2 = document.getElementById('cs_cfg2_status');
            if (s2 && s2.textContent.startsWith('🔄 ')) { s2.textContent = ''; s2.style.color = ''; }
        } catch { }
    }

    // ── ST/TT 兼容弹窗（确认 / 多选项 / 老聊天归属认领） ──
    function __csPopup() {
        try { if (typeof window !== 'undefined' && window.Popup) return window.Popup; } catch { }
        try { if (typeof Popup !== 'undefined' && Popup) return Popup; } catch { }
        return null;
    }

    async function __csPopupChoice(title, html, buttons, defaultResult) {
        const P = __csPopup();
        if (P && P.show && typeof P.show.confirm === 'function') {
            try {
                return await P.show.confirm(title, html, { defaultResult, okButton: false, cancelButton: false, customButtons: buttons });
            } catch (e) {
                console.warn('[chat-sync] 弹窗异常，按默认项继续', e);
                return defaultResult;
            }
        }
        try {
            return window.confirm(String(title) + '\n' + String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
                ? defaultResult
                : 4999;
        } catch {
            return 4999;
        }
    }

    async function csConfirm(title, html) {
        const P = __csPopup();
        try {
            if (P && typeof P.show?.confirm === 'function') {
                const v = await P.show.confirm(title, html, { defaultResult: 1 });
                return v === 1;
            }
            if (P && typeof P.confirm === 'function') {
                return !!(await P.confirm(title, html));
            }
            return window.confirm(html);
        } catch (e) {
            console.warn('[chat-sync] 弹窗确认异常，按取消处理', e);
            return false;
        }
    }

    async function __askLegacyOwner(charName, idx, count) {
        const cards = (idx && idx.cards) || [];
        if (!cards.length || !count) return '';
        const asked = (window.__csLegacyOwnerAsked = window.__csLegacyOwnerAsked || {});
        if (asked[charName] !== undefined) return asked[charName];
        const opts = cards.slice(0, 4).map((c, i) => ({ c, i }));
        const buttons = opts.map(({ c, i }) => ({
            text: `${i + 1}. ${c.hint ? __stemOf(c.hint) : c.id}${idx.primary === c.id ? '（主卡）' : ''}`,
            result: 4000 + i,
            classes: [idx.primary === c.id ? 'popup-button-ok' : 'popup-button-cancel'],
        }));
        buttons.push({ text: '⏭ 跳过这些聊天（不导入）', result: 4999, classes: ['popup-button-cancel'] });
        const choice = await __csPopupChoice('❓ 这些老聊天属于哪张卡？',
            `云端有 <b>${count}</b> 条聊天是旧版本上传的（没记归属），而这个角色名下有 <b>${cards.length}</b> 张同名卡。<br>请选它们属于哪一张（选错不影响卡，只影响聊天落到哪张卡下）：`,
            buttons, 4000);
        const picked = (choice >= 4000 && choice < 4000 + opts.length) ? (opts[choice - 4000].c.id || '') : '';
        asked[charName] = picked;
        return picked;
    }

    // ── 上传冲突抉择（覆盖 / 另行保存 / 批量统一） ──
    function resolveUploadConflict(localMsgs, cloudMsgs, fileName, batchMode = null) {
        const diff = classifyChatDiff(localMsgs || [], cloudMsgs || []);
        if (!diff) return Promise.resolve('skip');
        if (diff.relation === 'identical') return Promise.resolve('skip');
        if (diff.relation === 'cloud_superset') return Promise.resolve('skip_cloud:' + ((diff.cloudTail && diff.cloudTail.length) || 0));
        if (diff.relation === 'local_superset') {
            if (batchMode && batchMode.applyAll) return Promise.resolve(batchMode.decision ?? 'overwrite');
            return Promise.resolve('overwrite');
        }
        if (batchMode && batchMode.applyAll) return Promise.resolve(batchMode.decision ?? 'overwrite');
        return (async () => {
            const ALL_OVER = 3101, ALL_SAVE = 3102;
            const isDiverged = diff.relation === 'diverged';
            const sameLen = diff.localTail.length === diff.cloudTail.length;
            const desc = diff.greetConflict
                ? '本地和云端的开场白不是同一版（两台设备各选过一版），而且两边都已经聊过'
                : (isDiverged
                    ? (sameLen
                        ? `本地和云端的最后 ${diff.localTail.length} 层内容不一样（很可能是同一层被修改成了不同内容）`
                        : `本地和云端产生分叉（公共 ${diff.common} 层之后，本地多 ${diff.localTail.length} 层，云端多 ${diff.cloudTail.length} 层）`)
                    : `本地比云端多 ${diff.localTail.length} 层新内容`);
            const baseMsg = `聊天「${escapeHtml(fileName)}」：${desc}。<br>你想怎么处理它？`;
            const __greetNote = diff.greetConflict
                ? '<br><small>（开场白不是同一版：两台设备各选过一版，而且两边都已经聊过——为免把较早那版的聊天洗掉，这里不自动处理，请你选：覆盖＝用你现在的这版；另行保存＝两边都保留；跳过＝什么都不动。）</small>'
                : (diff.greetDiff ? '<br><small>（开场白选的那一版不同，不算分叉；上传会带上你现在的这一版）</small>' : '');
            const __customButtons = [];
            if (batchMode) {
                __customButtons.push({ text: '✅ 全部覆盖', result: ALL_OVER, classes: ['popup-button-ok'] });
                __customButtons.push({ text: '✅ 全部另行保存', result: ALL_SAVE, classes: ['popup-button-ok'] });
            }
            __customButtons.push({ text: '覆盖', result: CONFLICT_OVERWRITE, classes: ['popup-button-cancel'] });
            __customButtons.push({ text: '另行保存', result: CONFLICT_SAVE_ELSEWHERE, classes: ['popup-button-cancel'] });
            __customButtons.push({ text: '跳过', result: CONFLICT_CANCEL, classes: ['popup-button-cancel'] });
            const P = __csPopup();
            const choice = await P.show.confirm(
                '⚠️ 上传中发现冲突（本地和云端不一样）',
                `${baseMsg}${__greetNote}<br><small>「另行保存」＝两边都保留。</small>`,
                {
                    defaultResult: CONFLICT_SAVE_ELSEWHERE,
                    okButton: false,
                    cancelButton: false,
                    customButtons: __customButtons,
                },
            );
            if (choice === ALL_OVER) { if (batchMode) { batchMode.applyAll = true; batchMode.decision = 'overwrite'; } return 'overwrite'; }
            if (choice === ALL_SAVE) { if (batchMode) { batchMode.applyAll = true; batchMode.decision = 'save_elsewhere'; } return 'save_elsewhere'; }
            if (choice === CONFLICT_OVERWRITE) return 'overwrite';
            if (choice === CONFLICT_SAVE_ELSEWHERE) return 'save_elsewhere';
            if (choice === 1) return 'save_elsewhere';
            return 'cancel';
        })();
    }

    async function preResolveUploadConflicts(charName, chatItems, preDecisions, presetDecision = null, avatar = '') {
        const batch = { applyAll: Boolean(presetDecision), decision: presetDecision || 'overwrite' };
        const plans = planPushTargets(charName, chatItems.map((item) => item.file_name));
        for (const plan of plans) {
            try {
                const chatText = await getChatContent(plan.localName, charName, avatar);
                if (!chatText) throw new Error('本机没读到这条聊天');
                const cloud = await getCloudChat(plan.path);
                const local = parseJsonlMessages(chatText);
                const decision = cloud ? await resolveUploadConflict(local, parseJsonlMessages(cloud.content), plan.localName, batch) : 'new';
                preDecisions.set(plan.localName, { decision, revision: __csCloudChatRevision(cloud) });
            } catch (error) {
                preDecisions.set(plan.localName, { error: error.message });
            }
        }
    }

    // ── 一键脱敏诊断报告（不含 Token / CF 访问码 / API 密钥 / 聊天正文 / 角色私密内容） ──
    function collectAllKnownSecrets() {
        const list = [];
        const add = (v) => {
            const s = String(v || '').trim();
            if (s.length >= 4) list.push(s);
        };
        add(settings && settings.token);
        add(settings && settings.cfKey);
        if (settings && Array.isArray(settings.connSlots)) {
            for (const slot of settings.connSlots) {
                if (slot && typeof slot === 'object') {
                    add(slot.token);
                    add(slot.cfKey);
                }
            }
        }
        return list;
    }

    function safeHostOnly(rawUrl) {
        const u = String(rawUrl || '').trim();
        if (!u) return '(default)';
        try { return new URL(u).host || '(invalid-url)'; }
        catch { return '(custom-url)'; }
    }

    function buildFullDiagReport() {
        const secrets = collectAllKnownSecrets();
        const isTt = Boolean(typeof window !== 'undefined' && (window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__));
        const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? String(navigator.userAgent) : '';
        const isAndroid = /Android/i.test(ua);
        const hostType = isTt ? (isAndroid ? 'TauriTavern (Android)' : 'TauriTavern') : 'SillyTavern';
        const ctxObj = (typeof getContext === 'function' ? getContext() : null) || {};
        const charCount = Array.isArray(ctxObj.characters) ? ctxObj.characters.length : 0;
        const bindKeys = settings && settings.cardBind && typeof settings.cardBind === 'object' ? Object.keys(settings.cardBind) : [];
        const pendingCardOps = settings && settings.pendingCardOps && typeof settings.pendingCardOps === 'object' ? Object.keys(settings.pendingCardOps) : [];
        const pendingDeletes = settings && settings.pendingCloudDeletes && typeof settings.pendingCloudDeletes === 'object' ? Object.keys(settings.pendingCloudDeletes) : [];
        const pendingRestores = settings && settings.pendingCloudListRestores && typeof settings.pendingCloudListRestores === 'object' ? Object.keys(settings.pendingCloudListRestores) : [];
        const conflictHolds = settings && settings.lastCardWorldConflictHold && typeof settings.lastCardWorldConflictHold === 'object' ? Object.keys(settings.lastCardWorldConflictHold) : [];
        const cardPendingChars = settings && settings.cardPending && typeof settings.cardPending === 'object' ? Object.keys(settings.cardPending) : [];
        const diagExtra = typeof getDiagState === 'function' ? (getDiagState() || {}) : {};
        const backendLabel = typeof csPlatformName === 'function' ? csPlatformName() : (csIsCF() ? 'Cloudflare' : 'Git');
        const endpointHost = csIsCF() ? safeHostOnly(settings && settings.cfUrl) : safeHostOnly(settings && settings.server);
        const autoMode = settings ? {
            autoSyncOnReply: Boolean(settings.autoSyncOnReply),
            autoPullOnOpen: Boolean(settings.autoPullOnOpen),
            autoSyncChats: Boolean(settings.autoSyncChats),
        } : {};
        const recentEntries = getDiagLog();
        const recentLog = formatDiagReport(secrets);

        const lines = [
            '=== 一键云同步 · 脱敏诊断报告 ===',
            `生成时间: ${new Date().toISOString()}`,
            `插件版本: ${PLUGIN_VERSION}`,
            `宿主环境: ${hostType} | 平台=${(typeof navigator !== 'undefined' && navigator.platform) || 'unknown'}`,
            `后端类型: ${backendLabel} | 已配置=${Boolean(csConfigured && csConfigured())} | 服务端域=${endpointHost}`,
            `自动同步开关: ${JSON.stringify(autoMode)}`,
            `本地状态统计: 角色卡数=${charCount} | 已绑定卡数=${bindKeys.length} | 待配对角色数=${cardPendingChars.length}`,
            `恢复队列统计: pendingCardOps=${pendingCardOps.length} | pendingCloudDeletes=${pendingDeletes.length} | pendingListRestores=${pendingRestores.length} | worldConflictHolds=${conflictHolds.length}`,
            `最近导入摘要: ${diagExtra.lastImport ? JSON.stringify(diagExtra.lastImport) : '(无)'}`,
            `最近异常/诊断事件 (${recentEntries.length} 条):`,
            recentLog || '(暂无异常记录)',
            '=== 报告结束（已自动脱敏，不含令牌/密钥/聊天正文）===',
        ];
        return redactSecrets(lines.join('\n'), secrets);
    }

    async function copyFullDiagReport() {
        const text = buildFullDiagReport();
        let copied = false;
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
                copied = true;
            }
        } catch { }
        if (!copied && typeof document !== 'undefined') {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
                document.body.appendChild(ta);
                ta.select();
                copied = Boolean(document.execCommand && document.execCommand('copy'));
                ta.remove();
            } catch { }
        }
        return { text, copied };
    }

    async function openDiagReportDialog() {
        const { text, copied } = await copyFullDiagReport();
        if (copied) toastr.success('✅ 脱敏诊断报告已复制到剪贴板（不含令牌、密钥和聊天正文）');
        else toastr.info('请手动全选下方文本框复制脱敏诊断报告');
        const esc = escapeHtml(text);
        await __csPopupChoice(
            '🩺 一键云同步 · 脱敏诊断报告',
            `<div style="font-size:.82em;opacity:.85;margin-bottom:6px">${copied ? '✅ 已自动复制到剪贴板，直接粘贴发给作者即可排查。' : '点击文本框全选复制，直接发给作者即可排查。'}（已自动脱敏，不含任何令牌、密钥或聊天正文）</div>`
            + `<textarea readonly style="width:100%;height:260px;font-family:monospace;font-size:.75em;background:rgba(0,0,0,.28);color:var(--SmartThemeBodyColor,#ddd);border:1px solid var(--SmartThemeBorderColor,#444);border-radius:6px;padding:8px;box-sizing:border-box" onclick="this.select()">${esc}</textarea>`,
            [{ text: '知道了', result: 1, classes: ['popup-button-ok'] }],
            1,
        );
        return { text, copied };
    }

    return {
        showBusy,
        hideBusy,
        __csPopup,
        __csPopupChoice,
        csConfirm,
        __askLegacyOwner,
        resolveUploadConflict,
        preResolveUploadConflicts,
        buildFullDiagReport,
        copyFullDiagReport,
        openDiagReportDialog,
    };
}
