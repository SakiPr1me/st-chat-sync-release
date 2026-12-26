// 角色卡 + 绑定世界书 + 聊天同步编排适配器（含大卡分块、版本化不可变发布/恢复、整包与选中导入、TT 原生导入、单聊/全角色编排）
// 完整保留关口①（15 轮）与关口②（21 轮）独立审计验收通过的全部并发、恢复与防污染保护机制。

import { SyncError, classifyError, recordDiag } from '../shared/errors.js?b=0.15.4';
import {
    gitBlobSha,  jsonStableString, stripCardRuntime as __csStripCardRuntime,
} from '../shared/codec.js?b=0.15.4';
import { EXTENSION_NAME as extensionName, PLUGIN_VERSION } from '../shared/state.js?b=0.15.4';
import { manifestPathOf } from '../core/chat-storage.js?b=0.15.4';
import {
    localChatDigest, parseJsonlMessages, parseHeader, ensureChatJsonlHeader, serializeChatJsonl,
    __csFloorCount, messageSignature, classifyChatDiff, __csAdoptCloudGreeting,
    decideImportMerge, mergeOpenChatTail, buildCloudUploadText, buildBranchMergedTailMsg,
} from '../core/chat-merge.js?b=0.15.4';
import {
    stemOf as __stemOf, cardIdGen as __cardIdGen, entryPath as __entryPath,
    cardFileOf as __cardFileOf, entryOf as __entryOf, cardShaOfB64 as __cardShaOfB64,
} from '../core/card-identity.js?b=0.15.4';
import { csMapLimit } from '../core/sync-engine.js?b=0.15.4';
import { isBatchFallbackableError, isBatchAmbiguousError } from '../transport/github-batch.js?b=0.15.4';

export const CARD_CHUNK_CHARS = 640 * 1024; // base64 字符数/块(API body 限额内，非 GitHub 单文件上限)
export const GITHUB_CARD_SINGLE_MAX_BYTES = 16 * 1024 * 1024; // GitHub 单文件原始二进制上限（16 MiB）

export function decodedBase64ByteLength(cleanB64) {
    const s = String(cleanB64 || '').replace(/\s/g, '');
    if (!s.length) return 0;
    let pad = 0;
    if (s.endsWith('==')) pad = 2;
    else if (s.endsWith('=')) pad = 1;
    return Math.max(0, Math.floor((s.length * 3) / 4) - pad);
}

export function createCharChatAdapter(deps) {
    const {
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
        csSumToast,
        csPopupChoice: __csPopupChoice,
        getChatContentInfo,
        getChatContent,
        csMarkChatSynced: __csMarkChatSynced,
        csMarkCloudMsgShaAsync: __csMarkCloudMsgShaAsync,
        csWriteConc,
        csBeautifyFloors: __csBeautifyFloors,
        csShortList,
        escapeHtml,
        setStatus,
        csTryBusy: __csTryBusy,
        csReleaseBusy: __csReleaseBusy,
        showBusy,
        hideBusy,
        beginBatchProgress: __beginBatchProgressDep,
        updateBatchProgress: __updateBatchProgressDep,
        endBatchProgress: __endBatchProgressDep,
        csConfirm,
        invalidateSettingsJsonCache: __invalidateSettingsJsonCache,
        resolveUploadConflict,
        csCloudChatRevision: __csCloudChatRevision,
        preResolveUploadConflicts,
        base64ToFile,
        shouldAuto,
        updateCurrentCharDisplay,
        importCharacterChat,
        redisplayChat,
        csExtractPng: __csExtractPng,
        issueCollector: __issueCollector,
        syncEngine: __syncEngine,
        recheckCache: __recheckCache,
        csIsCF,
        csConfigured,
        csReadBigText,
        csCfShaOnly,
        cloudShaMap,
        getCloudChat,
        getCloudChatSmart,
        putCloudChat,
        putNewChatGroup,
        syncMapFor,
        localNameOf,
        setLocalName,
        cloudPathOfLocal,
        planPushTargets,
        listCloudChatFiles,
        mergeCloudChatList,
        upsertCloudChatList,
        saveCloudChatCopy,
        cardsNamed: __cardsNamed,
        charByAvatar: __charByAvatar,
        getAvatarFor,
        cardBindSet: __cardBindSet,
        cardBindClear: __cardBindClear,
        cardPendingMark: __cardPendingMark,
        cardPendingClear: __cardPendingClear,
        cardsLoad: __cardsLoad,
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
        eventSource,
        event_types,
        saveSettingsDebounced,
        saveSettings,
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
        fetchImpl,
        toastrObj,
    } = deps;

    const fetch = typeof fetchImpl === 'function' ? fetchImpl : ((...a) => globalThis.fetch(...a));
    const toastr = toastrObj || (typeof globalThis !== 'undefined' && globalThis.toastr) || {
        info() {}, success() {}, warning() {}, error() {},
    };
    const beginBatchProgress = typeof __beginBatchProgressDep === 'function' ? __beginBatchProgressDep : (() => null);
    const updateBatchProgress = typeof __updateBatchProgressDep === 'function' ? __updateBatchProgressDep : (() => {});
    const endBatchProgress = typeof __endBatchProgressDep === 'function' ? __endBatchProgressDep : (() => {});

    // ── 角色卡大文件分块存储 ──
    // 小卡(≤~700KB 原始)→单文件 character.png(与旧格式兼容); 大卡→ base64 切片存 <名>.parts/part-N + manifest
    // 目的: 绕过 GitHub contents API 单文件 1MB 限制(Gitee 同样适用, 减少大请求)
    // CARD_CHUNK_CHARS exported at module top-level

    function __isCardConflictErr(e) {
        if (!e) return false;
        if (e.code === 'CARD_LEGACY_V1_MIGRATION_BLOCKED' || e.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') return false;
        if (e.category === 'conflict' || e.status === 409) return true;
        return /conflict|already exists|409/i.test(String(e.message || e));
    }

    // 严格校验是否遇到未来未知版本的角色卡清单（v > 2）：所有上传、镜像修复、旧代回收、空态清理共用的保守拒写防线！
    function __assertNotUnsupportedManifestText(rawContent) {
        if (typeof rawContent !== 'string' || !rawContent.trim()) return;
        let man;
        try { man = JSON.parse(rawContent); } catch { return; }
        if (man && typeof man === 'object' && !Array.isArray(man) && typeof man.v === 'number' && Number.isFinite(man.v) && man.v > 2) {
            throw new SyncError(`云端角色卡使用了更新版本（v${man.v}）的存储格式，当前插件版本无法识别，已停止覆盖写入；请先升级插件后再同步`, {
                category: 'validation', code: 'CARD_MANIFEST_UNSUPPORTED_VERSION',
            });
        }
    }

    // 严格解析角色卡分块清单：区分 404（由调用方判 null）、未来未知版本（v > 2）、空/损坏清单、合法 v1 与字段完整的 v2！
    function __parseCardManifestStrict(rawContent) {
        if (typeof rawContent !== 'string' || !rawContent.trim()) {
            throw new SyncError('角色卡分块清单为空或损坏', { category: 'integrity', code: 'CARD_MANIFEST_EMPTY' });
        }
        let man;
        try { man = JSON.parse(rawContent); } catch (e) {
            throw new SyncError(`角色卡分块清单损坏：${e.message || e}`, { category: 'integrity', code: 'CARD_MANIFEST_CORRUPT' });
        }
        if (!man || typeof man !== 'object' || Array.isArray(man)) {
            throw new SyncError('角色卡分块清单格式无效', { category: 'integrity', code: 'CARD_MANIFEST_INVALID' });
        }
        if (typeof man.v === 'number' && Number.isFinite(man.v) && man.v > 2) {
            throw new SyncError(`云端角色卡使用了更新版本（v${man.v}）的存储格式，当前插件版本无法识别，已停止覆盖写入；请先升级插件后再同步`, {
                category: 'validation', code: 'CARD_MANIFEST_UNSUPPORTED_VERSION',
            });
        }
        if (!Number.isInteger(man.chunks) || man.chunks <= 0) {
            throw new SyncError('角色卡分块清单缺少有效分块数', { category: 'integrity', code: 'CARD_MANIFEST_INVALID' });
        }
        if (!Number.isInteger(man.chars) || man.chars <= 0) {
            throw new SyncError('角色卡分块清单缺少有效长度校验字段', { category: 'integrity', code: 'CARD_MANIFEST_INVALID' });
        }
        const isV2Shape = man.v !== undefined || man.partPrefix !== undefined || man.sha !== undefined;
        if (isV2Shape) {
            if (man.v !== 2) {
                throw new SyncError(`不支持的角色卡分块清单版本：${man.v}`, { category: 'integrity', code: 'CARD_MANIFEST_INVALID' });
            }
            if (typeof man.partPrefix !== 'string' || !/^[a-z0-9_-]+$/i.test(man.partPrefix)) {
                throw new SyncError('角色卡 v2 清单缺少合法的版本前缀', { category: 'integrity', code: 'CARD_MANIFEST_INVALID_PREFIX' });
            }
            if (typeof man.sha !== 'string' || !/^[a-f0-9]{40}$/i.test(man.sha)) {
                throw new SyncError('角色卡 v2 清单缺少合法的校验摘要', { category: 'integrity', code: 'CARD_MANIFEST_MISSING_HASH' });
            }
            return { v: 2, chunks: man.chunks, chars: man.chars, partPrefix: man.partPrefix, sha: man.sha.toLowerCase() };
        }
        return { v: 1, chunks: man.chunks, chars: man.chars, partPrefix: '', sha: '' };
    }

    // 统一旧版 v1 固定分块迁移保护（单卡 __cardPutSmart、多卡首次物化 __legacyMaterialize、已有索引主卡写前共同调用）：
    // - 按源/目标路径实时解析 .manifest.json，若为合法旧版 v1（v === 1 && !partPrefix）且命中禁止自动迁移范围（storeAsSingle 或 GitHub），
    //   在任何物化副本、建索引、发新代或删块之前零写入拒绝！
    // - 不使用 status: 409，避免被 __isCardConflictErr 误判为「被新主卡取代」而静默清除待办！
    function __assertNotBlockedLegacyV1Manifest(rawContent, manifestPath, opts = {}) {
        if (typeof rawContent !== 'string' || !rawContent.trim()) return null;
        __assertNotUnsupportedManifestText(rawContent);
        let parsed = null;
        try {
            parsed = __parseCardManifestStrict(rawContent);
        } catch (e) {
            if (e && e.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') throw e;
            return null;
        }
        const isGithubBackend = Boolean(typeof Gitee.isGithub === 'function' && Gitee.isGithub());
        const blockForSingle = Boolean(opts && opts.storeAsSingle);
        if (parsed && parsed.v === 1 && !parsed.partPrefix && (blockForSingle || isGithubBackend)) {
            recordDiag('warn', 'card.legacyV1Guard', '检测到云端旧版 v1 固定分块角色卡，已保守中止自动迁移以防并发误删或双端分叉', {
                storeAsSingle: blockForSingle,
                isGithub: isGithubBackend,
            });
            throw new SyncError(
                '云端该角色卡为旧版（0.13.68 及更早）固定分块格式，为防止与旧客户端并发写入时误删共享分块或造成双端版本不一致，当前版本暂不支持自动迁移发布（保留完整读取与导入）；请待所有设备升级后再迁移，或等待后续原子批量提交版本',
                {
                    category: 'validation',
                    code: 'CARD_LEGACY_V1_MIGRATION_BLOCKED',
                    path: manifestPath,
                },
            );
        }
        return parsed;
    }

    async function __assertPathNotBlockedLegacyV1(filePath, opts = {}) {
        const singlePath = __cardFileOf(filePath);
        const manifestPath = `${singlePath}.manifest.json`;
        const curMan = await Gitee.getText(manifestPath);
        if (curMan && curMan.content) {
            return __assertNotBlockedLegacyV1Manifest(curMan.content, manifestPath, opts);
        }
        return null;
    }

    // 统一严格判定云端清单是否明确未引用 targetPrefix：
    // - 清单缺失 => safeToClean: true
    // - 未来未知版本 (v > 2) => 抛 CARD_MANIFEST_UNSUPPORTED_VERSION（严禁删块或撤销！）
    // - 清单损坏/不可解析/无正文 => safeToClean: false（无法证明未引用，保守保全！）
    // - 严格解析后 partPrefix === targetPrefix => safeToClean: false（仍在使用，严禁误删！）
    // - 严格解析为合法 v1 或合法 v2 且 partPrefix !== targetPrefix => safeToClean: true
    function __checkManifestPrefixCleanable(manifestObj, targetPrefix) {
        if (manifestObj === null || manifestObj === undefined) {
            return { safeToClean: true, referenced: false, reason: 'absent' };
        }
        if (typeof manifestObj.content !== 'string') {
            return { safeToClean: false, referenced: true, reason: 'missing_content' };
        }
        __assertNotUnsupportedManifestText(manifestObj.content);
        let parsed = null;
        try {
            parsed = __parseCardManifestStrict(manifestObj.content);
        } catch (e) {
            if (e && e.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') throw e;
            return { safeToClean: false, referenced: true, reason: 'corrupt_manifest' };
        }
        if (parsed.partPrefix === targetPrefix) {
            return { safeToClean: false, referenced: true, reason: 'same_prefix' };
        }
        return { safeToClean: true, referenced: false, reason: 'different_prefix' };
    }

    // 严格按精确代次边界匹配分块文件名（彻底杜绝 startsWith(prefix) 在嵌套前缀如 P 与 P+'peer-' 间跨代误删）：
    // - 已知 expectedChunks > 0：仅接受精确集合 `{prefix}part-0000` .. `{prefix}part-(N-1)`；
    // - 兼容旧待办（未记录 partChunks）：仅接受剥离精确 prefix 后完整匹配规范编号 `^part-(?:\d{4}|[1-9]\d{4,})$` 的文件名。
    function __buildExactCardPartMatcher(prefix, expectedChunks = 0) {
        const pfx = String(prefix || '');
        const n = Number.isInteger(expectedChunks) && expectedChunks > 0 ? expectedChunks : 0;
        if (n > 0) {
            const exactNames = new Set();
            for (let i = 0; i < n; i++) exactNames.add(`${pfx}part-${String(i).padStart(4, '0')}`);
            return (name) => exactNames.has(String(name || ''));
        }
        return (name) => {
            const s = String(name || '');
            if (!s.startsWith(pfx)) return false;
            return /^part-(?:\d{4}|[1-9]\d{4,})$/.test(s.slice(pfx.length));
        };
    }

    async function __cleanupCardVersionParts(partsDir, manifestText, opts = {}) {
        try {
            const oldMan = __parseCardManifestStrict(manifestText);
            const manifestPath = (opts && opts.manifestPath)
                || String(partsDir || '').replace(/\.parts$/i, '.manifest.json');
            // 1) 清理前必须实时核对当前云端清单是否仍引用同前缀（含旧版 v1 空前缀 ''！）；
            //    若当前清单重新出现同前缀、损坏、未来版本或回读失败，立即停止清理，0 误删！
            const curMan = await Gitee.getText(manifestPath);
            const refCheck = __checkManifestPrefixCleanable(curMan, oldMan.partPrefix);
            if (!refCheck.safeToClean) {
                return { ok: false, skipped: true, reason: refCheck.reason };
            }
            const pinnedParts = (opts && opts.pinnedParts instanceof Map) ? opts.pinnedParts : null;
            const isGithubBackend = Boolean(typeof Gitee.isGithub === 'function' && Gitee.isGithub());
            // 对可复用的旧版 v1 固定分块名（partPrefix === ''）：
            // - GitHub 无跨文件原子提交时一律禁止回收，彻底关闭与旧客户端并发共享分块误删窗口；
            // - 其余后端也必须凭迁移前锁定的原版本快照 SHA 条件删除，无快照则保守保留！
            if (!oldMan.partPrefix && (isGithubBackend || !pinnedParts)) {
                return { ok: false, skipped: true, reason: isGithubBackend ? 'legacy_v1_cleanup_blocked_github' : 'unpinned_legacy_v1' };
            }
            const isOwnPartName = __buildExactCardPartMatcher(oldMan.partPrefix, oldMan.chunks);
            const listed = (await Gitee.listEntries(partsDir, { fresh: true })).filter((e) => e && e.type === 'file' && isOwnPartName(e.name));
            if (listed.length) {
                // 列举完成后、首删前再次核实实时清单，关闭查清单与列目录之间重新引用同前缀的竞争窗口！
                const postListMan = await Gitee.getText(manifestPath);
                const postListCheck = __checkManifestPrefixCleanable(postListMan, oldMan.partPrefix);
                if (!postListCheck.safeToClean) {
                    return { ok: false, skipped: true, reason: postListCheck.reason };
                }
            }
            let deleted = 0;
            let deleteFailed = 0;
            let skippedMismatch = 0;
            for (const x of listed) {
                let delSha = x.sha;
                if (pinnedParts) {
                    const expectedSha = pinnedParts.get(x.name);
                    if (!expectedSha || String(x.sha || '') !== String(expectedSha)) {
                        skippedMismatch++;
                        continue; // 该文件名已被另一端覆盖为新版本（SHA 已变）⇒ 绝不误删！
                    }
                    delSha = expectedSha;
                }
                try {
                    await Gitee.deleteFile(x.path, delSha, 'remove superseded card chunk', { requireConditional: true });
                    deleted++;
                } catch {
                    deleteFailed++;
                }
            }
            return { ok: skippedMismatch === 0 && deleteFailed === 0, deleted, deleteFailed, skippedMismatch };
        } catch {
            return { ok: false, skipped: true, reason: 'cleanup_error' };
        }
    }

    async function __readCardAuthoritySha(filePath) {
        const man = await Gitee.getText(`${filePath}.manifest.json`);
        if (man !== null && man !== undefined) {
            const parsed = __parseCardManifestStrict(man.content);
            if (parsed.sha) return parsed.sha;
            const got = await __cardGetSmart(filePath);
            return got && got.b64 ? await __cardShaOfB64(got.b64) : '';
        }
        const single = await csCfShaOnly(filePath, () => Gitee.getBase64(filePath));
        return (single && single.sha) || '';
    }

    // 核验云端角色卡存储对象（单文件或分块）的实际内容摘要是否与 expectedSha 一致：
    // - 优先使用清单 sha 或单文件真实 Git blob sha（0 额外下载）；
    // - 若单文件响应已自带 b64（≤1 MiB 或合成模拟后端），在 sha 不匹配时再按内容计算校验摘要，避免将合成 mock SHA 误判为分叉，同时绝不放过任何真实内容差异！
    async function __readCardContentMatchesSha(filePath, expectedSha) {
        const want = String(expectedSha || '').trim().toLowerCase();
        if (!want) return false;
        const man = await Gitee.getText(`${filePath}.manifest.json`);
        if (man !== null && man !== undefined) {
            const parsed = __parseCardManifestStrict(man.content);
            if (parsed.sha) return String(parsed.sha).toLowerCase() === want;
            const got = await __cardGetSmart(filePath);
            if (!got || !got.b64) return false;
            return String(await __cardShaOfB64(got.b64)).toLowerCase() === want;
        }
        const single = await csCfShaOnly(filePath, () => Gitee.getBase64(filePath));
        if (!single || !single.sha) return false;
        if (String(single.sha).toLowerCase() === want) return true;
        if (single.b64) {
            return String(await __cardShaOfB64(single.b64)).toLowerCase() === want;
        }
        return false;
    }

    function __csCardBackendSig() {
        if (csIsCF()) return 'cf|' + String(settings.cfUrl || '').trim();
        return 'git|' + String(settings.server || '').trim() + '|' + String(settings.owner || '').trim() + '|' + String(settings.repo || '').trim();
    }

    let __csCardPendingSeq = 0;
    function __csNextCardPendingNonce() {
        __csCardPendingSeq += 1;
        return `${Date.now().toString(36)}-${__csCardPendingSeq.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }

    function __csPendingCardOpMatches(actual, expected) {
        if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
        if (String(actual.saveNonce || '') !== String(expected.saveNonce || '')) return false;
        if (String(actual.stage || '') !== String(expected.stage || '')) return false;
        if (String(actual.charName || '') !== String(expected.charName || '')) return false;
        if (String(actual.cardId || '') !== String(expected.cardId || '')) return false;
        if (String(actual.avatarStem || '') !== String(expected.avatarStem || '')) return false;
        if (String(actual.ver || '') !== String(expected.ver || '')) return false;
        if (String(actual.file || '') !== String(expected.file || '')) return false;
        if (String(actual.worldFile || '') !== String(expected.worldFile || '')) return false;
        if (String(actual.sha || '') !== String(expected.sha || '')) return false;
        if (String(actual.prevFile || '') !== String(expected.prevFile || '')) return false;
        if (String(actual.prevVer || '') !== String(expected.prevVer || '')) return false;
        if (String(actual.prevSha || '') !== String(expected.prevSha || '')) return false;
        if ((Number(actual.prevFenceEpoch) || 0) !== (Number(expected.prevFenceEpoch) || 0)) return false;
        if ((Number(actual.prevCreateFenceEpoch) || 0) !== (Number(expected.prevCreateFenceEpoch) || 0)) return false;
        const actPreds = Array.isArray(actual.allowedPredecessorVers) ? actual.allowedPredecessorVers.map((x) => String(x || '')) : [];
        const expPreds = Array.isArray(expected.allowedPredecessorVers) ? expected.allowedPredecessorVers.map((x) => String(x || '')) : [];
        if (actPreds.length !== expPreds.length || actPreds.some((v, i) => v !== expPreds[i])) return false;
        if (Boolean(actual.hadOrigin) !== Boolean(expected.hadOrigin)) return false;
        if (Boolean(actual.isPrimary) !== Boolean(expected.isPrimary)) return false;
        if (Boolean(actual.forceVersioned) !== Boolean(expected.forceVersioned)) return false;
        if (String(actual.singlePath || '') !== String(expected.singlePath || '')) return false;
        if (String(actual.manifestPath || '') !== String(expected.manifestPath || '')) return false;
        if (String(actual.manifestSha || '') !== String(expected.manifestSha || '')) return false;
        if (String(actual.manifestCommitId || '') !== String(expected.manifestCommitId || '')) return false;
        if (String(actual.manifestContent || '') !== String(expected.manifestContent || '')) return false;
        if (String(actual.partPrefix || '') !== String(expected.partPrefix || '')) return false;
        if ((Number(actual.partChunks) || 0) !== (Number(expected.partChunks) || 0)) return false;
        if (Boolean(actual.manifestDeleteAttempted) !== Boolean(expected.manifestDeleteAttempted)) return false;
        if (Boolean(actual.manifestDeleted) !== Boolean(expected.manifestDeleted)) return false;
        const actPartShas = (actual.partShas && typeof actual.partShas === 'object' && !Array.isArray(actual.partShas)) ? actual.partShas : null;
        const expPartShas = (expected.partShas && typeof expected.partShas === 'object' && !Array.isArray(expected.partShas)) ? expected.partShas : null;
        const actPartKeys = actPartShas ? Object.keys(actPartShas) : [];
        const expPartKeys = expPartShas ? Object.keys(expPartShas) : [];
        if (actPartKeys.length !== expPartKeys.length) return false;
        for (const pk of expPartKeys) {
            if (!actPartShas || !Object.prototype.hasOwnProperty.call(actPartShas, pk)) return false;
            if (String(actPartShas[pk] || '') !== String(expPartShas[pk] || '')) return false;
        }
        if (Boolean(actual.hadPrevSingle) !== Boolean(expected.hadPrevSingle)) return false;
        if (String(actual.prevSingleSha || '') !== String(expected.prevSingleSha || '')) return false;
        if (Boolean(actual.preCommitOrphanOnly) !== Boolean(expected.preCommitOrphanOnly)) return false;
        if (Boolean(actual.isLegacyMaterialize) !== Boolean(expected.isLegacyMaterialize)) return false;
        if (String(actual.origSingleSha || '') !== String(expected.origSingleSha || '')) return false;
        if (String(actual.origManifestSha || '') !== String(expected.origManifestSha || '')) return false;
        if (String(actual.expectedMode || '') !== String(expected.expectedMode || '')) return false;
        const actPin = actual.pinnedMirrorCleanup || null;
        const expPin = expected.pinnedMirrorCleanup || null;
        if (Boolean(actPin) !== Boolean(expPin)) return false;
        if (actPin && expPin) {
            if (String((actPin.manifest && actPin.manifest.sha) || '') !== String((expPin.manifest && expPin.manifest.sha) || '')) return false;
            if (String((actPin.single && actPin.single.sha) || '') !== String((expPin.single && expPin.single.sha) || '')) return false;
            const ap = Array.isArray(actPin.parts) ? actPin.parts : [];
            const ep = Array.isArray(expPin.parts) ? expPin.parts : [];
            if (ap.length !== ep.length || ap.some((x, i) => String(x?.path || '') !== String(ep[i]?.path || '') || String(x?.sha || '') !== String(ep[i]?.sha || ''))) return false;
        }
        return true;
    }

    // 统一版本资格判定（发布方 mutateCardsIndex、异常收尾 catch、作废栅栏 __csFenceUnappliedCardPublish、恢复回收 resumePendingCardOps 共用唯一纯函数）：
    //   - 'winner'            : 本任务 ver 已在权威索引中生效，严禁删正文，应向前完成清理旧代与镜像补齐；
    //   - 'eligible_update'   : 原卡仍停在本任务写前完整快照（含 fenceEpoch），在途提交/逻辑重试仍可能生效；
    //   - 'eligible_create'   : 尚无同 cardId 条目且 createFenceEpoch 未推进，在途首次新建仍可能生效；
    //   - 'eligible_takeover' : 云端刚落地的正是本同头像重试允许接替的未决前驱（allowedPredecessorVers）且未作废，在途接替仍可能生效；
    //   - 'dead'              : 已永久失效（跨作废代数 / 他端换代或删除 / 被新版取代），且因删卡递增 createFenceEpoch 与永不删空 cards.json 保证单调不可逆！
    function __csEvalCardTaskEligibility(idx, task) {
        if (!task || typeof task !== 'object') return 'dead';
        const cards = (idx && Array.isArray(idx.cards)) ? idx.cards : [];
        const cur = cards.find((c) => c && c.id === task.cardId) || null;
        if (cur && task.ver && cur.ver === task.ver && (!task.sha || !cur.sha || cur.sha === task.sha)) {
            return 'winner';
        }
        if (task.hadOrigin) {
            if (!cur) return 'dead';
            const originMatch = String(cur.file || '') === String(task.prevFile || '')
                && String(cur.sha || '') === String(task.prevSha || '')
                && String(cur.updated || '') === String(task.prevUpdated || '')
                && String(cur.world || '') === String(task.prevWorld || '')
                && String(cur.ver || '') === String(task.prevVer || '')
                && String(cur.deleting || '') === String(task.prevDeleting || '')
                && (Number(cur.fenceEpoch) || 0) === (Number(task.prevFenceEpoch) || 0);
            return originMatch ? 'eligible_update' : 'dead';
        }
        const curCreateEp = Number((idx && idx.createFenceEpoch) || 0);
        if (curCreateEp !== (Number(task.prevCreateFenceEpoch) || 0)) return 'dead';
        if (!cur) return 'eligible_create';
        const allowed = Array.isArray(task.allowedPredecessorVers) ? task.allowedPredecessorVers : [];
        if (cur.ver && allowed.includes(String(cur.ver))) {
            if ((Number(cur.fenceEpoch) || 0) > 0) return 'dead';
            return 'eligible_takeover';
        }
        return 'dead';
    }

    // 仅退休「本任务确凿的因果前驱」镜像待办（rec.stage === 'mirror_syncing' && rec.ver === prevVer）：
    // 严禁按 ver !== winnerVer 泛扫同卡其它任务，严禁删除任何其它任务的正文文件或 index_committing 待办！
    async function __csRetireCausalPredecessorMirrorOp(charName, cardId, prevVer) {
        const pv = String(prevVer || '');
        if (!pv) return;
        const bag = settings && settings.pendingCardOps;
        if (!bag || typeof bag !== 'object') return;
        const predKey = `${charName}#${cardId}#${pv}`;
        const rec = bag[predKey];
        if (rec && typeof rec === 'object' && rec.stage === 'mirror_syncing' && String(rec.ver || '') === pv) {
            await __csClearCardPendingOp(predKey, pv);
        }
    }

    // 经同一权威提交点 cards.json 为结果不明的在途发布递增单调作废代数（entry.fenceEpoch++ / createFenceEpoch++ 与 rev++）：
    // - 与发布方共用 __csEvalCardTaskEligibility：
    //   · 'winner'            → 返回 winner_applied，严禁删正文，转入向前补齐镜像；
    //   · 'dead'              → 不动第三方索引，返回 fenced 或 superseded；
    //   · 'eligible_update'   → 递增 cur.fenceEpoch++；
    //   · 'eligible_create'   → 递增 merged.createFenceEpoch++；
    //   · 'eligible_takeover' → 同时递增 cur.fenceEpoch++ 与 merged.createFenceEpoch++，彻底封死针对前驱的接替与首次新建路径！
    async function __csFenceUnappliedCardPublish(charName, task) {
        let outcome = 'fenced';
        let latestIdx = null;
        const resIdx = await __mutateCardsIndex(charName, (fresh) => {
            const merged = fresh || { v: 1, primary: '', cards: [], chatOwners: {} };
            const cur = (merged.cards || []).find((c) => c && c.id === task.cardId) || null;
            const elig = __csEvalCardTaskEligibility(merged, task);
            if (elig === 'winner') {
                outcome = 'winner_applied';
                latestIdx = merged;
                return null;
            }
            if (elig === 'dead') {
                const allowed = Array.isArray(task && task.allowedPredecessorVers) ? task.allowedPredecessorVers : [];
                const onlyEpochAdvanced = Boolean(
                    (task && task.hadOrigin && cur
                        && String(cur.file || '') === String(task.prevFile || '')
                        && String(cur.sha || '') === String(task.prevSha || '')
                        && String(cur.ver || '') === String(task.prevVer || '')
                        && (Number(cur.fenceEpoch) || 0) > (Number(task.prevFenceEpoch) || 0))
                    || (task && !task.hadOrigin && !cur && (Number(merged.createFenceEpoch) || 0) > (Number(task.prevCreateFenceEpoch) || 0))
                    || (task && !task.hadOrigin && cur && cur.ver && allowed.includes(String(cur.ver))
                        && ((Number(cur.fenceEpoch) || 0) > 0 || (Number(merged.createFenceEpoch) || 0) > (Number(task.prevCreateFenceEpoch) || 0)))
                );
                outcome = onlyEpochAdvanced ? 'fenced' : 'superseded';
                latestIdx = merged;
                return null;
            }
            if (elig === 'eligible_update') {
                cur.fenceEpoch = (Number(cur.fenceEpoch) || 0) + 1;
            } else if (elig === 'eligible_create') {
                merged.createFenceEpoch = (Number(merged.createFenceEpoch) || 0) + 1;
            } else if (elig === 'eligible_takeover') {
                cur.fenceEpoch = (Number(cur.fenceEpoch) || 0) + 1;
                merged.createFenceEpoch = (Number(merged.createFenceEpoch) || 0) + 1;
            }
            outcome = 'fenced';
            return merged;
        });
        return { outcome, idx: resIdx || latestIdx };
    }

    async function __csReadPersistedSyncSettings() {
        let r;
        try {
            r = await fetch('/api/settings/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({}),
                cache: 'no-store',
            });
        } catch (readErr) {
            throw new SyncError(`回读酒馆已保存设置失败，无法确认待办已落盘：${String((readErr && readErr.message) || readErr)}`, {
                category: 'persistence', code: 'SETTINGS_READBACK_FAILED', cause: readErr,
            });
        }
        if (!r || !r.ok) {
            throw new SyncError(`回读酒馆已保存设置失败（HTTP ${r ? r.status : 'unknown'}），无法确认待办已落盘`, {
                category: 'persistence', code: 'SETTINGS_READBACK_HTTP_ERROR',
            });
        }
        let raw;
        try {
            raw = await r.json();
        } catch (jsonErr) {
            throw new SyncError('回读酒馆设置响应解析失败，无法确认待办已落盘', {
                category: 'persistence', code: 'SETTINGS_READBACK_INVALID', cause: jsonErr,
            });
        }
        let root = null;
        if (raw && typeof raw.settings === 'string') {
            try { root = JSON.parse(raw.settings); } catch { root = null; }
        } else if (raw && raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)) {
            root = raw.settings;
        } else if (raw && raw.extension_settings && typeof raw.extension_settings === 'object' && !Array.isArray(raw.extension_settings)) {
            root = raw;
        }
        if (!root || typeof root !== 'object' || Array.isArray(root) || !root.extension_settings || typeof root.extension_settings !== 'object' || Array.isArray(root.extension_settings)) {
            throw new SyncError('回读酒馆设置缺少有效的 extension_settings 数据，无法确认待办已落盘', {
                category: 'persistence', code: 'SETTINGS_READBACK_INVALID',
            });
        }
        const syncObj = root.extension_settings[extensionName];
        return (syncObj && typeof syncObj === 'object' && !Array.isArray(syncObj)) ? syncObj : {};
    }

    async function __csPersistCardSettingsVerified(label, verifyDisk, unverifiedCode = 'SETTINGS_SAVE_UNVERIFIED') {
        if (typeof saveSettings !== 'function') {
            throw new SyncError(`${label}失败：当前宿主不支持立即保存设置，已中止发布以保护数据`, {
                category: 'persistence', code: 'SETTINGS_SAVE_UNSUPPORTED',
            });
        }
        let res;
        try {
            res = await saveSettings();
        } catch (saveErr) {
            throw new SyncError(`${label}失败，已停止后续提交以防失步：${String((saveErr && saveErr.message) || saveErr)}`, {
                category: 'persistence', code: 'SETTINGS_SAVE_FAILED', cause: saveErr,
            });
        }
        if (res === false) {
            throw new SyncError(`${label}未确认成功，已停止后续提交以防失步`, {
                category: 'persistence', code: 'SETTINGS_SAVE_FAILED',
            });
        }
        __invalidateSettingsJsonCache();
        const diskSync = await __csReadPersistedSyncSettings();
        if (typeof verifyDisk === 'function' && !verifyDisk(diskSync)) {
            throw new SyncError(`${label}未在酒馆持久化存储中核实生效（宿主可能捕获了保存错误或推迟了保存），已停止后续操作以保护数据`, {
                category: 'persistence', code: unverifiedCode,
            });
        }
    }

    function __csPendingBagNameFor(rec) {
        return (rec && rec.isLegacyMaterialize === true) ? 'pendingLegacyMaterializeOps' : 'pendingCardOps';
    }

    function __csAllPendingCardEntries() {
        const out = [];
        const seen = new Set();
        for (const bagName of ['pendingLegacyMaterializeOps', 'pendingCardOps']) {
            const bag = settings && settings[bagName];
            if (!bag || typeof bag !== 'object') continue;
            for (const [k, v] of Object.entries(bag)) {
                if (seen.has(k) || !v || typeof v !== 'object') continue;
                seen.add(k);
                out.push([k, v, bagName]);
            }
        }
        return out;
    }

    async function __csSetCardPendingOp(taskKey, rec, opts = {}) {
        const strict = opts.strict !== false;
        const bagName = __csPendingBagNameFor(rec);
        const prevBag = settings[bagName];
        const hadPrev = Boolean(prevBag && typeof prevBag === 'object' && Object.prototype.hasOwnProperty.call(prevBag, taskKey));
        const prevVal = hadPrev ? prevBag[taskKey] : undefined;
        if (!settings[bagName] || typeof settings[bagName] !== 'object') settings[bagName] = {};
        const stamped = { ...rec, saveNonce: __csNextCardPendingNonce(), updatedAt: Date.now() };
        settings[bagName][taskKey] = stamped;
        try {
            await __csPersistCardSettingsVerified(
                opts.label || '保存角色卡发布恢复记录',
                (diskSync) => __csPendingCardOpMatches(diskSync?.[bagName]?.[taskKey], stamped),
                'SETTINGS_SAVE_UNVERIFIED',
            );
            // 若该任务是旧版遗留在 pendingCardOps 中的首次建档记录，迁移到隔离命名空间后移除旧槽重复项
            if (bagName === 'pendingLegacyMaterializeOps'
                && settings.pendingCardOps && typeof settings.pendingCardOps === 'object'
                && Object.prototype.hasOwnProperty.call(settings.pendingCardOps, taskKey)) {
                delete settings.pendingCardOps[taskKey];
                if (!Object.keys(settings.pendingCardOps).length) delete settings.pendingCardOps;
                try {
                    if (typeof saveSettings === 'function') await saveSettings();
                    else saveSettingsDebounced();
                } catch {
                    try { saveSettingsDebounced(); } catch { }
                }
            }
            return stamped;
        } catch (err) {
            if (strict) {
                if (hadPrev) {
                    if (!settings[bagName] || typeof settings[bagName] !== 'object') settings[bagName] = {};
                    settings[bagName][taskKey] = prevVal;
                } else if (settings[bagName] && typeof settings[bagName] === 'object') {
                    delete settings[bagName][taskKey];
                    if (!Object.keys(settings[bagName]).length) delete settings[bagName];
                }
                throw err;
            }
            try { saveSettingsDebounced(); } catch { }
            return stamped;
        }
    }

    async function __csClearCardPendingOp(taskKey, expectedVer = '') {
        let removed = false;
        for (const bagName of ['pendingLegacyMaterializeOps', 'pendingCardOps']) {
            const bag = settings && settings[bagName];
            if (!bag || typeof bag !== 'object' || !Object.prototype.hasOwnProperty.call(bag, taskKey)) continue;
            if (expectedVer && String((bag[taskKey] && bag[taskKey].ver) || '') !== String(expectedVer)) continue;
            delete bag[taskKey];
            if (!Object.keys(bag).length) delete settings[bagName];
            removed = true;
        }
        if (!removed) return false;
        try {
            if (typeof saveSettings === 'function') await saveSettings();
            else saveSettingsDebounced();
        } catch {
            try { saveSettingsDebounced(); } catch { }
        }
        return true;
    }

    async function __cleanupSupersededCardFile(oldFilePath, oldSnap) {
        if (!oldFilePath || !oldSnap) return;
        const wantExpectedSha = String((oldSnap && oldSnap.expectedSha) || '').trim().toLowerCase();
        if (oldSnap.manifestSha) {
            const manPath = `${oldFilePath}.manifest.json`;
            let manText = '';
            let manCommitId = '';
            try {
                const curMan = await Gitee.getText(manPath);
                if (!curMan || (curMan.sha && curMan.sha !== oldSnap.manifestSha)) return;
                manText = curMan.content || '';
                manCommitId = curMan.lastCommitId || '';
            } catch { return; }
            try { __assertNotUnsupportedManifestText(manText); } catch { return; }
            if (wantExpectedSha) {
                try {
                    const parsedOld = __parseCardManifestStrict(manText);
                    if (!parsedOld || parsedOld.v !== 2 || String(parsedOld.sha || '').toLowerCase() !== wantExpectedSha) return;
                } catch { return; }
            }
            try {
                await Gitee.deleteFile(manPath, oldSnap.manifestSha, 'remove superseded card version manifest', {
                    requireConditional: true,
                    ...(manCommitId ? { expectedCommitId: manCommitId } : {}),
                });
            } catch { return; }
            if (manText) {
                await __cleanupCardVersionParts(`${oldFilePath}.parts`, manText, { manifestPath: manPath });
            }
        }
        if (oldSnap.singleSha) {
            let singleCommitId = '';
            try {
                const curSingle = await csCfShaOnly(oldFilePath, () => Gitee.getBase64(oldFilePath));
                if (!curSingle || (curSingle.sha && curSingle.sha !== oldSnap.singleSha)) return;
                if (wantExpectedSha) {
                    let matchesExpected = Boolean(curSingle.sha && String(curSingle.sha).toLowerCase() === wantExpectedSha);
                    if (!matchesExpected && curSingle.b64) {
                        try { matchesExpected = String(await __cardShaOfB64(curSingle.b64)).toLowerCase() === wantExpectedSha; }
                        catch { matchesExpected = false; }
                    }
                    if (!matchesExpected) return;
                }
                singleCommitId = curSingle.lastCommitId || '';
            } catch { return; }
            try {
                await Gitee.deleteFile(oldFilePath, oldSnap.singleSha, 'remove superseded card version single', {
                    requireConditional: true,
                    ...(singleCommitId ? { expectedCommitId: singleCommitId } : {}),
                });
            } catch { }
        }
    }

    function __csValidPartPinSha(val) {
        return typeof val === 'string' && /^[0-9a-f]{40}$/i.test(val);
    }

    // 统一校验分块归属版本证据完整性（在删除清单或任何首块前调用，严格区分「缺失/无效证据」与「确认为他端替换」）：
    // - 已知分块数 expectedChunks > 0：必须覆盖全部 prefix + part-0000..part-(N-1) 且每条均为有效非空 40 位 SHA；
    // - 块数未知（历史无 partChunks 记录）：必须逐个覆盖在场全部 presentNames（且至少包含有效条目），每条均为有效非空 40 位 SHA；
    // - 任一缺失、空值或无效版本记录一律返回 { ok: false, reason: 'missing_part_shas' }，上层必须 0 删除、保留待办、报告失败！
    function __csValidatePartShasEvidence(prefix, expectedChunks, pinnedShas, presentNames = null) {
        if (!prefix || !pinnedShas || typeof pinnedShas !== 'object' || Array.isArray(pinnedShas)) {
            return { ok: false, reason: 'missing_part_shas', missing: ['*'] };
        }
        const missing = [];
        if (Number.isInteger(expectedChunks) && expectedChunks > 0) {
            for (let i = 0; i < expectedChunks; i++) {
                const name = `${prefix}part-${String(i).padStart(4, '0')}`;
                if (!Object.prototype.hasOwnProperty.call(pinnedShas, name) || !__csValidPartPinSha(pinnedShas[name])) {
                    missing.push(name);
                }
            }
        }
        if (Array.isArray(presentNames)) {
            for (const name of presentNames) {
                if (!Object.prototype.hasOwnProperty.call(pinnedShas, name) || !__csValidPartPinSha(pinnedShas[name])) {
                    if (!missing.includes(name)) missing.push(name);
                }
            }
        }
        if ((!Number.isInteger(expectedChunks) || expectedChunks <= 0) && (!Array.isArray(presentNames) || !presentNames.length)) {
            const vals = Object.values(pinnedShas);
            if (!vals.length || !vals.every((v) => __csValidPartPinSha(v))) {
                return { ok: false, reason: 'missing_part_shas', missing: ['*'] };
            }
        }
        if (missing.length) {
            return { ok: false, reason: 'missing_part_shas', missing };
        }
        return { ok: true, reason: '', missing: [] };
    }

    // 仅清理经实时内容归属验证确属本次写入且未被索引引用的暂存副本（单文件与分块共用）：
    // - 支持传入 expectedSha、expectedMode、partPrefix、partChunks、partShas、expectedManifestSha、manifestDeleteAttempted、manifestDeleted 及 onBeforeManifestDelete / onAfterManifestDelete；
    // - 分块列举与复查统一使用 __buildExactCardPartMatcher(prefix, chunks) 严格按精确文件名匹配，并在列举后首删前二次复核实时清单 + 核验原写入 partShas，绝不误删他端重建或不同内容分块！
    // - 若原清单已尝试删除且缺乏服务端同提交代次证明（如 503 丢回执后可能已被同字节重建），或原清单已确认删除/版本变化而当前清单仍引用本前缀：
    //   严禁冒险删除清单或分块，返回 { ok: false, outcome: 'recreated_manifest_conflict' } 并保留待办供核对！
    async function __cleanupVerifiedUnreferencedStagedCopy(stagedPath, opts = {}) {
        if (!stagedPath) return { ok: true, outcome: 'absent' };
        const wantSha = String((opts && opts.expectedSha) || '').trim().toLowerCase();
        const wantMode = String((opts && opts.expectedMode) || '').trim().toLowerCase();
        const knownPrefix = String((opts && opts.partPrefix) || '').trim();
        const knownChunks = Number.isInteger(opts && opts.partChunks) && opts.partChunks > 0 ? opts.partChunks : 0;
        const knownPartShas = (opts && opts.partShas && typeof opts.partShas === 'object' && Object.keys(opts.partShas).length)
            ? opts.partShas
            : null;
        const wantManSha = String((opts && opts.expectedManifestSha) || '').trim();
        const wantManCommitId = String((opts && opts.expectedManifestCommitId) || '').trim();
        const wasManDeleteAttempted = Boolean(opts && opts.manifestDeleteAttempted);
        const wasManDeleted = Boolean(opts && opts.manifestDeleted);
        const manPath = `${stagedPath}.manifest.json`;
        const partsDir = `${stagedPath}.parts`;
        if (!wantSha && !knownPrefix) {
            // 严禁在整卡校验摘要与分块前缀同时缺失时降级为按路径直接删除！
            // 必须实时核查清单、单文件与 .parts 原始目录列表（严禁过滤掉子目录或缺少 type 字段的条目）：
            // 任一读取异常、返回非数组或存在任意条目即 0 删除、留待办、报失败；仅确认全空时按空态结案。
            let liveManNoMeta = null;
            let liveSingleNoMeta = null;
            let livePartsNoMeta = null;
            try {
                liveManNoMeta = await Gitee.getText(manPath);
                liveSingleNoMeta = await csCfShaOnly(stagedPath, () => Gitee.getBase64(stagedPath));
                livePartsNoMeta = await Gitee.listEntries(partsDir, { fresh: true });
            } catch {
                return { ok: false, outcome: 'read_error', reason: 'read_error' };
            }
            if (!Array.isArray(livePartsNoMeta)) {
                return { ok: false, outcome: 'read_error', reason: 'read_error' };
            }
            const remainingNoMeta = (liveManNoMeta ? 1 : 0) + (liveSingleNoMeta ? 1 : 0) + livePartsNoMeta.length;
            if (remainingNoMeta > 0) {
                return {
                    ok: false,
                    outcome: 'missing_ownership_evidence',
                    reason: 'missing_ownership_evidence',
                    remaining: remainingNoMeta,
                };
            }
            return { ok: true, outcome: 'absent' };
        }
        const cleanUnreferencedPrefixParts = async (prefixToClean, chunksToClean = 0, pinnedShas = knownPartShas) => {
            if (!prefixToClean) return { ok: true, deleted: 0, remaining: 0, skippedForeign: 0 };
            try {
                const liveMan = await Gitee.getText(manPath);
                const refCheck = __checkManifestPrefixCleanable(liveMan, prefixToClean);
                if (!refCheck.safeToClean) {
                    return { ok: false, deleted: 0, remaining: -1, reason: refCheck.reason };
                }
                const isOwnPartName = __buildExactCardPartMatcher(prefixToClean, chunksToClean);
                const listed = (await Gitee.listEntries(partsDir, { fresh: true }))
                    .filter((e) => e && e.type === 'file' && isOwnPartName(e.name));
                if (!listed.length) {
                    return { ok: true, deleted: 0, remaining: 0, skippedForeign: 0 };
                }
                // 列举完成后、首删前再次核实实时清单：关闭查清单与列目录期间他端重建引用同前缀的竞争窗口！
                const postListMan = await Gitee.getText(manPath);
                const postListCheck = __checkManifestPrefixCleanable(postListMan, prefixToClean);
                if (!postListCheck.safeToClean) {
                    return { ok: false, deleted: 0, remaining: listed.length, reason: postListCheck.reason };
                }
                const evCheck = __csValidatePartShasEvidence(prefixToClean, chunksToClean, pinnedShas, listed.map((e) => e.name));
                if (!evCheck.ok) {
                    // 缺失或残缺原写入分块版本校验记录（含缺项/空值/无效值）：严禁部分删除或用目录现值补授权，保守 0 删除并留待办提示核对！
                    return { ok: false, deleted: 0, failed: 0, remaining: listed.length, skippedForeign: 0, reason: 'missing_part_shas' };
                }
                let deleted = 0;
                let failed = 0;
                let skippedForeign = 0;
                for (const pe of listed) {
                    const expectedPartSha = String(pinnedShas[pe.name]);
                    if (String(pe.sha || '').toLowerCase() !== expectedPartSha.toLowerCase()) {
                        skippedForeign++;
                        continue; // 原记录有效且现值确实不同 ⇒ 确认为他端替换分块，绝不误删！
                    }
                    try {
                        await Gitee.deleteFile(pe.path, String(pe.sha || expectedPartSha), 'cleanup verified unreferenced staged card chunk', { requireConditional: true });
                        deleted++;
                    } catch {
                        failed++;
                    }
                }
                const after = (await Gitee.listEntries(partsDir, { fresh: true }))
                    .filter((e) => {
                        if (!e || e.type !== 'file' || !isOwnPartName(e.name)) return false;
                        const pin = Object.prototype.hasOwnProperty.call(pinnedShas, e.name) ? pinnedShas[e.name] : '';
                        if (!__csValidPartPinSha(pin)) return true; // 二次列举若存在无有效版本记录的未知块，严禁结案！
                        return String(e.sha || '').toLowerCase() === String(pin).toLowerCase();
                    });
                return {
                    ok: failed === 0 && after.length === 0,
                    deleted,
                    failed,
                    remaining: after.length,
                    skippedForeign,
                    foreignPreserved: skippedForeign > 0,
                };
            } catch {
                return { ok: false, deleted: 0, remaining: -1, reason: 'parts_cleanup_error' };
            }
        };
        let curMan = null;
        let curSingle = null;
        try {
            curMan = await Gitee.getText(manPath);
            curSingle = await csCfShaOnly(stagedPath, () => Gitee.getBase64(stagedPath));
        } catch {
            return { ok: false, outcome: 'read_error' };
        }
        if (!curMan && !curSingle) {
            if (knownPrefix) {
                const remRes = await cleanUnreferencedPrefixParts(knownPrefix, knownChunks, knownPartShas);
                if (!remRes.ok) {
                    return { ok: false, outcome: 'parts_delete_failed', reason: remRes.reason || 'parts_delete_failed', partPrefix: knownPrefix, partChunks: knownChunks, remaining: remRes.remaining };
                }
                if (remRes.foreignPreserved && remRes.deleted === 0) {
                    return { ok: true, outcome: 'foreign_preserved', partPrefix: knownPrefix, partChunks: knownChunks };
                }
                return { ok: true, outcome: remRes.deleted > 0 ? 'deleted' : 'absent', partPrefix: knownPrefix, partChunks: knownChunks };
            }
            if (wantMode !== 'single') {
                // 旧待办缺少分块前缀与原写入版本校验证据：先实时列举 .parts 原始目录复核（保留子目录与异常条目）；
                // 只要目录读取失败、返回非数组或存在任意条目，严禁用目录现值补授权删除，也严禁误报清理成功清掉待办！
                let orphanParts = null;
                try {
                    orphanParts = await Gitee.listEntries(partsDir, { fresh: true });
                } catch {
                    return { ok: false, outcome: 'parts_read_error', reason: 'parts_read_error' };
                }
                if (!Array.isArray(orphanParts)) {
                    return { ok: false, outcome: 'parts_read_error', reason: 'parts_read_error' };
                }
                if (orphanParts.length > 0) {
                    return {
                        ok: false,
                        outcome: 'parts_delete_failed',
                        reason: 'missing_part_prefix_or_shas',
                        remaining: orphanParts.length,
                    };
                }
            }
            return { ok: true, outcome: 'absent' };
        }
        // 双态或形态与本次写入不符 ⇒ 不盲删任何他端文件；若携带本次唯一分块前缀且当前清单未引用该前缀，仅按精确文件名与原写入版本清理本次残块！
        if (curMan && curSingle) {
            if (knownPrefix) {
                const remRes = await cleanUnreferencedPrefixParts(knownPrefix, knownChunks, knownPartShas);
                if (!remRes.ok) return { ok: false, outcome: 'parts_delete_failed', reason: remRes.reason || 'parts_delete_failed', partPrefix: knownPrefix, partChunks: knownChunks, remaining: remRes.remaining };
            }
            return { ok: true, outcome: 'foreign_preserved' };
        }
        if (curMan) {
            if (wantMode === 'single') return { ok: true, outcome: 'foreign_preserved' };
            let parsedMan = null;
            try {
                __assertNotUnsupportedManifestText(curMan.content || '');
                parsedMan = __parseCardManifestStrict(curMan.content || '');
            } catch {
                return { ok: false, outcome: 'unverifiable_manifest' };
            }
            if (!parsedMan || parsedMan.v !== 2 || !parsedMan.partPrefix
                || (wantSha && String(parsedMan.sha || '').toLowerCase() !== wantSha)
                || (knownPrefix && parsedMan.partPrefix !== knownPrefix)) {
                if (knownPrefix && (!parsedMan || parsedMan.partPrefix !== knownPrefix)) {
                    const remRes = await cleanUnreferencedPrefixParts(knownPrefix, knownChunks, knownPartShas);
                    if (!remRes.ok) return { ok: false, outcome: 'parts_delete_failed', reason: remRes.reason || 'parts_delete_failed', partPrefix: knownPrefix, partChunks: knownChunks, remaining: remRes.remaining };
                }
                return { ok: true, outcome: 'foreign_preserved' };
            }
            const activePrefix = parsedMan.partPrefix;
            const activeChunks = parsedMan.chunks;
            const hasTrustworthySameCommit = Boolean(
                wantManCommitId && curMan.lastCommitId && curMan.lastCommitId === wantManCommitId
            );
            const manifestVersionChanged = Boolean(
                wasManDeleted
                || (wantManSha && curMan.sha && curMan.sha !== wantManSha)
                || (wantManCommitId && curMan.lastCommitId && curMan.lastCommitId !== wantManCommitId)
                || (wasManDeleteAttempted && !hasTrustworthySameCommit)
            );
            if (manifestVersionChanged) {
                // 原清单已被删除、版本变化，或此前删清单请求结果不明且缺乏可信同提交代次证明（无法区分未删除与删后同字节重建）⇒
                // 0 删除保留清单、分块与待办并明确报告冲突供核对！
                return {
                    ok: false,
                    outcome: wasManDeleteAttempted && !wasManDeleted && (!wantManSha || curMan.sha === wantManSha)
                        ? 'ambiguous_manifest_delete_state'
                        : 'recreated_manifest_conflict',
                    partPrefix: activePrefix,
                    partChunks: activeChunks,
                    manifestSha: curMan.sha || '',
                };
            }
            const preDelEvidence = __csValidatePartShasEvidence(activePrefix, activeChunks, knownPartShas);
            if (!preDelEvidence.ok) {
                // 删除清单前必须先证实全套分块归属版本证据完整：缺证据一律 0 删除（不删清单也不删分块）、留待办、报失败！
                return {
                    ok: false,
                    outcome: 'parts_delete_failed',
                    reason: 'missing_part_shas',
                    partPrefix: activePrefix,
                    partChunks: activeChunks,
                    manifestSha: curMan.sha || '',
                };
            }
            if (opts && typeof opts.onBeforeManifestDelete === 'function') {
                try {
                    await opts.onBeforeManifestDelete(parsedMan, curMan);
                } catch {
                    return { ok: false, outcome: 'persist_prefix_failed', partPrefix: activePrefix, partChunks: activeChunks };
                }
            }
            try {
                await Gitee.deleteFile(manPath, curMan.sha, 'cleanup verified unreferenced staged card manifest', {
                    requireConditional: true,
                    ...(curMan.lastCommitId ? { expectedCommitId: curMan.lastCommitId } : {}),
                });
            } catch (delErr) {
                if (__isCardConflictErr(delErr)) {
                    try {
                        const afterMan = await Gitee.getText(manPath);
                        if (!afterMan) {
                            if (opts && typeof opts.onAfterManifestDelete === 'function') {
                                await opts.onAfterManifestDelete(parsedMan, curMan).catch(() => {});
                            }
                            const afterRem = await cleanUnreferencedPrefixParts(activePrefix, activeChunks, knownPartShas);
                            return afterRem.ok
                                ? { ok: true, outcome: afterRem.foreignPreserved && afterRem.deleted === 0 ? 'foreign_preserved' : 'deleted', partPrefix: activePrefix, partChunks: activeChunks }
                                : { ok: false, outcome: 'parts_delete_failed', reason: afterRem.reason || 'parts_delete_failed', partPrefix: activePrefix, partChunks: activeChunks, remaining: afterRem.remaining };
                        }
                        const pAfter = __parseCardManifestStrict(afterMan.content || '');
                        if (!pAfter || (wantSha && String(pAfter.sha || '').toLowerCase() !== wantSha) || pAfter.partPrefix !== activePrefix) {
                            if (pAfter && pAfter.partPrefix !== activePrefix) {
                                const afterRem = await cleanUnreferencedPrefixParts(activePrefix, activeChunks, knownPartShas);
                                if (!afterRem.ok) return { ok: false, outcome: 'parts_delete_failed', reason: afterRem.reason || 'parts_delete_failed', partPrefix: activePrefix, partChunks: activeChunks, remaining: afterRem.remaining };
                            }
                            return { ok: true, outcome: 'foreign_preserved' };
                        }
                        if (afterMan.sha && curMan.sha && afterMan.sha !== curMan.sha) {
                            return { ok: false, outcome: 'recreated_manifest_conflict', partPrefix: activePrefix, partChunks: activeChunks };
                        }
                    } catch { /* fall through to retry */ }
                }
                return { ok: false, outcome: 'delete_failed', partPrefix: activePrefix, partChunks: activeChunks };
            }
            if (opts && typeof opts.onAfterManifestDelete === 'function') {
                await opts.onAfterManifestDelete(parsedMan, curMan).catch(() => {});
            }
            const partRes = await cleanUnreferencedPrefixParts(activePrefix, activeChunks, knownPartShas);
            if (!partRes.ok) {
                return { ok: false, outcome: 'parts_delete_failed', reason: partRes.reason || 'parts_delete_failed', partPrefix: activePrefix, partChunks: activeChunks, remaining: partRes.remaining };
            }
            return { ok: true, outcome: partRes.foreignPreserved && partRes.deleted === 0 ? 'foreign_preserved' : 'deleted', partPrefix: activePrefix, partChunks: activeChunks };
        }
        // 仅单文件存在
        if (wantMode === 'chunked') {
            if (knownPrefix) {
                const remRes = await cleanUnreferencedPrefixParts(knownPrefix, knownChunks, knownPartShas);
                if (!remRes.ok) return { ok: false, outcome: 'parts_delete_failed', reason: remRes.reason || 'parts_delete_failed', partPrefix: knownPrefix, partChunks: knownChunks, remaining: remRes.remaining };
            }
            return { ok: true, outcome: 'foreign_preserved' };
        }
        let matchesOwn = Boolean(wantSha && curSingle.sha && String(curSingle.sha).toLowerCase() === wantSha);
        if (!matchesOwn && wantSha && curSingle.b64) {
            try {
                matchesOwn = String(await __cardShaOfB64(curSingle.b64)).toLowerCase() === wantSha;
            } catch {
                matchesOwn = false;
            }
        }
        if (!matchesOwn) {
            return { ok: true, outcome: 'foreign_preserved' };
        }
        try {
            await Gitee.deleteFile(stagedPath, curSingle.sha, 'cleanup verified unreferenced staged card single', {
                requireConditional: true,
                ...(curSingle.lastCommitId ? { expectedCommitId: curSingle.lastCommitId } : {}),
            });
            return { ok: true, outcome: 'deleted' };
        } catch (delErr) {
            if (__isCardConflictErr(delErr)) {
                try {
                    const afterSingle = await csCfShaOnly(stagedPath, () => Gitee.getBase64(stagedPath));
                    if (!afterSingle || !afterSingle.sha) return { ok: true, outcome: 'absent' };
                    if (String(afterSingle.sha).toLowerCase() !== wantSha) {
                        return { ok: true, outcome: 'foreign_preserved' };
                    }
                } catch { /* fall through to retry */ }
            }
            return { ok: false, outcome: 'delete_failed' };
        }
    }

    async function __cleanupUnreferencedStagedVersion(stagedPath, opts = {}) {
        if (opts && (opts.expectedSha || opts.partPrefix)) {
            const res = await __cleanupVerifiedUnreferencedStagedCopy(stagedPath, opts);
            return Boolean(res && res.ok);
        }
        if (!stagedPath) return true;
        let allConfirmed = true;
        const manPath = `${stagedPath}.manifest.json`;
        try {
            const curMan = await Gitee.getText(manPath);
            if (curMan && curMan.sha) {
                try { __assertNotUnsupportedManifestText(curMan.content || ''); } catch { return false; }
                try {
                    await Gitee.deleteFile(manPath, curMan.sha, 'cleanup unreferenced staged card manifest', {
                        requireConditional: true,
                        ...(curMan.lastCommitId ? { expectedCommitId: curMan.lastCommitId } : {}),
                    });
                    if (curMan.content) {
                        const partCleanRes = await __cleanupCardVersionParts(`${stagedPath}.parts`, curMan.content);
                        if (!partCleanRes || !partCleanRes.ok) allConfirmed = false;
                    }
                } catch {
                    allConfirmed = false;
                }
            }
        } catch {
            allConfirmed = false;
        }
        try {
            const curSingle = await csCfShaOnly(stagedPath, () => Gitee.getBase64(stagedPath));
            if (curSingle && curSingle.sha) {
                try {
                    await Gitee.deleteFile(stagedPath, curSingle.sha, 'cleanup unreferenced staged card single', {
                        requireConditional: true,
                        ...(curSingle.lastCommitId ? { expectedCommitId: curSingle.lastCommitId } : {}),
                    });
                } catch {
                    allConfirmed = false;
                }
            }
        } catch {
            allConfirmed = false;
        }
        return allConfirmed;
    }

    async function __cleanupUnreferencedWorldFile(charName, worldRel, expectedSha = '', expectedCommitId = '', liveCardsIn = null) {
        if (!worldRel) return true;
        const base = `sync/${charName}`;
        const fullPath = `${base}/${worldRel}`;
        try {
            let cards = liveCardsIn;
            let idx = null;
            if (!Array.isArray(cards)) {
                idx = await __cardsLoad(charName, true, { strict: true });
                cards = (idx && Array.isArray(idx.cards)) ? idx.cards : [];
            }
            if (cards.some((c) => c && c.world === worldRel)) return true;
            if (worldRel === 'world.json' && !cards.length && !idx) {
                const ents = await Gitee.listEntries(base, { fresh: true });
                if (ents.some((e) => e && e.type === 'file' && (e.name === 'character.png' || e.name === 'character.png.manifest.json'))) return true;
            }
            const curW = await Gitee.getText(fullPath);
            if (!curW) return true;
            if (expectedSha && curW.sha && curW.sha !== expectedSha) return true;
            if (expectedCommitId && curW.lastCommitId && curW.lastCommitId !== expectedCommitId) return true;
            try {
                await Gitee.deleteFile(fullPath, curW.sha, 'cleanup unreferenced card world', {
                    requireConditional: true,
                    ...(curW.lastCommitId ? { expectedCommitId: curW.lastCommitId } : {}),
                });
                return true;
            } catch (delErr) {
                if (__isCardConflictErr(delErr)) return true;
                return false;
            }
        } catch {
            return false;
        }
    }

    function __csWorldBaselineKey(charName, cardId, worldName) {
        const sig = __csCardBackendSig() || 'default';
        const cid = String(cardId || '__single__');
        const wn = String(worldName || '');
        return `${sig}::${String(charName || '')}::${cid}::${wn}`;
    }

    function __csGetWorldBaselineSha(charName, cardId, worldName, legacyPath = '', isPrimary = false) {
        const k = __csWorldBaselineKey(charName, cardId, worldName);
        const bag = settings && settings.lastCardWorldSha;
        if (bag && typeof bag === 'object' && typeof bag[k] === 'string' && bag[k]) {
            return bag[k];
        }
        const cloudBag = settings && settings.lastCloudSha;
        if (cloudBag && typeof cloudBag === 'object') {
            if (legacyPath && typeof cloudBag[legacyPath] === 'string' && cloudBag[legacyPath]) {
                return cloudBag[legacyPath];
            }
            // 兼容 0.13.68 老设备：云端已被另一台 0.14.0 设备迁至版本化路径 cards/<id>.<ver>.world.json 时，
            // 仍回退核对旧版固定路径（非主卡 cards/<id>.world.json；主卡 world.json），绝不因路径迁移丢基线！
            if (cardId && cardId !== '__single__') {
                const oldNonPri = `sync/${charName}/cards/${cardId}.world.json`;
                if (typeof cloudBag[oldNonPri] === 'string' && cloudBag[oldNonPri]) return cloudBag[oldNonPri];
            }
            if (isPrimary || !cardId || cardId === '__single__') {
                const oldPri = `sync/${charName}/world.json`;
                if (typeof cloudBag[oldPri] === 'string' && cloudBag[oldPri]) return cloudBag[oldPri];
            }
        }
        return undefined;
    }

    function __csHasLogicalWorldBaseline(charName, cardId, worldName) {
        const k = __csWorldBaselineKey(charName, cardId, worldName);
        const bag = settings && settings.lastCardWorldSha;
        return Boolean(bag && typeof bag === 'object' && typeof bag[k] === 'string' && bag[k]);
    }

    function __csSetWorldConflictHold(charName, cardId, worldName, localSha) {
        if (!localSha) return;
        if (!settings.lastCardWorldConflictHold || typeof settings.lastCardWorldConflictHold !== 'object') {
            settings.lastCardWorldConflictHold = {};
        }
        settings.lastCardWorldConflictHold[__csWorldBaselineKey(charName, cardId, worldName)] = String(localSha);
    }

    function __csGetWorldConflictHold(charName, cardId, worldName) {
        const bag = settings && settings.lastCardWorldConflictHold;
        if (!bag || typeof bag !== 'object') return '';
        const v = bag[__csWorldBaselineKey(charName, cardId, worldName)];
        return typeof v === 'string' ? v : '';
    }

    function __csClearWorldConflictHold(charName, cardId, worldName) {
        const bag = settings && settings.lastCardWorldConflictHold;
        if (!bag || typeof bag !== 'object') return;
        const k = __csWorldBaselineKey(charName, cardId, worldName);
        if (k in bag) delete bag[k];
    }

    function __csSetWorldBaselineSha(charName, cardId, worldName, sha) {
        if (!sha) return;
        if (!settings.lastCardWorldSha || typeof settings.lastCardWorldSha !== 'object') {
            settings.lastCardWorldSha = {};
        }
        settings.lastCardWorldSha[__csWorldBaselineKey(charName, cardId, worldName)] = String(sha);
        __csClearWorldConflictHold(charName, cardId, worldName);
    }

    // 绑定空态核验前已快照的旧镜像（manifest + 精确对应分块 + 裸单文件）并条件删除：
    // - 绝不在核验后重新读取 live manifest/single，防止他端并发新建主卡 C 后把 C 的新清单和分块误删；
    // - 返回 remaining（未删完的精确目标），供中断重试/重载后继续仅清理剩余旧分块！
    async function __cleanupPinnedMirrorSnapshot(base, pinned) {
        if (!pinned) return { ok: true, conflicted: false, remaining: null };
        let allConfirmed = true;
        let conflicted = false;
        const remaining = { manifest: null, parts: [], single: null };
        if (pinned.manifest && pinned.manifest.sha) {
            try {
                await Gitee.deleteFile(pinned.manifest.path, pinned.manifest.sha, 'cleanup pinned stray mirror manifest', {
                    requireConditional: true,
                    ...(pinned.manifest.lastCommitId ? { expectedCommitId: pinned.manifest.lastCommitId } : {}),
                });
            } catch (mErr) {
                if (__isCardConflictErr(mErr)) {
                    // 清单已换代或已消失 ⇒ 立即止步，严禁触碰任何分块！
                    return { ok: true, conflicted: true, remaining: null };
                }
                remaining.manifest = pinned.manifest;
                remaining.parts = Array.isArray(pinned.parts) ? pinned.parts.slice() : [];
                remaining.single = pinned.single || null;
                return { ok: false, conflicted: false, remaining };
            }
        }
        for (const pt of (pinned.parts || [])) {
            if (!pt || !pt.path || !pt.sha) continue;
            try {
                await Gitee.deleteFile(pt.path, pt.sha, 'cleanup pinned stray mirror part', {
                    requireConditional: true,
                    ...(pt.lastCommitId ? { expectedCommitId: pt.lastCommitId } : {}),
                });
            } catch (pErr) {
                if (__isCardConflictErr(pErr)) {
                    conflicted = true;
                } else {
                    allConfirmed = false;
                    remaining.parts.push(pt);
                }
            }
        }
        if (pinned.single && pinned.single.sha) {
            try {
                await Gitee.deleteFile(pinned.single.path, pinned.single.sha, 'cleanup pinned stray mirror single', {
                    requireConditional: true,
                    ...(pinned.single.lastCommitId ? { expectedCommitId: pinned.single.lastCommitId } : {}),
                });
            } catch (sErr) {
                if (__isCardConflictErr(sErr)) {
                    conflicted = true;
                } else {
                    allConfirmed = false;
                    remaining.single = pinned.single;
                }
            }
        }
        const hasRemaining = Boolean(remaining.manifest || remaining.parts.length || remaining.single);
        return { ok: allConfirmed, conflicted, remaining: hasRemaining ? remaining : null };
    }

    // 所有镜像写入入口（正常发布、发布恢复、删卡主卡交接、交接恢复）共用的写后复核与自愈原语：
    // - 写后强制直读最新 cards.json；
    // - 若 expectedEntry 仍是当前权威主卡 → { confirmed: true, outcome: 'still_winner' }；
    // - 若主卡已删空 → 严格列齐旧清单/分块/裸文件快照（列表失败绝不按空列表放行！），在删清单前先把精确目标持久化进待办，
    //   仅按绑定快照条件清理，中断重试/重载后也只清理剩余旧目标，绝不误删并发重建新卡；
    // - 若主卡已换代 → 核对实时镜像与当前权威主卡一致；若不一致则按当前赢家（绑定快照+verifyBeforeCommit+forceVersioned）自愈并二次复核；
    // - 任一步发生 503/复核失败 → 返回 { confirmed: false }，调用方必须保留待办供重载续修，绝不假报成功！
    async function __csPostWriteVerifyAndRepairMirror(charName, expectedCardId, expectedEntry, opts = {}, _depth = 0) {
        const base = `sync/${charName}`;
        const pendingKey = (opts && opts.pendingKey) || '';
        let pendingTask = (opts && opts.pendingTask) || null;
        try {
            // 若此前清理中途失败已持久化精确剩余旧目标（pinnedMirrorCleanup），先按原绑定版本续清剩余旧分块/单文件（即使他端已重建新卡也零误伤！）
            if (pendingTask && pendingTask.pinnedMirrorCleanup) {
                const resumePin = await __cleanupPinnedMirrorSnapshot(base, pendingTask.pinnedMirrorCleanup);
                if (!resumePin.ok) {
                    if (pendingKey && resumePin.remaining) {
                        pendingTask = await __csSetCardPendingOp(pendingKey, {
                            ...pendingTask,
                            pinnedMirrorCleanup: resumePin.remaining,
                        }, { strict: false, label: '更新剩余旧镜像清理待办' }).catch(() => pendingTask);
                    }
                    return { confirmed: false, outcome: 'pinned_cleanup_retry_failed' };
                }
                if (pendingKey) {
                    const clearedPin = { ...pendingTask };
                    delete clearedPin.pinnedMirrorCleanup;
                    pendingTask = await __csSetCardPendingOp(pendingKey, clearedPin, { strict: false, label: '清除已完成旧镜像绑定目标' }).catch(() => clearedPin);
                }
            }
            const postIdx = await __cardsLoad(charName, true, { strict: true });
            const postCards = (postIdx && Array.isArray(postIdx.cards)) ? postIdx.cards : [];
            const postPrimary = (postIdx && postIdx.primary === expectedCardId)
                ? (postCards.find((c) => c && c.id === expectedCardId) || null)
                : null;
            if (postIdx && postIdx.primary === expectedCardId && postPrimary && __isSameCardVersion(postPrimary, expectedEntry)) {
                return { confirmed: true, outcome: 'still_winner', idx: postIdx };
            }
            if (!postCards.length) {
                if (!postIdx) return { confirmed: true, outcome: 'no_index' };
                const ents = await Gitee.listEntries(base, { fresh: true });
                const mMan = ents.find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json');
                const mSingle = ents.find((e) => e && e.type === 'file' && e.name === 'character.png');
                if (!mMan && !mSingle) return { confirmed: true, outcome: 'empty_clean', idx: postIdx };
                // 在空态二次核验之前，严格锁定旧镜像的精确版本快照（含清单/对应分块及 GitLab 提交号）；列表或读取失败一律中止、严禁按空列表删清单！
                const isGl = String(settings.server || '').includes('gitlab');
                const pinned = { manifest: null, parts: [], single: null };
                if (mMan) {
                    const manPath = `${base}/character.png.manifest.json`;
                    const manObj = await Gitee.getText(manPath);
                    if (manObj && manObj.sha) {
                        try { __assertNotUnsupportedManifestText(manObj.content || ''); } catch {
                            return { confirmed: false, outcome: 'unsupported_manifest_version' };
                        }
                        pinned.manifest = { path: manPath, sha: manObj.sha, lastCommitId: manObj.lastCommitId || '' };
                        let parsed = null;
                        try { parsed = JSON.parse(String(manObj.content || '')); } catch { parsed = null; }
                        const pref = String((parsed && parsed.partPrefix) || '');
                        const chunks = Number((parsed && parsed.chunks) || 0);
                        if (chunks > 0) {
                            const partsDir = `${base}/character.png.parts`;
                            // 严格列块：严禁 .catch(() => []) 吞 503 导致删掉清单后丢失分块追踪！
                            const allParts = await Gitee.listAllFiles(partsDir);
                            const partMap = new Map((allParts || []).map((x) => [x.path, x]));
                            for (let i = 0; i < chunks; i++) {
                                const pp = `${partsDir}/${pref}part-${String(i).padStart(4, '0')}`;
                                const hit = partMap.get(pp);
                                if (hit && hit.sha) {
                                    let cid = hit.lastCommitId || '';
                                    if (isGl && !cid) {
                                        const pg = await Gitee.getText(pp);
                                        if (pg && pg.sha === hit.sha) cid = pg.lastCommitId || '';
                                    }
                                    pinned.parts.push({ path: pp, sha: hit.sha, lastCommitId: cid });
                                }
                            }
                        }
                    }
                }
                if (mSingle && mSingle.sha) {
                    const sPath = `${base}/character.png`;
                    let sCid = mSingle.lastCommitId || '';
                    if (isGl && !sCid) {
                        const sg = await Gitee.getBase64(sPath);
                        if (sg && sg.sha === mSingle.sha) sCid = sg.lastCommitId || '';
                    }
                    pinned.single = { path: sPath, sha: mSingle.sha, lastCommitId: sCid };
                }
                const recheckEmpty = await __cardsLoad(charName, true, { strict: true });
                if (recheckEmpty && Array.isArray(recheckEmpty.cards) && recheckEmpty.cards.length > 0) {
                    if (_depth < 1) return await __csPostWriteVerifyAndRepairMirror(charName, expectedCardId, expectedEntry, { pendingKey, pendingTask }, _depth + 1);
                    return { confirmed: false, outcome: 'recreated_during_empty_clean' };
                }
                // 删除 manifest 前先把精确绑定目标（含所有待删分块）可靠落盘进待办：即便删块中途 503 或重载，重启后仍按原目标续清！
                if (pendingKey && pendingTask && (pinned.parts.length > 0 || pinned.manifest)) {
                    pendingTask = await __csSetCardPendingOp(pendingKey, {
                        ...pendingTask,
                        pinnedMirrorCleanup: pinned,
                    }, { strict: true, label: '保存旧镜像分块清理绑定目标' });
                }
                const pinRes = await __cleanupPinnedMirrorSnapshot(base, pinned);
                if (!pinRes.ok) {
                    if (pendingKey && pendingTask && pinRes.remaining) {
                        await __csSetCardPendingOp(pendingKey, {
                            ...pendingTask,
                            pinnedMirrorCleanup: pinRes.remaining,
                        }, { strict: false, label: '更新剩余旧镜像清理待办' }).catch(() => {});
                    }
                    return { confirmed: false, outcome: 'empty_clean_failed' };
                }
                if (pendingKey && pendingTask && pendingTask.pinnedMirrorCleanup) {
                    const clearedPin = { ...pendingTask };
                    delete clearedPin.pinnedMirrorCleanup;
                    pendingTask = await __csSetCardPendingOp(pendingKey, clearedPin, { strict: false, label: '清除已完成旧镜像绑定目标' }).catch(() => clearedPin);
                }
                const finalCheck = await __cardsLoad(charName, true, { strict: true });
                if (finalCheck && Array.isArray(finalCheck.cards) && finalCheck.cards.length > 0) {
                    // 删除尝试遇 409 或空态检查后他端已重建新卡：零误删新对象，直接转入核验新赢家镜像！
                    if (_depth < 1) return await __csPostWriteVerifyAndRepairMirror(charName, expectedCardId, expectedEntry, { pendingKey, pendingTask }, _depth + 1);
                    return { confirmed: false, outcome: 'recreated_after_empty_clean' };
                }
                return { confirmed: true, outcome: 'repaired_empty', idx: finalCheck || postIdx };
            }
            const winEnt = postIdx.primary ? (postCards.find((c) => c && c.id === postIdx.primary) || null) : null;
            if (!winEnt) return { confirmed: true, outcome: 'no_primary', idx: postIdx };
            const authGot = await __cardGetSmart(__entryPath(charName, winEnt));
            if (!authGot || !authGot.b64) return { confirmed: false, outcome: 'winner_auth_missing' };
            const authB64 = String(authGot.b64).replace(/\s/g, '');
            const authSha = await __cardShaOfB64(authB64);
            if (winEnt.sha && authSha !== winEnt.sha) return { confirmed: false, outcome: 'winner_sha_mismatch' };
            const liveMirSha = await __readCardAuthoritySha(`${base}/character.png`);
            if (liveMirSha === authSha) {
                return { confirmed: true, outcome: 'winner_mirror_intact', idx: postIdx };
            }
            const mirEnts = await Gitee.listEntries(base, { fresh: true });
            const mSingle = mirEnts.find((e) => e && e.type === 'file' && e.name === 'character.png');
            const mMan = mirEnts.find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json');
            const curSnap = {
                singleSha: (mSingle && mSingle.sha) || null,
                manifestSha: (mMan && mMan.sha) || null,
            };
            const verifyWin = async () => {
                const lIdx = await __cardsLoad(charName, true, { strict: true });
                const lEnt = (lIdx && lIdx.primary === winEnt.id) ? (lIdx.cards.find((c) => c && c.id === winEnt.id) || null) : null;
                if (!lIdx || lIdx.primary !== winEnt.id || !lEnt || !__isSameCardVersion(lEnt, winEnt)) {
                    throw new SyncError('写后镜像自愈期间主卡再次换代，停止覆写', {
                        category: 'conflict', code: 'CARD_MIRROR_SUPERSEDED', status: 409, path: `${base}/character.png`,
                    });
                }
            };
            await verifyWin();
            await __cardPutSmart(base, authB64, {
                expectedSnapshot: curSnap,
                verifyBeforeCommit: verifyWin,
                forceVersioned: Boolean(Number(postIdx.mirrorEpoch || 0) > 0),
            });
            const afterRepairIdx = await __cardsLoad(charName, true, { strict: true });
            const afterWin = (afterRepairIdx && afterRepairIdx.primary === winEnt.id)
                ? (afterRepairIdx.cards.find((c) => c && c.id === winEnt.id) || null)
                : null;
            if (afterRepairIdx && afterRepairIdx.primary === winEnt.id && afterWin && __isSameCardVersion(afterWin, winEnt)) {
                settings.lastCloudSha[`${base}/character.png`] = authSha;
                return { confirmed: true, outcome: 'repaired_to_winner', idx: afterRepairIdx };
            }
            return { confirmed: false, outcome: 'changed_during_repair' };
        } catch (err) {
            return { confirmed: false, outcome: 'verify_error', error: err };
        }
    }

    // 跨重载角色卡待办恢复：
    // - 若本代 ver 就是当前权威赢家：按快照清理 prevFile，并为主卡补齐 character.png 兼容镜像（提交前复核赢家）；
    // - 若本代未生效或已被第三方新版取代：严禁改动 cards.json / 第三方正文 / 镜像，仅清理未被任何条目引用的本任务暂存对象；
    // - 任一步遇网络故障均保留待办供下次恢复重试。
    async function resumePendingCardOps(charNameFilter = '') {
        const summary = { processed: 0, recovered: 0, superseded: 0, cleaned: 0, failed: 0, items: [] };
        const allEntries = __csAllPendingCardEntries();
        if (!allEntries.length) return summary;
        const curSig = __csCardBackendSig();
        const keys = allEntries
            .filter(([, rec]) => !charNameFilter || rec.charName === charNameFilter)
            .map(([k]) => k);
        for (const key of keys) {
            const task = (settings && settings.pendingLegacyMaterializeOps && settings.pendingLegacyMaterializeOps[key])
                || (settings && settings.pendingCardOps && settings.pendingCardOps[key]);
            if (!task || typeof task !== 'object') continue;
            if (task.backendSig && curSig && task.backendSig !== curSig) {
                await __csClearCardPendingOp(key, task.ver);
                summary.cleaned++;
                summary.items.push({ key, outcome: 'backend_changed_cleared' });
                continue;
            }
            summary.processed++;
            const charName = String(task.charName || '');
            const cardId = String(task.cardId || '');
            const base = `sync/${charName}`;
            const stagedPath = task.file ? `${base}/${task.file}` : '';
            const prevPath = task.prevFile ? `${base}/${task.prevFile}` : '';
            try {
                let idx = await __cardsLoad(charName, true, { strict: true });
                let cards = (idx && Array.isArray(idx.cards)) ? idx.cards : [];

                // A) 世界书清理中断恢复（严禁误删任何仍被索引引用的世界书）
                if (task.stage === 'cleanup_world') {
                    const wOk = await __cleanupUnreferencedWorldFile(charName, task.worldFile, task.worldSha || '', task.worldCommitId || '', cards);
                    if (wOk) {
                        await __csClearCardPendingOp(key, task.ver);
                        summary.cleaned++;
                        summary.items.push({ key, outcome: 'world_cleaned' });
                    } else {
                        summary.failed++;
                        summary.items.push({ key, outcome: 'world_cleanup_retry' });
                    }
                    continue;
                }

                // A2) 分块提交最后窗口并发冲突待恢复（仅当清单仍归本次发布且归属未变时条件撤销；遇未知版本/读错/回执不明立即止步保现场；分块清理失败必须保留待办供重试）
                if (task.stage === 'single_conflict_reconcile') {
                    const recSinglePath = String(task.singlePath || `${base}/character.png`);
                    const recManifestPath = String(task.manifestPath || `${recSinglePath}.manifest.json`);
                    const recPartsDir = String(task.partsDir || `${recSinglePath}.parts`);
                    const recPrefix = String(task.partPrefix || '');
                    const recChunks = Number.isInteger(task.partChunks) && task.partChunks > 0 ? task.partChunks : 0;
                    const recPartShas = (task.partShas && typeof task.partShas === 'object' && Object.keys(task.partShas).length) ? task.partShas : null;
                    const isOwnRecPartName = __buildExactCardPartMatcher(recPrefix, recChunks);
                    const cleanOwnPrefixIfUnreferenced = async () => {
                        if (!recPrefix) return { ok: true, deleted: 0, failed: 0, remaining: 0, stillReferenced: false };
                        const curM = await Gitee.getText(recManifestPath);
                        const refCheck = __checkManifestPrefixCleanable(curM, recPrefix);
                        if (!refCheck.safeToClean) {
                            return { ok: false, deleted: 0, failed: 0, remaining: -1, stillReferenced: true };
                        }
                        const pList = (await Gitee.listEntries(recPartsDir, { fresh: true }))
                            .filter((e) => e && e.type === 'file' && isOwnRecPartName(e.name));
                        if (!pList.length) return { ok: true, deleted: 0, failed: 0, remaining: 0, stillReferenced: false };
                        const postM = await Gitee.getText(recManifestPath);
                        const postCheck = __checkManifestPrefixCleanable(postM, recPrefix);
                        if (!postCheck.safeToClean) {
                            return { ok: false, deleted: 0, failed: 0, remaining: pList.length, stillReferenced: true };
                        }
                        const evCheck = __csValidatePartShasEvidence(recPrefix, recChunks, recPartShas, pList.map((e) => e.name));
                        if (!evCheck.ok) {
                            // 缺失或残缺原写入分块版本校验记录：禁止部分删除或用当前目录补授权，保守 0 删除并保留待办提示核对！
                            return { ok: false, deleted: 0, failed: 0, remaining: pList.length, stillReferenced: false, missingPins: true };
                        }
                        let deleted = 0;
                        let failed = 0;
                        for (const pe of pList) {
                            const wantPartSha = String(recPartShas[pe.name]);
                            if (String(pe.sha || '').toLowerCase() !== wantPartSha.toLowerCase()) continue;
                            try {
                                await Gitee.deleteFile(pe.path, String(pe.sha || wantPartSha), 'cleanup revoked conflict card chunk', { requireConditional: true });
                                deleted++;
                            } catch {
                                failed++;
                            }
                        }
                        let remaining = failed;
                        try {
                            const afterList = (await Gitee.listEntries(recPartsDir, { fresh: true }))
                                .filter((e) => {
                                    if (!e || e.type !== 'file' || !isOwnRecPartName(e.name)) return false;
                                    const pin = Object.prototype.hasOwnProperty.call(recPartShas, e.name) ? recPartShas[e.name] : '';
                                    if (!__csValidPartPinSha(pin)) return true;
                                    return String(e.sha || '').toLowerCase() === String(pin).toLowerCase();
                                });
                            remaining = afterList.length;
                        } catch {
                            return { ok: false, deleted, failed: Math.max(failed, 1), remaining: -1, stillReferenced: false };
                        }
                        return { ok: failed === 0 && remaining === 0, deleted, failed, remaining, stillReferenced: false };
                    };
                    const finishReconcileCleanup = async (doneBucket, doneOutcome, cardRestored = true) => {
                        const cRes = await cleanOwnPrefixIfUnreferenced();
                        if (cRes.ok) {
                            await __csClearCardPendingOp(key, task.ver);
                            summary[doneBucket]++;
                            summary.items.push({ key, outcome: doneOutcome, deletedParts: cRes.deleted });
                        } else {
                            summary.failed++;
                            summary.items.push({
                                key,
                                outcome: cRes.stillReferenced
                                    ? 'reconcile_parts_still_referenced'
                                    : (cRes.missingPins ? 'reconcile_parts_missing_pins' : 'reconcile_parts_cleanup_pending'),
                                cardRestored,
                                deletedParts: cRes.deleted,
                                failedParts: cRes.failed,
                                remainingParts: cRes.remaining,
                            });
                            recordDiag('warn', 'card-recovery', '冲突清单已处理，但部分废弃分块清理未完成（已保留待办供重试）', {
                                deleted: cRes.deleted,
                                failed: cRes.failed,
                                remaining: cRes.remaining,
                            });
                        }
                    };
                    // 提交前暂存/冲突中止产生的未引用孤块待办：严禁触碰任何清单或单文件，仅在严格证实未引用时清理本前缀孤块！
                    if (task.preCommitOrphanOnly) {
                        await finishReconcileCleanup('cleaned', 'reconcile_orphan_parts_cleaned', true);
                        continue;
                    }
                    // 若角色已升级为多卡索引模式，归属已变 ⇒ 禁止删除清单，仅在清单未引用旧前缀时清理残留孤块
                    if (idx) {
                        await finishReconcileCleanup('superseded', 'reconcile_superseded_multi', false);
                        continue;
                    }
                    const curMan = await Gitee.getText(recManifestPath);
                    if (curMan && curMan.content) __assertNotUnsupportedManifestText(curMan.content);
                    if (!curMan) {
                        await finishReconcileCleanup('cleaned', 'reconcile_already_gone', true);
                        continue;
                    }
                    // 识别本次发布：若写回执丢失导致 manifestSha 未知（空串），按完整清单正文（含唯一 partPrefix）与实时版本核实，绝不把未知 SHA 误判为已被取代！
                    const matchesContent = Boolean(task.manifestContent && curMan.content === task.manifestContent);
                    const matchesKnownSha = Boolean(!task.manifestSha || curMan.sha === task.manifestSha);
                    const matchesKnownCommit = Boolean(!task.manifestCommitId || !curMan.lastCommitId || curMan.lastCommitId === task.manifestCommitId);
                    if (!matchesContent || !matchesKnownSha || !matchesKnownCommit) {
                        await finishReconcileCleanup('superseded', 'reconcile_superseded', false);
                        continue;
                    }
                    const curSingle = await csCfShaOnly(recSinglePath, () => Gitee.getBase64(recSinglePath));
                    const hasConflictingSingle = Boolean(
                        curSingle && curSingle.sha && (!task.hadPrevSingle || curSingle.sha !== task.prevSingleSha)
                    );
                    if (!hasConflictingSingle) {
                        // 复核证实无并发单文件冲突（此前仅是读错或独自写入丢回执）⇒ 本次分块清单完好有效，保留 A 端全部内容
                        await __csClearCardPendingOp(key, task.ver);
                        summary.recovered++;
                        summary.items.push({ key, outcome: 'reconcile_confirmed_intact' });
                        continue;
                    }
                    // 再次确认未升级为多卡
                    const idxRecheck = await __cardsLoad(charName, true, { strict: true });
                    if (idxRecheck) {
                        summary.superseded++;
                        summary.items.push({ key, outcome: 'reconcile_superseded_multi' });
                        continue;
                    }
                    if (recPrefix) {
                        let parsedCurChunks = recChunks;
                        if (!parsedCurChunks) {
                            try {
                                const pm = __parseCardManifestStrict(curMan.content || '');
                                if (pm && Number.isInteger(pm.chunks) && pm.chunks > 0) parsedCurChunks = pm.chunks;
                            } catch { }
                        }
                        const preManEv = __csValidatePartShasEvidence(recPrefix, parsedCurChunks, recPartShas);
                        if (!preManEv.ok) {
                            summary.failed++;
                            summary.items.push({
                                key,
                                outcome: 'reconcile_parts_missing_pins',
                                cardRestored: false,
                                deletedParts: 0,
                                failedParts: 0,
                                remainingParts: parsedCurChunks || -1,
                            });
                            continue;
                        }
                    }
                    const liveManSha = String(task.manifestSha || curMan.sha || '');
                    const liveManCommitId = String(task.manifestCommitId || curMan.lastCommitId || '');
                    await Gitee.deleteFile(recManifestPath, liveManSha, 'reconcile revoke conflicted chunk manifest', {
                        requireConditional: true,
                        ...(liveManCommitId ? { expectedCommitId: liveManCommitId } : {}),
                    });
                    await finishReconcileCleanup('cleaned', 'reconcile_revoked_conflict', true);
                    continue;
                }

                // A2) 首次旧卡物化建档（legacyMaterialize -> cards.json）发布与冲突恢复：
                // - cleanup_staged：已由发布方自身中止，可直接按归属校验清理未引用临时副本（不触碰 cards.json）；
                // - copy_staging / index_committing：
                //   · 若云端尚无 cards.json（!idx）：绝不新建空 cards.json（避免旧版 0.14.0/0.14.1 将有原卡的目录误判为已删空而覆盖原卡！），
                //     亦绝不删除仍可能被另一窗口迟到发布的临时副本 ⇒ 保守暂停回收、0 删 0 写并保留待办；
                //   · 若云端已有 cards.json（idx !== null）：经同一权威索引判定 winner / dead 或在既有索引上条件作废后再决定清理！
                // - legacy_materialize_conflict：已发布但源路径/副本分叉，保留双份内容与待办暴露冲突。
                if (task.isLegacyMaterialize) {
                    if ((task.stage === 'copy_staging' || task.stage === 'index_committing') && !idx) {
                        summary.failed++;
                        summary.items.push({
                            key,
                            outcome: 'failed',
                            reason: 'legacy_materialize_fence_deferred',
                            error: '首次多卡建档尚无云端索引且无法在不创建空索引的前提下证明另一窗口已停止发布，已保守暂停回收并保留临时副本与待办',
                        });
                        continue;
                    }
                    let curEntry = cards.find((c) => c && c.id === cardId) || null;
                    let elig = (task.stage === 'cleanup_staged')
                        ? 'dead'
                        : __csEvalCardTaskEligibility(idx, task);
                    if ((task.stage === 'copy_staging' || task.stage === 'index_committing')
                        && (elig === 'eligible_create' || elig === 'eligible_update' || elig === 'eligible_takeover')) {
                        const fenced = await __csFenceUnappliedCardPublish(charName, task);
                        if (fenced.idx) {
                            idx = fenced.idx;
                            cards = Array.isArray(idx.cards) ? idx.cards : [];
                            curEntry = cards.find((c) => c && c.id === cardId) || null;
                        }
                        elig = __csEvalCardTaskEligibility(idx, task);
                    }
                    if (elig !== 'winner') {
                        if ((task.stage === 'copy_staging' || task.stage === 'index_committing') && elig !== 'dead') {
                            throw new SyncError(`首次多卡建档待办尚未确认作废（${elig}），已停止清理临时副本`, {
                                category: 'conflict', code: 'CARD_FENCE_INCOMPLETE', path: stagedPath || `sync/${charName}/cards.json`,
                            });
                        }
                        const stillReferenced = Boolean(task.file && cards.some((c) => c && c.file === task.file));
                        let cleanRes = { ok: true, outcome: 'absent' };
                        if (stagedPath && !stillReferenced) {
                            cleanRes = await __cleanupVerifiedUnreferencedStagedCopy(stagedPath, {
                                expectedSha: task.sha || '',
                                expectedMode: task.expectedMode || '',
                                partPrefix: task.partPrefix || '',
                                partChunks: Number(task.partChunks) || 0,
                                partShas: task.partShas || null,
                                expectedManifestSha: task.manifestSha || '',
                                expectedManifestCommitId: task.manifestCommitId || '',
                                manifestDeleteAttempted: Boolean(task.manifestDeleteAttempted),
                                manifestDeleted: Boolean(task.manifestDeleted),
                                onBeforeManifestDelete: async (parsedMan, curMan) => {
                                    const nextPfx = String((parsedMan && parsedMan.partPrefix) || task.partPrefix || '').trim();
                                    const nextChunks = Number((parsedMan && parsedMan.chunks) || task.partChunks || 0) || 0;
                                    const nextManSha = String((curMan && curMan.sha) || task.manifestSha || '');
                                    const nextManCid = String((curMan && curMan.lastCommitId) || task.manifestCommitId || '');
                                    if (!task.manifestDeleteAttempted || nextPfx !== task.partPrefix || nextChunks !== (Number(task.partChunks) || 0) || nextManSha !== (task.manifestSha || '') || nextManCid !== (task.manifestCommitId || '')) {
                                        await __csSetCardPendingOp(key, {
                                            ...task,
                                            partPrefix: nextPfx,
                                            partChunks: nextChunks,
                                            manifestSha: nextManSha,
                                            manifestCommitId: nextManCid,
                                            manifestDeleteAttempted: true,
                                        }, {
                                            strict: true, label: '记录分块临时副本唯一前缀与清单版本以支持断网续清',
                                        });
                                        task.partPrefix = nextPfx;
                                        task.partChunks = nextChunks;
                                        task.manifestSha = nextManSha;
                                        task.manifestCommitId = nextManCid;
                                        task.manifestDeleteAttempted = true;
                                    }
                                },
                                onAfterManifestDelete: async () => {
                                    if (!task.manifestDeleted) {
                                        task.manifestDeleted = true;
                                        await __csSetCardPendingOp(key, { ...task, manifestDeleteAttempted: true, manifestDeleted: true }, {
                                            strict: false, label: '标记临时分块清单已删除',
                                        });
                                    }
                                },
                            });
                        }
                        if (!cleanRes.ok) {
                            summary.failed++;
                            const errMsg = cleanRes.outcome === 'recreated_manifest_conflict'
                                ? '首次建档临时清单版本已变化且仍引用本次分块，为防止误删已保留清单、分块与恢复待办'
                                : (cleanRes.outcome === 'ambiguous_manifest_delete_state'
                                    ? '上次删除临时清单回执不明且无法证明当前清单未被重建，为防止误删已保留清单、分块与恢复待办，请核对后再处理'
                                    : ((cleanRes.reason === 'missing_part_shas' || cleanRes.reason === 'missing_part_prefix_or_shas' || cleanRes.reason === 'missing_ownership_evidence')
                                        ? '缺少整卡校验摘要、分块归属前缀或原写入分块版本校验记录，且云端仍存在暂存文件或分块，为防止误删已保留文件与恢复待办，请核对后再处理'
                                        : '清理未引用首次建档临时副本失败，已保留待办供重试'));
                            summary.items.push({ key, outcome: 'failed', reason: cleanRes.reason || cleanRes.outcome || 'cleanup_failed', error: errMsg });
                            continue;
                        }
                        await __csClearCardPendingOp(key, task.ver);
                        if (cleanRes.outcome === 'foreign_preserved') {
                            summary.superseded++;
                            summary.items.push({ key, outcome: 'legacy_materialize_copy_foreign_preserved', cleanedOk: true });
                        } else {
                            summary.cleaned++;
                            summary.items.push({
                                key,
                                outcome: task.stage === 'copy_staging' ? 'legacy_materialize_copy_cleaned' : 'legacy_materialize_unapplied_cleaned',
                                cleanedOk: true,
                            });
                        }
                        continue;
                    }
                    const curMirMan = await Gitee.getText(`${base}/character.png.manifest.json`);
                    if (curMirMan && curMirMan.content) {
                        __assertNotBlockedLegacyV1Manifest(curMirMan.content, `${base}/character.png.manifest.json`, {
                            storeAsSingle: true,
                        });
                    }
                    const mirMatches = task.sha
                        ? await __readCardContentMatchesSha(`${base}/character.png`, task.sha)
                        : Boolean(await __readCardAuthoritySha(`${base}/character.png`));
                    const stagedMatches = (stagedPath && task.sha)
                        ? await __readCardContentMatchesSha(stagedPath, task.sha)
                        : true;
                    if (!mirMatches || !stagedMatches) {
                        throw new SyncError(
                            '首次多卡建档索引已发布，但旧版源路径或建档副本已被另一端更新为不同版本；为防止误覆盖或删卡已保留双份内容与恢复待办，请核对两份内容后再同步',
                            {
                                category: 'conflict',
                                code: 'CARD_LEGACY_MATERIALIZE_CONFLICT',
                                path: !stagedMatches ? stagedPath : `${base}/character.png`,
                            },
                        );
                    }
                    await __csClearCardPendingOp(key, task.ver);
                    summary.recovered++;
                    summary.items.push({ key, outcome: 'legacy_materialize_confirmed_intact' });
                    continue;
                }

                // B) 主卡交接镜像恢复：按当前权威主卡补齐镜像，并与正常发布/交接共用写后复核与自愈（支持中断后按 pinnedMirrorCleanup 续清剩余旧分块！）
                if (task.stage === 'mirror_syncing' && task.handover) {
                    if (task.pinnedMirrorCleanup || !cards.length) {
                        const emptyRes = await __csPostWriteVerifyAndRepairMirror(charName, cardId, task, { pendingKey: key, pendingTask: task });
                        if (!emptyRes || !emptyRes.confirmed) {
                            throw (emptyRes && emptyRes.error) || new SyncError(`空索引镜像复核清理未确认：${charName}`, { category: 'network', code: 'HANDOVER_VERIFY_PENDING' });
                        }
                        await __csClearCardPendingOp(key, task.ver);
                        if (emptyRes.outcome === 'empty_clean' || emptyRes.outcome === 'repaired_empty' || emptyRes.outcome === 'no_index') {
                            summary.cleaned++;
                            summary.items.push({ key, outcome: 'handover_empty_cleaned' });
                        } else {
                            summary.superseded++;
                            summary.items.push({ key, outcome: 'handover_healed_to_winner' });
                        }
                        continue;
                    }
                    const winEnt = idx && idx.primary ? cards.find((c) => c && c.id === idx.primary) : null;
                    if (!winEnt) {
                        await __csClearCardPendingOp(key, task.ver);
                        summary.superseded++;
                        summary.items.push({ key, outcome: 'handover_no_primary' });
                        continue;
                    }
                    const isSameTarget = Boolean(winEnt.id === cardId && __isSameCardVersion(winEnt, task));
                    const authPath = __entryPath(charName, winEnt);
                    const authGot = await __cardGetSmart(authPath);
                    if (!authGot || !authGot.b64) {
                        throw new SyncError(`恢复主卡交接镜像时读取权威角色卡失败：${authPath}`, {
                            category: 'integrity', code: 'CARD_RECOVERY_AUTH_MISSING', path: authPath,
                        });
                    }
                    const authB64 = String(authGot.b64).replace(/\s/g, '');
                    const authSha = await __cardShaOfB64(authB64);
                    if (winEnt.sha && authSha !== winEnt.sha) {
                        throw new SyncError(`恢复主卡交接镜像时权威卡摘要不匹配：${authPath}`, {
                            category: 'integrity', code: 'CARD_RECOVERY_SHA_MISMATCH', path: authPath,
                        });
                    }
                    const verifyHandoverWin = async () => {
                        const lIdx = await __cardsLoad(charName, true, { strict: true });
                        const lEnt = (lIdx && lIdx.primary === winEnt.id) ? lIdx.cards.find((c) => c && c.id === winEnt.id) : null;
                        if (!lIdx || lIdx.primary !== winEnt.id || !lEnt || !__isSameCardVersion(lEnt, winEnt)) {
                            throw new SyncError(`主卡交接恢复期间目标已换代，停止覆写镜像`, {
                                category: 'conflict', code: 'CARD_MIRROR_SUPERSEDED', status: 409, path: `${base}/character.png`,
                            });
                        }
                    };
                    await verifyHandoverWin();
                    const mirEntries = await Gitee.listEntries(base, { fresh: true });
                    const mSingle = mirEntries.find((e) => e && e.type === 'file' && e.name === 'character.png');
                    const mMan = mirEntries.find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json');
                    const curMirSnap = {
                        singleSha: (mSingle && mSingle.sha) || null,
                        manifestSha: (mMan && mMan.sha) || null,
                    };
                    const curMirSha = await __readCardAuthoritySha(`${base}/character.png`);
                    const curMirrorEpoch = Number((idx && idx.mirrorEpoch) || 0);
                    // 与删卡交接一致：首代交接仍按原形态直写（非同字节），跨第二代或已换代一律强制版本化 v2 清单！
                    const wantForceVer = Boolean(
                        (isSameTarget && task.forceVersioned)
                        || (!isSameTarget && curMirrorEpoch > 0)
                        || curMirrorEpoch >= 2
                    );
                    const needMirrorWrite = Boolean(
                        wantForceVer
                            ? (!curMirSnap.manifestSha || curMirSha !== authSha)
                            : (curMirSha !== authSha || (authB64.length <= CARD_CHUNK_CHARS && curMirSnap.manifestSha !== null))
                    );
                    let handoverPostRes = null;
                    if (needMirrorWrite) {
                        try {
                            await __cardPutSmart(base, authB64, {
                                expectedSnapshot: curMirSnap,
                                verifyBeforeCommit: verifyHandoverWin,
                                forceVersioned: wantForceVer,
                            });
                            handoverPostRes = await __csPostWriteVerifyAndRepairMirror(charName, winEnt.id, winEnt);
                        } catch (hErr) {
                            if (hErr && (hErr.code === 'CARD_LEGACY_V1_MIGRATION_BLOCKED' || hErr.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION')) {
                                throw hErr;
                            }
                            const isSup = Boolean(hErr && (hErr.code === 'CARD_MIRROR_SUPERSEDED' || __isCardConflictErr(hErr)));
                            if (isSup) {
                                handoverPostRes = await __csPostWriteVerifyAndRepairMirror(charName, winEnt.id, winEnt);
                            } else {
                                let lostAckConfirmed = false;
                                try {
                                    const liveMirSha = await __readCardAuthoritySha(`${base}/character.png`);
                                    const hasMirMan = Boolean(await Gitee.getText(`${base}/character.png.manifest.json`));
                                    if (liveMirSha === authSha && (!wantForceVer || hasMirMan)) {
                                        handoverPostRes = await __csPostWriteVerifyAndRepairMirror(charName, winEnt.id, winEnt);
                                        if (handoverPostRes && handoverPostRes.confirmed) lostAckConfirmed = true;
                                    }
                                } catch { lostAckConfirmed = false; }
                                if (!lostAckConfirmed) throw hErr;
                            }
                        }
                    } else {
                        handoverPostRes = await __csPostWriteVerifyAndRepairMirror(charName, winEnt.id, winEnt);
                    }
                    if (!handoverPostRes || !handoverPostRes.confirmed) {
                        throw (handoverPostRes && handoverPostRes.error) || new SyncError(`主卡交接镜像写后复核未确认：${charName}`, {
                            category: 'network', code: 'HANDOVER_POST_VERIFY_FAILED', path: `${base}/character.png`,
                        });
                    }
                    if (handoverPostRes.outcome === 'still_winner') {
                        settings.lastCloudSha[`${base}/character.png`] = authSha;
                    }
                    await __csClearCardPendingOp(key, task.ver);
                    if (isSameTarget && handoverPostRes.outcome === 'still_winner') {
                        summary.recovered++;
                        summary.items.push({ key, outcome: 'handover_recovered' });
                    } else if (handoverPostRes.outcome === 'empty_clean' || handoverPostRes.outcome === 'repaired_empty') {
                        summary.cleaned++;
                        summary.items.push({ key, outcome: 'handover_empty_cleaned' });
                    } else {
                        summary.superseded++;
                        summary.items.push({ key, outcome: 'handover_healed_to_winner' });
                    }
                    continue;
                }

                let curEntry = cards.find((c) => c && c.id === cardId) || null;
                let elig = task.stage === 'cleanup_staged' ? 'dead' : __csEvalCardTaskEligibility(idx, task);
                let fencedHere = false;

                // 与发布方共用唯一资格判定：只要本任务在当前索引下仍具提交/接替资格（eligible_update / eligible_create / eligible_takeover），
                // 严禁直接删正文！必须先经 cards.json 递增对应单调作废代数并重算资格：
                // - 若栅栏前延迟提交已先胜出（winner）：立刻转为向前完成镜像补齐；
                // - 仅当资格确认为 'dead' 时才允许回收暂存正文！
                if (task.stage === 'index_committing' && (elig === 'eligible_update' || elig === 'eligible_create' || elig === 'eligible_takeover')) {
                    const fenced = await __csFenceUnappliedCardPublish(charName, task);
                    if (fenced.idx) {
                        idx = fenced.idx;
                        cards = Array.isArray(idx.cards) ? idx.cards : [];
                        curEntry = cards.find((c) => c && c.id === cardId) || null;
                    }
                    elig = __csEvalCardTaskEligibility(idx, task);
                    if (fenced.outcome === 'fenced') {
                        fencedHere = true;
                    }
                }

                if (elig === 'winner' && curEntry) {
                    if (prevPath && task.prevFile !== curEntry.file) {
                        await __cleanupSupersededCardFile(prevPath, {
                            singleSha: task.prevSingleSha || null,
                            manifestSha: task.prevManifestSha || null,
                            expectedSha: task.prevSha || '',
                        });
                    }
                    if (task.prevWorldFile && task.prevWorldFile !== curEntry.world) {
                        await __cleanupUnreferencedWorldFile(charName, task.prevWorldFile, task.prevWorldSha || '', task.prevWorldCommitId || '', cards);
                    }
                    if (idx && idx.primary === cardId) {
                        const authPath = __entryPath(charName, curEntry);
                        const authGot = await __cardGetSmart(authPath);
                        if (!authGot || !authGot.b64) {
                            throw new SyncError(`恢复兼容镜像时读取权威角色卡失败：${authPath}`, {
                                category: 'integrity', code: 'CARD_RECOVERY_AUTH_MISSING', path: authPath,
                            });
                        }
                        const authB64 = String(authGot.b64).replace(/\s/g, '');
                        const authSha = await __cardShaOfB64(authB64);
                        if (task.sha && authSha !== task.sha) {
                            throw new SyncError(`恢复兼容镜像时权威卡摘要不匹配：${authPath}`, {
                                category: 'integrity', code: 'CARD_RECOVERY_SHA_MISMATCH', path: authPath,
                            });
                        }
                        const verifyWinner = async () => {
                            const latestIdx = await __cardsLoad(charName, true, { strict: true });
                            const latestEnt = latestIdx && Array.isArray(latestIdx.cards)
                                ? latestIdx.cards.find((c) => c && c.id === cardId)
                                : null;
                            if (!latestIdx || latestIdx.primary !== cardId || !latestEnt || latestEnt.ver !== task.ver || latestEnt.sha !== authSha) {
                                throw new SyncError(`角色卡「${charName}」(${cardId}) 已被更新版本接替，停止旧恢复任务覆盖镜像`, {
                                    category: 'conflict', code: 'CARD_MIRROR_SUPERSEDED', status: 409, path: `${base}/character.png`,
                                });
                            }
                        };
                        await verifyWinner();
                        const mirEntries = await Gitee.listEntries(base, { fresh: true });
                        const mSingle = mirEntries.find((e) => e && e.type === 'file' && e.name === 'character.png');
                        const mMan = mirEntries.find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json');
                        const curMirSnap = {
                            singleSha: (mSingle && mSingle.sha) || null,
                            manifestSha: (mMan && mMan.sha) || null,
                        };
                        const curMirSha = await __readCardAuthoritySha(`${base}/character.png`);
                        const wantForceVer = Boolean(task.forceVersioned || Number((idx && idx.mirrorEpoch) || 0) > 0);
                        const needMirrorWrite = Boolean(
                            wantForceVer
                                ? (!curMirSnap.manifestSha || curMirSha !== authSha)
                                : (curMirSha !== authSha || (authB64.length <= CARD_CHUNK_CHARS && curMirSnap.manifestSha !== null))
                        );
                        let winnerPostRes = null;
                        if (needMirrorWrite) {
                            try {
                                await __cardPutSmart(base, authB64, {
                                    expectedSnapshot: curMirSnap,
                                    verifyBeforeCommit: verifyWinner,
                                    forceVersioned: wantForceVer,
                                });
                                winnerPostRes = await __csPostWriteVerifyAndRepairMirror(charName, cardId, curEntry);
                            } catch (mErr) {
                                if (mErr && (mErr.code === 'CARD_LEGACY_V1_MIGRATION_BLOCKED' || mErr.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION')) {
                                    throw mErr;
                                }
                                let supersededDuringMirror = Boolean(mErr && (mErr.code === 'CARD_MIRROR_SUPERSEDED' || __isCardConflictErr(mErr)));
                                if (!supersededDuringMirror) {
                                    try {
                                        const afterIdx = await __cardsLoad(charName, true, { strict: true });
                                        const afterEnt = afterIdx && Array.isArray(afterIdx.cards)
                                            ? afterIdx.cards.find((c) => c && c.id === cardId)
                                            : null;
                                        if (!afterIdx || afterIdx.primary !== cardId || !afterEnt || afterEnt.ver !== task.ver) {
                                            supersededDuringMirror = true;
                                        }
                                    } catch { supersededDuringMirror = false; }
                                }
                                if (supersededDuringMirror) {
                                    winnerPostRes = await __csPostWriteVerifyAndRepairMirror(charName, cardId, curEntry);
                                    if (!winnerPostRes || !winnerPostRes.confirmed) {
                                        throw (winnerPostRes && winnerPostRes.error) || mErr;
                                    }
                                    await __csClearCardPendingOp(key, task.ver);
                                    summary.superseded++;
                                    summary.items.push({ key, outcome: 'superseded_during_mirror' });
                                    continue;
                                }
                                let mirrorActuallySynced = false;
                                try {
                                    const liveMirSha = await __readCardAuthoritySha(`${base}/character.png`);
                                    const hasMirMan = Boolean(await Gitee.getText(`${base}/character.png.manifest.json`));
                                    if (liveMirSha === authSha && (!wantForceVer || hasMirMan)) {
                                        winnerPostRes = await __csPostWriteVerifyAndRepairMirror(charName, cardId, curEntry);
                                        if (winnerPostRes && winnerPostRes.confirmed) mirrorActuallySynced = true;
                                    }
                                } catch { mirrorActuallySynced = false; }
                                if (!mirrorActuallySynced) throw mErr;
                            }
                        } else {
                            winnerPostRes = await __csPostWriteVerifyAndRepairMirror(charName, cardId, curEntry);
                        }
                        if (!winnerPostRes || !winnerPostRes.confirmed) {
                            throw (winnerPostRes && winnerPostRes.error) || new SyncError(`恢复兼容镜像写后复核未确认：${charName}`, {
                                category: 'network', code: 'MIRROR_POST_VERIFY_FAILED', path: `${base}/character.png`,
                            });
                        }
                        if (winnerPostRes.outcome === 'still_winner') {
                            settings.lastCloudSha[`${base}/character.png`] = authSha;
                        }
                    }
                    settings.lastCloudSha[__entryPath(charName, curEntry)] = curEntry.sha || task.sha || '';
                    await __csClearCardPendingOp(key, task.ver);
                    summary.recovered++;
                    summary.items.push({ key, outcome: 'recovered' });
                } else {
                    if (task.stage === 'index_committing' && elig !== 'dead') {
                        throw new SyncError(`角色卡「${charName}」(${cardId}) 待办尚未确认作废（${elig}），已停止清理暂存正文`, {
                            category: 'conflict', code: 'CARD_FENCE_INCOMPLETE', path: stagedPath || `sync/${charName}/cards.json`,
                        });
                    }
                    const stillReferenced = Boolean(task.file && cards.some((c) => c && c.file === task.file));
                    let cleanedOk = true;
                    let cleanFailReason = '';
                    if (stagedPath && !stillReferenced) {
                        const normalCleanRes = await __cleanupVerifiedUnreferencedStagedCopy(stagedPath, {
                            expectedSha: task.sha || '',
                            expectedMode: task.expectedMode || '',
                            partPrefix: task.partPrefix || '',
                            partChunks: Number(task.partChunks) || 0,
                            partShas: task.partShas || null,
                            expectedManifestSha: task.manifestSha || '',
                            expectedManifestCommitId: task.manifestCommitId || '',
                            manifestDeleteAttempted: Boolean(task.manifestDeleteAttempted),
                            manifestDeleted: Boolean(task.manifestDeleted),
                            onBeforeManifestDelete: async (parsedMan, curMan) => {
                                const nextPfx = String((parsedMan && parsedMan.partPrefix) || task.partPrefix || '').trim();
                                const nextChunks = Number((parsedMan && parsedMan.chunks) || task.partChunks || 0) || 0;
                                const nextManSha = String((curMan && curMan.sha) || task.manifestSha || '');
                                const nextManCid = String((curMan && curMan.lastCommitId) || task.manifestCommitId || '');
                                if (!task.manifestDeleteAttempted || nextPfx !== task.partPrefix || nextChunks !== (Number(task.partChunks) || 0) || nextManSha !== (task.manifestSha || '') || nextManCid !== (task.manifestCommitId || '')) {
                                    await __csSetCardPendingOp(key, {
                                        ...task,
                                        partPrefix: nextPfx,
                                        partChunks: nextChunks,
                                        manifestSha: nextManSha,
                                        manifestCommitId: nextManCid,
                                        manifestDeleteAttempted: true,
                                    }, {
                                        strict: true, label: '记录分块暂存卡唯一前缀与清单版本以支持断网续清',
                                    });
                                    task.partPrefix = nextPfx;
                                    task.partChunks = nextChunks;
                                    task.manifestSha = nextManSha;
                                    task.manifestCommitId = nextManCid;
                                    task.manifestDeleteAttempted = true;
                                }
                            },
                            onAfterManifestDelete: async () => {
                                if (!task.manifestDeleted) {
                                    task.manifestDeleted = true;
                                    await __csSetCardPendingOp(key, { ...task, manifestDeleteAttempted: true, manifestDeleted: true }, {
                                        strict: false, label: '标记暂存分块清单已删除',
                                    });
                                }
                            },
                        });
                        cleanedOk = Boolean(normalCleanRes && normalCleanRes.ok);
                        if (!cleanedOk) cleanFailReason = String((normalCleanRes && (normalCleanRes.reason || normalCleanRes.outcome)) || 'cleanup_failed');
                    }
                    if (task.worldFile && !cards.some((c) => c && c.world === task.worldFile)) {
                        const worldCleanedOk = await __cleanupUnreferencedWorldFile(charName, task.worldFile, '', '', cards);
                        if (!worldCleanedOk) {
                            cleanedOk = false;
                            if (!cleanFailReason) cleanFailReason = 'world_cleanup_failed';
                        }
                    }
                    if (!cleanedOk) {
                        summary.failed++;
                        summary.items.push({ key, outcome: 'failed', reason: cleanFailReason || 'cleanup_failed', cleanedOk: false });
                        continue;
                    }
                    await __csClearCardPendingOp(key, task.ver);
                    const isSuperseded = Boolean(!fencedHere && curEntry && curEntry.ver && curEntry.ver !== task.prevVer && curEntry.ver !== task.ver);
                    if (isSuperseded) {
                        summary.superseded++;
                        summary.items.push({ key, outcome: 'superseded_preserved_winner', cleanedOk: true });
                    } else {
                        summary.cleaned++;
                        summary.items.push({ key, outcome: fencedHere ? 'fenced_and_cleaned' : 'unapplied_cleaned', cleanedOk: true });
                    }
                }
            } catch (err) {
                summary.failed++;
                summary.items.push({ key, outcome: 'failed', error: String((err && err.message) || err) });
                recordDiag('warn', 'card-recovery', '恢复角色卡待办失败（保留待办供重试）', { error: String((err && err.message) || err) });
            }
        }
        return summary;
    }

    function __shouldStoreCardSingle(cleanB64, forceVersioned = false) {
        if (forceVersioned) return false;
        if (typeof Gitee.isGithub === 'function' && Gitee.isGithub()) {
            return decodedBase64ByteLength(cleanB64) <= GITHUB_CARD_SINGLE_MAX_BYTES;
        }
        return cleanB64.length <= CARD_CHUNK_CHARS;
    }

    // dirOrFile: 传目录(旧调用) → 目录下 character.png；传以 .png 结尾的完整路径(0.13.0 卡级) → 直接用（__cardFileOf 已抽离至 src/core/card-identity.js）
    // v2 原子版本协议：写前先快照 prevMan + prevSingle，支持 expectedSnapshot 版本校验（拦截 beforeBody/beforeMirror 竞态）、
    // verifyBeforeCommit 赢家二次核验、以及 deferOldCleanup + rollbackIfUnapplied（拦截 index503 撕裂写！）。
    async function __cardPutSmart(dirOrFile, b64, opts = {}) {
        const singlePath = __cardFileOf(dirOrFile);
        const partsDir = `${singlePath}.parts`;
        const manifestPath = `${singlePath}.manifest.json`;
        const cleanB64 = String(b64 || '').replace(/\s/g, '');
        const cardSha = await __cardShaOfB64(cleanB64);
        const deferOldCleanup = Boolean(opts && opts.deferOldCleanup);
        const needPrevBodyForRollback = Boolean(opts && opts.capturePrevForRollback);
        const storeAsSingle = __shouldStoreCardSingle(cleanB64, Boolean(opts && opts.forceVersioned));
        // 仅单文件直写（createOnly 保护同路径）可按新鲜目录树跳过空单文件探针；
        // 分块发布及强制版本化镜像写的是独立清单路径，写前必须实时回源核实单文件不存在，绝不以树缺失证明！
        const allowSingleTreeMiss = Boolean(storeAsSingle && !needPrevBodyForRollback && opts && opts.expectedSnapshot && !opts.expectedSnapshot.singleSha);

        // 1) 写前快照当前权威版本（若调用方传入 expectedSnapshot，严禁把后读到的并发新版当作自己的写入基线！）
        //    同时保守拒写任何未来未知版本清单（v > 2）与受保护的旧版 v1 固定分块迁移！
        // Existing single-file edits only. One uncached directory read checks all three paths.
        const fastEdit = opts.verifySingleDirectory && storeAsSingle && opts.singleCardMode
            && !needPrevBodyForRollback && Gitee.isBatchCommitEnabled?.()
            && !opts.expectedSnapshot?.manifestSha && /^[a-f0-9]{40}$/.test(opts.expectedSnapshot?.singleSha || '')
            && singlePath.endsWith('/character.png');
        const dir = singlePath.slice(0, singlePath.lastIndexOf('/'));
        const target = fastEdit ? __csCardBackendSig() : null;
        const verifyEdit = (entries, expected) => {
            if (target !== __csCardBackendSig() || !Gitee.isBatchCommitEnabled()
                || !Array.isArray(entries) || entries.length >= 1000
                || entries.some(e => !e?.name || !e.type || e.name === 'cards.json' || e.name === 'character.png.manifest.json')
                || new Set(entries.map(e => e.name)).size !== entries.length
                || !entries.some(e => e.name === 'character.png' && e.type === 'file' && e.path === singlePath && e.sha === expected)) {
                throw new SyncError('角色目录或版本已变化，请核对后再同步', {
                    category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: singlePath,
                });
            }
        };
        if (fastEdit) verifyEdit(await Gitee.listEntries(dir, { fresh: true }), opts.expectedSnapshot.singleSha);
        const prevMan = fastEdit ? null : await Gitee.getText(manifestPath);
        let parsedPrevMan = null;
        if (prevMan && prevMan.content) {
            parsedPrevMan = __assertNotBlockedLegacyV1Manifest(prevMan.content, manifestPath, { storeAsSingle });
        }
        // 若写前已存在旧分块清单，在任何写入/迁移前锁定原分块名→SHA 快照！
        let prevPinnedParts = null;
        if (parsedPrevMan) {
            try {
                const prevTargetNames = new Set();
                for (let i = 0; i < parsedPrevMan.chunks; i++) {
                    prevTargetNames.add(`${parsedPrevMan.partPrefix}part-${String(i).padStart(4, '0')}`);
                }
                const prevPartList = await Gitee.listEntries(partsDir, { fresh: true });
                const pMap = new Map();
                for (const pe of (Array.isArray(prevPartList) ? prevPartList : [])) {
                    if (pe && pe.type === 'file' && prevTargetNames.has(pe.name) && pe.sha) {
                        pMap.set(pe.name, pe.sha);
                    }
                }
                prevPinnedParts = pMap;
            } catch {
                prevPinnedParts = null; // 无法锁定快照时，对旧版 v1 可复用名自动保守保留，绝不盲删！
            }
        }
        const prevSingle = fastEdit ? { sha: opts.expectedSnapshot.singleSha } : needPrevBodyForRollback
            ? await Gitee.getBase64(singlePath)
            : await csCfShaOnly(singlePath, () => Gitee.getBase64(singlePath), allowSingleTreeMiss ? { allowTreeMiss: true } : undefined);

        if (opts && opts.expectedSnapshot) {
            const exp = opts.expectedSnapshot;
            const curManSha = (prevMan && prevMan.sha) || null;
            const curSingleSha = (prevSingle && prevSingle.sha) || null;
            if (curManSha !== (exp.manifestSha || null) || curSingleSha !== (exp.singleSha || null)) {
                if (exp.fromTreeMiss) {
                    if (typeof Gitee.invalidateGhTree === 'function') Gitee.invalidateGhTree();
                    throw new SyncError('目录树缓存未命中但远端对象已存在，需实时回源重检', {
                        category: 'conflict', code: 'CARD_TREE_MISS_STALE', status: 409, path: singlePath,
                    });
                }
                throw new SyncError('角色卡存储版本在写入前已被另一端修改，已停止覆盖以保护新版', {
                    category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: singlePath,
                });
            }
        }
        if (!fastEdit && opts && typeof opts.verifyBeforeCommit === 'function') {
            await opts.verifyBeforeCommit();
        }

        if (storeAsSingle) {
            const putOpts = {
                requireConditional: true,
                ...(prevSingle && prevSingle.sha ? { sha: prevSingle.sha } : { createOnly: true }),
                ...(prevSingle && prevSingle.lastCommitId ? { expectedCommitId: prevSingle.lastCommitId } : {}),
            };
            let writtenCommitId = '';
            putOpts.onCommitId = (cid) => { writtenCommitId = String(cid || '').trim(); };
            const newSingleSha = await Gitee.putBase64(singlePath, cleanB64, prevSingle && prevSingle.sha ? prevSingle.sha : undefined, 'sync card', putOpts);

            if (prevMan && prevMan.sha) {
                // 缩小提交点：在删除旧清单切换读版本之前，再次执行 verifyBeforeCommit 复核归属/多卡升级状态！
                // 若在暂存小文件期间归属已变或复核读取失败：立即停止删除旧清单（0 DELETE）、不盲删暂存单文件，保留完整旧清单与旧分块！
                if (opts && typeof opts.verifyBeforeCommit === 'function') {
                    await opts.verifyBeforeCommit();
                }
                // 按写前快照 prevMan.sha 条件删除旧清单；
                // 若删除抛错（含 503 丢回执 / 409），必须先回读 manifestPath：
                //   · 仅当回读证实云端清单仍在（未生效）时，才回滚本次新单文件；
                //   · 若清单已消失（shrinkLost 实际已生效）或回读自身失败，绝不删新单文件，保住至少一份完整可读版本！
                try {
                    await Gitee.deleteFile(manifestPath, prevMan.sha, 'commit card shrink', {
                        requireConditional: true,
                        ...(prevMan.lastCommitId ? { expectedCommitId: prevMan.lastCommitId } : {}),
                    });
                } catch (delManErr) {
                    let confirmedManifestStillLive = false;
                    try {
                        const curManAfter = await Gitee.getText(manifestPath);
                        if (curManAfter && curManAfter.content) __assertNotUnsupportedManifestText(curManAfter.content);
                        confirmedManifestStillLive = Boolean(curManAfter !== null && curManAfter !== undefined);
                    } catch {
                        confirmedManifestStillLive = false; // 回读失败或遇未知新版本 ⇒ 停止清理！
                    }
                    if (confirmedManifestStillLive) {
                        try {
                            await Gitee.deleteFile(singlePath, newSingleSha, 'rollback unapplied shrink single', {
                                requireConditional: true,
                                ...(writtenCommitId ? { expectedCommitId: writtenCommitId } : {}),
                            });
                        } catch { }
                    }
                    throw delManErr;
                }
                // 防 404 幂等删除双赢（doubleShrink）及旧客户端在删清单瞬间重写新分块清单：
                // 核实当前单文件仍是本次写入的赢家 且 清单未重新出现接管读取，否则立即中止并报冲突（绝不误删对方新分块！）
                const winnerSingle = await csCfShaOnly(singlePath, () => Gitee.getBase64(singlePath));
                if (!winnerSingle || winnerSingle.sha !== newSingleSha) {
                    throw new SyncError('角色卡在缩小提交期间已被另一端更新为新版，本次上传未生效', {
                        category: 'conflict', code: 'CARD_SHRINK_SUPERSEDED', status: 409, path: singlePath,
                    });
                }
                const afterShrinkMan = await Gitee.getText(manifestPath);
                if (afterShrinkMan !== null && afterShrinkMan !== undefined) {
                    if (afterShrinkMan.content) __assertNotUnsupportedManifestText(afterShrinkMan.content);
                    throw new SyncError('角色卡在迁移为单文件期间已被另一端重新写入分块版本，本次上传已中止以保护对方版本，请重试同步', {
                        category: 'conflict', code: 'CARD_SHRINK_SUPERSEDED', status: 409, path: manifestPath,
                    });
                }
                const finalizeCleanup = async () => {
                    await __cleanupCardVersionParts(partsDir, prevMan.content, { manifestPath, pinnedParts: prevPinnedParts });
                    // 清理尾声再次复核清单是否已被另一端（如旧客户端）重新接管：若已接管，不得把本次 A 报成当前可读赢家！
                    const postCleanMan = await Gitee.getText(manifestPath);
                    if (postCleanMan !== null && postCleanMan !== undefined) {
                        if (postCleanMan.content) __assertNotUnsupportedManifestText(postCleanMan.content);
                        throw new SyncError('角色卡在清理旧分块期间已被另一端重新写入分块版本，本次上传未生效，请重试同步', {
                            category: 'conflict', code: 'CARD_SHRINK_SUPERSEDED', status: 409, path: manifestPath,
                        });
                    }
                };
                if (!deferOldCleanup) await finalizeCleanup();
                const rollbackIfUnapplied = async () => {
                    // 仅当索引确认未发布时恢复旧清单并删除本次新单文件（条件写，绝不覆盖并发新版）
                    try {
                        await Gitee.putText(manifestPath, prevMan.content, undefined, 'restore card manifest after unapplied index', { requireConditional: true, createOnly: true });
                        await Gitee.deleteFile(singlePath, newSingleSha, 'rollback unapplied card single', { requireConditional: true, ...(writtenCommitId ? { expectedCommitId: writtenCommitId } : {}) });
                    } catch { }
                };
                return { mode: 'single', sha: newSingleSha, finalizeCleanup, rollbackIfUnapplied };
            } else {
                // 原为小卡/空卡：写完后复核是否被并发升级为分块大卡或同名多卡
                let postCommitSingleVerified = false;
                let postCommitEntries = null;
                if (opts && opts.singleCardMode) {
                    const sSlash = singlePath.lastIndexOf('/');
                    const parentDir = sSlash > 0 ? singlePath.slice(0, sSlash) : '';
                    const baseName = sSlash > 0 ? singlePath.slice(sSlash + 1) : singlePath;
                    const postEntries = await Gitee.listEntries(parentDir, { fresh: true });
                    if (fastEdit) verifyEdit(postEntries, cardSha);
                    if (Array.isArray(postEntries)) {
                        const cardsEnt = postEntries.find((e) => e && e.type === 'file' && e.name === 'cards.json') || null;
                        if (cardsEnt) {
                            recordDiag('warn', 'card.singleGuard', '检测到单卡同步期间角色已被另一端升级为多卡模式，已安全中止', { phase: 'post_commit' });
                            throw new SyncError(`角色「${(opts && opts.charName) || ''}」在同步期间已被另一端升级为同名多卡模式，已停止单卡操作以保护新版，请重试同步`, {
                                category: 'conflict', code: 'CARD_UPGRADED_TO_MULTI', status: 409, path: `${parentDir}/cards.json`,
                            });
                        }
                        const mfEnt = postEntries.find((e) => e && e.type === 'file' && e.name === `${baseName}.manifest.json`) || null;
                        if (mfEnt) {
                            const afterMan = await Gitee.getText(manifestPath);
                            if (afterMan && afterMan.content) __assertNotUnsupportedManifestText(afterMan.content);
                            throw new SyncError('角色卡在上传期间被另一端升级为大卡分块，本次小卡写入已中止，请重试', {
                                category: 'conflict', code: 'CARD_FORMAT_CONFLICT', status: 409, path: manifestPath,
                            });
                        }
                        postCommitSingleVerified = true;
                        postCommitEntries = postEntries;
                    }
                } else {
                    const afterMan = await Gitee.getText(manifestPath);
                    if (afterMan !== null && afterMan !== undefined) {
                        if (afterMan.content) __assertNotUnsupportedManifestText(afterMan.content);
                        throw new SyncError('角色卡在上传期间被另一端升级为大卡分块，本次小卡写入已中止，请重试', {
                            category: 'conflict', code: 'CARD_FORMAT_CONFLICT', status: 409, path: manifestPath,
                        });
                    }
                }
                const rollbackIfUnapplied = async () => {
                    try {
                        if (prevSingle && prevSingle.b64) {
                            await Gitee.putBase64(singlePath, prevSingle.b64, newSingleSha, 'restore card after unapplied index', {
                                requireConditional: true, sha: newSingleSha,
                                ...(writtenCommitId ? { expectedCommitId: writtenCommitId } : {}),
                            });
                        } else if (!prevSingle) {
                            await Gitee.deleteFile(singlePath, newSingleSha, 'rollback unapplied new card', {
                                requireConditional: true,
                                ...(writtenCommitId ? { expectedCommitId: writtenCommitId } : {}),
                            });
                        }
                    } catch { }
                };
                return { mode: 'single', sha: newSingleSha, finalizeCleanup: async () => {}, rollbackIfUnapplied, postCommitSingleVerified, postCommitEntries };
            }
        }

        // 大卡 → 独立版本前缀暂存分块，绝不原地覆盖旧版分块！
        const verPrefix = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}-`;
        const total = Math.ceil(cleanB64.length / CARD_CHUNK_CHARS);
        const man = JSON.stringify({ v: 2, chunks: total, chars: cleanB64.length, sha: cardSha, partPrefix: verPrefix });
        const charMatch0 = /^sync\/([^/]+)\//.exec(singlePath);
        const recCharName0 = (opts && opts.charName) || (charMatch0 ? charMatch0[1] : '');
        const allowSingleReconcileRecord = Boolean(opts && opts.singleCardMode && recCharName0);
        const isNoPrevManifestPublish = Boolean(!prevMan);
        const isEmptyFirstPublish = Boolean(!prevMan && !(prevSingle && prevSingle.sha));
        const prevSingleSha0 = (prevSingle && prevSingle.sha) || '';
        let manCommitId = '';
        let newManSha = '';

        const expectedPartShas = {};
        const recordPendingReconcile = async (shaOverride, commitIdOverride, extra = {}) => {
            const preCommitOrphanOnly = Boolean(extra && extra.preCommitOrphanOnly);
            if (!recCharName0) return;
            if (!preCommitOrphanOnly && !allowSingleReconcileRecord) return;
            const recKey = `${recCharName0}#__single__#${verPrefix}`;
            await __csSetCardPendingOp(recKey, {
                stage: 'single_conflict_reconcile',
                backendSig: __csCardBackendSig(),
                charName: recCharName0,
                cardId: '__single__',
                ver: verPrefix,
                singlePath,
                manifestPath,
                manifestSha: shaOverride !== undefined ? String(shaOverride || '') : String(newManSha || ''),
                manifestCommitId: commitIdOverride !== undefined ? String(commitIdOverride || '') : String(manCommitId || ''),
                manifestContent: man,
                partsDir,
                partPrefix: verPrefix,
                partChunks: total,
                partShas: Object.keys(expectedPartShas).length ? { ...expectedPartShas } : null,
                hadPrevSingle: Boolean(prevSingleSha0),
                prevSingleSha: prevSingleSha0,
                preCommitOrphanOnly,
            }, { strict: false, label: preCommitOrphanOnly ? '记录废弃分块清理待恢复任务' : '记录分块提交并发冲突待恢复任务' }).catch(() => {});
        };

        const writtenParts = [];
        let attemptedPartsCount = 0;
        let hadUncertainPartPut = false;
        const cleanupStaged = async (cleanOpts = {}) => {
            const discoverRemotePrefix = Boolean(
                (cleanOpts && cleanOpts.discoverRemotePrefix)
                || hadUncertainPartPut
                || writtenParts.length < attemptedPartsCount
            );
            let deleted = 0;
            let failed = 0;
            const deletedPaths = new Set();
            for (const wp of writtenParts) {
                try {
                    await Gitee.deleteFile(wp.path, wp.sha, 'rollback staged card chunk', {
                        requireConditional: true,
                        ...(wp.commitId ? { expectedCommitId: wp.commitId } : {}),
                    });
                    deleted++;
                    deletedPaths.add(wp.path);
                } catch {
                    failed++;
                }
            }
            if (discoverRemotePrefix) {
                // 分块 PUT 曾出现丢回执或结果不明：按本次唯一 verPrefix 实时扫描真实残留，避免遗漏已落云但未登记的孤块！
                try {
                    const curMan = await Gitee.getText(manifestPath);
                    const refCheck = __checkManifestPrefixCleanable(curMan, verPrefix);
                    if (!refCheck.safeToClean) {
                        return { ok: false, deleted, failed: Math.max(failed, 1), remaining: -1 };
                    }
                    const isOwnStagedPartName = __buildExactCardPartMatcher(verPrefix, total);
                    const remList = (await Gitee.listEntries(partsDir, { fresh: true }))
                        .filter((e) => e && e.type === 'file' && isOwnStagedPartName(e.name) && !deletedPaths.has(e.path));
                    if (remList.length) {
                        const postListMan = await Gitee.getText(manifestPath);
                        const postListCheck = __checkManifestPrefixCleanable(postListMan, verPrefix);
                        if (!postListCheck.safeToClean) {
                            return { ok: false, deleted, failed: Math.max(failed, 1), remaining: remList.length };
                        }
                    }
                    if (remList.length) {
                        const evStaged = __csValidatePartShasEvidence(verPrefix, total, expectedPartShas, remList.map((e) => e.name));
                        if (!evStaged.ok) {
                            return { ok: false, deleted, failed: Math.max(failed, 1), remaining: remList.length };
                        }
                    }
                    for (const re of remList) {
                        const wantPartSha = String(expectedPartShas[re.name]);
                        if (String(re.sha || '').toLowerCase() !== wantPartSha.toLowerCase()) continue;
                        try {
                            await Gitee.deleteFile(re.path, String(re.sha || wantPartSha), 'rollback lost-ack staged card chunk', { requireConditional: true });
                            deleted++;
                        } catch {
                            failed++;
                        }
                    }
                    const afterList = (await Gitee.listEntries(partsDir, { fresh: true }))
                        .filter((e) => {
                            if (!e || e.type !== 'file' || !isOwnStagedPartName(e.name)) return false;
                            const pin = Object.prototype.hasOwnProperty.call(expectedPartShas, e.name) ? expectedPartShas[e.name] : '';
                            if (!__csValidPartPinSha(pin)) return true;
                            return String(e.sha || '').toLowerCase() === String(pin).toLowerCase();
                        });
                    return { ok: failed === 0 && afterList.length === 0, deleted, failed, remaining: afterList.length };
                } catch {
                    return { ok: false, deleted, failed: Math.max(failed, 1), remaining: -1 };
                }
            }
            return { ok: failed === 0, deleted, failed, remaining: failed };
        };
        const cleanupStagedWithPendingFallback = async (errToFlag, cleanOpts = {}) => {
            if (!writtenParts.length && !attemptedPartsCount) return { ok: true, deleted: 0, failed: 0, remaining: 0 };
            const res = await cleanupStaged(cleanOpts);
            if (!res.ok) {
                await recordPendingReconcile('', '', { preCommitOrphanOnly: true });
                if (errToFlag && typeof errToFlag === 'object') errToFlag.csPendingRecovery = true;
                recordDiag('warn', 'card.commitGuard', '提交前中止时部分暂存分块清理未完成（已保留待办供重试）', {
                    deleted: res.deleted,
                    failed: res.failed,
                });
            }
            return res;
        };
        const safeCleanupStagedAfterManifestFailure = async () => {
            // 严禁在清单仍引用本前缀、损坏、未来版本或回读失败时误删分块！
            // 统一使用 __checkManifestPrefixCleanable 严格解析清单，仅在明确未引用 verPrefix 时才清理暂存分块！
            let confirmedNotReferenced = false;
            try {
                const curMan = await Gitee.getText(manifestPath);
                const refCheck = __checkManifestPrefixCleanable(curMan, verPrefix);
                confirmedNotReferenced = Boolean(refCheck.safeToClean);
            } catch {
                confirmedNotReferenced = false; // 回读失败、未来版本或清单损坏无法核实 ⇒ 停止清理！
            }
            if (!confirmedNotReferenced) {
                return { ok: false, confirmedNotReferenced: false, deleted: 0, failed: 0 };
            }
            const res = await cleanupStaged();
            return { ...res, confirmedNotReferenced: true };
        };

        // 首个分块上传前预先按确定性 gitBlobSha 计算全部分块内容版本，并通知调用方落盘独占前缀、数量与分块版本归属，
        // 确保哪怕写完第 1~N-1 块进程即崩溃，后续恢复仍可按原内容版本精确条件回收并列举复核后结案！
        const __partTextEnc = new TextEncoder();
        for (let i = 0; i < total; i++) {
            const partName = `${verPrefix}part-${String(i).padStart(4, '0')}`;
            const sliceText = cleanB64.slice(i * CARD_CHUNK_CHARS, (i + 1) * CARD_CHUNK_CHARS);
            expectedPartShas[partName] = await gitBlobSha(__partTextEnc.encode(sliceText));
        }
        if (opts && typeof opts.onBeforePartsUpload === 'function') {
            await opts.onBeforePartsUpload({
                partPrefix: verPrefix,
                chunks: total,
                partShas: { ...expectedPartShas },
                manifestContent: man,
            });
        }

        // Stage 3: GitHub Git Data API atomic chunked card publish (all chunks + manifest in 1 single commit,
        // with cross-path preconditions on BOTH manifestPath AND singlePath + cards.json in single-card mode!).
        if (
            typeof Gitee.isBatchCommitEnabled === 'function'
            && Gitee.isBatchCommitEnabled()
            && typeof Gitee.captureBatchBase === 'function'
            && typeof Gitee.commitBatch === 'function'
        ) {
            const batchBase = await Gitee.captureBatchBase();
            if (batchBase && !batchBase.disabled && !batchBase.emptyRepo) {
                const baseManMeta = await Gitee.getMetaAtBase(batchBase, manifestPath);
                const baseSingleMeta = await Gitee.getMetaAtBase(batchBase, singlePath);
                const wantManSha = (prevMan && prevMan.sha) ? String(prevMan.sha).toLowerCase() : null;
                const wantSingleSha = prevSingleSha0 ? String(prevSingleSha0).toLowerCase() : null;
                if (
                    (baseManMeta.exists ? baseManMeta.sha : null) !== wantManSha
                    || (baseSingleMeta.exists ? baseSingleMeta.sha : null) !== wantSingleSha
                ) {
                    throw new SyncError('角色卡存储版本在分块原子提交前已被另一端修改，已停止覆盖以保护新版', {
                        category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: singlePath,
                    });
                }
                if (opts && typeof opts.verifyBeforeCommit === 'function') {
                    await opts.verifyBeforeCommit();
                }
                if (opts && typeof opts.onBeforeManifestCommit === 'function') {
                    await opts.onBeforeManifestCommit({
                        mode: 'chunked',
                        partPrefix: verPrefix,
                        chunks: total,
                        partShas: { ...expectedPartShas },
                        sha: cardSha,
                    });
                }
                const batchFiles = [];
                const batchPreconditions = [
                    { path: manifestPath, expectedSha: wantManSha },
                    { path: singlePath, expectedSha: wantSingleSha },
                ];
                if (opts && opts.singleCardMode && recCharName0) {
                    batchPreconditions.push({ path: `sync/${recCharName0}/cards.json`, expectedSha: null });
                }
                for (let i = 0; i < total; i++) {
                    const partName = `${verPrefix}part-${String(i).padStart(4, '0')}`;
                    const slicePath = `${partsDir}/${partName}`;
                    const sliceText = cleanB64.slice(i * CARD_CHUNK_CHARS, (i + 1) * CARD_CHUNK_CHARS);
                    batchFiles.push({ path: slicePath, kind: 'text', content: sliceText });
                    batchPreconditions.push({ path: slicePath, expectedSha: null });
                }
                batchFiles.push({ path: manifestPath, kind: 'text', content: man });

                let fellBackToSingleApi = false;
                try {
                    const batchRes = await Gitee.commitBatch({
                        baseSnapshot: batchBase,
                        message: `card chunked atomic (${total} chunks)`,
                        files: batchFiles,
                        preconditions: batchPreconditions,
                        allowLargeSingleObject: true,
                    });
                    if (batchRes && batchRes.applied) {
                        newManSha = String((batchRes.fileShas && batchRes.fileShas[manifestPath]) || '');
                        const finalizeCleanup = async () => {
                            if (prevSingle && prevSingle.sha) {
                                try {
                                    await Gitee.deleteFile(singlePath, prevSingle.sha, 'remove superseded single card', {
                                        requireConditional: true,
                                        ...(prevSingle.lastCommitId ? { expectedCommitId: prevSingle.lastCommitId } : {}),
                                    });
                                } catch (delSingleErr) {
                                    if (!prevMan && __isCardConflictErr(delSingleErr)) {
                                        throw delSingleErr;
                                    }
                                }
                            }
                            if (prevMan && prevMan.content) {
                                await __cleanupCardVersionParts(partsDir, prevMan.content, { manifestPath, pinnedParts: prevPinnedParts });
                            }
                        };
                        if (!deferOldCleanup) {
                            await finalizeCleanup();
                        }
                        const rollbackIfUnapplied = async () => {
                            try {
                                if (prevMan && prevMan.content) {
                                    await Gitee.putText(manifestPath, prevMan.content, newManSha, 'restore card manifest after unapplied index', {
                                        requireConditional: true, sha: newManSha,
                                    });
                                } else {
                                    await Gitee.deleteFile(manifestPath, newManSha, 'rollback unapplied chunk manifest', {
                                        requireConditional: true,
                                    });
                                }
                                await __cleanupCardVersionParts(partsDir, man, { manifestPath, pinnedParts: new Map(Object.entries(expectedPartShas)) });
                            } catch { }
                        };
                        return {
                            mode: 'chunked',
                            sha: newManSha,
                            partPrefix: verPrefix,
                            chunks: total,
                            partShas: { ...expectedPartShas },
                            atomicBatch: true,
                            finalizeCleanup,
                            rollbackIfUnapplied,
                        };
                    }
                } catch (batchCardErr) {
                    if (batchCardErr && (batchCardErr.code === 'BATCH_EMPTY_REPO' || batchCardErr.code === 'BATCH_DISABLED' || batchCardErr.code === 'BATCH_LIMIT_EXCEEDED')) {
                        fellBackToSingleApi = true;
                    } else if (isBatchAmbiguousError(batchCardErr)) {
                        await recordPendingReconcile('', '');
                        if (batchCardErr && typeof batchCardErr === 'object') batchCardErr.csPendingRecovery = true;
                        throw batchCardErr;
                    } else if (isBatchFallbackableError(batchCardErr)) {
                        // Zero chunks landed on the branch! Report conflict cleanly without leaving orphan chunks.
                        throw new SyncError('角色卡在分块原子提交期间已被另一端更新，本次上传已安全取消且无残留分块，请重试', {
                            category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: singlePath, cause: batchCardErr,
                        });
                    } else {
                        throw batchCardErr;
                    }
                }
                if (!fellBackToSingleApi) {
                    throw new SyncError('角色卡分块原子提交未完成，请重试', {
                        category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: singlePath,
                    });
                }
            }
        }

        const __wrs = await csMapLimit(Array.from({ length: total }, (_, i) => i), csWriteConc(), async (i) => {
            const partName = `${verPrefix}part-${String(i).padStart(4, '0')}`;
            const slicePath = `${partsDir}/${partName}`;
            const sliceText = cleanB64.slice(i * CARD_CHUNK_CHARS, (i + 1) * CARD_CHUNK_CHARS);
            let partCommitId = '';
            attemptedPartsCount++;
            try {
                const pSha = await Gitee.putText(
                    slicePath,
                    sliceText,
                    undefined,
                    `card chunk ${i}/${total}`,
                    { requireConditional: true, createOnly: true, onCommitId: (cid) => { partCommitId = String(cid || '').trim(); } },
                );
                if (pSha) expectedPartShas[partName] = String(pSha);
                writtenParts.push({ name: partName, path: slicePath, sha: pSha, commitId: partCommitId });
            } catch (putPartErr) {
                hadUncertainPartPut = true;
                try { expectedPartShas[partName] = await gitBlobSha(new TextEncoder().encode(sliceText)); } catch { }
                throw putPartErr;
            }
        });
        const __partErr = (__wrs || []).find((r) => r && r.e);
        if (__partErr) {
            await cleanupStagedWithPendingFallback(__partErr.e, { discoverRemotePrefix: true });
            throw __partErr.e;   // 分块尚未提交清单 ⇒ 清完已知与丢回执落云暂存块（未清完留待办），旧清单与旧分块 100% 完整保留！
        }

        if (opts && typeof opts.verifyBeforeCommit === 'function') {
            try {
                await opts.verifyBeforeCommit();
            } catch (vErr) {
                await cleanupStagedWithPendingFallback(vErr);
                throw vErr;
            }
        }

        // 暂存后、提交前实时复核单文件状态与写前快照一致（覆盖「空→有」并发新建及「已有单文件被改写」两种窗口！）
        if (!prevMan) {
            let curSingle = null;
            try {
                curSingle = await csCfShaOnly(singlePath, () => Gitee.getBase64(singlePath));
            } catch (chkErr) {
                await cleanupStagedWithPendingFallback(chkErr);
                throw chkErr;
            }
            const expectedPrevSingleSha = prevSingleSha0 || null;
            const actualCurSingleSha = (curSingle && curSingle.sha) || null;
            if (actualCurSingleSha !== expectedPrevSingleSha) {
                const conflictErr = new SyncError('角色卡在分块上传期间已被另一端更新，本次上传已取消，请重试', {
                    category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: singlePath,
                });
                await cleanupStagedWithPendingFallback(conflictErr);
                throw conflictErr;
            }
        }

        // 受保护的安全撤销辅助函数：仅当实时回读证实 manifestPath 仍归本次发布（newManSha/man 未变、非未来版本）且归属未变时，
        // 才按条件撤销本次新清单并清理未引用暂存件；遇未知版本、读错、回执不明、归属变化或分块清理未完成立即记待恢复并止步！
        const trySafeRevokeOwnManifest = async (reasonLabel) => {
            let curManNow = null;
            try {
                curManNow = await Gitee.getText(manifestPath);
            } catch (readManErr) {
                await recordPendingReconcile();
                recordDiag('warn', 'card.commitGuard', '分块撤销前清单回读失败，已停止破坏性清理并记录待恢复', { code: String((readManErr && readManErr.code) || 'MANIFEST_READ_ERR') });
                return { revoked: false, pending: true, error: readManErr };
            }
            if (curManNow && curManNow.content) {
                try {
                    __assertNotUnsupportedManifestText(curManNow.content);
                } catch (futureErr) {
                    recordDiag('warn', 'card.commitGuard', '分块撤销前检测到未知新版本清单，已停止破坏性清理', { code: futureErr.code });
                    return { revoked: false, pending: false, error: futureErr };
                }
            }
            const stillOwnManifest = Boolean(
                curManNow
                && curManNow.content === man
                && (!newManSha || curManNow.sha === newManSha)
                && (!manCommitId || !curManNow.lastCommitId || curManNow.lastCommitId === manCommitId)
            );
            if (!stillOwnManifest) {
                const refCheck = __checkManifestPrefixCleanable(curManNow, verPrefix);
                if (!refCheck.safeToClean) {
                    // 清单正文变化但仍引用同一前缀或无法解析 ⇒ 禁止删块、不撤销不确定归属清单！
                    return { revoked: false, pending: false };
                }
                const cleanSt = await cleanupStagedWithPendingFallback(null);
                if (!cleanSt.ok) {
                    return { revoked: false, pending: true };
                }
                return { revoked: false, pending: false };
            }
            if (opts && typeof opts.verifyBeforeCommit === 'function') {
                try {
                    await opts.verifyBeforeCommit();
                } catch (ownErr) {
                    await recordPendingReconcile(curManNow.sha, curManNow.lastCommitId || manCommitId);
                    recordDiag('warn', 'card.commitGuard', '分块撤销前归属复核变化或失败，已停止破坏性清理', { code: String((ownErr && ownErr.code) || 'OWNERSHIP_CHANGED') });
                    return { revoked: false, pending: true, error: ownErr };
                }
            }
            const delSha = String(newManSha || curManNow.sha || '');
            const delCid = String(manCommitId || curManNow.lastCommitId || '');
            try {
                await Gitee.deleteFile(manifestPath, delSha, reasonLabel || 'rollback conflicted chunk manifest', {
                    requireConditional: true,
                    ...(delCid ? { expectedCommitId: delCid } : {}),
                });
            } catch (delManErr) {
                await safeCleanupStagedAfterManifestFailure();
                await recordPendingReconcile(delSha, delCid);
                recordDiag('warn', 'card.commitGuard', '条件撤销冲突清单未确认，已保留待恢复任务并停止盲清', { code: String((delManErr && delManErr.code) || 'MANIFEST_REVOKE_ERR') });
                return { revoked: false, pending: true, error: delManErr };
            }
            const cleanAfterDel = await safeCleanupStagedAfterManifestFailure();
            if (!cleanAfterDel.ok) {
                await recordPendingReconcile(delSha, delCid);
                recordDiag('warn', 'card.commitGuard', '冲突清单已撤销，但部分暂存分块清理未完成（已保留待办供重试）', {
                    deleted: cleanAfterDel.deleted,
                    failed: cleanAfterDel.failed,
                });
                return { revoked: true, pending: true };
            }
            return { revoked: true, pending: false };
        };

        // 提交后并发单文件复核：同时覆盖空态首传（!prevSingleSha0）与已有单文件改大（prevSingleSha0 变更）两种路径！
        const verifyPostCommitNoConcurrentSingle = async (fromLostAck = false) => {
            let postSingle = null;
            try {
                postSingle = await csCfShaOnly(singlePath, () => Gitee.getBase64(singlePath));
            } catch (postChkErr) {
                await recordPendingReconcile();
                recordDiag('warn', 'card.commitGuard', '分块提交后复核并发单文件读错，已停止清理并记录待恢复', { code: String((postChkErr && postChkErr.code) || 'POST_CHECK_ERR') });
                if (postChkErr && typeof postChkErr === 'object') postChkErr.csPendingRecovery = true;
                throw postChkErr;
            }
            const hasConflictingSingle = Boolean(
                postSingle && postSingle.sha && (!prevSingleSha0 || postSingle.sha !== prevSingleSha0)
            );
            if (hasConflictingSingle) {
                const rev = await trySafeRevokeOwnManifest(fromLostAck ? 'revoke lost-ack conflicted chunk manifest' : 'revoke last-window conflicted chunk manifest');
                if (rev && rev.error && rev.error.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') {
                    throw rev.error;
                }
                const err = new SyncError('角色卡在分块提交瞬间已被另一端更新为单文件版本，本次分块上传已安全中止以保护对方版本，请重试同步', {
                    category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: singlePath,
                });
                if (rev && rev.pending) err.csPendingRecovery = true;
                throw err;
            }
        };

        // 提交清单前先将本次唯一前缀、分块数与全部已确认的原写入分块版本交给外层落盘（确保清单 PUT 丢回执异常路径也拥有完整归属证据！）
        if (opts && typeof opts.onBeforeManifestCommit === 'function') {
            try {
                await opts.onBeforeManifestCommit({
                    mode: 'chunked',
                    partPrefix: verPrefix,
                    chunks: total,
                    partShas: { ...expectedPartShas },
                    sha: cardSha,
                });
            } catch (preCommitPinErr) {
                await cleanupStagedWithPendingFallback(preCommitPinErr);
                throw preCommitPinErr;
            }
        }

        try {
            newManSha = await Gitee.putText(manifestPath, man, prevMan && prevMan.sha ? prevMan.sha : undefined, 'card chunked manifest', {
                requireConditional: true,
                ...(prevMan && prevMan.sha ? { sha: prevMan.sha } : { createOnly: true }),
                ...(prevMan && prevMan.lastCommitId ? { expectedCommitId: prevMan.lastCommitId } : {}),
                onCommitId: (cid) => { manCommitId = String(cid || '').trim(); },
            });
        } catch (manErr) {
            if (isNoPrevManifestPublish) {
                // 无旧清单发布（空态首传 putLost/putLostReadError/putRefused/putLostSolo + 已有单文件改大 growLost/growLostReadError/growSolo）：
                // 实时回读并按严格解析区分「明确未引用」与「仍引用本前缀/损坏/未来版本」，严禁仅因正文重排而误删分块！
                let liveMan = null;
                let readbackFailed = false;
                try {
                    liveMan = await Gitee.getText(manifestPath);
                } catch (rbErr) {
                    readbackFailed = true;
                    await recordPendingReconcile('', '');
                    recordDiag('warn', 'card.commitGuard', '分块清单写入结果不明且回读失败，已保留待恢复任务并停止盲清', { code: String((rbErr && rbErr.code) || 'PUT_LOST_READ_ERR') });
                    if (manErr && typeof manErr === 'object') manErr.csPendingRecovery = true;
                }
                if (readbackFailed) {
                    throw manErr;
                }
                if (!liveMan) {
                    // 明确未写入云端（putRefused）⇒ 清理本次未引用暂存分块；若清理未清完则留待办供重试
                    await cleanupStagedWithPendingFallback(manErr);
                    throw manErr;
                }
                if (liveMan.content) __assertNotUnsupportedManifestText(liveMan.content);
                if (liveMan.content === man) {
                    // 清单已真实落云且正文完全吻合（putLost / putLostSolo / growLost / growSolo）⇒ 绑定实时版本进入并发单文件复核！
                    newManSha = String(liveMan.sha || '');
                    manCommitId = String(liveMan.lastCommitId || '');
                    await verifyPostCommitNoConcurrentSingle(true);
                    // 无并发单文件变更（putLostSolo / growSolo）：保留 A 端已完整写入的清单与分块，原样抛出写错供调用方感知
                    throw manErr;
                }
                // 正文不完全一致（如外部工具重排 JSON / 增补字段 / 清单损坏 / 他端抢先创建不同前缀清单）：
                // 仅当严格解析证实清单明确未引用本 verPrefix 时才清理暂存分块；同前缀/不可解析/未知版本一律 0 误删且不撤销不确定归属清单！
                const refCheck = __checkManifestPrefixCleanable(liveMan, verPrefix);
                if (refCheck.safeToClean) {
                    await cleanupStagedWithPendingFallback(manErr);
                }
                throw manErr;
            }
            const cleanResPrev = await safeCleanupStagedAfterManifestFailure();
            if (cleanResPrev.confirmedNotReferenced && !cleanResPrev.ok) {
                await recordPendingReconcile('', '', { preCommitOrphanOnly: true });
                if (manErr && typeof manErr === 'object') manErr.csPendingRecovery = true;
            }
            throw manErr;
        }

        // 最后窗口防双赢复核：写前无清单且无单文件（!prevMan && !prevSingle）时，
        // 若另一端在提交清单前一瞬并发创建了单文件，安全撤销本次新清单并显式报冲突，确保对方已确认的单文件不被遮蔽！
        if (isEmptyFirstPublish) {
            await verifyPostCommitNoConcurrentSingle(false);
        }

        const finalizeCleanup = async () => {
            if (!prevMan && prevSingle && prevSingle.sha) {
                try {
                    await Gitee.deleteFile(singlePath, prevSingle.sha, 'remove superseded single card', {
                        requireConditional: true,
                        ...(prevSingle.lastCommitId ? { expectedCommitId: prevSingle.lastCommitId } : {}),
                    });
                } catch (delSingleErr) {
                    if (__isCardConflictErr(delSingleErr)) {
                        const rev = await trySafeRevokeOwnManifest('rollback conflicted grow manifest');
                        if (rev && rev.pending && delSingleErr && typeof delSingleErr === 'object') {
                            delSingleErr.csPendingRecovery = true;
                        }
                        throw delSingleErr;
                    }
                    throw delSingleErr;
                }
            } else if (prevSingle && prevSingle.sha) {
                try {
                    await Gitee.deleteFile(singlePath, prevSingle.sha, 'remove superseded staged single card', {
                        requireConditional: true,
                        ...(prevSingle.lastCommitId ? { expectedCommitId: prevSingle.lastCommitId } : {}),
                    });
                } catch { }
            }
            if (prevMan && prevMan.content) {
                await __cleanupCardVersionParts(partsDir, prevMan.content, { manifestPath, pinnedParts: prevPinnedParts });
            }
        };

        if (!deferOldCleanup) {
            await finalizeCleanup();
        }
        const rollbackIfUnapplied = async () => {
            try {
                if (prevMan && prevMan.content) {
                    await Gitee.putText(manifestPath, prevMan.content, newManSha, 'restore card manifest after unapplied index', {
                        requireConditional: true, sha: newManSha,
                        ...(manCommitId ? { expectedCommitId: manCommitId } : {}),
                    });
                } else {
                    await Gitee.deleteFile(manifestPath, newManSha, 'rollback unapplied grow manifest', {
                        requireConditional: true,
                        ...(manCommitId ? { expectedCommitId: manCommitId } : {}),
                    });
                }
            } catch { }
            await safeCleanupStagedAfterManifestFailure();
        };
        return { mode: 'chunked', chunks: total, sha: cardSha, partPrefix: verPrefix, partShas: { ...expectedPartShas }, manifestSha: newManSha, manifestCommitId: manCommitId, finalizeCleanup, rollbackIfUnapplied };
    }

    async function __cardGetSmart(dirOrFile) {
        const base = __cardFileOf(dirOrFile);
        // 严格区分 404（null → 单文件）与存在但空/损坏/字段残缺的清单（严禁回退读取陈旧单文件或跳过 v2 摘要校验！）
        const manC = await Gitee.getText(`${base}.manifest.json`);
        if (manC !== null && manC !== undefined) {
            const man = __parseCardManifestStrict(manC.content);
            let b64 = '';
            for (let i = 0; i < man.chunks; i++) {
                // 0.13.27：分块读走大文件专线（CF 档 = ?raw=1 原始字节；git 档逐字还是 getText）；兼容 v1 无前缀与 v2 版本前缀
                const pc = await csReadBigText(`${base}.parts/${man.partPrefix}part-${String(i).padStart(4, '0')}`);
                if (!pc) throw new SyncError(`角色卡分块缺失 ${man.partPrefix}part-${i}(上传不完整?)`, { category: 'integrity', code: 'CARD_PART_MISSING' });
                b64 += pc.content;
            }
            if (b64.length !== man.chars) {
                throw new SyncError(`角色卡分块长度不一致（期望 ${man.chars}，实际 ${b64.length}）`, { category: 'integrity', code: 'CARD_LENGTH_MISMATCH' });
            }
            if (man.v === 2) {
                const actualSha = (await __cardShaOfB64(b64)).toLowerCase();
                if (actualSha !== String(man.sha || '').toLowerCase()) {
                    throw new SyncError(`角色卡分块内容校验不一致（期望 ${man.sha.slice(0, 8)}，实际 ${actualSha.slice(0, 8)}）`, { category: 'integrity', code: 'CARD_HASH_MISMATCH' });
                }
            }
            return { b64, sha: man.sha || '' };
        }
        const single = await Gitee.getBase64(base);
        return single; // null 或 {b64, sha}
    }

    // 直接读取磁盘原图 PNG（/characters/<avatar>），校验 8 字节 PNG 文件头；
    // 用于角色列表只读比对及 TT 上「仅内嵌世界书、无独立 worlds/<名>.json」的角色卡，避免触发 TT 后端 /api/characters/export 的红框报错。
    async function __readRawCardPngB64(avatar) {
        try {
            const r = await fetch(`/characters/${encodeURIComponent(avatar)}`, { cache: 'no-store' });
            if (!r.ok) return null;
            const buf = await r.arrayBuffer();
            const u8 = new Uint8Array(buf);
            if (
                u8.length < 24
                || u8[0] !== 0x89 || u8[1] !== 0x50 || u8[2] !== 0x4E || u8[3] !== 0x47
                || u8[4] !== 0x0D || u8[5] !== 0x0A || u8[6] !== 0x1A || u8[7] !== 0x0A
            ) {
                return null;
            }
            return await blobToBase64(new Blob([u8], { type: 'image/png' }));
        } catch {
            return null;
        }
    }

    async function getCharacterCardB64(charName, avatarHint, opts = {}) {
        const avatar = getAvatarFor(charName, avatarHint);
        if (!avatar) throw new Error('无法解析角色头像，找不到角色「' + charName + '」');
        let tryRaw = Boolean(opts && opts.preferRaw);
        if (!tryRaw) {
            try {
                const ch = __charByAvatar(avatar)
                    || (getContext().characters || []).find((c) => c && c.name === charName)
                    || null;
                const wname = String((ch && ch.data && ch.data.extensions && ch.data.extensions.world) || '').trim();
                if (wname && __hasEmbeddedCharacterBook(charName, avatar)) {
                    const wRead = await __csReadHostWorld(wname, { syncCache: false });
                    if (wRead && wRead.status === 'missing') tryRaw = true;
                }
            } catch { }
        }
        if (tryRaw) {
            const rawB64 = await __readRawCardPngB64(avatar);
            if (rawB64) return rawB64;
        }
        const format = 'png';
        const r = await fetch('/api/characters/export', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ format, avatar_url: avatar }),
        });
        if (!r.ok) throw new Error('导出角色卡失败 HTTP ' + r.status);
        const blob = await r.blob();
        return await blobToBase64(blob);
    }

    function blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]); // 去掉 data: 前缀
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }

    // 当前聊天文件名（0.12.62 多来源: ctx().chatId 仅 TT 有值; 官方 ST(web) 用 chat_metadata.chat 或全局 currentChatFile）
    function currentChatFileName() {
        try {
            const cid = ctx() && ctx().chatId;
            if (cid) return String(cid).replace(/\.jsonl$/i, '') + '.jsonl';
        } catch { }
        try { if (chat_metadata && chat_metadata.chat) return String(chat_metadata.chat).replace(/\.jsonl$/i, '') + '.jsonl'; } catch { }
        try { if (typeof currentChatFile !== 'undefined' && currentChatFile) return String(currentChatFile).replace(/\.jsonl$/i, '') + '.jsonl'; } catch { }
        return 'chat.jsonl';
    }


    // ===================== 角色级同步 =====================

    // 世界书上传决策（纯函数, 便于单测; 返回 {action:'upload'|'skip'|'skipCloudEdited', cloudSha?}）
    //  - 云端无 → upload (创建)
    //  - 本地内容 === 云端内容 → skip (已同步, 不重写)
    //  - 云端在上次同步后被另一端改过(rememberSha !== cloud.sha) → skipCloudEdited (不覆盖更新的云端)
    //  - 否则(本地新改) → upload (覆盖)
    // cloudObj: {content, sha} 即 Gitee.getText 的返回值
    function decideWorldUpload(localContent, cloudObj, rememberSha) {
        if (cloudObj == null) return { action: 'upload' };
        const cloudContent = cloudObj.content;
        const cloudSha = cloudObj.sha;
        if (String(localContent) === String(cloudContent)) return { action: 'skip' };
        if (rememberSha && rememberSha !== cloudSha) return { action: 'skipCloudEdited' };
        return { action: 'upload' };
    }

    // 把一个角色整包推到云端（gitBlobSha / __csStripCardRuntime 已抽离至 src/shared/codec.js）
    // 0.12.128 PNG 字节 → 角色 JSON(ST 官方 extractDataFromPng; null 表示解析失败/工具缺失)
    async function __csCardJsonFromPng(pngBytes) {
        try {
            if (!__csExtractPng || !pngBytes || !pngBytes.length) return null;
            const u8 = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes);
            return __csExtractPng(u8) || null;
        } catch { return null; }
    }
    // 0.12.128 角色卡语义复核: 本地卡(u8) vs 云端卡, 都转 JSON、剥运行时噪音后比实质。
    //   localU8=本地 export PNG 字节; cloudParts=分块[{rest,sha}] 或 charNameForSingle=单文件角色名(二选一)。
    //   云端字节仅在需要复核时下载一次。返回 true=实质一致(假本地新); false=解析失败或实质不同(由调用方判 local)。
    // 0.12.129: cloudSig=云端卡内容签名(分块=各块sha join / 单文件=cardSha)——复核结果缓存键。
    //   角色卡因ST保存噪音长期字节不一致, 无缓存则每次刷新都重下载云端卡(用户质疑消耗大); 云端sha不变→30分钟内复用判定零下载。
    async function __csCardRecheck(localU8, cloudParts, charNameForSingle, cloudSig, cloudFile) {
        try {
            const localJ = await __csCardJsonFromPng(localU8);
            if (!localJ) return false;
            const localSem = jsonStableString(__csStripCardRuntime(localJ)); // 本地剥噪语义指纹(chat/tavern_helper噪音被剥→稳定)
            // 缓存命中: 云端sha未变 且 本地剥噪指纹未变 → 复用上次结论零下载。本地真改内容→指纹变→miss→重新复核(不漏报)。
            if (cloudSig) {
                const __ck = __recheckCache['card:' + (cloudFile || charNameForSingle || '') + ':' + cloudSig];
                if (__ck && Date.now() - __ck.ts < 1800000 && __ck.sha === cloudSig && __ck.localSem === localSem) return !!__ck.val;
            }
            let cloudU8b = null;
            try {
                if (cloudParts && cloudParts.length && (cloudFile || charNameForSingle)) {
                    // 分块卡按权威 manifest 读取（兼容 v1 旧分块与 v2 版本前缀分块，跳过残留孤块）
                    const g = await __cardGetSmart(cloudFile || ('sync/' + charNameForSingle)).catch(() => null);
                    if (g && g.b64) { const bin = atob(String(g.b64).replace(/\s/g, '')); cloudU8b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) cloudU8b[i] = bin.charCodeAt(i); }
                } else if (cloudFile || charNameForSingle) {
                    // 单文件卡: getBase64 返回 {b64, sha}（0.13.0: 同名卡按各自 cards/<id>.png 复核）
                    const g = await Gitee.getBase64(cloudFile || ('sync/' + charNameForSingle + '/character.png')).catch(() => null);
                    if (g && g.b64) { const bin = atob(String(g.b64).replace(/\s/g, '')); cloudU8b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) cloudU8b[i] = bin.charCodeAt(i); }
                }
            } catch { }
            if (!cloudU8b) return false;
            const cloudJ = await __csCardJsonFromPng(cloudU8b);
            if (!cloudJ) return false;
            const same = localSem === jsonStableString(__csStripCardRuntime(cloudJ));
            if (cloudSig) __recheckCache['card:' + (cloudFile || charNameForSingle || '') + ':' + cloudSig] = { val: same ? 1 : 0, ts: Date.now(), sha: cloudSig, localSem };
            return same;
        } catch { return false; }
    }
    function __hasPendingCardOpsFor(charName, cardId) {
        const curSig = __csCardBackendSig();
        for (const [, rec] of __csAllPendingCardEntries()) {
            if (rec.charName !== charName || rec.cardId !== cardId) continue;
            if (rec.backendSig && rec.backendSig !== curSig) continue;
            return true;
        }
        return false;
    }

    function __computeForceVersionedMirror({ primary, idx, entry, mirrorSnap, localCardSha, prevForce = false }) {
        if (prevForce) return true;
        if (!primary) return false;
        const activeLease = Boolean(entry && entry.deleting);
        const retiredShas = Array.isArray(entry && entry.retiredBareShas)
            ? entry.retiredBareShas.filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase())
            : [];
        const retiredHit = Boolean(localCardSha && retiredShas.includes(String(localCardSha).toLowerCase()));
        const epochActive = Boolean(Number((idx && idx.mirrorEpoch) || 0) > 0);
        const snap = mirrorSnap || { singleSha: null, manifestSha: null };
        const lagging = Boolean(
            entry && entry.ver && !entry.legacy && !String(entry.ver).startsWith('cv-mat-') && entry.sha
            && !snap.manifestSha && snap.singleSha
            && /^[0-9a-f]{40}$/i.test(String(snap.singleSha))
            && String(snap.singleSha).toLowerCase() !== String(entry.sha).toLowerCase()
        );
        return Boolean(activeLease || retiredHit || epochActive || lagging);
    }

    function __assertMultiCardSnapshotStable(freshIdx, origIdx, origEntry, expectedPrimary, pathHint, code, opts = {}) {
        const forbidDeleting = Boolean(opts && opts.forbidDeleting);
        const freshEnt = freshIdx && Array.isArray(freshIdx.cards)
            ? freshIdx.cards.find((c) => c && c.id === origEntry.id)
            : null;
        const samePrimary = Boolean(freshIdx && (freshIdx.primary === origEntry.id) === Boolean(expectedPrimary));
        const sameMirrorEpoch = Boolean(freshIdx && (Number(freshIdx.mirrorEpoch) || 0) === (Number(origIdx && origIdx.mirrorEpoch) || 0));
        const sameFenceEpoch = Boolean(freshEnt && (Number(freshEnt.fenceEpoch) || 0) === (Number(origEntry.fenceEpoch) || 0));
        const sameDeleting = Boolean(freshEnt && Boolean(freshEnt.deleting) === Boolean(origEntry.deleting) && (!forbidDeleting || !freshEnt.deleting));
        const sameWorldName = Boolean(freshEnt && String(freshEnt.worldName || '') === String(origEntry.worldName || ''));
        const sameRetired = Boolean(
            freshEnt
            && JSON.stringify(Array.isArray(freshEnt.retiredBareShas) ? freshEnt.retiredBareShas : [])
                === JSON.stringify(Array.isArray(origEntry.retiredBareShas) ? origEntry.retiredBareShas : [])
        );
        if (!freshIdx || !freshEnt || !__isSameCardVersion(freshEnt, origEntry) || !samePrimary || !sameMirrorEpoch || !sameFenceEpoch || !sameDeleting || !sameWorldName || !sameRetired) {
            throw new SyncError(`角色卡(${origEntry.id})在同步期间状态已被另一端更新或切换，已安全中止以避免覆盖新版`, {
                category: 'conflict', code: code || 'CARD_MIRROR_SUPERSEDED', status: 409, path: pathHint,
            });
        }
        return { freshIdx, freshEnt };
    }

    // 严格核验单个云端角色卡存储对象（单文件或 v2 分块）与本地字节完全一致且无缺块/篡改/双态/缩小残留：
    // - 任何网络/5xx/401/403/超时读错直接抛出（0 写入中止），绝不静默吞错或误触发覆盖；
    // - 未来未知新版本清单（v > 2）直接拒绝写入并提示升级，绝不降级覆盖；
    // - 目录列表一律传 { fresh: true } 绕过陈旧树缓存，并逐块比对本地 base64 切片字节的 gitBlobSha，
    //   校验完成后复核清单快照与双态未发生变化（消除清单与分块跨版本 TOCTOU）！
    // 检查本地角色卡是否自带内嵌世界书（data.character_book.entries 非空）——
    // 仅在独立 worlds/<name>.json 确认缺失时用于区分「随卡内嵌」与「真正缺外部世界书」，绝不替代独立世界书上传，也不掩盖读取错误！
    function __hasEmbeddedCharacterBook(charName, avatar) {
        try {
            const ch = (avatar ? __charByAvatar(avatar) : null)
                || (getContext().characters || []).find((c) => c && c.name === charName)
                || null;
            const book = ch && ch.data && ch.data.character_book;
            if (!book || typeof book !== 'object') return false;
            const entries = book.entries;
            if (Array.isArray(entries)) return entries.length > 0;
            if (entries && typeof entries === 'object') return Object.keys(entries).length > 0;
            return false;
        } catch {
            return false;
        }
    }

    async function __verifyCardObjectComplete(filePath, cleanB64, localCardSha, opts = {}) {
        const forceVersioned = Boolean(opts && opts.forceVersioned);
        const manifestPath = `${filePath}.manifest.json`;
        const partsDir = `${filePath}.parts`;
        const slashIdx = filePath.lastIndexOf('/');
        const parentDir = slashIdx > 0 ? filePath.slice(0, slashIdx) : '';
        const baseName = slashIdx > 0 ? filePath.slice(slashIdx + 1) : filePath;

        if (
            opts && opts.allowTreeMiss
            && Gitee.isGithub && Gitee.isGithub()
            && typeof Gitee.ghTreeHasPrefixFresh === 'function'
        ) {
            const prefixHit = Gitee.ghTreeHasPrefixFresh(parentDir);
            if (prefixHit && prefixHit.usable && !prefixHit.exists) {
                return { complete: false, reason: 'missing', singleSha: null, manifestSha: null, fromTreeMiss: true, parentEntries: [] };
            }
            // Only nominate a skip. The caller must still recheck the live directory before any baseline update.
            if (opts.deferSinglePostCheck && !forceVersioned && Gitee.isBatchCommitEnabled?.(true) && Gitee.ghTreeLookupFresh) {
                const file = Gitee.ghTreeLookupFresh(filePath);
                const manifest = Gitee.ghTreeLookupFresh(manifestPath);
                const index = Gitee.ghTreeLookupFresh(parentDir + '/cards.json');
                if (file?.usable && file.exists && /^[a-f0-9]{40}$/i.test(localCardSha)
                    && file.entry?.sha === localCardSha && manifest?.usable && !manifest.exists && index?.usable && !index.exists) {
                    return { complete: true, mode: 'single', singleSha: localCardSha, manifestSha: null };
                }
            }
        }

        const parentEntries = await Gitee.listEntries(parentDir, { fresh: true });
        const singleEntry = (Array.isArray(parentEntries) ? parentEntries : [])
            .find((e) => e && e.type === 'file' && e.name === baseName) || null;
        const manifestEntry = (Array.isArray(parentEntries) ? parentEntries : [])
            .find((e) => e && e.type === 'file' && e.name === `${baseName}.manifest.json`) || null;
        const mf = manifestEntry ? await Gitee.getText(manifestPath) : null;
        const singleSha = (singleEntry && singleEntry.sha) || null;
        const manifestSha = (mf && mf.sha) || (manifestEntry && manifestEntry.sha) || null;

        if (mf && singleEntry) {
            // 双态时仍须检查清单是否为未来未知版本（若是 v>2 绝不覆盖！）
            try { __parseCardManifestStrict(mf.content); } catch (e) {
                if (e && e.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') throw e;
            }
            return { complete: false, reason: 'double_state', singleSha, manifestSha, parentEntries };
        }
        if (!mf && !singleEntry) {
            return { complete: false, reason: 'missing', singleSha: null, manifestSha: null, parentEntries };
        }
        if (!mf && singleEntry) {
            if (forceVersioned) return { complete: false, reason: 'force_versioned', singleSha, manifestSha: null, parentEntries };
            if (!__shouldStoreCardSingle(cleanB64, false)) return { complete: false, reason: 'needs_chunking', singleSha, manifestSha: null, parentEntries };
            if (singleSha && String(singleSha).toLowerCase() === String(localCardSha).toLowerCase()) {
                if (opts && opts.deferSinglePostCheck) {
                    return { complete: true, mode: 'single', singleSha, manifestSha: null, parentEntries };
                }
                const parentAfterSingle = await Gitee.listEntries(parentDir, { fresh: true });
                const mfEntryAfterSingle = (Array.isArray(parentAfterSingle) ? parentAfterSingle : [])
                    .find((e) => e && e.type === 'file' && e.name === `${baseName}.manifest.json`) || null;
                if (mfEntryAfterSingle) {
                    const mfAfterSingle = await Gitee.getText(manifestPath);
                    if (mfAfterSingle && mfAfterSingle.content) {
                        try { __parseCardManifestStrict(mfAfterSingle.content); } catch (e) {
                            if (e && e.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') throw e;
                        }
                    }
                    throw new SyncError('角色卡在校验期间已被另一端更新为分块格式，已停止跳过与覆盖以保护新版，请重试同步', {
                        category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: manifestPath,
                    });
                }
                const singleAfterSingle = (Array.isArray(parentAfterSingle) ? parentAfterSingle : [])
                    .find((e) => e && e.type === 'file' && e.name === baseName) || null;
                if (!singleAfterSingle || String(singleAfterSingle.sha || '').toLowerCase() !== String(singleSha).toLowerCase()) {
                    throw new SyncError('角色卡在校验期间已被另一端更新或删除，已停止跳过与覆盖以保护新版，请重试同步', {
                        category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: filePath,
                    });
                }
                return { complete: true, mode: 'single', singleSha, manifestSha: null, parentEntries: parentAfterSingle };
            }
            return { complete: false, reason: 'sha_mismatch', singleSha, manifestSha: null, parentEntries };
        }
        // mf && !singleEntry：分块大卡或版本化镜像——先解析清单，未来未知版本一律中止拒写！
        let man;
        try {
            man = __parseCardManifestStrict(mf.content);
        } catch (parseErr) {
            if (parseErr && parseErr.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') {
                throw parseErr;
            }
            recordDiag('warn', 'card.verify', '角色卡分块清单损坏，已转入修复重传', {
                code: String((parseErr && parseErr.code) || 'CARD_MANIFEST_CORRUPT'),
            });
            return { complete: false, reason: 'manifest_corrupt', singleSha: null, manifestSha };
        }
        if (cleanB64.length <= CARD_CHUNK_CHARS && !forceVersioned) {
            return { complete: false, reason: 'shrunk_to_single', singleSha: null, manifestSha };
        }
        const expectedChunks = Math.ceil(cleanB64.length / CARD_CHUNK_CHARS);
        if (
            man.v !== 2
            || String(man.sha || '').toLowerCase() !== String(localCardSha).toLowerCase()
            || man.chars !== cleanB64.length
            || man.chunks !== expectedChunks
        ) {
            return { complete: false, reason: 'manifest_mismatch', singleSha: null, manifestSha };
        }
        const partEntries = await Gitee.listEntries(partsDir, { fresh: true });
        const partMap = new Map();
        for (const pe of (Array.isArray(partEntries) ? partEntries : [])) {
            if (pe && pe.type === 'file' && pe.name) {
                partMap.set(pe.name, String(pe.sha || '').toLowerCase());
            }
        }
        const enc = new TextEncoder();
        for (let i = 0; i < expectedChunks; i++) {
            const pname = `${man.partPrefix}part-${String(i).padStart(4, '0')}`;
            const remotePartSha = partMap.get(pname);
            if (!remotePartSha || !/^[0-9a-f]{40}$/i.test(remotePartSha)) {
                return { complete: false, reason: 'part_missing', missingPart: pname, singleSha: null, manifestSha };
            }
            const slice = cleanB64.slice(i * CARD_CHUNK_CHARS, (i + 1) * CARD_CHUNK_CHARS);
            const expectedPartSha = (await gitBlobSha(enc.encode(slice))).toLowerCase();
            if (remotePartSha !== expectedPartSha) {
                return { complete: false, reason: 'part_sha_mismatch', corruptPart: pname, singleSha: null, manifestSha };
            }
        }
        // 校验完成后复核同一清单快照与双态未发生变化（防止检查期间清单被切换到另一前缀导致后续下载缺失分块！）
        const mfAfter = await Gitee.getText(manifestPath);
        const parentAfter = await Gitee.listEntries(parentDir, { fresh: true });
        const singleAfter = (Array.isArray(parentAfter) ? parentAfter : [])
            .find((e) => e && e.type === 'file' && e.name === baseName) || null;
        if (!mfAfter || mfAfter.sha !== mf.sha || mfAfter.content !== mf.content || singleAfter) {
            if (mfAfter && mfAfter.content) {
                try { __parseCardManifestStrict(mfAfter.content); } catch (e) {
                    if (e && e.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') throw e;
                }
            }
            throw new SyncError('角色卡清单在校验期间已被另一端修改，已停止跳过与覆盖以保护新版，请重试同步', {
                category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: manifestPath,
            });
        }
        return { complete: true, mode: 'chunked', singleSha: null, manifestSha, partPrefix: man.partPrefix };
    }

    // 上传单张角色卡（0.13.0 卡级）。
    //  单卡模式（名字下只有这一张卡）：与 0.12.x 完全一致——写 sync/<名>/character.png，不产 cards.json / cards/ 文件。
    //  卡级模式（名字下 ≥2 张卡）：每张卡各有云端身份 cards/<id>.png；主卡额外镜像一份到老路径 character.png。
    async function exportCharacter(charName, worldName, opts = {}) {
        const initialTarget = __csCardBackendSig();
        const detailOut = (opts && opts.detailOut && typeof opts.detailOut === 'object') ? opts.detailOut : null;
        const quiet = Boolean(opts && opts.quiet);
        const setDetail = (cardAction, worldAction, worldReason = '') => {
            if (!detailOut) return;
            detailOut.cardAction = cardAction;
            detailOut.worldAction = worldAction;
            detailOut.worldReason = worldReason;
        };
        const avatar = getAvatarFor(charName, opts.avatar);
        if (!avatar) throw new Error('无法解析角色头像，找不到角色「' + charName + '」');
        const stem = __stemOf(avatar);
        const base = `sync/${charName}`;
        const cardB64 = String(await getCharacterCardB64(charName, avatar)).replace(/\s/g, '');
        const localCardSha = await __cardShaOfB64(cardB64);
        const idx0 = await __cardsLoad(charName, true, { strict: true, allowTreeMiss: true });
        // 只要云端已存在 cards.json（含删空后保留的极简版本化空索引），一律沿用卡级权威路径承接单调 rev 与 createFenceEpoch；
        // 从未建过 cards.json（idx0 === null）且单卡的用户零感知保持原单卡模式！
        const useCardIndex = __isMultiCard(charName, idx0) || Boolean(idx0);

        // ── 单卡模式：路径/文件/行为与 0.12.x 完全一致（老用户零感知），完整核验 + 跳过前/提交后归属复核 ──
        if (!useCardIndex) {
            const cardPath = `${base}/character.png`;
            const assertStillSingleCard = async (phase) => {
                const upgradedIdx = await __cardsLoad(charName, true, { strict: true });
                if (upgradedIdx) {
                    recordDiag('warn', 'card.singleGuard', '检测到单卡同步期间角色已被另一端升级为多卡模式，已安全中止', { phase });
                    throw new SyncError(`角色「${charName}」在同步期间已被另一端升级为同名多卡模式，已停止单卡操作以保护新版，请重试同步`, {
                        category: 'conflict', code: 'CARD_UPGRADED_TO_MULTI', status: 409, path: `${base}/cards.json`,
                    });
                }
            };
            let singleCheck = await __verifyCardObjectComplete(cardPath, cardB64, localCardSha, {
                forceVersioned: false,
                allowTreeMiss: __shouldStoreCardSingle(cardB64, false),
                deferSinglePostCheck: true,
            });

            if (initialTarget !== __csCardBackendSig()) throw new Error('已切换仓库，已停止上传。');
            const previous = settings.lastCloudSha?.[cardPath];
            if (Gitee.isBatchCommitEnabled?.(true) && !singleCheck.complete && !singleCheck.manifestSha
                && (previous || null) !== (singleCheck.singleSha || null)) {
                const dest = __csCardBackendSig();
                const restoring = !singleCheck.singleSha;
                const question = restoring ? '云端已没有这张角色卡。要把本机版本重新上传吗？'
                    : '云端的角色卡和本机不同。继续会用本机版本覆盖云端角色卡。拿不准请取消，单独上传当前聊天。';
                const approved = !quiet && typeof csConfirm === 'function' && await csConfirm(
                    restoring ? '恢复云端角色卡' : '覆盖云端角色卡', question);
                if (!approved || dest !== __csCardBackendSig() || !Gitee.isBatchCommitEnabled(true)
                    || settings.lastCloudSha?.[cardPath] !== previous) {
                    throw new SyncError('已保留云端现状。请打开该角色，单独上传角色和聊天以确认版本，或只上传当前聊天。', {
                        category:'conflict', code:'CARD_CONCURRENT_UPDATE', status:409, path:cardPath,
                    });
                }
            }
            // Stage 3 (Unit 4): Single-card mode atomic 2-in-1 commit (character.png + world.json in 1 commit)
            // when GitHub batch commit is enabled, card fits single-file (<=16 MiB), no old chunk manifest,
            // and bound worldbook also needs upload. Pins cards.json:null + manifest:null + card + world against ONE baseCommitSha!
            if (
                !singleCheck.complete
                && __shouldStoreCardSingle(cardB64, false)
                && !singleCheck.manifestSha
                && worldName
                && typeof Gitee.isBatchCommitEnabled === 'function'
                && Gitee.isBatchCommitEnabled()
                && typeof Gitee.captureBatchBase === 'function'
                && typeof Gitee.commitBatch === 'function'
            ) {
                const wReadBatch = await __csReadHostWorld(worldName, { syncCache: true });
                if (wReadBatch.status === 'ok') {
                    const batchBase = await Gitee.captureBatchBase();
                    if (batchBase && !batchBase.disabled && !batchBase.emptyRepo) {
                        const cardsMeta = await Gitee.getMetaAtBase(batchBase, `${base}/cards.json`);
                        if (cardsMeta.exists) {
                            recordDiag('warn', 'card.singleGuard', '检测到单卡原子同步前角色已被另一端升级为多卡模式，已安全中止', { phase: 'batch_base' });
                            throw new SyncError(`角色「${charName}」在同步期间已被另一端升级为同名多卡模式，已停止单卡操作以保护新版，请重试同步`, {
                                category: 'conflict', code: 'CARD_UPGRADED_TO_MULTI', status: 409, path: `${base}/cards.json`,
                            });
                        }
                        const manMeta = await Gitee.getMetaAtBase(batchBase, `${cardPath}.manifest.json`);
                        const curSingleMeta = await Gitee.getMetaAtBase(batchBase, cardPath);
                        const wantSingleSha = singleCheck.singleSha ? String(singleCheck.singleSha).toLowerCase() : null;
                        if (!manMeta.exists && (curSingleMeta.exists ? curSingleMeta.sha : null) === wantSingleSha) {
                            const wp = `${base}/world.json`;
                            const wMeta = await Gitee.getMetaAtBase(batchBase, wp);
                            const wCloudAtBase = wMeta.exists ? await Gitee.readTextAtBase(batchBase, wp, wMeta) : null;
                            const rememberSha = __csGetWorldBaselineSha(charName, '__single__', worldName, wp, true);
                            let dec = decideWorldUpload(wReadBatch.text, wCloudAtBase, rememberSha);
                            if (dec.action === 'upload' && wCloudAtBase) {
                                const heldSha = __csGetWorldConflictHold(charName, '__single__', worldName);
                                if (heldSha) {
                                    const localWSha = await gitBlobSha(new TextEncoder().encode(String(wReadBatch.text)));
                                    if (heldSha === '__conflict_hold__' || localWSha === heldSha) {
                                        dec = { action: 'skipCloudEdited' };
                                    }
                                }
                            }
                            if (dec.action === 'upload') {
                                try {
                                    const batchRes = await Gitee.commitBatch({
                                        baseSnapshot: batchBase,
                                        message: `sync character + world ${charName}`,
                                        files: [
                                            { path: cardPath, kind: 'base64', content: cardB64 },
                                            { path: wp, kind: 'text', content: wReadBatch.text },
                                        ],
                                        preconditions: [
                                            { path: `${base}/cards.json`, expectedSha: null },
                                            { path: `${cardPath}.manifest.json`, expectedSha: null },
                                            { path: cardPath, expectedSha: wantSingleSha },
                                            { path: wp, expectedSha: wMeta.exists ? wMeta.sha : null },
                                        ],
                                    });
                                    if (batchRes && batchRes.applied) {
                                        // Rule 7: Update local baselines ONLY after confirmed applied: true.
                                        settings.lastCloudSha[cardPath] = localCardSha;
                                        const confirmedWorldSha = (batchRes.fileShas && batchRes.fileShas[wp])
                                            || await gitBlobSha(new TextEncoder().encode(String(wReadBatch.text)));
                                        if (confirmedWorldSha) {
                                            settings.lastCloudSha[wp] = confirmedWorldSha;
                                            __csSetWorldBaselineSha(charName, '__single__', worldName, confirmedWorldSha);
                                        }
                                        setDetail('uploaded', 'uploaded', '');
                                        saveSettingsDebounced();
                                        return true;
                                    }
                                } catch (cwBatchErr) {
                                    if (cwBatchErr && (cwBatchErr.code === 'BATCH_EMPTY_REPO' || cwBatchErr.code === 'BATCH_DISABLED' || cwBatchErr.code === 'BATCH_LIMIT_EXCEEDED')) {
                                        // Fall through seamlessly to Stage 2 single-file path.
                                    } else if (isBatchAmbiguousError(cwBatchErr)) {
                                        throw cwBatchErr;
                                    } else if (isBatchFallbackableError(cwBatchErr)) {
                                        await assertStillSingleCard('post_batch_conflict');
                                        throw new SyncError('角色卡或世界书在原子提交期间已被另一端更新，本次上传已取消，请重试', {
                                            category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: cardPath, cause: cwBatchErr,
                                        });
                                    } else {
                                        throw cwBatchErr;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let cardAction = 'skipped';
            let liveParentEntries = null;
            const runSingleCardCheckOrUpload = async () => {
                if (singleCheck.complete) {
                    if (singleCheck.mode === 'single') {
                        // 单文件快速跳过：一次实时目录直读（HTTP 200）同时复核未升级多卡、未变分块、character.png SHA 未变，并复用实时 world.json SHA！
                        const postSkipEntries = await Gitee.listEntries(base, { fresh: true });
                        if (Gitee.isBatchCommitEnabled?.(true) && (!Array.isArray(postSkipEntries)
                            || postSkipEntries.some(e => !e?.name || !e.type || (['character.png', 'cards.json', 'character.png.manifest.json'].includes(e.name) && e.type !== 'file'))
                            || postSkipEntries.length >= 1000 || new Set(postSkipEntries.map(e => e.name)).size !== postSkipEntries.length)) {
                            throw new SyncError('云端角色目录不完整，已停止同步', { category: 'integrity', code: 'CARD_DIRECTORY_INVALID' });
                        }
                        const cardsEnt = (Array.isArray(postSkipEntries) ? postSkipEntries : [])
                            .find((e) => e && e.type === 'file' && e.name === 'cards.json') || null;
                        if (cardsEnt) {
                            recordDiag('warn', 'card.singleGuard', '检测到单卡同步期间角色已被另一端升级为多卡模式，已安全中止', { phase: 'pre_skip' });
                            throw new SyncError(`角色「${charName}」在同步期间已被另一端升级为同名多卡模式，已停止单卡操作以保护新版，请重试同步`, {
                                category: 'conflict', code: 'CARD_UPGRADED_TO_MULTI', status: 409, path: `${base}/cards.json`,
                            });
                        }
                        const mfEnt = (Array.isArray(postSkipEntries) ? postSkipEntries : [])
                            .find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json') || null;
                        if (mfEnt) {
                            const mfNow = await Gitee.getText(`${cardPath}.manifest.json`);
                            if (mfNow && mfNow.content) {
                                try { __parseCardManifestStrict(mfNow.content); } catch (e) {
                                    if (e && e.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') throw e;
                                }
                            }
                            throw new SyncError('角色卡在校验期间已被另一端更新为分块格式，已停止跳过与覆盖以保护新版，请重试同步', {
                                category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: `${cardPath}.manifest.json`,
                            });
                        }
                        const singleNow = (Array.isArray(postSkipEntries) ? postSkipEntries : [])
                            .find((e) => e && e.type === 'file' && e.name === 'character.png') || null;
                        if (!singleNow || String(singleNow.sha || '').toLowerCase() !== String(singleCheck.singleSha || '').toLowerCase()) {
                            throw new SyncError('角色卡在校验期间已被另一端更新或删除，已停止跳过与覆盖以保护新版，请重试同步', {
                                category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: cardPath,
                            });
                        }
                        if (Array.isArray(postSkipEntries)) liveParentEntries = postSkipEntries;
                    } else {
                        // 快速跳过前复核角色身份未被另一端并发升级为多卡模式，绝不用失效单卡身份继续上传世界书或聊天！
                        await assertStillSingleCard('pre_skip');
                    }
                    cardAction = 'skipped';
                    return;
                }
                // deferOldCleanup: true 确保在清理旧分块/旧单文件之前先完成提交后多卡归属复核：
                // 若最后提交窗口内另一端已建立 cards.json 或复核读取失败，立即停止旧块清理、禁止盲回滚、禁止续写世界书！
                const putRes = await __cardPutSmart(base, cardB64, {
                    charName,
                    singleCardMode: true,
                    verifySingleDirectory: true,
                    expectedSnapshot: {
                        singleSha: singleCheck.singleSha,
                        manifestSha: singleCheck.manifestSha,
                        fromTreeMiss: Boolean(singleCheck.fromTreeMiss),
                    },
                    deferOldCleanup: true,
                    verifyBeforeCommit: async () => { await assertStillSingleCard('pre_commit'); },
                });
                if (!(putRes && putRes.postCommitSingleVerified)) {
                    await assertStillSingleCard('post_commit');
                }
                if (putRes && Array.isArray(putRes.postCommitEntries)) {
                    liveParentEntries = putRes.postCommitEntries;
                }
                if (putRes && typeof putRes.finalizeCleanup === 'function') {
                    await putRes.finalizeCleanup();
                }
                cardAction = 'uploaded';
            };
            try {
                await runSingleCardCheckOrUpload();
            } catch (singleErr) {
                if (singleErr && singleErr.code === 'CARD_TREE_MISS_STALE' && singleCheck.fromTreeMiss) {
                    if (typeof Gitee.invalidateGhTree === 'function') Gitee.invalidateGhTree();
                    singleCheck = await __verifyCardObjectComplete(cardPath, cardB64, localCardSha, {
                        forceVersioned: false,
                        allowTreeMiss: false,
                        deferSinglePostCheck: true,
                    });
                    // 仅当实时回源证实远端已完整一致（零写入跳过）时才继续；若远端已存在不同版本，严禁覆盖另一端数据，立即按并发冲突中止！
                    if (!singleCheck.complete) {
                        throw new SyncError('角色卡在写入前已存在于云端且内容不同（可能由另一端刚上传），已停止覆盖以保护云端版本，请重试同步', {
                            category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: cardPath,
                        });
                    }
                    await runSingleCardCheckOrUpload();
                } else {
                    throw singleErr;
                }
            }
            settings.lastCloudSha[cardPath] = localCardSha;
            let worldAction = 'none';
            let worldReason = '';
            if (worldName) {
                const wRes = await __uploadWorldFor(charName, worldName, `${base}/world.json`, null, { quiet, avatar, liveParentEntries });
                worldAction = (wRes && wRes.action) || 'uploaded';
                worldReason = (wRes && wRes.reason) || '';
            }
            setDetail(cardAction, worldAction, worldReason);
            saveSettingsDebounced();
            return true;
        }

        // ── 卡级模式：先确定"本地这张卡 = 云端哪条记录" ──
        let idx = idx0;
        // 老数据兜底（关键）：仅在云端从未建过 cards.json（!idx0）且只有旧版本 character.png 时才物化老卡！
        // 若已存在版本化空索引（idx0 !== null 且 cards: []），任何残留镜像均不得复活已删旧卡！
        const entries0 = await Gitee.listEntries(base, { fresh: true });
        const hasLegacyFile = entries0.some((e) => e && e.type === 'file' && (e.name === 'character.png' || e.name === 'character.png.manifest.json'));
        const multiStoreAsSingle = __shouldStoreCardSingle(cardB64, false);
        let origLegacySnap = null;
        if (!idx0) {
            // 共同迁移源前置保护：在任何 legacyMaterialize 物化副本、创建 cards.json 或配对标记之前，
            // 按源路径 character.png.manifest.json 实时校验并锁定原单文件/清单快照；遇预存旧版 v1 或未知 v>2 立即 0 PUT / 0 DELETE 拒绝！
            const legacyManRaw0 = await Gitee.getText(`${base}/character.png.manifest.json`);
            if (legacyManRaw0 && legacyManRaw0.content) {
                __assertNotBlockedLegacyV1Manifest(legacyManRaw0.content, `${base}/character.png.manifest.json`, { storeAsSingle: multiStoreAsSingle });
            }
            const legacySingleEnt0 = entries0.find((e) => e && e.type === 'file' && e.name === 'character.png') || null;
            const legacyManEnt0 = entries0.find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json') || null;
            origLegacySnap = {
                singleSha: (legacySingleEnt0 && legacySingleEnt0.sha) || null,
                manifestSha: (legacyManRaw0 && legacyManRaw0.sha) || (legacyManEnt0 && legacyManEnt0.sha) || null,
            };
        }
        if (!idx0 && hasLegacyFile && !(idx && Array.isArray(idx.cards) && idx.cards.some((c) => c.mirror))) {
            const verifyLegacySourceStable = async () => {
                const curEnts = await Gitee.listEntries(base, { fresh: true });
                const curSingle = curEnts.find((e) => e && e.type === 'file' && e.name === 'character.png') || null;
                const curMan = await Gitee.getText(`${base}/character.png.manifest.json`);
                if (curMan && curMan.content) {
                    __assertNotBlockedLegacyV1Manifest(curMan.content, `${base}/character.png.manifest.json`, { storeAsSingle: multiStoreAsSingle });
                }
                const curSingleSha = (curSingle && curSingle.sha) || null;
                const curManSha = (curMan && curMan.sha) || null;
                if (!origLegacySnap || curSingleSha !== origLegacySnap.singleSha || curManSha !== origLegacySnap.manifestSha) {
                    throw new SyncError('旧版源角色卡在首次多卡建档期间已被另一端更新，已停止旧卡迁移以保护新版', {
                        category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: `${base}/character.png`,
                    });
                }
            };
            const verifyMaterializedCopyIntact = async (copyFullPath, expSha, expMode, expPrefix) => {
                const curCopyMan = await Gitee.getText(`${copyFullPath}.manifest.json`);
                const curCopySingle = await csCfShaOnly(copyFullPath, () => Gitee.getBase64(copyFullPath));
                if (expMode === 'chunked') {
                    if (!curCopyMan || !curCopyMan.content || curCopySingle) {
                        throw new SyncError('首次建档临时分块副本在提交期间已被另一端更改，已停止继续发布以保护对方版本', {
                            category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: copyFullPath,
                        });
                    }
                    const pCopy = __parseCardManifestStrict(curCopyMan.content);
                    if (!pCopy || pCopy.v !== 2 || String(pCopy.sha || '').toLowerCase() !== String(expSha || '').toLowerCase()
                        || (expPrefix && pCopy.partPrefix !== expPrefix)) {
                        throw new SyncError('首次建档临时分块副本摘要或代次已被另一端替换，已停止继续发布以保护对方版本', {
                            category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: copyFullPath,
                        });
                    }
                    return;
                }
                if (curCopyMan || !curCopySingle || !curCopySingle.sha) {
                    throw new SyncError('首次建档临时副本在提交期间已被另一端更改，已停止继续发布以保护对方版本', {
                        category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: copyFullPath,
                    });
                }
                let okSha = Boolean(String(curCopySingle.sha).toLowerCase() === String(expSha || '').toLowerCase());
                if (!okSha && curCopySingle.b64) {
                    try { okSha = String(await __cardShaOfB64(curCopySingle.b64)).toLowerCase() === String(expSha || '').toLowerCase(); }
                    catch { okSha = false; }
                }
                if (!okSha) {
                    throw new SyncError('首次建档临时副本内容已被另一端替换，已停止继续发布以保护对方版本', {
                        category: 'conflict', code: 'CARD_CONCURRENT_UPDATE', status: 409, path: copyFullPath,
                    });
                }
            };
            if (!idx) idx = { v: 1, primary: '', cards: [], chatOwners: {} };
            const matCardId = __cardIdGen();
            const matVer = `cv-mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            const matStagedRelFile = `cards/${matCardId}.${matVer}.png`;
            const matTaskKey = `${charName}#${matCardId}#${matVer}`;
            let matCopyStaged = false;
            let matBaseRec = {
                backendSig: __csCardBackendSig(),
                charName,
                cardId: matCardId,
                avatarStem: stem,
                ver: matVer,
                file: matStagedRelFile,
                sha: '',
                expectedMode: '',
                partPrefix: '',
                partChunks: 0,
                partShas: null,
                manifestSha: '',
                manifestCommitId: '',
                manifestDeleteAttempted: false,
                manifestDeleted: false,
                hadOrigin: false,
                prevCreateFenceEpoch: Number((idx0 && idx0.createFenceEpoch) || 0),
                isPrimary: true,
                isLegacyMaterialize: true,
                origSingleSha: (origLegacySnap && origLegacySnap.singleSha) || '',
                origManifestSha: (origLegacySnap && origLegacySnap.manifestSha) || '',
            };
            const persistCleanupPrefixBeforeDelete = async (parsedMan, curMan) => {
                const pfx = String((parsedMan && parsedMan.partPrefix) || matBaseRec.partPrefix || '').trim();
                const chks = Number((parsedMan && parsedMan.chunks) || matBaseRec.partChunks || 0) || 0;
                const mSha = String((curMan && curMan.sha) || matBaseRec.manifestSha || '');
                const mCid = String((curMan && curMan.lastCommitId) || matBaseRec.manifestCommitId || '');
                if (!pfx) return;
                matBaseRec = {
                    ...matBaseRec,
                    partPrefix: pfx,
                    partChunks: chks,
                    manifestSha: mSha,
                    manifestCommitId: mCid,
                    manifestDeleteAttempted: true,
                };
                await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'cleanup_staged' }, {
                    strict: true, label: '删除临时分块清单前持久化唯一前缀与清单版本以支持断网续清',
                });
            };
            const markMatManifestDeleted = async () => {
                matBaseRec = { ...matBaseRec, manifestDeleteAttempted: true, manifestDeleted: true };
                await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'cleanup_staged', manifestDeleteAttempted: true, manifestDeleted: true }, {
                    strict: false, label: '标记首次建档临时清单已删除',
                });
            };
            let legacy = null;
            try {
                legacy = await __legacyMaterialize(charName, idx, cardB64, localCardSha, entries0, {
                    preallocatedId: matCardId,
                    stagedRelFile: matStagedRelFile,
                    onBeforeWrite: async (plannedEntry) => {
                        const expMode = plannedEntry && plannedEntry.cleanB64
                            ? (__shouldStoreCardSingle(plannedEntry.cleanB64, false) ? 'single' : 'chunked')
                            : '';
                        matBaseRec = {
                            ...matBaseRec,
                            file: plannedEntry.file || matBaseRec.file,
                            sha: plannedEntry.sha || '',
                            expectedMode: expMode,
                        };
                        // 临时副本写入前先可靠落盘 copy_staging 恢复记录（绑定独占代次路径、期望 sha 与形态，防 copyLost 丢回执遗留无主文件！）
                        await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'copy_staging' }, {
                            strict: true, label: '保存首次多卡建档临时副本恢复记录',
                        });
                        matCopyStaged = true;
                    },
                    onBeforePartsUpload: async (pinInfo) => {
                        matBaseRec = {
                            ...matBaseRec,
                            expectedMode: 'chunked',
                            partPrefix: String((pinInfo && pinInfo.partPrefix) || matBaseRec.partPrefix || ''),
                            partChunks: Number((pinInfo && pinInfo.chunks) || matBaseRec.partChunks || 0) || 0,
                            partShas: (pinInfo && pinInfo.partShas && typeof pinInfo.partShas === 'object') ? { ...pinInfo.partShas } : matBaseRec.partShas,
                        };
                        await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'copy_staging' }, {
                            strict: true, label: '上传首个分块前持久化唯一前缀与全部分块内容版本',
                        });
                    },
                    onBeforeManifestCommit: async (pinInfo) => {
                        const nextPfx = String((pinInfo && pinInfo.partPrefix) || matBaseRec.partPrefix || '');
                        const nextChunks = Number((pinInfo && pinInfo.chunks) || matBaseRec.partChunks || 0) || 0;
                        const nextShas = (pinInfo && pinInfo.partShas && typeof pinInfo.partShas === 'object') ? { ...pinInfo.partShas } : matBaseRec.partShas;
                        const alreadyPinned = Boolean(
                            matBaseRec.partPrefix === nextPfx
                            && matBaseRec.partChunks === nextChunks
                            && matBaseRec.partShas
                            && nextShas
                            && Object.keys(matBaseRec.partShas).length === Object.keys(nextShas).length
                            && Object.keys(nextShas).every((k) => Object.prototype.hasOwnProperty.call(matBaseRec.partShas, k) && String(matBaseRec.partShas[k] || '') === String(nextShas[k] || ''))
                        );
                        matBaseRec = {
                            ...matBaseRec,
                            expectedMode: 'chunked',
                            partPrefix: nextPfx,
                            partChunks: nextChunks,
                            partShas: nextShas,
                        };
                        if (!alreadyPinned) {
                            await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'copy_staging' }, {
                                strict: true, label: '提交临时分块清单前持久化原分块版本归属记录',
                            });
                        }
                    },
                    onAfterWrite: async (writtenEntry, putRes) => {
                        matBaseRec = {
                            ...matBaseRec,
                            file: (writtenEntry && writtenEntry.file) || matBaseRec.file,
                            sha: (writtenEntry && writtenEntry.sha) || matBaseRec.sha,
                            expectedMode: (putRes && putRes.mode) || matBaseRec.expectedMode,
                            partPrefix: String((putRes && putRes.partPrefix) || matBaseRec.partPrefix || ''),
                            partChunks: Number((putRes && putRes.chunks) || matBaseRec.partChunks || 0) || 0,
                            partShas: (putRes && putRes.partShas && typeof putRes.partShas === 'object') ? { ...putRes.partShas } : matBaseRec.partShas,
                            manifestSha: String((putRes && putRes.manifestSha) || ''),
                            manifestCommitId: String((putRes && putRes.manifestCommitId) || ''),
                        };
                    },
                });
            } catch (matCopyErr) {
                if (matCopyStaged) {
                    // 明确创建冲突（422/409）：本次从未成功创建该路径 ⇒ 严禁删除对方抢先创建的文件，直接清本机待办并抛出！
                    if (__isCardConflictErr(matCopyErr)) {
                        await __csClearCardPendingOp(matTaskKey, matVer);
                        throw matCopyErr;
                    }
                    // 结果不明（503 丢回执等）：仅当实时核实未被索引引用、且内容摘要与形态确属本次写入时才按验证版本条件回收；
                    // 若已被他端替换（foreign_preserved）则 0 删除清待办；读错/删错则保留 copy_staging 待办供重载恢复！
                    let canClearCopyPending = false;
                    try {
                        const liveIdxAfterCopyErr = await __cardsLoad(charName, true, { strict: true });
                        const liveCardsAfterCopyErr = (liveIdxAfterCopyErr && Array.isArray(liveIdxAfterCopyErr.cards)) ? liveIdxAfterCopyErr.cards : [];
                        const isRefNow = liveCardsAfterCopyErr.some((c) => c && c.file === matBaseRec.file);
                        if (!isRefNow) {
                            const cleanCopyRes = await __cleanupVerifiedUnreferencedStagedCopy(`${base}/${matBaseRec.file}`, {
                                expectedSha: matBaseRec.sha,
                                expectedMode: matBaseRec.expectedMode,
                                partPrefix: matBaseRec.partPrefix,
                                partChunks: matBaseRec.partChunks,
                                partShas: matBaseRec.partShas,
                                expectedManifestSha: matBaseRec.manifestSha,
                                expectedManifestCommitId: matBaseRec.manifestCommitId,
                                manifestDeleteAttempted: matBaseRec.manifestDeleteAttempted,
                                manifestDeleted: matBaseRec.manifestDeleted,
                                onBeforeManifestDelete: persistCleanupPrefixBeforeDelete,
                                onAfterManifestDelete: markMatManifestDeleted,
                            });
                            canClearCopyPending = Boolean(cleanCopyRes && cleanCopyRes.ok);
                        }
                    } catch {
                        canClearCopyPending = false;
                    }
                    if (canClearCopyPending) {
                        await __csClearCardPendingOp(matTaskKey, matVer);
                    } else {
                        // 发布方已确定中止本次建档（不会继续提交 cards.json）：转为 cleanup_staged 留给单窗重载续清，避免无竞争时新建 cards.json！
                        await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'cleanup_staged' }, {
                            strict: false, label: '记录首次建档异常中止待清理任务',
                        }).catch(() => {});
                        if (matCopyErr && typeof matCopyErr === 'object') {
                            matCopyErr.csPendingRecovery = true;
                        }
                    }
                }
                throw matCopyErr;
            }
            if (legacy) {
                legacy.ver = matVer;
                matBaseRec = { ...matBaseRec, file: legacy.file, sha: legacy.sha || matBaseRec.sha };
                const matFullCopyPath = `${base}/${legacy.file}`;
                // 提交首次 cards.json 前同时复核「旧源快照未变」与「本次临时副本归属未变」（拦截 multiAfterRead、copyOK、partClean/Fail/Some）：
                // 发现变更则立即停止建索引并仅清理经内容核实确属本次的临时副本（分块删清单前先持久化唯一前缀与清单版本，删错必留 cleanup_staged 待办！）
                try {
                    await verifyLegacySourceStable();
                    await verifyMaterializedCopyIntact(matFullCopyPath, matBaseRec.sha, matBaseRec.expectedMode, matBaseRec.partPrefix);
                } catch (preMatErr) {
                    const cleanPreRes = await __cleanupVerifiedUnreferencedStagedCopy(matFullCopyPath, {
                        expectedSha: matBaseRec.sha,
                        expectedMode: matBaseRec.expectedMode,
                        partPrefix: matBaseRec.partPrefix,
                        partChunks: matBaseRec.partChunks,
                        partShas: matBaseRec.partShas,
                        expectedManifestSha: matBaseRec.manifestSha,
                        expectedManifestCommitId: matBaseRec.manifestCommitId,
                        manifestDeleteAttempted: matBaseRec.manifestDeleteAttempted,
                        manifestDeleted: matBaseRec.manifestDeleted,
                        onBeforeManifestDelete: persistCleanupPrefixBeforeDelete,
                        onAfterManifestDelete: markMatManifestDeleted,
                    }).catch(() => ({ ok: false }));
                    if (cleanPreRes && cleanPreRes.ok) {
                        await __csClearCardPendingOp(matTaskKey, matVer);
                    } else {
                        const savePfx = String((cleanPreRes && cleanPreRes.partPrefix) || matBaseRec.partPrefix || '');
                        const saveChks = Number((cleanPreRes && cleanPreRes.partChunks) || matBaseRec.partChunks || 0) || 0;
                        await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'cleanup_staged', partPrefix: savePfx, partChunks: saveChks }, {
                            strict: false, label: '记录未建档临时副本清理任务',
                        }).catch(() => {});
                        if (preMatErr && typeof preMatErr === 'object') preMatErr.csPendingRecovery = true;
                    }
                    throw preMatErr;
                }
                // 将首次建档纳入正式发布与跨重载恢复生命周期：先可靠落盘 index_committing 待办，再提交 cards.json！
                try {
                    await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'index_committing' }, {
                        strict: true, label: '保存首次多卡建档恢复记录',
                    });
                } catch (saveMatErr) {
                    const cleanSaveRes = await __cleanupVerifiedUnreferencedStagedCopy(matFullCopyPath, {
                        expectedSha: matBaseRec.sha,
                        expectedMode: matBaseRec.expectedMode,
                        partPrefix: matBaseRec.partPrefix,
                        partChunks: matBaseRec.partChunks,
                        partShas: matBaseRec.partShas,
                        expectedManifestSha: matBaseRec.manifestSha,
                        expectedManifestCommitId: matBaseRec.manifestCommitId,
                        manifestDeleteAttempted: matBaseRec.manifestDeleteAttempted,
                        manifestDeleted: matBaseRec.manifestDeleted,
                        onBeforeManifestDelete: persistCleanupPrefixBeforeDelete,
                        onAfterManifestDelete: markMatManifestDeleted,
                    }).catch(() => ({ ok: false }));
                    if (cleanSaveRes && cleanSaveRes.ok) await __csClearCardPendingOp(matTaskKey, matVer);
                    throw saveMatErr;
                }
                if (!idx.primary) idx.primary = legacy.id;
                let matAlreadyWinnerIdx = null;
                try {
                    idx = await __mutateCardsIndex(charName, (fresh) => {
                        const baseIdx = fresh || { v: 1, primary: '', cards: [], chatOwners: {} };
                        const eligNow = __csEvalCardTaskEligibility(baseIdx, matBaseRec);
                        if (eligNow === 'winner') {
                            matAlreadyWinnerIdx = baseIdx;
                            return null;
                        }
                        if (eligNow !== 'eligible_create') {
                            const curCreateEp = Number((baseIdx && baseIdx.createFenceEpoch) || 0);
                            if (curCreateEp !== (Number(matBaseRec.prevCreateFenceEpoch) || 0)) {
                                throw new SyncError(`首次多卡建档「${charName}」已被并发恢复作废（跨作废代数），已停止发布引用已回收副本`, {
                                    category: 'conflict', code: 'CARD_OP_FENCED', status: 409, path: `${base}/cards.json`,
                                });
                            }
                            return null;
                        }
                        if (!baseIdx.cards.some((c) => c.mirror)) {
                            baseIdx.cards.push({ ...legacy });
                            if (!baseIdx.primary) baseIdx.primary = legacy.id;
                            return baseIdx;
                        }
                        return null;
                    });
                    if (!idx && matAlreadyWinnerIdx) idx = matAlreadyWinnerIdx;
                } catch (matIdxErr) {
                    if (matIdxErr && matIdxErr.code === 'CARD_OP_FENCED') {
                        throw matIdxErr;
                    }
                    if (matIdxErr && typeof matIdxErr === 'object') matIdxErr.csPendingRecovery = true;
                    throw matIdxErr;
                }
                const landedLegacy = Boolean(idx && Array.isArray(idx.cards) && idx.cards.some((c) => c && c.id === legacy.id && c.ver === matVer));
                if (!landedLegacy) {
                    const cleanDupRes = await __cleanupVerifiedUnreferencedStagedCopy(matFullCopyPath, {
                        expectedSha: matBaseRec.sha,
                        expectedMode: matBaseRec.expectedMode,
                        partPrefix: matBaseRec.partPrefix,
                        partChunks: matBaseRec.partChunks,
                        partShas: matBaseRec.partShas,
                        expectedManifestSha: matBaseRec.manifestSha,
                        expectedManifestCommitId: matBaseRec.manifestCommitId,
                        manifestDeleteAttempted: matBaseRec.manifestDeleteAttempted,
                        manifestDeleted: matBaseRec.manifestDeleted,
                        onBeforeManifestDelete: persistCleanupPrefixBeforeDelete,
                        onAfterManifestDelete: markMatManifestDeleted,
                    }).catch(() => ({ ok: false }));
                    if (cleanDupRes && cleanDupRes.ok) await __csClearCardPendingOp(matTaskKey, matVer);
                    else {
                        const savePfx = String((cleanDupRes && cleanDupRes.partPrefix) || matBaseRec.partPrefix || '');
                        const saveChks = Number((cleanDupRes && cleanDupRes.partChunks) || matBaseRec.partChunks || 0) || 0;
                        await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'cleanup_staged', partPrefix: savePfx, partChunks: saveChks }, {
                            strict: false, label: '记录未入索引临时副本清理任务',
                        }).catch(() => {});
                    }
                } else {
                    // 首次建档索引已生效（cards.json rev=1 已发布）：写后同时复核「旧源路径」与「建档副本」是否在提交瞬间突变（拦截 multiBeforeIndex / multiAfterIndex / copyLate）！
                    try {
                        await verifyLegacySourceStable();
                        await verifyMaterializedCopyIntact(matFullCopyPath, matBaseRec.sha, matBaseRec.expectedMode, matBaseRec.partPrefix);
                    } catch (postMatErr) {
                        await __csSetCardPendingOp(matTaskKey, { ...matBaseRec, stage: 'legacy_materialize_conflict' }, {
                            strict: false, label: '记录首次多卡建档后源路径冲突待办',
                        }).catch(() => {});
                        recordDiag('warn', 'card.legacyMatConflict', '首次多卡索引已建立，但旧源路径在提交期间发生并发变更，已保留双份内容与恢复待办', {
                            code: String((postMatErr && postMatErr.code) || 'CARD_LEGACY_MATERIALIZE_CONFLICT'),
                        });
                        const isBlockedV1 = Boolean(postMatErr && postMatErr.code === 'CARD_LEGACY_V1_MIGRATION_BLOCKED');
                        const wrapped = new SyncError(
                            isBlockedV1
                                ? '首次多卡索引已建立，但旧版兼容路径在提交期间已变为旧版（0.13.68 及更早）固定分块格式；为防止误覆盖或删卡已保留双份内容与恢复待办，请待所有设备升级后再核对同步'
                                : '首次多卡索引已建立，但旧版源路径在提交期间已被另一端更新；为防止误覆盖或删卡已保留双份内容与恢复待办，请核对两份内容后再同步',
                            {
                                category: isBlockedV1 ? 'validation' : 'conflict',
                                code: (postMatErr && postMatErr.code) || 'CARD_LEGACY_MATERIALIZE_CONFLICT',
                                path: `${base}/character.png`,
                                cause: postMatErr,
                            },
                        );
                        wrapped.csCardPublished = true;
                        wrapped.csPendingRecovery = true;
                        try { toastr.warning(`⚠️ ${wrapped.message}`); } catch { }
                        throw wrapped;
                    }
                    await __csClearCardPendingOp(matTaskKey, matVer);
                }
            }
        }
        const res = await __resolveCard(charName, avatar, localCardSha, idx);
        if (res.pending) {
            __cardPendingMark(charName, avatar, res.reason);
            const err = new Error(`「${charName}」的卡面 ${stem}.png 分不清对应云端哪一张卡，已跳过上传（在「其它聊天 / 角色」列表里点「确认配对」后可继续）`);
            err.csPending = true;
            throw err;
        }
        if (res.id) __cardPendingClear(charName, avatar);
        if (!idx) idx = { v: 1, primary: '', cards: [], chatOwners: {} };
        __cardPendingClear(charName, avatar); // 上传成功（含新建卡）→ 标记一律清掉
        let entry = res.entry || null;
        // 同头像未决新建去重（根治首次新建结果不明时重试分配新随机 id 造成重复建卡）：
        // 仅按 (charName, avatarStem, backendSig) 匹配同头像未决新建，绝不按同名或同字节误合并不同头像！
        const curBackendSig0 = __csCardBackendSig();
        const pendingCreatesForAvatar = !entry
            ? Object.values(settings.pendingCardOps || {}).filter((rec) => (
                rec && typeof rec === 'object' && !rec.hadOrigin
                && rec.stage !== 'cleanup_staged'
                && rec.charName === charName
                && rec.avatarStem === stem
                && (!rec.backendSig || rec.backendSig === curBackendSig0)
                && rec.cardId
            ))
            : [];
        if (!entry && pendingCreatesForAvatar.length) {
            const landed = pendingCreatesForAvatar.map((r) => __entryOf(idx, r.cardId)).find(Boolean);
            if (landed) entry = landed;
        }
        const reusedCreateCardId = (!entry && pendingCreatesForAvatar.length) ? String(pendingCreatesForAvatar[0].cardId || '') : '';
        const reusedFromPendingVers = new Set(
            reusedCreateCardId
                ? pendingCreatesForAvatar.filter((r) => String(r.cardId || '') === reusedCreateCardId).map((r) => String(r.ver || '')).filter(Boolean)
                : [],
        );
        const isExistingEntry = Boolean(entry && entry.id);
        const origEntrySnapshot = isExistingEntry ? { ...entry } : null;
        const activeDeleteLease = Boolean(origEntrySnapshot && origEntrySnapshot.deleting);
        const prevRetiredBareShas = Array.isArray(origEntrySnapshot && origEntrySnapshot.retiredBareShas)
            ? origEntrySnapshot.retiredBareShas.filter((x) => typeof x === 'string' && x)
            : [];
        // 若当前卡正处于旧删除租约下，或本次内容 SHA 曾是已退役的裸文件 SHA：
        // 兼容镜像强制走不可变 v2 版本清单（独立 verPrefix 分块）并移走旧裸文件，让任何旧删除任务必然 409 止步！
        const forceVersionedMirrorBase = Boolean(activeDeleteLease || prevRetiredBareShas.includes(localCardSha));
        if (!entry) {
            // 仅在云端无 cards.json（!idx0）时才把老路径 character.png 物化成第一条；版本化空索引下严禁凭残留镜像复活旧卡！
            if (!idx0 && !idx.cards.length && hasLegacyFile) {
                await __assertPathNotBlockedLegacyV1(base, { storeAsSingle: multiStoreAsSingle });
                const legacy = await __legacyMaterialize(charName, idx, cardB64, localCardSha, entries0);
                if (legacy) entry = legacy;
            }
            if (!entry) { entry = { id: reusedCreateCardId || __cardIdGen(), file: '', hint: '', name: charName, sha: '', updated: '' }; idx.cards.push(entry); }
        }
        if (!idx.primary) idx.primary = entry.id;
        const primary = idx.primary === entry.id;
        if (entry.id) __cardBindSet(avatar, entry.id); // 本机绑定：这张卡面 ↔ 这条云端记录（下次同步认得出，不会重复建）
        entry.hint = `${stem}.png`;
        entry.name = charName;
        entry.mirror = primary;

        // 不可变按代对象发布协议（根治全卡并发覆盖与撕裂写）：
        // 1) 锁定上一代对象快照 origBodySnap（用于发布成功后的安全回收）与当前镜像快照 origMirrorSnap；
        // 2) 无论大小卡、是否同内容重发，一律将本代正文 createOnly 写入独占不可变路径 cards/<id>.<newVer>.png；
        // 3) 发 cards.json CAS 前先将恢复待办可靠落盘（saveSettings + 回读核实）；
        // 4) cards.json 为唯一权威切换点；仅在提交确认成功后才按快照清理上一代文件并更新兼容镜像。
        const entries = entries0;
        const origRelFile = String((origEntrySnapshot && origEntrySnapshot.file) || '');
        const origFilePath = origRelFile ? `${base}/${origRelFile}` : '';
        let origBodySnap = { singleSha: null, manifestSha: null };
        if (origRelFile) {
            const origEntryDir = origRelFile.includes('/') ? `${base}/${origRelFile.slice(0, origRelFile.lastIndexOf('/'))}` : base;
            const origEntryBaseName = origRelFile.includes('/') ? origRelFile.slice(origRelFile.lastIndexOf('/') + 1) : origRelFile;
            const origDirList = origEntryDir === base ? entries : await Gitee.listEntries(origEntryDir);
            const bodySingleEnt = origDirList.find((e) => e && e.type === 'file' && e.name === origEntryBaseName);
            const bodyManEnt = origDirList.find((e) => e && e.type === 'file' && e.name === `${origEntryBaseName}.manifest.json`);
            origBodySnap = {
                singleSha: (bodySingleEnt && bodySingleEnt.sha) || null,
                manifestSha: (bodyManEnt && bodyManEnt.sha) || null,
            };
        }
        if (origEntrySnapshot) {
            const preBodyIdx = await __cardsLoad(charName, true, { strict: true });
            const preBodyEntry = preBodyIdx && Array.isArray(preBodyIdx.cards)
                ? preBodyIdx.cards.find((c) => c && c.id === origEntrySnapshot.id)
                : null;
            if (!preBodyEntry || !__isSameCardVersion(preBodyEntry, origEntrySnapshot)) {
                throw new SyncError(`角色卡「${charName}」(${origEntrySnapshot.id}) 在上传前已被另一端更新或删除，已停止覆盖以保护新版`, {
                    category: 'conflict', code: 'CARD_UPDATE_CONFLICT', status: 409, path: origFilePath || `sync/${charName}/cards.json`,
                });
            }
        }
        const mirrorSingleEnt = entries.find((e) => e && e.type === 'file' && e.name === 'character.png');
        const mirrorManEnt = entries.find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json');
        let origMirrorSnap = {
            singleSha: (mirrorSingleEnt && mirrorSingleEnt.sha) || null,
            manifestSha: (mirrorManEnt && mirrorManEnt.sha) || null,
        };
        // 无界代际镜像 ABA 防护（单调只增不减：任何旧缓存均不得降低已触发的版本化保护）：
        // - 只要目录经历过主卡删除（idx.mirrorEpoch > 0）、当前处于删卡租约（activeDeleteLease）、历史退役裸摘要命中、
        //   或新鲜镜像状态观测到裸镜像滞后于当前权威卡（mirrorWasLagging）：
        //   一律升级兼容镜像为独立版本化 v2 清单（每次自带唯一 partPrefix）并移走裸单文件，令任意轮数前的滞留裸写/删除方必然 409 止步！
        let mirrorWasLagging = Boolean(
            primary && origEntrySnapshot && origEntrySnapshot.ver && !origEntrySnapshot.legacy
            && !String(origEntrySnapshot.ver).startsWith('cv-mat-') && origEntrySnapshot.sha
            && !origMirrorSnap.manifestSha && origMirrorSnap.singleSha
            && /^[0-9a-f]{40}$/i.test(String(origMirrorSnap.singleSha))
            && String(origMirrorSnap.singleSha).toLowerCase() !== String(origEntrySnapshot.sha).toLowerCase()
        );
        let forceVersionedMirror = __computeForceVersionedMirror({
            primary,
            idx,
            entry: origEntrySnapshot,
            mirrorSnap: origMirrorSnap,
            localCardSha,
            prevForce: forceVersionedMirrorBase,
        });

        // ── 卡级模式共同入口：在任何暂存/改写/跳过前核验旧权威对象与将触碰的主卡镜像是否存在未来未知版本（v > 2）、受保护旧版 v1 或未决首次建档冲突 ──
        // 无论普通重试还是批量上传、内容是否修改，凡命中未解决冲突均 0 PUT / 0 DELETE / 索引 rev 不推进、保留双份内容与待办！
        const assertMultiTargetsSupportedFormat = async () => {
            if (origFilePath) {
                const origAuthMan = await Gitee.getText(`${origFilePath}.manifest.json`);
                if (origAuthMan && origAuthMan.content) {
                    __assertNotBlockedLegacyV1Manifest(origAuthMan.content, `${origFilePath}.manifest.json`, {
                        storeAsSingle: multiStoreAsSingle,
                    });
                }
            }
            if (primary) {
                const curMirMan = await Gitee.getText(`${base}/character.png.manifest.json`);
                if (curMirMan && curMirMan.content) {
                    __assertNotBlockedLegacyV1Manifest(curMirMan.content, `${base}/character.png.manifest.json`, {
                        storeAsSingle: __shouldStoreCardSingle(cardB64, forceVersionedMirror),
                    });
                }
                // P0（跨设备无本机待办也生效）：以云端实时索引中仍在位的首次建档主卡（legacy === true 且未正式换代）
                // 与实际兼容路径 character.png 的内容摘要为准复核分叉，叠加本机未决首次建档待办双重保护！
                // 无论原设备还是无待办的新设备、普通上传还是批量上传，凡仍分叉均 0 写入拦停，保留双份内容与可识别冲突。
                const curSigNow = __csCardBackendSig();
                const matPendingEntries = (entry && entry.id)
                    ? __csAllPendingCardEntries()
                        .filter(([, rec]) => (
                            rec.isLegacyMaterialize === true
                            && rec.charName === charName
                            && rec.cardId === entry.id
                            && (!rec.backendSig || rec.backendSig === curSigNow)
                            && rec.stage !== 'cleanup_staged'
                            && rec.stage !== 'copy_staging'
                        ))
                        .map(([pKey, pRec]) => [pKey, pRec])
                    : [];
                const maybeCloudLegacyPrimary = Boolean(
                    entry && entry.id
                    && origEntrySnapshot
                    && origEntrySnapshot.legacy === true
                    && (!origEntrySnapshot.ver || String(origEntrySnapshot.ver).startsWith('cv-mat-'))
                );
                if (matPendingEntries.length || maybeCloudLegacyPrimary) {
                    const liveIdxForMat = await __cardsLoad(charName, true, { strict: true });
                    const livePrimaryEnt = (liveIdxForMat && liveIdxForMat.primary === entry.id && Array.isArray(liveIdxForMat.cards))
                        ? (liveIdxForMat.cards.find((c) => c && c.id === entry.id) || null)
                        : null;
                    const cloudStillFirstMat = Boolean(
                        livePrimaryEnt
                        && livePrimaryEnt.legacy === true
                        && (!livePrimaryEnt.ver || String(livePrimaryEnt.ver).startsWith('cv-mat-'))
                    );
                    if (cloudStillFirstMat && livePrimaryEnt.sha) {
                        const liveMirManNow = await Gitee.getText(`${base}/character.png.manifest.json`);
                        if (liveMirManNow && liveMirManNow.content) {
                            __assertNotBlockedLegacyV1Manifest(liveMirManNow.content, `${base}/character.png.manifest.json`, {
                                storeAsSingle: true,
                            });
                        }
                        const mirMatchesPrimary = await __readCardContentMatchesSha(`${base}/character.png`, livePrimaryEnt.sha);
                        const primaryCopyPath = livePrimaryEnt.file ? `${base}/${livePrimaryEnt.file}` : '';
                        const copyMatchesPrimary = primaryCopyPath
                            ? await __readCardContentMatchesSha(primaryCopyPath, livePrimaryEnt.sha)
                            : true;
                        if (!mirMatchesPrimary || !copyMatchesPrimary) {
                            throw new SyncError(
                                '角色卡存在未解决的首次多卡建档版本冲突，旧路径或主卡副本内容与建档记录不一致；已阻止覆盖另一端新版并保留双份内容，请核对后再同步',
                                {
                                    category: 'conflict',
                                    code: 'CARD_LEGACY_MATERIALIZE_CONFLICT',
                                    path: !copyMatchesPrimary ? primaryCopyPath : `${base}/character.png`,
                                },
                            );
                        }
                    }
                    for (const [pKey, pRec] of matPendingEntries) {
                        const eligNow = __csEvalCardTaskEligibility(liveIdxForMat, pRec);
                        if (eligNow !== 'winner') continue; // 已被真实新代取代 ⇒ 不误阻正常同步
                        const liveMirManNow = await Gitee.getText(`${base}/character.png.manifest.json`);
                        if (liveMirManNow && liveMirManNow.content) {
                            __assertNotBlockedLegacyV1Manifest(liveMirManNow.content, `${base}/character.png.manifest.json`, {
                                storeAsSingle: true,
                            });
                        }
                        const mirMatchesPending = pRec.sha
                            ? await __readCardContentMatchesSha(`${base}/character.png`, pRec.sha)
                            : Boolean(await __readCardAuthoritySha(`${base}/character.png`));
                        const pendingCopyPath = pRec.file ? `${base}/${pRec.file}` : '';
                        const copyMatchesPending = (pendingCopyPath && pRec.sha)
                            ? await __readCardContentMatchesSha(pendingCopyPath, pRec.sha)
                            : true;
                        if (!mirMatchesPending || !copyMatchesPending) {
                            throw new SyncError(
                                '角色卡存在未解决的首次多卡建档版本冲突，旧路径或主卡副本内容与建档记录不一致；已阻止重试覆盖另一端新版并保留双份内容与待办，请核对后再同步',
                                {
                                    category: 'conflict',
                                    code: 'CARD_LEGACY_MATERIALIZE_CONFLICT',
                                    path: !copyMatchesPending ? pendingCopyPath : `${base}/character.png`,
                                },
                            );
                        }
                        // 复核证实双端已恢复一致 ⇒ 安全清除该待办并放行本次正常同步
                        await __csClearCardPendingOp(pKey, pRec.ver);
                    }
                }
            }
        };
        await assertMultiTargetsSupportedFormat();

        // ── 卡级模式三层安全跳过（零 cards.json 版本号推进、零不必要大卡重写；任何异常/损坏/租约/待办/世界书变更均安全回退全量按代发布） ──
        const multiSkipCandidate = Boolean(
            isExistingEntry
            && origEntrySnapshot
            && origEntrySnapshot.ver
            && origRelFile
            && !activeDeleteLease
            && !pendingCreatesForAvatar.length
            && !__hasPendingCardOpsFor(charName, entry.id)
            && origEntrySnapshot.sha === localCardSha
            && origEntrySnapshot.hint === `${stem}.png`
            && origEntrySnapshot.name === charName
            && Boolean(origEntrySnapshot.mirror) === Boolean(primary)
        );
        if (multiSkipCandidate) {
            let worldNeedsPublish = false;
            let skipWorldAction = 'none';
            let skipWorldReason = '';
            if (worldName) {
                const wRead0 = await __csReadHostWorld(worldName, { syncCache: true });
                if (wRead0.status !== 'ok') {
                    if (wRead0.status === 'missing' && __hasEmbeddedCharacterBook(charName, avatar)) {
                        console.log(`[chat-sync] 世界书「${worldName}」已内嵌在角色卡中，随卡同步（不单独上传 world.json）`);
                        skipWorldAction = 'embedded_in_card';
                        skipWorldReason = '';
                    } else {
                        const wSkipMsg0 = wRead0.status === 'missing'
                            ? `世界书「${worldName}」在本机不存在，已跳过上传并保留云端现有版本与原有同步记录`
                            : `无法确认本机世界书「${worldName}」状态（${wRead0.reason}），已跳过上传并保留云端现有版本与原有同步记录`;
                        console.warn('[chat-sync] ' + wSkipMsg0);
                        if (!quiet) { try { toastr.warning(`⚠️ ${wSkipMsg0}`); } catch { } }
                        skipWorldAction = wRead0.status === 'missing' ? 'missing_local' : 'read_error';
                        skipWorldReason = wRead0.reason || '';
                    }
                } else if (!origEntrySnapshot.world || origEntrySnapshot.worldName !== worldName) {
                    worldNeedsPublish = true;
                } else {
                    const prevWp0 = `${base}/${origEntrySnapshot.world}`;
                    const wCloud0 = await Gitee.getText(prevWp0);
                    if (!wCloud0) {
                        worldNeedsPublish = true;
                    } else {
                        const hadLogical0 = __csHasLogicalWorldBaseline(charName, entry.id, worldName);
                        const rememberSha0 = __csGetWorldBaselineSha(charName, entry.id, worldName, prevWp0, primary);
                        let dec0 = decideWorldUpload(wRead0.text, wCloud0, rememberSha0);
                        if (dec0.action === 'upload') {
                            const heldSha0 = __csGetWorldConflictHold(charName, entry.id, worldName);
                            if (heldSha0) {
                                const localWSha0 = await gitBlobSha(new TextEncoder().encode(String(wRead0.text)));
                                if (heldSha0 === '__conflict_hold__' || localWSha0 === heldSha0) {
                                    dec0 = { action: 'skipCloudEdited' };
                                }
                            }
                        }
                        if (dec0.action === 'upload') {
                            worldNeedsPublish = true;
                        } else if (dec0.action === 'skip') {
                            settings.lastCloudSha[prevWp0] = wCloud0.sha;
                            __csSetWorldBaselineSha(charName, entry.id, worldName, wCloud0.sha);
                            skipWorldAction = 'unchanged';
                        } else {
                            if (!hadLogical0 && rememberSha0) {
                                __csSetWorldBaselineSha(charName, entry.id, worldName, rememberSha0);
                            }
                            skipWorldAction = 'conflict_skipped';
                        }
                    }
                }
            }
            if (!worldNeedsPublish) {
                const authCheck = await __verifyCardObjectComplete(origFilePath, cardB64, localCardSha, { forceVersioned: false });
                if (authCheck.complete) {
                    const verifyStillSameCard = async (code) => {
                        const freshIdx0 = await __cardsLoad(charName, true, { strict: true });
                        return __assertMultiCardSnapshotStable(
                            freshIdx0,
                            idx,
                            origEntrySnapshot,
                            primary,
                            `${base}/cards.json`,
                            code,
                            { forbidDeleting: true },
                        );
                    };
                    if (!primary) {
                        // 快速跳过前复核权威索引（防止检查期间另一端取得删除租约或更新/切换主卡）
                        await verifyStillSameCard('CARD_SKIP_STALE_STATE');
                        settings.lastCloudSha[origFilePath] = localCardSha;
                        setDetail('skipped', skipWorldAction, skipWorldReason);
                        saveSettingsDebounced();
                        return true;
                    }
                    const mirrorPath0 = `${base}/character.png`;
                    const mirrorCheck = await __verifyCardObjectComplete(mirrorPath0, cardB64, localCardSha, { forceVersioned: forceVersionedMirror });
                    // 以新鲜镜像状态 + 最新权威索引重新单调计算防 ABA 版本化保护（彻底杜绝陈旧目录缓存绕过！）
                    const freshSnapAfterMir = await verifyStillSameCard(mirrorCheck.complete ? 'CARD_SKIP_STALE_STATE' : 'CARD_MIRROR_SUPERSEDED');
                    const freshMirrorSnap0 = { singleSha: mirrorCheck.singleSha, manifestSha: mirrorCheck.manifestSha };
                    const effectiveForceVersioned = __computeForceVersionedMirror({
                        primary: true,
                        idx: freshSnapAfterMir.freshIdx,
                        entry: freshSnapAfterMir.freshEnt,
                        mirrorSnap: freshMirrorSnap0,
                        localCardSha,
                        prevForce: forceVersionedMirror,
                    });
                    if (mirrorCheck.complete && (!effectiveForceVersioned || mirrorCheck.mode === 'chunked')) {
                        settings.lastCloudSha[origFilePath] = localCardSha;
                        settings.lastCloudSha[mirrorPath0] = localCardSha;
                        setDetail('skipped', skipWorldAction, skipWorldReason);
                        saveSettingsDebounced();
                        return true;
                    }
                    // 权威卡体完好，仅主卡兼容镜像缺失/滞后/需版本化保护：单修镜像（零 cards.json rev 推进、零 cards/<id> 写入）
                    const verifyStillPrimarySameVer = async () => {
                        await verifyStillSameCard('CARD_MIRROR_SUPERSEDED');
                    };
                    await __cardPutSmart(base, cardB64, {
                        expectedSnapshot: freshMirrorSnap0,
                        forceVersioned: effectiveForceVersioned,
                        verifyBeforeCommit: verifyStillPrimarySameVer,
                    });
                    const postMirOnly = await __csPostWriteVerifyAndRepairMirror(charName, origEntrySnapshot.id, origEntrySnapshot);
                    if (!postMirOnly || !postMirOnly.confirmed) {
                        const vErr0 = new SyncError(
                            `角色卡「${charName}」兼容镜像补齐后复核未确认：${String((postMirOnly && postMirOnly.error && postMirOnly.error.message) || (postMirOnly && postMirOnly.outcome) || 'unknown')}`,
                            { category: 'network', code: 'MIRROR_POST_VERIFY_FAILED', path: mirrorPath0 },
                        );
                        throw vErr0;
                    }
                    settings.lastCloudSha[origFilePath] = localCardSha;
                    if (postMirOnly.outcome === 'still_winner') settings.lastCloudSha[mirrorPath0] = localCardSha;
                    setDetail('mirror_repaired', skipWorldAction, skipWorldReason);
                    saveSettingsDebounced();
                    return true;
                }
            }
        }

        // 未走快跳路径进入按代发布：用新鲜目录刷新镜像快照并单调合并防 ABA 保护（严禁陈旧缓存解除版本化保护）
        if (primary && origEntrySnapshot) {
            const freshBaseEntries = await Gitee.listEntries(base, { fresh: true });
            const freshMirSingle = (Array.isArray(freshBaseEntries) ? freshBaseEntries : []).find((e) => e && e.type === 'file' && e.name === 'character.png');
            const freshMirMan = (Array.isArray(freshBaseEntries) ? freshBaseEntries : []).find((e) => e && e.type === 'file' && e.name === 'character.png.manifest.json');
            origMirrorSnap = {
                singleSha: (freshMirSingle && freshMirSingle.sha) || null,
                manifestSha: (freshMirMan && freshMirMan.sha) || null,
            };
            mirrorWasLagging = Boolean(
                mirrorWasLagging
                || (
                    origEntrySnapshot.ver && origEntrySnapshot.sha
                    && !origMirrorSnap.manifestSha && origMirrorSnap.singleSha
                    && /^[0-9a-f]{40}$/i.test(String(origMirrorSnap.singleSha))
                    && String(origMirrorSnap.singleSha).toLowerCase() !== String(origEntrySnapshot.sha).toLowerCase()
                )
            );
            forceVersionedMirror = __computeForceVersionedMirror({
                primary: true,
                idx,
                entry: origEntrySnapshot,
                mirrorSnap: origMirrorSnap,
                localCardSha,
                prevForce: forceVersionedMirror,
            });
        }

        const newVer = `cv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const newRelFile = `cards/${entry.id}.${newVer}.png`;
        const newFilePath = `${base}/${newRelFile}`;
        let bodyExpectedMode = multiStoreAsSingle ? 'single' : 'chunked';
        let bodyPartPrefix = '';
        let bodyPartChunks = 0;
        let bodyPartShas = null;
        let bodyManifestSha = '';
        let bodyManifestCommitId = '';
        let bodyManifestDeleteAttempted = false;
        let bodyManifestDeleted = false;

        try {
            const bodyPutRes = await __cardPutSmart(newFilePath, cardB64, {
                expectedSnapshot: { singleSha: null, manifestSha: null },
                deferOldCleanup: true,
                onBeforePartsUpload: async (pinInfo) => {
                    bodyExpectedMode = 'chunked';
                    if (pinInfo && pinInfo.partPrefix) bodyPartPrefix = String(pinInfo.partPrefix);
                    if (pinInfo && pinInfo.chunks) bodyPartChunks = Number(pinInfo.chunks) || 0;
                    if (pinInfo && pinInfo.partShas && typeof pinInfo.partShas === 'object') bodyPartShas = { ...pinInfo.partShas };
                },
                onBeforeManifestCommit: async (pinInfo) => {
                    bodyExpectedMode = 'chunked';
                    if (pinInfo && pinInfo.partPrefix) bodyPartPrefix = String(pinInfo.partPrefix);
                    if (pinInfo && pinInfo.chunks) bodyPartChunks = Number(pinInfo.chunks) || 0;
                    if (pinInfo && pinInfo.partShas && typeof pinInfo.partShas === 'object') bodyPartShas = { ...pinInfo.partShas };
                },
            });
            if (bodyPutRes && bodyPutRes.mode) bodyExpectedMode = bodyPutRes.mode;
            if (bodyPutRes && bodyPutRes.partPrefix) bodyPartPrefix = String(bodyPutRes.partPrefix);
            if (bodyPutRes && bodyPutRes.chunks) bodyPartChunks = Number(bodyPutRes.chunks) || 0;
            if (bodyPutRes && bodyPutRes.partShas && typeof bodyPutRes.partShas === 'object') bodyPartShas = { ...bodyPutRes.partShas };
            if (bodyPutRes && bodyPutRes.manifestSha) bodyManifestSha = String(bodyPutRes.manifestSha);
            if (bodyPutRes && bodyPutRes.manifestCommitId) bodyManifestCommitId = String(bodyPutRes.manifestCommitId);
        } catch (bodyErr) {
            // 独占新代正文写入遇非 409 异常（如 503 丢回执 lost / lostLarge）：
            // 若回读证实该独占对象已以 localCardSha 完整落盘且 cards.json 仍停在 origEntrySnapshot，无缝续行发布；
            // 若回读失败（readFail / readFailLarge）或未落盘：此时尚未动 cards.json，云端权威与镜像天然完整停在上一代！
            if (__isCardConflictErr(bodyErr)) throw bodyErr;
            let bodyAlreadyApplied = false;
            let liveBodySha = '';
            try {
                liveBodySha = await __readCardAuthoritySha(newFilePath);
                if (liveBodySha === localCardSha) {
                    if (!origEntrySnapshot) {
                        bodyAlreadyApplied = true;
                    } else {
                        const idxNow = await __cardsLoad(charName, true, { strict: true });
                        const curNow = idxNow && Array.isArray(idxNow.cards)
                            ? idxNow.cards.find((c) => c && c.id === origEntrySnapshot.id)
                            : null;
                        if (curNow && __isSameCardVersion(curNow, origEntrySnapshot)) bodyAlreadyApplied = true;
                    }
                }
            } catch {
                bodyAlreadyApplied = false;
            }
            if (!bodyAlreadyApplied) {
                if (__isCardConflictErr(bodyErr)) {
                    throw bodyErr;
                }
                const orphanKey = `${charName}#${entry.id}#orphan#${newVer}`;
                let orphanPrefix = bodyPartPrefix;
                const orphanRec = {
                    stage: 'cleanup_staged',
                    backendSig: __csCardBackendSig(),
                    charName,
                    cardId: entry.id,
                    ver: newVer,
                    file: newRelFile,
                    sha: localCardSha,
                    expectedMode: bodyExpectedMode,
                    partPrefix: orphanPrefix,
                    partChunks: bodyPartChunks,
                    partShas: bodyPartShas,
                    manifestSha: bodyManifestSha,
                    manifestCommitId: bodyManifestCommitId,
                    manifestDeleteAttempted: false,
                    manifestDeleted: false,
                    prevFile: origRelFile,
                    prevVer: (origEntrySnapshot && origEntrySnapshot.ver) || '',
                    prevSingleSha: null,
                    prevManifestSha: null,
                    isPrimary: primary,
                    forceVersioned: false,
                };
                const cleanedOk = await __cleanupUnreferencedStagedVersion(newFilePath, {
                    expectedSha: localCardSha,
                    expectedMode: bodyExpectedMode,
                    partPrefix: orphanPrefix,
                    partChunks: orphanRec.partChunks,
                    partShas: orphanRec.partShas,
                    expectedManifestSha: orphanRec.manifestSha,
                    expectedManifestCommitId: orphanRec.manifestCommitId,
                    manifestDeleteAttempted: orphanRec.manifestDeleteAttempted,
                    manifestDeleted: orphanRec.manifestDeleted,
                    onBeforeManifestDelete: async (parsedMan, curMan) => {
                        const pfx = String((parsedMan && parsedMan.partPrefix) || orphanPrefix || '').trim();
                        if (!pfx) return;
                        orphanPrefix = pfx;
                        orphanRec.partPrefix = pfx;
                        orphanRec.partChunks = Number((parsedMan && parsedMan.chunks) || orphanRec.partChunks || 0) || 0;
                        orphanRec.manifestSha = String((curMan && curMan.sha) || orphanRec.manifestSha || '');
                        orphanRec.manifestCommitId = String((curMan && curMan.lastCommitId) || orphanRec.manifestCommitId || '');
                        orphanRec.manifestDeleteAttempted = true;
                        await __csSetCardPendingOp(orphanKey, { ...orphanRec }, {
                            strict: true, label: '删除未提交分块清单前持久化唯一前缀与清单版本以支持断网续清',
                        });
                    },
                    onAfterManifestDelete: async () => {
                        orphanRec.manifestDeleteAttempted = true;
                        orphanRec.manifestDeleted = true;
                        await __csSetCardPendingOp(orphanKey, { ...orphanRec, manifestDeleteAttempted: true, manifestDeleted: true }, {
                            strict: false, label: '标记未提交分块清单已删除',
                        });
                    },
                });
                if (cleanedOk) {
                    await __csClearCardPendingOp(orphanKey, newVer);
                } else {
                    await __csSetCardPendingOp(orphanKey, { ...orphanRec, partPrefix: orphanPrefix }, {
                        strict: false, label: '记录未提交暂存卡清理待办',
                    }).catch(() => {});
                }
                throw bodyErr;
            }
        }

        entry.file = newRelFile;
        entry.sha = localCardSha;
        entry.updated = new Date().toISOString();
        entry.ver = newVer;
        delete entry.legacy;
        delete entry.deleting;
        const nextRetired = prevRetiredBareShas.slice();
        if (activeDeleteLease && origEntrySnapshot && origEntrySnapshot.sha && !nextRetired.includes(origEntrySnapshot.sha)) {
            nextRetired.push(origEntrySnapshot.sha);
        }
        if (nextRetired.length) entry.retiredBareShas = nextRetired.slice(-8);
        // 卡级不可变版本世界书：与 cards/<id>.<newVer>.png 同构，每次发布以 createOnly 写入独立路径 cards/<id>.<newVer>.world.json；
        // 同步基线按稳定的逻辑身份 (backendSig, charName, cardId, worldName) 存储在 settings.lastCardWorldSha（兼容旧 lastCloudSha），
        // 严格隔离「仅观察到的远端版本」与「本机确实同步过的确认基线」：skipCloudEdited 时绝不把远端 SHA 写入 lastCloudSha 或 lastCardWorldSha！
        let newWorldRel = '';
        let newWorldPath = '';
        let newWorldSha = '';
        let worldBaselineConfirmed = false;
        let legacyMigratedWorldSha = '';
        let pubWorldAction = 'none';
        let pubWorldReason = '';
        const prevWorldRel = String((origEntrySnapshot && origEntrySnapshot.world) || '');
        let prevWorldSnap = null;
        if (worldName) {
            const wRead = await __csReadHostWorld(worldName, { syncCache: true });
            if (wRead.status !== 'ok') {
                if (wRead.status === 'missing' && __hasEmbeddedCharacterBook(charName, avatar)) {
                    console.log(`[chat-sync] 世界书「${worldName}」已内嵌在角色卡中，随卡同步（不单独上传 world.json）`);
                    pubWorldAction = 'embedded_in_card';
                    pubWorldReason = '';
                } else {
                    const wSkipMsg = wRead.status === 'missing'
                        ? `世界书「${worldName}」在本机不存在，已跳过上传并保留云端现有版本与原有同步记录`
                        : `无法确认本机世界书「${worldName}」状态（${wRead.reason}），已跳过上传并保留云端现有版本与原有同步记录`;
                    console.warn('[chat-sync] ' + wSkipMsg);
                    if (!quiet) { try { toastr.warning(`⚠️ ${wSkipMsg}`); } catch { } }
                    pubWorldAction = wRead.status === 'missing' ? 'missing_local' : 'read_error';
                    pubWorldReason = wRead.reason || '';
                }
            } else {
                const wc = wRead.text;
                let worldToWrite = String(wc);
                let worldDecision = 'upload';
                if (prevWorldRel) {
                    const prevWp = `${base}/${prevWorldRel}`;
                    const wCloud = await Gitee.getText(prevWp);
                    if (wCloud) {
                        prevWorldSnap = { sha: wCloud.sha || '', lastCommitId: wCloud.lastCommitId || '' };
                        const hadLogical = __csHasLogicalWorldBaseline(charName, entry.id, worldName);
                        const rememberSha = __csGetWorldBaselineSha(charName, entry.id, worldName, prevWp, primary);
                        if (!hadLogical && rememberSha) legacyMigratedWorldSha = rememberSha;
                        const dec = decideWorldUpload(wc, wCloud, rememberSha);
                        worldDecision = dec.action;
                        // 若整包导入曾因共享世界书内容冲突保留了本机未改动的原书，未编辑直接回传时绝不可覆盖云端版本！
                        if (worldDecision === 'upload') {
                            const heldSha = __csGetWorldConflictHold(charName, entry.id, worldName);
                            if (heldSha) {
                                const localWSha = await gitBlobSha(new TextEncoder().encode(String(wc)));
                                if (heldSha === '__conflict_hold__' || localWSha === heldSha) {
                                    worldDecision = 'skipCloudEdited';
                                }
                            }
                        }
                        if (worldDecision === 'skipCloudEdited' && wCloud.content) {
                            worldToWrite = String(wCloud.content);
                            console.warn(`[chat-sync] 世界书「${worldName}」云端在上次同步后已被另一端修改, 保留云端更新版并隔离至新代对象`);
                        }
                    }
                }
                pubWorldAction = worldDecision === 'skipCloudEdited' ? 'conflict_skipped' : (worldDecision === 'skip' ? 'unchanged' : 'uploaded');
                worldBaselineConfirmed = (worldDecision !== 'skipCloudEdited');
                newWorldRel = `cards/${entry.id}.${newVer}.world.json`;
                newWorldPath = `${base}/${newWorldRel}`;
                try {
                    newWorldSha = await Gitee.putText(newWorldPath, worldToWrite, undefined, `sync world ${worldName}`, {
                        requireConditional: true,
                        createOnly: true,
                    });
                } catch (wPutErr) {
                    let worldAlreadyApplied = false;
                    if (!__isCardConflictErr(wPutErr)) {
                        try {
                            const gotW = await Gitee.getText(newWorldPath);
                            if (gotW && String(gotW.content) === worldToWrite) {
                                newWorldSha = gotW.sha || '';
                                worldAlreadyApplied = true;
                            }
                        } catch { worldAlreadyApplied = false; }
                    }
                    if (!worldAlreadyApplied) {
                        await __cleanupUnreferencedWorldFile(charName, newWorldRel);
                        const wOrphanKey = `${charName}#${entry.id}#orphan#${newVer}`;
                        let wOrphanPrefix = bodyPartPrefix;
                        const wOrphanRec = {
                            stage: 'cleanup_staged',
                            backendSig: __csCardBackendSig(),
                            charName,
                            cardId: entry.id,
                            ver: newVer,
                            file: newRelFile,
                            sha: localCardSha,
                            expectedMode: bodyExpectedMode,
                            partPrefix: wOrphanPrefix,
                            partChunks: bodyPartChunks,
                            partShas: bodyPartShas,
                            manifestSha: bodyManifestSha,
                            manifestCommitId: bodyManifestCommitId,
                            manifestDeleteAttempted: false,
                            manifestDeleted: false,
                            prevFile: origRelFile,
                            prevVer: (origEntrySnapshot && origEntrySnapshot.ver) || '',
                            prevSingleSha: null,
                            prevManifestSha: null,
                            isPrimary: primary,
                            forceVersioned: false,
                        };
                        const wCleanedOk = await __cleanupUnreferencedStagedVersion(newFilePath, {
                            expectedSha: localCardSha,
                            expectedMode: bodyExpectedMode,
                            partPrefix: wOrphanPrefix,
                            partChunks: wOrphanRec.partChunks,
                            partShas: wOrphanRec.partShas,
                            expectedManifestSha: wOrphanRec.manifestSha,
                            expectedManifestCommitId: wOrphanRec.manifestCommitId,
                            manifestDeleteAttempted: wOrphanRec.manifestDeleteAttempted,
                            manifestDeleted: wOrphanRec.manifestDeleted,
                            onBeforeManifestDelete: async (parsedMan, curMan) => {
                                const pfx = String((parsedMan && parsedMan.partPrefix) || wOrphanPrefix || '').trim();
                                if (!pfx) return;
                                wOrphanPrefix = pfx;
                                wOrphanRec.partPrefix = pfx;
                                wOrphanRec.partChunks = Number((parsedMan && parsedMan.chunks) || wOrphanRec.partChunks || 0) || 0;
                                wOrphanRec.manifestSha = String((curMan && curMan.sha) || wOrphanRec.manifestSha || '');
                                wOrphanRec.manifestCommitId = String((curMan && curMan.lastCommitId) || wOrphanRec.manifestCommitId || '');
                                wOrphanRec.manifestDeleteAttempted = true;
                                await __csSetCardPendingOp(wOrphanKey, { ...wOrphanRec }, {
                                    strict: true, label: '删除世界书失败暂存分块清单前持久化唯一前缀与清单版本',
                                });
                            },
                            onAfterManifestDelete: async () => {
                                wOrphanRec.manifestDeleteAttempted = true;
                                wOrphanRec.manifestDeleted = true;
                                await __csSetCardPendingOp(wOrphanKey, { ...wOrphanRec, manifestDeleteAttempted: true, manifestDeleted: true }, {
                                    strict: false, label: '标记世界书失败暂存清单已删除',
                                });
                            },
                        });
                        if (wCleanedOk) await __csClearCardPendingOp(wOrphanKey, newVer);
                        else await __csSetCardPendingOp(wOrphanKey, { ...wOrphanRec, partPrefix: wOrphanPrefix }, { strict: false, label: '记录世界书失败暂存卡清理待办' }).catch(() => {});
                        throw wPutErr;
                    }
                }
                entry.world = newWorldRel;
                entry.worldName = worldName;
            }
        }

        const finalEntry = { ...entry };
        const wantPrimary = primary ? finalEntry.id : '';
        const origCreateFenceEpoch = Number((idx && idx.createFenceEpoch) || 0);
        // 按操作唯一键 `${charName}#${cardId}#${ver}` 独立持久化：严禁同卡第二次上传覆盖第一次待恢复记录！
        const taskKey = `${charName}#${finalEntry.id}#${finalEntry.ver}`;
        const basePendingRec = {
            stage: 'index_committing',
            backendSig: __csCardBackendSig(),
            charName,
            cardId: finalEntry.id,
            avatarStem: stem,
            ver: finalEntry.ver,
            file: finalEntry.file,
            worldFile: newWorldRel,
            sha: localCardSha,
            expectedMode: bodyExpectedMode,
            partPrefix: bodyPartPrefix,
            partChunks: bodyPartChunks,
            partShas: bodyPartShas,
            manifestSha: bodyManifestSha,
            manifestCommitId: bodyManifestCommitId,
            manifestDeleteAttempted: bodyManifestDeleteAttempted,
            manifestDeleted: bodyManifestDeleted,
            hadOrigin: Boolean(origEntrySnapshot),
            prevFile: origRelFile,
            prevSha: (origEntrySnapshot && origEntrySnapshot.sha) || '',
            prevUpdated: (origEntrySnapshot && origEntrySnapshot.updated) || '',
            prevWorld: (origEntrySnapshot && origEntrySnapshot.world) || '',
            prevWorldFile: prevWorldRel,
            prevWorldSha: (prevWorldSnap && prevWorldSnap.sha) || '',
            prevWorldCommitId: (prevWorldSnap && prevWorldSnap.lastCommitId) || '',
            prevVer: (origEntrySnapshot && origEntrySnapshot.ver) || '',
            prevDeleting: (origEntrySnapshot && origEntrySnapshot.deleting) || '',
            prevFenceEpoch: Number((origEntrySnapshot && origEntrySnapshot.fenceEpoch) || 0),
            prevCreateFenceEpoch: origCreateFenceEpoch,
            allowedPredecessorVers: [...reusedFromPendingVers],
            prevSingleSha: origBodySnap.singleSha,
            prevManifestSha: origBodySnap.manifestSha,
            isPrimary: primary,
            forceVersioned: forceVersionedMirror,
        };

        const persistStagedBodyPrefixBeforeDelete = async (parsedMan, curMan) => {
            const pfx = String((parsedMan && parsedMan.partPrefix) || bodyPartPrefix || '').trim();
            if (!pfx) return;
            bodyPartPrefix = pfx;
            bodyPartChunks = Number((parsedMan && parsedMan.chunks) || bodyPartChunks || 0) || 0;
            bodyManifestSha = String((curMan && curMan.sha) || bodyManifestSha || '');
            bodyManifestCommitId = String((curMan && curMan.lastCommitId) || bodyManifestCommitId || '');
            bodyManifestDeleteAttempted = true;
            basePendingRec.partPrefix = pfx;
            basePendingRec.partChunks = bodyPartChunks;
            basePendingRec.manifestSha = bodyManifestSha;
            basePendingRec.manifestCommitId = bodyManifestCommitId;
            basePendingRec.manifestDeleteAttempted = true;
            await __csSetCardPendingOp(taskKey, { ...basePendingRec, stage: 'cleanup_staged' }, {
                strict: true, label: '删除已作废分块清单前持久化唯一前缀与清单版本以支持断网续清',
            });
        };
        const markStagedBodyManifestDeleted = async () => {
            bodyManifestDeleteAttempted = true;
            bodyManifestDeleted = true;
            basePendingRec.manifestDeleteAttempted = true;
            basePendingRec.manifestDeleted = true;
            await __csSetCardPendingOp(taskKey, { ...basePendingRec, stage: 'cleanup_staged', manifestDeleteAttempted: true, manifestDeleted: true }, {
                strict: false, label: '标记已作废分块清单已删除',
            });
        };

        // 发 cards.json CAS 之前再次确认旧权威与主卡镜像未被并发替换为未来未知版本（v > 2）；若发现则安全清理未引用暂存件并零索引变更中止！
        try {
            await assertMultiTargetsSupportedFormat();
        } catch (vFutureErr) {
            if (newWorldRel) await __cleanupUnreferencedWorldFile(charName, newWorldRel);
            const cOkV = await __cleanupUnreferencedStagedVersion(newFilePath, {
                expectedSha: localCardSha,
                expectedMode: bodyExpectedMode,
                partPrefix: bodyPartPrefix,
                partChunks: bodyPartChunks,
                partShas: bodyPartShas,
                expectedManifestSha: bodyManifestSha,
                expectedManifestCommitId: bodyManifestCommitId,
                manifestDeleteAttempted: bodyManifestDeleteAttempted,
                manifestDeleted: bodyManifestDeleted,
                onBeforeManifestDelete: persistStagedBodyPrefixBeforeDelete,
                onAfterManifestDelete: markStagedBodyManifestDeleted,
            });
            if (cOkV) await __csClearCardPendingOp(taskKey, finalEntry.ver);
            throw vFutureErr;
        }

        // 发 cards.json CAS 之前必须先可靠落盘待办并回读核实；保存失败则清理未引用暂存对象并零索引变更中止（绝不影响同卡其它操作待办）！
        try {
            await __csSetCardPendingOp(taskKey, basePendingRec, { strict: true, label: '保存角色卡发布恢复记录' });
        } catch (persistErr) {
            if (newWorldRel) await __cleanupUnreferencedWorldFile(charName, newWorldRel);
            await __cleanupUnreferencedStagedVersion(newFilePath, {
                expectedSha: localCardSha,
                expectedMode: bodyExpectedMode,
                partPrefix: bodyPartPrefix,
                partChunks: bodyPartChunks,
                partShas: bodyPartShas,
                expectedManifestSha: bodyManifestSha,
                expectedManifestCommitId: bodyManifestCommitId,
                manifestDeleteAttempted: bodyManifestDeleteAttempted,
                manifestDeleted: bodyManifestDeleted,
            });
            throw persistErr;
        }

        // 权威发布点（唯一指针切换）：与异常收尾、作废栅栏、恢复回收共用唯一纯函数 __csEvalCardTaskEligibility(merged, basePendingRec)：
        // - 'eligible_update'   ：原卡完整快照与 fenceEpoch 均未变 → 就地推进至新代；
        // - 'eligible_create'   ：无同 cardId 条目且 createFenceEpoch 未变 → 新增条目；
        // - 'eligible_takeover' ：云端刚落地的正是本同头像重试允许接替的未决前驱（allowedPredecessorVers）且未作废 → 就地接替；
        // - 'winner'            ：极罕见重试时发现本代已落地 → 幂等收口；
        // - 'dead'              ：跨作废代数或已被他端取代 → 永久 409 止步（CARD_OP_FENCED / CONFLICT）！
        let publishedIdx = null;
        let alreadyWinnerIdx = null;
        let supersededPendingCreateEntry = null;
        try {
            publishedIdx = await __mutateCardsIndex(charName, (fresh) => {
                const merged = fresh || { v: 1, primary: '', cards: [], chatOwners: {} };
                const pos = merged.cards.findIndex((c) => c && c.id === finalEntry.id);
                const elig = __csEvalCardTaskEligibility(merged, basePendingRec);
                if (elig === 'winner') {
                    alreadyWinnerIdx = merged;
                    return null;
                }
                if (elig === 'eligible_update') {
                    const keepEpoch = Number(merged.cards[pos].fenceEpoch) || 0;
                    const nextEntry = { ...merged.cards[pos], ...finalEntry };
                    if (keepEpoch > 0) nextEntry.fenceEpoch = keepEpoch;
                    else delete nextEntry.fenceEpoch;
                    delete nextEntry.deleting;
                    merged.cards[pos] = nextEntry;
                } else if (elig === 'eligible_create') {
                    supersededPendingCreateEntry = null;
                    const freshEntry = { ...finalEntry };
                    delete freshEntry.fenceEpoch;
                    merged.cards.push(freshEntry);
                } else if (elig === 'eligible_takeover') {
                    const existingCur = merged.cards[pos];
                    supersededPendingCreateEntry = { file: existingCur.file || '', ver: existingCur.ver || '' };
                    const keepEpoch = Number(existingCur.fenceEpoch) || 0;
                    const nextEntry = { ...existingCur, ...finalEntry };
                    if (keepEpoch > 0) nextEntry.fenceEpoch = keepEpoch;
                    else delete nextEntry.fenceEpoch;
                    delete nextEntry.deleting;
                    merged.cards[pos] = nextEntry;
                } else {
                    const cur = pos >= 0 ? merged.cards[pos] : null;
                    const isFenced = basePendingRec.hadOrigin
                        ? Boolean(cur && (Number(cur.fenceEpoch) || 0) !== (Number(basePendingRec.prevFenceEpoch) || 0))
                        : Boolean(
                            (Number(merged.createFenceEpoch) || 0) !== (Number(basePendingRec.prevCreateFenceEpoch) || 0)
                            || (cur && cur.ver && basePendingRec.allowedPredecessorVers.includes(String(cur.ver)) && (Number(cur.fenceEpoch) || 0) > 0)
                        );
                    if (isFenced) {
                        throw new SyncError(`角色卡「${charName}」(${finalEntry.id}) 本次发布已被恢复流程作废（跨作废代数），已永久停止重提`, {
                            category: 'conflict', code: 'CARD_OP_FENCED', status: 409, path: `sync/${charName}/cards.json`,
                        });
                    }
                    throw new SyncError(
                        basePendingRec.hadOrigin
                            ? `角色卡「${charName}」(${finalEntry.id}) 在上传期间已被另一端更新或删除，已取消覆盖`
                            : `角色卡「${charName}」(${finalEntry.id}) 已由更新的新建请求完成登记，已停止旧新建重提`,
                        {
                            category: 'conflict',
                            code: basePendingRec.hadOrigin ? 'CARD_UPDATE_CONFLICT' : 'CARD_CREATE_CONFLICT',
                            status: 409,
                            path: `sync/${charName}/cards.json`,
                        },
                    );
                }
                if (!merged.primary) merged.primary = wantPrimary || finalEntry.id;
                if (activeDeleteLease || mirrorWasLagging) {
                    merged.mirrorEpoch = (Number(merged.mirrorEpoch) || 0) + 1;
                }
                for (const c of merged.cards) c.mirror = (c.id === merged.primary);
                return merged;
            });
            if (!publishedIdx && alreadyWinnerIdx) publishedIdx = alreadyWinnerIdx;
        } catch (pubErr) {
            let recoveredAppliedIdx = null;
            let confirmedDead = false;
            try {
                const idxAfterErr = await __cardsLoad(charName, true, { strict: true });
                const eligAfter = __csEvalCardTaskEligibility(idxAfterErr, basePendingRec);
                if (eligAfter === 'winner') {
                    recoveredAppliedIdx = idxAfterErr;
                } else if ((pubErr && pubErr.code === 'CARD_OP_FENCED') || eligAfter === 'dead') {
                    // 仅当统一资格判定证实已永久失效（'dead' / CARD_OP_FENCED）才允许回收正文；
                    // 若仍为 eligible_update / eligible_create / eligible_takeover（含允许接替的前驱刚落地），严禁误删在途正文！
                    confirmedDead = true;
                }
            } catch {
                confirmedDead = false;
            }
            if (recoveredAppliedIdx) {
                publishedIdx = recoveredAppliedIdx;
            } else if (confirmedDead) {
                const cleanedOk = await __cleanupUnreferencedStagedVersion(newFilePath, {
                    expectedSha: localCardSha,
                    expectedMode: bodyExpectedMode,
                    partPrefix: bodyPartPrefix,
                    partChunks: bodyPartChunks,
                    partShas: bodyPartShas,
                    expectedManifestSha: bodyManifestSha,
                    expectedManifestCommitId: bodyManifestCommitId,
                    manifestDeleteAttempted: bodyManifestDeleteAttempted,
                    manifestDeleted: bodyManifestDeleted,
                    onBeforeManifestDelete: persistStagedBodyPrefixBeforeDelete,
                    onAfterManifestDelete: markStagedBodyManifestDeleted,
                });
                const worldCleanedOk = newWorldRel ? await __cleanupUnreferencedWorldFile(charName, newWorldRel) : true;
                if (cleanedOk && worldCleanedOk) {
                    await __csClearCardPendingOp(taskKey, finalEntry.ver);
                }
                throw pubErr;
            } else {
                // 在途提交结果不明（可能延迟生效，如 delay/late/indexRead/double）：严禁提前删除 newFilePath 或清待办！
                try { toastr.warning(`⚠️ 角色卡「${charName}」索引提交结果待确认，恢复连接后将自动核实并续办（无需重新导出）`); } catch { }
                if (pubErr && typeof pubErr === 'object') pubErr.csPendingRecovery = true;
                throw pubErr;
            }
        }

        // 索引已权威发布：标记待办进入镜像收尾阶段（即便落盘失败，磁盘已有 index_committing 可同等恢复）
        await __csSetCardPendingOp(taskKey, {
            ...basePendingRec,
            stage: 'mirror_syncing',
            isPrimary: Boolean(publishedIdx && publishedIdx.primary === finalEntry.id),
        }, { strict: false, label: '更新角色卡镜像恢复记录' }).catch(() => {});

        // 安全回收已被取代的上一代文件与旧代世界书（严格按写前快照 SHA 与旧索引摘要校验且确认无人共享，绝不触及 newFilePath / newWorldPath 或他端新内容）
        if (origFilePath && origFilePath !== newFilePath) {
            try {
                await __cleanupSupersededCardFile(origFilePath, {
                    ...origBodySnap,
                    expectedSha: (origEntrySnapshot && origEntrySnapshot.sha) || '',
                });
            } catch { }
        }
        if (prevWorldRel && prevWorldRel !== finalEntry.world) {
            try { await __cleanupUnreferencedWorldFile(charName, prevWorldRel, (prevWorldSnap && prevWorldSnap.sha) || '', (prevWorldSnap && prevWorldSnap.lastCommitId) || ''); } catch { }
        }
        if (newWorldPath && newWorldSha) {
            // 严格区分已确认同步内容与仅观察到的远端新版：
            // - 仅当 worldBaselineConfirmed（upload / skip）时记录新路径与逻辑基线；
            // - skipCloudEdited 时严禁把远端新版 SHA 写进 lastCloudSha[newWorldPath] 或 lastCardWorldSha，
            //   同时将老设备确实确认过的旧基线（legacyMigratedWorldSha）迁入稳定逻辑键，杜绝二次上传把远端新版当本机已同步！
            if (worldBaselineConfirmed) {
                settings.lastCloudSha[newWorldPath] = newWorldSha;
                if (worldName) __csSetWorldBaselineSha(charName, finalEntry.id, worldName, newWorldSha);
            } else if (legacyMigratedWorldSha && worldName) {
                __csSetWorldBaselineSha(charName, finalEntry.id, worldName, legacyMigratedWorldSha);
            }
        }
        if (supersededPendingCreateEntry && supersededPendingCreateEntry.file && supersededPendingCreateEntry.file !== newRelFile) {
            try { await __cleanupUnreferencedStagedVersion(`${base}/${supersededPendingCreateEntry.file}`); } catch { }
        }
        settings.lastCloudSha[newFilePath] = localCardSha;

        // 仅在 CAS 确认本写方为赢家后才更新主卡兼容镜像：绑定写前快照 + 提交前核验赢家 + mirrorLost 准确成功 + mirrorReject 持久续办！
        // 收尾严格单键隔离：只清本任务 taskKey，并仅退休确凿因果前驱（origEntrySnapshot.ver 的 mirror_syncing），绝不触碰任何其它任务！
        if (publishedIdx && publishedIdx.primary === finalEntry.id) {
            const verifyMirrorWinner = async () => {
                const latestIdxBeforeMirror = await __cardsLoad(charName, true, { strict: true });
                const latestWinner = latestIdxBeforeMirror && Array.isArray(latestIdxBeforeMirror.cards)
                    ? latestIdxBeforeMirror.cards.find((c) => c && c.id === finalEntry.id)
                    : null;
                if (!latestIdxBeforeMirror || latestIdxBeforeMirror.primary !== finalEntry.id || !latestWinner || latestWinner.sha !== localCardSha || latestWinner.ver !== finalEntry.ver) {
                    throw new SyncError(`角色卡「${charName}」(${finalEntry.id}) 主卡已被更新版本接替，跳过旧镜像覆写`, {
                        category: 'conflict', code: 'CARD_MIRROR_SUPERSEDED', status: 409, path: `${base}/character.png`,
                    });
                }
            };
            const mirrorNeedsUpdate = Boolean(
                forceVersionedMirror
                || origMirrorSnap.manifestSha !== null
                || !origMirrorSnap.singleSha
                || origMirrorSnap.singleSha !== localCardSha
            );
            try {
                await verifyMirrorWinner();
                if (mirrorNeedsUpdate) {
                    await __cardPutSmart(base, cardB64, {
                        expectedSnapshot: origMirrorSnap,
                        verifyBeforeCommit: verifyMirrorWinner,
                        forceVersioned: forceVersionedMirror,
                    });
                }
                // 共用写后复核：确认仍为赢家或已按当前赢家自愈；复核 503 则保留待办交重载续修！
                const postMirRes = await __csPostWriteVerifyAndRepairMirror(charName, finalEntry.id, finalEntry);
                if (!postMirRes || !postMirRes.confirmed) {
                    const vErr = new SyncError(
                        `角色卡「${charName}」镜像写后复核未确认，已保留恢复任务：${String((postMirRes && postMirRes.error && postMirRes.error.message) || (postMirRes && postMirRes.outcome) || 'unknown')}`,
                        {
                            category: 'network',
                            code: 'MIRROR_POST_VERIFY_FAILED',
                            path: `${base}/character.png`,
                            ...(postMirRes && postMirRes.error ? { cause: postMirRes.error } : {}),
                        },
                    );
                    vErr.csPendingRecovery = true;
                    vErr.csCardPublished = true;
                    throw vErr;
                }
                if (postMirRes.outcome === 'still_winner') {
                    settings.lastCloudSha[`${base}/character.png`] = localCardSha;
                }
                await __csClearCardPendingOp(taskKey, finalEntry.ver);
                await __csRetireCausalPredecessorMirrorOp(charName, finalEntry.id, origEntrySnapshot && origEntrySnapshot.ver);
            } catch (mirErr) {
                let supersededByNewer = Boolean(mirErr && mirErr.code === 'CARD_MIRROR_SUPERSEDED');
                if (!supersededByNewer) {
                    try {
                        const latestIdx = await __cardsLoad(charName, true, { strict: true });
                        const latestEnt = latestIdx && Array.isArray(latestIdx.cards)
                            ? latestIdx.cards.find((c) => c && c.id === finalEntry.id)
                            : null;
                        if (!latestIdx || latestIdx.primary !== finalEntry.id || !latestEnt || latestEnt.ver !== finalEntry.ver) {
                            supersededByNewer = true;
                        }
                    } catch { supersededByNewer = false; }
                }
                if (supersededByNewer) {
                    const supPost = await __csPostWriteVerifyAndRepairMirror(charName, finalEntry.id, finalEntry);
                    if (supPost && supPost.confirmed) {
                        await __csClearCardPendingOp(taskKey, finalEntry.ver);
                        // CARD_FORMAT_CONFLICT 仅在本次 putBase64(mirror) 已成功之后、后发赢家将镜像升级为 v2 清单时触发：
                        // 本次发布与镜像写入均已完成，且已确认新赢家镜像完整，正常收口返回 true（不把后发升级误报成旧发布失败）！
                        if (mirErr && mirErr.code === 'CARD_FORMAT_CONFLICT') {
                            await __csRetireCausalPredecessorMirrorOp(charName, finalEntry.id, origEntrySnapshot && origEntrySnapshot.ver);
                            setDetail('uploaded', pubWorldAction, pubWorldReason);
                            saveSettingsDebounced();
                            return true;
                        }
                    }
                    throw mirErr;
                }
                if (!__isCardConflictErr(mirErr) && !(mirErr && mirErr.code === 'MIRROR_POST_VERIFY_FAILED') && !(mirErr && mirErr.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') && !(mirErr && mirErr.code === 'CARD_LEGACY_V1_MIGRATION_BLOCKED')) {
                    // mirrorLost 核验：若兼容镜像实际已写入且写后复核确认与当前权威一致，清待办并准确返回成功！
                    let mirrorActuallyDone = false;
                    try {
                        const liveMirSha = await __readCardAuthoritySha(`${base}/character.png`);
                        const hasMirMan = Boolean(await Gitee.getText(`${base}/character.png.manifest.json`));
                        if (liveMirSha === localCardSha && (!forceVersionedMirror || hasMirMan)) {
                            const lostPost = await __csPostWriteVerifyAndRepairMirror(charName, finalEntry.id, finalEntry);
                            if (lostPost && lostPost.confirmed) mirrorActuallyDone = true;
                        }
                    } catch { mirrorActuallyDone = false; }
                    if (mirrorActuallyDone) {
                        settings.lastCloudSha[`${base}/character.png`] = localCardSha;
                        await __csClearCardPendingOp(taskKey, finalEntry.ver);
                        await __csRetireCausalPredecessorMirrorOp(charName, finalEntry.id, origEntrySnapshot && origEntrySnapshot.ver);
                        setDetail('uploaded', pubWorldAction, pubWorldReason);
                        saveSettingsDebounced();
                        return true;
                    }
                }
                if (mirErr && mirErr.code === 'CARD_MANIFEST_UNSUPPORTED_VERSION') {
                    // 跨文件最后窗口遇到更新版本镜像：权威卡已发布，保留新版镜像绝不覆写也不盲回滚，保留待办供升级后恢复并如实提示
                    setDetail('published_mirror_unsupported', pubWorldAction, pubWorldReason);
                    if (detailOut) detailOut.mirrorError = 'CARD_MANIFEST_UNSUPPORTED_VERSION';
                    try { toastr.warning(`⚠️ 角色卡「${charName}」新版已发布到云端，但兼容镜像为更新版本格式，已保留新版镜像未覆盖；请升级插件后再同步`); } catch { }
                    mirErr.csPendingRecovery = true;
                    mirErr.csCardPublished = true;
                    throw mirErr;
                }
                if (mirErr && mirErr.code === 'CARD_LEGACY_V1_MIGRATION_BLOCKED') {
                    // 跨文件最后窗口（权威卡发布后）兼容镜像突变为旧版 v1 固定分块：
                    // 区分已发布与未发布，保留旧版兼容路径绝不覆写也不静默清待办，抛出可识别冲突！
                    setDetail('published_mirror_legacy_v1_blocked', pubWorldAction, pubWorldReason);
                    if (detailOut) detailOut.mirrorError = 'CARD_LEGACY_V1_MIGRATION_BLOCKED';
                    try { toastr.warning(`⚠️ 角色卡「${charName}」新版已发布到多卡索引，但旧兼容镜像为旧版固定分块格式且未覆盖；请待所有设备升级后再同步`); } catch { }
                    mirErr.csPendingRecovery = true;
                    mirErr.csCardPublished = true;
                    throw mirErr;
                }
                // mirrorReject：角色卡本体与权威索引已发布，兼容镜像未完成 ⇒ 保留本操作待办并明确提示，禁止伪装成功！
                try { toastr.warning(`⚠️ 角色卡「${charName}」已发布到云端，兼容镜像同步失败，恢复后将自动补齐（无需重新导出）`); } catch { }
                if (mirErr && typeof mirErr === 'object') {
                    mirErr.csPendingRecovery = true;
                    mirErr.csCardPublished = true;
                }
                throw mirErr;
            }
        } else {
            await __csClearCardPendingOp(taskKey, finalEntry.ver);
            await __csRetireCausalPredecessorMirrorOp(charName, finalEntry.id, origEntrySnapshot && origEntrySnapshot.ver);
        }
        setDetail('uploaded', pubWorldAction, pubWorldReason);
        saveSettingsDebounced();
        return true;
    }

    // 上传世界书（单卡模式）：采用与卡级模式完全一致的确认语义——
    // 使用本次 PUT 自身返回的确认摘要（绝不把随后 GET 到的他端并发新版 SHA 误记成本机基线！），skipCloudEdited 绝不覆盖基线。
    async function __uploadWorldFor(charName, worldName, wp, entry, opts = {}) {
        const quiet = Boolean(opts && opts.quiet);
        const wRead = await __csReadHostWorld(worldName, { syncCache: true });
        if (wRead.status !== 'ok') {
            if (wRead.status === 'missing' && __hasEmbeddedCharacterBook(charName, opts && opts.avatar)) {
                console.log(`[chat-sync] 世界书「${worldName}」已内嵌在角色卡中，随卡同步（不单独上传 world.json）`);
                return {
                    skipped: true,
                    action: 'embedded_in_card',
                    status: 'embedded',
                    reason: '',
                };
            }
            const wSkipMsg = wRead.status === 'missing'
                ? `世界书「${worldName}」在本机不存在，已跳过上传并保留云端现有版本与原有同步记录`
                : `无法确认本机世界书「${worldName}」状态（${wRead.reason}），已跳过上传并保留云端现有版本与原有同步记录`;
            console.warn('[chat-sync] ' + wSkipMsg);
            if (!quiet) { try { toastr.warning(`⚠️ ${wSkipMsg}`); } catch { } }
            return {
                skipped: true,
                action: wRead.status === 'missing' ? 'missing_local' : 'read_error',
                status: wRead.status,
                reason: wRead.reason || '',
            };
        }
        const wc = wRead.text;
        const cid = (entry && entry.id) || '__single__';
        const liveEntries = (opts && Array.isArray(opts.liveParentEntries) && wp === `sync/${charName}/world.json`)
            ? opts.liveParentEntries
            : null;
        let wCloud;
        if (liveEntries) {
            const wEnt = liveEntries.find((e) => e && e.type === 'file' && e.name === 'world.json') || null;
            if (wEnt && /^[0-9a-f]{40}$/i.test(String(wEnt.sha || ''))) {
                const localWSha0 = (await gitBlobSha(new TextEncoder().encode(String(wc)))).toLowerCase();
                if (String(wEnt.sha).toLowerCase() === localWSha0) {
                    console.log(`[chat-sync] 世界书「${worldName}」实时摘要一致, 跳过下载与上传`);
                    settings.lastCloudSha[wp] = wEnt.sha;
                    __csSetWorldBaselineSha(charName, cid, worldName, wEnt.sha);
                    if (entry) { entry.world = wp.slice(`sync/${charName}/`.length); entry.worldName = worldName; }
                    return { action: 'unchanged' };
                }
                wCloud = await Gitee.getText(wp);
            } else if (!wEnt && Gitee.isGithub && Gitee.isGithub()) {
                wCloud = null;
            } else {
                wCloud = await Gitee.getText(wp, { allowTreeMiss: true });
            }
        } else {
            wCloud = await Gitee.getText(wp, { allowTreeMiss: true });
        }
        const hadLogical = __csHasLogicalWorldBaseline(charName, cid, worldName);
        const rememberSha = __csGetWorldBaselineSha(charName, cid, worldName, wp, true);
        let dec = decideWorldUpload(wc, wCloud, rememberSha);
        if (dec.action === 'upload' && wCloud) {
            const heldSha = __csGetWorldConflictHold(charName, cid, worldName);
            if (heldSha) {
                const localWSha = await gitBlobSha(new TextEncoder().encode(String(wc)));
                if (heldSha === '__conflict_hold__' || localWSha === heldSha) {
                    dec = { action: 'skipCloudEdited' };
                }
            }
        }
        if (dec.action === 'upload') {
            const writtenSha = await Gitee.putText(wp, wc, wCloud?.sha, `sync world ${worldName}`);
            const confirmedSha = (typeof writtenSha === 'string' && writtenSha)
                ? writtenSha
                : await gitBlobSha(new TextEncoder().encode(String(wc)));
            if (confirmedSha) {
                settings.lastCloudSha[wp] = confirmedSha;
                __csSetWorldBaselineSha(charName, cid, worldName, confirmedSha);
            }
            if (entry) { entry.world = wp.slice(`sync/${charName}/`.length); entry.worldName = worldName; }
            console.log(`[chat-sync] 世界书「${worldName}」已上传云端`);
            return { action: 'uploaded' };
        } else if (dec.action === 'skip') {
            console.log(`[chat-sync] 世界书「${worldName}」已与云端一致, 跳过`);
            settings.lastCloudSha[wp] = wCloud.sha;
            __csSetWorldBaselineSha(charName, cid, worldName, wCloud.sha);
            if (entry) { entry.world = wp.slice(`sync/${charName}/`.length); entry.worldName = worldName; }
            return { action: 'unchanged' };
        } else { // skipCloudEdited
            if (!hadLogical && rememberSha) {
                __csSetWorldBaselineSha(charName, cid, worldName, rememberSha);
            }
            console.warn(`[chat-sync] 世界书「${worldName}」云端在上次同步后已被修改, 跳过覆盖(保留云端更新版)`);
            return { action: 'conflict_skipped' };
        }
    }

    // 把云端的 character.png（老数据 / 旧版本产物）登记成一条卡记录，并补一份权威副本 cards/<id>.png（已抽离至 src/core/card-identity.js）

    // 取角色全部聊天列表（ST 官方接口；last_mes = 磁盘修改毫秒时间戳，用作增量粗筛）
    async function getCharChatFileNames(charName, avatarHint) {
        const avatar = getAvatarFor(charName, avatarHint);
        if (!avatar) return [];
        const r = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatar }),
        });
        if (!r.ok) throw new Error('获取聊天列表失败 HTTP ' + r.status);
        const chats = Object.values(await r.json());
        return (Array.isArray(chats) ? chats : [])
            .filter((x) => x && typeof x.file_name === 'string')
            .map((x) => ({ file_name: x.file_name, mtime: x.last_mes }));
    }


    // 单聊天「读+冲突决策+算好要写文本」→ 返回 job 或 null(跳过)。被 exportChats 阶段A 并行(或 __benchSerial 时串行)调用。
    // 只读不写; 跳过/新增只记 skipped 或返回 job 由阶段B串行写。
    async function readJobForPlan(plan, chatItems, charName, preDecisions, batchGuard, skipped, avatar = '') {
        const item = chatItems.find((x) => x.file_name === plan.localName);
        if (!item) return null;
        const p = plan.path;
        const cloudFileName = p.split('/').pop();
        // 同名多卡归属核验（写前先核实归属，归属他卡/查不清严禁读入覆盖！）
        try {
            const access = await __ensureChatAccessForCard(charName, cloudFileName, avatar, 'read');
            if (!access.allowed) {
                __chatReadIssue(plan.localName, access.message || '该云端聊天属于另一张同名角色卡，已跳过覆盖');
                return null;
            }
        } catch (accessErr) {
            __chatReadIssue(plan.localName, `核实同名卡归属失败（已跳过覆盖）：${(accessErr && accessErr.message) || accessErr}`);
            return null;
        }
        // ⚠️ 0.13.7 修：这里原来漏传 avatar（同名卡会去读第一张卡的聊天目录 → 服务端报 File not found/does not exist or is empty，
        //   读成空 → 把云端聊天覆盖成空白；用户实报"上传的聊天记录文件是空白的"就是这个）
        // 0.13.8：读取失败【单条不炸整批】——原来一抛异常 phase A 的 Promise.all 整批就挂，用户只看到一条蓝提示、查不出是哪几条
        let chatText = '';
        let chatInfo = { apiLines: -1, headerLike: false };   // ★0.13.46：服务端实际读到的行数（0=空文件/读不到；1=只有表头；>1=文件里还有别的行）
        try {
            chatInfo = await getChatContentInfo(item.file_name, charName, avatar);
            chatText = chatInfo.text;
        } catch (e) {
            __chatReadIssue(plan.localName, (e && e.message) || String(e));
            return null;
        }
        if (!chatText) { __chatReadIssue(plan.localName, '读取为空(服务端没返回内容)'); return null; }
        const cloud = await getCloudChat(p, { allowTreeMiss: true }).catch(error => { __chatReadIssue(plan.localName, error.message); return undefined; });
        if (cloud === undefined) return null;
        const preflight = preDecisions?.get(plan.localName);
        if (preflight?.localDigest && preflight.localDigest !== await localChatDigest(chatText)) {
            __chatReadIssue(plan.localName, '本机聊天在比对后有变化，已暂停这条上传，请重试');
            return null;
        }
        if (preDecisions && (!preflight || preflight.error || preflight.revision !== __csCloudChatRevision(cloud))) {
            __chatReadIssue(plan.localName, preflight?.error || '云端聊天在比对后有变化，请重试这条聊天');
            return null;
        }
        if (cloud) {
            const localMsgs = parseJsonlMessages(chatText);
            const cloudMsgs = parseJsonlMessages(cloud.content || '');
            // 空读保护（0.13.10 加强）：本地这条读出来 0 楼 → **一律不上传**。
            //   原来只在"云端已有内容"时拦 → 云端还没有这条时，会把"只有表头"的空壳写进云端（用户实报的一堆空白聊天文件）。
            // ★0.13.46（作者真机实报）：0 楼要分档 —— "只有表头/没有消息"的**真·空聊天**很常见（点开角色就可能留一条），
            //   不该进"读取异常清单"（原来那句"服务端可能按头像找不到这条聊天"是误导+吓人）；只有"本地体量大却 0 条"、
            //   "云端有内容本地 0 条"、读失败/读取为空 才是真异常 ⇒ 照旧进清单。保护行为（0 楼一律不上传）一字不动。
            //   分档判据用**服务端实际读到的行数**（apiLines/headerLike），不是重建文本的字面 —— 空文件与"只有表头"
            //   重建后都是 1 行（见 getChatContentInfo 注释）；带 BOM/CRLF 的原文经服务端解析后也归同一路
            //   （BOM 表头解析失败 ⇒ 服务端当空文件 ⇒ 落"读取为空"档，照样报）。
            if (!localMsgs.length) {
                const __cloudHas = cloudMsgs.length > 0;   // 与旧 cloudMsgs.length 判据逐字等价（length>0 ⇔ 真值）
                if (!__cloudHas && chatInfo.apiLines === 1 && chatInfo.headerLike) {   // 恰好一行、且那行是表头 ⇒ 真·空聊天：静默跳过
                    __issueCollector.addEmpty();   // 只进汇总一句"另跳过 N 条空聊天"，不进异常清单
                    console.warn('[chat-sync] 空聊天（本机就没有消息），已跳过上传:', plan.localName);
                    return null;
                }
                console.warn('[chat-sync] 本地读到 0 楼，已跳过上传:', plan.localName,
                    __cloudHas ? '（云端有内容，未覆盖）' : (chatInfo.apiLines > 1 ? '（本地文件有内容但解析出 0 条消息）' : '（读取为空）'));
                __chatReadIssue(plan.localName, __cloudHas
                    ? '本地读到 0 楼（云端有内容，已跳过、未覆盖）'
                    : (chatInfo.apiLines > 1
                        ? '本机这份读出来没有消息（文件里还有内容但都不是有效楼层，格式可能坏了）—— 已跳过、云端未改动'
                        : '读取为空（服务端没返回内容）—— 已跳过、云端未改动'));
                return null;
            }
            // 优先用锁外预扫的决策; 未预扫则用 batchGuard(批内不弹窗, 一律照 'overwrite' 覆盖) —— 并行阶段绝不现场弹多个窗
            const decision = preflight ? preflight.decision : await resolveUploadConflict(localMsgs, cloudMsgs, plan.localName, batchGuard);
            if (decision === 'skip' || String(decision).startsWith('skip_cloud') || decision === 'cancel') {
                if ((decision === 'skip' || String(decision).startsWith('skip_cloud')) && !plan.mapped) setLocalName(charName, p, plan.localName);
                if (decision === 'skip') __csMarkChatSynced(p);   // 这次核对=一致（identical）⇒ 记同步点（★0.13.47 统一走 __csMarkChatSynced）
                skipped.push(plan.localName);
                return null;
            }
            const headerObj = parseHeader(cloud.content);
            return { plan, p, text: buildCloudUploadText(localMsgs, cloudMsgs, headerObj, decision), cloudSha: cloud.sha, cloud, decision };
        }
        return { plan, p, text: chatText, cloudSha: undefined, cloud: null, decision: 'new' };
    }
    // 0.13.8：本轮上传中"聊天读成空/读失败"的清单（已抽离至 src/core/sync-engine.js createIssueCollector）
    function __chatReadIssue(chat, reason) { __issueCollector.add(chat, reason); }
    function __chatReadIssuesTake() { return __issueCollector.takeIssues(); }
    function __csEmptyChatTake() { return __issueCollector.takeEmpty(); }
    function __chatReadIssuesText(issues) { return __issueCollector.formatIssuesText(issues, PLUGIN_VERSION); }
    async function exportChats(charName, chatItems, preDecisions = null, avatar = '') {
        const target = Gitee.isBatchCommitEnabled?.(true) ? __csCardBackendSig() : null;
        const uploaded = [];
        const skipped = [];
        // ★0.13.46：本轮清单/计数在这里归零（上一轮若在写仓阶段抛错、没走到 pushCurrentCharacter 的 take，
        //   旧残留会混进下一轮的汇报里 —— 计数重置时机钉死在"每次上传开跑的那一行"）。
        __issueCollector.reset();
        // 并发写盘时绝不现场弹窗（避免多窗叠加）：无 preDecisions 的差异一律按「覆盖」处理。
        // 若需要用户选择，应由 lock 外 preResolveUploadConflicts 的「全部覆盖/全部合并」统一决定存进 preDecisions。
        const batchGuard = { applyAll: true, decision: 'overwrite' };
        // 1) 规划推送目标：已映射的本地聊天回写原云路径；新本地聊天建新云路径并绑映射
        const plans = planPushTargets(charName, chatItems.map((x) => x.file_name));
        let doneCount = 0;
        // ── 阶段A：并行「读+比对+算好要写的内容」(网络读全部并行, 快) ──
        //    只做只读操作(getChatContent/Gitee.getText)与决策, 绝不在并行阶段写 Gitee, 避免并发写400竞态。
        //    产出 jobs[]（保持 plan 顺序）供阶段B串行写。
        //    ⚠️ settings.__benchSerial=true 时降级为【纯串行】(读+写逐条顺序完成)——仅供并发基准对比用, 默认关。
        const benchSerial = Boolean(settings.__benchSerial);
        const jobs = benchSerial
            ? await (async () => {
                const out = [];
                for (const plan of plans) out.push(await readJobForPlan(plan, chatItems, charName, preDecisions, batchGuard, skipped, avatar));
                return out;
            })()
            : await Promise.all(plans.map(async (plan) => readJobForPlan(plan, chatItems, charName, preDecisions, batchGuard, skipped, avatar)));
        // ── 阶段B：写仓。git 三平台严格串行（单写不 400，逐字保留）；CF 自建后端按 csWriteConc() 受控并发 ──
        //    每个聊天先处理「另行保存」再覆盖主；并发只影响"谁先谁后"，每个 job 各写自己的云路径。
        const __writeJob = async (job) => {
            if (!job) return null;
            const { plan, p, text, cloudSha, cloud, decision } = job;
            const cloudFileName = p.split('/').pop();
            // 写正文前再次强制核实/CAS认领同名卡归属，避免并发争用写坏他卡聊天
            const access = await __ensureChatAccessForCard(charName, cloudFileName, avatar, 'write');
            if (!access.allowed) {
                throw new Error(access.message || '该云端聊天已归属另一张同名角色卡，已拒绝覆盖');
            }
            doneCount++;
            if (plans.length > 1) { setStatus(`正在同步角色「${charName}」聊天：${doneCount}/${plans.length}…`); showBusy(doneCount, plans.length, `上传 ${charName}`, plan.localName); }
            if (decision === 'save_elsewhere' && cloud) await saveCloudChatCopy(charName, p, cloud, avatar);
            settings.lastCloudSha[p] = (await putCloudChat(p, text, `sync chat ${plan.localName}`, cloud)) || settings.lastCloudSha[p];
            __csMarkChatSynced(p);
            if (!plan.mapped) setLocalName(charName, p, plan.localName); // 新聊天：绑定映射
            uploaded.push(plan.localName);
            return true;
        };
        const single = () => avatar && __cardsNamed(charName).length === 1 && __charByAvatar(avatar) === __cardsNamed(charName)[0];
        const ordinary = async subset => {
            const results = await csMapLimit(subset, csWriteConc(), __writeJob);
            for (const [i, result] of results.entries()) {
                if (result?.e) __chatReadIssue(subset[i].plan.localName, result.e.message);
            }
        };
        if (target && putNewChatGroup && jobs.length > 1 && jobs.every(j => j?.decision === 'new' && !j.plan.mapped)
            && new Set(jobs.map(j => j.p.toLowerCase())).size === jobs.length && single()) {
            for (let i = 0; i < jobs.length; i += 6) {
                const part = jobs.slice(i, i + 6);
                const check = () => {
                    if (target !== __csCardBackendSig() || !Gitee.isBatchCommitEnabled(true) || !single()
                        || part.some(j => syncMapFor(charName)[j.p] || cloudPathOfLocal(charName, j.plan.localName))) {
                        throw new Error('同步目标或聊天归属已变化，已暂停上传');
                    }
                };
                check();
                const shas = await putNewChatGroup(charName, part, check);
                check();
                if (!shas) { await ordinary(part); continue; }
                delete settings.lastCloudSha[`sync/${charName}/chat-list.json`];
                for (const [k, j] of part.entries()) {
                    settings.lastCloudSha[j.p] = shas[k];
                    setLocalName(charName, j.p, j.plan.localName);
                    __csMarkChatSynced(j.p);
                    uploaded.push(j.plan.localName);
                }
                doneCount += part.length;
                saveSettingsDebounced();
                showBusy(doneCount, plans.length, `上传 ${charName}`, part.at(-1).plan.localName);
            }
        } else await ordinary(jobs);
        const chatListPath = `sync/${charName}/chat-list.json`;
        let skipChatListMerge = false;
        if (
            uploaded.length === 0
            && plans.length > 0
            && plans.every((pl) => pl.mapped)
            && Gitee.isGithub && Gitee.isGithub()
            && typeof Gitee.ghTreeLookupFresh === 'function'
        ) {
            const rememberedListSha = String((settings.lastCloudSha && settings.lastCloudSha[chatListPath]) || '').toLowerCase();
            if (/^[0-9a-f]{40}$/.test(rememberedListSha)) {
                const listHit = Gitee.ghTreeLookupFresh(chatListPath);
                if (listHit && listHit.usable && listHit.exists && listHit.entry && String(listHit.entry.sha || '').toLowerCase() === rememberedListSha) {
                    skipChatListMerge = true;
                }
            }
        }
        if (!skipChatListMerge) {
            await mergeCloudChatList(charName, Object.keys(syncMapFor(charName)).map(p => p.split('/').pop()).filter(Boolean));
        }
        // 0.13.0 卡级归属：仅在本次确有新上传聊天时登记归属（无新上传时避免单卡角色多余读取 cards.json 404）
        if (uploaded.length) {
            try {
                const cid = avatar ? await __cardIdForAvatar(charName, avatar) : '';
                if (cid) {
                    for (const plan of plans) {
                        if (!uploaded.includes(plan.localName)) continue;
                        try { await __chatOwnerSet(charName, plan.path.split('/').pop(), cid); }
                        catch (oe) { console.warn('[chat-sync] 记录单条聊天归属冲突/失败(跳过)', plan.localName, oe); }
                    }
                }
            } catch (e) { console.warn('[chat-sync] 记录聊天归属失败(忽略)', e); }
        }
        saveSettingsDebounced();
        return { uploaded, skipped };
    }

    // 自动同步范围分流与状态机（已抽离至 src/core/sync-engine.js）
    async function pullAuto(token) {
        if (csReallyGenerating()) return false;
        if (token && token.isCancelled()) return false;
        const charName = currentCharName();
        if (!charName) return false;
        return await pullCurrentChat(token);
    }
    function csReallyGenerating() { return __syncEngine.isReallyGenerating(); }
    async function pushAuto(token) {
        if (!shouldAuto() || !currentCharName() || csReallyGenerating()) return false;
        if (token && token.isCancelled()) return false;
        return await pushCurrentChat(token);
    }
    function __csCurrentSyncTarget() { return __syncEngine.currentSyncTarget(); }
    function __csCancelPendingAuto(kind) { return __syncEngine.cancelPendingAuto(kind); }
    function __csQueueAuto(kind, option, delay, target) { return __syncEngine.queueAuto(kind, option, delay, target); }
    function __csNoticeChatChange() { return __syncEngine.noticeChatChange(); }

    // 同步当前角色：卡 + (世界书) + 全部聊天（增量）
    // 上传角色（按角色名，不依赖「当前打开的聊天/角色」，避免批量切换污染当前会话）
    // 成功返回 true；角色不存在/导出失败 → throw（上层据此计 fail，不再「假成功」）
    async function pushCurrentCharacter(charName, opts = {}) {
        const pushTarget = __csCardBackendSig();
        const checkPushTarget = () => {
            if (pushTarget !== __csCardBackendSig()) throw new Error('已切换仓库，已停止上传。请核对当前连接。');
        };
        const name = charName || currentCharName();
        if (!name) { toastr.warning('当前没有打开的单人角色聊天，或未指定要上传的角色'); throw new Error('未指定角色'); }
        // 0.13.0 卡级：给了 avatar 就按卡面精确定位——同名多卡时"按名取第一张"会传错卡
        const avatar = getAvatarFor(name, opts.avatar);
        if (!avatar) { const e = new Error('找不到本地角色「' + name + '」'); toastr.error(e.message); throw e; }
        const label = __cardsNamed(name).length > 1 ? `${name}（卡面 ${__stemOf(avatar)}）` : name;
        // 锁外预扫上传冲突（弹窗在拿锁前完成，避免弹窗持锁卡死其他同步）：传入空 Map 供收集
        const preDecisions = new Map();
        const chatItems0 = await getCharChatFileNames(name, avatar);
        await preResolveUploadConflicts(name, chatItems0, preDecisions, (opts && opts.presetDecision) || null, avatar);
        checkPushTarget();
        const __lockTok = __csTryBusy('op_1011');
        if (!__lockTok) { toastr.warning('已有同步在进行中，本次跳过，稍后再试'); return false; }
        try {
            // 世界书：按「这张卡」取绑定（同名多卡各绑不同世界书时，原来 find 名字会取到第一张的世界书）
            const cur = getContext().characters?.[getContext().characterId];
            const isCur = cur && __stemOf(cur.avatar) === __stemOf(avatar);
            const worldName = isCur ? (currentWorldName() || '') : (((__charByAvatar(avatar) || {}).data?.extensions?.world) || '');
            const batchQuiet = Boolean(opts && opts.batchQuiet);
            const expDetail = {};
            showBusy(0, 0, `上传角色「${label}」`);
            try {
                await exportCharacter(name, worldName, { avatar, quiet: batchQuiet, detailOut: expDetail });
            } catch (e) {
                if (e && e.csPending) { if (!batchQuiet) toastr.warning(e.message); return false; } // 待确认配对 = 跳过，不算失败
                throw e;
            }
            const chatItems = chatItems0 || await getCharChatFileNames(name, avatar);
            checkPushTarget();
        const { uploaded, skipped } = await exportChats(name, chatItems, preDecisions, avatar);
            const readIssues = __chatReadIssuesTake();
            const emptySkipped = __csEmptyChatTake();   // ★0.13.46：真·空聊天（本机没有消息）——温和一句话，不吓人
            const cardAction = expDetail.cardAction || 'uploaded';
            const worldAction = expDetail.worldAction || 'none';
            const worldSkippedOrWarn = worldAction === 'missing_local' || worldAction === 'read_error' || worldAction === 'conflict_skipped';
            if (opts && opts.detailOut && typeof opts.detailOut === 'object') {
                Object.assign(opts.detailOut, {
                    cardAction,
                    worldAction,
                    worldReason: expDetail.worldReason || '',
                    chatsUploaded: uploaded.length,
                    chatsUpToDate: skipped.length,
                    chatsEmpty: emptySkipped,
                    readIssuesCount: readIssues.length,
                });
            }
            if (!batchQuiet) {
                const cardTxt = cardAction === 'skipped'
                    ? '角色卡已是最新'
                    : (cardAction === 'mirror_repaired' ? '角色卡已补齐兼容镜像' : '角色卡已上传');
                let worldTxt = '';
                if (worldName) {
                    if (worldAction === 'uploaded') worldTxt = '，世界书已上传';
                    else if (worldAction === 'unchanged') worldTxt = '，世界书已是最新';
                    else if (worldAction === 'embedded_in_card') worldTxt = '（含卡内嵌世界书）';
                    else if (worldAction === 'conflict_skipped') worldTxt = '，⚠ 关联世界书云端已有新版（已保留云端版）';
                    else if (worldAction === 'missing_local') worldTxt = '，⚠ 关联世界书在本机不存在（已跳过，云端未改动）';
                    else if (worldAction === 'read_error') worldTxt = '，⚠ 关联世界书读取失败（已跳过，云端未改动）';
                }
                const chatTxt = `${uploaded.length} 个聊天已同步${skipped.length ? `，${skipped.length} 个已是最新` : ''}${emptySkipped ? `，另跳过 ${emptySkipped} 条空聊天（本机就没有消息）` : ''}${readIssues.length ? `，⚠ ${readIssues.length} 条聊天读取失败或发生变化（已跳过）` : ''}`;
                const msg = `已同步角色「${label}」：${cardTxt}${worldTxt}，${chatTxt}${readIssues.length || worldSkippedOrWarn ? '' : ' ✅'}`;
                if (readIssues.length) { toastr.warning(msg, '部分聊天未上传', { timeOut: 12000 }); }
                else if (worldSkippedOrWarn) { toastr.warning(msg, '角色已同步（世界书未上传）', { timeOut: 10000 }); }
                else { toastr.success(msg); }
                if (readIssues.length) {
                    // 单条异常不打扰阅读：挂机上传时也能事后查到是哪几条（整段可复制）
                    try {
                        const txt = escapeHtml(__chatReadIssuesText(readIssues)).replace(/\n/g, '<br>');
                        await __csPopupChoice('⚠ 这些聊天未上传',
                            `以下 ${readIssues.length} 条聊天已跳过上传（<b>云端原有内容没有被覆盖</b>）：<br>` +
                            '<textarea readonly style="width:100%;height:180px;font-family:monospace;font-size:.72em;background:rgba(0,0,0,.25);color:var(--SmartThemeBodyColor,#ddd);border:1px solid var(--SmartThemeBorderColor,#444);border-radius:4px;padding:6px" onclick="this.select()">' + txt + '</textarea>',
                            [{ text: '知道了', result: 1, classes: ['popup-button-ok'] }], 1);
                    } catch { }
                }
            }
            return true;
        } catch (e) {
            console.warn('[chat-sync] 上传角色失败', e);
            throw e;
        } finally { hideBusy(); __csReleaseBusy(__lockTok); }
    }

    // Group independent single cards. Never retry an attempted batch as individual overwrites.
    async function tryCardGroup(chars, start, dupNames, progressToken) {
        if (!Gitee.isBatchCommitEnabled?.(true) || !Gitee.ghTreeHasPrefixFresh || chars.length - start < 3) return null;
        const fresh = name => {
            const hit = Gitee.ghTreeHasPrefixFresh('sync/' + name);
            if (!hit?.usable) return false;
            const path = 'sync/' + name + '/character.png';
            const prev = settings.lastCloudSha?.[path];
            if (!hit.exists) return !prev && !settings.lastCloudSha?.['sync/' + name + '/world.json'];
            const card = Gitee.ghTreeLookupFresh?.(path);
            return card?.usable && card.exists && prev && card.entry.sha === prev;
        };
        if (!fresh(chars[start].name)) return null;
        const lock = __csTryBusy('op_1011');
        if (!lock) return null;
        const backend = __csCardBackendSig();
        const rows = [], files = [], preconditions = [];
        let bytes = 0;
        const eligible = (name, avatar) => {
            const local = __cardsNamed(name);
            return local.length === 1 && local[0].avatar === avatar && __charByAvatar(avatar) === local[0]
                && !Object.keys(settings.syncMap?.[name] || {}).length
                && __stemOf(getContext().characters?.[getContext().characterId]?.avatar) !== __stemOf(avatar);
        };
        try {
            for (const { name, avatar } of chars.slice(start, start + 10)) {
                if (!avatar || !avatar.endsWith('.png') || dupNames.has(name) || /[\\/\r\n\0]/.test(name)
                    || name === '.' || name === '..' || !fresh(name) || !eligible(name, avatar)) break;
                updateBatchProgress(progressToken,{ current:start+rows.length+1, itemName:name, subAction:'正在检查角色卡和世界书' });
                let content, world, embedded = false;
                const worldName = __charByAvatar(avatar).data?.extensions?.world || '';
                try {
                    if ((await getCharChatFileNames(name, avatar)).length) break;
                    content = String(await getCharacterCardB64(name, avatar)).replace(/\s/g, '');
                    if (!content || !__shouldStoreCardSingle(content, false)) break;
                    if (worldName) {
                        const read = await __csReadHostWorld(worldName, { syncCache: true });
                        if (read.status === 'ok' && read.text) world = read.text;
                        else if (read.status === 'missing' && __hasEmbeddedCharacterBook(name, avatar)) embedded = true;
                        else break;
                    }
                } catch { break; } // No cloud write yet. The ordinary path reports individual read errors.
                bytes += decodedBase64ByteLength(content) + (world ? new TextEncoder().encode(world).length : 0);
                if (bytes > 16 * 1024 * 1024) break;
                const dir = 'sync/' + name, path = dir + '/character.png', wp = dir + '/world.json';
                const prev = settings.lastCloudSha?.[path] || null;
                const prevWorld = settings.lastCloudSha?.[wp] || null;
                if (prev) {
                    if (await __cardShaOfB64(content) === prev) break;
                    // Only carry an unchanged external book. Delegate book changes to conflict handling.
                    if (world ? (!prevWorld || __csGetWorldBaselineSha(name, '__single__', worldName) !== prevWorld
                        || __csGetWorldConflictHold(name, '__single__', worldName)
                        || await gitBlobSha(new TextEncoder().encode(world)) !== prevWorld) : prevWorld) break;
                }
                const book = Gitee.ghTreeLookupFresh(wp);
                if (!book.usable || (book.entry?.sha || null) !== prevWorld) break;
                files.push({ path, kind: 'base64', content });
                if (world && !prev) files.push({ path: wp, kind: 'text', content: world });
                preconditions.push({ path, expectedSha: prev }, { path: wp, expectedSha: prevWorld },
                    { path: path + '.manifest.json', expectedSha: null }, { path: dir + '/cards.json', expectedSha: null });
                rows.push({ name, avatar, dir, path, wp, worldName, world, embedded, prev, prevWorld });
            }
            if (backend !== __csCardBackendSig()) throw new Error('同步仓库已切换，已停止上传');
            if (rows.length < 3) return null;
            const checkLocal = () => {
                if (backend !== __csCardBackendSig() || !Gitee.isBatchCommitEnabled(true)
                    || rows.some(r => !eligible(r.name, r.avatar) || (__charByAvatar(r.avatar).data?.extensions?.world || '') !== r.worldName
                        || (settings.lastCloudSha?.[r.path] || null) !== r.prev || (settings.lastCloudSha?.[r.wp] || null) !== r.prevWorld)) {
                    throw new Error('同步目标或角色发生变化，请重试');
                }
            };
            checkLocal();
            const base = await Gitee.captureBatchBase({group:true});
            checkLocal();
            if (!base.treeComplete || !(base.treeMap instanceof Map)) return null;
                if (settings.ghBatchCommit === 'auto' && rows.some(row=>base.treeMap.has(row.dir + '/cards.json'))) {
                    Gitee.invalidateGhTree();
                    throw new Error('云端角色归属已变化，请刷新后重新确认。');
                }
            for (const [path, entry] of base.treeMap) {
                const row = rows.find(r => path === r.dir || path.startsWith(r.dir + '/'));
                if (row?.prev && (path === row.dir && entry.type === 'tree'
                    || entry.type === 'blob' && (path === row.path && entry.sha === row.prev || path === row.wp && entry.sha === row.prevWorld))) continue;
                if (path === 'sync' && entry.type !== 'tree') throw new Error('云端角色目录结构异常，已停止上传');
                if (row) {
                    Gitee.invalidateGhTree();
                    return null; // No writes yet. Recheck each character independently.
                }
            }
            checkLocal();
            updateBatchProgress(progressToken,{ itemName:'本批 '+rows.length+' 张角色卡', subAction:'正在同步本批角色' });
            const res = await Gitee.commitBatch({ group:true, baseSnapshot: base, files, preconditions, checkTarget: checkLocal, message: 'sync characters' });
            checkLocal();
            if (!res?.applied || files.some(f => !/^[a-f0-9]{40}$/i.test(res.fileShas?.[f.path]))) throw new Error('未确认批量上传结果');
            for (const r of rows) {
                settings.lastCloudSha[r.path] = res.fileShas[r.path];
                if (r.world && !r.prev) {
                    settings.lastCloudSha[r.wp] = res.fileShas[r.wp];
                    __csSetWorldBaselineSha(r.name, '__single__', r.worldName, res.fileShas[r.wp]);
                }
            }
            saveSettingsDebounced();
            return { rows };
        } catch (error) {
            if (!rows.length) throw error;
            return { rows, error };
        } finally { __csReleaseBusy(lock); }
    }

    // 只合并独立单卡，其他角色逐个同步。
    async function pushAllCharacters(skipConfirm = false, presetDecision = null) {
        // 0.12.27 修: 此前顶部抢全局同步锁且整批持有, 而每个角色内部 pushCurrentCharacter 还要再抢同一把锁——
        // 必然抢不到→静默跳过并返回false→外层还把false计成"成功"→假成功实际什么都没传(用户实报)。
        // 改: 独立防连点标志(不占同步锁), 锁由每个角色的 pushCurrentCharacter 自持
        if (window.__csAllPushRunning) { toastr.warning('全部角色上传已在进行中，本次忽略'); return; }
        window.__csAllPushRunning = true;
        let batchTok = null;
        try {
        // 0.13.0：遍历「卡」而不是「名字」——同名多卡会被展开成多条，各传各的（原先两张同名卡都会解析到第一张）
        const chars = (getContext().characters || []).filter((x) => x && x.name && !String(x.name).startsWith('Group'));
        const total = chars.length;
        if (!total) { toastr.warning('本地没有可上传的角色'); return; }
        const dupNames = new Set(chars.map((x) => x.name).filter((n, i, a) => a.indexOf(n) !== i));
        // 防误点：全部级操作先确认一次（增量机制会跳过已最新的，不会重复上传）
        if (!skipConfirm && !await csConfirm('⚠ 上传全部角色', `将把本地 <b>${total}</b> 张角色卡同步到云端（内容一致的会自动跳过，不会重复上传）。${dupNames.size ? `<br>其中 <b>${dupNames.size}</b> 个名字有多张卡（同名卡），会按卡面分开各存各的。` : ''}<br>确定开始吗？`)) return;
        setStatus(`正在同步全部角色：0/${total}…`);
        batchTok = beginBatchProgress('正在上传全部角色', total);
        const batchTarget = __csCardBackendSig();
        if (typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree({ fresh: true });
        let ok = 0, fail = 0, skipped = 0;
        let cardUploaded = 0, cardSkipped = 0, chatsUploaded = 0, worldSkippedCount = 0, worldEmbeddedCount = 0, chatIssueCount = 0;
        let uncertain = false;
        const failedNames = []; const skippedNames = [];
        for (let i = 0; i < total; i++) {
            if (batchTarget && batchTarget !== __csCardBackendSig()) throw new Error('同步仓库已切换，已停止上传');
            if (i > 0 && typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree();
            if (batchTarget && batchTarget !== __csCardBackendSig()) throw new Error('同步仓库已切换，已停止上传');
            const group = await tryCardGroup(chars, i, dupNames, batchTok);
            if (group) {
                const count = group.rows.length;
                if (group.error) {
                    fail += count;
                    failedNames.push(...group.rows.map(r => r.name + ' · ' + group.error.message));
                    recordDiag('warn', 'card.group', '角色批量上传未确认', { count, code: group.error.code || 'GROUP_FAILED' });
                    if (!isBatchAmbiguousError(group.error) && settings.ghBatchCommit === 'auto') {
                        skipped += total - i - count;
                        skippedNames.push(...chars.slice(i+count).map(r=>r.name+' · 上一批失败，已暂停'));
                        toastr.warning('这批角色未能完成，已停止上传。请查看同步明细。');
                        break;
                    }
                    if (isBatchAmbiguousError(group.error)) {
                        skipped += total - i - count;
                        skippedNames.push(...chars.slice(i + count).map(r => r.name));
                        uncertain = true; toastr.warning('无法确认这一批是否已保存，已暂停后续上传。请在网络恢复后核对云端。');
                        break;
                    }
                } else {
                    ok += count;
                    cardUploaded += count;
                    worldEmbeddedCount += group.rows.filter(r => r.embedded).length;
                }
                i += count - 1;
                updateBatchProgress(batchTok, { current: i + 1, itemName: chars[i].name, done: ok, fail, skipped });
                continue;
            }
            const name = chars[i].name;
            const avatar = __stemOf(chars[i].avatar) + '.png';
            const label = dupNames.has(name) ? `${name}（卡面 ${__stemOf(avatar)}）` : name;
            setStatus(`正在同步全部角色：${i + 1}/${total}（${label}）…`);
            updateBatchProgress(batchTok, { current: i + 1, itemName: label, done: ok, fail, skipped });
            try {
                const detail = {};
                const r = await pushCurrentCharacter(name, { presetDecision, avatar, batchQuiet: true, detailOut: detail });
                if (r === false) { skipped++; skippedNames.push(label); } // 内部抢锁失败/待确认配对=被跳过, 如实计
                else {
                    ok++;
                    if (detail.cardAction === 'skipped') cardSkipped++;
                    else cardUploaded++;
                    chatsUploaded += Number(detail.chatsUploaded || 0);
                    chatIssueCount += Number(detail.readIssuesCount || 0);
                    if (detail.worldAction === 'embedded_in_card') {
                        worldEmbeddedCount++;
                    } else if (detail.worldAction === 'missing_local' || detail.worldAction === 'read_error' || detail.worldAction === 'conflict_skipped') {
                        worldSkippedCount++;
                    }
                }
            } catch (e) { fail++; failedNames.push(label+' · '+e.message); console.warn('[chat-sync] 角色同步失败', label, e); setStatus(`角色「${label}」同步失败`);
                if (isBatchAmbiguousError(e)) {
                    skipped += total - i - 1;
                    skippedNames.push(...chars.slice(i + 1).map(r => r.name));
                    uncertain = true; toastr.warning('无法确认这一批是否已保存，已暂停后续上传。请在网络恢复后核对云端。');
                    break;
                }
            }
            updateBatchProgress(batchTok, { current: i + 1, itemName: label, done: ok, fail, skipped });
        }
        setStatus('');
        endBatchProgress(batchTok, { ok, fail, skipped, extra:chatIssueCount+worldSkippedCount, detail:uncertain ? '未收到保存确认，请先核对云端再重试' : [cardUploaded && '上传 '+cardUploaded+' 张卡', cardSkipped && '未变 '+cardSkipped+' 张卡', chatsUploaded && '上传 '+chatsUploaded+' 份聊天', chatIssueCount && '聊天异常 '+chatIssueCount, worldSkippedCount && '未上传世界书 '+worldSkippedCount].filter(Boolean).join(' · '), names:[...failedNames,...skippedNames] }); batchTok = null;
        const detailParts = [];
        if (cardUploaded || cardSkipped) detailParts.push(`角色卡上传 ${cardUploaded}、已是最新跳过 ${cardSkipped}`);
        if (chatsUploaded) detailParts.push(`聊天上传 ${chatsUploaded} 个`);
        if (worldEmbeddedCount) detailParts.push(`内置世界书随卡同步 ${worldEmbeddedCount} 个`);
        if (worldSkippedCount) detailParts.push(`世界书未上传 ${worldSkippedCount} 个`);
        if (chatIssueCount) detailParts.push(`聊天跳过异常 ${chatIssueCount} 条`);
        const summaryMsg = `全部角色同步结果：完成 ${ok}，失败 ${fail}${skipped ? `，跳过 ${skipped}` : ''} / 共 ${total}${detailParts.length ? `（${detailParts.join('；')}）` : ''}${failedNames.length ? `（失败：${csShortList(failedNames)}）` : ''}${skippedNames.length ? `（跳过：${csShortList(skippedNames)}）` : ''}`;
        csSumToast(summaryMsg, fail + chatIssueCount, worldSkippedCount ? 'info' : 'success');
        return { ok, fail, skipped, total, cardUploaded, cardSkipped, chatsUploaded, worldEmbeddedCount, worldSkippedCount, chatIssueCount, failedNames, skippedNames };
        } finally { if (batchTok) endBatchProgress(batchTok); window.__csAllPushRunning = false; }
    }

    // 批量导入：遍历云端 sync/ 下所有角色，逐个整包导入（卡+聊天），并在整次操作范围内统一按本机世界书目标文件分组执行世界书写入：
    // - 跨角色共享同一本机世界书且云端正文不同 → 写前拦截、保留本地原书与所有相关基线并报部分失败，绝不互相覆盖或污染后续回传；
    // - 跨角色共享同一本机世界书且云端正文相同 → 去重只写一次，确认后分别记账各角色/卡的独立基线；
    // - 互不冲突的独立世界书照常完成。
    async function importAllCharacters() {
        const __lockTok = __csTryBusy('op_1084');
        if (!__lockTok) { toastr.warning('已有同步在进行中，本次跳过，稍后再试'); return; }
        let batchTok = null;
        try {
        let names = [];
        try { names = await Gitee.listDir('sync'); } catch (e) { toastr.error('读取云端角色失败：' + e.message); return; }
        if (!names || !names.length) { toastr.info('云端暂无角色可导入'); return; }
        // 防误点：全部级操作先确认一次（明确说明授权范围含角色卡、关联世界书覆盖更新与聊天；取消则零写入中止）
        if (!await csConfirm('⚠ 导入全部云端角色', `将从云端导入 <b>${names.length}</b> 个角色整包（包含：角色卡、<b>角色关联世界书（本地同名绑定书将被云端版本覆盖）</b>及全部聊天）。<br>本地已有的卡不会重复导入、也不会生成复制卡；若某张卡栏目空白会自动用云端补回。确定开始吗？`)) return { canceled: true, ok: 0, fail: 0 };
        const total = names.length;
        setStatus(`正在导入云端角色：0/${total}…`);
        batchTok = beginBatchProgress('正在导入全部云端角色', total);
        if (typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree({ fresh: true });
        const charOutcome = new Map(); // charName -> { failed: boolean, reason: string }
        const deferredWorldPlan = { items: [] };
        let okSoFar = 0, failSoFar = 0;
        for (let i = 0; i < total; i++) {
            if (i > 0 && typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree();
            const name = names[i];
            setStatus(`正在导入云端角色：${i + 1}/${total}（${name}）…`);
            updateBatchProgress(batchTok, { current: i + 1, itemName: name, done: okSoFar, fail: failSoFar });
            try {
                // 顶层 csConfirm 已明确向用户告知并获授权覆盖角色关联世界书，此处透传 targetScope:'all' + worldConflict:'authorized'，
                // 并通过 deferWorldPlan 把所有角色的世界书汇总到整次整包阶段统一去重与冲突保护！
                const r = await importCharFromCloud(name, {
                    noJump: true,
                    targetScope: 'all',
                    worldConflict: 'authorized',
                    deferWorldPlan: deferredWorldPlan,
                });
                if (r && (r.ok === false || r.partial || r.chatError)) {
                    charOutcome.set(name, { failed: true, reason: r.worldError || r.chatError || '部分导入失败' });
                    failSoFar++;
                    setStatus(`角色「${name}」部分导入失败`);
                } else {
                    charOutcome.set(name, { failed: false, reason: '' });
                    okSoFar++;
                }
            }
            catch (e) {
                charOutcome.set(name, { failed: true, reason: String((e && e.message) || e) });
                failSoFar++;
                console.warn('[chat-sync] 导入失败', name, e);
                setStatus(`角色「${name}」导入失败`);
            }
            updateBatchProgress(batchTok, { current: i + 1, itemName: name, done: okSoFar, fail: failSoFar });
        }
        // 阶段二：跨角色统一按实际目标文件分组执行世界书计划（同目标同内容去重单写，同目标不同内容拒写保原件并标记相关角色部分失败）
        if (deferredWorldPlan.items.length) {
            updateBatchProgress(batchTok, { itemName: '正在统一处理关联世界书' });
            const batchWorldRes = await __csExecuteWorldbookPlanGroups(deferredWorldPlan.items, { needCharConfirm: false });
            for (const [errChar, errMsgs] of batchWorldRes.failedByChar.entries()) {
                const prev = charOutcome.get(errChar) || { failed: false, reason: '' };
                const joined = errMsgs.join('；');
                charOutcome.set(errChar, {
                    failed: true,
                    reason: prev.reason ? `${prev.reason}；${joined}` : joined,
                });
            }
            if (batchWorldRes.errors.length) {
                toastr.warning(`⚠️ 部分共享/关联世界书未写入：${batchWorldRes.errors.join('；')}`);
            }
        }
        let ok = 0, fail = 0;
        const failedNames = [];
        for (const name of names) {
            const st = charOutcome.get(name);
            if (st && st.failed) { fail++; failedNames.push(name); }
            else ok++;
        }
        setStatus('');
        endBatchProgress(batchTok, { ok, fail, skipped:0, names:failedNames }); batchTok = null;
        csSumToast(`云端导入结果：成功 ${ok}，失败 ${fail} / 共 ${total}${failedNames.length ? `（失败：${failedNames.join('、')}）` : ''}`, fail, 'success');
        return { ok, fail, failedNames };
        } finally { if (batchTok) endBatchProgress(batchTok); __csReleaseBusy(__lockTok); }
    }

    // 部分角色上传：只上传用户勾选的角色（逐个按名字同步，不切换当前聊天/角色）
    // 支持 云端视图 场景：勾的是云端角色名 → 上传本地同名角色；本地没同名 → 记"跳过(本地无同名)"
    async function pushSelectedCharacters(charNames) {
        const selKeys = (charNames || []).filter(Boolean);
        // 0.13.0：选中项是「卡键」('L:卡面' / 'C:名字#cardId')，展开成「卡」逐张上传；旧版纯名字值也兼容
        const jobs = [];
        for (const k of selKeys) {
            const kk = __parseCardKey(k);
            if (!kk) continue;
            if (kk.kind === 'local') { jobs.push({ name: kk.name, avatar: kk.avatar, label: __labelForCard(kk.name, kk.avatar) }); continue; }
            if (kk.kind === 'cloud') {
                const av = __localAvatarForCardId(kk.name, kk.cardId);
                const cs = __cardsNamed(kk.name);
                if (av) { jobs.push({ name: kk.name, avatar: av, label: __labelForCard(kk.name, av) }); continue; }
                if (cs.length) { for (const c of cs) { const av2 = __stemOf(c.avatar) + '.png'; jobs.push({ name: kk.name, avatar: av2, label: __labelForCard(kk.name, av2) }); } continue; }
                jobs.push({ name: kk.name, avatar: '', label: kk.name });
                continue;
            }
            const cs2 = __cardsNamed(kk.name);
            if (!cs2.length) { jobs.push({ name: kk.name, avatar: '', label: kk.name }); continue; }
            for (const c of cs2) { const av3 = __stemOf(c.avatar) + '.png'; jobs.push({ name: kk.name, avatar: av3, label: __labelForCard(kk.name, av3) }); }
        }
        const total = jobs.length;
        if (!total) { toastr.warning('未选择要上传的角色'); return; }
        if (total > selKeys.length) setStatus(`选中项里有同名卡，已展开成 ${total} 张卡…`);
        setStatus(`正在上传选中角色：0/${total}…`);
        const selectedTarget = __csCardBackendSig();
        const selectedDuplicates = new Set(jobs.map(j=>j.name).filter((n,i,a)=>a.indexOf(n)!==i));
        const stopRemaining = (start,reason) => {
            for (const job of jobs.slice(start)) { skipLocal++; skipReasons.push({name:job.label,reason}); }
            toastr.warning(reason);
        };
        let batchTok = beginBatchProgress('正在上传选中角色', total);
        let ok = 0, fail = 0, skipLocal = 0, worldSkippedCount = 0, worldEmbeddedCount = 0;
        const skipReasons = []; // {name, reason}
        const failReasons = [];
        try {
            if (typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree({ fresh: true });
            for (let i = 0; i < total; i++) {
                if (i > 0 && typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree();
                if (selectedTarget !== __csCardBackendSig()) { stopRemaining(i,'已切换仓库，剩余角色未上传。'); break; }
                if (settings.ghBatchCommit === 'auto' && total-i >= 3) {
                    const group = await tryCardGroup(jobs,i,selectedDuplicates,batchTok);
                    if (selectedTarget !== __csCardBackendSig() && !group) {
                        stopRemaining(i,'已切换仓库，剩余角色未上传。');
                        break;
                    }
                    if (group) {
                        const count = group.rows.length;
                        if (group.error) {
                            fail += count;
                            for (const row of group.rows) failReasons.push({ name:row.name, reason:group.error.message });
                        } else {
                            ok += count;
                            worldEmbeddedCount += group.rows.filter(r=>r.embedded).length;
                        }
                        i += count - 1;
                        updateBatchProgress(batchTok,{current:i+1,itemName:jobs[i].label,done:ok,fail,skipped:skipLocal});
                        if (group.error && !isBatchAmbiguousError(group.error)) {
                            stopRemaining(i+1,'这批角色未能完成，已停止上传。请查看同步明细。');
                            break;
                        }
                        if (group.error && isBatchAmbiguousError(group.error)) {
                            stopRemaining(i+1,'无法确认是否已保存，已暂停剩余上传。请先核对云端。');
                            break;
                        }
                        continue;
                    }
                }
                const { name, avatar, label } = jobs[i];
                setStatus(`正在上传选中角色：${i + 1}/${total}（${label}）…`);
                updateBatchProgress(batchTok, { current: i + 1, itemName: label, done: ok, fail, skipped: skipLocal });
                // 本地没有这张卡（云端视图勾了云端名但本地无同名）→ 跳过并说明
                if (!avatar) { skipLocal++; skipReasons.push({ name, reason: '本地无同名角色' }); updateBatchProgress(batchTok, { current: i + 1, itemName: label, done: ok, fail, skipped: skipLocal }); continue; }
                try {
                    const detail = {};
                    const r = await pushCurrentCharacter(name, { avatar, batchQuiet: true, detailOut: detail });
                    if (r === false) { skipLocal++; skipReasons.push({ name: label, reason: '待确认配对或同步锁占用' }); }
                    else {
                        ok++;
                        if (detail.worldAction === 'embedded_in_card') {
                            worldEmbeddedCount++;
                        } else if (detail.worldAction === 'missing_local' || detail.worldAction === 'read_error' || detail.worldAction === 'conflict_skipped') {
                            worldSkippedCount++;
                        }
                    }
                } catch (e) { fail++; failReasons.push({ name: label, reason: (e && e.message) || String(e) }); console.warn('[chat-sync] 角色上传失败', label, e);
                    if (isBatchAmbiguousError(e)) {
                        stopRemaining(i+1,'无法确认是否已保存，已暂停剩余上传。请先核对云端。');
                        break;
                    }
                }
                updateBatchProgress(batchTok, { current: i + 1, itemName: label, done: ok, fail, skipped: skipLocal });
            }
            setStatus('');
            endBatchProgress(batchTok, { ok, fail, skipped:skipLocal, extra:worldSkippedCount, names:[...failReasons,...skipReasons].map(x=>x.name+' · '+x.reason) }); batchTok = null;
            const embTxt = worldEmbeddedCount ? `，内置世界书随卡同步 ${worldEmbeddedCount}` : '';
            const wbTxt = worldSkippedCount ? `，世界书未上传 ${worldSkippedCount}` : '';
            const skipTxt = skipReasons.length ? `，跳过 ${skipLocal}（${csShortList(skipReasons.map(x=>`${x.name}:${x.reason}`))}）` : '';
            const failTxt = failReasons.length ? `，失败 ${fail}（${csShortList(failReasons.map(x=>`${x.name}:${x.reason}`))}）` : '';
            csSumToast(`选中角色上传：成功 ${ok} / 共 ${total}${embTxt}${wbTxt}${skipTxt}${failTxt}`, fail);   // ★0.13.38-⑧：带失败项 ⇒ 警示色（文案不改）
            return { ok, fail, skipLocal, worldEmbeddedCount, worldSkippedCount, skipReasons, failReasons };
        } finally { if (batchTok) endBatchProgress(batchTok); setStatus(''); }
    }

    // 部分角色导入：只导入用户勾选的云端角色（静默不跳转）；
    // 未经上层整包覆盖授权，默认启用 worldConflict: 'prompt' 逐书确认，防止静默覆盖本机已有绑定世界书。
    async function importSelectedCharacters(charNames, opts = {}) {
        const __lockTok = __csTryBusy('op_1169');
        if (!__lockTok) { toastr.warning('已有同步在进行中，本次跳过，稍后再试'); return; }
        let batchTok = null;
        try {
        // 0.13.0 → Round 20：保留选择类型（local / cloud#cardId / cloud#legacy / name / invalid），绝不丢弃 legacy 标志或把单选静默扩大为全选！
        const selKeys = (charNames || []).filter(Boolean);
        const items = selKeys.map((k) => __parseCardKey(k) || { kind: 'invalid', name: String(k), raw: String(k) });
        const total = items.length;
        if (!total) { toastr.warning('未选择要导入的云端角色'); return; }
        const effectiveWorldConflict = (opts && opts.worldConflict)
            ? opts.worldConflict
            : (opts && typeof opts.confirmWorldOverwrite === 'function' ? undefined : 'prompt');
        const worldPromptMemory = new Map();
        // 记住导入前的当前角色，批量结束后恢复（TT 批量内会用 loadImportedChat 每个角色切一次来落盘 .chat）
        let prevCharIdx = undefined;
        try { const cc = getContext(); if (cc.characterId !== undefined) prevCharIdx = cc.characterId; } catch {}
        setStatus(`正在导入选中角色：0/${total}…`);
        batchTok = beginBatchProgress('正在导入选中角色', total);
        if (typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree({ fresh: true });
        let ok = 0, fail = 0, skipCloud = 0;
        const failedNames = []; const failedReasons = []; const skipCloudNames = [];
        for (let i = 0; i < total; i++) {
            if (i > 0 && typeof Gitee.warmGhTree === 'function') await Gitee.warmGhTree();
            const it = items[i];
            if (it.kind === 'invalid') {
                fail++;
                failedNames.push(it.raw);
                failedReasons.push({ name: it.raw, reason: '本地或云端所选角色卡已不存在或无法解析，请刷新列表后重选' });
                updateBatchProgress(batchTok, { current: i + 1, itemName: it.raw, done: ok, fail, skipped: skipCloud });
                continue;
            }
            const name = it.name;
            let label = it.avatar ? __labelForCard(name, it.avatar) : name;
            try {
                if (it.kind === 'cloud' && it.cardId) { const idx = await __cardsLoad(name); const e = idx ? __entryOf(idx, it.cardId) : null; if (e && e.hint) label = `${name}（卡面 ${__stemOf(e.hint)}）`; }
            } catch { }
            setStatus(`正在导入选中角色：${i + 1}/${total}（${label}）…`);
            updateBatchProgress(batchTok, { current: i + 1, itemName: label, done: ok, fail, skipped: skipCloud });
            const targetScope = it.kind === 'local'
                ? 'avatar'
                : (it.kind === 'cloud' ? (it.legacy ? 'legacy_single' : 'card_id') : 'all');
            try {
                const r = await importCharFromCloud(name, {
                    noJump: true,
                    targetScope,
                    cardId: it.cardId || '',
                    avatar: it.avatar || '',
                    legacy: Boolean(it.legacy),
                    ...(effectiveWorldConflict ? { worldConflict: effectiveWorldConflict } : {}),
                    ...(opts && typeof opts.confirmWorldOverwrite === 'function' ? { confirmWorldOverwrite: opts.confirmWorldOverwrite } : {}),
                    worldPromptMemory,
                });
                if (r && r.skippedNoCloud) { skipCloud++; skipCloudNames.push(name); }
                else if (r && (r.ok === false || r.partial || r.chatError)) {
                    fail++;
                    failedNames.push(label);
                    failedReasons.push({ name: label, reason: r.worldError || r.chatError || '部分内容未能完整导入' });
                } else ok++;
            }
            catch (e) { fail++; failedNames.push(label); failedReasons.push({ name: label, reason: (e && e.message) || String(e) }); console.warn('[chat-sync] 导入失败', label, e); }
            updateBatchProgress(batchTok, { current: i + 1, itemName: label, done: ok, fail, skipped: skipCloud });
        }
        // 批量结束：恢复导入前的当前角色（避免 TT 批量落盘 .chat 时切到最后一个导入角色）
        try {
            if (prevCharIdx !== undefined && Array.isArray(getContext().characters) && prevCharIdx < getContext().characters.length) {
                setCharacterId(prevCharIdx);
                select_selected_character(prevCharIdx, { switchMenu: false });
            }
        } catch (e) { console.warn('[chat-sync] 恢复原角色失败', e); }
        setStatus('');
        endBatchProgress(batchTok, { ok, fail, skipped:skipCloud, names:[...failedReasons.map(x=>x.name),...skipCloudNames] }); batchTok = null;
        const skipTxt = skipCloudNames.length ? `，跳过(云端无该角色) ${skipCloud}（${skipCloudNames.join('、')}）` : '';
        const failTxt = failedReasons.length ? `，失败 ${fail}（${failedReasons.map(x=>`${x.name}:${x.reason}`).join('、')}）` : '';
        csSumToast(`选中角色导入：成功 ${ok} / 共 ${total}${skipTxt}${failTxt}`, fail);   // ★0.13.38-⑧
        return { ok, fail, skipCloud, skipCloudNames, failReasons: failedReasons };
        } finally { if (batchTok) endBatchProgress(batchTok); __csReleaseBusy(__lockTok); }
    }


    // (mergeOpenChatTail 已抽离至 src/core/chat-merge.js)
    // 拉取时的「本地已有该聊天」处理：读本地 vs 云端内容，若「云端比本地多」（cloud_superset，即本地误删/少楼）
    // 则把云端新楼层补进本地已有文件（聪明版恢复），返回 {added}；否则返回 null/false（已最新或无需补）。
    // 这是核心功能：本地删了楼/少了内容，拉取能把云端缺的补回来。
    async function pullMergeCloudSuperset(avatar, knownLocal, cloud, cloudPath, token = null, accessGuard = null) {
        try {
            if (token && token.isCancelled()) return { cancelled: true };
            const localMsgs = await readLocalChatMsgs(avatar, knownLocal);
            if (token && token.isCancelled()) return { cancelled: true };
            const cloudMsgs = parseJsonlMessages(cloud.content || '');
            const rel = classifyChatDiff(localMsgs, cloudMsgs);
            // ★0.13.48-v2：diverged 一律如实告诉调用方（**不静默 skip**）：
            //   · greetConflict（两边都已有楼层 + 开场白不是同一版）⇒ 单条「导入当前聊天」会弹导入侧对话框；
            //   · 其余真分叉 ⇒ 调用方只提示、不写，也不再报"已是最新"（原来是把它混进"已最新"里）。
            //   （本函数只负责"云端⊇本地"的补楼；其余关系一律不动本地。）
            // ★0.13.62（作者实报：导入时还是弹"本地和云端这份内容不一样（各有各的楼层）"）：
            //   那一档的真实形态是"云端只有开场白（和本地不是同一版）、没有比本地新的楼层" ⇒ 没有可补的东西，
            //   不该当分叉去吓人/弹对话框。只差开场白时按"云端没有新楼层"如实说。
            // ★0.13.62b：判据改成"**云端除了开场白之外，有没有本地没有的楼**" ——
            //   作者真机那两例是"本地 31 楼 / 云端只有 1 条开场白"：开场白不同，但云端没有任何新楼 ⇒ 没东西可补。
            //   （原来的 greetConflict 判据只覆盖"两边都聊过"那一档，而"云端只有开场白"走的是第 0 楼宽容档，greetConflict 根本没置位。）
            if (rel && rel.relation === 'diverged') {
                try {
                    const localSigs = new Set(localMsgs.map(messageSignature));
                    const cloudExtra = cloudMsgs.slice(1).filter((m) => !localSigs.has(messageSignature(m)));
                    if (!cloudExtra.length) return { cloudOlder: true, diff: rel, greetOnly: true };
                } catch { }
            }
            if (rel && rel.relation === 'diverged' && !rel.branchOnly) return { diverged: true, diff: rel, greetConflict: !!rel.greetConflict };
            // ★0.13.60 末楼分支合并：云端这一楼多了分支（或两边各加了不同分支）⇒ 把**并集**写回本地，
            //   当前显示跟随云端那一版（导入侧口径 = 云端优先）。不再当分叉拒绝、也不会多出一楼。
            if (rel && rel.branchOnly && (rel.relation === 'cloud_superset' || rel.relation === 'diverged' || rel.relation === 'identical')) {
                const nL = localMsgs.length;
                if (!nL) return null;
                // ★0.13.66：文本集合一样、但**槽位数不同**（本地 8 槽 / 云端 14 槽）也要照抄云端 —— 否则"恢复槽位"这一步永远走不到
                if (rel.relation === 'identical') {
                    const _cl = cloudMsgs[nL - 1] || {}, _ll = localMsgs[nL - 1] || {};
                    const _cs = Array.isArray(_cl.swipes) ? _cl.swipes.length : 0;
                    const _ls = Array.isArray(_ll.swipes) ? _ll.swipes.length : 0;
                    if (_cs === _ls && Number(_cl.swipe_id) === Number(_ll.swipe_id)) return null;
                }
                const mergedB = localMsgs.slice();
                const cloudLast = cloudMsgs[nL - 1] || {};
                // ★0.13.65（作者真机：手机上 14 个分支，导入后电脑只剩 8 个）——
                //   酒馆的 swipes 数组**允许有重复槽位**（同一段文字揉出好几版很常见），而 0.13.60~63 用的是"按文字去重的并集"，
                //   写回去就把重复槽位吃掉了。现在的口径：
                //     · 云端是超集（导入方向）⇒ **整条照抄云端那条**（swipes/swipe_id/send_date 全原样，一个槽位都不动）；
                //     · 两边各加了不同分支（diverged）⇒ 本地列表原样保留，只把"云端有、本地集合里没有"的文字**追加**到后面。
                const finalMsg = buildBranchMergedTailMsg(localMsgs[nL - 1], cloudLast, rel.relation);
                const finalSw = Array.isArray(finalMsg.swipes) && finalMsg.swipes.length ? finalMsg.swipes.map(String) : [String(finalMsg.mes == null ? '' : finalMsg.mes)];
                if (!finalSw.length) return null;
                mergedB[nL - 1] = finalMsg;
                if (token && token.isCancelled()) return { cancelled: true };
                if (csReallyGenerating()) { console.warn('[chat-sync] 用户正在生成，放弃末楼分支写回', knownLocal); return { blocked: true }; }
                if (accessGuard && typeof accessGuard.preWrite === 'function') {
                    try {
                        const accB = await accessGuard.preWrite();
                        if (!accB || !accB.allowed) return { accessDenied: true, message: accB && accB.message };
                    } catch (accErr) {
                        return { accessDenied: true, message: (accErr && accErr.message) || String(accErr) };
                    }
                    if (token && token.isCancelled()) return { cancelled: true };
                }
                const headerObjB = parseHeader(cloud.content);
                const saveAvB = String(avatar || '').includes('.png') ? String(avatar) : String(avatar || '') + '.png';
                const resB = await fetch('/api/chats/save', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({
                        avatar_url: saveAvB,
                        file_name: String(knownLocal).replace(/\.jsonl$/i, ''),
                        chat: [{ user_name: 'unused', character_name: 'unused', create_date: headerObjB.create_date || new Date().toISOString(), last_mes: headerObjB.last_mes || new Date().toISOString(), chat_metadata: headerObjB.chat_metadata || {} }].concat(mergedB),
                        force: true,
                    }),
                });
                if (!resB.ok) { console.warn('[chat-sync] 末楼分支写回失败', knownLocal, resB.status); return null; }
                if (token && token.isCancelled()) return { cancelledAfterSave: true };
                if (accessGuard && typeof accessGuard.postWrite === 'function') {
                    try {
                        const accB2 = await accessGuard.postWrite();
                        if (!accB2 || !accB2.allowed) return { accessDeniedAfterSave: true, message: accB2 && accB2.message };
                    } catch (accErr2) {
                        return { accessDeniedAfterSave: true, message: (accErr2 && accErr2.message) || String(accErr2) };
                    }
                    if (token && token.isCancelled()) return { cancelledAfterSave: true };
                }
                settings.lastCloudSha[cloudPath] = cloud.sha;
                __csMarkChatSynced(cloudPath);
                // 内存 + DOM：只动末楼（分支并集 + 当前选中），其它楼一个字节不动；且必须再次核实未切换聊天且当前卡面一致！
                try {
                    const cB = ctx();
                    const liveAvB = __stemOf(cB.characters?.[cB.characterId]?.avatar);
                    if ((!token || !token.isCancelled()) && !cB.groupId && currentChatFileName() === knownLocal && liveAvB === __stemOf(avatar) && Array.isArray(cB.chat) && cB.chat[nL - 1]) {
                        const live = cB.chat[nL - 1];
                        live.swipes = finalSw.slice();
                        live.swipe_id = finalMsg.swipe_id;
                        live.mes = finalMsg.mes;
                        const TH = window.TavernHelper;
                        if (TH && typeof TH.refreshOneMessage === 'function') { try { await TH.refreshOneMessage(nL - 1); } catch { } }
                        else if (typeof __stCompat.redisplayChat === 'function') { try { await redisplayChat({ startIndex: nL - 1, fade: false }); } catch { } }
                        else { try { await reloadCurrentChat(); } catch { } }
                    }
                } catch (e2) { console.warn('[chat-sync] 末楼分支重绘失败(忽略)', e2); }
                console.log('[chat-sync] 末楼分支合并：共 ' + finalSw.length + ' 个版本，当前第 ' + (Number(finalMsg.swipe_id) + 1) + ' 版');
                return { added: 0, branchMerged: finalSw.length, localCount: __csFloorCount(localMsgs) };
            }
            // 只有「云端比本地多」(本地是云端子集) 才安全补回；identical/local_superset/diverged 都不动本地
            if (!rel || rel.relation !== 'cloud_superset') return null;
            const sigs = new Set(localMsgs.map(messageSignature));
            const newOnes = (rel.cloudTail || []).filter((m) => !sigs.has(messageSignature(m)));
            let merged;
            // 本地只是末尾少楼(常规) → 只追加云端新楼；本地删了【中间】楼(本地顺序不连续) → 按云端全量重建(云端权威超集,顺序对)
            if (rel.middleGap || !rel.localContig) {
                merged = cloudMsgs; // 云端⊇本地且含本地缺失的中间楼 → 整体按云端重建
                console.log(`[chat-sync] 本地删了中间楼，按云端全量重建「${knownLocal}」`);
            } else {
                if (!newOnes.length) return null;
                merged = localMsgs.concat(newOnes);
            }
            // ★0.13.48：有云端楼层并入 ⇒ 第 0 楼跟随云端那份（全量重建支的 merged 就是云端数组，助手自动 no-op）
            const greetReplaced = __csAdoptCloudGreeting(merged, localMsgs, cloudMsgs);
            const headerObj = parseHeader(cloud.content);
            const saveAv = String(avatar || '').includes('.png') ? String(avatar) : String(avatar || '') + '.png';
            // 并发兜底：写盘前一瞬若聊天已切换、归属已被他卡认领或用户已开始生成(roll)，放弃本次补楼写回
            if (token && token.isCancelled()) return { cancelled: true };
            if (csReallyGenerating()) { console.warn('[chat-sync] 用户正在生成，放弃补楼写回', knownLocal); return { blocked: true }; }
            if (accessGuard && typeof accessGuard.preWrite === 'function') {
                try {
                    const acc = await accessGuard.preWrite();
                    if (!acc || !acc.allowed) return { accessDenied: true, message: acc && acc.message };
                } catch (accErr) {
                    return { accessDenied: true, message: (accErr && accErr.message) || String(accErr) };
                }
                if (token && token.isCancelled()) return { cancelled: true };
            }
            const res = await fetch('/api/chats/save', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({
                    avatar_url: saveAv,
                    file_name: String(knownLocal).replace(/\.jsonl$/i, ''),
                    chat: [{ user_name: 'unused', character_name: 'unused', create_date: headerObj.create_date || new Date().toISOString(), last_mes: headerObj.last_mes || new Date().toISOString(), chat_metadata: headerObj.chat_metadata || {} }].concat(merged),
                    force: true,
                }),
            });
            if (res.ok) {
                // 若在 /api/chats/save 往返期间用户已切换聊天/角色或归属已被他卡改属，严禁污染新会话的内存、DOM 与同步状态！
                if (token && token.isCancelled()) return { cancelledAfterSave: true };
                if (accessGuard && typeof accessGuard.postWrite === 'function') {
                    try {
                        const acc2 = await accessGuard.postWrite();
                        if (!acc2 || !acc2.allowed) return { accessDeniedAfterSave: true, message: acc2 && acc2.message };
                    } catch (accErr2) {
                        return { accessDeniedAfterSave: true, message: (accErr2 && accErr2.message) || String(accErr2) };
                    }
                    if (token && token.isCancelled()) return { cancelledAfterSave: true };
                }
                settings.lastCloudSha[cloudPath] = cloud.sha;
                __csMarkChatSynced(cloudPath);   // ★0.13.47：补楼成功后 本地==云端 ⇒ 同步点（否则刚导入完会显"本地新"）
                // 🔁 DOM 刷新 + 正则美化即时生效（不整体 reload）：若补的正是「当前正打开的聊天」且非群，
                //   云端新楼并入内存 chat 数组后——
                //   ① 酒馆助手 refreshOneMessage 逐楼重渲染(其渲染管线【含 Regex 美化】, 参考余温工具箱同款通道)
                //   ② 兜底 redisplayChat 局部重绘 + 对每条新楼 emit MESSAGE_EDITED 强制正则扩展重放
                //   TT 端同样执行(不再跳过): TT 为 ST 同构 fork, 这些 API 都在; 手机有酒馆助手则走①
                try {
                    const curFile = currentChatFileName();
                    const c = ctx();
                    const liveAv = __stemOf(c.characters?.[c.characterId]?.avatar);
                    if ((!token || !token.isCancelled()) && !c.groupId && curFile && curFile === knownLocal && liveAv === __stemOf(avatar) && Array.isArray(c.chat)) {
                        // fullRebuild: 中间楼缺失按云端全量重建内存(否则只追加尾部会与磁盘不一致); 0.12.69 全量重建必须传云端全部消息,
                        //   旧代码传 newOnes(仅缺失楼)导致本地原有楼被清空(复现: 删1楼后内存 2→1 楼)
                        const isFullRebuild = (merged === cloudMsgs);
                        const merged_info = mergeOpenChatTail(c.chat, isFullRebuild ? cloudMsgs : newOnes, isFullRebuild);
                        // ★0.13.48：追加路径 + 本次把第 0 楼换成了云端那份 ⇒ 内存同一楼跟着换
                        //   （不换的话：界面/内存与刚写好的文件不一致，且下一次 saveChat 会把磁盘上换好的开场白又盖回旧的）
                        let greetMemSwapped = false;
                        if (!isFullRebuild && greetReplaced) greetMemSwapped = __csAdoptCloudGreeting(c.chat, localMsgs, cloudMsgs);
                        if (merged_info && merged_info.appended > 0) {
                            if (isFullRebuild) {
                                // 0.12.70 全量重建(中间删楼): 内存已按云端重建——addOneMessage 只适合"追加新楼", 整体重建必须重绘整个楼层
                                if (typeof displayPastChats === 'function') { try { await displayPastChats(); } catch (e2) { console.warn('[chat-sync] displayPastChats 重绘失败', e2); } }
                                else if (typeof __stCompat.redisplayChat === 'function') { try { await redisplayChat({ fade: false }); } catch (e2) { console.warn('[chat-sync] redisplay 重绘失败', e2); } }
                                else { try { await reloadCurrentChat(); } catch (e2) { console.warn('[chat-sync] reload 兜底失败', e2); } }
                                for (let mi = 1; mi < (c.chat || []).length; mi++) { try { eventSource.emit(event_types.MESSAGE_EDITED, mi - 1); } catch { } }
                            } else {
                                // 0.12.68 追加新楼: 新楼必须先【创建 DOM】才可见——addOneMessage 官方管道(真机验证+1可显示)
                                const c2 = ctx();
                                const canOne = !!(c2 && typeof c2.addOneMessage === 'function');
                                if (canOne) {
                                    for (const m of newOnes) { try { await c2.addOneMessage(m, true); } catch (e2) { console.warn('[chat-sync] addOneMessage 渲染失败', e2); } }
                                } else {
                                    const TH = window.TavernHelper;
                                    const thOk = !!(TH && typeof TH.refreshOneMessage === 'function');
                                    const canRedisplay = (typeof __stCompat.redisplayChat === 'function');
                                    if (thOk) {
                                        for (let mi = merged_info.startIndex; mi < c.chat.length; mi++) { try { await TH.refreshOneMessage(mi); } catch (e2) { console.warn('[chat-sync] refreshOneMessage 失败', mi, e2); } }
                                    } else if (canRedisplay) {
                                        await redisplayChat({ startIndex: merged_info.startIndex, fade: false });
                                        for (let mi = merged_info.startIndex; mi < c.chat.length; mi++) { try { eventSource.emit(event_types.MESSAGE_EDITED, mi - 1); } catch { } }
                                    } else {
                                        try { await reloadCurrentChat(); } catch (e2) { console.warn('[chat-sync] reloadCurrentChat 兜底失败', e2); }
                                    }
                                }
                            }
                            // 0.12.77 补入楼即时正则美化(全量重建=全部消息 / 追加=newOnes)——addOneMessage/displayPastChats 建 DOM 后补 messageFormatting
                            try { await __csBeautifyFloors(isFullRebuild ? (c.chat || []).filter((m) => m && typeof m === 'object' && m.mes !== undefined) : newOnes); } catch (e2) { }
                            // ★0.13.48：第 0 楼被换过 ⇒ 重绘第 0 楼（尽力而为：酒馆助手全管线 → messageFormatting 覆写；都不行也不报错——文件与内存已经是新的）
                            if (greetMemSwapped) {
                                try {
                                    const TH0 = window.TavernHelper;
                                    if (TH0 && typeof TH0.refreshOneMessage === 'function') { await TH0.refreshOneMessage(0); }
                                    else {
                                        const el0 = document.querySelector('.mes[mesid="0"]');
                                        const tEl0 = el0 && el0.querySelector('.mes_text');
                                        const fmt0 = (typeof __stCompat !== 'undefined' && __stCompat && typeof __stCompat.messageFormatting === 'function') ? __stCompat.messageFormatting : null;
                                        if (tEl0 && fmt0 && c.chat[0]) {
                                            tEl0.innerHTML = fmt0(String(c.chat[0].mes || ''), c.chat[0].name || '', !!c.chat[0].is_system, !!c.chat[0].is_user, 0);
                                            try { eventSource.emit(event_types.MESSAGE_EDITED, 0); } catch { }
                                        }
                                    }
                                } catch (e2) { console.warn('[chat-sync] 第 0 楼重绘失败(忽略)', e2); }
                            }
                            try { scrollChatToBottom({ waitForFrame: true }); } catch (e3) { }
                            console.log(`[chat-sync] 补入 ${merged_info.appended} 楼(刷新:${isFullRebuild ? '全量重绘' : 'addOneMessage'}${isFullRebuild ? ',全量重建' : ''})`);
                        }
                    }
                } catch (e) { console.warn('[chat-sync] 补楼刷新失败(忽略)', e); }
                return { added: newOnes.length, localCount: __csFloorCount(localMsgs) }; // 0.12.76 localCount 用楼层口径(排除开场白)
            }
            console.warn('[chat-sync] 拉取补楼写回失败', knownLocal, res.status);
            return null;
        } catch (e) { console.warn('[chat-sync] 拉取补楼异常', e); return null; }
    }

    // 从云端拉取某个角色的聊天 → 增量：只拉新增/有更新的；并把最新那份直接加载进当前聊天窗口楼层
    // 增量判断：settings.lastCloudSha[云端路径] 记录上次拉取/上传时该文件云端 sha。
    //   云端 sha === 记忆 → 本机已是最新 → 跳过；否则导入并更新记忆。
    //   若某路径无记忆（以前没拉过）→ 视为新增 → 拉取。
    async function pullCharacterChats(charName) {
        const base = `sync/${charName}/chats`;
        const avatar = ctx().characters?.[ctx().characterId]?.avatar || '';
        // 优先直接数云端目录（权威，不看可能过期的清单）；为空再回退旧 chat-list.json（兼容未升级设备写入的清单）
        let fileNameList = await listCloudChatFiles(charName).catch(() => []);
        if (!fileNameList.length) {
            try {
                const listCloud = await Gitee.getText(`sync/${charName}/chat-list.json`);
                if (listCloud) {
                    const parsed = JSON.parse(listCloud.content);
                    if (Array.isArray(parsed.files)) fileNameList = parsed.files;
                }
            } catch { /* 清单损坏则忽略 */ }
        }

        if (fileNameList.length === 0) {
            // 没有清单 → 回退：只处理当前打开的聊天文件
            const cur = currentChatFileName();
            if (cur) fileNameList = [cur];
        }
        const pullToken = __syncEngine.createCancellationToken();
        // 0.13.0 卡级归属：同名多卡时只拉属于当前这张卡的聊天；严禁在读取归属失败时降级“不过滤继续”导致串卡！
        if (fileNameList.length && avatar) {
            try {
                const cid = await __cardIdForAvatar(charName, avatar, { strict: true });
                fileNameList = await __filterChatsForCard(charName, fileNameList, cid, avatar);
            } catch (e) {
                toastr.error(`核实「${charName}」同名卡聊天归属失败，已停止导入以防串卡：${(e && e.message) || e}`);
                return;
            }
        }
        if (fileNameList.length === 0) { toastr.info(`云端没有 ${charName} 的聊天`); return; }

        let importedCount = 0, skipped = 0;
        const unread = [];
        const greetConflicts = [];   // ★0.13.48-v2：开场白不是同一版（两边都已有楼层）的条目 —— 不静默：点名 + 留待用户逐条定夺
        const otherDiverged = [];    // ★0.13.48-v2：其余真分叉（各有各的楼层）—— 不静默但不弹框：点名一句"没自动动"
        let lastImportedFileName = null; // 最新成功导入的文件名（用于直接加载进当前楼层）
        let i = 0;
        const localNames = new Set((ctx().characters?.[ctx().characterId] ? await getCharChatFileNames(charName, avatar) : []).map((x) => x.file_name));
        // 拉取提速：1 个请求拿全部云端 sha → 与上次同步一致的文件直接跳过（不再逐个全量下载比对）
        const shaMap = await cloudShaMap(base);
        for (const fileName of fileNameList) {
            i++;
            if (fileNameList.length > 1) { setStatus(`正在下载角色「${charName}」聊天：${i}/${fileNameList.length}…`); showBusy(i, fileNameList.length, `下载 ${charName}`, fileName); }
            const p = `${base}/${fileName}`;
            const cloudSha = shaMap.get(manifestPathOf(p)) || shaMap.get(p); // 分段聊天以 manifest sha 为指纹
            // 云端没变 且 (本地无绑定 或 本地文件还在) → 无新东西可拉。
            // ⚠️ 本地绑定存在但文件没了 = 用户可能误删整条聊天 → 不跳过，走比对恢复
            const known0 = localNameOf(charName, p);
            if (cloudSha && settings.lastCloudSha[p] === cloudSha && known0 && localNames.has(known0)) { skipped++; continue; }
            // 本地已有 → 智能取回(只下载指纹不同的段); 没有 → 全量
            const knownLocal0 = localNameOf(charName, p);
            let cloud;
            try {
                const local = knownLocal0 && localNames.has(knownLocal0)
                    ? await readLocalChatMsgs(avatar, knownLocal0).catch(() => null) : null;
                cloud = local?.length ? await getCloudChatSmart(p, local) : await getCloudChat(p);
                if (!cloud) throw new Error('云端找不到已列出的聊天');
            } catch (error) {
                unread.push(fileName);
                console.warn('[chat-sync] 跳过无法完整读取的聊天', fileName, error);
                continue;
            }
            // 本地已有该聊天：先做内容级判断——“云端比本地多”则补回本地(恢复误删/少楼)，否则已最新跳过
            const knownLocal = localNameOf(charName, p);
            if (knownLocal && localNames.has(knownLocal)) {
                // 读本地 vs 云端，云端 ⊇ 本地(cloud_superset) → 把云端新楼层补进本地；写前/写后再次核实归属防并发串卡
                const batchGuard = {
                    preWrite: () => __ensureChatAccessForCard(charName, fileName, avatar, 'write'),
                    postWrite: () => __ensureChatAccessForCard(charName, fileName, avatar, 'read'),
                };
                const merged = await pullMergeCloudSuperset(avatar, knownLocal, cloud, p, pullToken, batchGuard);
                if (merged && (merged.cancelled || merged.cancelledAfterSave || merged.accessDenied || merged.accessDeniedAfterSave)) { skipped++; continue; }
                if (merged && merged.cloudOlder) { settings.lastCloudSha[p] = cloud.sha || cloudSha; skipped++; continue; }   // ★0.13.62：云端只有开场白 ⇒ 当"已最新"跳过
                if (merged && merged.diverged) {
                    // ★0.13.48-v2：diverged 不静默 —— 开场白冲突档单独点名（请用户逐条选）；其余真分叉也点名一句。
                    //   都不记"已比对"备忘录 ⇒（开场白冲突档）下次拉取还会提示，不会被 sha 相同悄悄跳过。
                    if (merged.greetConflict) { greetConflicts.push(knownLocal); skipped++; continue; }
                    otherDiverged.push(knownLocal);
                    settings.lastCloudSha[p] = cloud.sha || cloudSha; // 真分叉照旧记 sha（免下载；云端没变就不重复报）
                    skipped++;
                    continue;
                }
                settings.lastCloudSha[p] = cloud.sha || cloudSha; // 本次已完整比对过 → 记 sha，下次免下载
                if (merged) {
                    importedCount++;
                    lastImportedFileName = knownLocal; // 补过楼的文件可当作最新
                } else {
                    skipped++;
                }
                continue;
            }
            // 补 ST 标准 jsonl header（首行须含 user_name/name/chat_metadata 否则导入报 Unsupported JSONL）
            const jsonlContent = ensureChatJsonlHeader(cloud.content, ctx().name1, ctx().name2);
            const blob = new Blob([jsonlContent], { type: 'application/octet-stream' });
            const file = new File([blob], `import-${i}.jsonl`, { type: 'application/octet-stream' });
            const formData = new FormData();
            formData.set('file_type', 'jsonl');
            formData.set('avatar', file);
            formData.set('avatar_url', ctx().characters[ctx().characterId]?.avatar || '');
            formData.set('user_name', ctx().name1);
            formData.set('character_name', ctx().name2);
            const importFn = ctx().groupId ? importGroupChat : importCharacterChat;
            const result = await importFn(formData, { refresh: false });
            if (result.length) {
                importedCount++;
                settings.lastCloudSha[p] = cloud.sha; // 记下这次拉取的云端 sha，下次相同则跳过
                lastImportedFileName = result[result.length - 1]; // 取导入后实际文件名
                setLocalName(charName, p, lastImportedFileName); // 绑定 云路径↔本地导入名（收敛关键）
                // ★0.13.59：先绑定再打同步点 —— __csMarkCloudMsgShaAsync 靠 syncMap 找本地文件，顺序反了就算不出"只算消息"的指纹，
                //   于是导入过的聊天永远缺这一层锚点 ⇒ ST 重存文件后徽章只能拿整文件 sha 比 ⇒ 假「本地新」。
                __csMarkChatSynced(p);   // ★0.13.47：新导入的本地文件=云端内容 ⇒ 同步点
            }
        }
        saveSettingsDebounced();
        const __pullHead = `✅ 已下载 ${charName} 的聊天：新增/更新 ${importedCount} 个${skipped ? `，已最新跳过 ${skipped} 个` : ''}`;
        if (unread.length) toastr.warning(`有 ${unread.length} 条聊天未能完整读取，已跳过：${csShortList(unread)}`);
        if (greetConflicts.length) {
            // ★0.13.48-v2：不静默 —— 带警示色点名（措辞只说明"没自动动"，让用户逐条选）
            toastr.warning(`${__pullHead}，⚠ ${greetConflicts.length} 条开场白不是同一版（两边都已经聊过、没自动动）：${csShortList(greetConflicts)}——请点「导入至当前聊天」逐条选一份`);
        } else {
            toastr.success(__pullHead);
        }

        // 把最新成功导入的聊天直接加载进当前聊天窗口楼层（替换当前显示）
        // 注意：仅普通酒馆(ST)走 reloadCurrentChat——TT 上 chat 文件是旧 shim 可能没真正落盘到 Rust 认的目录，
        // reload 会触发 get_chat_payload_path 找不到文件报 "Failed to get chat payload path … Chat not found"。
        // TT 走 openCharacterChat（= 用户手动「点选」那条记录）：设 .chat 指向真实导入文件 + getChat 载入 + 落盘，不会碰幻影名。
        if (lastImportedFileName && !ctx().groupId) {
            const isTtPull = Boolean(window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__);
            try {
                if (!isTtPull) {
                    const filenameNoExt = String(lastImportedFileName).replace(/\.jsonl$/i, '');
                    const cIdx = ctx().characterId;
                    if (cIdx !== undefined && ctx().characters?.[cIdx]) {
                        ctx().characters[cIdx].chat = filenameNoExt;
                        await reloadCurrentChat();
                        toastr.success('已将最新聊天加载到当前楼层');
                    }
                } else {
                    await loadImportedChat(lastImportedFileName, ctx().characterId);
                }
            } catch (e) { console.warn('[chat-sync] 加载最新聊天到楼层失败', e); }
        }
    }

    // 拉取当前角色：先确保本地有卡，再拉聊天
    async function pullCurrentCharacter() {
        const __lockTok = __csTryBusy('op_1622');
        if (!__lockTok) { toastr.warning('已有同步在进行中，本次跳过，稍后再试'); return; }
        try {
            const charName = currentCharName();
            if (!charName) { toastr.warning('当前没有打开的单人角色'); return; }
            await pullCharacterChats(charName);
        } finally { window.__csBusyBatch = ''; __csReleaseBusy(__lockTok); }
    }

    // ============ 单「当前聊天」粒度的上传/下载（需求2+3：与「全部聊天」区分） ============
    // 只处理当前打开的这一个聊天文件，不动角色其它聊天。
    // One digest predicts whether parallel reads will help. It never authorizes a write or skip.
    let lastChatRead = null;
    async function pushCurrentChat(tokenIn = null) {
        const initialBackend = __csCardBackendSig();
        const token = tokenIn || __syncEngine.createCancellationToken();
        const charName = currentCharName();
        if (!charName) { toastr.warning('当前没有打开的单人角色'); return false; }
        const localName = currentChatFileName();
        if (!localName) { toastr.warning('无法确定当前聊天'); return false; }
        const curAvatar = ctx().characters?.[ctx().characterId]?.avatar || '';
        const p = cloudPathOfLocal(charName, localName) || `sync/${charName}/chats/${localName.replace(/[\\\\/\\\\]/g, '_')}`;
        const cloudFileName = p.split('/').pop();
        // 锁外预扫冲突抉择（弹窗在拿锁前完成，避免弹窗持锁卡死其他同步）
        const chatText = await getChatContent(localName, charName, curAvatar);
        if (token.isCancelled()) return false;
        if (!chatText) { toastr.warning('读取当前聊天失败'); return false; }
        const localMsgs = parseJsonlMessages(chatText);
        if (!localMsgs.length) { toastr.info('当前聊天还没有读到消息，未上传。云端内容没有改变。'); return false; }
        // 同名多卡归属保护：写前核实云端该文件名是否归属当前卡（明确归他卡/查不清严禁读入覆盖或改属！）
        let preAccess;
        try {
            preAccess = await __ensureChatAccessForCard(charName, cloudFileName, curAvatar, 'read');
        } catch (accessErr) {
            toastr.warning(`核实同名卡聊天归属失败，已暂停本次上传：${(accessErr && accessErr.message) || accessErr}`);
            return false;
        }
        if (token.isCancelled()) return false;
        if (!preAccess.allowed) {
            toastr.warning(preAccess.message || '该云端聊天属于另一张同名角色卡，已跳过上传');
            return false;
        }
        const batch = Boolean(Gitee.isBatchCommitEnabled?.());
        const backend = initialBackend;
        const checkTarget = () => {
            if (token.isCancelled() || !Gitee.isBatchCommitEnabled?.() || backend !== __csCardBackendSig()) {
                throw new Error('聊天或同步目标已变化，已停止本次上传');
            }
        };
        const digest = await localChatDigest(chatText);
        if (token.isCancelled()) return false;
        const key = JSON.stringify([backend, curAvatar, p]);
        const predictChange = batch && !preAccess.multi && lastChatRead?.key === key && lastChatRead.digest !== digest;
        const pending = predictChange ? Gitee.captureBatchBase({scopedChat:true}).catch(() => null) : null;
        const current = batch ? { checkTarget, pending, indexPath: `sync/${charName}/cards.json` } : undefined;
        const confirmLocal = async (saved=false) => {
            const changed = () => token.isCancelled() || backend !== __csCardBackendSig();
            const moved = () => {
                if (!tokenIn) toastr.info(saved ? '原聊天已保存到云端。已切换聊天，未标记当前聊天为已同步。' : '已切换聊天，本次检查已停止。');
                return false;
            };
            if (changed()) return moved();
            let same = false;
            try {
                const latest = await getChatContent(localName, charName, curAvatar);
                same = Boolean(latest && await localChatDigest(latest) === digest);
            } catch { /* Never mark a failed local read as synced. */ }
            if (changed()) return moved();
            if (same && batch) lastChatRead = { key, digest };
            if (!same) toastr.info('同步期间本机聊天有变化，最新内容仍待同步');
            return same;
        };
        const cloud = await getCloudChat(p);
        if (token.isCancelled()) return false;
        const cloudMsgs = cloud ? parseJsonlMessages(cloud.content || '') : [];
        let decision = 'new';
        if (cloud) {
            // 0.12.43: 冲突弹窗互斥——已有冲突框在处理时, 新的自动跳过(新框会顶掉旧框, 旧框被解析为'取消'→误报'已取消上传')
            if (window.__csConflictBusy) { toastr.info('正在处理另一个冲突中，本次跳过（稍后会自动再试）'); return false; }
            window.__csConflictBusy = true;
            try { decision = await resolveUploadConflict(localMsgs, cloudMsgs, localName, null); }
            finally { window.__csConflictBusy = false; }
            if (decision === 'skip') { if (!await confirmLocal()) return false; __csMarkChatSynced(p); saveSettingsDebounced(); if (!tokenIn) toastr.info(`当前聊天「${localName}」已是最新，无需上传`); return true; }
            if (String(decision).startsWith('skip_cloud')) {
                const dn = Number(String(decision).split(':')[1] || 0);
                toastr.info(dn > 0
                    ? `检测到云端比本地多 ${dn} 层，本次上传已取消——请点「导入至当前聊天」取回云端新消息`
                    : '云端的最新一楼比你多了几个分支（同一楼的不同版本），本次上传已取消——要拿回来请点「导入至当前聊天」');
                return false;
            }
            if (decision === 'cancel') { toastr.info('已取消上传'); return false; }
        }
        if (token.isCancelled()) return false;
        const lockTok = __csTryBusy('pushCurrentChat');
        if (!lockTok) { toastr.warning('已有同步在进行中，本次跳过，稍后再试'); return false; }
        try {
            if (token.isCancelled()) return false;
            // 写正文前再次强制核实并通过 CAS 锁定归属，避免并发争用覆盖他卡聊天
            let writeAccess;
            try {
                writeAccess = await __ensureChatAccessForCard(charName, cloudFileName, curAvatar, 'write');
            } catch (accessErr) {
                toastr.warning(`锁定同名卡聊天归属失败，已取消本次上传：${(accessErr && accessErr.message) || accessErr}`);
                return false;
            }
            if (token.isCancelled()) return false;
            if (!writeAccess.allowed) {
                toastr.warning(writeAccess.message || '该云端聊天属于另一张同名角色卡，已取消本次上传');
                return false;
            }
            setStatus(`正在同步当前聊天…`);
            showBusy(0, 0, '上传当前聊天', localName, {mini:!!tokenIn,step:'正在上传聊天内容'});
            if (backend !== __csCardBackendSig()) throw new Error('已切换仓库，请重新上传');
            if (decision === 'save_elsewhere' && cloud) await saveCloudChatCopy(charName, p, cloud, curAvatar);
            const plan = !batch ? undefined : preAccess.multi || writeAccess.multi || decision === 'save_elsewhere'
                ? { checkTarget } : { ...current, indexSha: writeAccess.indexSha };
            let newSha;
            if (decision === 'new') {
                newSha = await putCloudChat(p, chatText, `sync chat ${localName}`, null, plan);
            } else {
                const headerObj = cloud ? parseHeader(cloud.content || chatText) : {};
                const text = buildCloudUploadText(localMsgs, cloudMsgs, headerObj, decision);
                newSha = await putCloudChat(p, text, `${decision === 'append' ? 'append' : 'sync chat'} ${localName}`, cloud, plan);
            }
            if (backend !== __csCardBackendSig()) {
                toastr.warning('已切换仓库，请核对原仓库中的聊天和列表。');
                return false;
            }
            settings.lastCloudSha[p] = newSha || settings.lastCloudSha[p];
            setLocalName(charName, p, localName);
            await upsertCloudChatList(charName, p.split('/').pop(), curAvatar);
            saveSettingsDebounced();
            setStatus('');
            if (!await confirmLocal(true)) return false;
            __csMarkChatSynced(p);
            saveSettingsDebounced();
            if (!tokenIn) toastr.success(`✅ 已同步当前聊天「${localName}」`);
            return true;
        } finally { hideBusy(); setStatus(''); __csReleaseBusy(lockTok); }
    }

    async function pullCurrentChat(tokenIn = null) {
        const token = tokenIn || __syncEngine.createCancellationToken();
        const lockTok = __csTryBusy('pullCurrentChat');
        if (!lockTok) { toastr.warning('已有同步在进行中，本次跳过，稍后再试'); return false; }
        try {
            if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
            const charName = currentCharName();
            if (!charName) { toastr.warning('当前没有打开的单人角色'); return false; }
            const localName = currentChatFileName();
            if (!localName) { toastr.warning('无法确定当前聊天'); return false; }
            const p = cloudPathOfLocal(charName, localName) || `sync/${charName}/chats/${localName.replace(/[\\\\/\\\\]/g, '_')}`;
            setStatus(`正在下载当前聊天…`);
            const pullStep = step => showBusy(0,0,'下载当前聊天',localName,{mini:!!tokenIn,step});
            pullStep('正在核对角色和聊天记录');
            // 本地是否已有该文件（修复：必须显式传入当前卡 avatar，防止同名多卡查错目录！）
            const c = ctx();
            const avatar = c.characters?.[c.characterId]?.avatar || '';
            const cloudFileName = p.split('/').pop();
            // 同名多卡归属保护：拉取前先核实归属，归他卡或查不清严禁读入或写入当前卡！
            let readAccess;
            try {
                readAccess = await __ensureChatAccessForCard(charName, cloudFileName, avatar, 'read');
            } catch (accessErr) {
                hideBusy(); setStatus('');
                toastr.warning(`核实同名卡聊天归属失败，已暂停导入：${(accessErr && accessErr.message) || accessErr}`);
                return false;
            }
            if (token.isCancelled()) { hideBusy(); setStatus(''); if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
            if (!readAccess.allowed) {
                hideBusy(); setStatus('');
                toastr.warning(readAccess.message || '该云端聊天属于另一张同名角色卡，已取消导入');
                return false;
            }
            const localHas = ((c.characters?.[c.characterId] ? await getCharChatFileNames(charName, avatar) : []) || []).some((x) => x.file_name === localName);
            if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
            const pullAccessGuard = {
                preWrite: () => __ensureChatAccessForCard(charName, cloudFileName, avatar, 'write'),
                postWrite: () => __ensureChatAccessForCard(charName, cloudFileName, avatar, 'read'),
            };
            let cloud;
            if (localHas) {
                const localMsgs = await readLocalChatMsgs(avatar, localName).catch(() => null);
                if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
                // 读完本地后复核归属：拦截读本地期间另一张同名卡抢先认领（claimEarly）！
                try {
                    const midAccess = await __ensureChatAccessForCard(charName, cloudFileName, avatar, 'read');
                    if (!midAccess.allowed) {
                        hideBusy(); setStatus('');
                        toastr.warning(midAccess.message || '该云端聊天已被另一张同名角色卡认领，已取消导入');
                        return false;
                    }
                } catch (midErr) {
                    hideBusy(); setStatus('');
                    toastr.warning(`复核同名卡聊天归属失败，已暂停导入：${(midErr && midErr.message) || midErr}`);
                    return false;
                }
                if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
                pullStep('正在从云端读取聊天');
                cloud = (Array.isArray(localMsgs) && localMsgs.length) ? await getCloudChatSmart(p, localMsgs) : await getCloudChat(p);
                if (cloud && cloud.partial) console.log('[chat-sync] 智能取回:', JSON.stringify(cloud.partial));
            } else {
                pullStep('正在从云端读取聊天');
                cloud = await getCloudChat(p);
            }
            if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
            if (!cloud) { if (!tokenIn) toastr.info('云端没有这条聊天，可以先在原设备上传'); return false; }
            if (localHas) {
                try { if (typeof c.saveChat === 'function') await c.saveChat(); } catch (e) { console.warn('[chat-sync] pull前保存失败', e); }
                if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
                pullStep('正在核对并合并本地记录');
                const merged = await pullMergeCloudSuperset(avatar, localName, cloud, p, token, pullAccessGuard);
                hideBusy(); setStatus('');
                if (merged && (merged.accessDenied || merged.accessDeniedAfterSave)) { toastr.warning(merged.message || '该云端聊天已被另一张同名角色卡认领，已取消导入'); return false; }
                if (merged && (merged.cancelled || merged.cancelledAfterSave)) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
                if (merged && merged.blocked) { toastr.warning('检测到可能正在生成，已暂停自动补楼（等生成结束再导入一次即可）'); return false; }
                if (merged && merged.cloudOlder) { if (!tokenIn) toastr.info('云端这份只有开场白（和你本地不是同一版），没有比你新的楼层——这次没动任何一边'); return true; }
                if (merged && merged.diverged) {
                    if (merged.greetConflict) {
                        const r = await __csImportDivergedDialog(charName, p, cloud, localName, merged.diff, '⚠️ 导入当前聊天时发现本机和云端的聊天内容不同');
                        if (r === 'skip_local') if (!tokenIn) toastr.info('已保留本地这份（云端未动）');
                    } else {
                        try {
                            const d0 = merged.diff || {};
                            const lN = (d0.localTail || []).length, cN = (d0.cloudTail || []).length;
                            const detail = (lN && cN) ? `两边从第 ${Number(d0.common || 0) + 1} 楼开始各写各的（本地多 ${lN} 楼、云端多 ${cN} 楼）`
                                : (lN ? `云端没有比你新的楼层（本地多 ${lN} 楼）` : (cN ? `本地没有比云端新的楼层（云端多 ${cN} 楼）` : '两边楼数一样但内容不同'));
                            if (!tokenIn || !lN || cN) toastr.info(`本地和云端这份内容不一样：${detail}。这次没有自动动任何一边`);
                        } catch {
                            toastr.info('本地和云端这份内容不一样（各有各的楼层），这次没有自动动任何一边');
                        }
                    }
                    return false;
                }
                if (merged && merged.branchMerged) { toastr.success(`✅ 已把云端那楼的 ${merged.branchMerged} 个版本并进来（楼层数不变，当前显示的是云端选的那一版）`); return true; }
                if (merged) { const nowN = __csFloorCount(ctx().chat); const localN = merged.localCount ?? 0; const addedN = Math.max(0, nowN - localN); toastr.success(`✅ 已从云端补回当前聊天 ${addedN} 楼（补回前本地 ${localN} 楼 → 当前 ${nowN} 楼）`); return true; }
                if (!tokenIn) toastr.info('当前聊天已是最新');
                return true;
            }
            // 本地没有该文件 → 导入为本地新聊天前同样通过 CAS 核实/锁定归属，防止与他卡认领竞态！
            if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
            try {
                const impAccess = await pullAccessGuard.preWrite();
                if (!impAccess || !impAccess.allowed) {
                    hideBusy(); setStatus('');
                    toastr.warning((impAccess && impAccess.message) || '该云端聊天已被另一张同名角色卡认领，已取消导入');
                    return false;
                }
            } catch (impErr) {
                hideBusy(); setStatus('');
                toastr.warning(`锁定同名卡聊天归属失败，已暂停导入：${(impErr && impErr.message) || impErr}`);
                return false;
            }
            if (token.isCancelled()) { if (!tokenIn) toastr.info('聊天已切换，本次没有导入'); return false; }
            pullStep('正在保存到本地聊天列表');
            const jsonlContent = ensureChatJsonlHeader(cloud.content, c.name1, c.name2);
            const blob = new Blob([jsonlContent], { type: 'application/octet-stream' });
            const file = new File([blob], `import-chat.jsonl`, { type: 'application/octet-stream' });
            const formData = new FormData();
            formData.set('file_type', 'jsonl');
            formData.set('avatar', file);
            formData.set('avatar_url', avatar);
            formData.set('user_name', c.name1);
            formData.set('character_name', c.name2 || charName);
            const importFn = c.groupId ? importGroupChat : importCharacterChat;
            const result = await importFn(formData, { refresh: false });
            if (result.length) {
                setLocalName(charName, p, result[0]);
                settings.lastCloudSha[p] = cloud.sha;
                __csMarkChatSynced(p);
                saveSettingsDebounced();
                hideBusy(); setStatus('');
                const isTtPull = Boolean(window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__);
                try {
                    if (token.isCancelled()) { toastr.success('已导入，保存在原角色的聊天列表'); return true; }
                    if (!isTtPull) {
                        const filenameNoExt = String(result[0]).replace(/\.jsonl$/i, '');
                        const cIdx = ctx().characterId;
                        if (cIdx !== undefined && ctx().characters?.[cIdx]) {
                            ctx().characters[cIdx].chat = filenameNoExt;
                            await reloadCurrentChat();
                            try { if (typeof displayPastChats === 'function') await displayPastChats(); } catch (e3) { console.warn('[chat-sync] displayPastChats 兜底失败', e3); }
                        }
                    } else {
                        await loadImportedChat(result[0], ctx().characterId);
                    }
                } catch (e) { console.warn('[chat-sync] 导入后加载楼层失败', e); }
                toastr.success('✅ 已从云端拉取当前聊天（已加载到当前楼层）');
                return true;
            }
            hideBusy(); setStatus('');
            toastr.error('当前聊天导入失败');
            return false;
        } finally { hideBusy(); setStatus(''); __csReleaseBusy(lockTok); }
    }


    function __cardFormFields(card) {
        const d = (card && card.data) || {};
        const pick = (k) => (d[k] !== undefined && d[k] !== null) ? d[k] : ((card && card[k] !== undefined && card[k] !== null) ? card[k] : '');
        const ext = (d.extensions && typeof d.extensions === 'object') ? d.extensions : ((card && card.extensions && typeof card.extensions === 'object') ? card.extensions : {});
        const dp = (ext.depth_prompt && typeof ext.depth_prompt === 'object') ? ext.depth_prompt : {};
        const out = {
            description: pick('description'), personality: pick('personality'), scenario: pick('scenario'),
            first_mes: pick('first_mes'), mes_example: pick('mes_example'),
            creator_notes: pick('creator_notes'), creatorcomment: pick('creatorcomment'),
            system_prompt: pick('system_prompt'), post_history_instructions: pick('post_history_instructions'),
            creator: pick('creator'), character_version: pick('character_version'),
            talkativeness: pick('talkativeness'), fav: pick('fav'), tags: pick('tags'),
            alternate_greetings: pick('alternate_greetings'),
            world: pick('world') || ext.world || '',
            depth_prompt_prompt: pick('depth_prompt_prompt') || dp.prompt || '',
            depth_prompt_depth: pick('depth_prompt_depth') || dp.depth,
            depth_prompt_role: pick('depth_prompt_role') || dp.role || '',
        };
        try { out.extensions = JSON.stringify(ext || {}); } catch { out.extensions = ''; }
        return out;
    }
    // ★0.13.39-①（TT 写卡形状；读数报告 TT-editprobe-读数.md V1b/V5b）：TT 的 /api/characters/edit 收 multipart 后按
    //   ST 同款 charaFormatData 重建整张卡 —— **数组字段发成"字符串"**时：alternate_greetings 被包成 [字符串]
    //   （4 条融合成 1 条 JSON 代码）、tags 被按逗号劈碎。实测**唯一保真**的发法 = 数组字段用 `名字[]` 逐项 append
    //   （V5b：ag 4/4 + tags 2/2）。本函数供 `__csApplyHeal` / `persistChatPointerStt` 两处 TT 分支共用
    //   （原来是两处各写一遍 append 循环 ⇒ 改一处能同时收两个口子）。
    function __csTtAppendField(fd, k, v) {
        if (Array.isArray(v)) {
            for (const x of v) { try { fd.append(k + '[]', String(x)); } catch { fd.append(k + '[]', ''); } }
            return;
        }
        fd.append(k, (v === undefined || v === null) ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
    }
    // ★0.13.39-②：把"被旧版本 TT 写卡融合/劈碎"的数组字段**精确**拆回（只在形状可证时才动，绝不猜）：
    //   值必须是**全字符串**数组、首元素以 `[` 开头且末元素以 `]` 结尾（可疑形态判据）、join 回来能 JSON.parse
    //   出**全非空字符串**数组（先试逗号 join = tags 劈碎的逆运算，再试直接拼接 = ag 融合的逆运算）。
    //   只认 alternate_greetings / tags（TT 分支唯一会弄坏的数组字段）。minLen 默认 2（单条形态见 __csUnsplitRepair 的对端口径）。
    function __csUnsplitArrayField(v, minLen) {
        const min = Math.max(1, Number(minLen) || 2);
        if (!Array.isArray(v) || !v.length || v.length > 64) return null;
        if (!v.every((x) => typeof x === 'string')) return null;
        const first = String(v[0]).trim(), last = String(v[v.length - 1]).trim();
        if (first.charAt(0) !== '[' || last.charAt(last.length - 1) !== ']') return null;
        for (const t of [v.join(','), v.join('')]) {
            let arr = null;
            try { arr = JSON.parse(String(t).trim()); } catch { continue; }
            if (!Array.isArray(arr) || arr.length < min || arr.length > 200) continue;
            if (!arr.every((x) => typeof x === 'string' && x.length > 0)) continue;
            return arr;
        }
        return null;
    }
    // 与对端（云端那份）对照后给出"该写回的值"；undefined = 不动（解析不同 / 云端也读不出来 / 不够可疑）。
    //   护栏：解析成功 + 全字符串非空 + **≥2 条**；只解析出 1 条时必须**与对端一致**才认
    //   （防"一条正常的备用开场白恰好长得像 [\"x\"]"被误拆）。
    function __csUnsplitRepair(localRaw, cloudRaw) {
        if (!Array.isArray(localRaw) || !localRaw.length) return undefined;
        const parsed = __csUnsplitArrayField(localRaw, 1);
        if (!parsed) return undefined;
        if (parsed.length >= 2) return parsed;
        // 只解析出 1 条：**只有"对端是完好的 1 条数组、且恰好等于解析结果"才认**（0.13.17 的 tags 口径）；
        //   两边同形（本地/云端都是这条"看起来像数组"的串）⇒ 一律不动（防把"一条正常的备用开场白恰好长得像 [\"x\"]"误拆）。
        if (Array.isArray(cloudRaw) && cloudRaw.length === 1 && typeof cloudRaw[0] === 'string'
            && cloudRaw[0] === parsed[0] && !__csUnsplitArrayField(cloudRaw, 1)) return parsed;
        return undefined;
    }
    // ── 0.13.17：「本机被清空的栏目」用云端那份补回来 ──────────────────────────────
    // 背景：≤0.13.14 导入角色时，写 .chat 指针的 /api/characters/edit 只发 10 个字段，ST 的
    //   charaFormatData() 据此重建整张卡 → 备用开场白 / 系统提示 / 末尾附加 / 绑定世界书 / 深度提示 /
    //   作者 / 版本 被清成空白（写入侧 0.13.15 已修，见 __cardFormFields）。已经导坏的那些卡得能修回来：
    //   导入时若本机这张卡有「空白栏位」而云端那份有内容 → 用云端补回（只填空）。
    // 安全边界：① 只填空，本机已有内容一律不动；② 只改本机，云端一个字节都不动（不上传）；
    //   ③ 只在导入路径（用户点「导入」）里做；两处逐字节相同时连云端都不下载。
    const __CS_HEAL_KEYS = ['alternate_greetings', 'system_prompt', 'post_history_instructions', 'creator', 'character_version', 'tags'];
    const __CS_HEAL_ZH = { alternate_greetings: '备用开场白', system_prompt: '系统提示', post_history_instructions: '末尾附加', creator: '作者', character_version: '卡版本', tags: '标签' };
    function __csEmptyish(v) { return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0); }
    function __csPickField(j, k) {
        const d = (j && j.data) || {};
        if (d[k] !== undefined && d[k] !== null) return d[k];
        return j ? j[k] : undefined;
    }
    // 本地卡 vs 云端卡 → 「本地空、云端有」的栏目清单（只认已知会被旧版本清空的那几项）
    function __csHealDelta(localJ, cloudJ) {
        const delta = {};
        if (!localJ || !cloudJ) return delta;
        for (const k of __CS_HEAL_KEYS) {
            if (__csEmptyish(__csPickField(localJ, k)) && !__csEmptyish(__csPickField(cloudJ, k))) delta[k] = __csPickField(cloudJ, k);
        }
        const lext = (localJ.data && localJ.data.extensions) || localJ.extensions || {};
        const cext = (cloudJ.data && cloudJ.data.extensions) || cloudJ.extensions || {};
        const cw = String(cext.world || '').trim();
        if (!String(lext.world || '').trim() && cw) delta.__world = cw;
        // 0.13.17 tags 修复 → ★0.13.39-② 推广成统一口径（alternate_greetings / tags 两键）：
        //   本地是"被旧版 TT 写卡融合/劈碎"的字符串数组、且形状可证 ⇒ 拆回（见 __csUnsplitRepair 的护栏）；
        //   云端是完好的数组 ⇒ 按"本地坏 + 云端好 ⇒ 用云端"；两边都融合且解析相同 ⇒ 写拆开的；解析不同 ⇒ 不动。
        for (const k2 of ['alternate_greetings', 'tags']) {
            const lv = __csPickField(localJ, k2), cv = __csPickField(cloudJ, k2);
            const rep2 = __csUnsplitRepair(lv, cv);
            if (rep2 === undefined) continue;
            // 云端是"好数组"（非融合形态且非空）⇒ 用云端那份（本地融合版读不出来，不能拿它当来源）
            const cloudGood = Array.isArray(cv) && cv.length > 0 && !__csUnsplitArrayField(cv, 2);
            delta[k2] = cloudGood ? cv : rep2;
        }
        const cdp = cext.depth_prompt || {};
        if (!String((lext.depth_prompt && lext.depth_prompt.prompt) || '').trim() && String(cdp.prompt || '').trim()) {
            delta.__depth = { prompt: cdp.prompt, depth: (Number.isFinite(Number(cdp.depth)) ? Number(cdp.depth) : 4), role: cdp.role || 'system' };
        }
        return delta;
    }
    // 「查过、确认无需补」的记性（免得每次「导入全部」都给每张已存在的卡白下一遍云端卡）
    // 键里带云端 sha：云端换过（别处重传了完好卡）→ 键变 → 会重新查一遍
    function __csHealMemoHit(entryId, cloudSha, localSha) { try { const m = settings.__csHealSeen || {}; return m[(entryId || 'legacy') + '|' + (cloudSha || '') + '|' + localSha] === 1; } catch { return false; } }
    function __csHealMemoSet(entryId, cloudSha, localSha) {
        try {
            settings.__csHealSeen = settings.__csHealSeen || {};
            settings.__csHealSeen[(entryId || 'legacy') + '|' + (cloudSha || '') + '|' + localSha] = 1;
            const ks = Object.keys(settings.__csHealSeen);
            if (ks.length > 400) for (const k of ks.slice(0, ks.length - 400)) delete settings.__csHealSeen[k];
            saveSettingsDebounced();
        } catch { /* 记不住最多下次多下一次 */ }
    }
    // 把 delta 写回本机卡（走 0.13.15 的字段补全，绝不清空别的栏位）；返回补回的栏目名（人话）
    async function __csApplyHeal(charName, avatar, delta) {
        const av = String(avatar).includes('.png') ? String(avatar) : String(avatar) + '.png';
        const cg = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: av }) });
        if (!cg.ok) return null;
        const card = await cg.json();
        let cur = null;
        try { cur = card && card.json_data ? JSON.parse(card.json_data) : null; } catch { cur = null; }
        if (!cur || typeof cur !== 'object') cur = JSON.parse(JSON.stringify(card || {}));
        cur.data = (cur.data && typeof cur.data === 'object') ? cur.data : {};
        cur.data.extensions = (cur.data.extensions && typeof cur.data.extensions === 'object') ? cur.data.extensions : {};
        const names = [];
        for (const k of Object.keys(delta)) {
            if (k === '__world') { cur.data.extensions.world = delta.__world; names.push('绑定世界书'); }
            else if (k === '__depth') { cur.data.extensions.depth_prompt = Object.assign({}, cur.data.extensions.depth_prompt || {}, delta.__depth); names.push('深度提示'); }
            else { cur.data[k] = delta[k]; if (cur[k] !== undefined) cur[k] = delta[k]; names.push(__CS_HEAL_ZH[k] || k); }
        }
        const F = __cardFormFields(cur);
        const body = {
            avatar_url: av, ch_name: cur.name || (card && card.name) || charName, name: cur.name || (card && card.name) || charName,
            chat: (card && card.chat) || '', json_data: JSON.stringify(cur), create_date: (card && card.create_date) || new Date().toISOString(),
        };
        for (const k of Object.keys(F)) {
            const v = F[k];
            body[k] = (v === undefined || v === null) ? '' : (Array.isArray(v) ? v : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
        }
        // ST 走 JSON body；TT 的 /edit 要 multipart（与 persistChatPointerStt 同一条已验证路径）
        const isTt = Boolean(window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__);
        let r;
        if (isTt) {
            const fd = new FormData();
            fd.append('avatar_url', av);
            fd.append('ch_name', body.ch_name);
            fd.append('name', body.name);
            fd.append('chat', body.chat);
            fd.append('json_data', body.json_data);
            fd.append('create_date', body.create_date);
            for (const k of Object.keys(F)) __csTtAppendField(fd, k, F[k]);   // ★0.13.39-①：数组走 `k[]` 逐项 append（TT 保真唯一发法）
            r = await fetch('/api/characters/edit', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: fd });
        } else {
            r = await fetch('/api/characters/edit', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        }
        if (!r.ok) { console.warn('[chat-sync] 补回栏目写卡失败', r.status); return null; }
        // 内存同步：徽章 / 世界书判断读的是内存里那张卡
        try {
            const c = getContext();
            const stem = String(avatar).replace(/\.png$/, '');
            const i = (c.characters || []).findIndex((x) => x && String(x.avatar || '').replace(/\.png$/, '') === stem);
            if (i >= 0) {
                const o = c.characters[i];
                o.data = Object.assign({}, o.data || {}, cur.data);
                for (const k of __CS_HEAL_KEYS) if (cur.data[k] !== undefined) o[k] = cur.data[k];
            }
        } catch { }
        return names;
    }
    // 0.13.17：按 **UTF-8** 正确解出卡 JSON。ST 自带的 extractDataFromPng() 是把 base64 解成 latin1 串直接
    //   JSON.parse（见 public/scripts/utils.js）→ 中文/emoji 全成乱码；插件此前只拿它算"指纹"（两端同法解码，
    //   比对仍自洽）所以没暴露。补回栏目要写**值**，必须用这个（否则补回去的中文是乱码）。
    function __csCardJsonFromPngUtf8(pngIn) {
        try {
            const u8 = pngIn instanceof Uint8Array ? pngIn : new Uint8Array(pngIn);
            if (!u8 || u8.length < 12 || u8[0] !== 0x89 || u8[1] !== 0x50) return null;
            const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
            let idx = 8;
            while (idx + 12 <= u8.length) {
                const len = dv.getUint32(idx);
                const name = String.fromCharCode(u8[idx + 4], u8[idx + 5], u8[idx + 6], u8[idx + 7]);
                const start = idx + 8;
                if (name === 'tEXt' && len > 6 && start + len <= u8.length) {
                    let z = -1;
                    for (let i = start; i < start + len; i++) { if (u8[i] === 0) { z = i; break; } }
                    if (z - start === 5 && String.fromCharCode(u8[start], u8[start + 1], u8[start + 2], u8[start + 3], u8[start + 4]) === 'chara') {
                        const b64 = new TextDecoder('latin1').decode(u8.subarray(z + 1, start + len));
                        const bin = atob(b64);
                        const bytes = new Uint8Array(bin.length);
                        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                        const j = JSON.parse(new TextDecoder('utf-8').decode(bytes));
                        if (j && typeof j === 'object') return j;
                    }
                }
                if (name === 'IEND') break;
                idx = start + len + 4;
            }
        } catch (e) { console.warn('[chat-sync] 读卡 JSON(UTF-8) 失败(当没有处理)', e); }
        return null;
    }
    // 导入时本机已有这张卡 → 查/补（返回补回的栏目名数组；无需补/读不出返回 null）
    async function __csHealHitCard(charName, avatar, entry) {
        try {
            const localB64 = await getCharacterCardB64(charName, avatar);
            if (!localB64) return null;
            const localSha = await __cardShaOfB64(localB64);
            if (entry && entry.sha && entry.sha === localSha) return null;                        // 两边逐字节同 → 不可能缺
            if (__csHealMemoHit(entry && entry.id, entry && entry.sha, localSha)) return null;    // 查过、确认不缺 → 不再重复下载
            const toU8 = (b64) => { const bin = atob(String(b64 || '').replace(/\s/g, '')); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
            const localJ = __csCardJsonFromPngUtf8(toU8(localB64));
            if (!localJ) return null;
            const cloudCard = await __cardGetSmart(__entryPath(charName, entry)).catch(() => null);
            if (!cloudCard || !cloudCard.b64) return null;
            const cloudJ = __csCardJsonFromPngUtf8(toU8(cloudCard.b64));
            const delta = __csHealDelta(localJ, cloudJ);
            if (!Object.keys(delta).length) { __csHealMemoSet(entry && entry.id, entry && entry.sha, localSha); return null; }
            return await __csApplyHeal(charName, avatar, delta);
        } catch (e) { console.warn('[chat-sync] 补回空白栏目失败(忽略)', e); return null; }
    }

    async function persistChatPointerStt(charName, cardAvatar, chatStem) {
        const stem = String(chatStem || '').replace(/\.jsonl$/i, '');
        try {
            const c = getContext();
            const av = String(cardAvatar || '').includes('.png') ? String(cardAvatar) : String(cardAvatar || '') + '.png';
            // 1) 拿完整卡对象（含 data.extensions 等全字段）
            let card = null;
            try {
                const cg = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: av }) });
                if (cg.ok) card = await cg.json();
            } catch {}
            // 2) 构筑 json_data：优先用后端返回的完整卡；TT/ST 用其 json_data/顶层字段即可
            const jsonData = card && card.json_data ? card.json_data
                : (card ? JSON.stringify(card) : (_ => { try { const i=(getContext().characters||[]).findIndex(x=>String(x.avatar||'').replace(/\.png$/,'')===String(cardAvatar||'').replace(/\.png$/,'')); return JSON.stringify(getContext().characters[i] || {}); } catch { return '{}'; } })());
            const name = card && card.name ? card.name : charName;
            const isTt = Boolean(window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__);
            let resp;
            if (isTt) {
                // TT：/edit 要 multipart
                const fd = new FormData();
                fd.append('avatar_url', av);
                fd.append('ch_name', name);
                fd.append('name', name);
                fd.append('chat', stem);
                fd.append('json_data', jsonData);
                fd.append('create_date', card && card.create_date || new Date().toISOString());
                // 0.13.15：字段补全（原来只发 10 个 → 重建卡时会清空备用开场白/系统提示/绑定世界书等）
                const F2 = __cardFormFields(card);
                for (const k of Object.keys(F2)) __csTtAppendField(fd, k, F2[k]);   // ★0.13.39-①：数组走 `k[]` 逐项 append（TT 保真唯一发法）
                resp = await fetch('/api/characters/edit', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: fd });
            } else {
                // ST：/edit 收 JSON body（endpoints/characters.js:1099 读 body.chat/body.json_data）
                const body = {
                    avatar_url: av, ch_name: name, name, chat: stem, json_data: jsonData,
                    create_date: (card && card.create_date) || new Date().toISOString(),
                };
                // 0.13.15：同一套字段补全（见 __cardFormFields 注释）
                const F1 = __cardFormFields(card);
                for (const k of Object.keys(F1)) {
                    const v = F1[k];
                    // 数组（tags / alternate_greetings）必须原样发：stringify 成字符串后 ST 只会当成"1 条"
                    body[k] = (v === undefined || v === null) ? '' : (Array.isArray(v) ? v : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
                }
                resp = await fetch('/api/characters/edit', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
            }
            // 内存同步
            // 0.13.0：avatar 优先——同名卡按名字先匹配会指到第一张（写错卡的 .chat 指针）
            const __av0 = String(cardAvatar || '').replace(/\.png$/, '');
            const idx = (getContext().characters || []).findIndex(x => __av0
                ? String(x.avatar || '').replace(/\.png$/, '') === __av0
                : (x.name || '') === charName);
            if (idx >= 0) getContext().characters[idx].chat = stem;
            if (resp.ok) { console.log(`[chat-sync] 已服务端持久化「${charName}」.chat → ${stem}`); return true; }
            console.warn('[chat-sync] /api/characters/edit 持久化 .chat 失败', resp.status);
            return false;
        } catch (e) { console.warn('[chat-sync] 持久化 .chat 异常(忽略)', e); return false; }
    }


    async function __csExecuteWorldbookPlanGroups(resolvedWorldItems, opts = {}) {
        const worldGroups = new Map();
        for (const item of (resolvedWorldItems || [])) {
            if (!worldGroups.has(item.targetKey)) worldGroups.set(item.targetKey, []);
            worldGroups.get(item.targetKey).push(item);
        }
        const needCharConfirm = Boolean(opts.needCharConfirm);
        const confirmFn = typeof opts.confirmWorldOverwrite === 'function' ? opts.confirmWorldOverwrite : null;
        const promptMemory = (opts && opts.worldPromptMemory instanceof Map) ? opts.worldPromptMemory : null;
        const failedByChar = new Map(); // charName -> string[]
        const errors = [];
        let importedAny = false;
        let failedAny = false;
        let canceledAny = false;
        let baselineDirty = false;
        const markGroupFail = (groupItems, msg) => {
            failedAny = true;
            errors.push(msg);
            for (const it of groupItems) {
                if (!failedByChar.has(it.charName)) failedByChar.set(it.charName, []);
                const arr = failedByChar.get(it.charName);
                if (!arr.includes(msg)) arr.push(msg);
            }
        };

        for (const [, groupItems] of worldGroups.entries()) {
            const firstItem = groupItems[0];
            const distinctContents = new Set(groupItems.map((it) => it.stableContent));
            if (distinctContents.size > 1) {
                const charList = [...new Set(groupItems.map((it) => it.charName))].join('、');
                let heldLocalSha = '__conflict_hold__';
                try {
                    const curLocal = await __csReadHostWorld(firstItem.targetName, { syncCache: false });
                    if (curLocal.status === 'ok') {
                        heldLocalSha = await gitBlobSha(new TextEncoder().encode(curLocal.text));
                    }
                } catch { }
                for (const it of groupItems) {
                    __csSetWorldConflictHold(it.charName, it.cardId, firstItem.targetName, heldLocalSha);
                    if (it.entryWorldName && it.entryWorldName !== firstItem.targetName) {
                        __csSetWorldConflictHold(it.charName, it.cardId, it.entryWorldName, heldLocalSha);
                    }
                }
                baselineDirty = true;
                markGroupFail(
                    groupItems,
                    `多个角色/卡（${charList}）同时指向本机世界书「${firstItem.targetName}」但云端内容不同，已保留本地原书与各角色原基线（请改用「导入选中角色」单独导入）`
                );
                continue;
            }
            const wName = firstItem.targetName;
            const wText = firstItem.wText;
            let itemFailed = false;
            try {
                let preReadForChar = null;
                let expectedLocalForChar = null;
                let alreadySameOnDisk = false;
                if (needCharConfirm) {
                    preReadForChar = await __csReadHostWorld(wName, { syncCache: false });
                    if (preReadForChar.status === 'unconfirmed') {
                        itemFailed = true;
                        markGroupFail(groupItems, `导入世界书「${wName}」前无法确认本机状态（${preReadForChar.reason}），已停止操作以保护本地数据`);
                    } else if (preReadForChar.status === 'ok') {
                        if (__csWorldContentMatchesExpected(preReadForChar.data, wText)) {
                            alreadySameOnDisk = true;
                            __csSyncWorldInfoCache(wName, preReadForChar.data);
                        } else {
                            const memKey = `${firstItem.targetKey}::${jsonStableString(preReadForChar.data)}::${firstItem.stableContent}`;
                            let allowOverwrite;
                            if (promptMemory && promptMemory.has(memKey)) {
                                allowOverwrite = promptMemory.get(memKey);
                            } else {
                                allowOverwrite = confirmFn
                                    ? await confirmFn({
                                        charName: firstItem.charName,
                                        worldName: wName,
                                        cardIds: groupItems.map((x) => x.cardId),
                                        localData: preReadForChar.data,
                                        cloudData: firstItem.cloudData,
                                    })
                                    : await csConfirm('⚠ 覆盖角色关联世界书', `本地已存在内容不同的关联世界书「${escapeHtml(wName)}」，确定用云端版本覆盖吗？`);
                                if (promptMemory) promptMemory.set(memKey, Boolean(allowOverwrite));
                            }
                            if (!allowOverwrite) {
                                canceledAny = true;
                                itemFailed = true;
                                markGroupFail(groupItems, `已取消覆盖角色关联世界书「${wName}」，保留本地原书与原基线`);
                            } else {
                                expectedLocalForChar = preReadForChar.data;
                            }
                        }
                    }
                }
                if (!itemFailed) {
                    let confirmedOk = alreadySameOnDisk;
                    if (!alreadySameOnDisk) {
                        const impRes = await __csImportHostWorldAtomic(wName, wText, {
                            ...(preReadForChar ? { preRead: preReadForChar } : {}),
                            ...(expectedLocalForChar ? { expectedLocalData: expectedLocalForChar } : {}),
                        });
                        if (impRes.ok) {
                            confirmedOk = true;
                        } else {
                            itemFailed = true;
                            markGroupFail(groupItems, impRes.error || `世界书「${wName}」导入核验未通过`);
                        }
                    }
                    if (confirmedOk) {
                        importedAny = true;
                        for (const it of groupItems) {
                            if (it.pulledSha) {
                                settings.lastCloudSha[it.fullCloudPath] = it.pulledSha;
                                __csSetWorldBaselineSha(it.charName, it.cardId, wName, it.pulledSha);
                                if (it.entryWorldName && it.entryWorldName !== wName) {
                                    __csSetWorldBaselineSha(it.charName, it.cardId, it.entryWorldName, it.pulledSha);
                                }
                                baselineDirty = true;
                            }
                        }
                    }
                }
            } catch (e) {
                markGroupFail(groupItems, `世界书「${wName}」导入异常：${String((e && e.message) || e)}`);
                console.warn('[chat-sync] 世界书导入失败', e);
            }
        }
        if (baselineDirty) {
            try {
                if (typeof saveSettings === 'function') await saveSettings();
                else saveSettingsDebounced();
            } catch { }
        }
        return { importedAny, failedAny, canceledAny, errors, failedByChar };
    }

    async function importCharFromCloud(charName, opts = {}) {
        // opts.noJump=true 表示「只导入不跳转」（批量导入时用：不切换当前角色、不加载聊天进窗口）
        if (!csConfigured()) { toastr.error('请先配置'); return; }
        toastr.info(`开始从云端导入角色「${charName}」…`);

        // 1) 角色卡（0.13.0 卡级 + Round 20 严格单卡目标范围校验）：
        //    · 显式区分 targetScope：'all'（整包）/ 'card_id'（指定卡ID）/ 'avatar'（本地卡面）/ 'legacy_single'（旧单卡）；
        //    · 单卡身份无法在本次权威 idxCloud 中唯一确认（未匹配、重复绑定、指定ID已删、旧单卡已升级多卡）时，
        //      必须在导卡、修补、导书、导聊天前立即中止并提示重选，严禁扩大为全选导入！
        let cardImported = false;
        let cardReused = false; // 本地已有该卡 → 复用（不是失败）
        let cardAvatar = '';    // 聊天导入要落到哪张卡（多卡时取主卡/第一张）
        let importedAny = 0, reusedAny = 0; const failedCards = []; const healedCards = [];
        const __wRefByCard = new Map(); // 按 cardId 精确配对每张卡的本地/卡面世界书引用，严禁跨卡串用！
        // 统一权威来源判定：直读 cards.json（读取异常直接报错不回退老路径）；
        // - idxCloud !== null 且 cards.length === 0：版本化空索引权威宣告“无卡”，即便存在残留 character.png / 分块镜像也严禁导入！
        // - idxCloud === null（404）：真无索引单卡老用户，兼容读取 character.png。
        const idxCloud = await __cardsLoad(charName, true, { strict: true });
        const cloudCards = (idxCloud && Array.isArray(idxCloud.cards)) ? idxCloud.cards.slice() : [];
        if (idxCloud && !cloudCards.length) {
            console.warn('[chat-sync] 云端该角色版本化索引为空（已清空），跳过导入且不回退读取残留镜像', charName);
            return { skippedNoCloud: true };
        }
        const targetScope = (opts && opts.targetScope)
            || (opts && opts.legacy ? 'legacy_single'
                : (opts && opts.cardId ? 'card_id'
                    : (opts && opts.avatar ? 'avatar' : 'all')));
        const failTargetScope = (msg) => {
            toastr.warning(`⚠️ ${msg}`);
            return {
                ok: false,
                partial: true,
                targetMismatch: true,
                importedCount: 0,
                worldImported: false,
                worldImportFailed: false,
                worldError: msg,
            };
        };
        let targets = [];
        if (targetScope === 'legacy_single') {
            if (idxCloud && cloudCards.length) {
                return failTargetScope(`云端角色「${charName}」已升级为多卡索引，原单卡勾选项已过期，请刷新列表后重新选择对应角色卡`);
            }
            targets = [{ id: '', file: 'character.png', legacy: true }];
        } else if (targetScope === 'card_id') {
            if (!idxCloud || !cloudCards.length) {
                return failTargetScope(`云端角色「${charName}」的索引已不存在，指定角色卡（${opts.cardId || ''}）无法定位，请刷新列表后重选`);
            }
            const hitCard = cloudCards.find((e) => e && e.id === opts.cardId);
            if (!hitCard) {
                return failTargetScope(`云端角色「${charName}」中已找不到指定角色卡（${opts.cardId || ''}），请刷新列表后重选`);
            }
            targets = [hitCard];
        } else if (targetScope === 'avatar') {
            if (idxCloud && cloudCards.length) {
                const strictCid = await __cardIdForAvatar(charName, opts.avatar, { strict: true, idx: idxCloud });
                if (!strictCid) {
                    return failTargetScope(`本地卡面「${__stemOf(opts.avatar)}」无法唯一匹配云端角色卡（可能未绑定、存在重复绑定或云端已变更），已停止导入，请重新配对或刷新列表重选`);
                }
                const hitCard = cloudCards.find((e) => e && e.id === strictCid);
                if (!hitCard) {
                    return failTargetScope(`本地卡面「${__stemOf(opts.avatar)}」绑定的云端角色卡（${strictCid}）已不存在，请刷新列表后重选`);
                }
                targets = [hitCard];
            } else {
                // 真无索引旧单卡：本地若已有多张同名卡则无法唯一对应单一旧单卡，须停止提示重选
                if (__cardsNamed(charName).length > 1) {
                    return failTargetScope(`本地存在多张同名角色「${charName}」且云端无多卡索引，无法唯一对应本地卡面「${__stemOf(opts.avatar)}」，已停止导入`);
                }
                targets = [{ id: '', file: 'character.png', legacy: true }];
            }
        } else {
            // targetScope === 'all'（整包导入 / 明确整角色范围）
            targets = cloudCards.length
                ? cloudCards.slice()
                : [{ id: '', file: 'character.png', legacy: true }];
        }
        for (const entry of targets) {
            const entryCardKey = entry.legacy ? '__single__' : String((entry && entry.id) || '');
            const label = `${charName}${entry.hint ? '（卡面 ' + __stemOf(entry.hint) + '）' : ''}`;
            // 本机已有这张卡？(绑定命中 / 内容 sha 命中) → 不重复导入（避免生成"复制卡"）
            const localHit = await __localCardForEntry(charName, entry, cloudCards.length);
            if (localHit) {
                reusedAny++;
                if (!cardAvatar) cardAvatar = __stemOf(localHit.avatar);
                try { const __w0 = String((localHit.data && localHit.data.extensions && localHit.data.extensions.world) || '').trim(); if (__w0 && !__wRefByCard.has(entryCardKey)) __wRefByCard.set(entryCardKey, __w0); } catch { }
                // 0.13.17：本地已有 ≠ 什么都不做——旧版本（≤0.13.14）导入会把卡里若干栏位清成空白，
                //   这里顺手把「本机空、云端有」的栏目补回来（只填空；只改本机，不上传、不动云端）
                const __healed = await __csHealHitCard(charName, localHit.avatar, entry);
                if (__healed && __healed.length) healedCards.push(`${label}：${__healed.join('、')}`);
                console.log(`[chat-sync] 本地已有「${label}」(${localHit.avatar})，跳过卡导入（不会生成复制卡）${__healed && __healed.length ? '，已补回：' + __healed.join('、') : ''}`);
                continue;
            }
            const cardCloud = await __cardGetSmart(__entryPath(charName, entry));
            try {
                if (cardCloud && cardCloud.b64) {
                    const __bin = atob(String(cardCloud.b64).replace(/\s/g, ''));
                    const __u = new Uint8Array(__bin.length);
                    for (let i = 0; i < __bin.length; i++) __u[i] = __bin.charCodeAt(i);
                    const __j = __csCardJsonFromPngUtf8(__u);
                    const __w1 = String((__j && __j.data && __j.data.extensions && __j.data.extensions.world) || (__j && __j.world) || '').trim();
                    if (__w1 && !__wRefByCard.has(entryCardKey)) __wRefByCard.set(entryCardKey, __w1);
                }
            } catch { }
            if (!cardCloud?.b64) {
                if (!cloudCards.length) {
                    // 云端没有该角色的卡 → 不是有效的云端角色（本地独有或云端从未上传），跳过并明示，避免静默失败
                    console.warn('[chat-sync] 云端没有该角色卡，跳过导入', charName);
                    return { skippedNoCloud: true };
                }
                failedCards.push(label); console.warn('[chat-sync] 云端该卡缺失，跳过', label);
                continue;
            }
            try {
                const file = base64ToFile(cardCloud.b64, `${charName}.png`, 'image/png');
                const formData = new FormData();
                formData.append('avatar', file);
                formData.append('file_type', 'png');
                formData.append('user_name', getContext().name1);
                const res = await fetch('/api/characters/import', {
                    method: 'POST',
                    headers: getRequestHeaders({ omitContentType: true }),
                    body: formData,
                    cache: 'no-cache',
                });
                if (res.ok) {
                    cardImported = true; importedAny++;
                    // 响应 file_name 就是新卡的 avatar（ST/TT /api/characters/import 都返回这个，不带 .png）
                    const j = await res.json().catch(() => null);
                    const newStem = j && j.file_name ? String(j.file_name).replace(/\.png$/, '') : '';
                    if (newStem && entry.id) __cardBindSet(newStem + '.png', entry.id); // 绑定：下次同步认得出是同一张
                    if (!cardAvatar) cardAvatar = newStem;
                    // ★0.13.39-②(a)：刚导入的这张卡如果带上"被旧版本融合/劈碎"的形态（TT 写卡老 BUG 留下的），
                    //   立刻读回本机卡、用**修好的写卡路径**写回拆开的数组，并给一句人话（用户"删了重导"就能拿回开场白）。
                    if (newStem) {
                        try {
                            const __av3 = newStem + '.png';
                            const __cg3 = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: __av3 }) });
                            const __card3 = __cg3.ok ? await __cg3.json() : null;
                            const __delta3 = {};
                            if (__card3) {
                                const __pick3 = (k3) => ((__card3.data && __card3.data[k3] !== undefined) ? __card3.data[k3] : __card3[k3]);
                                for (const k3 of ['alternate_greetings', 'tags']) {
                                    const __rep3 = __csUnsplitRepair(__pick3(k3), undefined);
                                    if (__rep3 !== undefined) __delta3[k3] = __rep3;
                                }
                            }
                            if (Object.keys(__delta3).length) {
                                const __fixed3 = await __csApplyHeal(charName, __av3, __delta3);
                                if (__fixed3 && __fixed3.length) toastr.success('已把被旧版本融合/劈碎的栏目拆回：' + __fixed3.join('、'), '存量卡修复', { timeOut: 12000 });
                            }
                        } catch (e3) { console.warn('[chat-sync] 导入后拆回存量坏卡失败(忽略)', e3); }
                    }
                } else { failedCards.push(label); }
            } catch (e) { failedCards.push(label); console.warn('[chat-sync] 角色卡导入失败', label, e); }
        }
        if (reusedAny) cardReused = true;
        if (importedAny > 1) toastr.success(`✅ 已导入 ${importedAny} 张同名角色卡（各是各的卡面）`);
        if (failedCards.length) toastr.warning(`⚠️ 有 ${failedCards.length} 张卡导入失败：${csShortList(failedCards)}`);
        // 0.13.17：把"补回了哪些被旧版本导空的栏目"说清楚（否则用户以为白点了一次导入）
        if (healedCards.length) toastr.success(`✅ 已用云端补回 ${healedCards.length} 张卡的空白栏目：${csShortList(healedCards)}`, '补回被清空的栏目', { timeOut: 12000 });

        // 2) 世界书：基于同一份权威索引 idxCloud 与本次 targets 逐卡生成导入计划，严格按卡配对来源、本机目标名、确认与基线！
        //    - 索引模式（idxCloud 存在）：卡条目无 entry.world → 直接跳过（绝不回退读取他卡或残留的 world.json！）；
        //      多卡整包（如 importAllCharacters）逐卡执行，互不串写、不漏副卡；
        //    - 真无索引老单卡（!idxCloud）：保留 world.json 兼容读取；
        //    - 同计划内多卡指向同一本机目标名：内容一致自动去重写入并同步推进各卡基线；内容不同拒绝互覆、保留原件并报部分失败。
        let worldImported = false;
        let worldImportFailed = false;
        let worldCanceled = false;
        const worldErrList = [];
        const worldPlan = [];
        if (cloudCards.length) {
            for (const entry of targets) {
                if (!entry || !entry.world) continue;
                const cid = String(entry.id || '');
                const cardRefName = String(__wRefByCard.get(cid) || '').trim();
                const entryWorldName = String(entry.worldName || '').trim();
                worldPlan.push({
                    cardId: cid,
                    relPath: String(entry.world),
                    entryWorldName,
                    cardRefName,
                    targetNameHint: cardRefName || entryWorldName,
                    explicitRef: true,
                });
            }
        } else {
            const legacyRef = String(__wRefByCard.get('__single__') || '').trim();
            worldPlan.push({
                cardId: '__single__',
                relPath: 'world.json',
                entryWorldName: '',
                cardRefName: legacyRef,
                targetNameHint: legacyRef,
                explicitRef: false,
            });
        }

        const resolvedWorldItems = [];
        for (const planItem of worldPlan) {
            const fullCloudPath = `sync/${charName}/${planItem.relPath}`;
            let wCloudObj = null;
            let wReadCloudErr = '';
            try {
                wCloudObj = planItem.explicitRef
                    ? await Gitee.getText(fullCloudPath)
                    : await Gitee.getText(fullCloudPath, { allowTreeMiss: true });
            } catch (e) {
                wReadCloudErr = String((e && e.message) || e || '云端世界书读取失败');
            }
            if (wReadCloudErr) {
                if (planItem.explicitRef) {
                    worldImportFailed = true;
                    worldErrList.push(`读取角色关联的云端世界书（${planItem.relPath}）失败：${wReadCloudErr}`);
                }
                continue;
            }
            if (wCloudObj === null || wCloudObj === undefined) {
                if (planItem.explicitRef) {
                    worldImportFailed = true;
                    worldErrList.push(`角色索引引用的云端世界书文件缺失：${fullCloudPath}`);
                }
                continue;
            }
            const wText = String(wCloudObj.content ?? '');
            const fallbackName = planItem.targetNameHint || 'world';
            const cloudValid = __csValidateNativeWorldbookText(wText);
            if (!cloudValid.ok) {
                worldImportFailed = true;
                worldErrList.push(`云端世界书「${fallbackName}」内容为空、损坏或格式不合格（${cloudValid.reason}），已停止写入以保护本地数据`);
                continue;
            }
            const embeddedName = String(cloudValid.data?.originalData?.name || cloudValid.data?.name || cloudValid.data?.data?.name || '').trim();
            const targetName = planItem.targetNameHint || embeddedName || 'world';
            const pulledSha = (wCloudObj && wCloudObj.sha) || await gitBlobSha(new TextEncoder().encode(wText));
            resolvedWorldItems.push({
                ...planItem,
                charName,
                fullCloudPath,
                wCloudObj,
                wText,
                cloudData: cloudValid.data,
                stableContent: jsonStableString(cloudValid.data),
                targetName,
                targetKey: __csCaseFileKey(targetName),
                pulledSha,
            });
        }

        if (opts && opts.deferWorldPlan && Array.isArray(opts.deferWorldPlan.items)) {
            // 整包批量模式（importAllCharacters）：将当前角色已校验的世界书计划项汇总到整次操作统一分组执行，
            // 彻底拦截跨角色共享同一本机世界书时的互相覆盖与后续云端污染！
            opts.deferWorldPlan.items.push(...resolvedWorldItems);
        } else if (resolvedWorldItems.length) {
            const execRes = await __csExecuteWorldbookPlanGroups(resolvedWorldItems, {
                needCharConfirm: typeof opts.confirmWorldOverwrite === 'function' || opts.worldConflict === 'prompt',
                confirmWorldOverwrite: opts.confirmWorldOverwrite,
                worldPromptMemory: opts.worldPromptMemory,
            });
            if (execRes.importedAny) worldImported = true;
            if (execRes.failedAny) worldImportFailed = true;
            if (execRes.canceledAny) worldCanceled = true;
            if (execRes.errors.length) worldErrList.push(...execRes.errors);
        }
        const worldImportErr = worldErrList.join('；');
        if (worldImported && !worldImportFailed) toastr.success('✅ 世界书已导入');
        else if (worldImportFailed) toastr.warning(`⚠️ ${worldImportErr}`);

        // 3) 聊天：读清单 → 逐个导入
        let importedCount = 0;
        let chatReadFail = 0, chatImportFail = 0, chatDirDegraded = false, chatImportErr = '';
        const isTt = Boolean(window.__TAURITAVERN__ || window.__TAURITAVERN_MAIN_READY__);
        if (isTt) {
            // TauriTavern：/api/chats/import 是旧兼容 shim(avatar/卡名解析不一致会失败)。改用 TT 官方推荐：灌 getContext().chat + saveChat()。
            const ttRes = await importChatsTtNative(charName, cardAvatar);
            if (ttRes && typeof ttRes === 'object') {
                importedCount = Number(ttRes.count) || 0;
                chatReadFail = Number(ttRes.readFail) || 0;
                chatImportFail = Number(ttRes.importFail) || 0;
                chatDirDegraded = Boolean(ttRes.dirListDegraded);
                chatImportErr = String(ttRes.chatError || '');
            } else {
                importedCount = Number(ttRes) || 0;
            }
        } else {
            try {
                // 优先直接数云端目录（权威）；目录读取失败时不静默吞错：鉴权失败直接中止，临时故障可降级按旧清单逐条核实并明确告警
                let fileList = [];
                let dirListErr = null;
                try {
                    fileList = await listCloudChatFiles(charName);
                } catch (err) {
                    dirListErr = err;
                    recordDiag('warn', 'chat-import-st', '云端聊天目录读取失败', { category: classifyError(err), ...(err && err.code ? { code: String(err.code) } : {}), ...(err && err.status ? { status: Number(err.status) } : {}), error: String((err && err.message) || err) }, [settings.token, settings.cfKey]);
                    if (classifyError(err) === 'auth') throw err;
                }
                if (!fileList.length) {
                    let listCloud = null;
                    try {
                        listCloud = dirListErr
                            ? await Gitee.getText(`sync/${charName}/chat-list.json`)
                            : await Gitee.getText(`sync/${charName}/chat-list.json`, { allowTreeMiss: true });
                    } catch (listErr) {
                        if (dirListErr) throw dirListErr;
                        throw listErr;
                    }
                    if (listCloud) {
                        const parsed = JSON.parse(listCloud.content || '{}');
                        if (Array.isArray(parsed.files)) fileList = parsed.files;
                    }
                    if (dirListErr) {
                        if (fileList.length) {
                            chatDirDegraded = true;
                        } else {
                            throw dirListErr;
                        }
                    }
                }
                const c = getContext();
                const importAvatar = cardAvatar || c.characters?.[c.characterId]?.avatar || '';
                // 0.13.0 卡级归属：同名多卡时只导入属于这张卡的聊天；归属读取失败绝不降级“不过滤继续”，必须中止以防串卡！
                if (importAvatar && fileList.length) {
                    const cid = await __cardIdForAvatar(charName, importAvatar, { strict: true });
                    fileList = await __filterChatsForCard(charName, fileList, cid, importAvatar);
                }
                // 先 GET /api/chats/get 建出该角色聊天目录（ST 只在此时 mkdir；import 直接写文件不建目录 → 否则全失败）
                try {
                    await fetch('/api/chats/get', { method: 'POST', headers: getRequestHeaders(), cache: 'no-cache', body: JSON.stringify({ avatar_url: importAvatar, file_name: '' }) });
                } catch { }
                let readFail = 0, importFail = 0, alreadyCount = 0, updatedCount = 0;
                const safeName = (orig, i) => `import-${i}.jsonl`;
                // 该角色本地已有的聊天文件名（待办A：用于判断「本地是否已同步过同一聊天」，避免重复新建文件）
                let localNames = new Set();
                try {
                    const cs = await fetch('/api/characters/chats', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: importAvatar }) });
                    localNames = new Set(Object.values(await cs.json()).map((x) => x && x.file_name).filter(Boolean));
                } catch { /* 列表拉不到就当无本地，走全新导入 */ }
                // 拉取提速：1 个请求拿全部云端 sha；若目录查询失败则不跳过，降级逐条核实正文并标记目录未核全
                let shaMap = new Map();
                if (!chatDirDegraded && fileList.length) {
                    try {
                        shaMap = await cloudShaMap(`sync/${charName}/chats`);
                    } catch (shaErr) {
                        if (classifyError(shaErr) === 'auth') throw shaErr;
                        chatDirDegraded = true;
                        dirListErr = dirListErr || shaErr;
                        shaMap = new Map();
                        console.warn('[chat-sync] 云端聊天目录摘要读取失败，改按清单逐条核实', shaErr);
                    }
                }
                for (let i = 0; i < fileList.length; i++) {
                    const fileName = fileList[i];
                    const cloudPath = `sync/${charName}/chats/${fileName}`;
                    const cSha = shaMap.get(manifestPathOf(cloudPath)) || shaMap.get(cloudPath); // 分段以 manifest sha 为指纹
                    // 云端没变 且 本地文件还在(或从无绑定) → 跳过；本地绑定存在但文件没了 = 可能误删 → 不跳，走比对恢复
                    const knownC = localNameOf(charName, cloudPath);
                    if (cSha && settings.lastCloudSha[cloudPath] === cSha && (knownC && localNames.has(knownC))) { alreadyCount++; continue; }
                    const cloud = await getCloudChat(cloudPath).catch(error => { console.warn('[chat-sync] 云端聊天读取失败', fileName, error); return null; });
                    if (!cloud) { readFail++; continue; }
                    // ── 待办A：先查本地是否已有同聊天，走「与双端实时同一套」冲突判定 + 聪明版合并（不重复新建文件）──
                    const resolved = await resolveCloudChatImport(charName, importAvatar, cloudPath, cloud, localNames);
                    if (resolved.action === 'skip' || resolved.action === 'skip_local') { alreadyCount++; settings.lastCloudSha[cloudPath] = cloud.sha || cSha; if (resolved.reason === 'identical') __csMarkChatSynced(cloudPath); continue; }   // ★0.13.47：只有 identical 才算同步点
                    if (resolved.action === 'fastforward') { importedCount++; updatedCount++; settings.lastCloudSha[cloudPath] = cloud.sha || cSha; continue; }
                    if (resolved.action === 'import_cloud_as_new') { importedCount++; settings.lastCloudSha[cloudPath] = cloud.sha || cSha; continue; } // 已在弹窗分支里另存为新聊天，无需再导入
                    // resolved.action === 'new'：本地没有该聊天 → 直接写盘到目标角色的聊天目录（/api/chats/save 按 avatar_url 定位）
                    // ⚠️ 不用 /api/chats/import（会生成「角色名-时间戳 imported.jsonl」新文件名+依赖表单avatar可能错位→加载不到）
                    //   用 /api/chats/save 保留云端原文件名、按 cardAvatar 落盘（与 TT 分支一致）。依据 src/endpoints/chats.js:470。
                    const cloudMsgs = parseJsonlMessages(cloud.content);
                    const saveFn = String(fileName).replace(/\.jsonl$/i, '');
                    const saveAv = importAvatar || (charName + '.png');
                    const saveRes = await fetch('/api/chats/save', {
                        method: 'POST',
                        headers: getRequestHeaders(),
                        body: JSON.stringify({
                            avatar_url: saveAv,
                            file_name: saveFn,
                            chat: [{ user_name: 'unused', character_name: 'unused', create_date: new Date().toISOString(), last_mes: new Date().toISOString(), chat_metadata: {} }, ...cloudMsgs].filter(Boolean),
                            force: true,
                        }),
                    });
                    if (saveRes.ok) {
                        importedCount++; importedFileName = saveFn + '.jsonl';
                        setLocalName(charName, cloudPath, saveFn + '.jsonl');
                    } else {
                        importFail++;
                        console.warn('[chat-sync] ST 聊天落盘失败', fileName, saveRes.status);
                    }
                }
                chatReadFail = readFail;
                chatImportFail = importFail;
                if (fileList.length) {
                    const degradedNote = chatDirDegraded ? '（⚠ 云端目录读取失败，已按旧清单逐条核实，目录未核全）' : '';
                    const msg = `聊天导入：清单 ${fileList.length} 个，${importedCount} 个已就位${alreadyCount ? `，${alreadyCount} 个本地已有跳过` : ''}${updatedCount ? `，其中 ${updatedCount} 个云端新楼层已补进本地` : ''}${readFail ? `，云端读取失败 ${readFail}` : ''}${importFail ? `，导入失败 ${importFail}` : ''}${degradedNote}；avatar=${importAvatar || '空'}`;
                    if (readFail || importFail || chatDirDegraded) { toastr.warning(msg); }
                    else { toastr.success(`✅ ${msg}`); }
                }
                // ↙ 导入后选「最新」聊天加载进楼层：importedFileName 是循环最后一个(清单顺序≠时间序)。
                // ST /api/characters/chats 返回的 last_mes 是【内容最后一条消息的 send_date】(ISO字符串, e.g. 2026-08-15T15:19:26...),
                // 不是磁盘 mtime。不能用 Number()(ISO→NaN→0 排序失效)，要用 Date.parse() 转时间戳比。
                if (importedCount > 0 && importAvatar) {
                    try {
                        const cs = await fetch('/api/characters/chats', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: importAvatar }) });
                        const clist = Object.values(await cs.json())
                            .filter((x) => x && x.file_name)
                            .sort((a, b) => (Date.parse(b.last_mes) || 0) - (Date.parse(a.last_mes) || 0));
                        if (clist.length) importedFileName = clist[0].file_name;
                    } catch (e) { console.warn('[chat-sync] 选最新聊天失败(用默认 last imported)', e); }
                }
            } catch (e) {
                chatImportErr = String((e && e.message) || e || '聊天目录读取失败');
                console.warn('[chat-sync] 聊天导入失败', e);
                toastr.warning(`「${charName}」聊天导入未完成：${chatImportErr}`);
            }
        }

        // 修幻影 .chat（ST 与 TT 都要）：把当前角色的 .chat 指向导入产生的【真实】文件，
        // 避免 ST/TT 用 characters[chid].chat 去加载一个不存在的新聊天名 → get_chat_payload_path → Chat not found。
        // 单角色(noJump=false)：用 loadImportedChat(openCharacterChat) 设.char+载入+落盘(用户手动导入同款)；
        // 批量(noJump=true)：不渲染，用 persistChatPointerStt 服务端持久化 .chat 指向「最近改动」真实聊天(与 TT 对称)。
        try {
            if (importedFileName && !opts.noJump) {
                let targetIdx = getContext().characterId;
                if (cardAvatar && getContext().characters) {
                    const found = getContext().characters.findIndex(x => String(x.avatar || '').replace(/\.png$/, '') === cardAvatar);
                    if (found >= 0) targetIdx = found;
                }
                const loaded = await loadImportedChat(importedFileName, targetIdx);
                diag.lastRun = { ...(diag.lastRun || {}), importedFileName, targetIdx, loadImportedChat: loaded };
                if (loaded) toastr.success('已将导入的聊天加载到当前楼层');
            } else {
                diag.lastRun = { ...(diag.lastRun || {}), importedFileName: opts.noJump ? '(noJump)' : null, loadImportedChat: false };
                // 批量/无加载：服务端持久化 .chat 指向真实文件(不渲染不冻结, 与 TT 对称: 重启不幻影、点卡即最近聊天)
                if (cardAvatar) {
                    try {
                        // 取「最近改动」真实聊天: /api/characters/chats 按 last_mes 降序取第一个
                        const cs = await fetch('/api/characters/chats', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: cardAvatar + '.png' }) });
                        const arr = Object.values(await cs.json());
                        const sorted = (arr || []).filter(x => x && x.file_name).sort((a, b) => (Date.parse(b.last_mes) || 0) - (Date.parse(a.last_mes) || 0));
                        const target = sorted.length ? String(sorted[0].file_name).replace(/\.jsonl$/i, '') : (importedFileName ? String(importedFileName).replace(/\.jsonl$/i, '') : '');
                        if (target) {
                            const __av1 = String(cardAvatar || '').replace(/\.png$/, '');
                            const ci = (getContext().characters || []).findIndex(x => __av1
                                ? String(x.avatar || '').replace(/\.png$/, '') === __av1
                                : (x.name || '') === charName);
                            if (ci >= 0) getContext().characters[ci].chat = target;
                            await persistChatPointerStt(charName, cardAvatar, target);
                            console.log(`[chat-sync] ST 持久化「${charName}」.chat → ${target}`);
                        }
                    } catch (e) { console.warn('[chat-sync] ST 持久化 .chat 失败', e); }
                }
            }
        } catch (e) { console.warn('[chat-sync] ST .chat 处理失败', e); }

        // 刷新角色列表 + 重置角色显示
        try { await getCharacters(); } catch { /* 忽略 */ }
        updateCurrentCharDisplay();
        const chatIncomplete = Boolean(chatImportErr || chatDirDegraded || chatReadFail || chatImportFail);
        if (chatIncomplete || worldImportFailed) {
            const chatReason = chatImportErr
                || (chatReadFail || chatImportFail ? `聊天读取失败 ${chatReadFail}、落盘失败 ${chatImportFail}` : '')
                || (chatDirDegraded ? '云端目录未核全（已按旧清单核实）' : (chatIncomplete ? '部分聊天未完整导入' : ''));
            const reason = [worldImportFailed ? worldImportErr : '', chatReason].filter(Boolean).join('；');
            toastr.warning(`「${charName}」部分导入：卡${cardImported ? '✓新导入' : (cardReused ? '✓本地已有' : '✗')} 世界书${worldImported ? '✓' : (worldImportFailed ? '✗' : '-')} 聊天${importedCount}个 ⚠ ${reason}`);
            return {
                ok: false,
                partial: true,
                importedCount,
                worldImported,
                worldImportFailed,
                ...(worldCanceled ? { worldCanceled: true } : {}),
                worldError: worldImportErr,
                dirListDegraded: chatDirDegraded,
                readFail: chatReadFail,
                importFail: chatImportFail,
                chatError: chatReason,
            };
        }
        toastr.success(`「${charName}」导入完成：卡${cardImported ? '✓新导入' : (cardReused ? '✓本地已有' : '✗')} 世界书${worldImported ? '✓' : '-'} 聊天${importedCount}个 ✅`);
        return { ok: true, partial: false, importedCount, worldImported };
    }

    // 记录最近一次成功导入返回的实际文件名（importCharFromCloud 用它做 .chat 修正 / loadImportedChat）
    let importedFileName = '';

    // 最近一次导入的调试统计（真机 CDP 验证用）
    // diag 由调用方共享注入（window.__stChatSyncDebug.lastImport 可直接读取 diag.lastRun）

    // 读取 runtime 某角色 .chat 的调试快照
    function chatStateSnapshot(charName) {
        const c = getContext();
        const chars = c.characters || [];
        const i = chars.findIndex(x => (x.name || '') === charName);
        if (i < 0) return { found: false, total: chars.length };
        return { found: true, total: chars.length, idx: i, name: chars[i].name, avatar: chars[i].avatar, chat: chars[i].chat, chatIsReal: (chars[i].chat || '').toLowerCase().includes('imported') };
    }

    // 把 .chat 指向真实导入文件并把聊天加载进楼层 = 完全复刻用户在「聊天记录管理器」里点选那条导入记录的动作(openCharacterChat)。
    // openCharacterChat 会依次: characters[chid].chat = 文件名(stem) → getChat() 载入楼层 → $('#selected_chat_pole').val(文件名) 同步表单字段 → createOrEditCharacter 持久化写盘。
    // 这是 ST/TT 两端用户实测「手动导入+点选」成功唯一可靠的那条路。
    // 之前 fixChatPointerToImported 只改内存 .chat + saveCharacterDebounced(触发 #create_button/#form_create 提交)，
    // 但没把 #selected_chat_pole 一起改——提交的是旧(幻影)值 → .chat 改不落盘 → TT 重启后从浅索引又读到幻影 → 每次切角色都 Chat not found。
    async function loadImportedChat(realFileName, charIdx) {
        const realNoExt = String(realFileName || '').replace(/\.jsonl$/i, '');
        if (!realNoExt) return false;
        const c = getContext();
        if (charIdx === undefined || !c.characters?.[charIdx]) return false;
        try {
            // ① this_chid 切到导入角色 + 完全加载其完整数据进编辑表单(switchMenu:true 才会进 character_edit 模式、
            //   select_selected_character 会把 characters[idx] 的 description/first_mes/personality 等全填进 #form_create)。
            //   ⚠️ 绝不能用 switchMenu:false 再调 openCharacterChat：openCharacterChat 末尾会 createOrEditCharacter('newChat')，
            //   它从 #form_create 重建整张卡；若表单没被完整填充(未进入 edit 模式)，会把卡清成只剩 name+world 的空壳(chara_card_v2, desc=first_mes=0)。
            if (typeof c.unshallowCharacter === 'function') {
                try { await c.unshallowCharacter(charIdx); } catch (e) { /* 忽略 */ }
            }
            setCharacterId(charIdx);                                    // this_chid 真正切到导入角色(select_selected_character 不改 this_chid)
            select_selected_character(charIdx, { switchMenu: true });   // 完整填充 #form_create 编辑表单（关键：进 character_edit 模式）
            await openCharacterChat(realNoExt);                         // 用户手动点选记录的同一条路：设 .chat + getChat 载入 + createOrEditCharacter 落盘
            console.log('[chat-sync] 已把 .chat 指向真实导入文件并加载:', realNoExt);
            return true;
        } catch (e) { console.warn('[chat-sync] 加载导入聊天失败', e); return false; }
    }

    // ============ TauriTavern 聊天导入：完全复刻 TT 手动导入(用户实测能成功的那条路) ============
    // TT 手动导入(script.js:13951 #chat_import_file change)是这样做的：
    //   const formData = new FormData(document.getElementById('form_import_chat'));
    //   formData.set('file_type', format);
    //   formData.set('avatar', file);
    //   formData.set('user_name', name1);
    //   然后 importCharacterChat(formData)。
    // 关键：New FormData(表单) 会带上表单里已填充的 avatar_url / character_name(选中角色时被赋值，
    // script.js:10120-10121)——TT 靠表单里的 avatar_url 定位聊天目录。插件之前手动用云端名 charName
    // 当 character_name、用导入响应 file_name 当 avatar_url，在 TT 上会错位 → 失败。
    // 修复：先 select_selected_character 选中刚导入的卡(让 #form_import_chat 表单被填成该卡的 avatar/name)，
    // 再从表单 new FormData()，走 importCharacterChat——与手动导入完全一致。
    async function importChatsTtNative(charName, cardAvatar) {
        try {
            await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__).catch?.((e)=>{});
        } catch { }
        let count = 0, alreadyCount = 0, updatedCount = 0, readFail = 0, importFail = 0;
        let dirListDegraded = false, chatError = '';
        try {
            // 1) ⚠️ 不再 select_selected_character / 不切换当前角色：TT 批量导入时渲染真实卡会冻结主线程(实测)，
            //    且违背「导入=复制文件，点卡才进」的交互。导入只做纯文件级写入(/api/chats/save 按 avatar_url 定位，不依赖当前角色/表单)。
            // 2) 读云端清单
            // 优先直接数云端目录（权威）；目录失败不静默吞错：鉴权错立即中止，临时故障降级旧清单逐条核实并明确告警
            let fileList = [];
            let dirListErr = null;
            try {
                fileList = await listCloudChatFiles(charName);
            } catch (err) {
                dirListErr = err;
                recordDiag('warn', 'chat-import-tt', 'TT 云端聊天目录读取失败', { category: classifyError(err), ...(err && err.code ? { code: String(err.code) } : {}), ...(err && err.status ? { status: Number(err.status) } : {}), error: String((err && err.message) || err) }, [settings.token, settings.cfKey]);
                if (classifyError(err) === 'auth') throw err;
            }
            if (!fileList.length) {
                let listCloud = null;
                try {
                    listCloud = await Gitee.getText(`sync/${charName}/chat-list.json`);
                } catch (listErr) {
                    if (dirListErr) throw dirListErr;
                    throw listErr;
                }
                if (listCloud) {
                    const parsed = JSON.parse(listCloud.content || '{}');
                    if (Array.isArray(parsed.files)) fileList = parsed.files;
                }
                if (dirListErr) {
                    if (fileList.length) {
                        dirListDegraded = true;
                    } else {
                        throw dirListErr;
                    }
                }
            }
            // 0.13.0 卡级归属：同名多卡时只导入属于这张卡的聊天；归属读取失败绝不降级“不过滤继续”，必须中止以防串卡！
            if (cardAvatar && fileList.length) {
                const cid = await __cardIdForAvatar(charName, cardAvatar + '.png', { strict: true });
                fileList = await __filterChatsForCard(charName, fileList, cid, cardAvatar + '.png');
            }
            // 3) 逐个走 TT 手动导入同款流程（new FormData(表单) 而不是手动 set avatar/character_name）
            //    待办A：先对每条云端聊天查本地是否已有同聊天，走「与双端实时同一套」冲突判定 + 聪明版合并。
            let localNames = new Set();
            try {
                const cs = await fetch('/api/characters/chats', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: cardAvatar + '.png' }) });
                localNames = new Set(Object.values(await cs.json()).map((x) => x && x.file_name).filter(Boolean));
            } catch { /* 列表拉不到就当无本地，走全新导入 */ }
            // 拉取提速：1 个请求拿全部云端 sha；若目录查询失败则降级逐条核实正文并告警目录未核全
            let shaMap = new Map();
            if (!dirListDegraded && fileList.length) {
                try {
                    shaMap = await cloudShaMap(`sync/${charName}/chats`);
                } catch (shaErr) {
                    if (classifyError(shaErr) === 'auth') throw shaErr;
                    dirListDegraded = true;
                    dirListErr = dirListErr || shaErr;
                    shaMap = new Map();
                    console.warn('[chat-sync] TT 云端聊天目录摘要读取失败，改按清单逐条核实', shaErr);
                }
            }
            for (let i = 0; i < fileList.length; i++) {
                const fileName = fileList[i];
                const p = `sync/${charName}/chats/${fileName}`;
                const cSha = shaMap.get(manifestPathOf(p)) || shaMap.get(p); // 分段以 manifest sha 为指纹
                // 云端没变 且 本地文件还在(或从无绑定) → 跳过；本地绑定存在但文件没了 = 可能误删 → 不跳，走比对恢复
                const knownT = localNameOf(charName, p);
                if (cSha && settings.lastCloudSha[p] === cSha && (knownT && localNames.has(knownT))) { alreadyCount++; continue; }
                const cloud = await getCloudChat(p).catch(error => { console.warn('[chat-sync] 云端聊天读取失败', fileName, error); return null; });
                if (!cloud) { readFail++; continue; }
                // 待办A：冲突判定 + 聪明版合并（identical/local_superset → 跳过；cloud_superset → 云端新楼层写回本地已有文件；diverged → 弹窗）
                const resolved = await resolveCloudChatImport(charName, cardAvatar, p, cloud, localNames);
                if (resolved.action === 'skip' || resolved.action === 'skip_local') { alreadyCount++; settings.lastCloudSha[p] = cloud.sha || cSha; if (resolved.reason === 'identical') __csMarkChatSynced(p); continue; }   // ★0.13.47：只有 identical 才算同步点
                if (resolved.action === 'fastforward') { count++; updatedCount++; settings.lastCloudSha[p] = cloud.sha || cSha; continue; }
                if (resolved.action === 'import_cloud_as_new') { count++; settings.lastCloudSha[p] = cloud.sha || cSha; continue; } // 已在弹窗分支里另存新聊天
                // resolved.action === 'new'：本地没有该聊天 → 直接写盘到目标角色的聊天目录（TT/ST 后端 /api/chats/save 按 avatar_url 定位，不依赖当前角色/表单）
                // ⚠️ 不用 /api/chats/import（TT 旧shim，表单 avatar_url 在批量时不刷新→写错目录→Chat not found）
                //   也不用官方 saveChat（绑定当前 this_chid，不适合 noJump 批量）。
                // 依据：src/endpoints/chats.js:470 save 端点按 avatar_url(+file_name)+chat[] 落盘；本插件 readLocalChatMsgs/pullMergeCloudSuperset 已用它读写任意聊天。
                const cloudMsgs = parseJsonlMessages(cloud.content);
                const safe = String(fileName).replace(/\.jsonl$/i, '');
                const saveAv = String(cardAvatar || '').includes('.png') ? cardAvatar : (cardAvatar || '') + '.png';
                const headerObj = { user_name: 'unused', character_name: 'unused', create_date: new Date().toISOString(), last_mes: new Date().toISOString(), chat_metadata: {} };
                const saveRes = await fetch('/api/chats/save', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({
                        avatar_url: saveAv,
                        file_name: safe,
                        chat: [headerObj, ...cloudMsgs].filter(Boolean),
                        force: true,
                    }),
                });
                if (saveRes.ok) {
                    count++;
                    importedFileName = safe + '.jsonl';
                    setLocalName(charName, p, safe + '.jsonl');
                    __csMarkChatSynced(p);   // ★0.13.47：新写下的本地文件=云端内容 ⇒ 同步点
                } else {
                    importFail++;
                    console.warn('[chat-sync] TT 聊天落盘失败', fileName, saveRes.status);
                }
            }
            if (dirListDegraded) {
                toastr.warning(`⚠ 云端聊天目录读取失败，已按旧清单逐条核实 ${fileList.length} 条（就位 ${count}，读取失败 ${readFail}，落盘失败 ${importFail}；目录未核全）`);
            } else if (readFail || importFail) {
                toastr.warning(`${readFail ? `${readFail} 条聊天未能完整读取` : ''}${readFail && importFail ? '，' : ''}${importFail ? `${importFail} 条落盘失败` : ''}，已跳过`);
            }
        } catch (e) {
            chatError = String((e && e.message) || e || 'TT 聊天导入失败');
            console.warn('[chat-sync] TT 导入失败', e);
            toastr.warning(`「${charName}」聊天导入未完成：${chatError}`);
        }
        // ⚠️ 修复「Chat not found」根因：TT 批量导入(noJump)后，本地角色 .chat 指的可能是
        //   幻影名(旧导入残留/空 → script.js:1307 浅索引对无 .chat 角色自动生成"名-时间戳"幻影) → TT 打开即"Chat not found"。
        // 走与单角色导入同一条已验证可靠的路 loadImportedChat(=openCharacterChat: 设.char+getChat+createOrEditCharacter 落盘)，
        // 把 .chat 持久化到真实聊天文件(代码注释 1193-1196 明确：只改内存.char+saveCharacterDebounced 不落盘，且可能清空卡，须用 openCharacterChat)。
        if (cardAvatar) {
            try {
                const cIdx = (getContext().characters || []).findIndex(x => String(x.avatar || '').replace(/\.png$/,'') === cardAvatar);
                if (cIdx >= 0) {
                    const cur = getContext().characters && getContext().characters[cIdx] ? getContext().characters[cIdx].chat : '';
                    let curReal = false, realSorted = [];
                    try {
                        const cs = await fetch('/api/characters/chats', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: cardAvatar + '.png' }) });
                        const arr = Object.values(await cs.json());
                        // 取真实聊天列表, 并按 last_mes(内容最后消息 send_date, ISO) 降序 → 最新改动在最前
                        realSorted = (arr || []).filter(x => x && x.file_name).sort((a, b) => (Date.parse(b.last_mes) || 0) - (Date.parse(a.last_mes) || 0));
                        curReal = realSorted.some(x => x.file_name === String(cur || '').replace(/\.jsonl$/i, '') + '.jsonl');
                    } catch { /* 查不到列表则保守处理 */ }
                    // 仅当当前 .chat 为空或指向不存在文件时才修正（已指向真实文件则保留，避免覆盖用户当前聊天）
                    if ((!cur || !curReal) && realSorted.length) {
                        // 修正目标：取"整列表里最后改动/发消息最晚"的真实聊天（用户要求点卡自动开最近改动），去.jsonl
                        let target = String(realSorted[0].file_name).replace(/\.jsonl$/i, '');
                        if (!realSorted.some(x => x.file_name === target + '.jsonl')) target = String(realSorted[0].file_name).replace(/\.jsonl$/i, '');
                        // ⚠️ 不能在这渲染/加载聊天(loadImportedChat/openCharacterChat/getChat/setCharacterId/select_selected_character)：
                        //   批量导入遇到超大聊天(几 MB)或真实卡会阻塞 TT 主线程→页面冻结(实测)。
                        //   改【服务端 /api/characters/edit 持久化 .chat】(写盘不渲染) + 内存同步：不冻结、跨重启不幻影，"点卡才进"。
                        try {
                            // 服务端持久化 .chat(不渲染不冻结) + 内存同步；失败只告警(导入本体不受影响)
                            getContext().characters[cIdx].chat = target;
                            if (cardAvatar) await persistChatPointerStt(charName, cardAvatar, target);
                            console.log(`[chat-sync] TT 持久化「${charName}」.chat → ${target}`);
                        } catch (e) { console.warn('[chat-sync] TT 设 .chat 失败', e); }
                    }
                }
            } catch (e) { console.warn('[chat-sync] TT 修正 .chat 失败', e); }
        }
        diag.lastRun = { ...(diag.lastRun || {}), ttChatImportedCount: count, ttImportedFileName: importedFileName, ttReadFail: readFail, ttImportFail: importFail, ttDirListDegraded: dirListDegraded };
        return { count, alreadyCount, updatedCount, readFail, importFail, dirListDegraded, chatError };
    }

    // 当前打开聊天做冲突检测 + 楼层级快速同步（按「公共前缀/余段」判定包含或分叉）。
    // 仅对「当前打开且已绑 syncMap 的聊天」做（saveChat 只写当前打开那个文件；新楼层也只在此产生）。
    // 返回 { action, addedCloudCount, diverged } 或 null。
    // 原双端实时轮询使用, 0.12.45 轮询下线后无调用者(留给未来楼层级合并参考)
    async function syncOpenChat(charName) {
        try {
            const chatFile = String(ctx().chatId || '').replace(/\.jsonl$/i, '') + '.jsonl';
            if (!chatFile || chatFile === '.jsonl') return null;
            const p = cloudPathOfLocal(charName, chatFile);
            if (!p) return null;
            const cloud = await Gitee.getText(p);
            const localMsgs = (ctx().chat || []).filter((m) => m && typeof m === 'object' && m.mes !== undefined);
            if (!localMsgs.length && !cloud) return null;
            const cloudMsgs = cloud ? parseJsonlMessages(cloud.content) : [];
            const diff = classifyChatDiff(localMsgs, cloudMsgs);
            const c = ctx();
            const header = cloud ? parseHeader(cloud.content) : {};

            // —— identical：两端一致，跳过 ——
            if (diff.relation === 'identical') {
                return { action: 'none', addedCloudCount: 0, diverged: false };
            }
            // —— cloud_superset：云端比本地多（云端⊇本地），安全快进——把云端新楼层写进本地同一文件，并上传——
            if (diff.relation === 'cloud_superset') {
                const added = diff.cloudTail;
                // 本地正在拆楼的口径去重/追加快递：把云端多出的、本地还没有的指纹追加到 ctx.chat
                const curSigs = new Set((c.chat || []).map(messageSignature));
                const newOnes = added.filter((m) => !curSigs.has(messageSignature(m)));
                if (newOnes.length) {
                    // ★0.13.48：云端楼层并入 ⇒ 第 0 楼跟随云端那份（本支随后会把整份上传，不换的话会把云端那份开场白洗成本地版）
                    __csAdoptCloudGreeting(c.chat, localMsgs, cloudMsgs);
                    c.chat.splice(c.chat.length, 0, ...newOnes);
                    diag.lastRun = { ...(diag.lastRun || {}), fastForward: { added: newOnes.length } };
                    if (typeof c.saveChat === 'function') await c.saveChat(); // 写回本地同一文件
                    settings.lastLocalMTime[p] = Date.now();
                }
                // 上传「本地已最新」的整份（一次 PUT）
                const upMsgs = (c.chat || []).filter((m) => m && m.mes !== undefined);
                const chatText = serializeChatJsonl(header, upMsgs);
                const cloudCur = await Gitee.getText(p);
                await Gitee.putText(p, chatText, cloudCur?.sha, `sync ff ${chatFile}`);
                settings.lastCloudSha[p] = (await Gitee.getText(p)).sha;
                return { action: 'fastforward', addedCloudCount: newOnes.length, diverged: false };
            }
            // —— local_superset：本地比云端多（本地⊇云端）→ 让用户选「覆盖/追加」，避免自动偷偷覆盖云端 ——
            if (diff.relation === 'local_superset') {
                const decision = await resolveUploadConflict(localMsgs, cloudMsgs, chatFile, null);
                if (decision === 'cancel') return { action: 'none', addedCloudCount: 0, diverged: false };
                if (decision === 'skip') return { action: 'none', addedCloudCount: 0, diverged: false };
                const text = buildCloudUploadText(localMsgs, cloudMsgs, header, decision);
                const cloudCur = await Gitee.getText(p);
                await Gitee.putText(p, text, cloudCur?.sha, `${decision === 'append' ? 'append' : 'sync push'} ${chatFile}`);
                settings.lastCloudSha[p] = (await Gitee.getText(p)).sha;
                settings.lastLocalMTime[p] = Date.now();
                return { action: 'push', addedCloudCount: 0, diverged: false };
            }
            // —— diverged：两边在公共前缀后分叉 → 弹框让用户选，并执行所选动作 ——
            if (diff.relation === 'diverged') {
                diag.lastRun = { ...(diag.lastRun || {}), divergedAt: { common: diff.common, local: diff.localTail.length, cloud: diff.cloudTail.length } };
                // CUSTOM1 = 用云端(本地另存为分支); CUSTOM2 = 用本地(覆盖云端); default CUSTOM1
                const CHOOSE_CLOUD = 1001, CHOOSE_LOCAL = 1002;
                const choice = await Popup.show.confirm(
                    '⚠️ 同步中发现本机和云端的聊天内容不同',
                    '这个聊天在云端和本地各走了不同分支（公共 ' + diff.common + ' 层后：本地另有 ' + diff.localTail.length + ' 层，云端另有 ' + diff.cloudTail.length + ' 层）。',
                    {
                        defaultResult: CHOOSE_CLOUD,
                        okButton: false,      // ★0.13.46：原来没关默认按钮 ⇒ ST 上会同时出现"是(1)/否(0)"，点任一都两个 if 全不命中、
                        cancelButton: false,  //   一路掉进下面的"以本地为准（用本地覆盖云端）"——点"确定"却把云端盖了（文案与行为不符）。
                        customButtons: [
                            { text: '以云端为准（本地另存为分支，两者都保留）', result: CHOOSE_CLOUD, classes: ['popup-button-ok'] },
                            { text: '以本地为准（用本地覆盖云端）', result: CHOOSE_LOCAL, classes: ['popup-button-cancel'] },
                        ],
                    },
                );
                // 执行所选动作
                // ★0.13.46：只有**明确选了**「以本地为准」才走覆盖；其它任何返回值（含 TT 叠出来的 1/0、关掉弹窗）
                //   一律走安全分支「以云端为准」（云端另存为本地分支 ⇒ 两边都保留），绝不因为点了个"确定"就把云端盖掉。
                if (choice !== CHOOSE_LOCAL) {
                    // 把云端这份另存为本地新聊天条目（保留本地分支），云端保持不动
                    await importCloudChatAsNew(charName, p, cloud, chatFile);
                    return { action: 'pull_cloud_as_new', diverged: true, common: diff.common };
                }
                // CHOOSE_LOCAL：用本地覆盖云端
                const chatText = serializeChatJsonl(header, localMsgs);
                const cloudCur = await Gitee.getText(p);
                await Gitee.putText(p, chatText, cloudCur?.sha, `sync resolve-local ${chatFile}`);
                settings.lastCloudSha[p] = (await Gitee.getText(p)).sha;
                return { action: 'overwrite_local', diverged: true, common: diff.common };
            }
            return null;
        } catch (e) { console.warn('[chat-sync] 楼层同步失败', e); return null; }
    }
    // 把云端某聊天另存为本地一条新聊天记录（保留本地方支），供冲突「以云端为准」用。
    async function importCloudChatAsNew(charName, cloudPath, cloud, originalFile) {
        try {
            const jsonlContent = ensureChatJsonlHeader(cloud.content, ctx().name1, ctx().name2);
            const file = new File([new Blob([jsonlContent], { type: 'application/octet-stream' })], `import-branch-${Date.now()}.jsonl`, { type: 'application/octet-stream' });
            let result = null;
            if (window.__TAURITAVERN__) {
                // ⚠️ TT：必须复刻「手动导入」同款方式 —— 先选中该角色卡(让 #form_import_chat 表单被填成该卡的 avatar/name)，
                //   再从表单 new FormData()，不能手动 set avatar_url（TT 只认表单里的值，手动 set 会错位导入失败）。
                let idx = (ctx().characters || []).findIndex(x => (x.name || '') === charName);
                if (idx < 0) idx = (ctx().characters || []).findIndex(x => String(x.avatar || '').replace(/\.png$/, '') === charName);
                if (idx >= 0) {
                    try { select_selected_character(idx, { switchMenu: false }); } catch (e) { console.warn('[chat-sync] TT select 角色失败', e); }
                }
                const formEl = document.getElementById('form_import_chat');
                const fd = new FormData(formEl || document.createElement('form'));
                fd.set('file_type', 'jsonl');
                fd.set('avatar', file);
                fd.set('user_name', ctx().name1);
                result = await importCharacterChat(fd, { refresh: false });
            } else {
                // ST：原手动 set 方式（ST 认 avatar_url 字段）
                const formData = new FormData();
                formData.set('file_type', 'jsonl');
                formData.set('avatar', file);
                formData.set('avatar_url', ctx().characters[ctx().characterId]?.avatar || '');
                formData.set('user_name', ctx().name1);
                formData.set('character_name', ctx().name2 || ctx().characters[ctx().characterId]?.name || '');
                const importFn = ctx().groupId ? importGroupChat : importCharacterChat;
                result = await importFn(formData, { refresh: false });
            }
            if (result && result.length) {
                setLocalName(charName, `${cloudPath}#branch-${Date.now()}`, result[0]); // 分支绑定不同本地名（云路径加后缀，避免覆盖原映射）
            }
            toastr.success('已把云端分叉另存为一条新聊天记录，两边都保留了');
        } catch (e) { console.warn('[chat-sync] 分支另存失败', e); toastr.error('分支另存失败：' + (e && e.message)); }
    }
    // ===================== 待办A：手动整包导入的冲突判定 + 聪明版合并（与双端实时同一套判定） =====================
    // 手动整包导入(importCharFromCloud / importChatsTtNative)时，对每条云端聊天：先查本地是否已有同聊天。
    // 有且本地真有文件 → 读本地消息 vs 云端消息，classifyChatDiff 判定：
    //   identical / local_superset → 跳过（本地已最新或本地更新，不覆盖、不新建）
    //   cloud_superset（云端比本地多新楼层）→ 聪明版：把云端新楼层补进本地已有文件（写回），不弹框
    //   diverged（分叉）→ 弹框让用户选「以云端为准另存分支 / 以本地为准」
    // 返回动作对象供调用方执行「全新导入(建映射)」或直接采纳。
    // 本地已有文件的读取/写回用 /api/chats/get + /api/chats/save（两端都是独立后端，均支持按 avatar_url 读写任意聊天文件，
    // 不依赖「当前打开聊天」——这是它不同于 syncOpenChat(强依赖 ctx.chat/saveChat) 的关键，可整包复用）。

    // 读指定的本地聊天文件消息数组（avatar=目标卡 stem 或带 .png；file_name 可带 .jsonl）。
    // 文件不存在/空 → 返回 []（不抛错，调用方自行判断「是否真的有本地文件」用 localNames 集合）。
    // ⚠️ avatar_url 对 TT /api/chats/get 必须能解析到真实角色（TT 严格校验），统一补 .png —— ST 内部会 .replace('.png','')，两端都兼容。
    async function readLocalChatMsgs(avatar, fileName) {
        try {
            const av = String(avatar || '').includes('.png') ? String(avatar) : String(avatar || '') + '.png';
            const r = await fetch('/api/chats/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                cache: 'no-cache',
                body: JSON.stringify({ avatar_url: av, file_name: String(fileName || '').replace(/\.jsonl$/i, '') }),
            });
            if (!r.ok) return [];
            const data = await r.json();
            if (!Array.isArray(data)) return [];
            // 消息 = 非 header、非幽灵空对象、有 mes 的对象（data[0] 是 header，会被 filter 掉）
            return data.filter((m) => m && typeof m === 'object' && m.mes !== undefined && Object.keys(m).length > 0);
        } catch (e) { console.warn('[chat-sync] 读本地聊天失败(按无本地处理)', fileName, e); return []; }
    }
    // 0.12.29: TT 后端 /api/chats/get 对同一文件会闪发空数组(索引/缓存竞态, 真机实测一好一坏交替)——空结果短重试
    async function readLocalChatMsgsWithRetry(avatar, fileName, tries, onTry, delayMs) {
        const n = Math.max(1, tries || 2);
        let last = [];
        for (let i = 0; i < n; i++) {
            if (i > 0 && typeof onTry === 'function') { try { onTry(i, n); } catch { } }
            const m = await readLocalChatMsgs(avatar, fileName);
            if (Array.isArray(m) && m.length) return m;
            last = m;
            if (i < n - 1) await new Promise((r) => setTimeout(r, delayMs || Math.min(1500 * Math.pow(1.7, i), 8000)));
        }
        return last;
    }

    // (decideImportMerge 已抽离至 src/core/chat-merge.js)

    // ★0.13.48-v2：导入方向的"分叉"对话框（手动整包导入 resolveCloudChatImport 与 拉取当前聊天 pullCurrentChat 共用）。
    //   greetConflict（两边都已有楼层 + 开场白不是同一版）= 作者 2026-10-13 补的硬要求：**不静默** —— 弹框让用户选，
    //   任何一侧都不许被自动覆盖/自动丢。返回值：'skip_local'（以本地为准，什么都不动）| 'import_cloud_as_new'（云端另存为本地新记录）。
    //   CUSTOM1 = 以云端为准(本地另存分支，两边都保留); CUSTOM2 = 以本地为准(不覆盖本地)。
    async function __csImportDivergedDialog(charName, cloudPath, cloud, knownLocal, diff, title) {
        const CHOOSE_CLOUD = 2001, CHOOSE_LOCAL = 2002;
        const d = diff || {};
        const bodyLine = d.greetConflict
            ? `聊天「${knownLocal}」的开场白不是同一版（两台设备各选过一版），而且两边都已经聊过。<br>为免弄错，这一步不自动处理，请你选一份：`
            : `聊天「${knownLocal}」在云端和本地各走了不同分支（公共 ${d.common} 层后：本地另有 ${(d.localTail || []).length} 层，云端另有 ${(d.cloudTail || []).length} 层）。要保留哪边？`;
        const choice = await Popup.show.confirm(
            title || '⚠️ 手动导入时发现本机和云端的聊天内容不同',
            bodyLine,
            {
                defaultResult: CHOOSE_CLOUD,
                okButton: false,      // ★0.13.46：原来没关默认按钮 ⇒ ST 上同时出现"是(1)/否(0)"，点任一都掉进下面
                cancelButton: false,  //   的"以本地为准（保留本地、跳过云端这份）"——点"确定"却把云端这份扔了（文案与行为不符）。
                customButtons: [
                    { text: '以云端为准（云端这份另存为本地新记录，两边都保留）', result: CHOOSE_CLOUD, classes: ['popup-button-ok'] },
                    { text: '以本地为准（保留本地，跳过云端这份）', result: CHOOSE_LOCAL, classes: ['popup-button-cancel'] },
                ],
            },
        );
        // ★0.13.46：只有**明确选了**「以本地为准」才跳过云端这份；其它任何返回值（含 TT 叠出来的 1/0、关掉弹窗）
        //   一律走安全分支「以云端为准」（云端这份另存为本地新记录 ⇒ 两边都保留）。
        if (choice === CHOOSE_LOCAL) return 'skip_local';
        // 复用既有 importCloudChatAsNew：把云端这份另存为本地新聊天（保留本地分支）
        await importCloudChatAsNew(charName, cloudPath, cloud, knownLocal);
        return 'import_cloud_as_new';
    }

    // 完整处理一条「本地已有该聊天」的云端聊天：判定 + 采样（cloud_superset 写回 / diverged 弹框并执行），返回动作。
    // cloudPath = sync/<char>/chats/<file>.jsonl（云端完整路径）；knownLocal = syncMap 里映射的本地文件名；
    // localNames = 该角色本地已有聊天文件名的 Set（用于确认本地文件是否真的存在）。
    // 返回：
    //   { action:'new' }                       —— 无映射，调用方照旧全新导入并 setLocalName 建映射
    //   { action:'skip', reason, count }       —— identical/local_superset/本地文件不存在，跳过（count=1 计为"已存在跳过"）
    //   { action:'fastforward', added, count } —— cloud_superset，已完成：云端新楼层写回本地已有文件（count=1 计为"已更新"）
    //   { action:'import_cloud_as_new' }       —— diverged + 用户选「以云端为准」，需调用方用导入路径把云端另存为本地新分支
    //   { action:'skip_local', count }         —— diverged + 用户选「以本地为准」，不覆盖本地（count=1）
    async function resolveCloudChatImport(charName, cardAvatar, cloudPath, cloud, localNames) {
        const knownLocal = localNameOf(charName, cloudPath);
        const headerObj = cloud ? parseHeader(cloud.content) : {};
        // 无映射，或映射指向的本地文件并不存在（可能被删/换端）→ 走全新导入并重绑映射
        if (!knownLocal || !localNames.has(knownLocal)) {
            return { action: 'new' };
        }
        // 读本地已有文件消息 + 云端消息，做冲突判定
        const localMsgs = await readLocalChatMsgs(cardAvatar, knownLocal);
        const cloudMsgs = cloud ? parseJsonlMessages(cloud.content) : [];
        // 本地读出来是空（文件存在但内容读不到）→ 保守当作有该文件但暂无消息；若云端有消息则云端口算快进写回
        const decision = decideImportMerge(localMsgs, cloudMsgs);

        if (decision.action === 'skip') {
            return { action: 'skip', reason: decision.diff && decision.diff.relation, count: 1 };
        }
        if (decision.action === 'fastforward') {
            // 聪明版：把云端新楼层并入本地已有文件，写回本地（不弹框、不新建文件、不改映射）
            try {
                // 把「本地 + 云端新楼层」的完整消息写回本地同一个文件（/api/chats/save 按 avatar_url+file_name 直接落盘，不依赖当前打开聊天）
                // ⚠️ TT 的 /api/chats/save 也要求 avatar_url 能解析到真实角色，统一补 .png
                const saveAv = String(cardAvatar || '').includes('.png') ? String(cardAvatar) : String(cardAvatar || '') + '.png';
                // 并发兜底：写盘前一瞬用户已开始生成(roll) → 放弃补楼写回，避免覆盖生成内容
                if (csReallyGenerating()) { console.warn('[chat-sync] 用户正在生成，放弃导入补楼写回', knownLocal); return { action: 'skip', reason: 'generating', count: 1 }; }
                const r = await fetch('/api/chats/save', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({
                        avatar_url: saveAv,
                        file_name: String(knownLocal).replace(/\.jsonl$/i, ''),
                        chat: [{ user_name: 'unused', character_name: 'unused', create_date: headerObj.create_date || new Date().toISOString(), last_mes: headerObj.last_mes || new Date().toISOString(), chat_metadata: (headerObj.chat_metadata) || {} }].concat(decision.merged),
                        force: true,
                    }),
                });
                if (r.ok) {
                    __csMarkChatSynced(cloudPath);   // ★0.13.47：补楼写回后 本地==云端 ⇒ 同步点（调用方另记 lastCloudSha）
                    toastr.success(`✅ 聊天「${knownLocal}」云端有新楼层，已自动补进本地（+${decision.added} 层）`);
                    return { action: 'fastforward', added: decision.added, count: 1 };
                }
                console.warn('[chat-sync] 云端合并写回本地失败，回退为跳过', knownLocal, r.status);
            } catch (e) { console.warn('[chat-sync] 云端合并写回本地异常，回退为跳过', e); }
            return { action: 'skip', reason: 'fastforward_write_failed', count: 1 };
        }
        if (decision.action === 'diverged') {
            // ★0.13.48-v2：对话框抽成 __csImportDivergedDialog（与「导入当前聊天」共用；greetConflict 有专门文案）
            const r = await __csImportDivergedDialog(charName, cloudPath, cloud, knownLocal, decision.diff, '⚠️ 手动导入时发现本机和云端的聊天内容不同');
            if (r === 'skip_local') return { action: 'skip_local', count: 1 };
            return { action: 'import_cloud_as_new', count: 1 };
        }
        return { action: 'skip', count: 1 };
    }

    // (parseHeader / ensureChatJsonlHeader 已抽离至 src/core/chat-merge.js)

    // 删除云端某个角色的整条记录（卡+世界书+聊天+清单，递归删 sync/<角色>/ 下所有文件）
    // silent=true：批量删除用（0.12.97 双端删除）。此时不弹 info/success toast（汇总由调用方给），
    //   并返回 {deleted, missing} 供调用方统计；默认 false 行为与历史一致（各自 toast + 无返回值）。
    async function deleteCharFromCloud(charName, silent = false, opts = {}) {
        if (!csConfigured()) { if (!silent) toastr.error('请先配置'); return { deleted: 0, missing: true, unconfigured: true }; }
        if (!charName) { if (!silent) toastr.error('未选择要删除的角色'); return { deleted: 0, missing: true }; }
        // 0.13.0 卡级：指定 cardId 时只删那一张卡（同名卡的另一张不能受连累）
        if (opts && opts.cardId) return await deleteCardFromCloud(charName, opts.cardId, silent);
        const base = `sync/${charName}`;
        const files = await Gitee.listAllFiles(base);
        if (files.length === 0) { if (!silent) toastr.info(`云端没有 ${charName} 的记录`); return { deleted: 0, missing: true }; }
        let deleted = 0;
        for (const f of files) {
            try { await Gitee.deleteFile(f.path, f.sha, `delete ${f.path}`); deleted++; } catch (e) { console.warn('[chat-sync] 删除失败', f.path, e); }
        }
        // 清理本机记忆中的 sha/mtime
        for (const key of Object.keys(settings.lastCloudSha)) {
            if (key.startsWith(base)) delete settings.lastCloudSha[key];
        }
        for (const key of Object.keys(settings.lastLocalMTime)) {
            if (key.startsWith(base)) delete settings.lastLocalMTime[key];
        }
        // 0.12.98 角色级身份映射一并清：角色已删, 陈旧 syncMap[名] 会让同名角色重导入时绑回已删云路径(串数据)
        if (settings.syncMap && settings.syncMap[charName]) { delete settings.syncMap[charName]; }
        saveSettingsDebounced();
        if (!silent) toastr.success(`已从云端删除角色「${charName}」的 ${deleted} 个文件 ✅`);
        return { deleted, missing: false };
    }

    // （deleteCardFromCloud 已抽离至 src/core/card-identity.js，并修补列目录/删文件/镜像/空索引静默吞错与 CAS 写回）

    // 删除本地角色（含卡+全部聊天）。
    // 依据：script.js:10768 官方 deleteCharacter(characterKey,{deleteChats=true}) —— 它删卡(10701)+删聊天+清理缓存/标签/触发
    //      CHARACTER_DELETED/CHAT_DELETED 事件，并 removeCharacterFromUI()(10832) 刷新前端角色列表(clearChat/getCharacters/printMessages)。
    //      本地裸 fetch('/api/characters/delete') 只删磁盘但前端 characters 数组/UI 不更新 → 列表残留（用户见"删除成功但一点不变"）。必须用官方函数。
    // 注意 deleteCharacter 按 character.avatar（文件名）查找，avatar 用 getAvatarFor 取真实文件名。
    // silent=true：批量删除时用，跳过每条成功 toast（批量已有汇总提示，避免「已删除+角色已删除」重复刷屏）。
    async function deleteLocalCharacter(charName, skipConfirm = false, silent = false, avatarHint = '') {
        if (!charName) { toastr.error('未选择要删除的角色'); return; }
        if (!skipConfirm) {
            const dup = __cardsNamed(charName).length > 1;
            const tip = avatarHint && dup ? `（只删这一张，卡面 ${escapeHtml(__stemOf(avatarHint))}；其它同名卡不动）` : (dup ? '（该名字下有多张同名卡，会逐张确认）' : '');
            const ok = await csConfirm('⚠ 删除本地角色', `将删除本地角色 <b>「${escapeHtml(charName)}」</b>${tip} 及其全部聊天。<br>若还没上传备份，将无法找回，确定？`);
            if (!ok) return;
        }
        const avatar = getAvatarFor(charName, avatarHint);
        if (!avatar) { toastr.error('找不到本地角色「' + charName + '」，无法删除'); return; }
        // 临时聊天态下官方 deleteCharacter 会弹「您当前处于临时聊天中…将丢失未保存的消息」确认(script.js:10773)，
        // 该确认要"确定(1)"才会真删。skipConfirm=true 说明用户已在批量确认过；临时接管 confirm 自动返回 AFFIRMATIVE(1/确定)
        // 让本次删除继续，避免删 N 个角色弹 N 次窗阻断。仅本次调用作用域，立即恢复。
        let suppressDelete = null, restoreDelete = null; let Pdel = null;
        if (skipConfirm) {
            Pdel = (typeof window !== 'undefined' && window.Popup) || (typeof Popup !== 'undefined' ? Popup : null);
            if (Pdel && Pdel.show && typeof Pdel.show.confirm === 'function') {
                restoreDelete = Pdel.show.confirm.bind(Pdel.show);
                Pdel.show.confirm = () => Promise.resolve(1); // AFFIRMATIVE=确定(继续删除)
                suppressDelete = true;
            }
        }
        try {
            const success = await deleteCharacter(avatar, { deleteChats: true });
            if (suppressDelete && restoreDelete) Pdel.show.confirm = restoreDelete;
            if (success) {
                if (!silent) toastr.success(`✅ 已删除本地角色「${charName}」`);
                // 0.13.0 卡级：只清「这一张卡」的绑定/待确认标记（同名还有别的卡时不能误伤）
                try { __cardBindClear(avatar); __cardPendingClear(charName, avatar); } catch { }
                // 0.12.98 角色级身份映射一并清(与云端删除侧同口径), 防同名角色重导入串到已删云路径
                // 0.13.0 注意：同名还有别的卡时**不能清**——syncMap 是名字级共享的，清了会让留下的那张卡重复新建云端聊天文件
                const stillSameName = __cardsNamed(charName).length > 0;
                if (!stillSameName && settings.syncMap && settings.syncMap[charName]) { delete settings.syncMap[charName]; saveSettingsDebounced(); }
                // 官方函数已 removeCharacterFromUI 刷新列表；再补一次插件自己的列表刷新
                window.__renderRoleMultiList && window.__renderRoleMultiList('local');
                return true;
            }
            toastr.error(`删除本地角色「${charName}」失败`);
            return false;
        } catch (e) {
            if (suppressDelete && restoreDelete && Pdel) Pdel.show.confirm = restoreDelete;
            toastr.error('删除失败：' + e.message); return false;
        }
    }


    return {
        __isCardConflictErr,
        __parseCardManifestStrict,
        __cleanupCardVersionParts,
        __readCardAuthoritySha,
        __csCardBackendSig,
        __csSetCardPendingOp,
        __csClearCardPendingOp,
        __csPostWriteVerifyAndRepairMirror,
        resumePendingCardOps,
        __cardPutSmart,
        __cardGetSmart,
        getCharacterCardB64,
        blobToBase64,
        currentChatFileName,
        decideWorldUpload,
        __csCardJsonFromPng,
        __csCardRecheck,
        exportCharacter,
        __uploadWorldFor,
        getCharChatFileNames,
        readJobForPlan,
        __chatReadIssue,
        __chatReadIssuesTake,
        __csEmptyChatTake,
        __chatReadIssuesText,
        exportChats,
        pullAuto,
        csReallyGenerating,
        pushAuto,
        __csCurrentSyncTarget,
        __csCancelPendingAuto,
        __csQueueAuto,
        __csNoticeChatChange,
        pushCurrentCharacter,
        pushAllCharacters,
        importAllCharacters,
        pushSelectedCharacters,
        importSelectedCharacters,
        pullMergeCloudSuperset,
        pullCharacterChats,
        pullCurrentCharacter,
        pushCurrentChat,
        pullCurrentChat,
        __csHealHitCard,
        persistChatPointerStt,
        __csExecuteWorldbookPlanGroups,
        importCharFromCloud,
        chatStateSnapshot,
        loadImportedChat,
        importChatsTtNative,
        syncOpenChat,
        importCloudChatAsNew,
        readLocalChatMsgs,
        readLocalChatMsgsWithRetry,
        __csImportDivergedDialog,
        resolveCloudChatImport,
        deleteCharFromCloud,
        deleteLocalCharacter,
    };
}
