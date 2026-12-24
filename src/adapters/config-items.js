// 酒馆配置分项统一适配器（6 大核心分项：连接预设 / 主题 / 全局正则 / User 人设与头像 / API 密钥配置 / 酒馆助手脚本 + 拓展插件 + 配置整包备份恢复）
// 统一接口：{ id, label, readLocal, readCloud, fingerprint, applyCloud, uploadLocal, deleteItems }
// Phase 4 根治的 P0/P1 真隐患：
//   - P0: EXT_MANIFEST_PATH 读失败/损坏不再吞错退化成 {} 覆写清空云端全部拓展清单（改为单次严格读取 + CAS 回写）；
//   - P0: importSelectedApiProfiles 中 __secretWrite 失败不再静默吞错误报成功（如实失败中止并保护原配置）；
//   - P1: User 人设上传/备份/下载读取云端 .meta.json 不再吞掉网络错误（防止弱网把人设名/描述覆盖成空）；
//   - P1: 酒馆助手脚本上传/删云端不再把网络异常吞成 404。

import { SyncError, recordDiag } from '../shared/errors.js?b=0.15.3';
import { gitBlobSha, jsonStableString, safeName as __safeName } from '../shared/codec.js?b=0.15.3';
import { PLUGIN_VERSION, CONFIG_KEEP_KEYS } from '../shared/state.js?b=0.15.3';
import { runBoundedGitHubBatchUpload } from '../transport/github-batch.js?b=0.15.3';
import { humanBytes } from './cleaner.js?b=0.15.3';

export const CONN_PRESET_GROUPS = [
    { key: 'openai_settings', apiId: 'openai', label: '预设', cloudDir: 'config-sync/connections/openai' },
];
export const CONN_NAME_KEY = {
    openai_settings: 'openai_setting_names',
    novelai_settings: 'novelai_setting_names',
    koboldai_settings: 'koboldai_setting_names',
    textgenerationwebui_presets: 'textgenerationwebui_preset_names',
};
export const CONN_SENSITIVE_FIELDS = ['ai21_model','aimlapi_model','azure_api_version','azure_base_url','azure_deployment_name','azure_openai_model','bypass_status_check','chat_completion_source','chutes_model','claude_model','cohere_model','cometapi_model','custom_exclude_body','custom_include_body','custom_include_headers','custom_model','custom_prompt_post_processing','custom_url','deepseek_model','electronhub_model','fireworks_model','google_model','groq_model','group_models','minimax_endpoint','minimax_model','mistralai_model','moonshot_model','nanogpt_model','nanogpt_payg_override','nanogpt_provider','openai_model','openrouter_allow_fallbacks','openrouter_middleout','openrouter_model','openrouter_providers','openrouter_quantizations','openrouter_use_fallback','perplexity_model','pollinations_model','proxy_password','reverse_proxy','show_external_models','siliconflow_endpoint','siliconflow_model','sort_models','vertexai_auth_mode','vertexai_express_project_id','vertexai_model','vertexai_region','workers_ai_account_id','workers_ai_model','xai_model','zai_endpoint','zai_model'];
export const THEME_CLOUD_DIR = 'config-sync/themes';
export const REGEX_CLOUD_DIR = 'config-sync/regex';
export const USER_CLOUD_DIR = 'config-sync/user';
export const EXT_MANIFEST_PATH = 'config-sync/extensions/manifest.json';
export const EXT_CONFIGS_DIR = 'config-sync/extensions/configs';
export const EXT_BUNDLES_DIR = 'config-sync/extensions/bundles';
export const TH_SCRIPTS_DIR = 'config-sync/tavern-helper/scripts';
export const API_CLOUD_DIR = 'config-sync/api-profiles';
export const CONFIG_CHUNK_MAX = 800000;

export function _connPresetVisible(name) {
    return typeof name === 'string' && name !== '' && name !== 'Default' && !name.includes('.bak-') && !name.startsWith('__');
}
export function stripPresetSensitiveFields(preset) {
    const o = { ...(preset || {}) };
    let stripped = false;
    for (const f of CONN_SENSITIVE_FIELDS) { if (f in o) { delete o[f]; stripped = true; } }
    return [o, stripped];
}
export function uniqueCfgName(base, exists) {
    if (!exists(base)) return base;
    let n = `${base} (云端)`;
    if (!exists(n)) return n;
    let i = 2;
    while (exists(`${n} (${i})`)) i++;
    return `${n} (${i})`;
}
export function applyPersonaRemoval(pu, avatarId, lockedPersonaId) {
    const changed = { personasDeleted: false, descDeleted: false, defaultCleared: false, lockCleared: false };
    if (!pu) return changed;
    if (pu.personas && pu.personas[avatarId] !== undefined) { delete pu.personas[avatarId]; changed.personasDeleted = true; }
    if (pu.persona_descriptions && pu.persona_descriptions[avatarId] !== undefined) { delete pu.persona_descriptions[avatarId]; changed.descDeleted = true; }
    if (lockedPersonaId === avatarId) changed.lockCleared = true;
    return changed;
}
export function __extSafeConfig(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { __empty: true };
    const out = {};
    for (const k of Object.keys(obj)) {
        if (/token|secret|password|authorization|api_?key|apikey|key$/i.test(k)) continue;
        out[k] = obj[k];
    }
    return out;
}
export function parseCfgItem(v) {
    const s = String(v);
    const i = s.indexOf('|');
    if (i > 0 && CONN_PRESET_GROUPS.some((g) => g.apiId === s.slice(0, i))) return { apiId: s.slice(0, i), name: s.slice(i + 1) };
    return { apiId: 'openai', name: s };
}

