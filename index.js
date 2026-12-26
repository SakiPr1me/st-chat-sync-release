// st-chat-sync — 酒馆多端同步插件（角色级整包：角色卡 + 绑定世界书 + 聊天记录）
// 手动 + 自动双触发，复用 ST 官方 importCharacterChat/displayPastChats 让聊天进楼层。
// 云端：Gitee Contents API（浏览器直连，CORS 已实测放行）

import { extension_settings, getContext } from '../../../extensions.js';
import { createSelfUpdater } from './self-update.js?b=0.15.4';
import { DIAG_MAX, SyncError, classifyError, recordDiag, getDiagLog, clearDiagLog, formatDiagReport, getNetStats, resetNetStats } from './src/shared/errors.js?b=0.15.4';
import {
    b64Encode, b64Decode, bytesToB64 as __csBytesToB64,
    sha1Bytes, sha1Text, gitBlobSha, jsonStableString,
    safeName as __safeName, stripCardRuntime as __csStripCardRuntime,
    csCfgEncode, csCfgDecode,
} from './src/shared/codec.js?b=0.15.4';
import {
    EXTENSION_NAME as extensionName, PLUGIN_VERSION, DEFAULT_SETTINGS, CONFIG_KEEP_KEYS,
    CS_CF_ADDR_FIXED_EXAMPLE, CS_CF_DEPLOY_CMD_WIN, CS_CF_DEPLOY_CMD_SH, initSettings,
} from './src/shared/state.js?b=0.15.4';
import { createTransport, __csCfApiMsg, __csCfWriteRetryable } from './src/transport/interface.js?b=0.15.4';
import {
    SEG_MIN_MSGS, SEG_TARGET_BYTES,
    manifestPathOf, __csChatStemOf, isChatInternalFileName, classifyChatCloudFile, chatFileBelongsToStem,
    partFileName, splitChatSegmentsBySize, assembleChatText,
    cloudChatLocation, parseCloudChatManifest, parseDeletingChatManifest, planPartialDownload, createChatStorage,
} from './src/core/chat-storage.js?b=0.15.4';
import {
    parseJsonlMessages, parseHeader, ensureChatJsonlHeader, serializeChatJsonl,
    __csFloorCount, messageSignature, __csBranchSet, __csBranchMergeInfo, sameMessageSequence,
    __classifyChatDiffCore, classifyChatDiff, __csAdoptCloudGreeting, decideImportMerge,
    mergeOpenChatTail, buildCloudUploadText, buildBranchMergedTailMsg,
} from './src/core/chat-merge.js?b=0.15.4';
import {
    stemOf as __stemOf, cardIdGen as __cardIdGen, cardsPath as __cardsPath,
    entryPath as __entryPath, cardFileOf as __cardFileOf, entryOf as __entryOf,
    entryCloudSha as __entryCloudSha, cardKeyLocal as __cardKeyLocal,
    cardKeyCloud as __cardKeyCloud, cardShaOfB64 as __cardShaOfB64,
    createCardIdentity,
} from './src/core/card-identity.js?b=0.15.4';
import {
    UPLOAD_CONCURRENCY, CS_CF_WRITE_CONCURRENCY, csMapLimit,
    createIssueCollector, createSyncEngine,
} from './src/core/sync-engine.js?b=0.15.4';
import {
    __csCaseFileKey, __csValidateNativeWorldbookData, __csValidateNativeWorldbookText,
    __csWorldContentMatchesExpected, createHostWorldbookIO, createWorldbookAdapter, skipLocalWorldbook,
} from './src/adapters/worldbook.js?b=0.15.4';
import {
    CONFLICT_OVERWRITE, CONFLICT_SAVE_ELSEWHERE, CONFLICT_CANCEL,
    __csCloudChatRevision, __csVerbOf, __csSetStatus, setStatus, createDialogsUi,
} from './src/ui/dialogs.js?b=0.15.4';
import { createBranchHudUi } from './src/ui/branch-hud.js?b=0.15.4';
import { CS_FA_ICONS, __csSvgIcon, createFloatBallUi } from './src/ui/float-ball.js?b=0.15.4';
import { createPanelUi } from './src/ui/panel.js?b=0.15.4';
import {
    FULL_ARCHIVE_LATEST, localStamp as __csLocalStamp, csArchiveFeedMeta,
    fullArchiveFp as __fullArchiveFp, fullArchiveRetryable as __fullArchiveRetryable,
    createArchiveBundleAdapter,
} from './src/adapters/archive-bundle.js?b=0.15.4';
import {
    humanBytes, parseSizeStr, fmtPrevText as __fmtPrevText, previewAfterContent,
    createCleanerAdapter,
} from './src/adapters/cleaner.js?b=0.15.4';
import { CARD_CHUNK_CHARS, GITHUB_CARD_SINGLE_MAX_BYTES, decodedBase64ByteLength, createCharChatAdapter } from './src/adapters/char-chat.js?b=0.15.4';
import {
    CONN_PRESET_GROUPS, CONN_NAME_KEY, CONN_SENSITIVE_FIELDS,
    THEME_CLOUD_DIR, REGEX_CLOUD_DIR, USER_CLOUD_DIR,
    EXT_MANIFEST_PATH, EXT_CONFIGS_DIR, EXT_BUNDLES_DIR, TH_SCRIPTS_DIR, API_CLOUD_DIR,
    CONFIG_CHUNK_MAX, _connPresetVisible, stripPresetSensitiveFields, uniqueCfgName,
    applyPersonaRemoval, __extSafeConfig, parseCfgItem, createConfigItemsAdapter,
} from './src/adapters/config-items.js?b=0.15.4';
import { eventSource, event_types, saveSettingsDebounced, saveSettings, saveCharacterDebounced, displayPastChats, openCharacterChat, getRequestHeaders, getCharacters, select_selected_character, setCharacterId, reloadCurrentChat, doNewChat, deleteCharacter, chat_metadata, saveMetadata, scrollChatToBottom, settings as stSettings } from '../../../../script.js';
// 0.12.23 旧版酒馆兼容(1.13/1.14看不到插件的真凶): importCharacterChat/redisplayChat 在1.14未导出/不存在——
// 顶层命名导入会让模块链接失败、整个插件静默消失。改命名空间导入+运行时探测降级：旧版能加载，功能优雅降级
import * as __stCompat from '../../../../script.js';
const importCharacterChat = (typeof __stCompat.importCharacterChat === 'function') ? __stCompat.importCharacterChat : (async () => { console.warn('[chat-sync] 当前酒馆版本未导出 importCharacterChat，聊天导入不可用（需 ≥1.15）'); return {}; });
const redisplayChat = (typeof __stCompat.redisplayChat === 'function') ? __stCompat.redisplayChat : (() => { console.warn('[chat-sync] 当前酒馆版本未导出 redisplayChat，重绘降级（需 ≥1.15）'); });
const deleteCharacterChatByName = (typeof __stCompat.deleteCharacterChatByName === 'function') ? __stCompat.deleteCharacterChatByName : (async () => { console.warn('[chat-sync] 当前酒馆版本未导出 deleteCharacterChatByName，删除聊天降级（需 ≥1.14）'); });
import { Popup } from '../../../../scripts/popup.js';
import { importGroupChat } from '../../../group-chats.js';
import { loadWorldInfo, importWorldInfo, world_names, deleteWorldInfo } from '../../../world-info.js';
import * as __wiCompat from '../../../world-info.js';
import { power_user } from '../../../power-user.js'; // 主题删除走官方按钮时需要(官方 deleteTheme 删的是 power_user.theme)
// Api分项密钥随行(0.12.0): canViewSecrets探测allowKeysExposure / writeSecret写入(返回新id,内部已刷新state) / readSecretState刷新 / secret_state活绑定(含掩码或明文)
// 0.12.23 兼容: canViewSecrets 在 ≤1.15 不存在——命名空间导入+守护别名, 旧版不炸, 密钥功能降级(不随行, 导入留引用)
import * as __secCompat from '../../../secrets.js';
// 0.12.128 角色卡差异复核: ST 现成 PNG→角色JSON 解析(utils.js 的 extractDataFromPng)。
//   本地扩展(酒馆助手/JS-Slash-Runner 等)每次保存卡会写入运行时空壳字段(tavern_helper/chat等) → 卡字节变 → 假"本地新"。
//   复核用它读两端卡 JSON, 剥离已知运行时噪音后做语义比较。命名空间 import + 探测: 旧版无此导出 → null, 复核跳过走原字节逻辑。
import * as __utilsCompat from '../../../utils.js';
const __csExtractPng = (typeof __utilsCompat.extractDataFromPng === 'function') ? __utilsCompat.extractDataFromPng.bind(__utilsCompat) : null;
const __secretCanView = (typeof __secCompat.canViewSecrets === 'function') ? __secCompat.canViewSecrets : async () => null;
const __secretWrite = (typeof __secCompat.writeSecret === 'function') ? __secCompat.writeSecret : async () => null;
const __secretReadState = (typeof __secCompat.readSecretState === 'function') ? __secCompat.readSecretState : async () => {};
// ⚠️ 0.13.4 关键修复：酒馆前端是「secret_state = await response.json()」**重新赋值**，
//   原来这里用 const 抓了导入那一刻的旧对象（多为空 {}）→ 即使把 allowKeysExposure 打开，
//   插件也永远读不到密钥 → 用户实报"上传后导入没有 key"。
//   改：活读取（module 命名空间属性是 live binding，重新赋值后取到的是最新对象）。
function __secretStateNow() { try { return __secCompat.secret_state || {}; } catch { return {}; } }

// 加载探针：供 headless 验证/调试确认插件确实执行
window.__stChatSyncLoaded = true;
// 自动检测自身文件夹名(从脚本URL提取, 如 third-party/st-chat-sync)
// 用于自更新: 不硬编码名字, 无论装在什么文件夹名下都能正确调官方接口
try {
    const __selfUrl = new URL(import.meta.url);
    const __parts = __selfUrl.pathname.split('/').filter(Boolean);
    __parts.pop(); // 去掉 index.js
    window.__csSelfFolder = __parts[__parts.length - 1]; // 文件夹名(如 st-chat-sync)
} catch { window.__csSelfFolder = 'st-chat-sync'; }

const settings = initSettings(extension_settings);
let __csCfNameFromCfg = '';

// This facade belongs to cloud sync only. Never replace the host's notification service.
const toastr = Object.fromEntries(['info','success','warning','error'].map(level =>
    [level,(...args) => __dialogsUi().notices(level,...args)]));
toastr.last = () => __dialogsUi().lastNotice();
const __transport = createTransport({
    bindCommitProgress: () => __dialogsUi().bindCommitProgress(),
    settings,
    saveSettingsDebounced,
    onQuota(q) {
        window.__csQuota = q;
        if (q.remaining > 0 && q.remaining < 500 && Date.now() - (window.__csQuotaWarnedAt || 0) > 600000) {
            window.__csQuotaWarnedAt = Date.now();
            try { toastr.warning('⚠️ 云端额度快用完了（剩 ' + q.remaining + ' / ' + q.limit + '）· 约 ' + (q.reset ? new Date(q.reset * 1000).toLocaleTimeString().slice(0, 5) : '一小时') + ' 恢复 · 接下来少做「上传全部 / 导入全部」', null, { timeOut: 10000 }); } catch { }
        }
    },
    onDbQueries(n) { window.__csDbQueries = n; },
    onExtraClearCaches() {
        try { for (const k of Object.keys(__recheckCache)) delete __recheckCache[k]; } catch { }
        try { for (const k of Object.keys(__apiCloudJsonCache)) delete __apiCloudJsonCache[k]; } catch { }
        try { if (typeof __cardIdentity !== 'undefined') __cardIdentity.resetCaches(); } catch { }
        try { if (typeof __syncEngine !== 'undefined') __syncEngine.resetBackendState(); } catch { }
        try { for (const k of Object.keys(__diffCache)) delete __diffCache[k]; } catch { }
        try { window.__extManCache = {}; } catch { }
        try { window.__extListCache = null; window.__extListAt = 0; window.__extMetaFetchedAt = 0; } catch { }
        try { window.__csQuota = null; window.__csDbQueries = 0; } catch { }
    },
});
const {
    GitBackend, GitHubBatch, CFBackend, CF_NET, Gitee,
    __csBase, __csCfRoot, __csCfEncPath,
    csIsCF, csBackend, csConfigured, csPlatformName, csBackendLabel, csNetHint,
    csClearCaches, csSwitchBackendReset, csReadBigText, csCfShaOnly,
    __dirEntryCache, __cachedListEntries, __evictChatsDirOf, cloudShaMap,
} = __transport;

