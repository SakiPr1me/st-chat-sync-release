// st-chat-sync / src/shared/state.js
// Plugin constants, default settings schema, CONFIG_KEEP_KEYS, and settings migration (zero DOM dependency).

export const EXTENSION_NAME = 'st_chat_sync';
export const PLUGIN_VERSION = '0.15.3';

export const DEFAULT_SETTINGS = {
    owner: '',
    repo: '',
    token: '',
    server: '',
    backend: '',
    cfUrl: '',
    cfKey: '',
    cfName: '',
    autoSync: false,
    autoSyncOnOpen: false,
    autoSyncOnSwitch: false,
    autoSyncOnSend: false,
    autoSyncOnReply: false,
    autoSyncReplyWaitSec: 20,
    lastCloudSha: {},
    lastLocalMTime: {},
    lastCloudMsgSha: {},
    syncMap: {},
    uploadBundle: undefined,
    connSlots: [],
    autoUpdate: true,
    ghBatchCommit: 'auto', // Preserve explicit true (legacy) or false (standard) on upgrade.
    floatEnabled: true,
    branchHud: true,
    floatUploadChat: true,
    floatImportChat: true,
    menuUploadChat: true,
    menuImportChat: true,
    floatPages: { conn: true, roles: true, char: true, wb: true, cln: true, cfg: true, asy: true },
};

export const CONFIG_KEEP_KEYS = new Set([
    'owner', 'repo', 'token',
    'lastCloudSha', 'lastLocalMTime', 'lastCloudMsgSha',
    'syncMap', 'backend', 'cfUrl', 'cfKey', 'cfName',
    'cardBind', 'cardPending', 'connSlots', 'gitlabBranch', 'ghBatchCommit',
]);

export const CS_CF_ADDR_FIXED_EXAMPLE = 'https://ywp-sync-f4e30b.pages.dev';
export const CS_CF_DEPLOY_CMD_WIN = 'curl.exe -fL -o deploy.cjs https://gitee.com/satosaki/tavern-synchronization-plugin/raw/master/cf-deploy/deploy.js && node deploy.cjs';
export const CS_CF_DEPLOY_CMD_SH = 'curl -fL -O https://gitee.com/satosaki/tavern-synchronization-plugin/raw/master/cf-deploy/cf-deploy.sh && chmod +x cf-deploy.sh && ./cf-deploy.sh';

export function initSettings(extensionSettings) {
    const root = extensionSettings && typeof extensionSettings === 'object' ? extensionSettings : {};
    const settings = (root[EXTENSION_NAME] = root[EXTENSION_NAME] || { ...DEFAULT_SETTINGS });
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (settings[k] === undefined) {
            const def = DEFAULT_SETTINGS[k];
            settings[k] = (def && typeof def === 'object') ? (Array.isArray(def) ? [...def] : { ...def }) : def;
        }
    }
    if (![true, false, 'auto'].includes(settings.ghBatchCommit)) {
        settings.ghBatchCommit = DEFAULT_SETTINGS.ghBatchCommit;
    }
    if (!settings.uiV2) {
        settings.autoSync = false;
        settings.autoSyncOnOpen = false;
        settings.autoSyncOnSwitch = false;
        delete settings.autoSyncOnClose;
        settings.uiV2 = true;
    }
    return settings;
}
