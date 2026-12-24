// UI 弹窗、忙碌进度条、上传冲突抉择与「一键复制脱敏诊断报告」模块
// 严禁包含聊天正文、角色私密内容、令牌/密钥/CF 访问码；所有输出均经 redactSecrets 双重脱敏。

import {
    redactSecrets, redactPathsAndNames, formatDiagReport, getDiagLog, formatNetStatsSummary } from '../shared/errors.js?b=0.15.3';
import { PLUGIN_VERSION } from '../shared/state.js?b=0.15.3';
import { classifyChatDiff, parseJsonlMessages, localChatDigest } from '../core/chat-merge.js?b=0.15.3';
import { stemOf as __stemOf } from '../core/card-identity.js?b=0.15.3';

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

    // ── 顶部悬浮忙碌进度条（两层批量进度架构：外层批量总进度不被内层覆盖/关闭 + 单项简洁进度行） ──
    let __csBusyEl = null;
    let __csBatch = null;
    let __csBatchSeq = 0;
    const CS_TICK_MS = 1000;

    function __cleanBusyLabel(raw) {
        const cleaned = String(raw || '同步').replace(/\.{3}$|…+$/, '').trim();
        if (!cleaned) return '同步中';
        if (cleaned.startsWith('正在') || cleaned.endsWith('中')) return cleaned;
        return cleaned + '中';
    }

    let single = null, stage = '', resultTimer = 0, parts;
    let lastNotice = '', batchNotes = [], batchResult = false, batchWarning = false;
    const recentNotes = [];
    function rememberNote(text) {
        if (text && recentNotes[0] !== text) recentNotes.unshift(text);
        recentNotes.length = Math.min(10,recentNotes.length);
    }
    function viewSyncNotes() {
        if (__csBatch || single) return;
        notices('info',recentNotes.join('\n\n') || '本次打开页面后还没有同步提醒。','最近同步提醒',{timeOut:60000});
    }
    function cleanNote(value) {
        return redactSecrets(String(value || ''), [settings?.token, settings?.cfKey])
            .replace(/<br\s*\/?>/gi,'\n').replace(/<\/?(?:b|strong|small)>/gi,'')
            .replace(/^[✅⚠❌ℹ️\s]+/u,'').replace(/拉取/g,'下载').replaceAll('双端','本机和云端')
            .replaceAll('云端分叉','云端的另一版聊天').replaceAll('空读保护，','')
            .replaceAll('已按旧清单逐条核实','已根据上次的列表逐条检查').replaceAll('落盘失败','保存失败')
            .replace(/<\/?[a-z][^>]*>/gi,'')
            .replace(/Failed to fetch|NetworkError|ERR_INTERNET_DISCONNECTED|fetch failed|Load failed/gi,'网络连接失败')
            .replaceAll('目录未核全','仍有文件未确认').trim();
    }

    function messageView(level, raw, heading) {
        let title = heading || ({error:'操作未完成',warning:'需要你留意',success:'操作完成',info:'云同步提示'})[level];
        let body = raw, tip = '';
        if (level === 'error' || level === 'warning') {
            if (/无法确认.*保存|BATCH_REF_AMBIGUOUS|未收到.*确认|是否已生效/.test(raw)) {
                title = '还不能确认是否保存成功';
                tip = '先恢复网络并核对云端内容，确认缺少哪些文件后再上传。';
            } else if (/Failed to fetch|NetworkError|ERR_INTERNET|网络连接失败|fetch failed|Load failed/i.test(raw)) {
                title = '连接中断';
                body = '没有收到完整回复，暂时无法确认这次操作的结果。';
                tip = '检查网络和服务地址，重新连接后先核对文件。';
            } else if (/\b401\b|Bad credentials/i.test(raw)) {
                title = '连接验证失败';
                tip = '打开「连接配置」，检查访问令牌或访问码，再点「连接」。';
            } else if (/\b429\b|rate limit exceeded/i.test(raw)) {
                title = '云端请求过于频繁';
                tip = '请等一会儿再试，不必连续点击。';
            } else if (/另一台设备|其他设备|另一端修改/.test(raw)) {
                tip = '先对比两边的内容。拿不准时，保留两份再决定。';
            }
        } else if (/^已同步当前聊天/.test(raw)) {
            title = '聊天上传完成';
            body = '当前聊天已保存到云端。';
        } else if (/^当前聊天.*已是最新/.test(raw)) {
            title = '聊天已是最新';
            body = '本机和云端内容一致，无需重复同步。';
        } else if (/仍待同步/.test(raw)) {
            title = '还有新消息待上传';
            body = '上传期间聊天有变化。稍后请确认最新消息已同步。';
        } else if (/^已从云端补回当前聊天/.test(raw)) title = '聊天已更新';
        return { title, body, tip };
    }

    function notices(level, msg, title, options) {
        try {
            const raw = cleanNote(msg);
            if (single && level === 'warning' && /^已有同步在进行中/.test(raw)) { lastNotice = '正在同步，请稍候。'; return; }
            if (!raw) return;
            const {title:head,body,tip} = messageView(level,raw,cleanNote(title));
            lastNotice = body === raw ? body : head+' · '+body;
            const caution = level === 'warning' || level === 'error';
            if (caution) rememberNote([head,raw,tip].filter(Boolean).join(' · '));
            if (__csBatch) {
                if (caution || level === 'info') {
                    if (caution) batchWarning = true;
                    if (!batchNotes.includes(raw)) batchNotes.push(raw);
                    if (parts) { parts.foot.hidden = false; parts.foot.textContent = body; }
                }
                return;
            }
            if (single?.mini && !caution && (level==='success' || /已是最新/.test(raw))) return;
            if (resultTimer) hideBusy({reset:true});
            if (!__csBusyEl) __csBusyEl = mountCard();
            const owner = __csBusyEl;
            clearInterval(window.__csBusyTick);
            window.__csBusyTick = null;
            window.__csBusyText = '';
            __csProgClear();
            single = null;
            stage = '';
            batchResult = false;
            const box = parts[''];
            box.querySelector('.cs8close')?.remove();
            box.classList.remove('mini','warn');
            box.classList.add('notice',level);
            parts.icon.className = 'fa-solid fa-'+({success:'check',error:'circle-xmark',warning:'circle-exclamation',info:'circle-info'})[level];
            parts.title.textContent = head;
            parts.time.hidden = parts.track.hidden = parts.item.hidden = true;
            parts.phase.hidden = false;
            parts.phase.setAttribute('role',caution ? 'alert' : 'status');
            parts.phase.textContent = body;
            parts.foot.hidden = !tip;
            parts.foot.textContent = tip;
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'cs8close';
            close.setAttribute('aria-label','关闭同步通知');
            close.textContent = '×';
            const dismiss = () => { if (__csBusyEl === owner) hideBusy({reset:true}); };
            close.onclick = dismiss;
            parts.title.parentElement.append(close);
            const duration = Number(options?.timeOut) || (caution ? 12000 : 3600);
            const schedule = () => { if (__csBusyEl !== owner) return; clearTimeout(resultTimer); resultTimer = setTimeout(dismiss,duration); };
            schedule();
            box.onfocusin = () => clearTimeout(resultTimer);
            box.onfocusout = schedule;
            box.onpointerenter = () => clearTimeout(resultTimer);
            box.onpointerleave = schedule;
        } catch { /* A notification must never change the outcome of a transfer. */ }
    }

    function summaryNotice(msg, fail, style) {
        if (!batchResult || !resultTimer) return notices(fail ? 'warning' : style==='success' ? 'success':'info',msg);
        batchResult = false;
        if (!parts) return;
        const details = parts[''].querySelector('details') || document.createElement('details');
        if (!details.isConnected) {
            details.className = 'cs7detail';
            const summary = document.createElement('summary');
            summary.textContent = '查看同步明细';
            details.append(summary);
            parts[''].append(details);
        }
        const content = document.createElement('div');
        const message = cleanNote(msg);
        const names = details.querySelector('div')?.textContent.split('\n').filter(Boolean) || [];
        content.textContent = [message, ...names, ...batchNotes].join('\n');
        if (names.length && recentNotes[0] === cleanNote(names.join('\n'))) recentNotes.shift();
        rememberNote(cleanNote(content.textContent));
        details.replaceChildren(details.querySelector('summary'),content);
        details.querySelector('summary').textContent = '查看同步明细';
        batchNotes = [];
    }

    function decisionBody(html, danger) {
        return '<div class="cs8decision" style="text-align:left;line-height:1.7;overflow-wrap:anywhere;padding:14px 16px;border-radius:12px;background:#8198aa16;border-left:3px solid '+(danger?'#df9456':'#42b5a3')+'">'+html+'</div>';
    }


    function mountCard() {
        const host = document.createElement('div');
        host.id = 'cs_busy_bar';
        host.style.cssText = 'position:fixed;z-index:99999;top:calc(14px + env(safe-area-inset-top,0px));right:12px;width:min(344px,calc(100vw - 24px));pointer-events:none;text-align:left;';
        host.innerHTML = `<style>
#cs_busy_bar .cs7 {--ink:#f5f8ff;--dim:#bcc9dd;--accent:#7cdbca;--bg:rgba(20,30,46,.96);box-sizing:border-box;padding:15px 17px;border:1px solid #91aaca40;border-radius:18px;background:linear-gradient(115deg,#54dec611,transparent 66%),var(--bg);color:var(--ink);box-shadow:0 10px 36px #07122532,0 2px 6px #00162724;backdrop-filter:blur(18px);font:500 13px/1.55 system-ui,sans-serif;text-shadow:none;letter-spacing:normal;font-variant-numeric:tabular-nums}
#cs_busy_bar .light {--ink:#122c40;--dim:#465f76;--accent:#067567;--bg:rgba(251,254,255,.97)}
#cs_busy_bar .warn {--accent:#ffca77}
#cs_busy_bar .light.warn {--accent:#924500}
#cs_busy_bar .cs7 [hidden]{display:none!important}
#cs_busy_bar .cs7row{display:flex;align-items:center;gap:10px}
#cs_busy_bar .cs7icon{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:11px;color:var(--accent);background:color-mix(in srgb,currentColor 14%,transparent);font-size:15px}
#cs_busy_bar .cs7title,#cs_busy_bar .cs7item{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#cs_busy_bar .cs7title{flex:1;font-size:15px;font-weight:700}
#cs_busy_bar .cs7time{font-size:12px;color:var(--dim)}
#cs_busy_bar .cs7phase{color:var(--accent);font-weight:650;margin-top:10px;overflow-wrap:anywhere}
#cs_busy_bar .cs7item,#cs_busy_bar .cs7foot{font-size:12px;color:var(--dim);margin-top:5px}
#cs_busy_bar .cs7track{background:#91aaca36;height:5px;border-radius:6px;overflow:hidden;margin-top:11px}
#cs_busy_bar .cs7fill{height:100%;border-radius:6px;background:var(--accent);transition:width .25s ease}
#cs_busy_bar .wait .cs7fill{width:36%;animation:cs7pulse 1.5s ease-in-out infinite alternate}
@keyframes cs7pulse{to{transform:translateX(178%)}}
@media(prefers-reduced-motion:reduce){#cs_busy_bar .cs7fill{animation:none!important;transition:none!important}}
#cs_busy_bar .mini{padding:8px 12px;border-radius:14px}
#cs_busy_bar .notice{pointer-events:auto;overflow:auto;max-height:min(340px,60vh);overscroll-behavior:contain}
#cs_busy_bar .notice.error{--accent:#ffa99d}
#cs_busy_bar .notice.warning{--accent:#ffca77}
#cs_busy_bar .notice.info{--accent:#91caff}
#cs_busy_bar .notice.success{--accent:#74dfae}
#cs_busy_bar .light.error{--accent:#ad2f23}
#cs_busy_bar .light.warning{--accent:#874506}
#cs_busy_bar .light.info{--accent:#155d94}
#cs_busy_bar .light.success{--accent:#006949}
#cs_busy_bar .notice .cs7title{color:var(--accent);white-space:normal;overflow-wrap:anywhere}
#cs_busy_bar .notice .cs7phase{white-space:pre-line;color:var(--ink);font-weight:500;line-height:1.65}
#cs_busy_bar .cs8close{display:grid;place-items:center;flex:none;cursor:pointer;margin:0 -6px 0 0;padding:0;width:44px;height:44px;color:var(--dim);font:20px/1 system-ui;background:none;border:0;border-radius:9px}
#cs_busy_bar .cs8close:hover{background:#8499b52e}
#cs_busy_bar .mini .cs7title{font-size:13px}
@media(max-width:740px){#cs_busy_bar{top:calc(100vh - 78px)!important;top:calc(100dvh - 78px - env(safe-area-inset-bottom,0px))!important;transform:translateY(-100%)}}
@media(max-width:740px){#cs_busy_bar{right:auto!important;left:50%;transform:translate(-50%,-100%)}}
@media(max-height:460px){#cs_busy_bar{top:calc(54px + env(safe-area-inset-top,0px))!important;transform:none}#cs_busy_bar>div{max-height:calc(100dvh - 78px);overflow:auto}}
@media(max-height:460px) and (max-width:740px){#cs_busy_bar{transform:translateX(-50%)}}
#cs_busy_bar .cs7detail{pointer-events:auto;margin:8px 0 0;padding:0;border:0;background:none;color:var(--dim);font:inherit}
#cs_busy_bar .cs7detail summary{color:var(--accent);cursor:pointer;padding:5px 0}
#cs_busy_bar .cs7detail div{white-space:pre-line;overflow-wrap:anywhere;max-height:18vh;overflow:auto}
</style><div class="cs7"><div class="cs7row"><div class="cs7icon" aria-hidden="true"><i></i></div><div class="cs7title"></div><div class="cs7time"></div></div><div class="cs7phase" role="status"></div><div class="cs7track" role="progressbar" aria-label="处理进度"><div class="cs7fill"></div></div><div class="cs7item"></div><div class="cs7foot"></div></div>`;
        const find = key => host.querySelector('.cs7' + key);
        parts = Object.fromEntries(['','title','time','phase','track','fill','item','foot'].map(k => [k,find(k)]));
        parts.icon = host.querySelector('i');
        const [r,g,b] = getComputedStyle(document.body).color.match(/\d+/g) || [];
        parts[''].classList.toggle('light', .299*r+.587*g+.114*b < 140);
        // Keep interaction with this card from closing an open host drawer.
        for (const type of ['touchstart','mousedown']) host.addEventListener(type, event => event.stopPropagation(), {passive:true});
        document.body.appendChild(host);

        return host;
    }

    function paintCard(b, result = null) {
        if (!__csBusyEl || !parts || (!b && !single)) return;
        const m = b || single, mini = !!m.mini && !result;
        const label = m.title.replace(/^📤 |^📥 /,'').replace(/^正在/,'').replace(/…+$/,'').replace(/^拉取/,'下载');
        const down = /^(下载|导入|恢复)/.test(label);
        const seconds = Math.max(0,Math.floor((Date.now()-m.startedAt)/1000));
        const elapsed = Math.floor(seconds/60)+'分'+String(seconds%60).padStart(2,'0')+'秒';
        const finished = b ? Math.min(b.total,b.done+b.fail+b.skipped) : 0;
        const measured = b && b.total > 0 && finished < b.total;
        const progress = measured ? Math.floor(100*finished/b.total) : null;
        const issue = result && (result.fail || result.extra || result.skipped || batchWarning);
        const verb = down ? '下载' : '上传';
        const icon = result ? (issue ? 'circle-exclamation' : 'check') : down ? 'cloud-arrow-down' : /^删除/.test(label) ? 'trash-can' : /^(检查|获取|读取|核对)/.test(label) ? 'magnifying-glass' : 'cloud-arrow-up';
        parts.icon.className = 'fa-solid fa-'+icon;
        const text = (key, value) => {
            const node = parts[key];
            if (node.textContent !== value) node.textContent = value;
            node.hidden = !value;
        };
        parts[''].classList.toggle('mini',mini);
        parts[''].classList.toggle('warn',!!issue);
        const step = stage || (b ? b.subAction : m.step);
        if (result?.names?.length) {
            const details = document.createElement('details');
            details.className = 'cs7detail';
            const summary = document.createElement('summary');
            summary.textContent = '查看未完成项目';
            const list = document.createElement('div');
            list.textContent = redactSecrets(result.names.join('\n'), [settings?.token, settings?.cfKey]);
            details.append(summary,list);
            parts[''].append(details);
        }
        text('title',result ? (issue ? (batchWarning && !result.fail && !result.extra && !result.skipped ? '同步结束，请查看提醒' : '有项目未同步') : '角色'+verb+'完成') : mini ? (stage || '自动同步聊天中') : label);
        text('time',seconds < 60 ? seconds+' 秒' : elapsed);
        const sub = b && b.subTotal ? ' · '+b.subPage+' / '+b.subTotal : '';
        text('phase',mini ? '' : result ? '成功 '+result.ok+'　未成功 '+result.fail+'　跳过 '+result.skipped :
            step ? step + (stage ? '' : sub) : b ? (finished===b.total ? '正在汇总结果' : b.current ? '正在处理角色资料' : '正在检查云端文件') : '正在处理，请稍候');
        parts.track.hidden = !!result || mini;
        parts.track.classList.toggle('wait',!measured);
        parts.fill.style.width = measured ? progress+'%' : '';
        if (measured) parts.track.setAttribute('aria-valuenow',progress);
        else parts.track.removeAttribute('aria-valuenow');
        const name = String(m.itemName || '').replace(/\.jsonl$/i,'');
        text('item',mini || result ? '' : name ? (/^正在/.test(name) ? name : '当前 · '+name) : '');
        text('foot',mini ? '' : result ? result.detail || (issue ? '展开下方明细，核对未完成的项目。' : '共处理 '+b.total+' 个角色') :
            b ? '已处理 '+finished+' / '+b.total+(measured ? '　'+progress+'%' : '')+(b.skipped ? '　跳过 '+b.skipped : '')+(b.fail ? '　异常 '+b.fail : '') :
            m.total ? '当前进度 '+m.current+' / '+m.total : stage ? '请保持页面打开' : '');
    }

    function bindCommitProgress() {
        const owner = __csBusyEl;
        if (!owner || resultTimer) return;
        const identity = __csBatch || single;
        return value => {
            if (owner !== __csBusyEl || identity !== (__csBatch || single) || resultTimer) return;
            stage = value;
            paintCard(__csBatch);
        };
    }


    function __ensureBusyBarEl(resetStart = false) {
        if (!__csBusyEl && typeof document !== 'undefined' && document.body) {
            __csBusyEl = mountCard();
            resetStart = true;
        }
        try {
            if (resetStart) window.__csBusyT0 = Date.now();
            if (!window.__csBusyTick) {
                window.__csBusyTick = setInterval(() => { try { __csBusyTickPaint(); } catch { } }, CS_TICK_MS);
            }
        } catch { }
    }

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

    function __renderBatchBar() {
        if (!__csBatch || !__csBusyEl) return;
        const b = __csBatch;
        const headTxt = '🔄 '+b.title+' · '+b.current+' / '+b.total;
        const curTxt = '当前：'+(b.itemName || '准备中');
        try { paintCard(b); } catch { }
        try {
            const s2 = document.getElementById('cs_cfg2_status');
            if (s2 && (String(s2.textContent || '').startsWith('🔄 ') || !s2.textContent)) {
                s2.textContent = `${headTxt} · ${curTxt}`;
                s2.style.color = '';
            }
        } catch { }
    }

    function __csBusyTickPaint() {
        if (__csBatch) {
            __renderBatchBar();
            return;
        }
        const base = String(window.__csBusyText || '');
        if (!base) return;
        const secs = Math.max(0, (Date.now() - (window.__csBusyT0 || Date.now())) / 1000);
        const txt = base + ' · 已 ' + Math.floor(secs) + ' 秒';
        try { if (__csBusyEl) paintCard(null); } catch { }
        try {
            const s2 = document.getElementById('cs_cfg2_status');
            if (s2 && String(s2.textContent || '').startsWith('🔄 ')) {
                s2.textContent = txt;
                s2.style.color = '';
            }
        } catch { }
    }

    function beginBatchProgress(title, total) {
        hideBusy({reset:true});
        batchNotes = []; batchWarning = false;
        lastNotice = "";
        stage = '';
        single = null;
        const id = ++__csBatchSeq;
        __csBatch = {
            id,
            title: String(title || '批量同步').replace(/\.{3}$|…+$/, '').trim() || '批量同步',
            total: Math.max(0, Number(total) || 0),
            current: 0,
            itemName: '',
            subAction: '',
            subPage: 0,
            subTotal: 0,
            done: 0,
            fail: 0,
            skipped: 0,
            startedAt: Date.now(),
        };
        __ensureBusyBarEl(true);
        __renderBatchBar();
        return { id };
    }

    function updateBatchProgress(token, patch = {}) {
        if (!__csBatch || !token || token.id !== __csBatch.id) return;
        const p = patch && typeof patch === 'object' ? patch : {};
        const itemChanged = (p.current !== undefined && p.current !== __csBatch.current)
            || (p.itemName !== undefined && p.itemName !== __csBatch.itemName);
        if (p.title !== undefined) __csBatch.title = String(p.title || '').replace(/\.{3}$|…+$/, '').trim() || __csBatch.title;
        if (p.total !== undefined) __csBatch.total = Math.max(0, Number(p.total) || 0);
        if (p.current !== undefined) __csBatch.current = Math.max(0, Number(p.current) || 0);
        if (p.itemName !== undefined) __csBatch.itemName = String(p.itemName || '');
        if (p.done !== undefined) __csBatch.done = Math.max(0, Number(p.done) || 0);
        if (p.fail !== undefined) __csBatch.fail = Math.max(0, Number(p.fail) || 0);
        if (p.skipped !== undefined) __csBatch.skipped = Math.max(0, Number(p.skipped) || 0);
        if (p.subAction !== undefined) {
            __csBatch.subAction = p.subAction ? __cleanBusyLabel(p.subAction) : '';
            __csBatch.subPage = Number(p.subPage) || 0;
            __csBatch.subTotal = Number(p.subTotal) || 0;
        } else if (itemChanged) {
            __csBatch.subAction = '';
            __csBatch.subPage = 0;
            __csBatch.subTotal = 0;
        }
        __ensureBusyBarEl(false);
        __renderBatchBar();
    }

    function endBatchProgress(token, result) {
        if (!__csBatch || !token || token.id !== __csBatch.id) return;
        const old = __csBatch;
        __csBatch = null;
        stage = '';
        if (__csBusyEl && result) {
            batchResult = true;
            try { paintCard(old,result); } catch { }
            const box = parts[''];
            box.style.pointerEvents = 'auto';
            const close = document.createElement('button');
            close.className='cs8close';
            close.type='button';
            close.setAttribute('aria-label','关闭同步结果');
            close.textContent='×';
            const dismiss = () => { if (owner === __csBusyEl) hideBusy({reset:true}); };
            close.onclick = dismiss;
            parts.title.parentElement.append(close);
            if (result.names?.length) rememberNote(cleanNote(result.names.join('\n')));
            const owner = __csBusyEl;
            const schedule = () => {
                if (__csBusyEl !== owner) return;
                clearTimeout(resultTimer);
                resultTimer = -1;
                if (result.fail || result.extra || result.skipped || batchWarning || box.matches(':hover,:focus-within') || box.querySelector('details[open]')) return;
                resultTimer = setTimeout(dismiss,4800);
            };
            box.onpointerenter = box.onfocusin = () => clearTimeout(resultTimer);
            box.onpointerleave = box.onfocusout = schedule;
            box.ontoggle = schedule;
            box.addEventListener('toggle',schedule,true);
            schedule();
        } else if (__csBusyEl) {
            __csBusyEl.remove(); __csBusyEl = null; parts = null;
            if (batchNotes.length) notices('warning',batchNotes.join('\n'),'同步已中断');
        }
        __csProgClear();
        try {
            if (window.__csBusyTick) { clearInterval(window.__csBusyTick); window.__csBusyTick = null; }
            window.__csBusyText = '';
        } catch { }
        try {
            const s2 = document.getElementById('cs_cfg2_status');
            if (s2 && String(s2.textContent || '').startsWith('🔄 ')) { s2.textContent = ''; s2.style.color = ''; }
        } catch { }
    }

    function showBusy(page, total, msg, progName, opts = {}) {
        if (resultTimer) hideBusy({reset:true});
        if (!__csBatch && !single) lastNotice = "";
        const phrase = __cleanBusyLabel(msg);
        if (__csBatch) {
            __csBatch.subAction = phrase;
            __csBatch.subPage = Number(page) || 0;
            __csBatch.subTotal = Number(total) || 0;
            __ensureBusyBarEl(false);
            __renderBatchBar();
            return;
        }
        __ensureBusyBarEl(false);
        const label = String(msg || '同步').replace(/…+$/,'').replace(/^📤 |^📥 /,'');
        single = {
            startedAt: window.__csBusyT0 || Date.now(),
            title: opts.title || (progName && label.includes(progName) ? label.replace(progName,'').trim() : label),
            current: page, total, itemName: progName || '', step: opts.step || (/删除/.test(label) ? '正在删除选中的内容' : /恢复|导入/.test(label) ? '正在读取并导入本机' : /备份|上传/.test(label) ? '正在准备并上传文件' : /下载|拉取/.test(label) ? '正在从云端读取文件' : '请保持页面打开'), mini: !!opts.mini
        };
        window.__csBusyText = (total && total > 0)
            ? `🔄 ${phrase}（${page}/${total}），请稍候…`
            : `🔄 ${phrase}，请稍候…`;
        if (progName !== undefined) __csProgPaint(__csVerbOf(phrase), page, total, progName);
        __csBusyTickPaint();
    }

    function hideBusy(opts) {
        if (resultTimer && !opts?.reset) return;
        batchResult = false;
        if (__csBatch) {
            __csBatch.subAction = '';
            __csBatch.subPage = 0;
            __csBatch.subTotal = 0;
            __renderBatchBar();
            return;
        }
        clearTimeout(resultTimer);
        resultTimer = 0;
        single = null;
        parts = null;
        stage = '';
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
                return await P.show.confirm(title, decisionBody(html,false), { defaultResult, okButton: false, cancelButton: false, customButtons: buttons });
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
                const danger = /删除|卸载|覆盖|恢复|导入/.test(title);
                const action = /覆盖/.test(title) ? '确认覆盖' : /删除/.test(title) ? '确认删除' : /卸载/.test(title) ? '确认卸载' : /恢复/.test(title) ? '确认恢复' : /导入/.test(title) ? '确认导入' : '继续';
                const v = await P.show.confirm(title, decisionBody(html,danger), { defaultResult: danger ? 0 : 1, okButton:action, cancelButton:'取消' });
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
                        : `本机和云端从第 ${diff.common+1} 楼开始不同（本机多 ${diff.localTail.length} 层，云端多 ${diff.cloudTail.length} 层）`)
                    : `本地比云端多 ${diff.localTail.length} 层新内容`);
            const baseMsg = `聊天「${escapeHtml(fileName.replace(/\.jsonl$/i,''))}」：${desc}。<br>你想怎么处理它？`;
            const __greetNote = diff.greetConflict
                ? '<br><small>两台设备选择了不同的开场白，之后都有新消息。选「两边都保留」会先把云端聊天另存一份，再上传本机聊天。选「先跳过」不会改动聊天。</small>'
                : (diff.greetDiff ? '<br><small>（开场白选的那一版不同，不算分叉；上传会带上你现在的这一版）</small>' : '');
            const __customButtons = [];
            if (batchMode) {
                __customButtons.push({ text: '全部用本机覆盖云端', result: ALL_OVER, classes: ['popup-button-ok'] });
                __customButtons.push({ text: '全部聊天都保留两份', result: ALL_SAVE, classes: ['popup-button-ok'] });
            }
            __customButtons.push({ text: '用本机覆盖云端', result: CONFLICT_OVERWRITE, classes: ['popup-button-cancel'] });
            __customButtons.push({ text: '两边都保留（推荐）', result: CONFLICT_SAVE_ELSEWHERE, classes: ['popup-button-cancel'] });
            __customButtons.push({ text: '先跳过', result: CONFLICT_CANCEL, classes: ['popup-button-cancel'] });
            const P = __csPopup();
            const choice = await P.show.confirm(
                '⚠️ 上传中发现冲突（本地和云端不一样）',
                decisionBody(`${baseMsg}${__greetNote}<br><small>拿不准时选「两边都保留」，本机和云端两份都会保留。</small>`,true),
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
        const width = deps.isBatchCommitEnabled?.() ? 3 : 1;
        for (let start = 0; start < plans.length; start += width) {
            const slice = plans.slice(start, start + width);
            const reads = await Promise.allSettled(slice.map(async plan => {
                const chatText = await getChatContent(plan.localName, charName, avatar);
                if (!chatText) throw new Error('本机没读到这条聊天');
                const cloud = await getCloudChat(plan.path, width > 1
                    ? { allowTreeMiss: true, compareText: chatText } : { allowTreeMiss: true });
                return { chatText, cloud };
            }));
            // Keep prompts and "apply to all" decisions in the original order.
            for (const [i, plan] of slice.entries()) {
                try {
                    if (reads[i].status === 'rejected') throw reads[i].reason;
                    const { chatText, cloud } = reads[i].value;
                    const local = parseJsonlMessages(chatText);
                    const decision = cloud ? await resolveUploadConflict(local, parseJsonlMessages(cloud.content), plan.localName, batch) : 'new';
                    // The host may regenerate header timestamps on each read.
                    const localDigest = width > 1 ? await localChatDigest(chatText) : null;
                    preDecisions.set(plan.localName, { decision, revision: __csCloudChatRevision(cloud), localDigest });
                } catch (error) {
                    preDecisions.set(plan.localName, { error: error.message });
                }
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
        const charNames = Array.isArray(ctxObj.characters)
            ? ctxObj.characters.map((c) => c && c.name).filter((n) => typeof n === 'string' && n.trim().length >= 2)
            : [];
        const charCount = Array.isArray(ctxObj.characters) ? ctxObj.characters.length : 0;
        const bindKeys = settings && settings.cardBind && typeof settings.cardBind === 'object' ? Object.keys(settings.cardBind) : [];
        const pendingCardOps = settings && settings.pendingCardOps && typeof settings.pendingCardOps === 'object' ? Object.keys(settings.pendingCardOps) : [];
        const pendingLegacyOps = settings && settings.pendingLegacyMaterializeOps && typeof settings.pendingLegacyMaterializeOps === 'object' ? Object.keys(settings.pendingLegacyMaterializeOps) : [];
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
        const recentLog = formatDiagReport(secrets, charNames);

        const lines = [
            '=== 一键云同步 · 脱敏诊断报告 ===',
            `生成时间: ${new Date().toISOString()}`,
            `插件版本: ${PLUGIN_VERSION}`,
            `宿主环境: ${hostType} | 平台=${(typeof navigator !== 'undefined' && navigator.platform) || 'unknown'}`,
            `后端类型: ${backendLabel} | 已配置=${Boolean(csConfigured && csConfigured())} | 服务端域=${endpointHost}`,
            `自动同步开关: ${JSON.stringify(autoMode)}`,
            `本地状态统计: 角色卡数=${charCount} | 已绑定卡数=${bindKeys.length} | 待配对角色数=${cardPendingChars.length}`,
            `恢复队列统计: pendingCardOps=${pendingCardOps.length} | pendingLegacyMaterializeOps=${pendingLegacyOps.length} | pendingCloudDeletes=${pendingDeletes.length} | pendingListRestores=${pendingRestores.length} | worldConflictHolds=${conflictHolds.length}`,
            `网络请求统计: ${formatNetStatsSummary()}`,
            `最近导入摘要: ${diagExtra.lastImport ? JSON.stringify(diagExtra.lastImport) : '(无)'}`,
            `最近异常/诊断事件 (${recentEntries.length} 条):`,
            recentLog || '(暂无异常记录)',
            '=== 报告结束（已自动脱敏，不含令牌/密钥/聊天正文）===',
        ];
        return redactPathsAndNames(redactSecrets(lines.join('\n'), secrets), charNames);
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
        viewSyncNotes, notices, summaryNotice, lastNotice: () => lastNotice,
        bindCommitProgress,
        beginBatchProgress,
        updateBatchProgress,
        endBatchProgress,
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