// ===================== 数据采集 =====================

function ctx() { return getContext(); }

// 当前角色名（无则 null）
function currentCharName() {
    const c = ctx();
    if (c.groupId) return null; // 群聊暂不支持角色级整包
    if (c.characterId === undefined || c.characterId < 0) {
        // ST1.14-web 兜底: 官方 ST 部分状态下 characterId 未就绪 → 退回角色名 name2
        // 修正: ST 里 name1=用户名、name2=角色名; 此前误用 name1 会把"用户名"当角色名
        return c.name2 || null;
    }
    return c.characters[c.characterId]?.name;
}

// 当前角色绑定的外部世界书名（无则 null/空）
function currentWorldName() {
    const c = ctx();
    if (c.characterId === undefined || c.characterId < 0) return null;
    return c.characters[c.characterId]?.data?.extensions?.world || '';
}

// ── 宿主世界书原子 I/O（已抽离至 src/adapters/worldbook.js） ──
const __hostWorldIO = createHostWorldbookIO({
    wiCompat: __wiCompat,
    getWorldNames: () => world_names,
    getRequestHeaders,
});
const {
    __csSyncWorldInfoCache,
    __csListHostWorldIds,
    __csCheckHostWorldExistsInList,
    __csFetchHostWorldOnce,
    __csReadHostWorld,
    __csRefreshHostWorldUI,
    __csImportHostWorldAtomic,
    getWorldContent,
    worldInfoExistsOnServer,
} = __hostWorldIO;
// ── 角色卡与聊天同步编排（已抽离至 src/adapters/char-chat.js） ──
const diag = { lastRun: null };
let __charChatAdapterInst = null;
function __charChatAdapter() {
    if (!__charChatAdapterInst) {
        __charChatAdapterInst = createCharChatAdapter({
            toastrObj: toastr,
            Gitee,
            settings,
            extension_settings,
            getContext,
            ctx,
            diag,
            currentCharName,
            currentWorldName,
            csSyncWorldInfoCache: __csSyncWorldInfoCache,
            csCaseFileKey: __csCaseFileKey,
            csValidateNativeWorldbookText: __csValidateNativeWorldbookText,
            csWorldContentMatchesExpected: __csWorldContentMatchesExpected,
            csReadHostWorld: __csReadHostWorld,
            csImportHostWorldAtomic: __csImportHostWorldAtomic,
            csSumToast: (...a) => csSumToast(...a),
            csPopupChoice: (...a) => __csPopupChoice(...a),
            getChatContentInfo: (...a) => getChatContentInfo(...a),
            getChatContent: (...a) => getChatContent(...a),
            csMarkChatSynced: (...a) => __csMarkChatSynced(...a),
            csMarkCloudMsgShaAsync: (...a) => __csMarkCloudMsgShaAsync(...a),
            csWriteConc: (...a) => csWriteConc(...a),
            csBeautifyFloors: (...a) => __csBeautifyFloors(...a),
            csShortList: (...a) => csShortList(...a),
            escapeHtml: (...a) => escapeHtml(...a),
            setStatus: (...a) => setStatus(...a),
            csTryBusy: (...a) => __csTryBusy(...a),
            csReleaseBusy: (...a) => __csReleaseBusy(...a),
            showBusy: (...a) => showBusy(...a),
            hideBusy: (...a) => hideBusy(...a),
            beginBatchProgress: (...a) => beginBatchProgress(...a),
            updateBatchProgress: (...a) => updateBatchProgress(...a),
            endBatchProgress: (...a) => endBatchProgress(...a),
            csConfirm: (...a) => csConfirm(...a),
            invalidateSettingsJsonCache: () => __invalidateSettingsJsonCache(),
            resolveUploadConflict: (...a) => resolveUploadConflict(...a),
            csCloudChatRevision: (...a) => __csCloudChatRevision(...a),
            preResolveUploadConflicts: (...a) => preResolveUploadConflicts(...a),
            base64ToFile: (...a) => base64ToFile(...a),
            shouldAuto: (...a) => shouldAuto(...a),
            updateCurrentCharDisplay: (...a) => updateCurrentCharDisplay(...a),
            importCharacterChat: (...a) => importCharacterChat(...a),
            redisplayChat: (...a) => redisplayChat(...a),
            csExtractPng: __csExtractPng,
            issueCollector: __issueCollector,
            syncEngine: __syncEngine,
            recheckCache: __recheckCache,
            csIsCF,
            csConfigured,
            csReadBigText,
            csCfShaOnly,
            cloudShaMap,
            getCloudChat: (...a) => getCloudChat(...a),
            getCloudChatSmart: (...a) => getCloudChatSmart(...a),
            putCloudChat: (...a) => putCloudChat(...a),
            putNewChatGroup: (...a) => __chatStorage.putNewChatGroup(...a),
            syncMapFor: (...a) => syncMapFor(...a),
            localNameOf: (...a) => localNameOf(...a),
            setLocalName: (...a) => setLocalName(...a),
            cloudPathOfLocal: (...a) => cloudPathOfLocal(...a),
            planPushTargets: (...a) => planPushTargets(...a),
            listCloudChatFiles: (...a) => listCloudChatFiles(...a),
            mergeCloudChatList: (...a) => mergeCloudChatList(...a),
            upsertCloudChatList: (...a) => upsertCloudChatList(...a),
            saveCloudChatCopy: (...a) => saveCloudChatCopy(...a),
            cardsNamed: (...a) => __cardsNamed(...a),
            charByAvatar: (...a) => __charByAvatar(...a),
            getAvatarFor: (...a) => getAvatarFor(...a),
            cardBindSet: (...a) => __cardBindSet(...a),
            cardBindClear: (...a) => __cardBindClear(...a),
            cardPendingMark: (...a) => __cardPendingMark(...a),
            cardPendingClear: (...a) => __cardPendingClear(...a),
            cardsLoad: (...a) => __cardsLoad(...a),
            mutateCardsIndex: (...a) => __mutateCardsIndex(...a),
            isSameCardVersion: (...a) => __isSameCardVersion(...a),
            isMultiCard: (...a) => __isMultiCard(...a),
            resolveCard: (...a) => __resolveCard(...a),
            cardIdForAvatar: (...a) => __cardIdForAvatar(...a),
            chatOwnerSet: (...a) => __chatOwnerSet(...a),
            ensureChatAccessForCard: (...a) => __ensureChatAccessForCard(...a),
            localAvatarForCardId: (...a) => __localAvatarForCardId(...a),
            filterChatsForCard: (...a) => __filterChatsForCard(...a),
            parseCardKey: (...a) => __parseCardKey(...a),
            labelForCard: (...a) => __labelForCard(...a),
            localCardForEntry: (...a) => __localCardForEntry(...a),
            legacyMaterialize: (...a) => __legacyMaterialize(...a),
            deleteCardFromCloud: (...a) => deleteCardFromCloud(...a),
            eventSource,
            event_types,
            saveSettingsDebounced,
            saveSettings: typeof saveSettings === 'function' ? (...a) => saveSettings(...a) : undefined,
            saveCharacterDebounced,
            displayPastChats,
            openCharacterChat,
            getRequestHeaders,
            getCharacters,
            select_selected_character,
            setCharacterId,
            reloadCurrentChat,
            deleteCharacter,
            chat_metadata,
            scrollChatToBottom,
            Popup,
            importGroupChat,
        });
    }
    return __charChatAdapterInst;
}
async function __readCardAuthoritySha(...a) { return __charChatAdapter().__readCardAuthoritySha(...a); }
async function __csSetCardPendingOp(...a) { return __charChatAdapter().__csSetCardPendingOp(...a); }
async function __csClearCardPendingOp(...a) { return __charChatAdapter().__csClearCardPendingOp(...a); }
async function __csPostWriteVerifyAndRepairMirror(...a) { return __charChatAdapter().__csPostWriteVerifyAndRepairMirror(...a); }
async function resumePendingCardOps(...a) { return __charChatAdapter().resumePendingCardOps(...a); }
async function __cardPutSmart(...a) { return __charChatAdapter().__cardPutSmart(...a); }
async function __cardGetSmart(...a) { return __charChatAdapter().__cardGetSmart(...a); }
async function getCharacterCardB64(...a) { return __charChatAdapter().getCharacterCardB64(...a); }
function blobToBase64(...a) { return __charChatAdapter().blobToBase64(...a); }
function currentChatFileName(...a) { return __charChatAdapter().currentChatFileName(...a); }
async function __csCardRecheck(...a) { return __charChatAdapter().__csCardRecheck(...a); }
async function exportCharacter(...a) { return __charChatAdapter().exportCharacter(...a); }
async function getCharChatFileNames(...a) { return __charChatAdapter().getCharChatFileNames(...a); }
async function exportChats(...a) { return __charChatAdapter().exportChats(...a); }
async function pullAuto(...a) { return __charChatAdapter().pullAuto(...a); }
function csReallyGenerating() { return __syncEngine.isReallyGenerating(); }
async function pushAuto(...a) { return __charChatAdapter().pushAuto(...a); }
function __csCurrentSyncTarget() { return __syncEngine.currentSyncTarget(); }
function __csCancelPendingAuto(kind) { return __syncEngine.cancelPendingAuto(kind); }
function __csQueueAuto(kind, option, delay, target) { return __syncEngine.queueAuto(kind, option, delay, target); }
function __csNoticeChatChange() { return __syncEngine.noticeChatChange(); }
async function pushCurrentCharacter(...a) { return __charChatAdapter().pushCurrentCharacter(...a); }
async function pushAllCharacters(...a) { return __charChatAdapter().pushAllCharacters(...a); }
async function importAllCharacters(...a) { return __charChatAdapter().importAllCharacters(...a); }
async function pushSelectedCharacters(...a) { return __charChatAdapter().pushSelectedCharacters(...a); }
async function importSelectedCharacters(...a) { return __charChatAdapter().importSelectedCharacters(...a); }
async function pullMergeCloudSuperset(...a) { return __charChatAdapter().pullMergeCloudSuperset(...a); }
async function pullCurrentCharacter(...a) { return __charChatAdapter().pullCurrentCharacter(...a); }
async function pushCurrentChat(...a) { return __charChatAdapter().pushCurrentChat(...a); }
async function pullCurrentChat(...a) { return __charChatAdapter().pullCurrentChat(...a); }
async function importCharFromCloud(...a) { return __charChatAdapter().importCharFromCloud(...a); }
function chatStateSnapshot(...a) { return __charChatAdapter().chatStateSnapshot(...a); }
async function loadImportedChat(...a) { return __charChatAdapter().loadImportedChat(...a); }
async function readLocalChatMsgs(...a) { return __charChatAdapter().readLocalChatMsgs(...a); }
async function readLocalChatMsgsWithRetry(...a) { return __charChatAdapter().readLocalChatMsgsWithRetry(...a); }
async function deleteCharFromCloud(...a) { return __charChatAdapter().deleteCharFromCloud(...a); }
async function deleteLocalCharacter(...a) { return __charChatAdapter().deleteLocalCharacter(...a); }
// ===================== 聊天云端分段存储（已抽离至 src/core/chat-storage.js） =====================
function csSumToast(msg, failN, okStyle) {
    try { __dialogsUi().summaryNotice(msg,Number(failN)>0,okStyle); } catch { }
}
const __chatStorage = createChatStorage({
    transport: Gitee,
    csReadBigText,
    csCfShaOnly,
    cachedListEntries: __cachedListEntries,
    settings,
    saveSettingsDebounced,
    getCardIdForAvatar: (c, a) => __cardIdForAvatar(c, a),
    setChatOwner: (c, n, id) => __chatOwnerSet(c, n, id),
});
const {
    readCloudChatHeader, readCloudChatPart, readCloudChatSnapshot,
    getCloudChat, getCloudChatSmart, putCloudChat, __cleanupSegmentFiles,
    syncMapFor, localNameOf, setLocalName, cloudPathOfLocal, planPushTargets,
    listCloudChatFiles, mergeCloudChatList, upsertCloudChatList, saveCloudChatCopy,
} = __chatStorage;

