// st-chat-sync / src/shared/errors.js
// Unified error classification + secret-redacted diagnostic ring buffer (zero DOM dependency).

export const DIAG_MAX = 80;

export class SyncError extends Error {
    constructor(message, opts = {}) {
        super(String(message || '同步失败'));
        this.name = 'SyncError';
        this.code = opts.code || 'SYNC_ERROR';
        this.category = opts.category || 'unknown'; // network | auth | rate_limit | conflict | not_found | integrity | validation | unknown
        this.status = Number.isFinite(opts.status) ? opts.status : 0;
        this.retryable = Boolean(opts.retryable);
        this.path = opts.path ? String(opts.path) : '';
        if (opts.cause !== undefined) this.cause = opts.cause;
        if (opts.csNetErr) this.csNetErr = true;
        if (opts.ambiguous) this.ambiguous = true;
        if (opts.fallbackSingle) this.fallbackSingle = true;
    }
}

export function classifyError(err) {
    if (!err) return 'unknown';
    if (err instanceof SyncError && err.category) return err.category;
    const status = Number(err.status || 0);
    if (status === 401 || status === 403) return /限流|额度|rate limit/i.test(String(err.message || '')) ? 'rate_limit' : 'auth';
    if (status === 404) return 'not_found';
    if (status === 409) return 'conflict';
    if (status === 429) return 'rate_limit';
    const msg = String((err && err.message) || err || '');
    if (err.csNetErr || err.name === 'AbortError' || /超时|连接被掐|连不上|failed to fetch|network|ECONN|ETIMEDOUT/i.test(msg)) return 'network';
    if (/令牌无效|访问码不对|没有该仓库的读写权限|云端拒绝（403）|后端拒绝了（403）/.test(msg)) return 'auth';
    if (/限流|额度用完|429/.test(msg)) return 'rate_limit';
    if (/409|另一台设备|另一端改过|冲突/.test(msg)) return 'conflict';
    if (/损坏|校验失败|缺失|UTF-8|不完整|无效|没有返回/.test(msg)) return 'integrity';
    return 'unknown';
}

