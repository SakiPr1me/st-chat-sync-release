// 常驻分支悬浮条与前楼层分支切换 UI 模块（独立样式与生命周期）
// 依赖注入：ctx, settings, eventSource, event_types, csReallyGenerating, injectSettingsCss

export function createBranchHudUi(deps) {
    const {
        ctx,
        settings,
        eventSource,
        event_types,
        csReallyGenerating,
        injectSettingsCss,
    } = deps;

    // ═══ ★0.13.49 前面楼层也能切换分支（作者点名：第 0 楼开场白等"非最后一楼"也装酒馆原生的滑动箭头）═══
    // 作者口径「要酒馆原生的」⇒ 结构与外观零自绘：
    //   · 箭头/计数就是 ST 每条 .mes 自带的 .swipe_left / .swipe_right / .swipes-counter（原生消息模板里本来就有，
    //     只是原生 CSS 只给最后一楼显示：public/style.css:1351 与 script.js refreshSwipeButtons 只给最后一楼加 swipes_visible）。
    //   · 本功能只做两件"开关"级的事：
    //     (a) 给"够资格的非最后一楼"补上原生类 swipes_visible + 本插件标记类 cs-branch-swipe，再由一条**只改显隐**的
    //         插件 CSS（opacity / visibility / pointer-events —— 不碰尺寸/颜色/位置）解除原生给非最后一楼加的隐藏；
    //     (b) 把这些楼的箭头点击接到 ST 原生 swipe() 上：ctx().swipe.to(event, dir, { source:'swipe_picker',
    //         forceMesId, forceSwipeId }) —— 'swipe_picker' 是 ST 自己"跳到指定分支"的原生来源（scripts/swipe-picker.js:409）。
    //         原生负责：更新该楼 swipe_id/mes（经 swipe_info 回填）、只重渲染该楼（addOneMessage type:'swipe'，scroll 只在最后一楼时开）。
    //         ★存盘也是原生自带的（swipe() 内 saveChatDebounced()）—— 不再叠插件自己的落盘路径，避免双写。
    // ★左右循环（作者口径）：forceSwipeId 必须自己先归一到 [0, n-1] 再传 —— 传越界值会掉进原生 overswipe 分支（可能触发"重新生成"/弹窗）。
    //   （最后一楼右箭头的"越界=续写"语义，绝不能借道到前面楼层。）
    // ★fail-closed：不是非最后一楼 / swipes 缺失或只有一条 / 用户楼 / 小系统楼 / 显式不可滑 / 酒馆未导出 swipe API /
    //   正在生成 / 正滑到一半 —— 一律不装或不响应；异常全部吞掉（零 console 报错），控件保持隐藏。
    // ★稳态：MutationObserver(#chat 子树 + class 变化) + 5s 兜底轮询 + CHAT_CHANGED —— ST 重渲染或 refreshSwipeButtons 清类后自动补回。
    const CS_BRANCH_SWIPE_CLASS = 'cs-branch-swipe';
    let __csBranchSwipeDisabled = false;   // 探针/调试用：true = 本功能整个不生效（撤掉注入；假证用）

    // 够资格判据（限制面与原生 isMessageSwipeable 同源：用户楼 / 小系统楼 / 显式不可滑 都不滑；再叠作者口径"最后一楼不装"）
    function __csBranchSwipeOk(chatArr, id) {
        try {
            if (__csBranchSwipeDisabled) return false;
            if (!Array.isArray(chatArr) || !Number.isFinite(id) || id < 0) return false;
            if (id === chatArr.length - 1) return false;                    // 最后一楼：酒馆原生已有箭头，不重复装
            const m = chatArr[id];
            if (!m || typeof m !== 'object') return false;
            if (!Array.isArray(m.swipes) || m.swipes.length <= 1) return false;   // swipes 缺失 / 单分支 ⇒ 不装
            if (m.is_user) return false;
            if (m.extra && m.extra.isSmallSys) return false;
            if (m.extra && m.extra.swipeable === false) return false;       // 欢迎页等显式不可滑（原生同判据）
            return true;
        } catch { return false; }
    }

    // 幂等标记（只增删 class；已正确的元素一个字节都不动 —— 防与 ST 互踩、防观察器自激）
    // ★0.13.50/0.13.51 左箭头聚到计数器旁并"与右箭头对称"（作者口径："右下角 数字 然后数字左右就是箭头"+"根本与右箭头不对称"⇒缝隙与右侧同款、垂直对齐右箭头）——
    // 原生/主题把 .swipe_left 钉在消息最左端（离计数器几百像素）⇒ 作者实报"改到特别左边了"。
    // 只对"我们标记的中间楼"挪位：量计数器实时位置，把左箭头贴到它左侧并与它同高（不写死像素，主题随便换）；
    // 量不到有效坐标 ⇒ 什么都不动（fail-open 回原样）；楼失去资格 ⇒ 清掉内联、回到原生。
    function __csBranchSwipePlace(el) {
        try {
            const cnt = el.querySelector('.swipes-counter');
            const la = el.querySelector('.swipe_left');
            if (!cnt || !la) return;
            const mr = el.getBoundingClientRect();
            const cr = cnt.getBoundingClientRect();
            if (!(mr.width > 0 && cr.width > 0)) return;                 // 量不到有效坐标 ⇒ 不动（未布局/坏数据）
            const laH = la.getBoundingClientRect().height || 25;
            const rr = el.querySelector('.swipe_right');
            const rrR = rr ? rr.getBoundingClientRect() : null;
            const right = Math.round(mr.right - cr.left);               // 左箭头对称化：缝隙与右侧同款（右箭头贴着计数器右缘=0，这里也贴左缘=0）
            const bottom = (rrR && rrR.height > 0)
                ? Math.round((mr.bottom - rrR.top) - rrR.height / 2 - laH / 2)          // 左箭头对称化：与"右箭头"同一条中心线（两颗雪佛龙对齐）
                : Math.round((mr.bottom - cr.top) - cr.height / 2 - laH / 2);           // 没量到右箭头 ⇒ 退回对齐计数器（fail-open）
            if (la.style.getPropertyValue('left') !== 'auto') la.style.setProperty('left', 'auto');
            if (la.style.getPropertyValue('right') !== right + 'px') la.style.setProperty('right', right + 'px');
            if (la.style.getPropertyValue('bottom') !== bottom + 'px') la.style.setProperty('bottom', bottom + 'px');
        } catch { }
    }
    function __csBranchSwipeUnplace(el) {
        try {
            const la = el.querySelector('.swipe_left');
            if (!la) return;
            if (la.style.getPropertyValue('right')) la.style.removeProperty('right');
            if (la.style.getPropertyValue('left')) la.style.removeProperty('left');
            if (la.style.getPropertyValue('bottom')) la.style.removeProperty('bottom');
        } catch { }
    }

    // ★0.13.60 卡住的 hideAllSwipeButtons 自愈（作者实报：左右箭头和左下角悬浮条一起不见了，**原生的也没了**，刷新后才回来）：
    //   酒馆 sendMessageAsUser 是 hideSwipeButtons() → await Generate() → showSwipeButtons()；
    //   Generate 一旦**抛错**（中断/429/上游报错/页面被切走），showSwipeButtons() 那一步就被跳过
    //   ⇒ body 永久带着 hideAllSwipeButtons ⇒ 原生箭头、我们补的中间楼箭头、悬浮条**全被 CSS 藏掉**。
    //   只在"停止按钮不可见（确实没在生成）且已经卡住 >3s"时才清（真在生成时一个字节都不碰）。
    let __csHideAllSince = 0;
    // ★0.13.61b 「真的在生成」不能只看酒馆事件（GENERATION_ENDED 会漏，__csGenerating 可能卡死 15 分钟）：
    //   停止按钮可见 / body 上的 generating|swiping 标记 + **最近 15 秒内聊天 DOM 还有动静** ⇒ 才算活着。
    //   卡住的请求（报错/中断/上游不回）没有动静 ⇒ 15 秒后不再当作"在生成"，我们的箭头/悬浮条/酒馆的类都会放开。
    let __csChatActAt = 0;
    function __csGenAlive() {
        try {
            const stop = document.getElementById('mes_stop');
            const stopVisible = !!(stop && getComputedStyle(stop).display !== 'none');
            const ds = (document.body && document.body.dataset) || {};
            const live = stopVisible || ds.generating === 'true' || ds.swiping === 'true';
            if (!live) return false;
            return (Date.now() - (__csChatActAt || 0)) < 15000;
        } catch { return false; }
    }
    // 点击守卫：停止按钮还亮着就大概率在生成 ⇒ 不动（避免 swipe_picker 绕过酒馆的并发保护）；
    //   但"亮了超过 60 秒一点动静都没有" ⇒ 认定死了，允许用户自己点。
    function __csBranchClickBlocked() {
        try {
            const stop = document.getElementById('mes_stop');
            const stopVisible = !!(stop && getComputedStyle(stop).display !== 'none');
            if (!stopVisible) return false;
            return (Date.now() - (__csChatActAt || 0)) < 60000;
        } catch { return false; }
    }
    function __csHealStuckSwipeHide(force) {
        try {
            const body = document.body;
            if (!body || !body.classList.contains('hideAllSwipeButtons')) { __csHideAllSince = 0; return; }
            if (!force) {
                const stop = document.getElementById('mes_stop');
                const stopVisible = !!(stop && getComputedStyle(stop).display !== 'none');
                if (stopVisible) {
                    if (__csGenAlive()) { __csHideAllSince = 0; return; }     // 真在生成 ⇒ 不动
                    // ★0.13.61b 停止按钮亮着但 15 秒没有任何动静 ⇒ 请求已经死了，照治（否则箭头永远不回来）
                }
                const now = Date.now();
                if (!__csHideAllSince) __csHideAllSince = now;
                if (now - __csHideAllSince < 3000) return;                    // 给酒馆 3 秒自己收尾
            }
            const SHOW = (typeof __stCompat !== 'undefined' && __stCompat && typeof __stCompat.showSwipeButtons === 'function') ? __stCompat.showSwipeButtons : null;
            if (SHOW) { try { SHOW(); } catch { } }
            if (document.body.classList.contains('hideAllSwipeButtons')) document.body.classList.remove('hideAllSwipeButtons');
            __csHideAllSince = 0;
            console.warn('[chat-sync] 酒馆的「隐藏全部滑动按钮」卡住了（生成已结束但没摘），已自愈');
        } catch { }
    }
    function __csBranchSwipeSweep() {
        try { __csHealStuckSwipeHide(); } catch { }
        try {
            const c = ctx();
            const chatArr = c && Array.isArray(c.chat) ? c.chat : null;
            if (!chatArr) return 0;
            let n = 0;
            for (const el of document.querySelectorAll('#chat .mes[mesid]')) {
                const id = Number(el.getAttribute('mesid'));
                const want = __csBranchSwipeOk(chatArr, id);
                const has = el.classList.contains(CS_BRANCH_SWIPE_CLASS);
                if (want) {
                    if (!has) el.classList.add(CS_BRANCH_SWIPE_CLASS);
                    if (!el.classList.contains('swipes_visible')) el.classList.add('swipes_visible');   // 原生类：该楼"允许显示箭头"
                    __csBranchSwipePlace(el);
                    n++;
                } else if (has) {
                    el.classList.remove(CS_BRANCH_SWIPE_CLASS);
                    __csBranchSwipeUnplace(el);
                    // 只撤销"我们自己加的那个 swipes_visible"：该楼已成为最后一楼时，该类所有权归 ST，别碰（碰了会把原生箭头也藏掉）
                    if (!el.classList.contains('last_mes')) el.classList.remove('swipes_visible');
                }
            }
            return n;
        } catch (e) { console.warn('[chat-sync] 楼层箭头标记失败(忽略)', e); return 0; }
    }

    // 点击 → 原生 swipe()（左右循环；forceSwipeId 自己归一到 [0, n-1]）
    // 共用切版内核（楼内箭头与常驻悬浮条同一套：复核 → 原生 swipe() → 锚住楼底边）
    async function __csBranchSwitchFloor(id, dir, e) {
        if (__csBranchClickBlocked()) return;   // ★0.13.61b 还在生成（或刚停不久）⇒ 不动，避免打断/写坏
        const c = ctx();
        const chatArr = c && Array.isArray(c.chat) ? c.chat : null;
        if (!chatArr || !__csBranchSwipeOk(chatArr, id)) return;    // 点下去那一刻复核（可能拿到了过期标记/目标：刚被 ST 变成最后一楼等）
        const sw = c.swipe;
        if (!sw || typeof sw.to !== 'function') return;             // 老酒馆没导出该 API ⇒ fail-closed（控件照样显示，点了不响应）
        if (typeof sw.isAllowed === 'function' && !sw.isAllowed()) return;   // 与原生 picker 同款前置：生成中 / 正滑到一半 / 酒馆藏了箭头 ⇒ 不动
        const m = chatArr[id];
        const total = m.swipes.length;
        const cur = Math.min(Math.max(Number(m.swipe_id ?? 0) || 0, 0), total - 1);
        const next = (dir === 'right') ? (cur + 1) % total : (cur - 1 + total) % total;   // 左右循环
        const chatEl = document.getElementById('chat');
        const mesEl = document.querySelector('#chat .mes[mesid="' + id + '"]');
        const beforeRect = mesEl ? mesEl.getBoundingClientRect() : null;   // 锚：消息底边（= 楼内箭头点击点，也是"换完还看得见这一楼"的那条线）
        await sw.to(e, dir, { source: 'swipe_picker', forceMesId: id, forceSwipeId: next });
        // ★锚住"换版不跳"：不同版本长度可能差几千像素；换版后浏览器会钳位滚动条 ⇒ 下方内容整片位移（作者实报"视点乱跳"）。
        // 量"消息底边"换版前后的位移，用滚动补偿把它钉回原位（换完仍看得见这一楼的新版本；只动 scrollTop）。
        try {
            const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            await settle();
            let el2 = document.querySelector('#chat .mes[mesid="' + id + '"]') || mesEl;
            if (!el2 || !beforeRect) { __csBranchHudUpdate(); return; }
            let after = el2.getBoundingClientRect();
            if (after.height === beforeRect.height) { await new Promise((r) => setTimeout(r, 260)); await settle(); el2 = document.querySelector('#chat .mes[mesid="' + id + '"]') || mesEl; after = el2.getBoundingClientRect(); }
            const dy = after.bottom - beforeRect.bottom;
            if (chatEl && Number.isFinite(dy) && Math.abs(dy) > 1) chatEl.scrollTop += dy;
        } catch (e2) { }
        __csBranchHudUpdate();
    }
    async function __csBranchSwipeClick(e, dir) {
        try {
            if (e && typeof e.preventDefault === 'function') { e.preventDefault(); e.stopPropagation(); }
            const el = (e && e.currentTarget && e.currentTarget.closest) ? e.currentTarget.closest('.mes') : null;
            const id = el ? Number(el.getAttribute('mesid')) : NaN;
            await __csBranchSwitchFloor(id, dir, e);
        } catch (err) { console.warn('[chat-sync] 楼层切分支失败(忽略)', err); }
    }


    // ═══ ★0.13.52 常驻分支悬浮条（作者口径："常驻在画面右下角 然后点击的时候 就在当前位置换分支"）═══
    // 位置：钉在聊天区右下、输入栏上方（chat_width 非满宽也贴聊天那一列；手机档自适应）。
    // 目标（"当前位置"）= 视口里可见面积最大的"可切楼"（非最后、多版本、非用户/小系统/显式不可滑；复用 __csBranchSwipeOk）。
    // 点击：与楼内箭头共用 __csBranchSwitchFloor（同一套原生 swipe() + 同一个"锚住楼底边"补偿——换完仍看得见这一楼）。
    //       没有可切目标 ⇒ .cs-hud-off（淡 + 不可点）。
    // 跟随原生：body.hideAllSwipeButtons（生成中）⇒ 整条隐藏（fail-closed）。
    const CS_HUD_ID = 'cs_branch_hud';
    const __csBranchHudState = { targetId: null };
    let __csBranchHudTimer = null;
    function __csBranchHudEl() { return document.getElementById(CS_HUD_ID); }
    function __csBranchHudEnsure() {
        try {
            if (__csBranchHudEl() || !document.body) return;
            const hud = document.createElement('div');
            hud.id = CS_HUD_ID;
            hud.className = 'cs-hud-off';
            hud.innerHTML = '<div class="cs-hud-btn cs-hud-l fa-solid fa-chevron-left" role="button" tabindex="0" title="上一版（正在看的那一楼）"></div>'
                + '<div class="cs-hud-cnt">—</div>'
                + '<div class="cs-hud-btn cs-hud-r fa-solid fa-chevron-right" role="button" tabindex="0" title="下一版（正在看的那一楼）"></div>';
            hud.querySelector('.cs-hud-l').addEventListener('click', (e) => __csBranchHudSwitch(e, 'left'));
            hud.querySelector('.cs-hud-r').addEventListener('click', (e) => __csBranchHudSwitch(e, 'right'));
            document.body.appendChild(hud);
        } catch { }
    }
    function __csBranchHudTarget() {
        try {
            const c = ctx();
            const chatArr = c && Array.isArray(c.chat) ? c.chat : null;
            if (!chatArr) return null;
            const vh = window.innerHeight || 0;
            let best = null, bestVis = 0;
            for (const el of document.querySelectorAll('#chat .mes[mesid]')) {
                const id = Number(el.getAttribute('mesid'));
                if (!__csBranchSwipeOk(chatArr, id)) continue;
                const r = el.getBoundingClientRect();
                const vis = Math.min(r.bottom, vh) - Math.max(r.top, 0);
                if (vis > bestVis) { bestVis = vis; best = { id, n: chatArr[id].swipes.length, cur: Number(chatArr[id].swipe_id || 0) }; }
            }
            return bestVis >= 40 ? best : null;   // 可见不足 40px 不算"正在看这一楼"
        } catch { return null; }
    }
    function __csBranchHudUpdate() {
        try {
            try { __csHealStuckSwipeHide(); } catch { }
            try { document.body.classList.toggle('cs-gen-active', __csGenAlive()); } catch { }   // ★0.13.61/61b：只跟"真活着"走（生成事件会漏，停止按钮也可能是死的）
            __csBranchHudEnsure();
            const hud = __csBranchHudEl();
            if (!hud) return;
            if (settings.branchHud === false) { if (hud.style.display !== 'none') hud.style.display = 'none'; return; }   // 快捷入口里关掉 ⇒ 整条藏（0.13.53）
            if (hud.style.display === 'none') hud.style.display = '';
            const chat = document.getElementById('chat');
            if (chat) { const cr = chat.getBoundingClientRect(); hud.style.left = Math.max(10, Math.round(cr.left) + 12) + 'px'; hud.style.removeProperty('right'); }
            const form = document.getElementById('send_form');
            const fh = form ? form.getBoundingClientRect().height : 0;
            // ★窄屏（ST 手机布局）下 position:fixed 的竖轴 bottom 会被一个"高度 0 的包含块"接管（实测顶边被算成视口顶）
            //   ⇒ 改用 top 锚定：top = 视口高 - 底部偏移 - 条高（横轴 right 实测窄屏正常，不动）。
            const off = Math.min(Math.round((fh > 8 ? fh : 56) + 12), 140);   // 上限 140：send_form 量出怪值也不至于把条挤出去
            const hudH = Math.round(hud.getBoundingClientRect().height) || 31;
            hud.style.top = Math.max(8, Math.round((window.innerHeight || 0) - off - hudH)) + 'px';
            hud.style.removeProperty('bottom');
            const t = __csBranchHudTarget();
            __csBranchHudState.targetId = t ? t.id : null;
            const cnt = hud.querySelector('.cs-hud-cnt');
            if (t) {
                hud.classList.remove('cs-hud-off');
                const txt = (Math.min(Math.max(t.cur, 0), t.n - 1) + 1) + '/' + t.n;
                if (cnt && cnt.textContent !== txt) cnt.textContent = txt;
            } else {
                hud.classList.add('cs-hud-off');
                if (cnt && cnt.textContent !== '—') cnt.textContent = '—';
            }
        } catch { }
    }
    async function __csBranchHudSwitch(e, dir) {
        try {
            if (e && typeof e.preventDefault === 'function') { e.preventDefault(); e.stopPropagation(); }
            const id = __csBranchHudState.targetId;
            if (id == null) return;
            await __csBranchSwitchFloor(Number(id), dir, e);   // 与楼内箭头同一套内核（含"锚住楼底边"）
        } catch (err) { console.warn('[chat-sync] 悬浮条切分支失败(忽略)', err); }
    }
    // 0.13.54 开关位置：作者口径"放在 快捷入口分页里"（悬浮球菜单里那条已撤）——见面板「快捷入口」卡的 cs_branch_hud_enabled。
    (function __csBranchHudWatch() {
        const later = () => { clearTimeout(__csBranchHudTimer); __csBranchHudTimer = setTimeout(__csBranchHudUpdate, 80); };
        if (typeof jQuery !== 'undefined') {
            jQuery(() => {
                __csBranchHudEnsure();
                __csBranchHudUpdate();
                try {
                    const chat = document.getElementById('chat');
                    if (chat) chat.addEventListener('scroll', later, { passive: true });
                    window.addEventListener('resize', later, { passive: true });
                } catch { }
                setInterval(__csBranchHudUpdate, 1500);   // 兜底轮询（与面板自愈同款）
            });
        }
        eventSource.on(event_types.CHAT_CHANGED, () => setTimeout(__csBranchHudUpdate, 400));
    })();
    // 自愈（同 __csWatchPanel 手法：MutationObserver + 兜底轮询）
    (function __csWatchBranchSwipes() {
        let timer = null;
        const run = () => { try { __csBranchSwipeSweep(); } catch { } };
        const later = () => { __csChatActAt = Date.now(); clearTimeout(timer); timer = setTimeout(run, 120); };   // ★0.13.61b 有动静=还活着
        if (typeof jQuery !== 'undefined') {
            jQuery(() => {
                try {
                    $(document).on('click', '#chat .mes.' + CS_BRANCH_SWIPE_CLASS + ' .swipe_left', (e) => __csBranchSwipeClick(e, 'left'));
                    $(document).on('click', '#chat .mes.' + CS_BRANCH_SWIPE_CLASS + ' .swipe_right', (e) => __csBranchSwipeClick(e, 'right'));
                } catch (e) { console.warn('[chat-sync] 楼层箭头点击绑定失败(忽略)', e); }
                run();   // 首次
                try { injectSettingsCss(); } catch { }   // 保底：面板没挂上时也要有那条"只改显隐"的 CSS（幂等）
                try { new MutationObserver(later).observe(document.getElementById('chat') || document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'mesid'] }); } catch { }
                setInterval(run, 5000);   // 兜底轮询（与面板自愈同款；覆盖 MutationObserver 覆盖不到的重建方式）
            });
        }
    })();
    eventSource.on(event_types.CHAT_CHANGED, () => setTimeout(() => { try { __csBranchSwipeSweep(); } catch { } }, 300));

    return {
        setBranchSwipe(v) { __csBranchSwipeDisabled = !v; __csBranchSwipeSweep(); return !__csBranchSwipeDisabled; },
        branchSwipeSweep: __csBranchSwipeSweep,
        branchSwipeOk: __csBranchSwipeOk,
        healStuckSwipeHide: __csHealStuckSwipeHide,
        hudUpdate: __csBranchHudUpdate,
        hudTargetId: () => __csBranchHudState.targetId,
    };
}