// (角色级同步已抽离至 src/adapters/char-chat.js)
// ===================== 卡级身份（已抽离至 src/core/card-identity.js） =====================
// ============ 弹窗 / 忙碌进度条 / 冲突抉择 / 一键脱敏诊断（已抽离至 src/ui/dialogs.js） ============
let __dialogsUiInst = null;
function __dialogsUi() {
    if (!__dialogsUiInst) {
        __dialogsUiInst = createDialogsUi({
            toastrObj: toastr,
            isBatchCommitEnabled: () => Gitee.isBatchCommitEnabled?.(true),
            Popup,
            settings,
            extension_settings,
            getContext,
            escapeHtml: (...a) => escapeHtml(...a),
            csPlatformName: (...a) => csPlatformName(...a),
            csConfigured: (...a) => csConfigured(...a),
            csIsCF: (...a) => csIsCF(...a),
            planPushTargets: (...a) => planPushTargets(...a),
            getChatContent: (...a) => getChatContent(...a),
            getCloudChat: (...a) => getCloudChat(...a),
            getDiagState: () => ({ lastImport: diag.lastRun }),
        });
    }
    return __dialogsUiInst;
}
function beginBatchProgress(...a) { return __dialogsUi().beginBatchProgress(...a); }
function updateBatchProgress(...a) { return __dialogsUi().updateBatchProgress(...a); }
function endBatchProgress(...a) { return __dialogsUi().endBatchProgress(...a); }
function showBusy(...a) { return __dialogsUi().showBusy(...a); }
function hideBusy(...a) { return __dialogsUi().hideBusy(...a); }
function __csPopup() { return __dialogsUi().__csPopup(); }
async function __csPopupChoice(...a) { return __dialogsUi().__csPopupChoice(...a); }
async function csConfirm(...a) { return __dialogsUi().csConfirm(...a); }
async function __askLegacyOwner(...a) { return __dialogsUi().__askLegacyOwner(...a); }
function resolveUploadConflict(...a) { return __dialogsUi().resolveUploadConflict(...a); }
async function preResolveUploadConflicts(...a) { return __dialogsUi().preResolveUploadConflicts(...a); }
function buildFullDiagReport() { return __dialogsUi().buildFullDiagReport(); }
async function copyFullDiagReport() { return __dialogsUi().copyFullDiagReport(); }
async function openDiagReportDialog() { return __dialogsUi().openDiagReportDialog(); }
const __cardIdentity = createCardIdentity({
    transport: Gitee,
    settings,
    saveSettingsDebounced,
    getContext: ctx,
    getCharacterCardB64,
    getCharChatFileNames,
    cardGetSmart: __cardGetSmart,
    cardPutSmart: __cardPutSmart,
    readCardAuthoritySha: __readCardAuthoritySha,
    verifyAndRepairMirrorAfterWrite: __csPostWriteVerifyAndRepairMirror,
    setPendingCardOp: __csSetCardPendingOp,
    clearPendingCardOp: __csClearCardPendingOp,
    askLegacyOwner: __askLegacyOwner,
    notify(level, msg) {
        try { if (typeof toastr !== 'undefined' && typeof toastr[level] === 'function') toastr[level](msg); } catch { }
    },
});
const {
    cardsNamed: __cardsNamed,
    charByAvatar: __charByAvatar,
    getAvatarFor,
    cardBindOf: __cardBindOf,
    cardBindSet: __cardBindSet,
    cardBindClear: __cardBindClear,
    cardPendingOf: __cardPendingOf,
    cardPendingMark: __cardPendingMark,
    cardPendingClear: __cardPendingClear,
    cardsLoad: __cardsLoad,
    cardsDropCache: __cardsDropCache,
    cardsSave: __cardsSave,
    mutateCardsIndex: __mutateCardsIndex,
    isSameCardVersion: __isSameCardVersion,
    isMultiCard: __isMultiCard,
    resolveCard: __resolveCard,
    cardIdForAvatar: __cardIdForAvatar,
    chatOwnerSet: __chatOwnerSet,
    ensureChatAccessForCard: __ensureChatAccessForCard,
    localAvatarForCardId: __localAvatarForCardId,
    filterChatsForCard: __filterChatsForCard,
    parseCardKey: __parseCardKey,
    labelForCard: __labelForCard,
    localCardForEntry: __localCardForEntry,
    legacyMaterialize: __legacyMaterialize,
    deleteCardFromCloud,
} = __cardIdentity;

// 读单个聊天内容并转成标准 ST jsonl（保留完整字段，避免字段丢失）
// 注意：不要只挑少数字段重序列化——ST/TT 的 jsonl 首行 header 带 chat_metadata/user_name/character_name，
// 消息行带 name/is_user/send_date/mes/swipes/swipe_id/extra/chat_metadata 等。这里把后端返回的消息对象
// 按原字段 json 化，尽量保真（不再丢 chat_metadata / swipe_info / disable_date / bookmark 等）。
// ★0.13.46：多返回两个"分档"事实（text 语义与以前逐字相同）——
//   · apiLines：服务端 /api/chats/get 实际读到的**可解析行数**（0=空文件/读不到；1=只有表头；>1=文件里还有别的行）。
//     为什么不能只看重建出来的 text：空文件与"只有表头"经服务端读回后都会被重建出**一行**（0 字节时 ST 返回 []，
//     重建会合成一行默认表头）⇒ 只看 text 分不出这两档（作者实报的"真空聊天"清单误报就是这么来的）。
//   · headerLike：读到的第一行长得像不像表头（没有 mes 字段）。只有"恰好一行、且那行是表头"才算真·空聊天。
async function getChatContentInfo(fileName, charName, avatarHint) {
    const avatar = getAvatarFor(charName || '', avatarHint);
    const name = charName || (ctx().characters?.[ctx().characterId]?.name) || (ctx().name2) || ''; // 末尾退回角色名 name2（修正: name1 是用户名）
    const r = await fetch('/api/chats/get', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            ch_name: name,
            file_name: fileName.replace(/\.jsonl$/, ''),
            avatar_url: avatar,
        }),
    });
    if (!r.ok) {
        // 0.13.8：把服务端返回的正文带上（例如 "File not found: xxx. The chat does not exist or is empty"）——否则只有状态码，定位不了
        const body = await r.text().catch(() => '');
        throw new Error(`读聊天 ${fileName} 失败 HTTP ${r.status}${body ? ' ' + String(body).replace(/\s+/g, ' ').slice(0, 160) : ''}`);
    }
    const data = await r.json();
    if (!Array.isArray(data)) return { text: '', apiLines: 0, headerLike: false, headerRaw: {} };
    // ST /api/chats/get 返回数组：首个是 header（含 chat_metadata/user_name/character_name），其余是消息。空文件/读不到 = []。
    const headerLike = !!(data[0] && typeof data[0] === 'object' && !('mes' in data[0]));
    const headerObj = headerLike ? data[0] : {};
    const messages = data.slice(headerLike ? 1 : 0).filter((m) => m && typeof m === 'object' && Object.keys(m).length > 0
        && (m.mes !== undefined));
    const header = {
        user_name: 'unused',
        character_name: 'unused',
        create_date: headerObj.create_date || new Date().toISOString(),
        last_mes: headerObj.last_mes || new Date().toISOString(),
        chat_metadata: headerObj.chat_metadata || {},
    };
    // 保序列化所有消息字段，少丢数据（ST 自己导出也带这些）
    const lines = messages.map((m) => JSON.stringify({
        name: m.name, is_user: m.is_user, is_name: m.is_name,
        create_date: m.create_date, send_date: m.send_date, mes: m.mes,
        extra: m.extra, swipes: m.swipes, swipe_id: m.swipe_id,
        disable_date: m.disable_date, bookmark: m.bookmark,
        force_avatar: m.force_avatar, original_avatar: m.original_avatar,
        chat_metadata: m.chat_metadata,
    }));
    return { text: JSON.stringify(header) + '\n' + lines.join('\n'), apiLines: data.length, headerLike, headerRaw: headerObj };
}
async function getChatContent(fileName, charName, avatarHint) {
    return (await getChatContentInfo(fileName, charName, avatarHint)).text;
}

// ★0.13.47：把"这一刻本地与云端一致"记进同步点锚点（lastLocalMTime）—— 单条上传/判一致/导入侧统一走这里
//   （作者真机实报：单条「上传当前聊天」成功只写了 lastCloudSha、没写锚点 ⇒ 徽章主判据
//   "最后一条消息 > 锚点"恒真 ⇒ 传完还一直显「本地新」）。
//   ★纪律：只有**确实一致**的路径才许调它 —— skip_cloud（云端更新）、cancel、
//   diverged 下用户选"以本地为准/跳过云端"这些**都不许碰**（碰了会把真实的「本地新/云端新」掩盖掉）。
function __csMarkChatSynced(p) {
    try { settings.lastLocalMTime = settings.lastLocalMTime || {}; settings.lastLocalMTime[p] = Date.now(); } catch { }
    try { __csMarkCloudMsgShaAsync(p); } catch { }   // ★0.13.56 顺带记「只算消息」的指纹（异步尽力；失败=行为与改前逐字相同）
}
async function __csMarkCloudMsgShaAsync(p) {
    try {
        let charName = '', localFile = '';
        const sm = settings.syncMap || {};
        for (const nm of Object.keys(sm)) { const m = sm[nm]; if (m && m[p]) { charName = nm; localFile = String(m[p]); break; } }
        if (!charName || !localFile) return;
        let avatar = '';
        try { const cs = (typeof __cardsNamed === 'function') ? __cardsNamed(charName) : null; avatar = (cs && cs[0] && cs[0].avatar) || (charName + '.png'); } catch { }
        const fp = await __csLocalChatFp(p, localFile, charName, avatar, 'marksync-' + Date.now());
        if (fp && fp.c) { settings.lastCloudMsgSha = settings.lastCloudMsgSha || {}; settings.lastCloudMsgSha[p] = fp.c; if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced(); }
    } catch (e) { recordDiag('chat.markCloudMsgSha', '异步记录消息级指纹失败', e); }
}

