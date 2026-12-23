// 统一同步调度状态机（零 DOM 依赖，支持纯 Node 单测与浏览器 ESM 双运行）
// 职责：全局令牌互斥锁、防重入与防跨聊串写的会话纪元取消令牌（防 A→B→A 竞态）、
//       生成中 watchdog 守卫、自动同步队列调度、受控并发工具 csMapLimit、读取异常汇总器。
import { recordDiag } from '../shared/errors.js?b=0.15.1';

export const UPLOAD_CONCURRENCY = 1;
export const CS_CF_WRITE_CONCURRENCY = 4;
export const DEFAULT_GEN_WATCHDOG_MS = 15 * 60 * 1000;
export const DEFAULT_AUTO_PUSH_COOLDOWN_MS = 20000;

// 受控并发执行 items：
// - limit <= 1：严格串行，保持原顺序；
// - limit > 1：最多 limit 个并发 worker，单条异常装入 { e } 而不打断其余项。
export async function csMapLimit(items, limit, fn) {
    const arr = Array.from(items || []);
    const out = new Array(arr.length);
    const n = Math.max(1, Math.min(Number(limit) || 1, arr.length || 1));
    let next = 0;
    const worker = async () => {
        for (;;) {
            const i = next++;
            if (i >= arr.length) return;
            try {
                out[i] = { v: await fn(arr[i], i) };
            } catch (e) {
                out[i] = { e };
            }
        }
    };
    await Promise.all(Array.from({ length: n }, () => worker()));
    return out;
}

export function createIssueCollector() {
    let issues = [];
    let emptySkipped = 0;

    return {
        add(chat, reason) {
            try { issues.push({ chat: String(chat || ''), reason: String(reason || '') }); } catch { }
        },
        takeIssues() {
            const copy = issues.slice();
            issues = [];
            return copy;
        },
        peekIssues() {
            return issues.slice();
        },
        addEmpty() {
            emptySkipped++;
        },
        takeEmpty() {
            const n = emptySkipped;
            emptySkipped = 0;
            return n;
        },
        reset() {
            issues = [];
            emptySkipped = 0;
        },
        formatIssuesText(list, pluginVersion = '') {
            const arr = Array.isArray(list) ? list : [];
            const out = ['=== 一键云同步 · 聊天读取异常清单 ==='];
            if (pluginVersion) out.push('插件版本: ' + pluginVersion);
            out.push('共 ' + arr.length + ' 条聊天读取失败（未覆盖云端原件）：');
            for (const it of arr) out.push('  - ' + it.chat + ' ｜' + it.reason);
            out.push('（把以上内容整段复制发给作者即可定位；若这些角色有同名卡，先确认插件版本 ≥0.13.7）');
            return out.join('\n');
        },
    };
}