export function redactSecrets(input, extraSecrets = []) {
    let text = String(input == null ? '' : input);
    if (!text) return '';
    // Redact known token / key query parameters and auth headers
    text = text.replace(/([?&](?:access_token|private_token|token|key)=)[^&\s"'<>]+/gi, '$1***');
    text = text.replace(/((?:Authorization|X-YWP-KEY|PRIVATE-TOKEN)\s*[:=]\s*)(?:(?:Bearer|token)\s+)?[^\s,;'"<>]+/gi, '$1***');
    text = text.replace(/\bywp1:[A-Za-z0-9_-]{8,}\b/g, 'ywp1:***[REDACTED]');
    text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr|glpat)-[A-Za-z0-9_-]{8,}\b/g, '[TOKEN_REDACTED]');
    text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{12,}\b/g, '[TOKEN_REDACTED]');
    text = text.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[APIKEY_REDACTED]');
    if (Array.isArray(extraSecrets)) {
        for (const secret of extraSecrets) {
            const s = String(secret || '').trim();
            if (s.length >= 4) text = text.split(s).join('***');
        }
    }
    return text;
}

const __diagRing = [];

export function extractSafeErrorMeta(err) {
    const rawMsg = String((err && err.message) || err || '');
    const httpMatch = /\bHTTP\s*(\d{3})\b|^\s*(\d{3})\s*$/i.exec(rawMsg);
    const status = Number((err && err.status) || (httpMatch && (httpMatch[1] || httpMatch[2])) || 0);
    const codeMatch = /\b((?:CARDS?|CHAT|WORLD|CF|SYNC|MIRROR)_[A-Z0-9_]{3,})\b/.exec(rawMsg);
    const code = String((err && err.code) || (codeMatch && codeMatch[1]) || '');
    let category = classifyError(err);
    if (category === 'unknown' && status > 0) {
        if (status === 401 || status === 403) category = 'auth';
        else if (status === 404) category = 'not_found';
        else if (status === 409) category = 'conflict';
        else if (status === 429) category = 'rate_limit';
        else if (status >= 500) category = 'network';
    }
    const out = { category };
    if (code) out.code = code;
    if (status > 0) out.status = status;
    if (err && err.path) out.path = String(err.path);
    if (err && err.name && err.name !== 'Error' && err.name !== 'SyncError') out.errorName = String(err.name);
    return out;
}

export function recordDiag(level, scope, message, meta = null, extraSecrets = []) {
    const knownLevels = new Set(['debug', 'info', 'warn', 'error']);
    let lvl = String(level || 'info').toLowerCase();
    let sc = scope;
    let msg = message;
    let mt = meta;
    let secrets = extraSecrets;
    if (!knownLevels.has(lvl)) {
        // 兼容简写签名 recordDiag(scope, message, errOrMeta, extraSecrets)
        sc = String(level || 'sync');
        msg = String(scope || '');
        if (message instanceof Error) {
            lvl = 'warn';
            mt = extractSafeErrorMeta(message);
        } else if (message && typeof message === 'object') {
            lvl = 'warn';
            mt = message;
        } else if (message !== undefined && message !== null) {
            lvl = 'warn';
            mt = extractSafeErrorMeta(message);
        } else {
            lvl = 'info';
            mt = null;
        }
        secrets = Array.isArray(meta) ? meta : [];
    }
    const entry = {
        ts: new Date().toISOString(),
        level: lvl,
        scope: String(sc || 'sync'),
        message: redactSecrets(msg, secrets).slice(0, 400),
    };
    if (mt && typeof mt === 'object') {
        const cleanMeta = {};
        for (const [k, v] of Object.entries(mt)) {
            if (/token|key|secret|password|auth/i.test(k)) continue;
            cleanMeta[k] = typeof v === 'string' ? redactSecrets(v, secrets).slice(0, 200) : v;
        }
        if (Object.keys(cleanMeta).length) entry.meta = cleanMeta;
    }
    __diagRing.push(entry);
    if (__diagRing.length > DIAG_MAX) __diagRing.splice(0, __diagRing.length - DIAG_MAX);
    return entry;
}

export function getDiagLog() {
    return __diagRing.map((e) => ({ ...e, ...(e.meta ? { meta: { ...e.meta } } : {}) }));
}

export function clearDiagLog() {
    __diagRing.length = 0;
}

export function classifyDiagPath(rawPath) {
    const p = String(rawPath || '').trim();
    if (!p) return '[empty-path]';
    if (/^sync\/.+\/cards\.json$/i.test(p)) return '[card-index]';
    if (/^sync\/.+\/cards\/.+world\.json$/i.test(p) || /^sync\/.+\/world\.json$/i.test(p)) return '[card-world]';
    if (/^sync\/.+\/cards\//i.test(p)) return '[card-body]';
    if (/^sync\/.+\/character\.png(?:\.manifest\.json|\.parts\/.*)?$/i.test(p)) return '[card-mirror]';
    if (/^sync\/.+\/chat-list\.json$/i.test(p)) return '[chat-list]';
    if (/^sync\/.+\/chats\/?$/i.test(p)) return '[chat-dir]';
    if (/^sync\/.+\/chats\//i.test(p)) return '[chat-file]';
    if (/^sync\//i.test(p)) return '[sync-path]';
    if (/^config-sync\//i.test(p)) return '[config-path]';
    if (/^sync-config\//i.test(p)) return '[archive-path]';
    return '[redacted-path]';
}

export function redactPathsAndNames(input, extraNames = []) {
    let text = String(input == null ? '' : input);
    if (!text) return '';
    // 按锚定云端结构脱敏（不依赖标点猜名字边界：兼容括号、撇号、逗号、空格、中英文、单字及仅云端存在的名称与聊天标题）
    text = text.replace(/sync\/[^\n\r]+?\/chats\/[^\n\r]+?(?=$|[\r\n]| · |[）)\]}"])/gi, '[chat-file]');
    text = text.replace(/sync\/[^\n\r]+?\/chats\/?(?=$|[\r\n\s：:。；;）)\]}"])/gi, '[chat-dir]');
    text = text.replace(/sync\/[^\n\r]+?\/cards\.json/gi, '[card-index]');
    text = text.replace(/sync\/[^\n\r]+?\/cards\/[^\n\r]+?world\.json/gi, '[card-world]');
    text = text.replace(/sync\/[^\n\r]+?\/cards\/[^\n\r]+?(?=$|[\r\n\s]| · |[）)\]}"])/gi, '[card-body]');
    text = text.replace(/sync\/[^\n\r]+?\/character\.png(?:\.manifest\.json|\.parts\/[^\n\r]+?(?=$|[\r\n\s]| · |[）)\]}"]))?/gi, '[card-mirror]');
    text = text.replace(/sync\/[^\n\r]+?\/world\.json/gi, '[card-world]');
    text = text.replace(/sync\/[^\n\r]+?\/chat-list\.json/gi, '[chat-list]');
    text = text.replace(/sync\/[^\n\r]+?(?=$|[\r\n]| · )/gi, '[sync-path]');
    text = text.replace(/config-sync\/[^\n\r]+?\.(?:json|png|txt|js)(?=$|[\r\n\s：:。；;）)\]}"])/gi, '[config-path]');
    text = text.replace(/config-sync\/[^\n\r]+?(?=$|[\r\n]| · )/gi, '[config-path]');
    text = text.replace(/sync-config\/[^\n\r]+?(?=$|[\r\n]| · )/gi, '[archive-path]');
    text = text.replace(/「[^」\n\r]{1,120}」/g, '「[REDACTED]」');
    if (Array.isArray(extraNames)) {
        for (const nm of extraNames) {
            const s = String(nm || '').trim();
            if (s.length >= 2) text = text.split(s).join('[CHAR]');
        }
    }
    return text;
}

const DIAG_SAFE_META_KEYS = new Set([
    'method', 'status', 'code', 'plat', 'bytes', 'serverVersion',
    'phase', 'count', 'category', 'retryable', 'kind', 'errorName',
]);

function sanitizeDiagMetaForReport(meta, extraSecrets = [], extraNames = []) {
    if (!meta || typeof meta !== 'object') return null;
    const out = {};
    for (const [k, v] of Object.entries(meta)) {
        if (/token|key|secret|password|auth/i.test(k)) continue;
        if (/(?:path|dir|file)$/i.test(k) || (typeof v === 'string' && /^(?:sync|config-sync|sync-config)\//i.test(v.trim()))) {
            out[k] = classifyDiagPath(v);
            continue;
        }
        if (DIAG_SAFE_META_KEYS.has(k)) {
            out[k] = typeof v === 'string' ? redactSecrets(v, extraSecrets).slice(0, 120) : v;
            continue;
        }
        if (k === 'error' || k === 'detail') {
            // 不直接复制任意外部/二次传递错误文本（防止其中带入无路径特征的裸角色名或聊天标题），仅提取安全结构化分类/错误码/状态码
            const safeErr = extractSafeErrorMeta(typeof v === 'string' ? { message: v } : v);
            const parts = [safeErr.category];
            if (safeErr.code) parts.push(safeErr.code);
            if (safeErr.status) parts.push('HTTP_' + safeErr.status);
            out[k] = parts.join(':');
            continue;
        }
        // 未知/潜在敏感元数据默认脱敏，禁止任意新增字段绕过隐私检查
        out[k] = '[REDACTED]';
    }
    return Object.keys(out).length ? out : null;
}

export function formatDiagReport(extraSecrets = [], extraNames = []) {
    return __diagRing
        .map((e) => {
            const cleanMsg = redactPathsAndNames(redactSecrets(e.message, extraSecrets), extraNames);
            const cleanMeta = sanitizeDiagMetaForReport(e.meta, extraSecrets, extraNames);
            return `[${e.ts}] [${e.level.toUpperCase()}] [${e.scope}] ${cleanMsg}${cleanMeta ? ' ' + JSON.stringify(cleanMeta) : ''}`;
        })
        .join('\n');
}

// 脱敏网络请求分类统计（不含任何 URL、仓库名、令牌、访问码或聊天内容，仅用于诊断与性能观测）
const __netStats = {
    startedAt: Date.now(),
    total: 0,
    read_ok: 0,
    read_404: 0,
    write_404: 0,
    delete_404: 0,
    write_ok: 0,
    delete_ok: 0,
    conflict: 0,
    rate_limit: 0,
    server_5xx: 0,
    network_err: 0,
    other_4xx: 0,
    uploadBytes: 0,
    downloadBytes: 0,
    totalMs: 0,
};

export function recordNetStat({ method = 'GET', status = 0, upBytes = 0, downBytes = 0, ms = 0, networkError = false } = {}) {
    const m = String(method || 'GET').toUpperCase();
    const st = Number(status) || 0;
    __netStats.total++;
    if (Number.isFinite(upBytes) && upBytes > 0) __netStats.uploadBytes += Math.round(upBytes);
    if (Number.isFinite(downBytes) && downBytes > 0) __netStats.downloadBytes += Math.round(downBytes);
    if (Number.isFinite(ms) && ms > 0) __netStats.totalMs += Math.round(ms);
    if (networkError || st <= 0) {
        __netStats.network_err++;
    } else if (st === 404) {
        if (m === 'DELETE') __netStats.delete_404++;
        else if (m === 'PUT' || m === 'POST' || m === 'PATCH') __netStats.write_404++;
        else __netStats.read_404++;
    } else if (st === 409) {
        __netStats.conflict++;
    } else if (st === 429) {
        __netStats.rate_limit++;
    } else if (st >= 500) {
        __netStats.server_5xx++;
    } else if (st >= 400) {
        __netStats.other_4xx++;
    } else if (st >= 200 && st < 300) {
        if (m === 'DELETE') __netStats.delete_ok++;
        else if (m === 'PUT' || m === 'POST' || m === 'PATCH') __netStats.write_ok++;
        else __netStats.read_ok++;
    }
}

export function getNetStats() {
    return { ...__netStats };
}

export function resetNetStats() {
    __netStats.startedAt = Date.now();
    __netStats.total = 0;
    __netStats.read_ok = 0;
    __netStats.read_404 = 0;
    __netStats.write_404 = 0;
    __netStats.delete_404 = 0;
    __netStats.write_ok = 0;
    __netStats.delete_ok = 0;
    __netStats.conflict = 0;
    __netStats.rate_limit = 0;
    __netStats.server_5xx = 0;
    __netStats.network_err = 0;
    __netStats.other_4xx = 0;
    __netStats.uploadBytes = 0;
    __netStats.downloadBytes = 0;
    __netStats.totalMs = 0;
    return getNetStats();
}

export function formatNetStatsSummary() {
    const s = __netStats;
    const fmtSize = (b) => b >= 1048576 ? `${(b / 1048576).toFixed(2)}MB` : `${(b / 1024).toFixed(1)}KB`;
    return `总计=${s.total} (读成功=${s.read_ok}, 读404=${s.read_404}, 写404=${s.write_404}, 删404=${s.delete_404}, 写成功=${s.write_ok}, 删成功=${s.delete_ok}, 冲突=${s.conflict}, 限流=${s.rate_limit}, 5xx=${s.server_5xx}, 网络异常=${s.network_err}, 其它4xx=${s.other_4xx}) | 上行=${fmtSize(s.uploadBytes)} 下行=${fmtSize(s.downloadBytes)} 累计耗时=${(s.totalMs / 1000).toFixed(1)}s`;
}