// ★0.13.55b 徽章判据搬到模块顶层（原在 __renderRoleMultiList 渲染闭包内 ⇒ 不打开面板就没法验数据；
//   搬出后：开机即挂 window.__csBadgeByMemory 供探针直驱；渲染侧照旧调用（同名解析到顶层 const）。
//   依赖（__csChatStemOf/getChatContentInfo/parseJsonlMessages/__csLocalChatFp/__csMarkChatSynced 等）
//   全部模块级、仅运行时调用 ⇒ 无时序问题。
                const __localChatsCache = {};   // name|av -> Map(本地文件名 -> 行)；两个 worker 共用，每渲染每角色最多一次本地列表请求
                const __localChatRow = async (name2, av2, stem2) => {
                    const key = name2 + '|' + av2;
                    // ★0.13.55c 缓存加时效 1.5s：判据搬出渲染闭包后缓存跨轮存活 ⇒ 不加时效会把"旧列表"当真（新楼层看不见）
                    if (!__localChatsCache[key] || (Date.now() - (__localChatsCache[key].__t || 0)) > 1500) {
                        const p0 = (async () => {
                            const map = new Map();
                            try {
                                const r = await fetch('/api/characters/chats', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: av2 }) });
                                if (r.ok) { const arr = await r.json(); if (Array.isArray(arr)) for (const x of arr) if (x && x.file_name) map.set(String(x.file_name), x); }
                            } catch (e) { recordDiag('chat.localChatRow', '读取本地聊天行失败', e); }
                            return map;
                        })();
                        try { p0.__t = Date.now(); } catch { }
                        __localChatsCache[key] = p0;
                    }
                    const map = await __localChatsCache[key];
                    for (const [fn, rowX] of map) { try { if (__csChatStemOf(fn) === stem2) return rowX; } catch { } }
                    return null;
                };
                const __chatLocalNewByMemory = async (name2, av2, stem2, cpath, allowSha) => {
                    try {
                        const mem = settings.lastLocalMTime && cpath ? settings.lastLocalMTime[cpath] : undefined;
                        const sha = (allowSha && cpath && settings.lastCloudSha) ? settings.lastCloudSha[cpath] : undefined;
                        const rowX = (mem || sha) ? await __localChatRow(name2, av2, stem2) : null;   // 两种记忆都没有 ⇒ 连本地列表都不拉
                        const stamp = rowX ? ((rowX.last_mes || '') + '|' + (rowX.file_size || '') + '|' + (rowX.chat_items === undefined ? '' : rowX.chat_items)) : '';
                        if (mem) {
                            if (!rowX || !rowX.last_mes) return false;
                            const lm = Date.parse(rowX.last_mes);
                            if (!isFinite(lm)) return false;
                            if (!(lm > Number(mem) + 60000)) return false;   // 粗筛：文件 mtime 比"上次传上去那一刻"晚 >60 秒
                            // ★0.13.55（作者手机实报「批量导入后 等待一会儿 又一个个变成本地新」）：rowX.last_mes 是**文件 mtime**，
                            //   手机 ST 打开聊天就会重存文件（mtime 刷新、消息没变）⇒ 粗筛恒真；0.13.47 的指纹复核又因重存改了
                            //   字节（头/格式）认不出"字没变" ⇒ 假「本地新」。这里 coarse→精扫：读本地文件取**最后一条消息的
                            //   send_date**——不晚于锚点 ⇒ 没聊新楼层 ⇒ 一致（顺手刷新锚点，之后走 mtime 快路；零云请求）。
                            try {
                                const infoT = await getChatContentInfo(rowX.file_name, name2, av2);
                                const msgsT = infoT ? parseJsonlMessages(infoT.text) : null;
                                const lastT = (msgsT && msgsT.length) ? Date.parse(msgsT[msgsT.length - 1].send_date || '') : NaN;
                                if (isFinite(lastT) && !(lastT > Number(mem) + 60000)) { __csMarkChatSynced(cpath); try { saveSettingsDebounced(); } catch { } return false; }
                            } catch (e) { recordDiag('chat.badgeSendDate', '读取本地末楼时间失败', e); }
                            // ★0.13.47 指纹复核（治好"陈旧锚点 / 上传后没刷锚点"造成的假「本地新」—— 作者真机就是这形态：
                            //   锚点停在旧时刻 + lastCloudSha 已是云端当前值 + 内容其实一致 ⇒ 主判据恒真、传完还显「本地新」）。
                            //   与上传同口径的本地指纹（双头部 {a,b}）任一 == lastCloudSha ⇒ 判"一致"并**顺手刷新锚点**（自愈，之后走 mtime 快路）；
                            //   不同才真显示「本地新」。没有 sha / 读不出 / 分段（allowSha=false，记忆里是清单 sha）⇒ 维持主判据（宁可不治愈也不假一致）。
                            // ★0.13.59：只要**任一**锚点在就拿它比（以前硬要求 lastCloudSha 在 ⇒ 只有"消息指纹"锚点的聊天被整段跳过
                            //   ⇒ 那种聊天只要被 ST 重存一次就永久显「本地新」；作者手机/其它角色分页反复报的就是这形态）
                            const __msgShaM = (settings.lastCloudMsgSha && settings.lastCloudMsgSha[cpath]) || '';
                            if ((sha || __msgShaM) && rowX.file_name) {
                                const fp = await __csLocalChatFp(cpath, rowX.file_name, name2, av2, stamp);
                                if (fp && ((sha && (fp.a === sha || fp.b === sha)) || (__msgShaM && fp.c === __msgShaM))) { __csMarkChatSynced(cpath); try { saveSettingsDebounced(); } catch { } return false; }   // ★0.13.56 第三条：消息层相同 ⇒ 一致（ST 重存改头不改字也会命中）
                            }
                            return true;
                        }
                        // ★0.13.46 回退：锚点缺 + 有 lastCloudSha（allowSha 只在整文件聊天档传 true）
                        if (!allowSha || !cpath) return false;            // 无任何记忆 / 分段聊天 ⇒ 继续不猜（与改前逐字同）
                        const __msgShaF = (settings.lastCloudMsgSha && settings.lastCloudMsgSha[cpath]) || '';
                        if (!sha && !__msgShaF) return false;             // 两种锚点都没有 ⇒ 不猜
                        if (!rowX || !rowX.file_name) return false;
                        const fp = await __csLocalChatFp(cpath, rowX.file_name, name2, av2, stamp);
                        if (!fp) return false;                            // 本地读不出/空文件 ⇒ 不猜
                        if ((sha && (fp.a === sha || fp.b === sha)) || (__msgShaF && fp.c === __msgShaF)) {   // ★0.13.56/0.13.59 任一锚点相同 ⇒ 一致（顺手补锚点；不写云、不改文件）
                            __csMarkChatSynced(cpath);
                            try { saveSettingsDebounced(); } catch { }
                            return false;
                        }
                        return true;                                      // 两种口径都不同 ⇒ 本地确实比"我们上次传上去的那份"新
                    } catch (e) { recordDiag('chat.badgeByMemory', '计算本地新徽章失败', e); return false; }
                };
                try { window.__csBadgeByMemory = __chatLocalNewByMemory; } catch { }   // ★0.13.55 探针直驱用（徽章判据本体；只读不写云）


// ★0.13.46 存量聊天「本地新」缺锚点回退（作者真机实报）：0.13.45 之前经**批量上传**传上去的聊天只记了 lastCloudSha、
//   没记 lastLocalMTime 锚点 ⇒ 徽章的"方向记忆"判定（最后一条消息 vs 上次同步时刻）无从下手 ⇒ 本地明明又聊了新内容也不显「本地新」。
//   回退口径（零猜）：只对"锚点缺、但 lastCloudSha 在"的聊天，懒算本地指纹（与上传同口径）与 lastCloudSha 比：
//     · 任一指纹与记忆相同 ⇒ 一致（顺手补锚点，下次走 mtime 快路）
//     · 都不同 ⇒ 本地确实比"我们上次传上去的那份"新 ⇒ 报「本地新」
//   完全无记忆（锚点与 sha 都没有）⇒ 继续不猜。性能：只在缺锚点时算；结果按 (云路径|last_mes|file_size|chat_items) 缓存
//   （聊天一变键就变 ⇒ 自动失效）；只多一次**本地**读，零云请求。
//   ⚠ 两种头部口径都要算（夹具核出的约定）：上传文本的 header 是**分流**的 ——
//     · 'new' 上传（云端还没有这条）= getChatContent 输出的头（user_name/character_name 固定写成 'unused'）；
//     · 'overwrite'/'另行保存' 上传 = serializeChatJsonl(parseHeader(云端原文))，**保留云端那份头**（早期版本传的
//       云端头里 character_name/user_name 是真实名字）⇒ 只比一种口径会把"刚上传完"误判成"本地新"。
//     ⇒ fp.a = 按 'new' 口径、fp.b = 按"保留本地头"口径（= 本地头 + 本地消息，与 serializeChatJsonl 同序列化）各算一个。
const __csChatFpCache = new Map();
async function __csLocalChatFp(cpath, localFileName, charName, avatar, stamp) {
    const key = String(cpath || '') + '|' + String(stamp || '');
    const hit = __csChatFpCache.get(key);
    if (hit) return hit;
    const job = (async () => {
        try {
            const info = await getChatContentInfo(localFileName, charName, avatar);
            if (!info || !info.text) return null;   // 空文件/读不到 ⇒ 不猜（徽章侧按"没有证据"处理）
            const enc = new TextEncoder();
            const a = await gitBlobSha(enc.encode(info.text));
            const b = await gitBlobSha(enc.encode(serializeChatJsonl(info.headerRaw || {}, parseJsonlMessages(info.text))));
            // ★0.13.56 c = 只算消息（不含头）—— ST 重存改头不改字时，a/b 会变、c 不变 ⇒ 徽章用它认「同一条聊天」
            const c = await gitBlobSha(enc.encode((parseJsonlMessages(info.text) || []).map((m) => JSON.stringify(m)).join('\n')));
            return { a, b, c };
        } catch { return null; }
    })().then((v) => { if (v === null) __csChatFpCache.delete(key); return v; });   // 读失败不缓存（下次刷新重试）
    __csChatFpCache.set(key, job);
    if (__csChatFpCache.size > 400) { const k0 = __csChatFpCache.keys().next().value; __csChatFpCache.delete(k0); }   // 兜底上限，防长跑会话无界增长
    return job;
}

// 上传一个角色的全部聊天（收敛：按 syncMap 回写同一云路径，不新建重复文件）
// 增量：mtime 粗筛 + sha 精确；身份：云路径↔本地名通过 syncMap 绑定。
// preDecisions: 锁外预扫(Map<本地名, decision>)；传了则不现场弹窗(弹窗已在 preResolveUploadConflicts 完成)
// 批量并发：同角色内各聊天写盘路径独立(不同云文件+各自sha乐观锁)，可分批并行；但 Gitee 单仓写入本身串行——
// 实测并发>1 时同一仓并行 POST/PUT 会大量返回 400 "文件新建失败"(conc6≈50%失败,conc2≈75%成功,conc1=100%成功)。
// 因此强制串行(1=最可靠)，杜绝"该上传却失败"。
/** 并发写 Gitee 保证：读/比对阶段并行(快)，实际写仓阶段严格串行(防 Gitee 单仓并发写 400 "文件新建失败"竞态)。 */
// （UPLOAD_CONCURRENCY / CS_CF_WRITE_CONCURRENCY / csMapLimit / createIssueCollector / createSyncEngine 已抽离至 src/core/sync-engine.js）
const __issueCollector = createIssueCollector();
const __syncEngine = createSyncEngine({
    settings,
    getContext: ctx,
    isConfigured: csConfigured,
    isCf: csIsCF,
    isGeneratingDom() {
        const btn = document.getElementById('mes_stop');
        return !!(btn && getComputedStyle(btn).display !== 'none');
    },
    isConflictBusy: () => Boolean(window.__csConflictBusy),
    onHideBusy: () => { hideBusy({release:true}); },
    onGenActiveChange(active) {
        if (active) __csChatActAt = Date.now();
        try { document.body.classList.toggle('cs-gen-active', !!active); } catch { }
    },
    onAutoPush: (token) => pushAuto(token),
    onAutoPull: (token) => pullAuto(token),
    notify(level, msg) {
        try { if (typeof toastr !== 'undefined' && typeof toastr[level] === 'function') toastr[level](msg); } catch { }
    },
});
function csWriteConc() { return __syncEngine.writeConc(); }
// (批量聊天上传与角色批量编排已抽离至 src/adapters/char-chat.js)
// (CS_FA_ICONS / __csSvgIcon 已抽离至 src/ui/float-ball.js)
// (__csFloorCount 已抽离至 src/core/chat-merge.js)
// 0.12.77/0.12.78 补回新楼即时美化——用户: 正则层有了但"代码块包裹的完整网页美化"仍要小铅笔/刷新才出现(kimi 已解决此问题)。
//   根因: 完整网页美化由"整楼完整渲染管线"产出(addOneMessage/手动 messageFormatting 只到文本层); kimi(余温) applyFixedMessage 的解法 =
//   酒馆助手 TH.setChatMessages([{message_id,message}]) —— 即 ST 点小铅笔保存后同款的完整处理管线。
//   依序: ①酒馆助手 setChatMessages(完整,含代码块网页美化) ②refreshOneMessage ③手动 messageFormatting 覆写 .mes_text 兜底。
async function __csBeautifyFloors(addedMsgs) {
    try {
        const c = ctx();
        const msgs = Array.isArray(addedMsgs) ? addedMsgs.filter((m) => m && typeof m === 'object' && m.mes !== undefined) : [];
        if (!msgs.length) return;
        const TH = window.TavernHelper;
        const fmt = (typeof __stCompat !== 'undefined' && __stCompat && typeof __stCompat.messageFormatting === 'function') ? __stCompat.messageFormatting : null;
        const all = Array.from(document.querySelectorAll('.mes'));
        if (all.length < msgs.length) return; // DOM 还没建全(极少), 跳过避免错位
        const tail = all.slice(all.length - msgs.length);
        for (let k = 0; k < msgs.length; k++) {
            const el = tail[k];
            if (!el) continue;
            const id = Number(el.getAttribute('mesid'));
            const msg = (Number.isFinite(id) && c.chat && c.chat[id] && c.chat[id] === msgs[k]) ? c.chat[id] : msgs[k];
            const mesText = String((msg && msg.mes) || '');
            if (TH && typeof TH.setChatMessages === 'function' && Number.isFinite(id)) {
                try { await TH.setChatMessages([{ message_id: id, message: mesText }]); continue; } catch (e2) { }
            }
            if (TH && typeof TH.refreshOneMessage === 'function' && Number.isFinite(id)) {
                try { await TH.refreshOneMessage(id); continue; } catch (e3) { }
            }
            const tEl = el.querySelector('.mes_text');
            if (tEl && fmt) { try { tEl.innerHTML = fmt(mesText, (msg && msg.name) || '', !!(msg && msg.is_system), !!(msg && msg.is_user), Number.isFinite(id) ? id : 0); } catch (e4) { } }
        }
    } catch (e) { console.warn('[chat-sync] 补回楼美化失败(忽略)', e); }
}