export function createSyncEngine(deps) {
    const {
        settings,
        getContext,
        isConfigured,
        isCf,
        isGeneratingDom,
        isConflictBusy,
        onHideBusy,
        onGenActiveChange,
        onAutoPush,
        onAutoPull,
        notify,
        now = () => Date.now(),
        setTimer = (fn, ms) => setTimeout(fn, ms),
        clearTimer = (id) => clearTimeout(id),
        genWatchdogMs = DEFAULT_GEN_WATCHDOG_MS,
        autoPushCooldownMs = DEFAULT_AUTO_PUSH_COOLDOWN_MS,
    } = deps;

    const ctx = () => (typeof getContext === 'function' ? (getContext() || {}) : {});
    const emitNotify = (level, msg) => {
        try { if (typeof notify === 'function') notify(level, msg); } catch { }
    };
    const shouldAuto = () => Boolean(typeof isConfigured === 'function' && isConfigured());

    // ── 1) 全局令牌互斥锁（token 归属校验，杜绝误解锁其它进行中的同步） ──
    let lockToken = null;
    let lockOwner = '';
    let lockSeq = 0;

    function tryBusy(owner = 'sync') {
        if (lockToken !== null) return false;
        lockSeq++;
        lockToken = { id: lockSeq, owner: String(owner || 'sync'), at: now() };
        lockOwner = lockToken.owner;
        return lockToken;
    }

    function releaseBusy(token) {
        if (!token || token !== lockToken) {
            return false;
        }
        lockToken = null;
        lockOwner = '';
        try { if (typeof onHideBusy === 'function') onHideBusy(); } catch { }
        return true;
    }

    function isBusy() {
        return lockToken !== null;
    }

    function busyOwner() {
        return lockOwner;
    }

    async function withBusyLock(owner, fn) {
        const tok = tryBusy(owner);
        if (!tok) return { skipped: true, reason: 'busy', activeOwner: lockOwner };
        try {
            return { skipped: false, value: await fn(tok) };
        } finally {
            releaseBusy(tok);
        }
    }

    function writeConc() {
        return settings && settings.__benchSerial
            ? 1
            : (typeof isCf === 'function' && isCf() ? CS_CF_WRITE_CONCURRENCY : UPLOAD_CONCURRENCY);
    }

    // ── 2) 会话目标与防 ABA 纪元取消令牌 ──
    let sessionEpoch = 1;
    let autoOpenedTarget = '';
    const autoPending = new Map(); // kind ('push'|'pull') -> { target, epoch, option, timer }
    let autoRunning = false;
    let lastAutoPush = null; // { target, at }

    function currentSyncTarget() {
        const current = ctx();
        const avatar = current.characters?.[current.characterId]?.avatar;
        if (!avatar || !current.chatId || current.groupId) return '';
        return JSON.stringify([
            avatar,
            current.chatId,
            settings.backend,
            settings.server,
            settings.owner,
            settings.repo,
            settings.cfUrl,
        ]);
    }

    function currentSessionEpoch() {
        return sessionEpoch;
    }

    function createCancellationToken(explicitTarget) {
        const snapEpoch = sessionEpoch;
        const snapTarget = explicitTarget !== undefined ? String(explicitTarget || '') : currentSyncTarget();
        return {
            epoch: snapEpoch,
            target: snapTarget,
            isCancelled() {
                if (sessionEpoch !== snapEpoch) return true;
                if (!snapTarget) return true;
                return currentSyncTarget() !== snapTarget;
            },
        };
    }

    // ── 3) 生成状态与 watchdog（消费匹配的活跃生成上下文：停止/重复结束/切聊后迟到结束一律不排队！） ──
    let generating = false;
    let genWatchdog = null;
    let activeGen = null; // { target, epoch } | null

    function clearGenWatchdog() {
        if (genWatchdog !== null) {
            clearTimer(genWatchdog);
            genWatchdog = null;
        }
    }

    function isReallyGenerating() {
        if (!generating) return false;
        if (typeof isGeneratingDom === 'function') {
            try { return Boolean(isGeneratingDom()); } catch { return generating; }
        }
        return generating;
    }

    function onGenerationStarted() {
        generating = true;
        activeGen = { target: currentSyncTarget(), epoch: sessionEpoch };
        try { if (typeof onGenActiveChange === 'function') onGenActiveChange(true); } catch { }
        clearGenWatchdog();
        genWatchdog = setTimer(() => {
            if (generating) {
                recordDiag('warn', 'sync-engine', '生成标志 watchdog 兜底清除（疑似上游 GENERATION_ENDED 未触发）');
                generating = false;
                activeGen = null;
            }
            try { if (typeof onGenActiveChange === 'function') onGenActiveChange(false); } catch { }
            genWatchdog = null;
        }, genWatchdogMs);
        if (autoPending.get('push')?.option === 'autoSyncOnReply') {
            cancelPendingAuto('push');
        }
    }

    function onGenerationStopped() {
        generating = false;
        activeGen = null;
        try { if (typeof onGenActiveChange === 'function') onGenActiveChange(false); } catch { }
        clearGenWatchdog();
    }

    function onGenerationEnded() {
        const gen = activeGen;
        onGenerationStopped();
        // 必须消费一个与之匹配的活跃生成上下文：停止后、重复结束、孤立结束或生成期间已切聊均绝不排队！
        if (!gen || !gen.target) return false;
        const curTarget = currentSyncTarget();
        if (curTarget !== gen.target || sessionEpoch !== gen.epoch) {
            return false;
        }
        const waitSec = Math.min(600, Math.max(1, Math.round(Number(settings.autoSyncReplyWaitSec) || 20)));
        return queueAuto('push', 'autoSyncOnReply', waitSec * 1000, curTarget, sessionEpoch);
    }

    // ── 4) 自动同步事件队列（防重入、冷却、切聊取消） ──
    function cancelPendingAuto(kind) {
        const pending = autoPending.get(kind);
        if (pending && pending.timer !== null) clearTimer(pending.timer);
        autoPending.delete(kind);
    }

    function cancelAllPending(bumpEpoch = true) {
        for (const kind of Array.from(autoPending.keys())) cancelPendingAuto(kind);
        if (bumpEpoch) {
            sessionEpoch++;
            autoOpenedTarget = currentSyncTarget();
        }
    }

    function queueAuto(kind, option, delay, target = currentSyncTarget(), epoch = sessionEpoch) {
        if (!shouldAuto() || !settings[option] || !target) return false;
        // 切聊/渲染事件不得插队顶掉正在等待无重roll窗口的回复自动上传
        if (kind === 'push' && option !== 'autoSyncOnReply' && autoPending.get(kind)?.option === 'autoSyncOnReply') {
            return false;
        }
        cancelPendingAuto(kind);
        const pending = { target, epoch, option, timer: null };
        autoPending.set(kind, pending);
        const run = async () => {
            if (autoPending.get(kind) !== pending) return;
            if (
                pending.epoch !== sessionEpoch
                || pending.target !== currentSyncTarget()
                || !shouldAuto()
                || !settings[pending.option]
            ) {
                autoPending.delete(kind);
                return;
            }
            const pushWait = (kind === 'push' && lastAutoPush && lastAutoPush.target === pending.target)
                ? Math.max(0, autoPushCooldownMs - (now() - lastAutoPush.at))
                : 0;
            const conflictActive = Boolean(typeof isConflictBusy === 'function' && isConflictBusy());
            if (pushWait || autoRunning || isBusy() || conflictActive || isReallyGenerating()) {
                pending.timer = setTimer(run, Math.max(pushWait, 800));
                return;
            }
            autoPending.delete(kind);
            autoRunning = true;
            const token = createCancellationToken(pending.target);
            try {
                const ok = kind === 'push'
                    ? (typeof onAutoPush === 'function' ? await onAutoPush(token) : false)
                    : (typeof onAutoPull === 'function' ? await onAutoPull(token) : false);
                // 仅在自动上传真正执行且未取消时计入冷却窗口，失败或跳过不误封 20 秒！
                if (kind === 'push' && ok !== false && !token.isCancelled()) {
                    lastAutoPush = { target: pending.target, at: now() };
                }
            } catch (error) {
                recordDiag('warn', 'sync-engine', `自动${kind === 'push' ? '上传' : '拉取'}失败`, {
                    kind, option: pending.option, error: String((error && error.message) || error),
                });
                emitNotify('warning', `自动${kind === 'push' ? '上传' : '拉取'}失败：${String((error && error.message) || error)}`);
            } finally {
                autoRunning = false;
            }
        };
        pending.timer = setTimer(run, Math.max(0, Number(delay) || 0));
        return true;
    }

    function onMessageSent() {
        return queueAuto('push', 'autoSyncOnSend', 500, currentSyncTarget(), sessionEpoch);
    }

    function noticeChatChange() {
        const target = currentSyncTarget();
        if (target === autoOpenedTarget) return false;
        autoOpenedTarget = target;
        sessionEpoch++;
        cancelPendingAuto('push');
        cancelPendingAuto('pull');
        if (!target) return true;
        queueAuto('pull', 'autoSyncOnOpen', 350, target, sessionEpoch);
        queueAuto('push', 'autoSyncOnSwitch', settings.autoSyncOnOpen ? 600 : 350, target, sessionEpoch);
        return true;
    }

    function resetBackendState() {
        cancelAllPending(true);
        lastAutoPush = null;
    }

    function getStateSnapshot() {
        return {
            busy: isBusy(),
            busyOwner: lockOwner,
            sessionEpoch,
            generating,
            reallyGenerating: isReallyGenerating(),
            autoRunning,
            autoOpenedTarget,
            pendingKinds: [...autoPending.keys()],
            pendingDetail: Object.fromEntries(
                [...autoPending.entries()].map(([k, v]) => [k, { option: v.option, epoch: v.epoch, target: v.target }])
            ),
            lastAutoPush: lastAutoPush ? { ...lastAutoPush } : null,
        };
    }

    return {
        tryBusy,
        releaseBusy,
        isBusy,
        busyOwner,
        withBusyLock,
        writeConc,
        currentSyncTarget,
        currentSessionEpoch,
        createCancellationToken,
        isReallyGenerating,
        onGenerationStarted,
        onGenerationEnded,
        onGenerationStopped,
        onMessageSent,
        cancelPendingAuto,
        cancelAllPending,
        queueAuto,
        noticeChatChange,
        resetBackendState,
        getStateSnapshot,
        // 兼容旧状态访问器
        isGeneratingFlag: () => generating,
        setGeneratingFlag: (v) => { generating = Boolean(v); },
    };
}
