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
            mt = { error: String(message.message || message), ...(message.code ? { code: String(message.code) } : {}), ...(message.status ? { status: Number(message.status) } : {}) };
        } else if (message && typeof message === 'object') {
            lvl = 'warn';
            mt = message;
        } else if (message !== undefined && message !== null) {
            lvl = 'warn';
            mt = { detail: String(message) };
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

export function formatDiagReport(extraSecrets = []) {
    return __diagRing
        .map((e) => `[${e.ts}] [${e.level.toUpperCase()}] [${e.scope}] ${redactSecrets(e.message, extraSecrets)}${e.meta ? ' ' + redactSecrets(JSON.stringify(e.meta), extraSecrets) : ''}`)
        .join('\n');
}