// (聊天拉取合并与单聊同步已抽离至 src/adapters/char-chat.js)
// ===================== 工具 =====================
// 横幅点名列表折叠：超过 max 个 → 只列前 max 个 + "等N项"（完整清单照旧进 console，横幅不再刷屏）
function csShortList(items, max = 5) {
    const arr = (items || []).map(String);
    if (arr.length <= max) return arr.join('、');
    return arr.slice(0, max).join('、') + ` 等${arr.length}项`;
}
// (cloudShaMap 已抽离至 src/transport/interface.js 并修复静默吞错)
// saveSettingsDebounced 从 script.js import（ST 真版，真正写盘 settings.json）

function escapeHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// 0.13.26：行内头像加载失败的兜底链（作者实报"云端视图没有头像"）。
//   data-fb = 候选 URL（'|' 分隔）。链上按序退：GitHub 那条 master→main 仍是第一步（只有 github raw 串才拼得出来，
//   原行为逐字保留）；再退到"本机这张卡的缩略图"；链走完还失败才隐藏（原来是第一次失败就隐藏，网络抖一下图就没了）。
function __csAvatarOnErr(img) {
    try {
        const chain = String(img.getAttribute('data-fb') || '').split('|').filter(Boolean);
        const i = Number(img.getAttribute('data-fbi') || 0);
        if (i < chain.length) { img.setAttribute('data-fbi', String(i + 1)); img.src = chain[i]; return; }
    } catch { }
    img.style.visibility = 'hidden';
}
window.__csAvatarOnErr = __csAvatarOnErr;
// 0.13.26（作者："1.19 上按不了"）：整包恢复依赖官方的导入接口 /api/extensions/data-migration/import。
//   真身 ST 1.19：该路由不存在 ⇒ 探测时 Express 兜底返回 404 + HTML 404 页（读 body 能判死；有该路由的平台回的是 JSON 或别的状态码）。
//   TT / 新版酒馆：路由在 ⇒ 不判死（fail-open：探测失败/异常一律按"可用"，绝不误禁用）。
//   判死时 = 按钮 disabled + 一行人话提示；点击路径还有第二层兜底（真 404/403 时给人话并把这颗按钮禁掉）。
window.__csImportProbe = window.__csImportProbe || { state: 'unknown' };
function __csProbeNativeImport() {
    // ★0.13.41（作者真机实报）：**TT 上不问这一句** —— TT 自带官方导入接口，但它的实现会把"查一个不存在的作业"
    //   这次 404 弹成一条「后端错误 / Failed to get data archive job / Entity not found: …__cs_probe__」吓人提示
    //   （原文里的 `__cs_probe__` 就是本函数的探针 id，因果坐实）。TT 必定有该接口（这正是它自带的功能）⇒ 直接判 yes、
    //   一个请求都不发。★ST 路径一字不改（老 ST 1.19 靠 html404 判定把按钮禁用，照旧）。
    if (window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__ || window.__TAURI__ || window.__TAURI_INTERNALS__) { window.__csImportProbe.state = 'yes'; return Promise.resolve('yes'); }
    if (window.__csImportProbe.state !== 'unknown') return Promise.resolve(window.__csImportProbe.state);
    if (window.__csImportProbe.p) return window.__csImportProbe.p;
    window.__csImportProbe.p = fetch('/api/extensions/data-migration/job?id=__cs_probe__', { cache: 'no-store' })
        .then(async (r) => {
            let body = ''; try { body = (await r.text()).slice(0, 300); } catch { }
            const html404 = (r.status === 404) && /text\/html/i.test(String(r.headers.get('content-type') || '')) && /<!doctype html|not found/i.test(body);
            window.__csImportProbe.state = html404 ? 'no' : 'yes';
            return window.__csImportProbe.state;
        })
        .catch(() => { window.__csImportProbe.state = 'yes'; return 'yes'; });   // 探测失败 ⇒ 不拦（点的时候再兜底）
    window.__csImportProbe.p.finally(() => { window.__csImportProbe.p = null; try { __csApplyPkgGate(); } catch { } });
    return window.__csImportProbe.p;
}
function __csApplyPkgGate() {
    try {
        const btn = document.getElementById('cs_cfg_full_restore');
        const hint = document.getElementById('cs_pkg_hint');
        if (!btn) return;
        if (window.__csImportProbe && window.__csImportProbe.state === 'no') {
            btn.disabled = true;
            btn.style.opacity = '.5';
            btn.style.cursor = 'not-allowed';
            btn.title = '这台酒馆没有官方导入接口（需要 TauriTavern 或更新版酒馆）⇒ 用不了「TT 下载并导入」（把云端整包搬进 TauriTavern 用的那一步）';
            if (hint) hint.textContent = '⚠「TT 下载并导入」这台酒馆用不了（没有官方导入接口）——需要 TauriTavern 或更新版酒馆。';
        }
    } catch { }
}
// ★0.13.42（作者安卓 TT 真机实报）：安卓版 TT 的**政策** —— 整包导入必须走它的系统文件选择器，网页里直传会被 400 拒
//   （原文：Android data archive imports must use the native archive picker）。⇒ 三处共用同一句人话：
//   ①点击前拦截（别让用户白下 115MB）②面板打开时静态提示 ③import 400 兜底。★不硬 disable 按钮（安卓各版本没法穷举）。
function __csIsAndroidTt() {
    try { return !!((window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__) && /android/i.test(String(navigator.userAgent || ''))); } catch { return false; }
}
function __csAndroidManualText() {
    return '安卓版 TT 有系统限制：整包导入必须用它的系统文件选择器挑本机的一个 zip，网页里的一键导入会被拒绝。手动三步：'
        + '①在电脑酒馆的「用户设置」里点「下载备份」（Download Backup），得到一个 zip（和本插件的"整包"是同一份东西）；'
        + '②把这个 zip 传到手机；③在 TT 里打开数据迁移/导入页，用文件选择器选它。';
}
function __csAndroidManualHtml() {
    return '安卓版 TT 有系统限制：整包导入必须用它的<b>系统文件选择器</b>挑本机的一个 zip，网页里的一键导入会被拒绝。<br>'
        + '<b>手动三步</b>：<br>①在<b>电脑酒馆</b>的「用户设置」里点「<b>下载备份</b>」（Download Backup），得到一个 zip（和本插件的"整包"是同一份东西）；<br>'
        + '②把这个 zip 传到手机；<br>③在 TT 里打开<b>数据迁移 / 导入</b>页，用文件选择器选它。';
}
function __csAndroidHint() {
    try {
        if (!__csIsAndroidTt()) return;
        const hint = document.getElementById('cs_pkg_hint');
        if (hint) {
            hint.textContent = '⚠ 安卓版 TT 限制：整包导入必须用它的系统文件选择器（网页一键导入会被拒）。点上面「⬇ TT 下载并导入」看手动三步。';
            hint.title = __csAndroidManualText();
        }
    } catch { }
}

// (setStatus / showBusy / hideBusy / __csSetStatus / csConfirm 已抽离至 src/ui/dialogs.js)
function __csTryBusy(owner) { return __syncEngine.tryBusy(owner); }
function __csReleaseBusy(token) { return __syncEngine.releaseBusy(token); }
// Round 20：彻底移除全页面按文案盲点确认按钮（__csScanOnce / setTimeout 扫描链）。
// 角色、世界书与聊天均已直调服务端原子写接口（/api/characters/import、/api/worldinfo/import、/api/chats/save），
// 不再经过宿主前端导入确认框；绝不许自动点击本插件自己的覆盖确认弹窗、无关弹窗或下一次操作的弹窗！
// 保留空签名以兼容历史引用，零定时器、零 DOM 点击。
function __csScanOnce() {}
function suppressImportModals() { return () => {}; }
function releaseImportModalsAfter() {}
function releaseAllImportModals() {}