export function createConfigItemsAdapter(deps) {
    const {
        Gitee,
        settings,
        extension_settings,
        power_user,
        getContext,
        getRequestHeaders,
        fetchImpl,
        Popup,
        eventSource,
        event_types,
        saveSettingsDebounced,
        saveMetadata,
        stCompat: __stCompat,
        secretCanView: __secretCanView,
        secretWrite: __secretWrite,
        secretReadState: __secretReadState,
        secretStateNow: __secretStateNow,
        csConfigured,
        csCfShaOnly,
        csReadBigText,
        csTryBusy: __csTryBusy,
        csReleaseBusy: __csReleaseBusy,
        csPopupChoice: __csPopupChoice,
        csSumToast,
        csShortList,
        escapeHtml,
        blobToBase64,
        base64ToFile,
        dirEntryCache: __dirEntryCache,
        diffCache: __diffCache,
        recheckCache: __recheckCache,
        cachedListEntries: __cachedListEntries,
        diffMapOf: __diffMapOf,
        showBusy,
        hideBusy,
        toastrObj,
    } = deps;

    const fetch = typeof fetchImpl === 'function' ? fetchImpl : ((...a) => globalThis.fetch(...a));
    const toastr = toastrObj || (typeof globalThis !== 'undefined' && globalThis.toastr) || {
        info() {}, success() {}, warning() {}, error() {},
    };

    // ============ 酒馆配置 分项同步（2026-08-21,按用户纯前端+多选选择单） ============
    // 分项分类：连接参数预设(含余温) / Themes / 全局正则 / User(资料+头像) + 整包settings(保留)
    // 云端命名空间：config-sync/<类>/<项>.json ；导入=默认替换同名(ST 各 save 接口都是整体写→替换)
    // 通用辅助：拉一次 /api/settings/get 解析成 JSON（分项各类都要读它）
    let __lastSettingsData = null;
    async function fetchSettingsJson(force = false) {
        if (__lastSettingsData && !force) return __lastSettingsData;
        const r = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({}) });
        if (!r.ok) throw new Error('读取酒馆配置失败 HTTP ' + r.status);
        __lastSettingsData = await r.json();
        return __lastSettingsData;
    }
    // ============ 分项① 连接参数预设（Connection Profiles / 余温等） ============
    // 读本地连接预设列表。data = /api/settings/get 的返回体
    // 各 api 的预设数组：openai_settings / novelai_settings / koboldai_settings / textgenerationwebui_presets
    // 2026-08-22 用户拍板: 连接预设只列 OpenAI(余温等用户预设都在 OpenAI Settings)；
    // novel/kobold/textgen 全是 ST 内置英文预设(Asper-Kayra 等, "v0.41-gmn 之后的全不是我导入的") → 整组剔除

    // 列表可见性过滤(纯函数, 单测覆盖): 剔除 ST 内置 Default / 备份工具生成的 .bak- 副本 / __ 前缀测试遗留

    // 列出本地连接预设名（只列 OpenAI, 已过滤 Default/.bak-/__ 前缀）
    // ⚠️ 实测 ST 返回: openai_settings = 字符串数组(每个是预设 JSON 文本), openai_setting_names = 同名索引数组, 两者一一对应!
    async function _connPresetNamesOf(g) {
        // 0.13.11 修（作者实报：酒馆里改了预设名/新建预设后，点「刷新本地」看不到变化，只能刷新酒馆页面）：
        //   原来只读 /api/settings/get 的服务端快照（且插件还缓存了它）——ST 保存是防抖的，快照会滞后；
        //   改成优先取酒馆前端的【活名单】（与读预设内容同源），官方 UI 里改名/新建/删除都能立刻反映。
        try {
            const pm = getContext().getPresetManager && getContext().getPresetManager(g.apiId);
            if (pm && typeof pm.getPresetList === 'function') {
                const L = pm.getPresetList(g.apiId) || {};
                const pn = L.preset_names;
                const arr = Array.isArray(pn) ? pn.slice() : Object.keys(pn || {});
                if (arr.length || Array.isArray(pn)) return arr.filter(Boolean).filter(_connPresetVisible);
            }
        } catch { }
        const d = await fetchSettingsJson();
        const contents = d[g.key];
        const names = d[CONN_NAME_KEY[g.key]];
        // names(数组, 一一对应) 优先; 否则从 contents(字符串) parse name
        if (Array.isArray(names)) return names.filter(Boolean).filter(_connPresetVisible);
        if (Array.isArray(contents)) {
            const out = [];
            contents.forEach(s => { try { const o = JSON.parse(s); if (o && o.name) out.push(o.name); } catch {} });
            return out.filter(_connPresetVisible);
        }
        return [];
    }

    async function _connPresetLocalNames() {
        const out = [];
        for (const g of CONN_PRESET_GROUPS) out.push(...(await _connPresetNamesOf(g)));
        return out;
    }
    // ⚠️ 连接预设的"敏感/连接"字段(2026-08-24 用户真机反馈): ST 官方手动导入预设时默认弹窗"Remove them"移除的就是这些
    // (openai.js:280 sensitiveFields)。同步默认同样剥离 —— 预设只带走提示词/参数, 不带走 URL/反代/请求头等连接设置。
    // 官方"完整导出预设"时剔除的字段 = openai.js settingsToUpdate 中 is_connection=true 的全部 55 个
    // (2026-08-24 与用户官方导出文件逐字段比对 100% 吻合: 本地有而导出没有的恰好这55个、一个不多不少;
    //  原11个敏感字段已包含在内)。⚠️ extensions.regex_scripts(预设自带正则)不在清单 → 完整随预设同步。

    // 返回剥离敏感字段后的浅拷贝(不改原对象); 第二返回值=是否剥掉了字段(用于云端旧数据清洗)

    // 读某个本地连接预设的完整内容（按 api 分组 + 名字）→ 返回对象
    async function _getLocalConnPreset(apiId, name) {
        // ⚠️ 2026-08-25 修(用户手机端实测): 数据源优先用前端活列表 getPresetManager —— 官方删除/新增都会同步内存,
        // 而 settings.json 的名单是持久快照, 删除预设后快照仍列着旧名 → 插件误判"本地已有"→误弹冲突窗
        const g = CONN_PRESET_GROUPS.find(x => x.apiId === apiId);
        if (!g) return null;
        try {
            const pm = getContext().getPresetManager && getContext().getPresetManager(apiId);
            if (pm) {
                const { presets, preset_names } = pm.getPresetList(apiId);
                const has = Array.isArray(preset_names) ? preset_names.includes(name) : (name in preset_names);
                const idx = Array.isArray(preset_names) ? preset_names.indexOf(name) : preset_names[name];
                if (has && presets[idx]) return presets[idx];
                if (!has) return null; // 活列表确认没有 → 真没有
            }
        } catch { }
        // 回退: settings 快照(ST 直驱场景)
        const d = await fetchSettingsJson();
        const contents = d[g.key];
        const names = d[CONN_NAME_KEY[g.key]];
        if (Array.isArray(contents)) {
            if (Array.isArray(names)) {
                const i = names.indexOf(name);
                if (i >= 0 && contents[i]) { try { return JSON.parse(contents[i]); } catch { return null; } }
            } else {
                for (const s of contents) { try { const o = JSON.parse(s); if (o && o.name === name) return o; } catch {} }
            }
        }
        return null;
    }
    function __normalizeConnItem(raw) {
        if (typeof raw === 'string') return parseCfgItem(raw);
        if (raw && typeof raw === 'object') {
            return {
                apiId: String(raw.apiId || 'openai'),
                name: String(raw.name || ''),
            };
        }
        return { apiId: 'openai', name: '' };
    }
    // 上传选中连接预设到云端（增量: 云端===本地跳过; 云端被另一端改过→跳过覆盖保留云端版，GitHub 批量原子提交启用时按有界批次合并提交）
    async function pushSelectedConnPresets(items) { // items: [{apiId, name}] 或 ["openai|name" | "name"]
        if (!Array.isArray(items) || !items.length) { toastr.warning('未选择要上传的预设'); return null; }
        __lastSettingsData = null; // 本地状态判定必须基于实时数据(缓存会漏掉刚删除/新增的预设)
        const __lockTok = __csTryBusy('op_3850');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            showBusy(0, items.length, '上传预设');
            const pushOneConnSingle = async (apiId, name) => {
                const safeLabel = name || '(未命名预设)';
                try {
                    if (!name) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: '预设名称为空' }); return; }
                    const raw = await _getLocalConnPreset(apiId, name);
                    if (!raw) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: '本地无该预设' }); return; }
                    const [preset] = stripPresetSensitiveFields(raw); // 默认剥离连接/敏感字段(同 ST 官方导入默认)
                    const g = CONN_PRESET_GROUPS.find(x => x.apiId === apiId);
                    const p = `${g.cloudDir}/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    const text = JSON.stringify(preset);
                    if (cloud && String(cloud.content) === String(text)) { skipped.push(name); settings.lastCloudSha[p] = cloud.sha; return; }
                    // 【清洗优先于守卫】云端旧数据带敏感字段但剥离后与本地一致 → 不是内容冲突, 直接重传清洗版
                    if (cloud) {
                        try {
                            const [cloudPreset, cloudDirty] = stripPresetSensitiveFields(JSON.parse(cloud.content));
                            if (cloudDirty && jsonStableString(cloudPreset) === jsonStableString(preset)) {
                                settings.lastCloudSha[p] = (await Gitee.putText(p, text, cloud.sha, `sync conn preset ${name} (clean sensitive)`)) || settings.lastCloudSha[p];
                                ok.push(name); return;
                            }
                        } catch (ce) { recordDiag('config.conn.cloudParse', '解析云端连接预设 JSON 失败', ce); }
                    }
                    // 云端在上次同步后被另一端改过 → 不静默覆盖（保留云端版，想用云端就先"导入"它）
                    const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[p] : undefined;
                    if (cloud && rememberSha && rememberSha !== cloud.sha) { fail.push(name); failReasons.push({ name, reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' }); return; }
                    settings.lastCloudSha[p] = (await Gitee.putText(p, text, cloud?.sha, `sync conn preset ${name}`)) || settings.lastCloudSha[p];
                    ok.push(name);
                } catch (e) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: (e && e.message) || String(e) }); }
            };

            const canBatch = Boolean(
                typeof Gitee.isBatchCommitEnabled === 'function'
                && Gitee.isBatchCommitEnabled()
                && typeof Gitee.captureBatchBase === 'function'
                && typeof Gitee.commitBatch === 'function'
            );
            if (canBatch) {
                const preparedItems = [];
                for (let i = 0; i < items.length; i++) {
                    const { apiId, name } = __normalizeConnItem(items[i]);
                    const safeLabel = name || '(未命名预设)';
                    try {
                        if (!name) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: '预设名称为空' }); continue; }
                        const raw = await _getLocalConnPreset(apiId, name);
                        if (!raw) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: '本地无该预设' }); continue; }
                        const [preset] = stripPresetSensitiveFields(raw);
                        const g = CONN_PRESET_GROUPS.find(x => x.apiId === apiId);
                        const p = `${g.cloudDir}/${name}.json`;
                        const text = JSON.stringify(preset);
                        const localBlobSha = (await gitBlobSha(new TextEncoder().encode(text))).toLowerCase();
                        preparedItems.push({ apiId, name, label: safeLabel, path: p, preset, text, localBlobSha });
                    } catch (e) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: (e && e.message) || String(e) }); }
                }
                if (preparedItems.length) {
                    await runBoundedGitHubBatchUpload({
                        transport: Gitee,
                        items: preparedItems,
                        batchMessage: (batch) => `sync ${batch.length} conn preset(s)`,
                        onProgress: (done, total, label) => showBusy(done, total, `上传预设 ${label}`, label),
                        checkItemAtBase: async (item, base, meta) => {
                            if (meta.exists && meta.sha && meta.sha.toLowerCase() === item.localBlobSha) {
                                return { action: 'skip', cloudSha: meta.sha };
                            }
                            if (meta.exists) {
                                const cloud = await Gitee.readTextAtBase(base, item.path, meta);
                                if (cloud && String(cloud.content) === String(item.text)) {
                                    return { action: 'skip', cloudSha: cloud.sha };
                                }
                                if (cloud) {
                                    try {
                                        const [cloudPreset, cloudDirty] = stripPresetSensitiveFields(JSON.parse(cloud.content));
                                        if (cloudDirty && jsonStableString(cloudPreset) === jsonStableString(item.preset)) {
                                            return { action: 'upload', text: item.text, expectedSha: cloud.sha };
                                        }
                                    } catch (ce) { recordDiag('config.conn.cloudParse', '解析云端连接预设 JSON 失败', ce); }
                                }
                                const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[item.path] : undefined;
                                if (rememberSha && String(rememberSha).toLowerCase() !== String(meta.sha || '').toLowerCase()) {
                                    return { action: 'fail', reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' };
                                }
                                return { action: 'upload', text: item.text, expectedSha: meta.sha };
                            }
                            return { action: 'upload', text: item.text, expectedSha: null };
                        },
                        onItemCommitted: (item, sha) => {
                            settings.lastCloudSha[item.path] = (typeof sha === 'string' && sha) ? sha : item.localBlobSha;
                            ok.push(item.name);
                        },
                        onItemSkipped: (item, cloudSha) => {
                            if (cloudSha) settings.lastCloudSha[item.path] = cloudSha;
                            skipped.push(item.name);
                        },
                        onItemFailed: (item, reason) => {
                            fail.push(item.name);
                            failReasons.push({ name: item.name, reason });
                        },
                        onItemFallbackSingle: async (item) => {
                            await pushOneConnSingle(item.apiId, item.name);
                        },
                    });
                }
            } else {
                for (let i = 0; i < items.length; i++) {
                    const { apiId, name } = __normalizeConnItem(items[i]);
                    const safeLabel = name || '(未命名预设)';
                    showBusy(i + 1, items.length, `上传预设 ${safeLabel}`, safeLabel);
                    await pushOneConnSingle(apiId, name);
                }
            }
            hideBusy();
            saveSettingsDebounced(); // 落盘 lastCloudSha 记忆
            csSumToast(`上传预设：成功 ${ok.length} / 共 ${items.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${csShortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`, fail.length, 'info');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { __csReleaseBusy(__lockTok); }
    }
    // 导入选中连接预设从云端（内容一致自动跳过；不同 → 替换/统统替换/另存副本/统统另存副本）
    // ============ 分项导入冲突抉择（2026-08-22 用户要求：指纹比对，内容不同才问，可批量统一） ============
    const CFG_IMPORT_OVERWRITE = 3201, CFG_IMPORT_COPY = 3202, CFG_IMPORT_CANCEL = 3203, CFG_IMPORT_ALL_OVERWRITE = 3301, CFG_IMPORT_ALL_COPY = 3302;
    async function resolveCfgImportConflict(categoryLabel, name, batchMode) {
        if (batchMode && batchMode.applyAll) return batchMode.decision;
        const choice = await Popup.show.confirm(
            `⚠️ 导入中发现冲突：本地和云端的${categoryLabel}「${escapeHtml(name)}」内容不一样`,
            `同一个名字，但内容有差异。<br><small>「另存副本」＝两份都保留（云端这份存成新名字）。</small>`,
            {
                defaultResult: CFG_IMPORT_COPY,
                okButton: false,
                cancelButton: false,
                customButtons: [
                    { text: '✅ 统统替换', result: CFG_IMPORT_ALL_OVERWRITE, classes: ['popup-button-ok'] },
                    { text: '✅ 统统另存副本', result: CFG_IMPORT_ALL_COPY, classes: ['popup-button-ok'] },
                    { text: '替换', result: CFG_IMPORT_OVERWRITE, classes: ['popup-button-cancel'] },
                    { text: '另存副本', result: CFG_IMPORT_COPY, classes: ['popup-button-cancel'] },
                    { text: '跳过', result: CFG_IMPORT_CANCEL, classes: ['popup-button-cancel'] },
                ],
            },
        );
        if (choice === CFG_IMPORT_ALL_OVERWRITE) { if (batchMode) { batchMode.applyAll = true; batchMode.decision = 'overwrite'; } return 'overwrite'; }
        if (choice === CFG_IMPORT_ALL_COPY) { if (batchMode) { batchMode.applyAll = true; batchMode.decision = 'copy'; } return 'copy'; }
        if (choice === CFG_IMPORT_OVERWRITE) return 'overwrite';
        if (choice === CFG_IMPORT_COPY) return 'copy';
        if (choice === 1) return 'copy';   // ★0.13.46：兜底 —— TT 叠默认按钮时"是"= 本框安全默认项（另存副本，两份都留）；顺带把 batchMode 判空（原来 null 会当场 TypeError）
        return 'cancel';
    }
    // 唯一命名(ST 惯例 (N))：base 被占 → 「base (云端)」→「base (云端) (2)」…；exists(name)=是否已占用

    async function importSelectedConnPresets(items) { // items: [{apiId, name}]
        if (!Array.isArray(items) || !items.length) { toastr.warning('未选择要导入的预设'); return null; }
        __lastSettingsData = null; // 同上
        const __lockTok = __csTryBusy('op_3930');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            const batchMode = { applyAll: false, decision: null };
            showBusy(0, items.length, '导入预设');
            for (let i = 0; i < items.length; i++) {
                const { apiId, name } = __normalizeConnItem(items[i]);
                const safeLabel = name || '(未命名预设)';
                showBusy(i + 1, items.length, `导入预设 ${safeLabel}`, safeLabel);
                try {
                    if (!name) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: '预设名称为空' }); continue; }
                    const g = CONN_PRESET_GROUPS.find(x => x.apiId === apiId);
                    if (!g) { fail.push(safeLabel); failReasons.push({ name: safeLabel, reason: '仅支持 OpenAI 预设' }); continue; }
                    const p = `${g.cloudDir}/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    if (!cloud) { fail.push(name); failReasons.push({ name, reason: '云端无该预设' }); continue; }
                    const [preset] = stripPresetSensitiveFields(JSON.parse(cloud.content)); // 导入同样剥离(防夹带连接设置)
                    // 不添加 name 字段 —— 保持与官方完整导出逐字段一致(官方导出也不带 name, 文件名即预设名)
                    // 指纹比对(两边都按剥离后比)：本地已有且内容一致 → 跳过；内容不同 → 替换/统统替换/另存副本/统统另存副本
                    let saveName = name;
                    const rawLocal = await _getLocalConnPreset(apiId, name);
                    const [localPreset] = stripPresetSensitiveFields(rawLocal);
                    if (rawLocal && jsonStableString(localPreset) === jsonStableString(preset)) { skipped.push(name); continue; }
                    if (rawLocal) {
                        // ⚠️ 判定必须用 rawLocal(本地是否真有): strip 对 null 返回 {}(truthy), 用 localPreset 判会把"本地没有"误判成"有"(2026-08-25 用户实测抓到)
                        const decision = await resolveCfgImportConflict('预设', name, batchMode);
                        if (decision === 'cancel') { skippedManual.push(name); continue; }
                        if (decision === 'copy') {
                            // ⚠️ copy 语义=必须新名字, 绝不返回原名 —— uniqueCfgName 的"原名可用返回原名"在
                            // 设置快照漏报新预设名时会误判(2026-08-24 QA 实证: 快照不含新造文件 → 覆盖回原名)
                            const names = await _connPresetNamesOf(g);
                            let n = `${name} (云端)`, k = 2;
                            while (names.includes(n)) { n = `${name} (云端) (${k})`; k++; }
                            saveName = n;
                        }
                    }
                    const resp = await fetch('/api/presets/save', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ apiId, name: saveName, preset }) }); // name=最终落盘名(另存副本时=「xx (云端)」, 其余=原名); preset体内不带name保持官方导出形态
                    if (!resp.ok) { fail.push(name); failReasons.push({ name, reason: '写回失败 HTTP ' + resp.status }); continue; }
                    // 官方 onPresetImportFileChange 同款: 同步前端内存数组+下拉框 —— 导入后无需刷新页面
                    try {
                        const pm = getContext().getPresetManager && getContext().getPresetManager(apiId);
                        if (pm) {
                            const { presets, preset_names } = pm.getPresetList(apiId);
                            // ⚠️ 前端 openai 的 preset_names 是对象({名:序号}); 其它 api 可能是数组 —— 兼容两种形态
                            const has = Array.isArray(preset_names) ? preset_names.includes(saveName) : (saveName in preset_names);
                            if (!has) {
                                presets.push(preset);
                                preset_names[saveName] = presets.length - 1;
                                const sel2 = document.querySelector('#settings_preset_openai');
                                if (sel2) sel2.append(new Option(saveName, String(presets.length - 1)));
                            }
                        }
                    } catch (e) { console.warn('[chat-sync] 同步前端预设列表失败(不影响落盘)', e); }
                    // 0.12.117 导入后补记 lastCloudSha(同 theme 导入修): 方向判定有可信同步点, 不再"无记忆猜本地新/旧记忆猜云端新"
                    settings.lastCloudSha = settings.lastCloudSha || {};
                    settings.lastCloudSha[p] = cloud.sha;
                    ok.push(saveName === name ? name : `${name}→另存「${saveName}」`); __lastSettingsData = null; // 失效缓存, 下次重读
                } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
            }
            saveSettingsDebounced();
            hideBusy();
            csSumToast(`导入预设：成功 ${ok.length} / 共 ${items.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${skippedManual.length ? `，手动跳过 ${skippedManual.length}（${csShortList(skippedManual)}）` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${csShortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`, fail.length, 'info');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { __csReleaseBusy(__lockTok); }
    }
    // 删除选中连接预设（本地→/api/presets/delete；云端→Gitee.deleteFile）
    async function deleteSelectedConnPresets(items, mode) {
        mode = mode || 'local';
        if (!Array.isArray(items) || !items.length) return null;
        const ok = [], fail = []; const failReasons = [];
        for (let i = 0; i < items.length; i++) {
            const { apiId, name } = items[i];
            try {
                if (mode === 'cloud') {
                    const g = CONN_PRESET_GROUPS.find(x => x.apiId === apiId);
                    if (!g) { fail.push(name); failReasons.push({ name, reason: '仅支持 OpenAI 预设' }); continue; }
                    const p = `${g.cloudDir}/${name}.json`;
                    const c = await Gitee.getText(p);
                    if (!c) { fail.push(name); failReasons.push({ name, reason: '云端无该预设' }); continue; }
                    await Gitee.deleteFile(p, c.sha, `delete conn preset ${name}`);
                } else {
                    // 优先走官方前端入口 presetManager.deletePreset —— 同一个服务器接口之外还会:
                    // 移除下拉框选项 + 同步前端内存数组 + 删当前选中时自动切换(裸调接口会留下界面/内存残留, 刷新前"看起来还在")
                    let okDel = false;
                    try {
                        const pm = getContext().getPresetManager && getContext().getPresetManager(apiId);
                        if (pm && typeof pm.deletePreset === 'function') okDel = await pm.deletePreset(name);
                    } catch (e) { console.warn('[chat-sync] 官方入口删除失败, 回退裸接口', name, e); }
                    if (!okDel) {
                        const resp = await fetch('/api/presets/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ apiId, name }) });
                        if (!resp.ok) { fail.push(name); failReasons.push({ name, reason: '删除失败 HTTP ' + resp.status }); continue; }
                    }
                    // ⚠️ TT 的 /api/presets/delete 恒返回成功(内核可能没删掉, 如名字含特殊字符/中文) → 回读实时目录验证,
                    //    删没删掉如实报告, 避免"假成功"导致后续导入误弹冲突窗(2026-08-25 用户手机端实测踩坑)
                    const after = await fetchSettingsJson(true);
                    const g2 = CONN_PRESET_GROUPS.find(x => x.apiId === apiId);
                    if (Array.isArray(after[CONN_NAME_KEY[g2.key]]) && after[CONN_NAME_KEY[g2.key]].includes(name)) {
                        fail.push(name); failReasons.push({ name, reason: '删除未生效（接口说成功但文件仍在——请用酒馆自带预设管理删除这个）' }); continue;
                    }
                }
                ok.push(name);
            } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
        }
        if (mode === 'local') { saveSettingsDebounced(); __lastSettingsData = null; }
        return { ok: ok.length, fail: fail.length, failReasons };
    }

    // ============ 分项② Themes（主题） ============

    // 本地主题列表：/api/settings/get 的 themes 数组（{name,...} 或 {name,custom_css}）
    async function _themeLocalList() {
        // 0.13.12：部分版本(如 TT)可能暴露活对象 power_user.themes → 有就优先；ST 1.19 里它是 undefined（主题在服务端目录 + 设置快照），
        //   那种情况靠「刷新本地」清掉设置快照缓存来保证即时性（见 __cfgGetList 的 force 分支）。
        try { if (Array.isArray(power_user && power_user.themes)) return power_user.themes.map(t => ({ name: (t && t.name) || '', data: t })); } catch { }
        const d = await fetchSettingsJson();
        const arr = d.themes;
        if (!Array.isArray(arr)) return [];
        return arr.map(t => ({ name: (t && t.name) || '', data: t }));
    }
    async function pushSelectedThemes(names) {
        if (!Array.isArray(names) || !names.length) { toastr.warning('未选择要上传的主题'); return null; }
        __lastSettingsData = null; // 必须读取最新本地主题（避免沿用此前预设/配置缓存）
        const __lockTok = __csTryBusy('op_4050');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            const local = await _themeLocalList();
            showBusy(0, names.length, '上传主题');
            const pushOneThemeSingle = async (name) => {
                try {
                    const item = local.find(t => t.name === name);
                    if (!item) { fail.push(name); failReasons.push({ name, reason: '本地无该主题' }); return; }
                    const p = `${THEME_CLOUD_DIR}/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    const text = JSON.stringify(item.data);
                    if (cloud && String(cloud.content) === String(text)) { skipped.push(name); settings.lastCloudSha[p] = cloud.sha; return; }
                    // 云端被另一端改过 → 不静默覆盖（同连接预设守卫）
                    const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[p] : undefined;
                    if (cloud && rememberSha && rememberSha !== cloud.sha) { fail.push(name); failReasons.push({ name, reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' }); return; }
                    settings.lastCloudSha[p] = (await Gitee.putText(p, text, cloud?.sha, `sync theme ${name}`)) || settings.lastCloudSha[p];
                    ok.push(name);
                } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
            };

            const canBatch = Boolean(
                typeof Gitee.isBatchCommitEnabled === 'function'
                && Gitee.isBatchCommitEnabled()
                && typeof Gitee.captureBatchBase === 'function'
                && typeof Gitee.commitBatch === 'function'
            );
            if (canBatch) {
                const preparedItems = [];
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    try {
                        const item = local.find(t => t.name === name);
                        if (!item) { fail.push(name); failReasons.push({ name, reason: '本地无该主题' }); continue; }
                        const p = `${THEME_CLOUD_DIR}/${name}.json`;
                        const text = JSON.stringify(item.data);
                        const localBlobSha = (await gitBlobSha(new TextEncoder().encode(text))).toLowerCase();
                        preparedItems.push({ name, label: name, path: p, text, localBlobSha });
                    } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
                }
                if (preparedItems.length) {
                    await runBoundedGitHubBatchUpload({
                        transport: Gitee,
                        items: preparedItems,
                        batchMessage: (batch) => `sync ${batch.length} theme(s)`,
                        onProgress: (done, total, label) => showBusy(done, total, `上传主题 ${label}`, label),
                        checkItemAtBase: async (item, base, meta) => {
                            if (meta.exists && meta.sha && meta.sha.toLowerCase() === item.localBlobSha) {
                                return { action: 'skip', cloudSha: meta.sha };
                            }
                            if (meta.exists) {
                                const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[item.path] : undefined;
                                if (rememberSha && String(rememberSha).toLowerCase() !== String(meta.sha || '').toLowerCase()) {
                                    return { action: 'fail', reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' };
                                }
                                return { action: 'upload', text: item.text, expectedSha: meta.sha };
                            }
                            return { action: 'upload', text: item.text, expectedSha: null };
                        },
                        onItemCommitted: (item, sha) => {
                            settings.lastCloudSha[item.path] = (typeof sha === 'string' && sha) ? sha : item.localBlobSha;
                            ok.push(item.name);
                        },
                        onItemSkipped: (item, cloudSha) => {
                            if (cloudSha) settings.lastCloudSha[item.path] = cloudSha;
                            skipped.push(item.name);
                        },
                        onItemFailed: (item, reason) => {
                            fail.push(item.name);
                            failReasons.push({ name: item.name, reason });
                        },
                        onItemFallbackSingle: async (item) => {
                            await pushOneThemeSingle(item.name);
                        },
                    });
                }
            } else {
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    showBusy(i + 1, names.length, `上传主题 ${name}`, name);
                    await pushOneThemeSingle(name);
                }
            }
            hideBusy();
            saveSettingsDebounced(); // 落盘 lastCloudSha 记忆
            csSumToast(`上传主题：成功 ${ok.length} / 共 ${names.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${csShortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`, fail.length, 'info');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { __csReleaseBusy(__lockTok); }
    }
    // ── 官方「删除主题」按钮触发法: 选中目标 → 点 #ui-preset-delete-button(deleteTheme) → 自动确认 ──
    // deleteTheme(power-user.js:2389) 删 power_user.theme(当前选中) 并完整同步: 内存数组/下拉选项/应用下一主题/保存
    // 返回 true=文件已消失(回读验证)
    async function __officialDeleteThemeFlow(name, restorePrev = true) {
        const $themesEl = window.jQuery ? jQuery('#themes') : null;
        if (!$themesEl) return false;
        const curTheme = (power_user && power_user.theme) || String($themesEl.val() || '');
        // 0.12.132 删"非当前"主题 → 完全不变主题不闪: 服务端只删文件(官方 /api/themes/delete 只 unlink, 不碰当前主题),
        //   切换主题纯粹是官方前端 deleteTheme 删完做 power_user.theme=themes[0]+applyTheme。绕开官方按钮:
        //   直接调服务端删文件 + 手动移除下拉项, 当前主题的 power_user.theme/themes 定义原样 → 继续用, 不闪不切。
        //   副作用: ST 内存 themes 数组残留该主题定义(下拉已移除, 不显示不碍事), 刷新页面自动清。
        if (String(curTheme) !== String(name)) {
            try {
                const rr = await fetch('/api/themes/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name }) });
                if (!rr.ok && rr.status !== 404) return false;
                if (rr.status === 404) return false; // 文件本就不在 = 已删
                $themesEl.find(`option[value="${name}"]`).remove(); // 前端下拉同步移除(内存 themes 残留无害)
                // 回读验证文件真没了
                for (let t = 0; t < 5; t++) {
                    await new Promise(r => setTimeout(r, 500));
                    try { const d2 = await fetchSettingsJson(true); if (!Array.isArray(d2.themes) || !d2.themes.some(t2 => t2 && t2.name === name)) return true; } catch { }
                }
                return false;
            } catch { return false; }
        }
        // 删的是【当前使用中】的主题 → 走官方按钮流程(官方会切到剩余第一个, 合理——当前主题文件没了不能继续用)
        if (!$themesEl.find(`option[value="${name}"]`).length) {
            $themesEl.append(new Option(name, name)); // 官方「保存主题」不更新界面下拉, 缺就补
        }
        $themesEl.val(name).trigger('change');
        power_user.theme = name; // ⚠️ deleteTheme 删的是 power_user.theme, 仅 trigger('change') 不一定同步(QA实证请求0次)
        await new Promise(r => setTimeout(r, 400));
        const delBtn = document.querySelector('#ui-preset-delete-button');
        if (!delBtn) return false;
        delBtn.click();
        let confirmed = false;
        for (let t = 0; t < 10 && !confirmed; t++) {
            await new Promise(r => setTimeout(r, 300));
            // ⚠️ 用 .popup-button-ok 精确匹配: 模板里另有 data-result=1 的非按钮控件, 泛选会点错(QA实证)
            const pd = [...document.querySelectorAll('dialog')].find(x => x.open);
            const okBtn = pd ? pd.querySelector('.popup-button-ok.result-control') : null;
            if (okBtn) { okBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); confirmed = true; }
        }
        if (!confirmed) return false;
        let deleted = false;
        for (let t = 0; t < 5; t++) {
            await new Promise(r => setTimeout(r, 600));
            try { const d2 = await fetchSettingsJson(true); if (!Array.isArray(d2.themes) || !d2.themes.some(t2 => t2 && t2.name === name)) { deleted = true; break; } } catch { }
        }
        // 删的是当前主题: 官方已切到 themes[0](合理, 不恢复)。restorePrev 参数在此路径无意义(prevTheme==name)。
        return deleted;
    }
    // ── 官方「导入主题」文件框触发法: #ui_preset_import_file(change) → importTheme(power-user.js:2443) ──
    // importTheme 完整同步: 内存数组 push + saveTheme 写文件 + 下拉 append + 保存; 重名/@import 会抛错
    // 返回 true=主题已出现在实时列表(回读验证)
    async function __officialImportThemeFlow(jsonText, themeName) {
        const input = document.querySelector('#ui_preset_import_file');
        if (!input) return false;
        const file = new File([jsonText], themeName + '.json', { type: 'application/json' });
        const dt = new DataTransfer(); dt.items.add(file);
        input.files = dt.files;
        // 官方 @import 警告弹窗(如有)自动确认
        const autoOk = setInterval(() => {
            const pd = [...document.querySelectorAll('dialog')].find(x => x.open);
            const okBtn = pd ? pd.querySelector('.popup-button-ok.result-control') : null;
            if (okBtn) okBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }, 300);
        try {
            input.dispatchEvent(new Event('change', { bubbles: true }));
            for (let t = 0; t < 20; t++) {
                await new Promise(r => setTimeout(r, 500));
                try { const d2 = await fetchSettingsJson(true); if (Array.isArray(d2.themes) && d2.themes.some(t2 => t2 && t2.name === themeName)) return true; } catch { }
            }
            return false;
        } finally { clearInterval(autoOk); }
    }
    async function deleteSelectedThemes(names, mode) {
        mode = mode || 'local';
        if (!Array.isArray(names) || !names.length) return null;
        const ok = [], fail = []; const failReasons = [];
        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            try {
                if (mode === 'cloud') {
                    const p = `${THEME_CLOUD_DIR}/${name}.json`;
                    const c = await Gitee.getText(p);
                    if (!c) { fail.push(name); failReasons.push({ name, reason: '云端无该主题' }); continue; }
                    await Gitee.deleteFile(p, c.sha, `delete theme ${name}`);
                } else {
                    // 0.12.132 批量删除: 非当前主题走裸删(不切不闪); 仅当批量含"当前主题"时官方切走 → 循环后统一恢复
                    const gone = await __officialDeleteThemeFlow(name, false);
                    if (!gone) { fail.push(name); failReasons.push({ name, reason: '删除未生效（官方按钮流程后文件仍在）' }); continue; }
                }
                ok.push(name);
            } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
        }
        if (mode === 'local') {
            // 0.12.132 无需恢复: 非当前主题走服务端裸删(不切当前); 仅当删除列表含当前主题时官方才切走——
            //   此时当前主题已被删, 无主题可恢复(官方落到 themes[0] 是正确兜底)。故无恢复动作。
            saveSettingsDebounced(); __lastSettingsData = null;
        }
        return { ok: ok.length, fail: fail.length, failReasons };
    }
    async function importSelectedThemes(names) {
        if (!Array.isArray(names) || !names.length) { toastr.warning('未选择要导入的主题'); return null; }
        const __lockTok = __csTryBusy('op_4184');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            const batchMode = { applyAll: false, decision: null };
            showBusy(0, names.length, '导入主题');
            for (let i = 0; i < names.length; i++) {
                const name = names[i];
                showBusy(i + 1, names.length, `导入主题 ${name}`, name);
                try {
                    const p = `${THEME_CLOUD_DIR}/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    if (!cloud) { fail.push(name); failReasons.push({ name, reason: '云端无该主题' }); continue; }
                    const theme = JSON.parse(cloud.content);
                    if (!theme.name) theme.name = name;
                    // 指纹比对：一致跳过；不同 → 冲突抉择(替换/统统替换/另存副本/统统另存副本/跳过)
                    const local = await _themeLocalList();
                    const localTheme = local.find(t => t.name === name);
                    if (localTheme && jsonStableString(localTheme.data) === jsonStableString(theme)) { skipped.push(name); continue; }
                    let importName = name;
                    let needDeleteFirst = false;
                    if (localTheme) {
                        const decision = await resolveCfgImportConflict('主题', name, batchMode);
                        if (decision === 'cancel') { skippedManual.push(name); continue; }
                        if (decision === 'copy') {
                            importName = uniqueCfgName(name, (n) => local.some(t => t.name === n));
                        } else {
                            needDeleteFirst = true; // 替换: 官方导入重名会抛错 → 先走官方删除流再导
                        }
                    }
                    // 官方入口导入(file-input 触发 importTheme): 内存/下拉/文件全官方同步
                    if (needDeleteFirst) {
                        // 0.12.131 替换前删旧主题不恢复(restorePrev=false): 随后立即导入并应用新主题, 恢复会干扰
                        const gone = await __officialDeleteThemeFlow(name, false);
                        if (!gone) console.warn('[chat-sync] 替换前删除旧主题未确认, 继续尝试导入');
                    }
                    const imported = await __officialImportThemeFlow(JSON.stringify(theme), importName);
                    if (!imported) { fail.push(name); failReasons.push({ name, reason: '官方导入未完成（可能重名或弹窗超时）' }); continue; }
                    // 0.12.117 导入后补记 lastCloudSha(=云端当前sha): 此前导入不记 → 之后官方保存/键序重排使字节不同时,
                    //   方向判定无记忆(空→猜本地新) 或 记忆是更早的(旧→猜云端新), 同项两视图/不同时刻互相矛盾。导入即本地==云端, 记下同步点。
                    settings.lastCloudSha = settings.lastCloudSha || {};
                    settings.lastCloudSha[p] = cloud.sha;
                    ok.push(importName === name ? name : `${name}→另存「${importName}」`); __lastSettingsData = null;
                } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
            }
            hideBusy();
            csSumToast(`导入主题：成功 ${ok.length} / 共 ${names.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${skippedManual.length ? `，手动跳过 ${skippedManual.length}（${csShortList(skippedManual)}）` : ''}${fail.length ? `，失败 ${fail.length}（${csShortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`, fail.length, 'info');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { __csReleaseBusy(__lockTok); }
    }

    // ============ 分项③ 全局正则（settings.json 的 extension_settings.regex） ============

    // 从 /api/settings/get 的 d.settings(字符串) 解析出 settings 对象；插件侧 settings(extension_settings 容器) 与其同步
    async function _parseSettingsObj(force = false) {
        const d = await fetchSettingsJson(force);
        if (d && typeof d.settings === 'string') {
            try { return JSON.parse(d.settings); } catch { return null; }
        }
        return d && typeof d.settings === 'object' && d.settings !== null ? d.settings : null;
    }
    async function _regexLocalList() {
        // 0.13.12：优先用酒馆活对象 extension_settings.regex（快照滞后 → 增删改正则后点刷新看不到）
        try { if (Array.isArray(extension_settings && extension_settings.regex)) return extension_settings.regex.map(r => ({ name: (r && (r.scriptName || r.id)) || '', data: r })); } catch { }
        const o = await _parseSettingsObj();
        const arr = o && o.extension_settings && o.extension_settings.regex;
        if (!Array.isArray(arr)) return [];
        return arr.map(r => ({ name: (r && (r.scriptName || r.id)) || '', data: r }));
    }
    async function pushSelectedRegex(names) {
        if (!Array.isArray(names) || !names.length) { toastr.warning('未选择要上传的正则'); return null; }
        __lastSettingsData = null; // 必须读取最新本地正则（避免沿用此前配置缓存）
        const __lockTok = __csTryBusy('op_4255');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            const local = await _regexLocalList();
            showBusy(0, names.length, '上传全局正则');
            const pushOneRegexSingle = async (name) => {
                try {
                    const item = local.find(r => r.name === name);
                    if (!item) { fail.push(name); failReasons.push({ name, reason: '本地无该正则' }); return; }
                    const p = `${REGEX_CLOUD_DIR}/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    const text = JSON.stringify(item.data);
                    if (cloud && String(cloud.content) === String(text)) { skipped.push(name); settings.lastCloudSha[p] = cloud.sha; return; }
                    // 云端被另一端改过 → 不静默覆盖（同连接预设守卫）
                    const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[p] : undefined;
                    if (cloud && rememberSha && rememberSha !== cloud.sha) { fail.push(name); failReasons.push({ name, reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' }); return; }
                    settings.lastCloudSha[p] = (await Gitee.putText(p, text, cloud?.sha, `sync regex ${name}`)) || settings.lastCloudSha[p];
                    ok.push(name);
                } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
            };

            const canBatch = Boolean(
                typeof Gitee.isBatchCommitEnabled === 'function'
                && Gitee.isBatchCommitEnabled()
                && typeof Gitee.captureBatchBase === 'function'
                && typeof Gitee.commitBatch === 'function'
            );
            if (canBatch) {
                const preparedItems = [];
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    try {
                        const item = local.find(r => r.name === name);
                        if (!item) { fail.push(name); failReasons.push({ name, reason: '本地无该正则' }); continue; }
                        const p = `${REGEX_CLOUD_DIR}/${name}.json`;
                        const text = JSON.stringify(item.data);
                        const localBlobSha = (await gitBlobSha(new TextEncoder().encode(text))).toLowerCase();
                        preparedItems.push({ name, label: name, path: p, text, localBlobSha });
                    } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
                }
                if (preparedItems.length) {
                    await runBoundedGitHubBatchUpload({
                        transport: Gitee,
                        items: preparedItems,
                        batchMessage: (batch) => `sync ${batch.length} regex(s)`,
                        onProgress: (done, total, label) => showBusy(done, total, `上传正则 ${label}`, label),
                        checkItemAtBase: async (item, base, meta) => {
                            if (meta.exists && meta.sha && meta.sha.toLowerCase() === item.localBlobSha) {
                                return { action: 'skip', cloudSha: meta.sha };
                            }
                            if (meta.exists) {
                                const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[item.path] : undefined;
                                if (rememberSha && String(rememberSha).toLowerCase() !== String(meta.sha || '').toLowerCase()) {
                                    return { action: 'fail', reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' };
                                }
                                return { action: 'upload', text: item.text, expectedSha: meta.sha };
                            }
                            return { action: 'upload', text: item.text, expectedSha: null };
                        },
                        onItemCommitted: (item, sha) => {
                            settings.lastCloudSha[item.path] = (typeof sha === 'string' && sha) ? sha : item.localBlobSha;
                            ok.push(item.name);
                        },
                        onItemSkipped: (item, cloudSha) => {
                            if (cloudSha) settings.lastCloudSha[item.path] = cloudSha;
                            skipped.push(item.name);
                        },
                        onItemFailed: (item, reason) => {
                            fail.push(item.name);
                            failReasons.push({ name: item.name, reason });
                        },
                        onItemFallbackSingle: async (item) => {
                            await pushOneRegexSingle(item.name);
                        },
                    });
                }
            } else {
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    showBusy(i + 1, names.length, `上传正则 ${name}`, name);
                    await pushOneRegexSingle(name);
                }
            }
            hideBusy();
            saveSettingsDebounced(); // 落盘 lastCloudSha 记忆
            csSumToast(`上传全局正则：成功 ${ok.length} / 共 ${names.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${csShortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`, fail.length, 'info');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { __csReleaseBusy(__lockTok); }
    }
    async function importSelectedRegex(names) {
        if (!Array.isArray(names) || !names.length) { toastr.warning('未选择要导入的正则'); return null; }
        const __lockTok = __csTryBusy('op_4286');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            const batchMode = { applyAll: false, decision: null };
            showBusy(0, names.length, '导入全局正则');
            for (let i = 0; i < names.length; i++) {
                const name = names[i];
                showBusy(i + 1, names.length, `导入正则 ${name}`, name);
                try {
                    const p = `${REGEX_CLOUD_DIR}/${name}.json`;
                    const cloud = await Gitee.getText(p);
                    if (!cloud) { fail.push(name); failReasons.push({ name, reason: '云端无该正则' }); continue; }
                    const script = JSON.parse(cloud.content);
                    // 直接改页面的全局 extension_settings.regex(活对象) → saveSettingsDebounced 让酒馆自己带版本号保存。
                    // ⚠️ 不用 /api/settings/save 整包写：TT 有"Settings changed outside this page"版本守卫会拒写(2026-08-22 用户真机踩坑)，
                    //    且整包写会用插件读到的旧快照盖掉页面未保存的其它设置。
                    if (!Array.isArray(extension_settings.regex)) extension_settings.regex = [];
                    const arr = extension_settings.regex;
                    const key = script.scriptName || script.id || name;
                    const existingIdx = arr.findIndex(r => (r.scriptName === key) || (r.id === key));
                    let savedAs = key;
                    if (existingIdx >= 0) {
                        // 指纹比对：一致跳过；不同 → 替换/统统替换/另存副本/统统另存副本
                        if (jsonStableString(arr[existingIdx]) === jsonStableString(script)) { skipped.push(name); continue; }
                        const decision = await resolveCfgImportConflict('全局正则', key, batchMode);
                        if (decision === 'cancel') { skippedManual.push(name); continue; }
                        if (decision === 'copy') {
                            savedAs = uniqueCfgName(key, (n) => arr.some(r => (r.scriptName === n) || (r.id === n)));
                            script.scriptName = savedAs; if (script.id !== undefined) script.id = savedAs;
                            arr.push(script);
                        } else arr[existingIdx] = script;
                    } else arr.push(script);
                    // 0.12.117 导入后补记 lastCloudSha(同 theme/conn 导入修): 方向判定有可信同步点
                    settings.lastCloudSha = settings.lastCloudSha || {};
                    settings.lastCloudSha[p] = cloud.sha;
                    ok.push(savedAs === key ? key : `${key}→另存「${savedAs}」`); __lastSettingsData = null;
                } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
            }
            saveSettingsDebounced(); // 官方保存路径：页面活设置 + 正确版本号(ST/TT 通用)
            saveSettingsDebounced();
            hideBusy();
            csSumToast(`导入全局正则：成功 ${ok.length} / 共 ${names.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${skippedManual.length ? `，手动跳过 ${skippedManual.length}（${csShortList(skippedManual)}）` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${csShortList(failReasons.map(x => `${x.name}:${x.reason}`))}）` : ''}`, fail.length, 'info');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { __csReleaseBusy(__lockTok); }
    }
    async function deleteSelectedRegex(names, mode) {
        mode = mode || 'local';
        if (!Array.isArray(names) || !names.length) return null;
        const ok = [], fail = []; const failReasons = [];
        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            try {
                if (mode === 'cloud') {
                    const p = `${REGEX_CLOUD_DIR}/${name}.json`;
                    const c = await Gitee.getText(p);
                    if (!c) { fail.push(name); failReasons.push({ name, reason: '云端无该正则' }); continue; }
                    await Gitee.deleteFile(p, c.sha, `delete regex ${name}`);
                } else {
                    // ⚠️ 2026-08-25 修(与导入同款历史BUG): 旧版写进插件自身命名空间(st_chat_sync.extension_settings.regex)
                    // 从不落盘 —— 正则本地删除从未生效过。改为直接改页面全局活对象 + saveSettingsDebounced 官方保存。
                    if (!Array.isArray(extension_settings.regex)) extension_settings.regex = [];
                    const arr = extension_settings.regex;
                    const idx = arr.findIndex(r => (r.scriptName === name) || (r.id === name));
                    if (idx < 0) { fail.push(name); failReasons.push({ name, reason: '本地无该正则' }); continue; }
                    arr.splice(idx, 1);
                    // 落盘验证(saveSettingsDebounced 是防抖保存, 循环等待落盘后回读)
                    let verified = false;
                    for (let t = 0; t < 5 && !verified; t++) {
                        await new Promise(r2 => setTimeout(r2, 800));
                        try {
                            const d2 = await fetchSettingsJson(true);
                            const o2 = JSON.parse(d2.settings);
                            const arr2 = (o2 && o2.extension_settings && o2.extension_settings.regex) || [];
                            verified = !arr2.some(r2b => (r2b.scriptName === name) || (r2b.id === name));
                        } catch { }
                    }
                    if (!verified) { fail.push(name); failReasons.push({ name, reason: '删除未生效（落盘验证失败，请重试或用酒馆正则编辑器删除）' }); continue; }
                }
                ok.push(name);
            } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
        }
        if (mode === 'local') { saveSettingsDebounced(); __lastSettingsData = null; }
        return { ok: ok.length, fail: fail.length, failReasons };
    }

    // ============ 分项④ User（资料 + 头像）备份/恢复 ============

    async function _userPersonaList() {
        const d = await fetchSettingsJson();
        // 用户资料：settings.personas 或 user_settings；取 persona 名
        const personas = d.personas;
        const names = [];
        if (Array.isArray(personas)) personas.forEach(p => { if (p && p.name) names.push(p.name); });
        return names;
    }
    // 备份整个 User（资料 + 头像）→ 存云端（一个 user.json 含资料+头像名）
    async function backupUserToCloud() {
        if (!csConfigured()) { toastr.error('请先配置云端仓库'); return false; }
        const __lockTok = __csTryBusy('op_4385');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const o = await _parseSettingsObj(true);
            // 0.12.133 开头提示: 让用户知道正在备份 User 资料(资料上传→头像列表→头像照片逐张)
            try { showBusy(0, 0, '正在备份 User 资料与头像…'); } catch { }
            // ⚠️ 人物资料真实位置(2026-08-22 用户真机踩坑修正): power_user.personas(头像文件→人设名 对照表) +
            //    power_user.persona_descriptions(人设描述) —— 顶层 personas 不存在, 旧版备份成空导致恢复出 Unnamed Persona
            const userData = {
                username: (o && o.username) || (o && o.user_name) || '',
                user_avatar: (o && o.user_avatar) || '',
                power_user: {
                    personas: (o && o.power_user && o.power_user.personas) || {},
                    persona_descriptions: (o && o.power_user && o.power_user.persona_descriptions) || {},
                },
            };
            await Gitee.putText(`${USER_CLOUD_DIR}/user.json`, JSON.stringify(userData, null, 2), (await Gitee.getText(`${USER_CLOUD_DIR}/user.json`))?.sha, 'sync user data');
            // 头像：读 /api/avatars/get 拿列表
            let avatars = [];
            try { const av = await fetch('/api/avatars/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({}) }); avatars = av.ok ? await av.json() : []; } catch {}
            if (!Array.isArray(avatars)) avatars = [];
            await Gitee.putText(`${USER_CLOUD_DIR}/avatars-list.json`, JSON.stringify({ files: avatars }, null, 2), (await Gitee.getText(`${USER_CLOUD_DIR}/avatars-list.json`))?.sha, 'sync avatars list');
            // 头像照片本体：/User Avatars/<名> 直读原图(实测 ST/TT 均 200, 原尺寸) → 与人设管理统一存 user/personas/
            // (thumbnail 只有 96x144 压缩版不能用; user-default.png 两端自带不必备份)
            let avOk = 0; const avFailNames = [];
            for (const name of avatars) {
                if (!name || name === 'user-default.png') continue;
                try {
                    showBusy(avOk + 1, avatars.length, `备份头像 ${name}`, name);
                    const r = await fetch(`/User Avatars/${encodeURIComponent(name)}`);
                    if (!r.ok) { avFailNames.push(`${name}:读取HTTP${r.status}`); continue; }
                    const b64 = await blobToBase64(await r.blob());
                    const p = `${USER_CLOUD_DIR}/personas/${name}`;
                    await Gitee.putBase64(p, b64, (await Gitee.getBase64(p))?.sha, `sync avatar ${name}`);
                    // 同步写 meta.json(人设名/描述): 人设名存在每台设备各自的映射里, 手机端只有照片没有映射 → 云端meta是唯一跨端名字来源
                    const puB = (o && o.power_user) || {};
                    let meta = { name: (puB.personas && puB.personas[name]) || '', description: (puB.persona_descriptions && puB.persona_descriptions[name] && puB.persona_descriptions[name].description) || '' };
                    const mpB = `${USER_CLOUD_DIR}/personas/${name}.meta.json`;
                    // Phase 4 P1 修复：不吞掉读取云端 meta 的网络异常，避免网络抖动时把云端已有人设名/描述覆盖成空！
                    const mcB = await Gitee.getText(mpB);
                    if ((!meta.name || !meta.description) && mcB && mcB.content) {
                        try { const om = JSON.parse(mcB.content); if (!meta.name && om.name) meta.name = om.name; if (!meta.description && om.description) meta.description = om.description; }
                        catch (pe) { recordDiag('user.backupMetaParse', '云端人设 meta JSON 损坏', pe); }
                    }
                    await Gitee.putText(mpB, JSON.stringify(meta, null, 2), mcB?.sha, `sync persona meta ${name}`);
                    avOk++;
                } catch (e) { avFailNames.push(`${name}:${(e && e.message) || e}`); }
            }
            hideBusy();
            toastr.success(`✅ 已备份 User 资料 + 头像照片 ${avOk} 张${avFailNames.length ? `（照片失败 ${avFailNames.length}: ${avFailNames.join('、')}）` : ''} 到云端`);
            return true;
        } catch (e) { console.warn('[chat-sync] User 备份失败', e); hideBusy(); toastr.error('User 备份失败：' + (e.message || e)); return false; }
        finally { __csReleaseBusy(__lockTok); }
    }
    // 恢复 User：从云端 user.json 读回资料(personas/user_avatar/user_name)→写回 settings(经 /api/settings/save)；头像照片本体经官方 /api/avatars/upload(overwrite_name) 自动放回
    async function restoreUserFromCloud() {
        if (!csConfigured()) { toastr.error('请先配置云端仓库'); return false; }
        const __lockTok = __csTryBusy('op_4440');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const c = await Gitee.getText(`${USER_CLOUD_DIR}/user.json`);
            if (!c) { toastr.error('云端没有 User 备份'); return false; }
            const ud = JSON.parse(c.content);
            // 头像照片本体：云端 user/avatars/ → 官方 /api/avatars/upload (overwrite_name 保持原文件名,
            // 设置里 user_avatar 引用的文件名才对得上; ST/TT 两端该接口均支持 overwrite_name, 源码已核实)
            // 兼容新旧目录: 新=personas/(与人设管理统一), 旧=avatars/(历史备份)
            let avEntries = [];
            for (const dir2 of [`${USER_CLOUD_DIR}/personas`, `${USER_CLOUD_DIR}/avatars`]) {
                try {
                    const es = (await Gitee.listEntries(dir2)).filter((e) => e.type === 'file' && !e.name.endsWith('.meta.json'));
                    if (es.length) { avEntries = es.map((e) => ({ ...e, __dir: dir2 })); break; }
                } catch { }
            }
            let avOk = 0; const avFailNames = [];
            for (const e of avEntries) {
                try {
                    showBusy(avOk + 1, avEntries.length, `恢复头像 ${e.name}`, e.name);
                    const cc = await Gitee.getBase64(e.__dir ? e.__dir + '/' + e.name : e.path);
                    if (!cc || !cc.b64) { avFailNames.push(`${e.name}:云端无内容`); continue; }
                    const file = base64ToFile(cc.b64, e.name, 'image/png');
                    // 先解码出原图宽高, crop=全图+want_resize:false → ST 实测按原尺寸原样落盘(512x768/字节同原);
                    // TT 内核无视 crop 仍归一到 400x600 标准头像尺寸(比例一致不变形, 头像按小图显示视觉无损), 属 TT 侧限制
                    const bmp = await createImageBitmap(file);
                    const cropParam = { x: 0, y: 0, width: bmp.width, height: bmp.height, want_resize: false };
                    bmp.close?.();
                    const fd = new FormData();
                    fd.append('avatar', file);
                    fd.append('overwrite_name', e.name);
                    const r = await fetch('/api/avatars/upload?crop=' + encodeURIComponent(JSON.stringify(cropParam)), { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: fd, cache: 'no-cache' });
                    if (r.ok) avOk++; else avFailNames.push(`${e.name}:HTTP${r.status}`);
                } catch (e2) { avFailNames.push(`${e.name}:${(e2 && e2.message) || e2}`); }
            }
            const o = await _parseSettingsObj(true) || {};
            // 人物资料: power_user.personas(头像→人设名) + persona_descriptions, 只覆盖这两个子键, 不动 power_user 其它 UI 偏好
            const pu = ud.power_user || {};
            if (pu.personas && typeof pu.personas === 'object' && Object.keys(pu.personas).length) {
                o.power_user = o.power_user || {};
                // 0.13.3 修（用户实报"下载后某个人设不见了"）：原来整表替换 → 云端备份里没有的本地人设，
                //   名字/描述映射被抹掉（图片文件还在，但界面上变成未命名/像丢了）。改成合并：云端有的覆盖，云端没有的保留。
                o.power_user.personas = Object.assign({}, (o.power_user && o.power_user.personas) || {}, pu.personas);
                if (pu.persona_descriptions && typeof pu.persona_descriptions === 'object') {
                    o.power_user.persona_descriptions = Object.assign({}, (o.power_user && o.power_user.persona_descriptions) || {}, pu.persona_descriptions);
                }
            }
            // ★ 0.13.25 修（M5 验收 §7-U4：头像照片回来了、人设名/描述"写不进设置"）——
            //   ST/TT 保存设置时会【从各官方模块的活对象重新拼装 payload】（script.js saveSettings(): power_user/extension_settings…），
            //   只把合并结果写进磁盘快照 o 再 POST /api/settings/save，会被紧随其后的自动保存（活对象里的旧值）整份覆盖掉：
            //   现象 = 头像文件在、名字/描述没了（同一份代码在 GitHub/Gitee 档上同理）。⇒ 同一份合并结果必须**分派写进 power_user 活对象**。
            //   （与 restoreConfigFromCloud 的分派写回同源；power_user 是官方导出对象、此处是活绑定，写属性=官方模块立刻可见）
            let __livePU = null;
            try { __livePU = (typeof power_user === 'object' && power_user) || (getContext() || {}).powerUserSettings || null; } catch { __livePU = null; }
            if (__livePU && o.power_user) {
                const oPU = o.power_user;
                if (oPU.personas && typeof oPU.personas === 'object') {
                    if (!__livePU.personas || typeof __livePU.personas !== 'object') __livePU.personas = {};
                    Object.assign(__livePU.personas, oPU.personas);
                }
                if (oPU.persona_descriptions && typeof oPU.persona_descriptions === 'object') {
                    if (!__livePU.persona_descriptions || typeof __livePU.persona_descriptions !== 'object') __livePU.persona_descriptions = {};
                    Object.assign(__livePU.persona_descriptions, oPU.persona_descriptions);
                }
            } else if (!__livePU) {
                console.warn('[chat-sync] 拿不到 power_user 活对象，人设名/描述改走磁盘快照那条老路（旧版酒馆）');
            }
            // 0.13.15：恢复完人设后发官方事件（界面即时刷新，不用再手动刷新酒馆）
            try { await __emitPersonaTouched(avEntries.map((e) => e.name), null); } catch { }
            if (ud.user_avatar) {
                o.user_avatar = ud.user_avatar;
                // 0.13.25 同族：user_avatar 也必须写"活变量"（否则同样被随后的自动保存覆盖）。官方入口 = personas.js 的
                //   initUserAvatar(设值+刷界面，无聊天副作用)；它未被 script.js 再导出 ⇒ 运行时动态 import + 探测；旧版没有就退回磁盘快照。
                try {
                    if (String(ud.user_avatar) !== String(__stCompat.user_avatar || '')) {
                        const __pm = await import('../../../personas.js').catch(() => null);
                        if (__pm && typeof __pm.initUserAvatar === 'function') __pm.initUserAvatar(String(ud.user_avatar));
                        else console.warn('[chat-sync] 本版酒馆没有 initUserAvatar，user_avatar 只写磁盘快照');
                    }
                } catch (e) { console.warn('[chat-sync] 恢复 user_avatar 活变量失败(退回磁盘快照)', e); }
            }
            const uname = ud.username || ud.user_name;
            if (uname) {
                o.username = uname; if (!o.user_name) o.user_name = uname;
                // 0.13.25 同族：username 走官方 setUserName(活变量 name1 + 刷界面 + 保存)；旧版没有就退回磁盘快照。
                try {
                    if (typeof __stCompat.setUserName === 'function' && String(uname) !== String(__stCompat.name1 || '')) {
                        __stCompat.setUserName(String(uname), { toastPersonaNameChange: false });
                    }
                } catch (e) { console.warn('[chat-sync] 恢复 username 走官方入口失败(退回磁盘快照)', e); }
            }
            // 写回 settings：磁盘快照 POST（旧版/降级兜底；活对象那一份由紧随其后的官方 saveSettingsDebounced 落盘）
            const r = await fetch('/api/settings/save', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(o) });
            if (!r.ok) { toastr.error(`User 写回失败 HTTP ${r.status}（若反复失败，先刷新酒馆页面再试）`); return false; }
            saveSettingsDebounced();
            __lastSettingsData = null;
            hideBusy();
            toastr.success(`✅ 已恢复 User 资料 + 头像照片 ${avOk} 张${avFailNames.length ? `（照片失败 ${avFailNames.length}: ${avFailNames.join('、')}）` : ''}（请刷新/重载酒馆生效）`);
            return true;
        } catch (e) { console.warn('[chat-sync] User 恢复失败', e); hideBusy(); toastr.error('User 恢复失败：' + (e.message || e)); return false; }
        finally { __csReleaseBusy(__lockTok); }
    }
    // 0.13.15：导入/恢复人设后发酒馆官方事件 —— 否则人设列表与头像要"刷新酒馆页面"才更新（作者实报）。
    //   酒馆 personas.js 用 PERSONA_CREATED(新增) / PERSONA_UPDATED(更新) 驱动界面刷新。
    async function __emitPersonaTouched(files, existedSet) {
        for (const f of files) {
            try {
                const av = String(f || '');
                if (!av) continue;
                const wasThere = existedSet && existedSet.has(av);
                if (wasThere) await eventSource.emit(event_types.PERSONA_UPDATED, av);
                else await eventSource.emit(event_types.PERSONA_CREATED, { avatarId: av, name: (power_user.personas && power_user.personas[av]) || '', description: (power_user.persona_descriptions && power_user.persona_descriptions[av] && power_user.persona_descriptions[av].description) || '', title: '' });
            } catch (e) { console.warn('[chat-sync] 发人设事件失败(忽略)', e); }
        }
    }

    // ═══ 分项④-补: 人设管理·逐个删除（2026-08-25 用户要求完全按官方入口） ═══
    // 官方 deletePersona(personas.js:1151) 全套动作复刻:
    //   /api/avatars/delete → 清 power_user.personas/persona_descriptions 两键 → default_persona 处理
    //   → chat_metadata.persona 锁定处理+saveMetadata → saveSettingsDebounced → emit PERSONA_DELETED
    // (power_user 是官方导出对象, 插件可直接操作 —— 与官方按钮 #persona_delete_button 同源)
    async function listUserPersonas() {
        // 本地: 头像文件清单 + power_user 活对象(人设名/描述); 云端: config-sync/user/personas 目录 → 合并视图
        const avatars = await (await fetch('/api/avatars/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({}) })).json();
        const files = Array.isArray(avatars) ? avatars : [];
        let cloudSizes = new Map();
        try {
            for (const e of await Gitee.listEntries('config-sync/user/personas')) {
                if (e.type === 'file' && e.name.endsWith('.png')) cloudSizes.set(e.name, e.size);
            }
        } catch { }
        const byFile = new Map();
        for (const f of files) byFile.set(f, { where: 'local' });
        for (const [f, size] of cloudSizes) { byFile.has(f) ? byFile.get(f).where = 'both' : byFile.set(f, { where: 'cloud', cloudSize: size }); }
        const puL = power_user || {};
        const rows = [];
        for (const [file, e] of byFile.entries()) {
            const descObj = (puL.persona_descriptions && puL.persona_descriptions[file]) || {};
            const row = {
                file,
                where: e.where,
                name: (puL.personas && puL.personas[file]) || '',
                descLen: descObj.description ? String(descObj.description).length : 0,
                preview: descObj.description ? String(descObj.description).replace(/\s+/g, ' ').slice(0, 60) : '',
                isCurrent: false,
                size: e.cloudSize != null ? humanBytes(e.cloudSize) : '',
            };
            rows.push(row);
        }
        // 本地缺名字或描述的行 → 并行从云端 meta 补(10s短超时, 不拖列表; 手机端映射未同步时 云端meta是唯一名字来源)
        const need = rows.filter((r2) => !r2.name || !r2.descLen);
        await Promise.all(need.map(async (r2) => {
            try {
                const mc = await Gitee.getText(`config-sync/user/personas/${r2.file}.meta.json`);
                if (mc && mc.content) {
                    const meta = JSON.parse(mc.content);
                    if (!r2.name && meta.name) r2.name = meta.name;
                    if (!r2.descLen && meta.description) {
                        r2.descLen = meta.description.length;
                        r2.preview = String(meta.description).replace(/\s+/g, ' ').slice(0, 60);
                    }
                }
            } catch { }
        }));
        for (const r2 of rows) if (!r2.name) r2.name = '(未命名)';
        return rows.sort((a, b) => a.file.localeCompare(b.file));
    }
    // 上传选中人设到云端: 原图(/User Avatars/ 直读实测原图) + meta(人设名/描述)
    async function uploadUserPersonasToCloud(files) {
        const ok = [], fail = []; const failReasons = [];
        const pu = power_user || {};
        const dir = 'config-sync/user/personas';
        // 0.12.134 逐条进度: 每个头像=读原图+传图+传meta 多次请求, 让用户知道传第几个
        try { showBusy(0, files.length, '正在上传 User 人设与头像'); } catch { }
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            try { showBusy(i + 1, files.length, `正在上传 User 人设/头像「${file}」`, file); } catch { }
            try {
                const r = await fetch('/User Avatars/' + encodeURIComponent(file));
                if (!r.ok) { fail.push(file); failReasons.push({ name: file, reason: '读取原图 HTTP ' + r.status }); continue; }
                const b64 = await blobToBase64(await r.blob());
                await Gitee.putBase64(`${dir}/${file}`, b64, (await Gitee.getBase64(`${dir}/${file}`))?.sha, `sync persona avatar ${file}`);
                let meta = { name: (pu.personas && pu.personas[file]) || '', description: (pu.persona_descriptions && pu.persona_descriptions[file] && pu.persona_descriptions[file].description) || '' };
                const metaPath = `${dir}/${file}.meta.json`;
                // Phase 4 P1 修复：单次读取云端 meta 且不吞掉网络异常，防止弱网把云端人设名/描述洗成空，并复用 writtenSha 减少冗余请求
                const mc = await Gitee.getText(metaPath);
                if ((!meta.name || !meta.description) && mc && mc.content) {
                    try { const om = JSON.parse(mc.content); if (!meta.name && om.name) meta.name = om.name; if (!meta.description && om.description) meta.description = om.description; }
                    catch (pe) { recordDiag('user.uploadMetaParse', '云端人设 meta JSON 损坏', pe); }
                }
                const metaText = JSON.stringify(meta, null, 2);
                const writtenMetaSha = await Gitee.putText(metaPath, metaText, mc?.sha, `sync persona meta ${file}`);
                settings.lastCloudSha = settings.lastCloudSha || {};
                settings.lastCloudSha[metaPath] = (typeof writtenMetaSha === 'string' && writtenMetaSha)
                    ? writtenMetaSha
                    : await gitBlobSha(new TextEncoder().encode(metaText));
                ok.push(file);
            } catch (e) { fail.push(file); failReasons.push({ name: file, reason: (e && e.message) || String(e) }); }
        }
        hideBusy(); // 0.12.134 结束进度
        // ★0.13.38-⑦（§21.1-10）：这条路径原来失败只写面板状态行（离开面板就看不到）⇒ 补一条 toast（与其它模块同款）。
        if (fail.length) { try { toastr.error('上传人设失败 ' + fail.length + ' 条（' + csShortList(failReasons.map((x) => `${x.name}:${x.reason}`)) + '）'); } catch { } }
        return { ok: ok.length, fail: fail.length, failReasons };
    }
    // 从云端下载选中人设到本地: 图片经官方 /api/avatars/upload(overwrite 保文件名), 注册人设名/描述
    async function downloadUserPersonasFromCloud(files) {
        const ok = [], fail = []; const failReasons = [];
        const dir = 'config-sync/user/personas';
        // 0.12.134 逐条进度: 每个人设=下载图+下载meta+写本地多次请求
        try { showBusy(0, files.length, '正在下载 User 人设'); } catch { }
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            try { showBusy(i + 1, files.length, `正在下载 User 人设「${file}」`, file); } catch { }
            try {
                const img = await Gitee.getBase64(`${dir}/${file}`);
                if (!img || !img.b64) { fail.push(file); failReasons.push({ name: file, reason: '云端无该人设' }); continue; }
                // Phase 4 P1 修复：不吞掉读取云端 meta 的网络异常（404 返回 null 合法，网络报错应如实失败而非静默导入为未命名）
                const metaC = await Gitee.getText(`${dir}/${file}.meta.json`);
                let meta = {};
                if (metaC && metaC.content) {
                    try { meta = JSON.parse(metaC.content); }
                    catch (pe) { recordDiag('user.downloadMetaParse', '云端人设 meta JSON 损坏', pe); }
                }
                const f2 = base64ToFile(img.b64, file, 'image/png');
                const fd = new FormData(); fd.append('avatar', f2); fd.append('overwrite_name', file);
                const r = await fetch('/api/avatars/upload', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: fd });
                if (!r.ok) { fail.push(file); failReasons.push({ name: file, reason: '写入 HTTP ' + r.status }); continue; }
                if (!power_user.personas) power_user.personas = {};
                if (!power_user.persona_descriptions) power_user.persona_descriptions = {};
                const __existed = !!(power_user.personas && power_user.personas[file]); // 记录"导入前是否已有"（决定发 CREATED 还是 UPDATED）
                if (meta.name) power_user.personas[file] = meta.name;
                if (meta.description) power_user.persona_descriptions[file] = { description: meta.description };
                await __emitPersonaTouched([file], __existed ? new Set([file]) : new Set()); // 0.13.15：发官方事件 → 界面即时更新
                ok.push(file);
            } catch (e) { fail.push(file); failReasons.push({ name: file, reason: (e && e.message) || String(e) }); }
        }
        saveSettingsDebounced();
        hideBusy(); // 0.12.134 结束进度
        return { ok: ok.length, fail: fail.length, failReasons };
    }
    // 删除选中人设(官方 deletePersona 全套动作复刻): 返回 {ok, fail, failReasons}
    async function deleteSelectedUserPersonas(files) {
        const ok = [], fail = []; const failReasons = [];
        try { showBusy(0, files.length, '正在删除 User 人设'); } catch { }
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            try { showBusy(i + 1, files.length, `正在删除 User 人设「${file}」`, file); } catch { }
            try {
                const req = await fetch('/api/avatars/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar: file }) });
                if (!req.ok) { fail.push(file); failReasons.push({ name: file, reason: '头像删除 HTTP ' + req.status }); continue; }
                delete power_user.personas[file];
                delete power_user.persona_descriptions[file];
                const locked = getContext().chat_metadata && getContext().chat_metadata.persona === file;
                if (locked) { delete getContext().chat_metadata.persona; await saveMetadata(); }
                if (power_user.default_persona === file) power_user.default_persona = null;
                saveSettingsDebounced();
                await eventSource.emit(event_types.PERSONA_DELETED, { avatarId: file, name: '' });
                const after = await (await fetch('/api/avatars/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({}) })).json();
                if (Array.isArray(after) && after.includes(file)) { fail.push(file); failReasons.push({ name: file, reason: '删除未生效（头像文件仍在）' }); continue; }
                ok.push(file);
            } catch (e) { fail.push(file); failReasons.push({ name: file, reason: (e && e.message) || String(e) }); }
        }
        hideBusy(); // 0.12.134 结束进度
        return { ok: ok.length, fail: fail.length, failReasons };
    }

    // 纯函数: 计算删除一个人设后 power_user 两表/默认人设 的变化(单测覆盖)


    // ============ 酒馆配置 一键保存 / 一键下载应用（阶段4） ============
    // 备份：POST /api/settings/get 读当前 settings.json 完整内容 → 上传 Gitee sync-config/settings-<时间戳>.json
    // 恢复：从 Gitee sync-config/ 读最新 settings-*.json → 保留下方关键字段(避免把云端连接/令牌/syncMap覆盖掉) → POST /api/settings/save 写回(整个酒馆配置恢复)
    // M2-CF 硬坑④：CF 的 4 个新键必须进保留名单，否则「一键下载应用」恢复一份旧备份就把 CF 连接抹掉。
    //   顺带补 4 个现存缺口（设计 §3.5）：cardBind/cardPending/connSlots/gitlabBranch —— 恢复旧备份原本会丢卡绑定关系。
    // (CONFIG_KEEP_KEYS 已抽离至 src/shared/state.js)

    // 分块上传一段文本到 sync-config/<ts>/ part-NNN.json, 返回块数
    async function __cfgPutChunks(dirPath, fullJson) {
        const chunks = [];
        for (let i = 0; i < fullJson.length; i += CONFIG_CHUNK_MAX) chunks.push(fullJson.slice(i, i + CONFIG_CHUNK_MAX));
        for (let i = 0; i < chunks.length; i++) {
            const p = `${dirPath}/part-${String(i).padStart(3, '0')}.json`;
            // 0.13.27：CF 档"只拿 sha"走 HEAD（配置块 800KB 一块，不再整块读回来）；git 档照旧 getText（连异常都照旧抛）
            const sha = (await csCfShaOnly(p, () => Gitee.getText(p)))?.sha;
            try { await Gitee.putText(p, chunks[i], sha, 'cfg chunk'); }
            catch (e) { console.warn('[chat-sync] 写配置块失败', p, e); throw e; }
        }
        return chunks.length;
    }
    async function backupConfigToCloud() {
        try {
            if (!csConfigured()) { toastr.error('请先配置云端仓库'); return; }
            const r = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({}) });
            if (!r.ok) { toastr.error('读取酒馆配置失败 HTTP ' + r.status); return false; }
            const text = await r.text();
            // 用本地时间生成时间戳(此前用 UTC 的 toISOString, 显示比本地慢 8 小时让用户对不上钟)
            const _d = new Date();
            const _p2 = (n) => String(n).padStart(2, '0');
            const ts = [_d.getFullYear(), _p2(_d.getMonth() + 1), _p2(_d.getDate())].join("-") + "T" + [_p2(_d.getHours()), _p2(_d.getMinutes()), _p2(_d.getSeconds())].join("-");
            const dir = `sync-config/${ts}`;
            // 备份=settings文本原样; 存 manifest(块数/ts) + 各块; 再写 .latest 指向
            const n = await __cfgPutChunks(dir, text);
            const man = JSON.stringify({ ts, chunks: n, savedAt: new Date().toISOString() }, null, 2);
            // .latest 用固定名便于恢复端取最新
            const latestP = 'sync-config/.latest.json';
            await Gitee.putText(latestP, JSON.stringify({ ts, chunks: n }, null, 2), (await Gitee.getText(latestP))?.sha, 'cfg latest');
            await Gitee.putText(`${dir}/manifest.json`, man, (await Gitee.getText(`${dir}/manifest.json`))?.sha, 'cfg manifest');
            toastr.success('✅ 酒馆配置已备份到云端 (' + ts + ', ' + n + ' 块)');
            return true;
        } catch (e) { console.warn('[chat-sync] 配置备份失败', e); toastr.error('配置备份失败：' + (e.message || e)); return false; }
    }

    // (__dirEntryCache / __ghTreeCache / __cachedListEntries / __evictChatsDirOf 已抽离至 src/transport/interface.js)
    // 0.13.13：配置项「上传/导入」成功后立刻失效相关缓存 → 重渲染时**即时重新比对**。
    //   不这么做的话：目录列表缓存(__dirEntryCache,5min)里还是旧 sha、差异缓存(__diffCache,5min)里还是旧判定 →
    //   刚上传成功的那条会继续显示"本地新"（作者实报"上传成功了还是本地新"）。
    function __invalidateCfgAfterOp() {
        try {
            const tab = window.__cfgTab || '';
            const DIR_BY_TAB = { conn: () => CONN_PRESET_GROUPS[0].cloudDir, theme: () => THEME_CLOUD_DIR, regex: () => REGEX_CLOUD_DIR, user: () => 'config-sync/user/personas', api: () => API_CLOUD_DIR, thp: () => TH_SCRIPTS_DIR };
            const dir = DIR_BY_TAB[tab] && DIR_BY_TAB[tab]();
            if (dir) delete __dirEntryCache[dir]; // 目录(含云端 sha)下次重拉
            for (const k of Object.keys(__diffCache)) delete __diffCache[k]; // 差异判定重算
            if (tab === 'ext') { try { window.__extListAt = 0; window.__extListCache = null; } catch { } }
        } catch (e) { console.warn('[chat-sync] 失效差异缓存失败(忽略)', e); }
    }
    // 删除后精确失效目录缓存(只剔除被删文件, 重渲染走缓存秒回; 避免清空后整表重拉3-4次目录)
    function __evictDirCacheItems(dir, entries, tab) {
        const hit = __dirEntryCache[dir];
        if (!hit || !Array.isArray(hit.arr)) return;
        const purged = new Set();
        for (const it of entries) {
            const pure = __stripApiId(it);
            if (tab === 'user') { purged.add(pure); purged.add(pure + '.meta.json'); }
            else if (tab === 'api') purged.add(__safeName(pure) + '.json');
            else purged.add(pure + '.json');
        }
        hit.arr = hit.arr.filter((e) => !purged.has(e.name));
        __dirEntryCache[dir] = { ts: hit.ts, arr: hit.arr };
    }
    async function listConfigBackups() {
        try {
            const arr = await Gitee.listAllFiles('sync-config');
            // 每组 = 目录(ts) 下有 manifest/part-N, 返回 [{ts, chunks, path}]
            const dirs = new Set();
            arr.forEach(f => { const m = f.path.match(/^sync-config\/([0-9T-]+)\/manifest\.json$/); if (m) dirs.add(m[1]); });
            return [...dirs].map(ts => ({ ts, path: `sync-config/${ts}/manifest.json` })).sort((a,b)=>b.ts.localeCompare(a.ts));
        } catch (e) { console.warn('[chat-sync] 列配置备份失败', e); return []; }
    }
    async function __cfgReadBackup(ts) {
        // 读 manifest + 各块拼接, 返回全文
        const dir = `sync-config/${ts}`;
        const manC = await Gitee.getText(`${dir}/manifest.json`);
        if (!manC) return { err: '无 manifest' };
        let man; try { man = JSON.parse(manC.content); } catch { return { err: 'manifest损坏' }; }
        const n = man.chunks;
        let full = '';
        for (let i = 0; i < n; i++) {
            // 0.13.27：配置块读走大文件专线（CF 档 = ?raw=1；每块 800KB）
            const c = await csReadBigText(`${dir}/part-${String(i).padStart(3, '0')}.json`);
            if (!c) return { err: '缺块 ' + i };
            full += c.content;
        }
        return { full };
    }
    async function restoreConfigFromCloud(ts) {
        try {
            if (!csConfigured()) { toastr.error('请先配置云端仓库'); return; }
            // 未指定 ts → 取最新(writeBackup 时存 .latest)
            let target = ts;
            if (!target) {
                const latestC = await Gitee.getText('sync-config/.latest.json');
                if (latestC) { try { target = JSON.parse(latestC.content).ts; } catch {} }
                if (!target) { const arr = await listConfigBackups(); if (!arr.length) { toastr.info('云端没有酒馆配置备份'); return false; } target = arr[0].ts; }
            }
            const res = await __cfgReadBackup(target);
            if (res.err) { toastr.error('读取云端配置备份失败：' + res.err); return false; }
            let cfg;
            try { cfg = JSON.parse(res.full); }
            catch (e) { toastr.error('云端配置备份解析失败(可能损坏)'); console.warn('[chat-sync] 解析失败', e); return false; }
            // ⚠️ 不能自己 POST /api/settings/save——TT/ST 的保存带修订号基线, 页面外直接 POST 用旧基线必撞
            //   'Settings changed outside this page' 守卫。正确姿势: 写进页面的全局 settings 活对象 → 官方 saveSettingsDebounced 落盘。
            if (typeof stSettings !== 'object' || !stSettings) { toastr.error('拿不到页面设置对象, 请更新酒馆后重试'); return false; }
            // ⚠️ 备份文件存的是 /api/settings/get 的【响应原文】: { version, settings: '<字符串化的设置JSON>', ... }
            //    必须对 settings 字段二次解析得到真配置对象。
            let payload = cfg;
            if (typeof payload.settings === 'string') {
                try { payload = JSON.parse(payload.settings); }
                catch (e) { toastr.error('云端配置备份的内层 settings 解析失败'); console.warn('[chat-sync] 内层解析失败', e); return false; }
            } else if (payload.settings && typeof payload.settings === 'object') {
                payload = payload.settings;
            }
            if (!payload || typeof payload !== 'object') { toastr.error('云端配置备份为空'); return false; }
            // 🔴 TT/ST 保存设置时会【从各官方模块的活对象重新拼装 payload】—— 往页面 settings 对象任意键上写内容,
            //    保存时全部被丢弃(0.2.23~0.2.29 三轮假成功的总根源)。恢复内容必须分派写回各自的活对象:
            // M2-CF-FIX2：CF 档的 4 个键也必须在这张名单里 —— 恢复一份"还没有 CF 键"的旧备份时，
            //   extension_settings[本插件] 会被整份替换成备份里那份 ⇒ 不加进来 = 一次恢复就把自建后端连接抹掉。
            const CONN_KEYS = ['owner', 'repo', 'token', 'server', 'backend', 'cfUrl', 'cfKey', 'cfName'];
            // 活对象全部取自 getContext() 的官方引用(oai_settings/textgen 未以该名导出, 不能乱 import——会炸掉整个模块)
            const __ctx = getContext() || {};
            const liveTargets = [
                ['power_user', typeof power_user === 'object' ? power_user : (__ctx.powerUser || null)],
                ['oai_settings', __ctx.chatCompletionSettings || null],
                ['textgenerationwebui_settings', __ctx.textCompletionSettings || null],
            ];
            const wiLive = __ctx.world_info_settings || null;
            for (const k of Object.keys(payload)) {
                if (k === 'extension_settings') continue; // 单独处理(保护插件连接配置)
                if (CONFIG_KEEP_KEYS.has(k)) continue;
                const pair = liveTargets.find(([kk]) => kk === k);
                if (pair && pair[1] && typeof pair[1] === 'object' && payload[k] && typeof payload[k] === 'object') {
                    // 清空活对象后整体替换(保持引用不变——保存管线持有的是同一引用)
                    for (const kk of Object.keys(pair[1])) delete pair[1][kk];
                    Object.assign(pair[1], payload[k]);
                } else if (k === 'world_info_settings' && wiLive && payload[k] && typeof payload[k] === 'object') {
                    for (const kk of Object.keys(wiLive)) delete wiLive[kk];
                    Object.assign(wiLive, payload[k]);
                } else {
                    stSettings[k] = payload[k]; // 其余键兜底写回全局对象
                }
            }
            // extension_settings: 活对象单独处理 —— 本插件命名空间的连接三件套永远以当前为准(防旧备份断连)
            if (payload.extension_settings && typeof payload.extension_settings === 'object') {
                const restoredEs = payload.extension_settings;
                const backNs = (typeof restoredEs[extensionName] === 'object' && restoredEs[extensionName]) || {};
                const curNs = (typeof extension_settings[extensionName] === 'object' && extension_settings[extensionName]) || {};
                for (const ck of CONN_KEYS) { if (curNs[ck] !== undefined) backNs[ck] = curNs[ck]; }
                for (const ek of Object.keys(restoredEs)) {
                    if (ek === extensionName) continue;
                    extension_settings[ek] = restoredEs[ek];
                }
                extension_settings[extensionName] = backNs;
            }
            saveSettingsDebounced();
            toastr.success('✅ 已从云端恢复酒馆配置(请刷新/重载酒馆生效): ' + target + '<br><small>若弹出"Settings changed outside this page"，说明其它设备刚改过设置——刷新酒馆后再点一次恢复即可成功。</small>');
            return true;
        } catch (e) { console.warn('[chat-sync] 配置恢复失败', e); toastr.error('配置恢复失败：' + (e.message || e)); return false; }
    }




    // Phase 4 P0 修复：严格读取云端拓展清单——网络异常/JSON损坏一律抛错中止，严禁退化成 {} 覆写清空其余云端拓展！
    async function __readExtManifestStrict() {
        const mc = await Gitee.getText(EXT_MANIFEST_PATH);
        if (!mc) return { man: {}, sha: undefined };
        let parsed;
        try {
            parsed = JSON.parse(mc.content || '{}');
        } catch (e) {
            recordDiag('ext.manifestParse', '云端拓展清单 JSON 损坏', e);
            throw new SyncError('云端拓展清单格式损坏，已停止写回以防止误清空其它拓展记录：' + String((e && e.message) || e), {
                category: 'integrity', code: 'EXT_MANIFEST_CORRUPT', path: EXT_MANIFEST_PATH, cause: e,
            });
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new SyncError('云端拓展清单结构无效（非对象），已停止写回以防止误清空其它拓展记录', {
                category: 'integrity', code: 'EXT_MANIFEST_INVALID', path: EXT_MANIFEST_PATH,
            });
        }
        return { man: parsed, sha: mc.sha };
    }


    // ═══ 第五/第六分项: 扩展本体与配置 + 酒馆助手插件 ═══



    // 配置安全清洗: 不把敏感字段带离本机(token/密钥类顶层键)

    // 展开 extension_settings.tavern_helper 脚本树顶层节点 → {name, type, node}
    function __thTree(scope) {
        const th = extension_settings.tavern_helper;
        if (!th || !th.script || !Array.isArray(th.script.scripts)) return [];
        return th.script.scripts.map((n) => ({ name: n.name || '(未命名)', type: n.type || 'script', node: n }));
    }
    // 读顶层树数组(与 __thTree 同源: extension_settings 与官方 getScriptTrees 指向同一内存)
    function __thGetTreeRaw() {
        const th = extension_settings.tavern_helper;
        return (th && th.script && Array.isArray(th.script.scripts)) ? th.script.scripts : [];
    }
    // 写树: 优先走 TavernHelper 官方接口 updateScriptTreesWith(用户确认可用, 与官方导入同通道), 缺失时退回直改+落盘
    async function __thWriteTree(tree) {
        const th = window.TavernHelper;
        const want = Array.isArray(tree) ? tree : [];
        if (th && typeof th.updateScriptTreesWith === 'function') {
            try { await Promise.resolve(th.updateScriptTreesWith(() => want, { type: 'global' })); }
            catch (e) { console.warn('[chat-sync] 官方接口写脚本树失败，改走直写', e); }
            // 0.13.4 校验：官方接口可能"静默不生效"（用户实报"显示已下载/双端但看不到变化"）→ 读回来核对，没写进去就直写兜底
            try {
                const now = (typeof th.getScriptTrees === 'function' ? th.getScriptTrees({ type: 'global' }) : null);
                if (Array.isArray(now)) {
                    const has = (x) => now.some((m) => m && m.name === x.name && (!x.id || !m.id || m.id === x.id));
                    const okAll = want.every(has);
                    if (okAll) { saveSettingsDebounced(); return; }
                    console.warn('[chat-sync] 官方接口写入未生效 → 直写兜底', want.map((x) => x.name));
                }
            } catch (e) { console.warn('[chat-sync] 脚本树校验异常，走直写兜底', e); }
        }
        if (!extension_settings.tavern_helper) extension_settings.tavern_helper = { script: { scripts: [] } };
        if (!extension_settings.tavern_helper.script) extension_settings.tavern_helper.script = { scripts: [] };
        extension_settings.tavern_helper.script.scripts = want;
        saveSettingsDebounced();
        window.__thWriteFellBack = true; // 直写兜底（酒馆助手面板可能不会自动刷新 → 由调用方提示刷新）
    }
    // 0.13.6 诊断：把"导入到底发生了啥"打成一份可直接复制的报告（用户实报"显示双端但酒馆助手里找不着"时定位用）
    async function __thDiagnose(extra) {
        const out = [];
        out.push('=== 一键云同步 · 酒馆助手诊断 ===');
        out.push('插件版本: ' + PLUGIN_VERSION);
        out.push('TavernHelper: ' + (window.TavernHelper ? ('可用/write=' + (typeof window.TavernHelper.updateScriptTreesWith) + ' read=' + (typeof window.TavernHelper.getScriptTrees)) : '不可用(会走直写兜底)'));
        try {
            const local = __thTree();
            out.push('本机【全局脚本】顶层节点 ' + local.length + ' 个:');
            for (const n of local) out.push('  - [' + (n.type === 'folder' ? '文件夹' : '脚本') + '] ' + n.name + '｜开关=' + (n.node && n.node.enabled ? '开' : '关') + '｜内容长度=' + String((n.node && n.node.content) || '').length + '｜id=' + String((n.node && n.node.id) || '').slice(0, 8));
            try { const g = (window.TavernHelper && window.TavernHelper.getScriptTrees) ? window.TavernHelper.getScriptTrees({ type: 'global' }) : null; if (Array.isArray(g)) out.push('官方接口读回 ' + g.length + ' 个: ' + g.map((x) => x.name).join('、')); } catch (e) { out.push('官方接口读回失败: ' + e.message); }
        } catch (e) { out.push('读本机脚本树失败: ' + e.message); }
        try {
            const arr = (await Gitee.listEntries(TH_SCRIPTS_DIR).catch(() => [])).filter((e) => e.type === 'file' && e.name.endsWith('.json'));
            out.push('云端脚本文件 ' + arr.length + ' 个: ' + arr.map((e) => e.name).join('、'));
        } catch (e) { out.push('读云端列表失败: ' + e.message); }
        if (extra) out.push('本次导入结果: ' + JSON.stringify(extra));
        out.push('（把以上内容整段复制发给作者即可定位）');
        return out.join('\n');
    }
    // 0.13.22：「酒馆助手」(JS-Slash-Runner) 在不在？——导入/上传脚本前先查，没装就把话说明白
    async function __thPresence() {
        try { if (window.TavernHelper || window.TavernHelper_) return { ok: true, why: 'running' }; } catch { }
        try {
            const list = await __discoverExts().catch(() => []);
            const hit = (list || []).find((n) => /JS[-_ ]?Slash[-_ ]?Runner|TavernHelper|酒馆助手/i.test(String(n)));
            if (hit) return { ok: false, why: 'installed', name: String(hit) };
            return { ok: false, why: 'missing' };
        } catch { return { ok: true, why: 'unknown' }; }   // 查不出来就别拦（宁可放过，不可误挡）
    }
    function __thPresenceHint() {
        return '⚠ 没检测到「酒馆助手」（JS-Slash-Runner）→ 先到本卡片的「拓展插件」分页把它导入/装好并启用，再回到这里导入脚本';
    }
    function __thFindNode(name, type) {
        const root = __thGetTreeRaw();
        return root.find((n) => n.name === name && (type ? n.type === type : true)) || null;
    }
    async function __thReplaceNode(name, type, node) {
        const root = __thGetTreeRaw();
        const idx = root.findIndex((n) => n.name === name && (type ? n.type === type : true));
        if (idx >= 0) root[idx] = node;
        await __thWriteTree(root);
    }
    async function __thRemoveNode(name, type) {
        const root = __thGetTreeRaw();
        await __thWriteTree(root.filter((n) => !(n.name === name && (type ? n.type === type : true))));
    }
    // (__safeName 已抽离至 src/shared/codec.js)
    async function __discoverExts() {
        // 0.12.105 列表缓存: discover + 逐扩展查 manifest/version/.git 很慢(多扩展时数秒), 每次切视图全量重查像卡死。
        //   缓存 60s: 缓存期内先秒回上次列表, 只有真正超时才重新 discover; 后端 meta 另由 __extMetaFetchedAt 60s 门控异步刷新。
        if (window.__extListAt && Date.now() - window.__extListAt < 60000 && Array.isArray(window.__extListCache)) {
            // 后台兜底: 超 60s 的 meta 刷新(不阻塞返回)
            if (window.__extMetaFetchedAt && Date.now() - window.__extMetaFetchedAt > 60000) { window.__extMetaFetchedAt = Date.now(); __extMetaFillKick(); }
            return window.__extListCache.slice().sort();
        }
        const r = await fetch('/api/extensions/discover', { cache: 'no-store' });
        if (!r.ok) throw new Error('扩展清单获取失败 HTTP ' + r.status);
        const j = await r.json();
        const arr = Array.isArray(j) ? j : [];
        // 只取第三分项(内置扩展不备份, 与官方 discover 的 type 口径一致: 内置=name无前缀)
        // ⚠️ 记录每项 type(local/global): version 必须按真实目录传 global——写死 global:true 会让 user 目录(
        //    type=local)扩展永远拿不到 remoteUrl → push 存空 → 新设备无法重装(20个扩展全无URL的根因)
        window.__extType = window.__extType || {};
        const out = [];
        for (const x of arr) {
            if (String(x.name).startsWith('third-party/')) {
                window.__extType[String(x.name)] = x.type === 'global' ? 'global' : 'local';
                out.push(String(x.name));
            }
        }
        window.__extListAt = Date.now();
        window.__extListCache = out.slice();
        // 显示名: 每个扩展自带 manifest.json 的 display_name(官方加载器同一URL, TT/ST 服务端均挂载, 实测通)
        window.__extDisplayBy = window.__extDisplayBy || {};
        // 详情( url/branch/commit )并发取
        window.__extMeta = window.__extMeta || {};
        // 后台异步填充元数据(不阻塞列表渲染); 60s 缓存
        __extMetaFillKick();   // ★0.13.43：延后 200ms + 只在列表画完/仍在拓展页才开跑（限流入口）
        return out.sort();
    }
    // 0.12.105 抽出 meta 填充(列表缓存命中也只刷新 meta, 不重查 discover)
    // ★0.13.43（作者实报"切拓展页特别容易卡、只显示一句静态文字"）：三个死结 ——
    //   ① 老实现 = 全体 Promise.all 无上限并发（几十上百个 /api/extensions/version＝服务端 git ⇒ 把单线程酒馆压住）；
    //   ② 完成回调里 renderCfgList(force:true) ⇒ force 清 discover/meta 缓存(9886) ⇒ 下一次 discover 又踢填充(8705) ⇒
    //      **渲染↔填充死循环**（实测 0.13.42：152 秒 6921 次 force 渲染 + 6922 次 discover，计秒器永远来不及画）；
    //   ③ 分不清"前台在不在拓展页"。⇒ 并发 2 + 每项错峰 150ms、完成只做**不带 force 的**重渲染、防重入。
    const CS_EXT_META_CONC = 2;      // 同时最多 2 个拓展在查（别再出现"请求风暴"）
    const CS_EXT_META_GAP = 150;     // 每项之间错峰(ms)
    async function __extFetchMetaOne(full) {
        window.__extDisplayBy = window.__extDisplayBy || {};
        window.__extMeta = window.__extMeta || {};
        window.__extType = window.__extType || {};
        const sname = String(full).split('/').pop();
        let manifestHomeUrl = '';
        const jobs = [];
        jobs.push(fetch(`/scripts/extensions/${full}/manifest.json`, { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .then((m) => {
                if (m && m.display_name) window.__extDisplayBy[sname] = String(m.display_name);
                // 若为手动解压开源插件（无 .git），仅当 homePage 是干净的 GitHub/Gitee/GitLab 仓库根链接时作兜底来源
                const hp = String((m && m.homePage) || '').trim();
                if (hp) {
                    try {
                        const u = new URL(hp);
                        const seg = u.pathname.split('/').filter(Boolean);
                        if (
                            (u.protocol === 'https:' || u.protocol === 'http:')
                            && /^(github\.com|www\.github\.com|gitee\.com|gitlab\.com)$/i.test(u.hostname)
                            && seg.length === 2
                        ) {
                            manifestHomeUrl = `${u.protocol}//${u.hostname.replace(/^www\./i, '')}/${seg[0]}/${seg[1].replace(/\.git$/i, '')}`;
                        }
                    } catch { }
                }
            })
            .catch(() => { }));
        if (!window.__extMeta[full] || !window.__extMeta[full].url) {
            // ★0.15.2：改为优先纯本地静态读取 .git/config 与 .git/HEAD（零 /api/extensions/version、零 git fetch、零 TT 后端红框报错！）
            // 旧版先循环 4 组 /api/extensions/version（global true/false + full/pure）：
            //   1) global 不匹配必触发 TT 后端红框「Extension not found」；
            //   2) global 匹配会触发服务端 git fetch origin，在无代理/GitHub 超时时触发 TT 后端红框「Could not establish a secure connection / timed out / Network request failed」；
            //   3) 失败后还会继续跑完剩余组合，单插件连弹 4 条红框！
            const fetchLocalGitMeta = async () => {
                try {
                    const r = await fetch(`/scripts/extensions/${full}/.git/config`, { cache: 'no-store' });
                    if (!r.ok) return { url: '', branch: '', err: 'HTTP ' + r.status + '(无.git/config)' };
                    const cfg = await r.text();
                    const m = String(cfg).match(/\[remote\s+"?origin"?\][\s\S]*?url\s*=\s*(\S+)/i);
                    if (!m) return { url: '', branch: '', err: '有.git但无origin remote' };
                    let branch = '';
                    try {
                        const rh = await fetch(`/scripts/extensions/${full}/.git/HEAD`, { cache: 'no-store' });
                        if (rh.ok) {
                            const headTxt = String(await rh.text()).trim();
                            const bm = headTxt.match(/^ref:\s*refs\/heads\/(.+)$/);
                            if (bm) branch = bm[1].trim();
                        }
                    } catch { }
                    return { url: m[1].trim(), branch, err: '' };
                } catch (e) { return { url: '', branch: '', err: String((e && e.message) || e).slice(0, 80) }; }
            };
            jobs.push((async () => {
                const cf = await fetchLocalGitMeta();
                if (cf.url) {
                    window.__extMeta[full] = { url: cf.url, branch: cf.branch || '', commit: '', err: '' };
                } else {
                    window.__extMeta[full] = { url: '', branch: '', commit: '', err: cf.err || '无.git/config' };
                }
            })().catch(() => { }));
        }
        await Promise.all(jobs);
        // .git/config 没拿到 URL 时，再用 manifest.json 的干净仓库 homePage 兜底（手动解压开源插件也能自动记录来源链接）
        if ((!window.__extMeta[full] || !window.__extMeta[full].url) && manifestHomeUrl) {
            window.__extMeta[full] = { url: manifestHomeUrl, branch: '', commit: '', err: '' };
        }
        return window.__extMeta[full] || {};
    }
    async function __extMetaFillAsync() {
        if (window.__extMetaFilling) return;   // ★防重入（断"填充→渲染→再踢填充"的环）
        const out = window.__extListCache || [];
        if (window.__extMetaFetchedAt && Date.now() - window.__extMetaFetchedAt < 60000 && out.every((f) => window.__extMeta[f])) return;
        window.__extMetaFilling = true;
        window.__extMetaFetchedAt = Date.now();
        let __qi = 0;
        const __one = (full) => __extFetchMetaOne(full);
        const __worker = async () => {
            while (__qi < out.length) {
                if (window.__cfgTab !== 'ext') return;   // 前台不在拓展页 ⇒ 本轮先停（下次渲染会再踢）
                const full = out[__qi++];
                try { await __one(full); } catch { }
                await new Promise((r) => setTimeout(r, CS_EXT_META_GAP));   // 错峰，别把酒馆服务端打满
            }
        };
        try {
            const __n2 = Math.max(1, Math.min(CS_EXT_META_CONC, out.length));
            await Promise.all(Array.from({ length: __n2 }, __worker));
        } finally { window.__extMetaFilling = false; }
        window.__extMetaReady = true;
        if (window.__cfgTab === 'ext') { try { window.__renderCfgList(window.__cfgMode); } catch { } }   // ★不带 force（force 会清缓存 ⇒ 又把填充踢起来 = 死循环）
        return out.sort();
    }
    // ★0.13.43：统一入口 —— 延后 200ms、只在"列表已渲染且还在拓展页、且确实有没问到 meta 的项"才真开跑（其它情况等下次渲染再踢）
    function __extMetaFillKick() {
        try {
            if (window.__extMetaFillTimer) return;
            window.__extMetaFillTimer = setTimeout(() => {
                window.__extMetaFillTimer = null;
                try { if (window.__cfgTab !== 'ext') return; const out = window.__extListCache || []; if (!out.some((f) => !window.__extMeta[f])) return; __extMetaFillAsync().catch(() => { }); } catch { }
            }, 200);
        } catch { }
    }
    // 扩展名 → extension_settings 键: 无通用规则, 用特例表+规范化匹配(源码实证: JSR=tavern_helper, kimi=kimi_reasoning_injector)
    const EXT_SETTINGS_MAP = { 'JS-Slash-Runner': 'tavern_helper', 'st-kimi-reasoning-injector': 'kimi_reasoning_injector' };
    function __extSettingsKey(sname) {
        if (EXT_SETTINGS_MAP[sname]) return EXT_SETTINGS_MAP[sname];
        const canon = sname.toLowerCase().replace(/[^a-z0-9_]/g, '_');
        if (extension_settings[canon] !== undefined) return canon;
        // 模糊匹配前先排除自身与无关短词: base 过短(如 'st')会撞进 st_chat_sync 或别的扩展键 → 误当设置源
        const base = canon.split('_')[0];
        if (base && base.length >= 4) {
            const b = base.toLowerCase();
            for (const k of Object.keys(extension_settings)) {
                if (k === 'st_chat_sync') continue; // 绝不把别的扩展设置判成本插件的键
                if (k.toLowerCase().replace(/[^a-z0-9_]/g, '_').includes(b)) return k;
            }
        }
        return null;
    }
        // ═══ 安全包: 扩展本体快照(git仓库API树+逐文件base64 → 云端bundle; 删库后仍可从云端还原源码) ═══

    // 解析仓库url → 平台与owner/repo(支持 gitee/github/gitlab; 其余平台返回 null, 本体备份跳过)
    function __extRepo(remoteUrl) {
        if (!remoteUrl) return null;
        try {
            const u = new URL(remoteUrl);
            const seg = u.pathname.split('/').filter(Boolean);
            if (seg.length >= 2 && /^(gitee\.com|gitlab\.com|github\.com|www\.github\.com)$/.test(u.hostname)) {
                return { platform: u.hostname.replace(/^www\./, '').split('.')[0], owner: seg[0], repo: seg.slice(1).join('/').replace(/\.git$/, '') };
            }
        } catch { }
        return null;
    }
    async function __extJson(url, opts) {
        const r = await fetch(url, Object.assign({ cache: 'no-store' }, opts || {}));
        if (!r.ok) throw new Error('HTTP ' + r.status + (r.status === 403 ? '(限流)' : ''));
        return r.json();
    }
    // 返回文件清单 [{path, sha, type}] 或抛错(噪音目录与超大文件在 build 阶段过滤)
    async function __extTree(parsed, branch) {
        const br = encodeURIComponent(branch || 'main');
        if (parsed.platform === 'gitee') {
            const j = await __extJson(`https://gitee.com/api/v5/repos/${parsed.owner}/${parsed.repo}/git/trees/${br}?recursive=1&access_token=${encodeURIComponent(settings.token)}`);
            return (j.tree || []).filter((x) => x.type === 'blob').map((x) => ({ path: x.path, sha: x.sha }));
        }
        if (parsed.platform === 'github') {
            const j = await __extJson(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${br}?recursive=1`);
            return (j.tree || []).filter((x) => x.type === 'blob').map((x) => ({ path: x.path, sha: x.sha }));
        }
        if (parsed.platform === 'gitlab') {
            const enc = encodeURIComponent(`${parsed.owner}/${parsed.repo}`);
            const all = [];
            for (let page = 1; page <= 20; page++) {
                const j = await __extJson(`https://gitlab.com/api/v4/projects/${enc}/repository/tree?per_page=100&recursive=true&ref=${br}&page=${page}`);
                const arr = Array.isArray(j) ? j : [];
                all.push(...arr);
                if (arr.length < 100) break;
            }
            return all.filter((x) => x.type === 'blob').map((x) => ({ path: x.path, sha: x.id }));
        }
        throw new Error('不支持平台');
    }
    // 取单个文件内容 → base64(无BOM) 或 null
    async function __extBlobB64(parsed, sha) {
        if (parsed.platform === 'gitee') {
            const j = await __extJson(`https://gitee.com/api/v5/repos/${parsed.owner}/${parsed.repo}/git/blobs/${sha}?access_token=${encodeURIComponent(settings.token)}`);
            return (j.content && j.encoding === 'base64') ? j.content : null;
        }
        if (parsed.platform === 'github') {
            const j = await __extJson(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/blobs/${sha}`);
            return (j.content && j.encoding === 'base64') ? j.content : null;
        }
        if (parsed.platform === 'gitlab') {
            const enc = encodeURIComponent(`${parsed.owner}/${parsed.repo}`);
            const j = await __extJson(`https://gitlab.com/api/v4/projects/${enc}/repository/blobs/${sha}`);
            // GitLab 返回 UTF-8 文本内容(base64 化, 规避传输编码问题)
            if (typeof j.content !== 'string') return null;
            return btoa(unescape(encodeURIComponent(j.content)));
        }
        return null;
    }
    // 生成本体快照 → {ok, bundle?, reason?}  并发6, 120s上限
    async function __buildExtBundle(full) {
        const meta = (window.__extMeta && window.__extMeta[full]) || {};
        const parsed = __extRepo(meta.url);
        if (!parsed) return { ok: false, reason: '未记录仓库URL(非gitee/gitlab/github来源)' };
        try {
            const tree = await __extTree(parsed, meta.branch || 'main');
            // 噪音目录跳过(源码仓库开发件, 与运行时无关, 且常含超大文件): node_modules/.github/.vscode/.git
            const NOISE = /(^|\/)(node_modules|\.github|\.vscode|\.git)(\/|$)/;
            const want = tree.filter((x) => !NOISE.test(x.path));
            const files = {};
            const skipped = [];
            let cursor = 0;
            const worker = async () => {
                while (cursor < want.length) {
                    const i = cursor++;
                    try {
                        const b64 = await __extBlobB64(parsed, want[i].sha);
                        if (b64 && b64.length < 1400000) files[want[i].path] = b64; // 1.33MB+ 的超大资源不纳入(多为附带资源, 核心代码远小于此)
                        else if (b64) skipped.push(want[i].path + '(>1.3MB)');
                        else skipped.push(want[i].path);
                    } catch { skipped.push(want[i].path); }
                }
            };
            await Promise.all(Array.from({ length: 6 }, worker));
            if (!Object.keys(files).length) return { ok: false, reason: '仓库为空或全部拉取失败' };
            return { ok: true, bundle: { commit: meta.commit || '', branch: meta.branch || '', url: meta.url || '', files, skipped } };
        } catch (e) {
            return { ok: false, reason: '仓库访问失败:' + ((e && e.message) || e) };
        }
    }
    async function __extBundleSave(sname, bundle) {
        const p = `${EXT_BUNDLES_DIR}/${sname}.json`;
        await Gitee.putText(p, JSON.stringify(bundle), (await Gitee.getText(p).catch(() => null))?.sha, `安全包 ${sname}`);
    }
    async function __extBundleLoad(sname) {
        const j = await Gitee.getText(`${EXT_BUNDLES_DIR}/${sname}.json`).catch(() => null);
        if (!j || !j.content) return null;
        try { return JSON.parse(j.content); } catch { return null; }
    }
    // bundle → zip Blob(jszip), 供下载还原
    async function __bundleToZip(bundle, sname) {
        await import('/lib/jszip.min.js');
        const JSZipInst = window.JSZip;
        const zip = new JSZipInst();
        const folder = zip.folder(sname);
        for (const p of Object.keys(bundle.files || {})) {
            try { folder.file(p, __b64ToU8(bundle.files[p])); } catch { }
        }
        return zip.generateAsync({ type: 'blob' });
    }
    function __b64ToU8(b64) {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return u8;
    }
    // zip 导出下载(浏览器触发下载; 电脑端解压后放扩展目录, 刷新即可)
    async function __exportBundleZip(bundle, sname) {
        try {
            const zip = await __bundleToZip(bundle, sname);
            const url = URL.createObjectURL(zip);
            const a = document.createElement('a');
            a.href = url;
            a.download = sname + '-安全包.zip';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            return true;
        } catch { return false; }
    }
    // 调试/自测钩子
    window.__extBundleLoad = __extBundleLoad;
    window.__extBundleSave = __extBundleSave;
    window.__exportBundleZip = __exportBundleZip;
    window.__buildExtBundle = __buildExtBundle;
    window.__extEnabled = __extEnabled;
    window.__extSetEnabled = __extSetEnabled;
        // 扩展启用状态: 官方状态源 extension_settings.disabledExtensions(存完整名); 返回是否开启
    function __extEnabled(full) {
        const de = extension_settings.disabledExtensions;
        return !(Array.isArray(de) && (de.includes(full) || de.includes(String(full).split('/').pop())));
    }
    async function __extSetEnabled(full, on) {
        if (!Array.isArray(extension_settings.disabledExtensions)) extension_settings.disabledExtensions = [];
        const de = extension_settings.disabledExtensions;
        const pure = String(full).split('/').pop();
        const rm = (v) => { const i = de.indexOf(v); if (i >= 0) de.splice(i, 1); };
        if (on) { rm(full); rm(pure); }
        else if (!de.includes(full) && !de.includes(pure)) de.push(full);
        saveSettingsDebounced();
    }

    // ═══ 分项⑦ Api连接配置（ConnectionManager profiles, 2026-08-29 v0.12.0） ═══
    // 数据源: extension_settings.connectionManager.profiles(纯客户端活对象, saveSettingsDebounced 持久化) —— 非文件型分项
    // 官方应用机制: applyConnectionProfile 逐字段执行斜杠命令, 缺失字段自动 continue → 云端缺 Proxy Preset 等引用不报错
    // 密钥(0.12.1 全自动): profile['secret-id'] 只存引用; 能读明文(服务端允许时)就随行导出, 读不到就静默只带引用, 不给用户任何选择/提示;
    //       导入用官方 writeSecret(key,value,原label) 写入→新id回填profile; 即使旧id失配, 客户端 secret-id 命令还有 label=== 兜底匹配

    const __apiCloudJsonCache = {}; // {safeKey: {ts, j}} 60s 内容缓存(push/pull/del 后逐 key 失效)
    function _apiCloudEvict(key) { if (key) delete __apiCloudJsonCache[key]; else { for (const k of Object.keys(__apiCloudJsonCache)) delete __apiCloudJsonCache[k]; } }
    async function _apiCloudJson(key, force = false) {
        const hit = __apiCloudJsonCache[key];
        if (!force && hit && Date.now() - hit.ts < 60000) return hit.j;
        const c = await Gitee.getText(`${API_CLOUD_DIR}/${key}.json`);
        const j = c && c.content ? JSON.parse(c.content) : null;
        __apiCloudJsonCache[key] = { ts: Date.now(), j };
        return j;
    }
    function _apiProfilesArr() {
        const cm = extension_settings.connectionManager; // 页面全局活对象(同 extension_settings.regex 用法)
        return cm && Array.isArray(cm.profiles) ? cm.profiles : [];
    }
    function _apiProfileByName(name) {
        const arr = _apiProfilesArr();
        return arr.find((p) => p && p.name === name) || arr.find((p) => p && __safeName(p.name || '') === __safeName(name)) || null;
    }
    function _apiProfileSummary(p) {
        return { name: (p && p.name) || '', api: (p && p.api) || '', model: (p && p.model) || '', url: (p && p['api-url']) || '', hasSecret: !!(p && p['secret-id']) };
    }
    function _apiNewId() { try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID(); } catch { } return 'cs-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
    // 读 profile 绑定密钥的明文(0.12.1 全自动: 静默探测服务端权限, 能读就带走读不到只带引用, 不弹任何提示) → {key,value,label} | null
    let __apiSecretCanCache = null; // {ts, can} 60s: 一次批量上传只探测一次
    async function _apiSecretOf(profile) {
        if (!profile || !profile['secret-id']) return null;
        if (!__apiSecretCanCache || Date.now() - __apiSecretCanCache.ts > 60000) {
            let can = null;
            try { can = await __secretCanView(); } catch { }
            __apiSecretCanCache = { ts: Date.now(), can };
        }
        if (__apiSecretCanCache.can !== true) return null;
        try { await __secretReadState(); } catch { }
        const id = String(profile['secret-id']);
        const st = __secretStateNow();
        for (const key of Object.keys(st)) {
            const arr = st[key];
            if (!Array.isArray(arr)) continue;
            const hit = arr.find((x) => x && String(x.id) === id) || arr.find((x) => x && x.label === id);
            // 值非空 且 不是掩码（掩码=未开启 allowKeysExposure，不能当成真密钥上传）
            if (hit && typeof hit.value === 'string' && hit.value && !/^\*+/.test(hit.value)) return { key, value: hit.value, label: hit.label || '' };
        }
        return null;
    }
    // 行内存在性徽章(rowHtml 分项不共享默认模板, 自取 window.__cfgWhereSets —— __renderCfgList 每次渲染前已就位)
    function _apiWhereHtml(n, mode) {
        const ws = window.__cfgWhereSets || {};
        if (ws.tab !== 'api') return '';
        const nn = String(n).toLowerCase();
        const BOTH = '<b class="cs-cln-where cs-cln-where-both">双端<span class="cs-where-diff" data-where-diff=""></span></b>';
        if (mode === 'cloud') return ws.localSet.has(nn) ? BOTH : '<b class="cs-cln-where cs-cln-where-cloud">仅云端</b>';
        return ws.cloudSet.has(nn) ? BOTH : '<b class="cs-cln-where cs-cln-where-local">仅本地</b>';
    }
    // 富行: 存在性徽章 + 🔑 + API类型 + 名字 + 模型/端点摘要
    function _apiRowHtml(n, mode) {
        const key = __safeName(n);
        let sum = null;
        if (mode === 'cloud') sum = (window.__apiCloudCache || {})[key] || (window.__apiCloudCache || {})[n] || null;
        else { const p = _apiProfileByName(n); sum = p ? _apiProfileSummary(p) : null; }
        // 0.13.9（作者要求）：这一条带不带密钥，用一个 🔑 标出来（云端那份没带明文的用 ⚠ 标，导入端要手动选一次 key）
        let keyChip = '';
        if (sum && mode === 'cloud') {
            if (sum.cloudKey) keyChip = '<b class="cs-key-chip" title="云端这份带着密钥明文，导入后可直接用">🔑</b>';
            else if (sum.hasSecret) keyChip = '<b class="cs-key-chip cs-key-chip-warn" title="这条配置绑定了密钥，但云端这份没有随行明文（上传端未开启「允许显示密钥」）——导入后需要手动选一次 key">⚠</b>';
        } else if (sum && sum.hasSecret) {
            keyChip = '<b class="cs-key-chip" title="这条配置绑定了密钥；上传时若酒馆允许显示密钥（ST: config.yaml 的 allowKeysExposure / TT: 用户设置→TauriTavern 设置→允许显示密钥），会自动把密钥一起备份">🔑</b>';
        }
        return `${_apiWhereHtml(n, mode)}` + keyChip
            + `<span style="flex:0 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--SmartThemeBodyColor,#e1e1e1);font-weight:600" title="${escapeHtml(n)}">${escapeHtml(n)}</span>`
            + `<span style="flex:1 1 25%;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.78em;color:var(--SmartThemeQuoteColor,#f0a35e);font-weight:600" title="${escapeHtml((sum && sum.model) || '')}">${escapeHtml((sum && sum.model) || (mode === 'cloud' ? '' : '无模型'))}</span>`
            + `<span style="flex:1 1 35%;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.76em;color:#7fd0a8;opacity:.9" title="${escapeHtml((sum && sum.url) || '')}">${escapeHtml((sum && sum.url) || (mode === 'cloud' ? '（云端未存端点）' : '无端点'))}</span>`;
    }
    // 「密钥没随行」的统一说明文案（上传提醒 / 导入提醒共用）
    function __apiKeyHelpText() {
        return 'ST酒馆：手动把酒馆根目录 <b>config.yaml</b> 里的 <b>allowKeysExposure</b> 改成 <b>true</b> 并重启酒馆后<br>'
            + 'TT酒馆：上方用户设置 - TauriTavern 设置 - 允许显示密钥 - 打开 - 保存<br><br>'
            + '<small>密钥只进你自己的酒馆和你的私有仓库，插件作者无法读取。</small>';
    }
    async function _apiSecretKeyName(profile) {
        if (!profile || !profile['secret-id']) return '';
        try { await __secretReadState(); } catch { }
        const id = String(profile['secret-id']);
        const st = __secretStateNow();
        for (const key of Object.keys(st)) {
            const arr = st[key];
            if (!Array.isArray(arr)) continue;
            if (arr.some((x) => x && (String(x.id) === id || x.label === id))) return key;
        }
        return '';
    }
    async function pushSelectedApiProfiles(names) {
        if (!Array.isArray(names) || !names.length) { toastr.warning('未选择要上传的Api配置'); return null; }
        const __lockTok = __csTryBusy('op_8638');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            // 0.13.6：密钥随行。检测到酒馆允许导出密钥 → 直接上传（不弹这个窗）；否则给两条路：去开启 / 仍然上传。
            //   （ST 开 config.yaml 的 allowKeysExposure；TT 走 用户设置→TauriTavern 设置→允许显示密钥）
            let noKeyCount = 0;
            try {
                let withSecret = names.map((nm) => _apiProfileByName(nm)).filter((p) => p && p['secret-id']);
                if (withSecret.length) {
                    const perms = await __secretCanView();
                    if (perms !== true) {
                        // 云端已经存过密钥的（之前从开过 allowKeysExposure 的设备传过）→ 直接复用、不打扰用户
                        const cloudHasKey = [];
                        for (const p of withSecret) {
                            try {
                                const t = await Gitee.getText(`${API_CLOUD_DIR}/${__safeName(p.name)}.json`).catch(() => null);
                                const j = t && t.content ? JSON.parse(t.content) : null;
                                if (!(j && j.secret && j.secret.value)) cloudHasKey.push(p.name);
                            } catch { cloudHasKey.push(p.name); }
                        }
                        if (!cloudHasKey.length) withSecret = [];
                        else noKeyCount = cloudHasKey.length;
                    }
                    if (perms !== true && withSecret.length) {
                        const pick = await __csPopupChoice('🔑 密钥要一起备份吗？',
                            `选中的 <b>${withSecret.length}</b> 条 Api 配置用了密钥，但ST酒馆当前<strong>不允许把密钥交给插件</strong>，所以默认这次只备份配置本身。<br><br>${__apiKeyHelpText()}`,
                            [
                                { text: '好的，我这就去修改', result: 4212, classes: ['popup-button-ok'] },
                                { text: '仍然上传（不带密钥）', result: 4211, classes: ['popup-button-cancel'] },
                                { text: '取消', result: 4999, classes: ['popup-button-cancel'] },
                            ], 4212);
                        if (pick === 4212) {
                            toastr.info('改好后（ST：config.yaml 改 allowKeysExposure 并重启酒馆；TT：用户设置 → TauriTavern 设置 → 允许显示密钥）重新点一次「上传选中」即可。');
                            return null;
                        }
                        if (pick === 4999) { toastr.info('已取消上传'); return null; }
                    }
                }
            } catch (e) { console.warn('[chat-sync] 密钥权限探测失败(按不带密钥继续)', e); }
            const ok = [], skipped = [], fail = []; const failReasons = [];
            let secretMissed = 0; // 已开启/或配置绑了密钥，但本次没能读到明文（如密钥没绑定到该配置）
            showBusy(0, names.length, '上传Api配置');
            const pushOneApiSingle = async (name) => {
                try {
                    const p = _apiProfileByName(name);
                    if (!p) { fail.push(name); failReasons.push({ name, reason: '本地无该配置' }); return; }
                    const path = `${API_CLOUD_DIR}/${__safeName(name)}.json`;
                    let secret = await _apiSecretOf(p);
                    // 本机读不到明文时：复用云端旧文件里已有的明文（同一条配置只上传一次密钥，之后不再打扰）
                    if (!secret && p['secret-id']) {
                        try {
                            const prevTxt = (await Gitee.getText(path).catch(() => null));
                            const cj = prevTxt && prevTxt.content ? JSON.parse(prevTxt.content) : null;
                            if (cj && cj.secret && cj.secret.value) { secret = cj.secret; console.log('[chat-sync] 复用云端已有密钥明文:', name); }
                        } catch { }
                    }
                    if (!secret && p['secret-id'] && await __secretCanView().catch(() => null) === true) secretMissed++; // 已开启却读不到明文
                    const text = JSON.stringify({ kind: 'st-connection-profile', v: 1, savedAt: new Date().toISOString(), profile: p, secret });
                    const cloud = await Gitee.getText(path);
                    if (cloud) {
                        let sameProfile = false, cloudHasSecret = false;
                        try { const cj = JSON.parse(cloud.content); cloudHasSecret = !!(cj && cj.secret && cj.secret.value); sameProfile = !!(cj && cj.profile && jsonStableString(cj.profile) === jsonStableString(p)); } catch { }
                        if (sameProfile && (cloudHasSecret || !secret)) { skipped.push(name); settings.lastCloudSha[path] = cloud.sha; return; } // profile一致且密钥不缺 → 跳过
                        // profile一致但云端缺密钥、本次读得到 → 补传(清洗式重传); 或首传/内容有差 → 正常覆盖
                        const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[path] : undefined;
                        if (!sameProfile && rememberSha && rememberSha !== cloud.sha) { fail.push(name); failReasons.push({ name, reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' }); return; }
                        settings.lastCloudSha[path] = (await Gitee.putText(path, text, cloud.sha, `sync api profile ${name}`)) || settings.lastCloudSha[path];
                    } else {
                        settings.lastCloudSha[path] = (await Gitee.putText(path, text, undefined, `sync api profile ${name}`)) || settings.lastCloudSha[path];
                    }
                    _apiCloudEvict(__safeName(name));
                    delete __dirEntryCache[API_CLOUD_DIR]; // 目录缓存失效: 云端视图立刻能看到新文件
                    ok.push(name);
                } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
            };

            const canBatch = Boolean(
                typeof Gitee.isBatchCommitEnabled === 'function'
                && Gitee.isBatchCommitEnabled()
                && typeof Gitee.captureBatchBase === 'function'
                && typeof Gitee.commitBatch === 'function'
            );
            if (canBatch) {
                const preparedItems = [];
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    try {
                        const p = _apiProfileByName(name);
                        if (!p) { fail.push(name); failReasons.push({ name, reason: '本地无该配置' }); continue; }
                        const path = `${API_CLOUD_DIR}/${__safeName(name)}.json`;
                        const localSecret = await _apiSecretOf(p);
                        const draftText = JSON.stringify({ kind: 'st-connection-profile', v: 1, savedAt: new Date().toISOString(), profile: p, secret: localSecret });
                        preparedItems.push({ name, label: name, path, profile: p, localSecret, text: draftText });
                    } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
                }
                if (preparedItems.length) {
                    const canViewSecret = await __secretCanView().catch(() => null) === true;
                    await runBoundedGitHubBatchUpload({
                        transport: Gitee,
                        items: preparedItems,
                        batchMessage: (batch) => `sync ${batch.length} api profile(s)`,
                        onProgress: (done, total, label) => showBusy(done, total, `上传Api配置 ${label}`, label),
                        checkItemAtBase: async (item, base, meta) => {
                            let secret = item.localSecret;
                            let cloud = null;
                            if (meta.exists) {
                                cloud = await Gitee.readTextAtBase(base, item.path, meta);
                            }
                            if (!secret && item.profile['secret-id'] && cloud && cloud.content) {
                                try {
                                    const cj = JSON.parse(cloud.content);
                                    if (cj && cj.secret && cj.secret.value) secret = cj.secret;
                                } catch { }
                            }
                            if (!secret && item.profile['secret-id'] && canViewSecret) secretMissed++;
                            const finalText = JSON.stringify({ kind: 'st-connection-profile', v: 1, savedAt: new Date().toISOString(), profile: item.profile, secret });
                            if (cloud) {
                                let sameProfile = false, cloudHasSecret = false;
                                try {
                                    const cj = JSON.parse(cloud.content);
                                    cloudHasSecret = !!(cj && cj.secret && cj.secret.value);
                                    sameProfile = !!(cj && cj.profile && jsonStableString(cj.profile) === jsonStableString(item.profile));
                                } catch { }
                                if (sameProfile && (cloudHasSecret || !secret)) {
                                    return { action: 'skip', cloudSha: cloud.sha };
                                }
                                const rememberSha = settings.lastCloudSha ? settings.lastCloudSha[item.path] : undefined;
                                if (!sameProfile && rememberSha && String(rememberSha).toLowerCase() !== String(cloud.sha || '').toLowerCase()) {
                                    return { action: 'fail', reason: '云端已被另一端修改，已跳过覆盖（可先导入选中）' };
                                }
                                return { action: 'upload', text: finalText, expectedSha: cloud.sha };
                            }
                            return { action: 'upload', text: finalText, expectedSha: null };
                        },
                        onItemCommitted: (item, sha) => {
                            if (typeof sha === 'string' && sha) settings.lastCloudSha[item.path] = sha;
                            _apiCloudEvict(__safeName(item.name));
                            delete __dirEntryCache[API_CLOUD_DIR];
                            ok.push(item.name);
                        },
                        onItemSkipped: (item, cloudSha) => {
                            if (cloudSha) settings.lastCloudSha[item.path] = cloudSha;
                            skipped.push(item.name);
                        },
                        onItemFailed: (item, reason) => {
                            fail.push(item.name);
                            failReasons.push({ name: item.name, reason });
                        },
                        onItemFallbackSingle: async (item) => {
                            await pushOneApiSingle(item.name);
                        },
                    });
                }
            } else {
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    showBusy(i + 1, names.length, `上传Api配置 ${name}`, name);
                    await pushOneApiSingle(name);
                }
            }
            hideBusy();
            saveSettingsDebounced();
            csSumToast(`上传Api配置：成功 ${ok.length} / 共 ${names.length}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${csShortList(failReasons.map((x) => `${x.name}:${x.reason}`))}）` : ''}${noKeyCount ? ` ｜ ⚠ 其中 ${noKeyCount} 条的密钥没随行（酒馆未开启 allowKeysExposure）` : ''}`, fail.length, 'info');
            if (noKeyCount) toastr.warning('密钥没随行：' + __apiKeyHelpText().replace(/<[^>]+>/g, ''));
            if (secretMissed) toastr.warning('⚠ 有 ' + secretMissed + ' 条配置虽然已开启「显示密钥」，但没读到密钥明文（可能这条配置没有绑定密钥，或密钥在酒馆里是掩码状态）——导入端会需要手动选一次 key。');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons, noKeyCount };
        } finally { __csReleaseBusy(__lockTok); }
    }
    async function importSelectedApiProfiles(names) {
        const updatedInPlace = []; // 0.13.14：按 id 命中、直接更新的条目（结果里如实标注）
        if (!Array.isArray(names) || !names.length) { toastr.warning('未选择要导入的Api配置'); return null; }
        const __lockTok = __csTryBusy('op_8725');
        if (!__lockTok) { toastr.warning('已有同步在进行中'); return null; }
        try {
            const ok = [], skipped = [], skippedManual = [], fail = []; const failReasons = [];
            const batchMode = { applyAll: false, decision: null };
            showBusy(0, names.length, '导入Api配置');
            for (let i = 0; i < names.length; i++) {
                const name = names[i];
                showBusy(i + 1, names.length, `导入Api配置 ${name}`, name);
                try {
                    const c = await Gitee.getText(`${API_CLOUD_DIR}/${__safeName(name)}.json`);
                    if (!c) { fail.push(name); failReasons.push({ name, reason: '云端无该配置' }); continue; }
                    const parsed = JSON.parse(c.content);
                    const profile = parsed && parsed.profile;
                    if (!profile || typeof profile !== 'object') { fail.push(name); failReasons.push({ name, reason: '云端文件损坏(缺profile)' }); continue; }
                    // 密钥先行: 本机已有同key+label+value的条目→复用其id(重复导入不堆积); 没有→原label写入→新id回填profile
                    // (应用时id直配; 即使id失配, 客户端 secret-id 命令还有 label=== 兜底匹配)
                    let secretNote = '';
                    if (parsed.secret && parsed.secret.key && parsed.secret.value) {
                        let newId = null;
                        try {
                            await __secretReadState();
                            const skey = parsed.secret.key, sval = parsed.secret.value, slab = parsed.secret.label || name;
                            const sarr = __secretStateNow()[skey];
                            if (Array.isArray(sarr)) {
                                const dup = sarr.find((x) => x && x.label === slab && x.value === sval);
                                if (dup) newId = dup.id; // 密钥值逐字一致(明文态才可比) → 复用
                            }
                        } catch { }
                        let secretWriteErr = '';
                        if (!newId) {
                            try {
                                newId = await __secretWrite(parsed.secret.key, parsed.secret.value, parsed.secret.label || name);
                            } catch (se) {
                                secretWriteErr = String((se && se.message) || se || 'writeSecret 异常');
                                recordDiag('api.secretWrite', '写入 API 密钥失败', se);
                            }
                        }
                        if (newId) {
                            profile['secret-id'] = newId;
                        } else {
                            // Phase 4 P0 修复：云端携带密钥但本机写入失败时，绝不静默导入损坏/缺密钥配置并误报成功！
                            const reason = '密钥写入失败（已中止导入以保护原配置）：' + (secretWriteErr || '宿主 writeSecret 未返回有效密钥 ID');
                            fail.push(name);
                            failReasons.push({ name, reason });
                            continue;
                        }
                    } else if (profile && profile['secret-id']) {
                        // 0.13.3: 云端这份没带密钥明文（上传端未开启 allowKeysExposure）→ 说清楚怎么办，别让用户以为导入坏了
                        secretNote = '云端这份没有随行密钥（需在上传端把 config.yaml 的 allowKeysExposure 设为 true 并重启酒馆后重新上传）；本次导入后请手动选一次 key';
                    }
                    if (!extension_settings.connectionManager || typeof extension_settings.connectionManager !== 'object') extension_settings.connectionManager = {};
                    if (!Array.isArray(extension_settings.connectionManager.profiles)) extension_settings.connectionManager.profiles = [];
                    const arr = extension_settings.connectionManager.profiles;
                    const keyName = profile.name || name;
                    let idx = profile.id ? arr.findIndex((x) => x && x.id === profile.id) : -1;
                    // 0.13.14：**按 id 命中** = 同一条配置（profile.id 跨端稳定）→ 云端更新过就直接更新
                    //   原来这种情况也会弹"同名覆盖/另存"，用户实报"明明上传时是新的，导入时却问同名"
                    const matchedById = idx >= 0 && !!profile.id && !!(arr[idx] && arr[idx].id === profile.id);
                    if (idx < 0) idx = arr.findIndex((x) => x && x.name === keyName);
                    let savedAs = keyName;
                    if (idx >= 0) {
                        if (jsonStableString(arr[idx]) === jsonStableString(profile)) { skipped.push(name); if (secretNote) failReasons.push({ name, reason: secretNote }); continue; }
                        if (matchedById) {
                            // 同一条：直接更新（不打扰）；结果里如实说明是"更新"而不是新增
                            arr[idx] = profile;
                            updatedInPlace.push(keyName);
                        } else {
                        const decision = await resolveCfgImportConflict('Api配置', keyName, batchMode);
                        if (decision === 'cancel') { skippedManual.push(name); continue; }
                        if (decision === 'copy') {
                            savedAs = uniqueCfgName(keyName, (n2) => arr.some((x) => x && x.name === n2));
                            profile.name = savedAs;
                            profile.id = _apiNewId();
                            arr.push(profile);
                        } else arr[idx] = profile;
                        }
                    } else arr.push(profile);
                    ok.push(savedAs === keyName ? (matchedById ? `${keyName}(同一条·已更新)` : keyName) : `${keyName}→另存「${savedAs}」`);
                    if (secretNote) failReasons.push({ name: savedAs, reason: secretNote });
                } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
            }
            saveSettingsDebounced(); // 官方保存路径: 页面活设置 + 正确版本号(ST/TT 通用)
            window.__apiRefreshOfficialList(); // 0.12.4: 官方连接配置下拉即时可见(不等刷新)
            // 0.13.14：若"当前选中的那条"就在本次导入里 → 触发一次官方"切换配置"流程
            //   （#connection_profiles 的 change 处理器会调 applyConnectionProfile + 发 CONNECTION_PROFILE_LOADED）
            //   不这么做：界面上的模型名/自定义端点仍是应用旧值 → 用户实报"要切到别的再切回来才变"
            try {
                const cmB = extension_settings.connectionManager || {};
                const selId = cmB.selectedProfile;
                const hitB = Array.isArray(cmB.profiles) ? cmB.profiles.find((p) => p && p.id === selId) : null;
                const selEl = document.getElementById('connection_profiles');
                if (hitB && selEl && names.some((n2) => String(n2) === String(hitB.name))) {
                    selEl.value = hitB.id;
                    selEl.dispatchEvent(new Event('change', { bubbles: true }));
                    console.log('[chat-sync] 已让酒馆重新应用当前连接配置:', hitB.name);
                }
            } catch (e) { console.warn('[chat-sync] 重新应用当前连接配置失败(忽略)', e); }
            hideBusy();
            csSumToast(`导入Api配置：成功 ${ok.length} / 共 ${names.length}${updatedInPlace.length ? `（其中 ${updatedInPlace.length} 条是同一条配置·已按云端更新）` : ''}${skipped.length ? `，已最新跳过 ${skipped.length}` : ''}${skippedManual.length ? `，手动跳过 ${skippedManual.length}（${csShortList(skippedManual)}）` : ''}${fail.length ? `，失败 ${fail.length}` : ''}${failReasons.length ? `（${csShortList(failReasons.map((x) => `${x.name}:${x.reason}`))}）` : ''}`, fail.length, 'info');
            return { ok: ok.length, fail: fail.length, skipped: skipped.length, failReasons };
        } finally { __csReleaseBusy(__lockTok); }
    }
    async function deleteSelectedApiProfiles(names, mode) {
        mode = mode || 'local';
        if (!Array.isArray(names) || !names.length) return null;
        const ok = [], fail = []; const failReasons = [];
        for (const name of names) {
            try {
                if (mode === 'cloud') {
                    const path = `${API_CLOUD_DIR}/${__safeName(name)}.json`;
                    const c = await Gitee.getText(path);
                    if (!c) { fail.push(name); failReasons.push({ name, reason: '云端无该配置' }); continue; }
                    await Gitee.deleteFile(path, c.sha, `delete api profile ${name}`);
                    _apiCloudEvict(__safeName(name));
                    delete __dirEntryCache[API_CLOUD_DIR];
                } else {
                    const arr = _apiProfilesArr();
                    const idx = arr.findIndex((p) => p && (p.name === name || __safeName(p.name || '') === __safeName(name)));
                    if (idx < 0) { fail.push(name); failReasons.push({ name, reason: '本地无该配置' }); continue; }
                    arr.splice(idx, 1);
                    saveSettingsDebounced();
                    // 落盘验证(同正则分项: 防抖保存后回读确认, 防静默失败)
                    let verified = false;
                    for (let t = 0; t < 5 && !verified; t++) {
                        await new Promise((r2) => setTimeout(r2, 800));
                        try {
                            const d2 = await fetchSettingsJson(true);
                            const o2 = typeof d2.settings === 'string' ? JSON.parse(d2.settings) : d2.settings;
                            const arr2 = (o2 && o2.extension_settings && o2.extension_settings.connectionManager && o2.extension_settings.connectionManager.profiles) || [];
                            verified = !arr2.some((p2) => p2 && (p2.name === name || __safeName(p2.name || '') === __safeName(name)));
                        } catch { }
                    }
                    if (!verified) { fail.push(name); failReasons.push({ name, reason: '删除未生效（落盘验证失败，请重试或到酒馆连接配置界面删除）' }); continue; }
                }
                window.__apiRefreshOfficialList(); // 0.12.4: 官方下拉同步(本地删除后即时少一条)
                ok.push(name);
            } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || String(e) }); }
        }
        return { ok: ok.length, fail: fail.length, failReasons };
    }
    // 0.12.4: 官方 connection-manager 的 <select id="connection_profiles"> 只在它自己动作时重绘(不监听外部事件)——
    // 我们直接改活数组它不知道, 导致"导入成功后官方列表要刷新才见"。这里从活数组原位重建下拉框(纯DOM, 各版本安全)
    window.__apiRefreshOfficialList = function () {
        if (!document || typeof document.getElementById !== 'function') return; // 沙箱/无DOM环境安全(null/undefined时静默跳过)
        const sel = document.getElementById('connection_profiles');
        if (!sel) return;
        const cur = sel.value;
        const noneLabel = sel.options && sel.options[0] ? sel.options[0].textContent : 'select none';
        const arr = _apiProfilesArr();
        sel.innerHTML = '';
        const none = document.createElement('option');
        none.value = '';
        none.textContent = noneLabel;
        none.selected = !cur;
        sel.appendChild(none);
        [...arr].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))).forEach((pr) => {
            const o = document.createElement('option');
            o.value = pr.id;
            o.textContent = pr.name;
            o.selected = cur === pr.id;
            sel.appendChild(o);
        });
    };
    async function _apiDiffMap() {
        const out = new Map();
        const entries = await __cachedListEntries(API_CLOUD_DIR).catch(() => []);
        const localArr = _apiProfilesArr();
        for (const e of entries) {
            if (e.type !== 'file' || !e.name.endsWith('.json')) continue;
            const key = e.name.replace(/\.json$/, '');
            const j = await _apiCloudJson(key).catch(() => null);
            const cp = j && j.profile;
            if (!cp) continue;
            const nm = cp.name || key; // 行值=云端profile原始名(与 listCloud 返回一致)
            const p = localArr.find((x) => x && x.name === nm) || localArr.find((x) => x && __safeName(x.name || '') === key);
            if (!p) continue; // 仅云端: 存在性徽章已表达
            const path = `${API_CLOUD_DIR}/${key}.json`;
            const same = jsonStableString(cp) === jsonStableString(p);
            if (same) out.set(nm, 'same');
            else {
                const mem = settings.lastCloudSha && settings.lastCloudSha[path];
                out.set(nm, (mem && mem !== e.sha) ? 'cloud' : 'local');
            }
            settings.lastCloudSha = settings.lastCloudSha || {};
            settings.lastCloudSha[path] = e.sha;
        }
        return out;
    }

        const cfgDrivers = {
    ext: {
                label: '拓展',
                async listLocal() { return __discoverExts(); },
                async listCloud() {
                    const mc = await Gitee.getText(EXT_MANIFEST_PATH);
                    if (!mc) return [];
                    const man = JSON.parse(mc.content);
                    // 云端广播的显示名(本地未装也能显示好名字); 本地已采集的覆盖, 以最新为准
                    window.__extDisplayBy = window.__extDisplayBy || {};
                    // 云端记录的开关状态(供云端视图只读展示; enabled 缺省=未知→不显示状态)
                    window.__extManCache = {};
                    for (const k of Object.keys(man)) {
                        const en = man[k] && man[k].enabled;
                        window.__extManCache[k] = (en === undefined || en === null) ? null : !!en;
                        if (man[k] && man[k].dn) window.__extDisplayBy[k] = String(man[k].dn);
                    }
                    return Object.keys(man).sort();
                },
                displayOf(n) { // 仅显示层换名, 同步键/徽章/指纹全部仍用本名
                    const sname = String(n).split('/').pop().split('|').pop();
                    return (window.__extDisplayBy && window.__extDisplayBy[sname]) || n;
                },
                statusOf(n, mode) { // 本地=真实开关; 云端=manifest记录(enabled未知→null不显示)
                    const sname = String(n).split('/').pop().split('|').pop();
                    if (mode === 'cloud') {
                        const en = window.__extManCache ? window.__extManCache[sname] : null;
                        return en === null ? null : { on: !!en };
                    }
                    return { on: __extEnabled(n) };
                },
                async toggleStatus(n) {
                    await __extSetEnabled(n, !__extEnabled(n));
                },
                async push(items) {
                    const ok = [], fail = [];
                    const __cfgState = {};   // ★0.13.38（§21.1-11）：每条拓展的配置写盘结果（true=本次写成功 / false=失败 / 'nokey'=本机没这条设置）
                    const __cfgHad = {};     // 写失败时云端原本有没有旧那份（有 ⇒ 旧配置仍在，config 仍算 true）

                    let __i = 0; const __n = items.length; for (const full of items) { __i++; showBusy(__i, __n, '上传拓展 ' + String(full).split('/').pop() + '…', String(full).split('/').pop());
                        const sname = String(full).split('/').pop();
                        const skey = __extSettingsKey(sname);
                        try {
                            if (skey && typeof extension_settings[skey] === 'object') {
                                const safe = __extSafeConfig(extension_settings[skey]);
                                const __prev = await Gitee.getText(`${EXT_CONFIGS_DIR}/${sname}.json`).catch(() => null);
                                __cfgHad[sname] = !!(__prev && __prev.sha);
                                await Gitee.putText(`${EXT_CONFIGS_DIR}/${sname}.json`, JSON.stringify(safe), __prev?.sha, `ext config ${sname}`);
                                __cfgState[sname] = true;
                            } else { __cfgState[sname] = 'nokey'; }
                            ok.push(sname + (skey ? '' : '(无设置配置)'));
                        } catch (e) { fail.push(sname + ':' + (e.message || e)); __cfgState[sname] = false; }

                    }
                    // Phase 4 P0 修复：单次严格读取 + CAS 回写，网络抖动或清单损坏绝不退化成 {} 清空其它拓展！
                    const { man, sha: manSha } = await __readExtManifestStrict();
                    for (const full of items) {
                        const sname = String(full).split('/').pop();
                        // 防止后台 __extMetaFillAsync 尚未扫完就点「上传选中」导致 Git 插件 url 被写成空串
                        if (!(window.__extMeta && window.__extMeta[full] && window.__extMeta[full].url)) {
                            try { await __extFetchMetaOne(full); } catch { }
                        }
                        const meta = (window.__extMeta && window.__extMeta[full]) || {};
                        const prev = (man[sname] && typeof man[sname] === 'object') ? man[sname] : {};
                        const __cs2 = __cfgState[sname];
                        const __cfgFlag = (__cs2 === true) ? true : ((__cs2 === 'nokey') ? false : (__cs2 === false ? (__cfgHad[sname] === true) : !!__extSettingsKey(sname)));
                        // 本机若为手动解压安装（无 Git URL），保留云端原有 url/branch/commit，不反向清空另一台设备已记录的仓库来源
                        man[sname] = {
                            url: meta.url || prev.url || '',
                            branch: meta.url ? (meta.branch || '') : (meta.branch || prev.branch || ''),
                            commit: meta.url ? (meta.commit || '') : (meta.commit || prev.commit || ''),
                            config: __cfgFlag,
                            dn: (window.__extDisplayBy && window.__extDisplayBy[sname]) || prev.dn || sname,
                            enabled: __extEnabled(full),
                            type: (window.__extType && window.__extType[full]) || prev.type || 'local',
                        };
                    }
                    try {
                        await Gitee.putText(EXT_MANIFEST_PATH, JSON.stringify(man, null, 2), manSha, 'ext manifest');
                    } catch (e) {
                        recordDiag('ext.manifestWrite', '写入拓展清单失败', e);
                        throw new Error('拓展清单写不上去（云端 manifest 这一步失败）：' + String((e && e.message) || e) + ' · 多半是云端临时故障 / 限流 / 网络被掐 ⇒ 等几秒再点一次；反复失败就在「连接」里自查（开/关代理、换网络）。配置本身可能已经传上去，只差这份清单。');
                    }
    // url 缺失时附加原因(上传诊断: 让源头一眼看到为什么没记录到仓库地址)
                    const urlNotes = {};
                    for (const full of items) {
                        const meta = (window.__extMeta && window.__extMeta[full]) || {};
                        if (!meta.url) urlNotes[String(full).split('/').pop()] = meta.err || '本机未记录仓库URL';
                    }
                    return { ok: ok.length, fail: fail.length, failReasons: fail, urlNotes };
                },
                async pull(items) {
                    const ok = [], fail = [], failReasons = [];
                    const { man } = await __readExtManifestStrict();
                    let __i2 = 0; const __n2 = items.length; for (const full of items) { __i2++; showBusy(__i2, __n2, '导入拓展 ' + String(full).split('/').pop() + '…', String(full).split('/').pop());
                        const sname = String(full).split('/').pop();
                        try {
                            const entry = man[sname] || {};
                            let installed = false;
                            try {
                                const d = await (await fetch('/api/extensions/discover', { cache: 'no-store' })).json();
                                installed = (Array.isArray(d) ? d : []).some((x) => String(x.name).includes(sname));
                            } catch { }
                            // 本机未装: 先试官方 git 重装(url 失效/删库时兜底安全包)
                            if (!installed) {
                                let rr = null;
                                if (entry.url) {
                                    rr = await fetch('/api/extensions/install', {
                                        method: 'POST', headers: getRequestHeaders(),
                                        body: JSON.stringify({ url: entry.url, global: entry.type !== 'local', branch: entry.branch || '' }), // 按云端记录的安装类型装回(全局→全局/用户→用户, 不造成双份)
                                    });
                                }
                                if (!entry.url || !rr.ok) {
                                    const bundle = await __extBundleLoad(sname);
                                    if (bundle && bundle.files) {
                                        await __exportBundleZip(bundle, sname);
                                        fail.push(sname);
                                        failReasons.push({ name: sname, reason: (entry.url ? '重装失败HTTP' + rr.status : '云端无来源URL') + '，已导出安全包zip(解压到 data/extensions/third-party/' + sname + ' 后「刷新本地」再导入)' });
                                    } else {
                                        // 0.12.106 诊断增强: 附完整错误(不截断到60) + 云端记录的url + 可能原因, 便于用户自查(网络/私仓/需梯子/地址失效)
                                        let errTxt = '';
                                        try { errTxt = String(await rr.text()).slice(0, 240); } catch { }
                                        const hint = /IO error|Could not resolve|timed? ?out|ENOTFOUND|getaddrinfo/i.test(errTxt)
                                            ? '（多为网络无法访问该仓库：GitHub 需梯子 / 仓库私有或已删 / 地址失效，可先浏览器打开该地址确认）'
                                            : '';
                                        fail.push(sname);
                                        failReasons.push({
                                            name: sname,
                                            reason: entry.url
                                                ? `重装失败 HTTP ${rr.status} ${errTxt}${hint}｜来源: ${entry.url}`
                                                : '手动安装的插件（无 Git 仓库链接），酒馆无法自动远程下载；请先手动安装该插件本体，再点「导入选中」恢复配置',
                                        });
                                    }
                                    continue;
                                }
                            }
                            // 写回配置(如云端有)
                            // ★0.13.38（§21.1-11）：清单说"这份有配置"（或读取本身失败）而云端文件缺失/读不到时，
                            //   以前是静默跳过 + 仍计 ok ⇒ 用户以为导入成功、其实配置没回来。现在计 fail + 点名。
                            let cfg = null, cfgErr = '';
                            try { cfg = await Gitee.getText(`${EXT_CONFIGS_DIR}/${sname}.json`); } catch (e) { cfgErr = String((e && e.message) || e); }
                            if (cfg && cfg.content && sname !== 'st_chat_sync') {
                                const safe = JSON.parse(cfg.content);
                                const skey = __extSettingsKey(sname) || sname;
                                extension_settings[skey] = safe;
                                saveSettingsDebounced();
                            } else if (sname !== 'st_chat_sync' && (cfgErr || (entry && entry.config === true))) {
                                fail.push(sname);
                                failReasons.push({ name: sname, reason: cfgErr ? ('配置文件读取失败：' + cfgErr) : '云端清单说这份有配置，但云端的配置文件缺失（上传那一端当时没写成功）⇒ 回原设备把这一个重传一次' });
                                continue;
                            }
                            // 以云端记录恢复开关状态(导入不自动启用/禁用; 未知则不干预)
                            if (entry.enabled !== undefined) await __extSetEnabled(full, !!entry.enabled);
                            ok.push(sname);
                        } catch (e) { fail.push(sname); failReasons.push({ name: sname, reason: (e && e.message) || e }); }
                    }
                    if (ok.length) csSumToast(`导入拓展配置：成功 ${ok.length}${fail.length ? `（失败 ${fail.length}: ${csShortList(failReasons.map(x => x.name + ':' + x.reason))}）` : ''}`, fail.length, 'info');
                    else if (fail.length) toastr.error(`导入拓展失败：${fail.length} 条（${csShortList(failReasons.map(x => x.name + ':' + x.reason))}）`);
                    return { ok: ok.length, fail: fail.length, failReasons };
                },
                async del(items, mode) {
                    const ok = [], fail = [];
                    if (mode === 'local') {
                        for (const full of items) {
                            const sname = String(full).split('/').pop();
                            try {
                                const t = (window.__extType && window.__extType[full]) || 'local';
                                const r = await fetch('/api/extensions/delete', {
                                    method: 'POST', headers: getRequestHeaders(),
                                    body: JSON.stringify({ extensionName: sname, global: t === 'global' }),
                                });
                                if (!r.ok) { fail.push(sname + ': HTTP ' + r.status + ' ' + (await r.text()).slice(0, 60)); continue; }
                                try { if (window.__extType) delete window.__extType[full]; if (window.__extMeta) delete window.__extMeta[full]; window.__extListAt = 0; } catch { } // 0.12.105 清列表缓存: 删了立即重发现
                                ok.push(sname);
                            } catch (e) { fail.push(sname + ':' + ((e && e.message) || e)); }
                        }
                        // 0.12.111 真卸载: 官方 /api/extensions/delete 只删目录, 扩展的注册/菜单/设置是页面加载期挂的——
                        //   官方自身卸载也是删完 location.reload()(extensions.js:1587)。插件此前只重渲染列表 → 内存里扩展还在,
                        //   看起来"没卸载"。删除成功后延迟整页刷新(带 guard, 多扩展/重复调用只刷一次)。
                        if (ok.length && !window.__csReloadGuard) {
                            window.__csReloadGuard = 1;
                            setTimeout(() => location.reload(), ok.length === items.length ? 900 : 1600);
                        }
                        return { ok: ok.length, fail: fail.length, failReasons: fail.map((x) => ({ name: x, reason: '' })) };
                    }
                    const { man, sha: manSha } = await __readExtManifestStrict();
                    for (const full of items) {
                        const sname = String(full).split('/').pop();
                        try {
                            const cf = await Gitee.getText(`${EXT_CONFIGS_DIR}/${sname}.json`);
                            if (cf && cf.sha) await Gitee.deleteFile(`${EXT_CONFIGS_DIR}/${sname}.json`, cf.sha, 'del ext config');
                            const bf = await Gitee.getText(`${EXT_BUNDLES_DIR}/${sname}.json`);
                            if (bf && bf.sha) await Gitee.deleteFile(`${EXT_BUNDLES_DIR}/${sname}.json`, bf.sha, 'del ext bundle');
                            delete man[sname];
                            ok.push(sname);
                        } catch (e) { fail.push(sname + ':' + (e.message || e)); }
                    }
                    try {
                        await Gitee.putText(EXT_MANIFEST_PATH, JSON.stringify(man, null, 2), manSha, 'ext manifest');
                    } catch (e) {
                        recordDiag('ext.manifestDelWrite', '删除拓展后更新清单失败', e);
                        throw new Error('拓展清单写不上去（云端 manifest 这一步失败）：' + String((e && e.message) || e) + ' · 多半是云端临时故障 / 限流 / 网络被掐 ⇒ 等几秒再点一次；反复失败就在「连接」里自查（开/关代理、换网络）。');
                    }
                    return { ok: ok.length, fail: fail.length, failReasons: fail };
                },
                async diffMap() {
                    const local = await __discoverExts();
                    const map = new Map(local.map((f) => [String(f).split('/').pop(), extension_settings[String(f).split('/').pop()]]));
                    const out = new Map();
                    const man = (await Gitee.getText(EXT_MANIFEST_PATH).catch(() => null));
                    let cloudSet = new Set();
                    if (man && man.content) cloudSet = new Set(Object.keys(JSON.parse(man.content)));
                    for (const key of cloudSet) {
                        if (!map.has(key)) continue; // 仅云端→存在性徽章即可
                        const skey = __extSettingsKey(key) || key;
                        let localTxt;
                        try { localTxt = JSON.stringify(__extSafeConfig(extension_settings[skey])); } catch { localTxt = null; }
                        if (localTxt === null) continue;
                        const c = await Gitee.getText(`${EXT_CONFIGS_DIR}/${key}.json`).catch(() => null);
                        if (!c) continue;
                        const lb = await gitBlobSha(new TextEncoder().encode(localTxt));
                        const p = `${EXT_CONFIGS_DIR}/${key}.json`;
                        const mem = settings.lastCloudSha && settings.lastCloudSha[p];
                        out.set(key, (lb === c.sha) ? 'same' : ((mem && c.sha !== mem) ? 'cloud' : 'local'));
                        settings.lastCloudSha[p] = c.sha;
                    }
                    return out;
                },
            },
            thp: {
                label: '酒馆助手',
                async listLocal() { return __thTree().map((n) => (n.type === 'folder' ? '[文件夹]' : '[脚本]') + n.name); },
                async listCloud() {
                    const arr = await Gitee.listEntries(TH_SCRIPTS_DIR);
                    return arr.filter((e) => e.type === 'file' && e.name.endsWith('.json')).map((e) => e.name.replace(/\.json$/, ''));
                },
                statusOf(it, mode) { // 本地脚本开/关 = 树节点 enabled; 云端无状态记录→null不显示
                    if (mode === 'cloud') return null;
                    const type = it.startsWith('[文件夹]') ? 'folder' : 'script';
                    const name = it.replace(/^\[(脚本|文件夹)\]/, '');
                    const node = __thFindNode(name, type);
                    return node ? { on: !!node.enabled } : null;
                },
                async toggleStatus(it) {
                    const type = it.startsWith('[文件夹]') ? 'folder' : 'script';
                    const name = it.replace(/^\[(脚本|文件夹)\]/, '');
                    const node = __thFindNode(name, type);
                    if (!node) return;
                    node.enabled = !node.enabled;
                    await __thWriteTree(__thGetTreeRaw());
                },
                async push(items) {
                    {   // 0.13.22：同上——没有酒馆助手就没有本机脚本树
                        const __p = await __thPresence();
                        if (!__p.ok && __p.why === 'missing') {
                            try { toastr.error('没检测到「酒馆助手」→ 本机没有脚本树可上传；先到「拓展插件」分页装好它并启用', null, { timeOut: 12000 }); } catch { }
                            return { ok: 0, fail: items.length, failReasons: items.map((n) => ({ name: n, reason: '未安装酒馆助手' })) };
                        }
                    }
                    const ok = [], fail = [];
                    let __t = 0; const __tn = items.length; for (const it of items) { __t++; showBusy(__t, __tn, '上传脚本 ' + it.replace(/[^\w一-龥-]/g, '') + '…', it.replace(/^\[(脚本|文件夹)\]/, ''));
                        // 行值格式: [类型]名字
                        const type = it.startsWith('[文件夹]') ? 'folder' : 'script';
                        const name = it.replace(/^\[(脚本|文件夹)\]/, '');
                        try {
                            const node = __thFindNode(name, type);
                            if (!node) { fail.push(name + ': 本地无此脚本/文件夹'); continue; }
                            const fname = __safeName(name) + '.json';
                            const txt = JSON.stringify(node, null, 2);
                            const path3 = `${TH_SCRIPTS_DIR}/${fname}`;
                            const prev = await Gitee.getText(path3);
                            // 0.12.104 补记 lastCloudSha(此前缺失 → diffMap 无方向参照, 云端被别端改过也判不出"云端新")
                            settings.lastCloudSha = settings.lastCloudSha || {};
                            settings.lastCloudSha[path3] = (await Gitee.putText(path3, txt, prev && prev.sha ? prev.sha : undefined, `th script ${fname}`)) || (settings.lastCloudSha[path3]);
                            ok.push((type === 'folder' ? '📁' : '📜') + name);
                        } catch (e) { fail.push(name + ':' + ((e && e.message) || e)); }
                    }
                    if (fail.length) toastr.error('酒馆助手上传失败 ' + fail.length + ' 条：' + csShortList(fail.slice(0, 5)) + (fail.length > 5 ? '…' : ''));
                    return { ok: ok.length, fail: fail.length, failReasons: fail };
                },
                async pull(items) {
                    {   // 0.13.22：先查"酒馆助手装没装"
                        const __p = await __thPresence();
                        if (!__p.ok) {
                            const msg = __p.why === 'missing'
                                ? '没检测到「酒馆助手」→ 先到本卡片的「拓展插件」分页装上「JS-Slash-Runner（酒馆助手）」并启用，再回来导入脚本'
                                : '「酒馆助手」装了但这会儿没跑起来（可能被禁用 / 需刷新酒馆页面）→ 到「拓展插件」分页确认它启用着；脚本会先写进去，启用后再用';
                            try { toastr.error(msg, null, { timeOut: 12000 }); } catch { }
                            if (__p.why === 'missing') return { ok: 0, fail: items.length, failReasons: items.map((n) => ({ name: n, reason: '未安装酒馆助手' })) };
                        }
                    }
                    const ok = [], fail = [], failReasons = [];
                    const renamedList = [];
                    let disabledImported = 0;
                    window.__thWriteFellBack = false;
                    const replaceMode = !!settings.thReplace;
                    let __t2 = 0; const __tn2 = items.length; for (const it of items) { __t2++; showBusy(__t2, __tn2, '导入脚本 ' + it.replace(/[^\w一-龥-]/g, '') + '…', it.replace(/^\[(脚本|文件夹)\]/, ''));
                        const type = it.startsWith('[文件夹]') ? 'folder' : 'script';
                        const name = it.replace(/^\[(脚本|文件夹)\]/, '');
                        let renamed = false;
                        try {
                            const fname = __safeName(name) + '.json';
                            const c = await Gitee.getText(`${TH_SCRIPTS_DIR}/${fname}`);
                            if (!c) { fail.push(name); failReasons.push({ name, reason: '云端无该插件文件' }); continue; }
                            const node = JSON.parse(c.content);
                            // 保留云端脚本原开关状态(用户要求: 导入不改变"它本身的状态"), id 尽量保留(冲突才换新)
                            node.enabled = !!node.enabled;
                            if (!node.enabled) disabledImported++;
                            if (node.type === 'folder' && Array.isArray(node.scripts)) node.scripts.forEach((s) => { s.enabled = !!s.enabled; });
                            const freshId = () => (window.__uuidFix ? window.__uuidFix() : ('k' + Math.random().toString(36).slice(2, 10)));
                            if (!node.id || __thGetTreeRaw().some((t) => t.id === node.id)) node.id = freshId();
                            if (replaceMode) {
                                await __thReplaceNode(node.name, node.type, node);
                            } else {
                                const exists = __thFindNode(node.name, node.type);
                                if (exists) { // 同名并存: 换名并给(folder子项)换新id, 状态仍保留
                                    renamed = true;
                                    node.name = node.name + '(1)';
                                    node.id = freshId();
                                    if (node.type === 'folder' && Array.isArray(node.scripts)) node.scripts.forEach((s) => { s.id = freshId(); });
                                }
                                const root = __thGetTreeRaw(); // 同名已处理: 内存引用 push 后经官方通道写回(saveSettingsDebounced 在其内)
                                root.push(node); // eslint-disable-line no-undef
                                await __thWriteTree(root);
                            }
                            // 还原结束后刷新列表行状态(重渲染由调用侧执行)
                            ok.push(node.name);
                            if (renamed) renamedList.push(`${name} → ${node.name}`);
                        } catch (e) { fail.push(name); failReasons.push({ name, reason: (e && e.message) || e }); }
                    }
                    // 0.13.3：导入成功也给明确结果（原来只在失败时提示 → 用户点了导入"没反应"无从判断）
                    if (ok.length) {
                        const extra = [];
                        if (renamedList.length) extra.push(`${renamedList.length} 条因本机已有同名，另存为「名字(1)」`);
                        if (disabledImported) extra.push(`${disabledImported} 条在云端是<b>关闭</b>状态，导入后仍是关闭（要启用去酒馆助手面板打开）`);
                        toastr.success(`✅ 已导入 ${ok.length} 条到【全局脚本】${replaceMode ? '（覆盖模式）' : ''}${extra.length ? '：' + extra.join('；') : ''}`, '酒馆助手脚本导入', { timeOut: 9000, escapeHtml: false });
                        if (window.__thWriteFellBack) toastr.info('酒馆助手面板可能没自动刷新：请刷新页面（或重开酒馆助手面板）查看导入的脚本。', '提示', { timeOut: 9000 });
                    }
                    if (renamedList.length) console.log('[chat-sync] 酒馆助手导入·同名另存：', renamedList.join('、'));
                    const dg = await __thDiagnose({ ok: ok.length, fail: fail.length, failReasons, renamedList, disabledImported }).catch(() => '');
                    if (dg) console.log(dg);
                    if (fail.length || !ok.length) {
                        // 出问题才弹（成功不打扰）：整段可复制，用户发来即可定位
                        try {
                            const esc = escapeHtml(dg).replace(/\n/g, '<br>');
                            await __csPopupChoice('🩺 酒馆助手导入诊断（可整段复制发给作者）',
                                '<textarea readonly style="width:100%;height:220px;font-family:monospace;font-size:.72em;background:rgba(0,0,0,.25);color:var(--SmartThemeBodyColor,#ddd);border:1px solid var(--SmartThemeBorderColor,#444);border-radius:4px;padding:6px" onclick="this.select()">' + esc + '</textarea>',
                                [{ text: '知道了', result: 1, classes: ['popup-button-ok'] }], 1);
                        } catch { }
                    }
                    return { ok: ok.length, fail: fail.length, failReasons, renamedList, disabledImported, scope: 'global', diag: dg };
                },
                async del(items, mode) {
                    const ok = [], fail = [];
                    for (const it of items) {
                        const type = it.startsWith('[文件夹]') ? 'folder' : 'script';
                        const name = it.replace(/^\[(脚本|文件夹)\]/, '');
                        if (mode === 'cloud') {
                            try {
                                const fname = __safeName(name) + '.json';
                                const c = await Gitee.getText(`${TH_SCRIPTS_DIR}/${fname}`);
                                if (c && c.sha) { await Gitee.deleteFile(`${TH_SCRIPTS_DIR}/${fname}`, c.sha, 'del th script'); ok.push(name); }
                                else { fail.push(name + ': 云端无该文件'); }
                            } catch (e) { fail.push(name + ':' + ((e && e.message) || e)); }
                        } else {
                            await __thRemoveNode(name, type);
                            ok.push(name);
                        }
                    }
                    return { ok: ok.length, fail: fail.length, failReasons: fail };
                },
                async diffMap() {
                    // 0.12.104 语义比较重写: 与 api 分项同思路——读云端 json 内容, jsonStableString(键序无关)比语义,
                    //   不再用字节级 blob sha。根因: TT 每次加载/官方 updateScriptTrees 会重建 node 对象, JSON 键序
                    //   可能漂移(如 {type,name,enabled} vs {name,enabled,type})→ 字节恒不同 → "本地没改却恒本地新"。
                    //   内容一致(键序无关)即判 same; 不同再靠 lastCloudSha 判方向(0.12.104 补 push 记录, 此前缺失→cloud 永不判出)。
                    //   key: 本地行值形态 [脚本/文件夹]名 + 云端文件 key(safeName) 双登记(本地/云端两视图都能查到)。
                    const local = __thTree();
                    const out = new Map();
                    const fkeyOf = (n) => __safeName(n.name);
                    const pOf = (n) => `${TH_SCRIPTS_DIR}/${fkeyOf(n)}.json`;
                    // 并发读云端 json(差异徽章异步, 不阻塞列表; 限 4 防限流)
                    const nodes = local.slice();
                    let i = 0;
                    async function worker() {
                        while (i < nodes.length) {
                            const idx = i++;
                            const n = nodes[idx];
                            try {
                                const c = await Gitee.getText(pOf(n)).catch(() => null);
                                if (!c || !c.content) continue; // 仅本地
                                const cloudNode = JSON.parse(c.content);
                                const same = jsonStableString(cloudNode) === jsonStableString(n.node);
                                const rowKey = (n.type === 'folder' ? '[文件夹]' : '[脚本]') + n.name;
                                const fkey = fkeyOf(n);
                                if (same) { out.set(rowKey, 'same'); out.set(fkey, 'same'); continue; }
                                const mem = settings.lastCloudSha && settings.lastCloudSha[pOf(n)];
                                const v = (mem && c.sha !== mem) ? 'cloud' : 'local';
                                out.set(rowKey, v);
                                out.set(fkey, v);
                            } catch { }
                        }
                    }
                    await Promise.all([worker(), worker(), worker(), worker()]);
                    return out;
                },
            },
            api: {
                label: 'Api配置',
                async listLocal() {
                    const arr = _apiProfilesArr().filter((p) => p && p.name);
                    window.__apiLocalCache = arr;
                    return arr.map((p) => p.name);
                },
                async listCloud() {
                    const entries = await Gitee.listEntries(API_CLOUD_DIR); // 直连不走目录缓存(空目录会被缓存5分钟——上传后立刻切云端视图看不到新文件, 真机踩过)
                    const keys = entries.filter((e) => e.type === 'file' && e.name.endsWith('.json')).map((e) => e.name.replace(/\.json$/, ''));
                    window.__apiCloudCache = {};
                    const out = [];
                    for (const key of keys) {
                        const j = await _apiCloudJson(key).catch(() => null);
                        window.__apiCloudCache[key] = j && j.profile
                            ? Object.assign(_apiProfileSummary(j.profile), { cloudKey: !!(j.secret && j.secret.value) })
                            : null;
                        out.push((j && j.profile && j.profile.name) || key); // 返回原始名(与本地行 whereSets 匹配; 文件名被 safeName 弄过的没关系)
                    }
                    return out;
                },
                rowHtml(n, mode) { return _apiRowHtml(n, mode); },
                async push(items) { return pushSelectedApiProfiles(items); },
                async pull(items) { return importSelectedApiProfiles(items); },
                async del(items, mode) { return deleteSelectedApiProfiles(items, mode); },
                async diffMap() { return _apiDiffMap(); },
            },
            conn: {
                label: '预设',
                async listLocal() { return (await _connPresetLocalNames()); },
                async listCloud() { const d=[]; for (const g of CONN_PRESET_GROUPS) { const arr = await Gitee.listEntries(g.cloudDir); for (const e of arr) if (e.type==='file' && e.name.endsWith('.json') && _connPresetVisible(e.name.replace(/\.json$/,''))) d.push(`${g.apiId}|${e.name.replace(/\.json$/,'')}`); } return d; },
                async push(items) { return pushSelectedConnPresets(items.map(parseCfgItem)); },
                async pull(items) { return importSelectedConnPresets(items.map(parseCfgItem)); },
                async del(items, mode) { return deleteSelectedConnPresets(items.map(parseCfgItem), mode); },
                async diffMap() {
                    const g = CONN_PRESET_GROUPS[0];
                    return __diffMapOf(g.cloudDir, async (key) => {
                        const raw = await _getLocalConnPreset('openai', key);
                        if (!raw) return null;
                        const [preset] = stripPresetSensitiveFields(raw);
                        return JSON.stringify(preset);
                    });
                },
            },
            theme: {
                label: '主题',
                async listLocal() { return (await _themeLocalList()).map(t => t.name); },
                async listCloud() { const arr = await Gitee.listEntries(THEME_CLOUD_DIR); return arr.filter(e => e.type==='file' && e.name.endsWith('.json')).map(e => e.name.replace(/\.json$/,'')); },
                async push(items) { return pushSelectedThemes(items); },
                async pull(items) { return importSelectedThemes(items); },
                async del(items, mode) { return deleteSelectedThemes(items, mode); },
                // 0.12.130 主题行"切"按钮(本地视图): 当前使用中的主题高亮, 点任意主题行按钮即切换过去(官方链路免刷新)。
                statusOf(n, mode) {
                    if (mode === 'cloud') return null; // 云端无"当前使用"概念, 不显示
                    const cur = (power_user && power_user.theme) || '';
                    return { on: String(cur) === String(n) };
                },
                async toggleStatus(n) {
                    const $themesEl = window.jQuery ? jQuery('#themes') : null;
                    if (!$themesEl) throw new Error('主题下拉不可用');
                    if (!$themesEl.find(`option[value="${n}"]`).length) $themesEl.append(new Option(n, n)); // 官方下拉可能没这项, 补上
                    $themesEl.val(n).trigger('change'); // 官方 change 处理器: power_user.theme=n + applyTheme(n) + saveSettings, 免刷新
                },
                async diffMap() {
                    const local = await _themeLocalList();
                    const map = new Map(local.map((t) => [t.name, t.data]));
                    return __diffMapOf(THEME_CLOUD_DIR, async (key) => {
                        const d = map.get(key);
                        return d === undefined ? null : JSON.stringify(d);
                    });
                },
            },
            user: {
                label: '人设',
                async listLocal() {
                    const r = await listUserPersonas();
                    window.__userPersonaCache = r;
                    return r.filter(x => x.where !== 'cloud').map(x => x.file);
                },
                async listCloud() {
                    await Gitee.listEntries('config-sync/user/personas'); // 云端目录不通直接抛给上层红字, 不吞
                    const r = await listUserPersonas();
                    window.__userPersonaCache = r;
                    return r.filter(x => x.where !== 'local').map(x => x.file);
                },
                // 富行渲染: 名字 + 主题色字数 + 预览
                rowHtml(file) {
                    const r = (window.__userPersonaCache || []).find(x => x.file === file) || {};
                    const whereTag = { both: '<b class="cs-cln-where cs-cln-where-both">双端<span class="cs-where-diff" data-where-diff=""></span></b>', local: '<b class="cs-cln-where cs-cln-where-local">仅本地</b>', cloud: '<b class="cs-cln-where cs-cln-where-cloud">仅云端</b>' };
                    const nmRaw = r.name || file;
                    return `${whereTag[r.where] || ''}<span style="flex:0 1 auto;min-width:0;max-width:10em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.85em" title="${escapeHtml(nmRaw)}">${escapeHtml(nmRaw)}</span>
                        <span style="color:var(--SmartThemeQuoteColor,#f0a35e);font-weight:700;font-size:.82em;flex:none">${r.descLen || 0}字</span>
                        <span style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.78em;opacity:.72">${escapeHtml(r.preview || '（无描述）')}</span>`;
                },
                async push(items) { return uploadUserPersonasToCloud(items); },
                async pull(items) { return downloadUserPersonasFromCloud(items); },
                async diffMap() {
                    const dir = 'config-sync/user/personas';
                    const arr = await __cachedListEntries(dir);
                    const shaMap = new Map(arr.filter((e2) => e2.type === 'file' && e2.name.endsWith('.meta.json')).map((e2) => [e2.name.replace(/\.meta\.json$/, ''), e2.sha]));
                    // 本地头像清单(官方接口一次): 仅云端项不参与"谁新"
                    const localAv = new Set();
                    try { const av = await fetch('/api/avatars/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({}) }); localAv.replace = 0; if (av.ok) (await av.json()).forEach((f) => localAv.add(f)); } catch { }
                    const out = new Map();
                    for (const [file, sha] of shaMap) {
                        if (!localAv.has(file)) continue;
                        const nm = (power_user.personas && power_user.personas[file]) || '';
                        const desc = (power_user.persona_descriptions && power_user.persona_descriptions[file] && power_user.persona_descriptions[file].description) || '';
                        const lv = JSON.stringify({ name: nm, description: desc }, null, 2); // 与上传格式一致(缩进2)
                        const lb = await gitBlobSha(new TextEncoder().encode(lv));
                        const p = `${dir}/${file}.meta.json`;
                        // 0.12.114 语义复核(同 __diffMapOf): 云端 meta 若来自别端/旧版键序字段不同, 字节不同但语义一致 → 判 same
                        if (lb !== sha) {
                            // 0.12.116 复核缓存(独立 __recheckCache, 30分钟, 带sha)
                            const __uh = __recheckCache[p];
                            if (__uh && Date.now() - __uh.ts < 1800000 && __uh.sha === sha) {
                                if (__uh.val === 'same') { settings.lastCloudSha = settings.lastCloudSha || {}; settings.lastCloudSha[p] = sha; out.set(file, 'same'); continue; }
                                out.set(file, __uh.val); continue;
                            }
                            try {
                                const mc = await Gitee.getText(p).catch(() => null);
                                if (mc && mc.content) {
                                    let ln = null, cn = null;
                                    try { ln = JSON.parse(lv); cn = JSON.parse(mc.content); } catch { }
                                    if (ln !== null && cn !== null && jsonStableString(ln) === jsonStableString(cn)) {
                                        settings.lastCloudSha = settings.lastCloudSha || {};
                                        settings.lastCloudSha[p] = sha;
                                        __recheckCache[p] = { val: 'same', ts: Date.now(), sha };
                                        out.set(file, 'same');
                                        continue;
                                    }
                                    const __um = settings.lastCloudSha && settings.lastCloudSha[p];
                                    const __uv = (__um && sha !== __um) ? 'cloud' : 'local';
                                    __recheckCache[p] = { val: __uv, ts: Date.now(), sha };
                                    out.set(file, __uv);
                                    continue;
                                }
                            } catch { }
                        }
                        const mem = settings.lastCloudSha && settings.lastCloudSha[p];
                        out.set(file, lb === sha ? 'same' : ((mem && sha !== mem) ? 'cloud' : 'local'));
                    }
                    return out;
                },
                async del(items, mode) {
                    if (mode === 'local') return deleteSelectedUserPersonas(items.map(x => x.value || x));
                    // 云删(0.12.42修: 人设=头像原图 + .meta.json 两个文件, 此前只删了原图, meta 残留=同款删不干净; 顺带清 lastCloudSha)
                    for (const item of items) {
                        const f = item;
                        for (const p of [`config-sync/user/personas/${f}`, `config-sync/user/personas/${f}.meta.json`]) {
                            const c = await Gitee.getText(p);
                            if (c && c.sha) { await Gitee.deleteFile(p, c.sha, `delete persona ${f}`); if (settings.lastCloudSha) delete settings.lastCloudSha[p]; }
                        }
                    }
                },
            },
            regex: {
                label: '全局正则',
                async listLocal() { return (await _regexLocalList()).map(r => r.name); },
                async listCloud() { const arr = await Gitee.listEntries(REGEX_CLOUD_DIR); return arr.filter(e => e.type==='file' && e.name.endsWith('.json')).map(e => e.name.replace(/\.json$/,'')); },
                async push(items) { return pushSelectedRegex(items); },
                async pull(items) { return importSelectedRegex(items); },
                async del(items, mode) { return deleteSelectedRegex(items, mode); },
                async diffMap() {
                    const local = await _regexLocalList();
                    const map = new Map(local.map((r2) => [r2.name, r2.data]));
                    return __diffMapOf(REGEX_CLOUD_DIR, async (key) => {
                        const d = map.get(key);
                        return d === undefined ? null : JSON.stringify(d);
                    });
                },
            },

        };



    // 统一配置分项注册表（标准接口：{ id, label, readLocal, readCloud, fingerprint, applyCloud, uploadLocal, deleteItems }）
    // 覆盖 6 大核心酒馆配置分项（conn / theme / regex / user / api / thp）及拓展插件（ext），底层与 cfgDrivers 完全共用，零重复胶水！
    const CONFIG_ITEM_IDS = ['conn', 'theme', 'regex', 'user', 'api', 'thp', 'ext'];
    const configItemRegistry = {};
    for (const id of CONFIG_ITEM_IDS) {
        const drv = cfgDrivers[id];
        if (!drv) continue;
        configItemRegistry[id] = {
            id,
            label: drv.label,
            readLocal: () => drv.listLocal(),
            readCloud: () => drv.listCloud(),
            fingerprint: () => drv.diffMap(),
            applyCloud: (items) => drv.pull(items),
            uploadLocal: (items) => drv.push(items),
            deleteItems: (items, mode) => drv.del(items, mode),
            driver: drv,
        };
    }
    if (typeof window !== 'undefined') window.__cfgDrivers = cfgDrivers;


    return {
        invalidateSettingsCache: () => { __lastSettingsData = null; },
        fetchSettingsJson,
        _connPresetNamesOf,
        _connPresetLocalNames,
        _getLocalConnPreset,
        pushSelectedConnPresets,
        resolveCfgImportConflict,
        importSelectedConnPresets,
        deleteSelectedConnPresets,
        _themeLocalList,
        pushSelectedThemes,
        deleteSelectedThemes,
        importSelectedThemes,
        _parseSettingsObj,
        _regexLocalList,
        pushSelectedRegex,
        importSelectedRegex,
        deleteSelectedRegex,
        _userPersonaList,
        backupUserToCloud,
        restoreUserFromCloud,
        listUserPersonas,
        uploadUserPersonasToCloud,
        downloadUserPersonasFromCloud,
        deleteSelectedUserPersonas,
        backupConfigToCloud,
        listConfigBackups,
        restoreConfigFromCloud,
        __invalidateCfgAfterOp,
        __evictDirCacheItems,
        __thTree,
        __thGetTreeRaw,
        __thWriteTree,
        __thDiagnose,
        __thPresence,
        __thPresenceHint,
        __thFindNode,
        __discoverExts,
        __extMetaFillAsync,
        __extMetaFillKick,
        __extSettingsKey,
        __extRepo,
        __buildExtBundle,
        __extBundleSave,
        __extBundleLoad,
        __exportBundleZip,
        __extEnabled,
        __extSetEnabled,
        __readExtManifestStrict,
        _apiCloudEvict,
        _apiCloudJson,
        _apiProfilesArr,
        _apiProfileByName,
        _apiProfileSummary,
        _apiRowHtml,
        __apiKeyHelpText,
        pushSelectedApiProfiles,
        importSelectedApiProfiles,
        deleteSelectedApiProfiles,
        _apiDiffMap,
        cfgDrivers,
        configItemRegistry,
        getConfigItemRegistry: () => configItemRegistry,
    };
}