// 服务端持久化某角色本地卡的 .chat 指针（写盘、不渲染、不触发 getChat/selectCharacter）。
// ST：/api/characters/edit 接受 JSON body（endpoints/characters.js:1099 读 body.chat）。
// TT：/api/characters/edit 只接受 multipart FormData（_tt2 character-routes.js:135，buildCharacterCardFromForm 读表单 json_data + chat 重建整卡）。
// 故统一用 FormData：json_data = 用 /api/characters/get 拿到的完整卡对象(JSON)，chat = 目标，另带 name/avatar 等必需字段 → 两端都能落盘且不清空卡。
// 不打开聊天窗口→不会冻结。返回是否成功；失败只告警不抛（导入本体不受影响）。
// 0.13.15 ★：ST 的 /api/characters/edit 会用表单字段**重建整卡**（charaFormatData），没发的字段一律被清空。
//   实测（e2e/run-card-fidelity.js）：只发原来那 10 个字段时，会丢 alternate_greetings（备用开场白）、
//   system_prompt、post_history_instructions、data.extensions.world（**绑定世界书**）、depth_prompt、creator、character_version。
//   这里按"能取到的都发全"构造（值优先卡对象的 data.*，V2 字段在这儿；回退顶层），并带上完整 extensions。
// (角色卡字段修复与栏位自愈已抽离至 src/adapters/char-chat.js)
// ============ 独立「全局世界书」选择同步（已抽离至 src/adapters/worldbook.js） ============
let __worldbookAdapterInst = null;
function __worldbookAdapter() {
    if (!__worldbookAdapterInst) {
        __worldbookAdapterInst = createWorldbookAdapter({
            getContext,
            getWorldNames: () => world_names,
            deleteWorldInfo,
            readHostWorld: (...a) => __csReadHostWorld(...a),
            listHostWorldIds: (...a) => __csListHostWorldIds(...a),
            validateNativeWorldbookText: (...a) => __csValidateNativeWorldbookText(...a),
            worldContentMatchesExpected: (...a) => __csWorldContentMatchesExpected(...a),
            importHostWorldAtomic: (...a) => __csImportHostWorldAtomic(...a),
            resolveCfgImportConflict: (...a) => resolveCfgImportConflict(...a),
            uniqueCfgName: (...a) => uniqueCfgName(...a),
            caseFileKey: (...a) => __csCaseFileKey(...a),
            Gitee,
            settings,
            saveSettingsDebounced,
            tryBusy: (...a) => __csTryBusy(...a),
            releaseBusy: (...a) => __csReleaseBusy(...a),
            showBusy: (...a) => showBusy(...a),
            hideBusy: (...a) => hideBusy(...a),
            notify(level, msg) { try { if (typeof toastr !== 'undefined' && typeof toastr[level] === 'function') toastr[level](msg); } catch { } },
            shortList: (...a) => csShortList(...a),
        });
    }
    return __worldbookAdapterInst;
}
function isWorldbookBound(name) { return __worldbookAdapter().isWorldbookBound(name); }
function listGlobalWorldbookNames() { return __worldbookAdapter().listGlobalWorldbookNames(); }
async function listCloudWorldbooks() { return __worldbookAdapter().listCloudWorldbooks(); }
async function pushSelectedWorldbooks(names) { return __worldbookAdapter().pushSelectedWorldbooks(names); }
async function importSelectedWorldbooks(names) { return __worldbookAdapter().importSelectedWorldbooks(names); }
async function deleteSelectedWorldbooks(names, mode) { return __worldbookAdapter().deleteSelectedWorldbooks(names, mode); }
async function deleteBothSidesWorldbooks(names) { return __worldbookAdapter().deleteBothSidesWorldbooks(names); }

// ============ 聊天记录清理器（已抽离至 src/adapters/cleaner.js） ============
let __cleanerAdapterInst = null;
function __cleanerAdapter() {
    if (!__cleanerAdapterInst) {
        __cleanerAdapterInst = createCleanerAdapter({
            Gitee,
            settings,
            getContext,
            getAvatarFor: (...a) => getAvatarFor(...a),
            getRequestHeaders,
            cachedListEntries: (...a) => __cachedListEntries(...a),
            cardsLoad: (...a) => __cardsLoad(...a),
            cardIdForAvatar: (...a) => __cardIdForAvatar(...a),
            currentCharName: (...a) => currentCharName(...a),
            currentChatFileName: (...a) => currentChatFileName(...a),
            readLocalChatMsgs: (...a) => readLocalChatMsgs(...a),
            readLocalChatMsgsWithRetry: (...a) => readLocalChatMsgsWithRetry(...a),
            getCloudChat: (...a) => getCloudChat(...a),
            syncMapFor: (...a) => syncMapFor(...a),
            evictChatsDirOf: (...a) => __evictChatsDirOf(...a),
            mergeCloudChatList: (...a) => mergeCloudChatList(...a),
            deleteCharacterChatByName: (...a) => deleteCharacterChatByName(...a),
            saveSettings: typeof saveSettings === 'function' ? (...a) => saveSettings(...a) : undefined,
            saveSettingsDebounced,
            invalidateSettingsCache: () => { __invalidateSettingsJsonCache(); },
            getCleanerRows: () => (Array.isArray(window.__clnRows) ? window.__clnRows : []),
            onPreviewRetry: (fileName, i, n) => {
                const pp = document.getElementById('cs_cln_preview');
                if (!pp) return;
                if (pp.dataset.cur === fileName && pp.querySelector('.cs-cln-fbody')) return;
                pp.innerHTML = '<div class="cs-cln-ptext">⏳ 酒馆后端索引预热中（老库首次打开偶发，会自动重试到成功）… 已重试 ' + i + '/' + n + '</div>';
            },
            showBusy: (...a) => showBusy(...a),
            hideBusy: (...a) => hideBusy(...a),
        });
    }
    return __cleanerAdapterInst;
}
async function listCleanerRows(charName, avatarHint) { return __cleanerAdapter().listCleanerRows(charName, avatarHint); }
async function getCleanerPreviewFull(charName, fileName, avatarHint) { return __cleanerAdapter().getCleanerPreviewFull(charName, fileName, avatarHint); }
async function deleteChatsBothSides(charName, fileNames, avatarHint) { return __cleanerAdapter().deleteChatsBothSides(charName, fileNames, avatarHint); }
// ============ 酒馆配置 分项同步（已抽离至 src/adapters/config-items.js） ============
let __configItemsAdapterInst = null;
function __configItemsAdapter() {
    if (!__configItemsAdapterInst) {
        __configItemsAdapterInst = createConfigItemsAdapter({
            toastrObj: toastr,
            Gitee,
            settings,
            extension_settings,
            power_user,
            getContext,
            getRequestHeaders,
            Popup,
            eventSource,
            event_types,
            saveSettingsDebounced,
            saveMetadata,
            stCompat: __stCompat,
            secretCanView: (...a) => __secretCanView(...a),
            secretWrite: (...a) => __secretWrite(...a),
            secretReadState: (...a) => __secretReadState(...a),
            secretStateNow: (...a) => __secretStateNow(...a),
            csConfigured,
            csCfShaOnly,
            csReadBigText,
            csTryBusy: (...a) => __csTryBusy(...a),
            csReleaseBusy: (...a) => __csReleaseBusy(...a),
            csPopupChoice: (...a) => __csPopupChoice(...a),
            csSumToast: (...a) => csSumToast(...a),
            csShortList: (...a) => csShortList(...a),
            escapeHtml: (...a) => escapeHtml(...a),
            blobToBase64: (...a) => blobToBase64(...a),
            base64ToFile: (...a) => base64ToFile(...a),
            dirEntryCache: __dirEntryCache,
            diffCache: __diffCache,
            recheckCache: __recheckCache,
            cachedListEntries: (...a) => __cachedListEntries(...a),
            diffMapOf: (...a) => __diffMapOf(...a),
            showBusy: (...a) => showBusy(...a),
            hideBusy: (...a) => hideBusy(...a),
        });
    }
    return __configItemsAdapterInst;
}
function __invalidateSettingsJsonCache() { if (__configItemsAdapterInst) __configItemsAdapterInst.invalidateSettingsCache(); }
async function fetchSettingsJson(force = false) { return __configItemsAdapter().fetchSettingsJson(force); }
async function _connPresetLocalNames() { return __configItemsAdapter()._connPresetLocalNames(); }
async function _getLocalConnPreset(apiId, name) { return __configItemsAdapter()._getLocalConnPreset(apiId, name); }
async function pushSelectedConnPresets(items) { return __configItemsAdapter().pushSelectedConnPresets(items); }
async function resolveCfgImportConflict(categoryLabel, name, batchMode) { return __configItemsAdapter().resolveCfgImportConflict(categoryLabel, name, batchMode); }
async function importSelectedConnPresets(items) { return __configItemsAdapter().importSelectedConnPresets(items); }
async function deleteSelectedConnPresets(items, mode) { return __configItemsAdapter().deleteSelectedConnPresets(items, mode); }
async function _themeLocalList() { return __configItemsAdapter()._themeLocalList(); }
async function pushSelectedThemes(names) { return __configItemsAdapter().pushSelectedThemes(names); }
async function deleteSelectedThemes(names, mode) { return __configItemsAdapter().deleteSelectedThemes(names, mode); }
async function importSelectedThemes(names) { return __configItemsAdapter().importSelectedThemes(names); }
async function _regexLocalList() { return __configItemsAdapter()._regexLocalList(); }
async function pushSelectedRegex(names) { return __configItemsAdapter().pushSelectedRegex(names); }
async function importSelectedRegex(names) { return __configItemsAdapter().importSelectedRegex(names); }
async function deleteSelectedRegex(names, mode) { return __configItemsAdapter().deleteSelectedRegex(names, mode); }
async function _userPersonaList() { return __configItemsAdapter()._userPersonaList(); }
async function backupUserToCloud() { return __configItemsAdapter().backupUserToCloud(); }
async function restoreUserFromCloud() { return __configItemsAdapter().restoreUserFromCloud(); }
async function listUserPersonas() { return __configItemsAdapter().listUserPersonas(); }
async function uploadUserPersonasToCloud(files) { return __configItemsAdapter().uploadUserPersonasToCloud(files); }
async function downloadUserPersonasFromCloud(files) { return __configItemsAdapter().downloadUserPersonasFromCloud(files); }
async function deleteSelectedUserPersonas(files) { return __configItemsAdapter().deleteSelectedUserPersonas(files); }
async function backupConfigToCloud() { return __configItemsAdapter().backupConfigToCloud(); }
async function listConfigBackups() { return __configItemsAdapter().listConfigBackups(); }
async function restoreConfigFromCloud(ts) { return __configItemsAdapter().restoreConfigFromCloud(ts); }
function __invalidateCfgAfterOp() { return __configItemsAdapter().__invalidateCfgAfterOp(); }
function __evictDirCacheItems(dir, entries, tab) { return __configItemsAdapter().__evictDirCacheItems(dir, entries, tab); }
async function __thPresence() { return __configItemsAdapter().__thPresence(); }
function __thPresenceHint() { return __configItemsAdapter().__thPresenceHint(); }
function __extMetaFillKick() { return __configItemsAdapter().__extMetaFillKick(); }
async function pushSelectedApiProfiles(names) { return __configItemsAdapter().pushSelectedApiProfiles(names); }
async function importSelectedApiProfiles(names) { return __configItemsAdapter().importSelectedApiProfiles(names); }
async function deleteSelectedApiProfiles(names, mode) { return __configItemsAdapter().deleteSelectedApiProfiles(names, mode); }
// ============ 整包归档（已抽离至 src/adapters/archive-bundle.js）============
let __archiveBundleAdapterInst = null;
function __archiveBundleAdapter() {
    if (!__archiveBundleAdapterInst) {
        __archiveBundleAdapterInst = createArchiveBundleAdapter({
            Gitee,
            settings,
            saveSettingsDebounced,
            isConfigured: csConfigured,
            isCf: csIsCF,
            cfShaOnly: csCfShaOnly,
            isCfWriteRetryable: __csCfWriteRetryable,
            writeConc: csWriteConc,
            cardChunkChars: CARD_CHUNK_CHARS,
            getRequestHeaders,
            showBusy: (...a) => showBusy(...a),
            hideBusy: (...a) => hideBusy(...a),
            notify(level, msg) { try { if (typeof toastr !== 'undefined' && typeof toastr[level] === 'function') toastr[level](msg); } catch { } },
        });
    }
    return __archiveBundleAdapterInst;
}
async function csCurrentUserHandle() { return __archiveBundleAdapter().csCurrentUserHandle(); }
async function csFetchOfficialBackupZip(handle) { return __archiveBundleAdapter().csFetchOfficialBackupZip(handle); }
async function __fullArchivePutChunk(p, text, sha0, i, chunks, stat) { return __archiveBundleAdapter().fullArchivePutChunk(p, text, sha0, i, chunks, stat); }
async function __fullArchiveCleanOld(keepTs) { return __archiveBundleAdapter().fullArchiveCleanOld(keepTs); }
async function backupFullArchiveToCloud(onStat) { return __archiveBundleAdapter().backupFullArchiveToCloud(onStat); }

// (配置分项缓存失效与整包恢复已抽离至 src/adapters/config-items.js)
// (resolveUploadConflict / preResolveUploadConflicts / __csCloudChatRevision 已抽离至 src/ui/dialogs.js)
// base64 字符串 → File 对象（用于导入角色卡/世界书）
function base64ToFile(b64, fileName, mime = 'application/octet-stream') {
    const clean = String(b64).replace(/\s/g, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], fileName, { type: mime });
}

// 文本 → File 对象（用于导入世界书 json）
function textToFile(text, fileName, mime = 'application/json') {
    return new File([text], fileName, { type: mime });
}

// 从云端导入一个完整角色（卡 + 世界书 + 聊天），手机端从0搬入用
// （__localCardForEntry 已抽离至 src/core/card-identity.js）

// 单角色与整包跨角色共用的世界书分组执行原语：
// - 按本机实际目标文件身份（targetKey = __csCaseFileKey(targetName)）统一分组；
// - 组内存在不同云端正文（含同角色多卡或跨角色共享同一本机世界书）：零写入、保留本机原书与全部相关基线，并向对应角色报告部分失败；
// - 组内正文完全一致：确认/落盘仅执行一次，确认后分别更新组内每张卡/每个角色的独立 lastCloudSha 与 lastCardWorldSha 基线！
// (角色导入与 TT 原生聊天导入已抽离至 src/adapters/char-chat.js)
// ===================== 设置面板与差异徽章（已抽离至 src/ui/panel.js） =====================
let __panelUiInst = null;
function __panelUi() {
    if (!__panelUiInst) {
        __panelUiInst = createPanelUi({
            toastrObj: toastr,
            entryUrl: import.meta.url,
            Gitee,
            settings,
            getContext,
            getRequestHeaders,
            getCharacters,
            saveSettingsDebounced,
            saveSettings: typeof saveSettings === 'function' ? (...a) => saveSettings(...a) : undefined,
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
            viewSyncNotes: () => __dialogsUi().viewSyncNotes(),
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
            csCfNameFromCfg: (...a) => __csCfNameFromCfg(...a),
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
        });
    }
    return __panelUiInst;
}
const __diffCache = new Proxy({}, {
    get(_t, k) { return __panelUi().__diffCache[k]; },
    set(_t, k, v) { __panelUi().__diffCache[k] = v; return true; },
    deleteProperty(_t, k) { delete __panelUi().__diffCache[k]; return true; },
    ownKeys() { return Reflect.ownKeys(__panelUi().__diffCache); },
    getOwnPropertyDescriptor(_t, k) { return Reflect.getOwnPropertyDescriptor(__panelUi().__diffCache, k); },
});
const __recheckCache = new Proxy({}, {
    get(_t, k) { return __panelUi().__recheckCache[k]; },
    set(_t, k, v) { __panelUi().__recheckCache[k] = v; return true; },
    deleteProperty(_t, k) { delete __panelUi().__recheckCache[k]; return true; },
    ownKeys() { return Reflect.ownKeys(__panelUi().__recheckCache); },
    getOwnPropertyDescriptor(_t, k) { return Reflect.getOwnPropertyDescriptor(__panelUi().__recheckCache, k); },
});
function __diffOf(...a) { return __panelUi().__diffOf(...a); }
async function __diffMapOf(...a) { return __panelUi().__diffMapOf(...a); }
function __refreshCurRepoLine() { return __panelUi().__refreshCurRepoLine(); }
function ensurePanel() { return __panelUi().ensurePanel(); }
function injectSettingsCss() { return __panelUi().injectSettingsCss(); }
const csSelfUpdater = { start: (...a) => __panelUi().csSelfUpdater.start(...a) };
// ===================== 自动同步触发 =====================
// 是否具备自动能力（已配置连接即可；具体行为由各开关 autoSyncOnOpen/autoSyncOnSwitch/autoSyncOnSend/autoSyncOnReply 独立控制）
function shouldAuto() { return csConfigured(); }

// 实时更新面板里的"当前角色/绑定世界书"显示 + 切换"当前角色操作"vs"云端导入"入口（按是否打开角色）
function updateCurrentCharDisplay() {
    const el = document.getElementById('cs_char_display');
    const charName = currentCharName();
    const worldName = currentWorldName();
    if (el) el.innerHTML = `当前角色：<b>${escapeHtml(charName || '（未打开单人角色）')}</b>`
        + (worldName ? `<br>绑定世界书：<b>${escapeHtml(worldName)}</b>` : '');
    // 说明：云端管理与当前角色操作两块都常显，不分“是否打开角色”隐藏——进入角色聊天后照样能导入/删除/同步。
    // （旧版会在打开角色时隐藏云端区块，导致“没进角色卡才能操作”的困惑）
}

// 生成状态与事件监听（状态机与 watchdog 已抽离至 src/core/sync-engine.js）
eventSource.on(event_types.GENERATION_STARTED, () => {
    __syncEngine.onGenerationStarted();
});
eventSource.on(event_types.GENERATION_ENDED, () => {
    __syncEngine.onGenerationEnded();
    try { __csHealStuckSwipeHide(true); } catch { }
});
eventSource.on(event_types.GENERATION_STOPPED, () => {
    __syncEngine.onGenerationStopped();
});
eventSource.on(event_types.MESSAGE_SENT, () => __syncEngine.onMessageSent());
eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, () => {
    updateCurrentCharDisplay();
    __csNoticeChatChange();
});

// 切换角色/聊天时自动推送（增量）+ 更新显示
// 原生(酒馆自带聊天管理)删除聊天 → 自动刷新插件清理器列表 + 清预览缓存(反向同步)
eventSource.on(event_types.CHAT_DELETED, () => {
    try {
        window.__clnPreview = null; // 旧缓存可能指向已删文件
        if (typeof window.__renderCleanerList === 'function') window.__renderCleanerList();
    } catch { }
});
eventSource.on(event_types.CHAT_CHANGED, () => {
    updateCurrentCharDisplay();
    __csNoticeChatChange();
});

// ===================== 斜杠命令 =====================
// 注意：不要顶到顶 import SlashCommandParser/SlashCommand——ST 1.18 的 slash-commands.js:106
// 有循环依赖 TDZ（new SlashCommandParser()），第三方插件顶层 import 会触发
// "Cannot access 'SlashCommandParser' before initialization" 导致整个插件模块不执行。
// 改为延迟注册：页面 ready 后再动态 import，绕开加载期循环依赖。
async function registerSlashCommand() {
    try {
        const { SlashCommandParser } = await import('../../../slash-commands/SlashCommandParser.js');
        const { SlashCommand } = await import('../../../slash-commands/SlashCommand.js');
        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'chat-sync',
            callback: async (args) => {
                const action = (args.raw || '').toLowerCase();
                if (action.includes('pull')) await pullAuto();
                else if (action.includes('push')) await pushAuto();
                else toastr.info('用法：/chat-sync push ｜ /chat-sync pull');
                return '';
            },
            helpString: '酒馆多端同步：/chat-sync push 同步当前角色到云端 | /chat-sync pull 拉取当前角色',
            namedArgumentList: [],
            unnamedArgumentList: [],
        }));
    } catch (e) { console.warn('[chat-sync] 注册 /chat-sync 命令失败（不影响同步功能）', e); }
}

// ===================== 初始化 =====================
// 页面加载后：若已保存完整配置，自动静默验证连接（不打扰），并把结果更新到面板状态
async function autoConnectIfConfigured() {
    // M2-CF 硬坑⑤：不再自己拼 /user（CF 后端没有那个路由）——四后端统一走 Gitee.test()（git 档 URL/请求头逐字不变）
    if (!csConfigured()) return;
    try {
        const who = await Gitee.test();
        settings.lastConnectAt = Date.now();
        saveSettingsDebounced();
        __refreshCurRepoLine();
        const st = document.getElementById('cs_testresult');
        if (st) st.textContent = `✅ 已自动连接：${who}`;
        const hasPendingCardOps = Boolean(
            (settings.pendingCardOps && typeof settings.pendingCardOps === 'object' && Object.keys(settings.pendingCardOps).length > 0)
            || (settings.pendingLegacyMaterializeOps && typeof settings.pendingLegacyMaterializeOps === 'object' && Object.keys(settings.pendingLegacyMaterializeOps).length > 0)
        );
        if (hasPendingCardOps) {
            resumePendingCardOps().catch(() => {});
        }
    } catch (e) {
        // 0.12.133 同上: 网络异常也给一条轻提示
        try { toastr.warning(`⚠️ 启动自动连接失败：${String((e && e.message) || e).slice(0, 80)}（点「连接」可重试）`, null, { timeOut: 6000 }); } catch { }
    }
}

// 面板自愈: TT 手机端切界面会销毁重建 #extensions_settings 的 DOM(按钮事件全丢)——
// 监听变化, 发现本插件面板存在但哨兵未绑定时自动重跑 wirePanelEvents(哨兵标记防重复绑定)
(function __csWatchPanel() {
    let timer = null;
    const check = () => {
        try {
            const btn = document.getElementById('cs_cfg_tab_conn');
            if (btn && !btn.dataset.csWired && typeof window.__csWireNow === 'function') window.__csWireNow();
            // 0.12.79 悬浮球也纳入自愈(学 st-kimi 悬浮条多次重建): 某些端 DOM 重建/切界面后球可能丢失——
            //   body 级存在性检查, 不在则幂等重建(不存在的才建, 避免每5s重建闪烁)
            if (typeof window.__csUpdateFloat === 'function' && !document.getElementById('cs_quick_float')) {
                try { window.__csUpdateFloat(); } catch (e2) { }
            }
        } catch { }
    };
    const onChange = () => { clearTimeout(timer); timer = setTimeout(check, 300); };
    if (typeof jQuery !== 'undefined') {
        jQuery(() => {
            try { new MutationObserver(onChange).observe(document.body, { childList: true, subtree: true }); } catch { }
            setTimeout(check, 1200);
            setInterval(check, 5000); // 兜底轮询(MutationObserver 覆盖不到的重建方式)
        });
    }
})();
// ═══ 常驻分支悬浮条与前楼层分支切换（已抽离至 src/ui/branch-hud.js） ═══
const __branchHudUi = createBranchHudUi({
    ctx,
    settings,
    eventSource,
    event_types,
    csReallyGenerating,
    injectSettingsCss: () => injectSettingsCss(),
});
function __csHealStuckSwipeHide(force) { return __branchHudUi.healStuckSwipeHide(force); }
function __csBranchSwipeSweep() { return __branchHudUi.branchSwipeSweep(); }
function __csBranchSwipeOk(chatArr, id) { return __branchHudUi.branchSwipeOk(chatArr, id); }
function __csBranchHudUpdate() { return __branchHudUi.hudUpdate(); }

// ═══ 悬浮球、快捷浮窗与拓展菜单入口（已抽离至 src/ui/float-ball.js） ═══
const __floatBallUi = createFloatBallUi({
            toastrObj: toastr,
    settings,
    saveSettingsDebounced,
    ensurePanel: () => ensurePanel(),
    injectSettingsCss: () => injectSettingsCss(),
    openDiagReportDialog: () => openDiagReportDialog(),
});
const { CS_FLOAT_PAGES, csFloatPageEnabled, __csUpdateFloat, __csUpdateMenuEntries } = __floatBallUi;
jQuery(() => {



    // 页面加载完成直接挂载设置面板到 #extensions_settings（ST 标准扩展设置区）
    ensurePanel();
    __refreshCurRepoLine();
    if (Array.isArray(settings.floatPageKeys)) { delete settings.floatPageKeys; saveSettingsDebounced(); } // 0.12.15: 清理0.12.6旧存档, 防误导新入口
    __csUpdateFloat();
    __csUpdateMenuEntries();
    // 启动检查与磁盘版本自愈共用状态机；关闭自动更新仍可载入已安装的新版本。
    setTimeout(() => { csSelfUpdater.start().catch(e => console.warn('[chat-sync] 更新检查未完成', e)); }, 500);
    // 已配置则自动静默连接
    autoConnectIfConfigured();
    // 延迟注册 /chat-sync 命令（绕开 ST 1.18 循环依赖）
    registerSlashCommand();
    console.log('[st-chat-sync] v0.2 角色级多端同步插件加载完成，面板已挂载');
});

// ===================== 调试出口（真机 CDP 验证用） =====================
window.__stChatSyncDebug = {
    // ★0.13.49 前面楼层切换分支（探针/调试直驱）：撤掉注入（假证）/ 主动扫一遍
    setBranchSwipe(v) { return __branchHudUi.setBranchSwipe(v); },
    branchSwipeSweep() { return __csBranchSwipeSweep(); },
    branchSwipeOk(id) { return __csBranchSwipeOk(ctx().chat, Number(id)); },
    hudUpdate() { return __csBranchHudUpdate(); },
    hudTargetId() { return __branchHudUi.hudTargetId(); },
    Gitee,
    importCharFromCloud,
    pullCurrentCharacter,
    pushCurrentCharacter,
    pushCurrentChat,
    pullCurrentChat,
    pushAuto,
    pullAuto,
    pushAllCharacters,
    importAllCharacters,
    pushSelectedCharacters,
    importSelectedCharacters,
    deleteCharFromCloud,
    deleteChatsBothSides,
    exportChats,
    listCloudChatFiles,
    upsertCloudChatList,
    backupConfigToCloud,
    restoreConfigFromCloud,
    listConfigBackups,
    // 0.13.28 换设备（探针/调试直驱）：官方整包导出 → 分块上云 + 清单判据（纯函数）
    backupFullArchiveToCloud,
    csCurrentUserHandle,
    csFetchOfficialBackupZip,
    csArchiveFeedMeta,
    pushSelectedWorldbooks,
    importSelectedWorldbooks,
    deleteSelectedWorldbooks,
    listGlobalWorldbookNames,
    listCleanerRows,
    deleteChatsBothSides,
    // 分段存储直驱（测试/调试）
    getCloudChat,
    putCloudChat,
    getCloudChatSmart,
    mergeCloudChatList,
    uploadWorldFor: (...a) => __charChatAdapter().__uploadWorldFor(...a),
    planPartialDownload,
    // 0.13.27 抗抖动（测试/调试）：大卡读取器 + 网络旋钮（CF_NET 就是那个对象本身；e2e 用注入假超时）
    cardGetSmart: __cardGetSmart,
    cardPutSmart: __cardPutSmart,
    cfNetTuning: CF_NET,
    csReadBigText,
    get power_user_ref() { return power_user; }, // QA/调试: 官方导出对象(人设表)
    listUserPersonas,
    deleteSelectedUserPersonas,
    uploadUserPersonasToCloud,
    downloadUserPersonasFromCloud,
    getLocalConnPresetDebug: _getLocalConnPreset,
    stripPresetSensitiveFields,
    classifyChatDiff,
    decideImportMerge,
    readLocalChatMsgs,
    parseJsonlMessages,
    messageSignature,
    pullMergeCloudSuperset,
    getCharChatFileNames,
    currentChatFileName,
    getChatContent,
    getChatContentInfo,   // ★0.13.46：带上"服务端实际读到的行数/表头形态"的读数（探针/调试用）
    __csLocalChatFp,      // ★0.13.46：本地聊天指纹（两种头部口径 {a,b}；徽章"缺锚点回退"用的就是它 —— 探针可直驱核对约定）
    __chatLocalNewByMemory,   // ★0.13.55b：徽章「本地新」判据本体（探针用真实数据直驱）
    listCloudWorldbooks,
    // 0.13.0 卡级身份（QA/调试直驱，供同名卡 e2e 断言）
    __cardsLoad,
    __resolveCard,
    __cardsSave,
    __cardsDropCache,
    __cardIdForAvatar,
    __filterChatsForCard,
    deleteCardFromCloud,
    __cardBindOf,
    __entryOf,
    __parseCardKey,
    __cardKeyLocal,
    __cardKeyCloud,
    get cardBind() { return settings.cardBind || {}; },
    get cardPending() { return settings.cardPending || {}; },
    get pendingCardOps() { return settings.pendingCardOps || {}; },
    get pendingLegacyMaterializeOps() { return settings.pendingLegacyMaterializeOps || {}; },
    resumePendingCardOps,
    get cardMapDbg() { return __cardIdentity.getCardsCache(); },
    cardIdentity: __cardIdentity,
    syncEngine: __syncEngine,
    exportCharacter,
    importCharFromCloud,
    readHostWorld: __csReadHostWorld,
    worldInfoExistsOnServer,
    pushSelectedWorldbooks,
    importSelectedWorldbooks,
    pushCurrentChat,
    pullCurrentChat,
    // 分项配置同步
    _connPresetLocalNames,
    pushSelectedConnPresets,
    importSelectedConnPresets,
    deleteSelectedConnPresets,
    fetchSettingsJson,
    _themeLocalList,
    pushSelectedThemes,
    importSelectedThemes,
    deleteSelectedThemes,
    _regexLocalList,
    pushSelectedRegex,
    importSelectedRegex,
    deleteSelectedRegex,
    _userPersonaList,
    backupUserToCloud,
    restoreUserFromCloud,
    pushSelectedApiProfiles,
    importSelectedApiProfiles,
    deleteSelectedApiProfiles,
    get configItemRegistry() { return __configItemsAdapter().configItemRegistry; },
    get cfgDrivers() { return __configItemsAdapter().cfgDrivers; },
    setConfig(owner, repo, token) {
        if (owner !== undefined) settings.owner = owner;
        if (repo !== undefined) settings.repo = repo;
        if (token !== undefined) settings.token = token;
        settings.backend = ''; // M2-CF：setConfig 的语义 = "配 git 后端" ⇒ 顺手把后端切回三件套（防上一轮 CF 残留污染 git 套件）
        saveSettingsDebounced();
        return this.configured;
    },
    // M2-CF：e2e / 真机调试用（切到 CF 后端并清跨后端残留；不传的字段不动）
    setBackend(be, url, key, name) {
        settings.backend = (String(be || '') === 'cf') ? 'cf' : '';
        if (url !== undefined) settings.cfUrl = String(url || '');
        if (key !== undefined) settings.cfKey = String(key || '');
        if (name !== undefined) settings.cfName = String(name || '');
        csClearCaches();
        csSwitchBackendReset();
        saveSettingsDebounced();
        return this.configured;
    },
    get backend() { return String(settings.backend || ''); },
    get connSlots() { return Array.isArray(settings.connSlots) ? settings.connSlots : []; },
    get lastCloudShaMap() { return settings.lastCloudSha || {}; },
    // e2e 用：往"云路径键记忆"里塞脏值（验"换后端必须清残留"那把尺子）
    dirtyMemoryForTest() {
        settings.lastCloudSha = settings.lastCloudSha || {};
        settings.lastCloudSha['sync/残留测试/character.png'] = 'aaaa';
        settings.lastLocalMTime = settings.lastLocalMTime || {};
        settings.lastLocalMTime['sync/残留测试/character.png'] = 1;
        settings.cardPending = settings.cardPending || {};
        settings.cardPending['残留测试'] = { '残留卡': { reason: 'x', ts: 1 } };
        return { sha: Object.keys(settings.lastCloudSha).length, pend: Object.keys(settings.cardPending).length };
    },
    autoConnectIfConfigured,
    // M2-CF-DBG：e2e 用（快照/恢复连接配置，跑完把副本 restore 回原样，防污染 git 套件）
    get cfg() { return { backend: settings.backend || '', cfUrl: settings.cfUrl || '', cfKey: settings.cfKey || '', cfName: settings.cfName || '', owner: settings.owner || '', repo: settings.repo || '', token: settings.token || '', server: settings.server || '', ghBatchCommit: settings.ghBatchCommit }; },
    applyCfg(o) {
        for (const k of ['backend', 'cfUrl', 'cfKey', 'cfName', 'owner', 'repo', 'token', 'server']) if (o && o[k] !== undefined) settings[k] = o[k];
        if (o && o.ghBatchCommit !== undefined) settings.ghBatchCommit = o.ghBatchCommit === 'auto' ? 'auto' : Boolean(o.ghBatchCommit);
        csClearCaches();
        saveSettingsDebounced();
        return this.cfg;
    },
    setGhBatchCommit(v) { settings.ghBatchCommit = v === 'auto' ? 'auto' : Boolean(v); csClearCaches(); saveSettingsDebounced(); return settings.ghBatchCommit; },
    get ghBatchCommit() { return settings.ghBatchCommit; },
    CONFIG_KEEP_KEYS,
    get backendName() { return csPlatformName(); },
    cardChunkChars: CARD_CHUNK_CHARS,
    githubCardSingleMaxBytes: GITHUB_CARD_SINGLE_MAX_BYTES,
    decodedBase64ByteLength,
    csCfgEncode, csCfgDecode, csClearCaches, csConfigured, csIsCF, csCfShaOnly, cloudShaMap, CFBackend, GitBackend, GitHubBatch,
    SyncError, classifyError, recordDiag, getDiagLog, clearDiagLog, DIAG_MAX, ensurePanel,
    getNetStats, resetNetStats,
    get selfUpdaterFolder() { return __panelUi().csSelfUpdater?.folder || ''; },
    formatDiagReport: () => formatDiagReport([settings.token, settings.cfKey]),
    buildFullDiagReport,
    copyFullDiagReport,
    openDiagReportDialog,
    // 基准开关: true→exportChats 阶段A 降级纯串行(读+决策逐条), 仅并发基准用, 默认关
    setBenchSerial(v) { settings.__benchSerial = !!v; saveSettingsDebounced(); return settings.__benchSerial; },
    // 调试: 强制设置生成标志(测试补楼写回时若 __csGenerating 误卡真可清) —— 仅供测试, 平时勿用
    setGenerating(v) { __syncEngine.setGeneratingFlag(!!v); return __syncEngine.isGeneratingFlag(); },
    get generating() { return __syncEngine.isGeneratingFlag(); },
    get benchSerial() { return Boolean(settings.__benchSerial); },
    // 调试：同步冲突抉择 / 进度条
    resolveUploadConflict,
    beginBatchProgress,
    updateBatchProgress,
    endBatchProgress,
    showBusy,
    hideBusy,
    get busy() { return __syncEngine.isBusy(); },
    getAvatarFor,
    deleteLocalCharacter,
    deleteCharFromCloud,
    get currentCharName() { return currentCharName(); },
    get configured() { return csConfigured(); },
    get lastImport() { return diag.lastRun; },
    chatState(charName) { return chatStateSnapshot(charName || currentCharName() || ''); },
    async loadChat(realFileName, charIdx) { return loadImportedChat(realFileName, charIdx); },
    // 调试：查云端卡 b64 是否完整 → 构建 File → 走 /api/characters/import，报告每步真实结果
    async debugCardImport(charName) {
        const out = { charName };
        try {
            const cardCloud = await __cardGetSmart(`sync/${charName}`);
            out.cloudExists = Boolean(cardCloud?.b64);
            out.b64Len = cardCloud?.b64 ? cardCloud.b64.length : 0;
            if (!cardCloud?.b64) { out.b64Len = 0; return { ...out, ok: false, err: 'no cloud card b64' }; }
            const file = base64ToFile(cardCloud.b64, `${charName}.png`, 'image/png');
            out.fileSize = file.size;
            const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
            out.fileHeadHex = Array.from(head).map(b => b.toString(16).padStart(2, '0')).join('');
            const buf = new Uint8Array(await file.arrayBuffer());
            out.hasCharaChunk = new TextDecoder('latin1').decode(buf).includes('chara');
            const fd = new FormData();
            fd.append('avatar', file);
            fd.append('file_type', 'png');
            fd.append('user_name', getContext().name1);
            out.user_name = getContext().name1;
            const res = await fetch('/api/characters/import', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: fd, cache: 'no-cache' });
            out.httpStatus = res.status;
            const j = await res.json().catch(() => null);
            out.file_name = j?.file_name;
            out.respSpec = j?.character?.spec;
            out.respDescLen = (j?.character?.data?.description || '').length;
            out.respFirstMesLen = (j?.character?.data?.first_mes || '').length;
            return { ...out, ok: true };
        } catch (e) { return { ...out, ok: false, err: String(e && e.stack || e) }; }
    },
};
