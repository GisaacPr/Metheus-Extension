import TabRegistry, { Asbplayer } from '@/services/tab-registry';
import ImageCapturer from '@/services/image-capturer';
import VideoHeartbeatHandler from '@/handlers/video/video-heartbeat-handler';
import RecordMediaHandler from '@/handlers/video/record-media-handler';
import RerecordMediaHandler from '@/handlers/video/rerecord-media-handler';
import StartRecordingMediaHandler from '@/handlers/video/start-recording-media-handler';
import StopRecordingMediaHandler from '@/handlers/video/stop-recording-media-handler';
import ToggleSubtitlesHandler from '@/handlers/video/toggle-subtitles-handler';
import SyncHandler from '@/handlers/video/sync-handler';
import HttpPostHandler from '@/handlers/video/http-post-handler';
import VideoToAsbplayerCommandForwardingHandler from '@/handlers/video/video-to-asbplayer-command-forwarding-handler';
import AsbplayerToVideoCommandForwardingHandler from '@/handlers/asbplayer/asbplayer-to-video-command-forwarding-handler';
import AsbplayerV2ToVideoCommandForwardingHandler from '@/handlers/asbplayerv2/asbplayer-v2-to-video-command-forwarding-handler';
import AsbplayerHeartbeatHandler from '@/handlers/asbplayerv2/asbplayer-heartbeat-handler';
import RefreshSettingsHandler from '@/handlers/popup/refresh-settings-handler';
import { CommandHandler } from '@/handlers/command-handler';
import TakeScreenshotHandler from '@/handlers/video/take-screenshot-handler';
import AudioRecorderService from '@/services/audio-recorder-service';
import AudioBase64Handler from '@/handlers/offscreen-document/audio-base-64-handler';
import AckTabsHandler from '@/handlers/asbplayerv2/ack-tabs-handler';
import OpenExtensionShortcutsHandler from '@/handlers/asbplayerv2/open-extension-shortcuts-handler';
import ExtensionCommandsHandler from '@/handlers/asbplayerv2/extension-commands-handler';
import OpenAsbplayerSettingsHandler from '@/handlers/video/open-asbplayer-settings-handler';
import CaptureVisibleTabHandler from '@/handlers/foreground/capture-visible-tab-handler';
import CopyToClipboardHandler from '@/handlers/video/copy-to-clipboard-handler';
import SettingsUpdatedHandler from '@/handlers/asbplayerv2/settings-updated-handler';
import {
    Command,
    CopySubtitleMessage,
    ExtensionToAsbPlayerCommand,
    ExtensionToVideoCommand,
    Message,
    TakeScreenshotMessage,
    ToggleRecordingMessage,
    ToggleVideoSelectMessage,
} from '@metheus/common';
import { IndexedDBCopyHistoryRepository } from '@metheus/common/copy-history';
import { SettingsProvider, matchInterfaceLanguage, prefixedSettings } from '@metheus/common/settings';
import VideoDisappearedHandler from '@/handlers/video/video-disappeared-handler';
import { ExtensionSettingsStorage } from '@/services/extension-settings-storage';
import LoadSubtitlesHandler from '@/handlers/asbplayerv2/load-subtitles-handler';
import ToggleSidePanelHandler from '@/handlers/video/toggle-side-panel-handler';
import OpenSidePanelHandler from '@/handlers/video/open-side-panel-handler';
import CopySubtitleHandler from '@/handlers/asbplayerv2/copy-subtitle-handler';
import { RequestingActiveTabPermissionHandler } from '@/handlers/video/requesting-active-tab-permission';
import { CardPublisher } from '@/services/card-publisher';
import { popupHistoryItem } from '@/services/popup-history-item';
import AckMessageHandler from '@/handlers/video/ack-message-handler';
import PublishCardHandler from '@/handlers/asbplayerv2/publish-card-handler';
import BulkExportCancellationHandler from '@/handlers/asbplayerv2/bulk-export-cancellation-handler';
import BulkExportStartedHandler from '@/handlers/asbplayerv2/bulk-export-started-handler';
import { allowLocalCardChannel, isFirefoxBuild } from '@/services/build-flags';
import { CaptureStreamAudioRecorder, OffscreenAudioRecorder } from '@/services/audio-recorder-delegate';
import RequestModelHandler from '@/handlers/mobile-overlay/request-model-handler';
import CurrentTabHandler from '@/handlers/mobile-overlay/current-tab-handler';
import UpdateMobileOverlayModelHandler from '@/handlers/video/update-mobile-overlay-model-handler';
import { isMobile } from '@metheus/common/device-detection/mobile';
import RequestSubtitlesHandler from '@/handlers/asbplayerv2/request-subtitles-handler';
import RequestCurrentSubtitleHandler from '@/handlers/asbplayerv2/request-current-subtitle-handler';
import MobileOverlayForwarderHandler from '@/handlers/mobile-overlay/mobile-overlay-forwarder-handler';
import RequestCopyHistoryHandler from '@/handlers/asbplayerv2/request-copy-history-handler';
import DeleteCopyHistoryHandler from '@/handlers/asbplayerv2/delete-copy-history-handler';
import ClearCopyHistoryHandler from '@/handlers/asbplayerv2/clear-copy-history-handler';
import SaveCopyHistoryHandler from '@/handlers/asbplayerv2/save-copy-history-handler';
import PageConfigHandler from '@/handlers/asbplayerv2/page-config-handler';
import EncodeMp3Handler from '@/handlers/video/encode-mp3-handler';
import DictionaryMessageHandler from '@/handlers/dictionary-message-handler';
import MetheusTogglePopupHandler from '@/handlers/metheus/metheus-toggle-popup-handler';
import MetheusShowPopupHandler from '@/handlers/metheus/metheus-show-popup-handler';
import { getMetheusSyncService, setMetheusBroadcastTabFilter } from '@/services/metheus-sync';
import { isLegacyV0Closed, parseImmersionSession, parseWordSource } from '@metheus/common/contracts';
import { getImmersionBackpack } from '@/services/immersion-backpack';
import {
    acknowledgeCard,
    ensureOutboxMigrated,
    flushOutbox,
    OFFERED_CARD_IN_FLIGHT_MS,
    getCardOutbox,
    getOutboxStatus,
    submitMinedCardOnce,
} from '@/services/card-delivery';
import { getMetheusDictionaryService } from '@/services/metheus-dictionary';
import { getOnlineDictionaryService } from '@/services/online-dictionary';
import { normalizeLangCode } from '@/services/language-utils';
import { resolveIdentityTranslation, translateViaGtx } from '@/services/browser-translation';
import {
    createRateLimiter,
    isBridgeSender,
    parseWordRef,
    parseWordStatusUpdate,
    readClaimedAccount,
    sanitizeBridgeConfig,
} from '@/services/bridge-guard';
import {
    isBridgePageOrigin,
    isCardChannelOrigin,
    isLocalCardChannelAllowed,
    resolveMetheusUrl,
    setLocalCardChannelAllowed,
    trustedSenderOrigin,
} from '@/services/trusted-origin';
import { BridgeSession, type BridgeConnection } from '@/services/bridge-session';
import { fetchLocalization } from '@/services/localization-fetcher';
import { createBridgeHandlers } from '@/services/bridge-handlers';
import { createBroadcastTabFilter } from '@/services/bridge-routing';
import { webSyncedSettingsChange } from '@/services/web-synced-settings';
import { getContributionStore } from '@/services/subtitle-contributions';

const METHEUS_STANDARD_NOTE_TYPE = 'STANDARD' as const;

export default defineBackground(() => {
    if (!isFirefoxBuild) {
        browser.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
    }

    setLocalCardChannelAllowed(allowLocalCardChannel());
    const settingsStorage = new ExtensionSettingsStorage();
    const settings = new SettingsProvider(settingsStorage);
    const outbox = getCardOutbox();
    const deliveryDeps = {
        settings,
        outbox,
        broadcast: (data: any) => getMetheusSyncService(settings).broadcastUpdate(data),
    };

    // Who is connected through the bridge (HELLO_ACK) and which account the extension holds data for.
    const BRIDGE_CONNECTIONS_KEY = 'metheusBridgeConnections';
    const heldAccountId = async () => {
        const value = await settings.getSingle('metheusUserId');
        return typeof value === 'string' && value.length > 0 ? value : undefined;
    };
    const bridgeSession = new BridgeSession({
        getAccountId: heldAccountId,
        saveAccount: (uid) => settings.set({ metheusUserId: uid, metheusEnabled: true }),
        onAccountChanged: async () => {
            console.warn('[Bridge] The Metheus account changed: clearing the data of the previous account');
            await getMetheusSyncService(settings).resetAccountData();
            await getImmersionBackpack().reset();
            // The mining deck belonged to the previous account, in every profile (the account is global).
            await settings.set({ metheusTargetDeckId: '' });
            const otherProfiles = (await settingsStorage.profiles()).map((profile) => profile.name);
            await browser.storage.local.remove(
                otherProfiles.map((name) => Object.keys(prefixedSettings({ metheusTargetDeckId: '' }, name))[0])
            );
            browser.runtime.sendMessage({ type: 'METHEUS_CONFIG_UPDATED' }).catch(() => undefined);
        },
        // storage.session survives service worker restarts but not the browser: connections follow the tabs.
        load: async () => {
            const stored = await browser.storage.session?.get(BRIDGE_CONNECTIONS_KEY);
            return stored?.[BRIDGE_CONNECTIONS_KEY] as Record<string, BridgeConnection> | undefined;
        },
        save: async (connections) => {
            await browser.storage.session?.set({ [BRIDGE_CONNECTIONS_KEY]: connections });
        },
        isTabAlive: async (tabId) => {
            const tab = await browser.tabs.get(tabId);
            return !tab.url || isBridgePageOrigin(tab.url, isLocalCardChannelAllowed());
        },
    });
    // Per-user web database: whatever the extension pushes (cards, live words, settings) is stored by the page under
    // ITS account, so it only goes to tabs that answered the handshake with the account the data belongs to.
    // Without creating the sync service: it reads the whole vocabulary when created, and most wakes never need it.
    setMetheusBroadcastTabFilter(
        createBroadcastTabFilter({
            getAccountId: heldAccountId,
            connectionFor: (tabId) => bridgeSession.connectionFor(tabId),
        })
    );
    browser.tabs.onRemoved.addListener((tabId) => {
        void bridgeSession.forget(tabId);
    });
    // A tab that navigates or reloads is a different page: its handshake (and the account it vouched for) does not
    // carry over; the new page answers its own HELLO. Only top-level loads fire this with status 'loading'.
    browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
        if (changeInfo.status === 'loading') void bridgeSession.forget(tabId);
    });
    // Credentials left by older versions are not used for anything: drop them. The web host is fixed.
    void (async () => {
        try {
            const stored = await settings.get(['metheusApiKey', 'metheusToken', 'metheusUrl']);
            const updates: Record<string, string> = {};
            if (stored.metheusApiKey) updates.metheusApiKey = '';
            if (stored.metheusToken) updates.metheusToken = '';
            const url = resolveMetheusUrl(stored.metheusUrl, allowLocalCardChannel());
            if (stored.metheusUrl !== url) updates.metheusUrl = url;
            if (Object.keys(updates).length > 0) await settings.set(updates as any);
        } catch (e) {
            console.warn('[Bridge] Settings cleanup failed', e);
        }
    })();

    // Cards of the old storage.local queue move to the outbox; pending cards are offered again on every start.
    void ensureOutboxMigrated(deliveryDeps)
        .then(() => outbox.purgeDelivered())
        .then(() => flushOutbox(deliveryDeps))
        .catch((e) => console.warn('[CardOutbox] Startup flush failed', e));
    // Clean expired online dictionary cache on startup
    getOnlineDictionaryService()
        .cleanExpiredCache()
        .catch(() => {});

    const broadcastWordStatusUpdateToVideoTabs = async (word: string, language: string, status: number) => {
        const payload = {
            sender: 'metheus-web',
            message: {
                command: 'metheus-word-status-updated',
                word,
                language,
                status,
            },
        };

        try {
            const tabs = await browser.tabs.query({ url: ['http://*/*', 'https://*/*'] });
            await Promise.all(
                tabs
                    .filter((tab) => tab.id !== undefined)
                    .map((tab) => browser.tabs.sendMessage(tab.id!, payload).catch(() => undefined))
            );
        } catch (error) {
            console.warn('[LN Background] Failed to broadcast word-status update to tabs', error);
        }
    };

    const normalizeDictionaryLanguage = (language?: string) => normalizeLangCode(language) ?? 'en';

    let _dictionaryHandler: DictionaryMessageHandler | null = null;

    const ensureDictionaryDownloadedForLanguage = async (language?: string, source: string = 'unknown') => {
        const normalizedLanguage = normalizeDictionaryLanguage(language);

        try {
            const dictionaryService = getMetheusDictionaryService(settings);
            const alreadyDownloaded = await dictionaryService.isLanguageDownloaded(normalizedLanguage);
            if (alreadyDownloaded) {
                // Warm the cache in the background context, which is the context
                // that services content-script dictionary IPC requests.
                void dictionaryService.preloadLanguage(normalizedLanguage).catch((error) => {
                    console.warn(`[LN Dictionary] Background preload failed for '${normalizedLanguage}'`, error);
                });
                return;
            }

            console.log(`[LN Dictionary] Auto-downloading '${normalizedLanguage}' (source: ${source})`);

            if (_dictionaryHandler) {
                await _dictionaryHandler.enqueueDownload(normalizedLanguage);
            } else {
                // Fallback: use runtime message
                await browser.runtime.sendMessage({
                    sender: 'metheus-client',
                    message: {
                        command: 'dictionary-download',
                        messageId: `auto-dict-${Date.now()}-${normalizedLanguage}`,
                        language: normalizedLanguage,
                    },
                });
            }

            console.log(`[LN Dictionary] Auto-download queued for '${normalizedLanguage}'`);
        } catch (error) {
            console.error(
                `[LN Dictionary] Auto-download failed for '${normalizedLanguage}' (source: ${source})`,
                error
            );
        }
    };

    const startListener = async () => {
        const targetLanguage = await settings.getSingle('metheusTargetLanguage');
        void ensureDictionaryDownloadedForLanguage(targetLanguage, 'startup');
    };

    // Page-driven mutations (destructive or settings-changing) come from the Metheus page, so they are capped.
    const allowBridgeDelete = createRateLimiter(3000, 60_000);
    const allowBridgeStatus = createRateLimiter(6000, 60_000);
    const allowBridgeConfig = createRateLimiter(30, 60_000);
    const allowBridgeAuth = createRateLimiter(10, 60_000);
    const allowBridgeHello = createRateLimiter(30, 60_000);
    const allowBridgeBackpack = createRateLimiter(600, 60_000);

    const bridgeHandlers = createBridgeHandlers({
        runtimeId: browser.runtime.id,
        session: bridgeSession,
        getConfiguredUrl: async () => {
            const value = await settings.getSingle('metheusUrl');
            return typeof value === 'string' ? value : undefined;
        },
        allowLocal: allowLocalCardChannel,
        sync: {
            waitForCache: () => getMetheusSyncService(settings).waitForCache(),
            getBackpackData: () => getMetheusSyncService(settings).getBackpackData(),
            clearBackpackData: (wordKeys, revs) => getMetheusSyncService(settings).clearBackpackData(wordKeys, revs),
            applyWordsSnapshot: (version, words) => getMetheusSyncService(settings).applyWordsSnapshot(version, words),
            applyWordsDelta: (baseVersion, version, changes) =>
                getMetheusSyncService(settings).applyWordsDelta(baseVersion, version, changes),
        },
        immersion: {
            list: () => getImmersionBackpack().list(),
            clear: (receipt) => getImmersionBackpack().clear(receipt),
        },
        flushOutbox: (options) =>
            void flushOutbox(
                deliveryDeps,
                options?.skipInFlight ? { skipOfferedWithinMs: OFFERED_CARD_IN_FLIGHT_MS } : {}
            ),
        allow: { auth: allowBridgeAuth, hello: allowBridgeHello, backpack: allowBridgeBackpack },
    });
    // Runs `run` only for a page whose handshake matches the account held; otherwise answers with the refusal.
    const whenAuthorized = (sender: any, sendResponse: (response: unknown) => void, run: () => void) => {
        bridgeHandlers.guard(sender).then(
            (denied) => (denied ? sendResponse(denied) : run()),
            (error) => sendResponse({ success: false, error: error?.message || 'Unknown error' })
        );
    };
    const requireAuthorized = async (sender: any, claimedAccountId?: string) => {
        const denied = await bridgeHandlers.guard(sender, claimedAccountId);
        if (denied) throw new Error(String(denied.error));
    };
    const reply = (promise: Promise<unknown>, sendResponse: (response: unknown) => void) => {
        promise.then(sendResponse, (error) => {
            console.warn('[Bridge] Request failed', error);
            sendResponse({ success: false, error: error?.message || 'Unknown error' });
        });
    };

    // E-C4 FIX: Single unified onMessageExternal listener.
    // CRITICAL for MV3: MUST return true for async operations, false/undefined closes port
    browser.runtime.onMessageExternal.addListener((request: any, sender: any, sendResponse: any) => {
        if (!request || !request.type) return false;

        // End of the v0 compatibility window (off until LEGACY_V0_ENFORCE_SUNSET is flipped in the contract).
        if (isLegacyV0Closed()) {
            sendResponse({ success: false, error: 'legacy-channel-closed' });
            return false;
        }

        // The manifest already limits who can connect, but localhost covers every dev server
        // on the machine: only exact Metheus origins may drive the extension.
        // Production builds only answer https://metheus.app (the manifest still lists localhost for v0 development).
        const trustedOrigin = trustedSenderOrigin(sender);
        if (!trustedOrigin || !isBridgePageOrigin(trustedOrigin, allowLocalCardChannel())) {
            console.warn('[Background] Ignoring external message from untrusted origin:', request.type);
            return false;
        }

        // --- METHEUS STATS UPDATE ---
        if (request.type === 'METHEUS_UPDATE_STATS') {
            console.log('[LN Background] Received stats update from Web App', request.stats);
            whenAuthorized(sender, sendResponse, () => {
                void getMetheusSyncService(settings).applyWebStats(request.stats);
                sendResponse({ received: true });
            });
            return true; // CRITICAL: Return true to keep port open
        }

        // --- METHEUS DELETE WORD ---
        if (request.type === 'METHEUS_DELETE_WORD') {
            const ref = parseWordRef(request);
            if (!ref || !allowBridgeDelete()) {
                sendResponse({ success: false, error: 'Invalid or throttled request' });
                return true;
            }
            whenAuthorized(sender, sendResponse, () => {
                void getMetheusSyncService(settings).removeCachedWord(ref.word, ref.language);
                sendResponse({ success: true });
            });
            return true; // CRITICAL: Return true to keep port open
        }

        console.log('[Background] Received external message:', request.type, sender);

        // --- HANDSHAKE: AUTH (v0 only) ---
        if (request.type === 'METHEUS_AUTH_SUCCESS') {
            reply(bridgeHandlers.authSuccess(request, sender), sendResponse);
            return true; // Keep channel open for async response
        }

        // --- MOCHILA: HANDOFF ---
        if (request.type === 'METHEUS_GET_BACKPACK') {
            console.log('[Background] Web App requested Backpack contents');
            whenAuthorized(sender, sendResponse, () => {
                const syncService = getMetheusSyncService(settings);
                // The web is alive (it asks on every focus): offer it any card still waiting for its ACK, except the
                // ones offered a moment ago (still on their way).
                void flushOutbox(deliveryDeps, { skipOfferedWithinMs: OFFERED_CARD_IN_FLIGHT_MS });
                syncService
                    .waitForCache()
                    .then(() => {
                        const words = syncService.getBackpackData();
                        console.log(`[Background] Returning ${words.length} buffered items`);
                        sendResponse({ success: true, words });
                    })
                    .catch((error) => {
                        console.error('[Background] Backpack read failed', error);
                        sendResponse({ success: false, error: error?.message || 'Unknown error' });
                    });
            });
            return true; // Async response - CRITICAL
        }

        if (request.type === 'METHEUS_CLEAR_BACKPACK') {
            const { wordKeys } = request;
            // The external (v0) channel clears by key only.
            if (!Array.isArray(wordKeys) || wordKeys.length === 0) {
                sendResponse({ success: false, error: 'No keys provided' });
                return true;
            }
            whenAuthorized(sender, sendResponse, () => {
                getMetheusSyncService(settings)
                    .clearBackpackData(wordKeys)
                    .then(
                        () => sendResponse({ success: true }),
                        (error) => sendResponse({ success: false, error: error?.message || 'Unknown error' })
                    );
            });
            return true; // Async
        }

        // --- PROXY: UPDATE WORD STATUS ---
        if (request.type === 'METHEUS_UPDATE_WORD_STATUS') {
            const update = parseWordStatusUpdate(request);
            if (!update || !allowBridgeStatus()) {
                sendResponse({ success: false, error: 'Invalid or throttled request' });
                return true;
            }
            const { word, language, status } = update;

            whenAuthorized(sender, sendResponse, () => {
                const syncService = getMetheusSyncService(settings);
                syncService
                    .waitForCache()
                    .then(() => syncService.updateWordStatus(word, language, status))
                    .then(() => {
                        void broadcastWordStatusUpdateToVideoTabs(word, language, status);
                        sendResponse({ success: true });
                    })
                    .catch((error) => {
                        console.error('[Background] Proxy update failed', error);
                        sendResponse({ success: false, error: error?.message || 'Unknown error' });
                    });
            });
            return true; // Async
        }

        // If we got here, we don't recognize this message type
        return false;
    });

    // Also listen for internal messages (if sent via bridge/content script)
    browser.runtime.onMessage.addListener((message: any, sender: any, sendResponse: any) => {
        if (message && message.type === 'METHEUS_TRANSLATE_REQUEST') {
            const payload = message.payload || {};
            const text = typeof payload.text === 'string' ? payload.text : '';
            const sourceLang = typeof payload.sourceLang === 'string' ? payload.sourceLang : 'auto';
            const targetLang = typeof payload.targetLang === 'string' ? payload.targetLang : 'en';

            (async () => {
                const identity = resolveIdentityTranslation(text, sourceLang, targetLang);
                if (identity) {
                    sendResponse({ translated: identity, provider: 'identity' });
                    return;
                }

                const translated = await translateViaGtx(text, sourceLang, targetLang);
                sendResponse({
                    translated,
                    provider: translated ? 'gtx-background' : 'none',
                });
            })().catch((error) => {
                console.warn('[LN Background] Translation request failed', error);
                sendResponse({
                    translated: null,
                    provider: 'none',
                    error: error instanceof Error ? error.message : 'Translation failed',
                });
            });

            return true;
        }

        if (message && message.type === 'METHEUS_DELETE_WORD') {
            const ref = parseWordRef(message);
            if (!isBridgeSender(sender, browser.runtime.id) || !ref || !allowBridgeDelete()) {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            const syncService = getMetheusSyncService(settings);
            requireAuthorized(sender)
                .then(() => syncService.waitForCache())
                .then(() => syncService.removeCachedWord(ref.word, ref.language))
                .then(() => {
                    sendResponse({ success: true });
                })
                .catch((error) => {
                    console.error('[LN Background] Internal delete failed', error);
                    sendResponse({ success: false, error: error?.message || 'Unknown error' });
                });
            return true;
        }

        // Subtitles collected on YouTube/Netflix: the background is the only writer of the queue. Never from a Metheus tab.
        if (message && message.type === 'METHEUS_SUBTITLE_CONTRIBUTION') {
            if (isBridgeSender(sender, browser.runtime.id) || !message.item || typeof message.item !== 'object') {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            getContributionStore()
                .add(message.item)
                .then(
                    () => sendResponse({ success: true }),
                    (error) => sendResponse({ success: false, error: error?.message || 'Unknown error' })
                );
            return true;
        }

        // The bridge offers the queue to the web and reports the tracks it resolved.
        if (
            message &&
            (message.type === 'METHEUS_CONTRIBUTIONS_LIST' || message.type === 'METHEUS_CONTRIBUTIONS_RESOLVED')
        ) {
            if (!isBridgeSender(sender, browser.runtime.id)) {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            const store = getContributionStore();
            const keys = Array.isArray(message.keys)
                ? message.keys.filter((key: unknown): key is string => typeof key === 'string').slice(0, 100)
                : [];
            (message.type === 'METHEUS_CONTRIBUTIONS_LIST'
                ? store
                      .list({ after: typeof message.after === 'string' ? message.after : undefined })
                      .then((items) => ({ success: true, items }))
                : store.acknowledge(keys).then(() => ({ success: true }))
            ).then(sendResponse, (error) => sendResponse({ success: false, error: error?.message || 'Unknown error' }));
            return true;
        }

        // Time a video played on a streaming site (immersion-clock in the page). Never from a Metheus tab.
        if (message && message.type === 'METHEUS_IMMERSION_SESSION') {
            const session = parseImmersionSession(message.session);
            if (!session || isBridgeSender(sender, browser.runtime.id)) {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            getImmersionBackpack()
                .record(session)
                .then(
                    () => sendResponse({ success: true }),
                    (error) => sendResponse({ success: false, error: error?.message || 'Unknown error' })
                );
            return true;
        }

        if (message && message.type === 'METHEUS_UPDATE_WORD_STATUS') {
            const update = parseWordStatusUpdate(message);
            // Video tabs of the extension itself also send this; Metheus tabs go through the throttle.
            const fromBridge = isBridgeSender(sender, browser.runtime.id);
            if (!update || (fromBridge && !allowBridgeStatus())) {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            const { word, language, status } = update;
            const encounters = typeof message.encounters === 'number' ? message.encounters : undefined;
            // Only the extension's own pages say where a word came from; a Metheus tab never does.
            const source = fromBridge ? undefined : parseWordSource(message.source);
            const syncService = getMetheusSyncService(settings);
            (fromBridge ? requireAuthorized(sender) : Promise.resolve())
                .then(() => syncService.waitForCache())
                .then(() => syncService.updateWordStatus(word, language, status, encounters, source))
                .then(() => {
                    void broadcastWordStatusUpdateToVideoTabs(word, language, status);
                    sendResponse({ success: true });
                })
                .catch((error) => {
                    console.error('[LN Background] Internal word-status update failed', error);
                    sendResponse({ success: false, error: error?.message || 'Unknown error' });
                });
            return true;
        }

        if (message && message.type === 'METHEUS_CARD_CREATED_ACK') {
            if (!isBridgeSender(sender, browser.runtime.id)) {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            (async () => {
                // Only the configured app may confirm a card: any other localhost page could forge the ACK.
                const configuredUrl = await settings.getSingle('metheusUrl');
                if (
                    !isCardChannelOrigin(sender.url ?? sender.origin, {
                        configuredUrl: typeof configuredUrl === 'string' ? configuredUrl : undefined,
                        allowLocal: allowLocalCardChannel(),
                    })
                ) {
                    console.warn('[LN Background] Ignoring card ACK from a non-card origin');
                    sendResponse({ success: false, error: 'Rejected' });
                    return;
                }
                // The card was written to the database of the account the page is signed in with: only a page that
                // answered the handshake with the card's account may confirm it.
                await bridgeHandlers.settled();
                const connection = await bridgeSession.connectionFor(sender.tab?.id);
                const outcome = await acknowledgeCard(outbox, message, { accountId: connection?.uid });
                if (!outcome) {
                    sendResponse({ success: false, error: 'Missing requestId/cardId' });
                    return;
                }
                if (outcome.rejected) {
                    console.warn('[LN Background] Ignoring a card ACK from a page signed in with another account');
                    sendResponse({ success: false, error: outcome.rejected });
                    return;
                }

                // A repeated ACK (the web answers every replay) must not notify or write the history twice.
                if (!outcome.firstTime && outcome.entry) {
                    sendResponse({ success: true, duplicate: true });
                    return;
                }

                const { cardId } = outcome;
                const requestId = outcome.requestId;
                const entry = outcome.entry;
                const resolvedSenderTabId =
                    typeof message.senderTabId === 'number' ? message.senderTabId : entry?.senderTabId;

                if (requestId && typeof resolvedSenderTabId === 'number') {
                    try {
                        await browser.tabs.sendMessage(resolvedSenderTabId, {
                            sender: 'metheus-web',
                            message: {
                                command: 'metheus-card-created-ack',
                                requestId,
                                cardId,
                            },
                        });
                    } catch (e) {
                        console.warn('[LN Background] Could not forward card-created ACK to the source tab', e);
                    }
                }

                // The card is confirmed by the web: only now does the video get its "exported" notice.
                if (entry?.exportNotice) {
                    try {
                        await browser.tabs.sendMessage(entry.exportNotice.tabId, {
                            sender: 'asbplayer-extension-to-video',
                            message: entry.exportNotice.message,
                            src: entry.exportNotice.src,
                        });
                    } catch (e) {
                        console.warn('[LN Background] Could not send the exported notice', e);
                    }
                }

                // Store cardId mapping for mining history (cross-context: background → side panel)
                if (requestId) {
                    try {
                        const deckId = entry?.deckId;
                        const cardMappingKey = `metheusCardIdFor_${requestId}`;
                        await browser.storage.local.set({
                            [cardMappingKey]: { cardId, deckId, requestId },
                        });
                        // Also update IndexedDB copy history record if accessible
                        const copyHistorySettings = await settings.get(['miningHistoryStorageLimit']);
                        const copyHistoryRepo = new IndexedDBCopyHistoryRepository(
                            copyHistorySettings.miningHistoryStorageLimit ?? 1000
                        );
                        await copyHistoryRepo.updateMetheusIds(requestId, cardId, deckId);
                    } catch (e) {
                        console.warn('[LN Background] Failed to update mining history cardId:', e);
                    }
                }

                sendResponse({ success: true });
            })().catch((error) => {
                console.warn('[LN Background] Failed to process card-created ACK', error);
                sendResponse({ success: false, error: error?.message || 'Failed to process ACK' });
            });

            return true;
        }

        // The bridge asks for the pending cards every time a Metheus page loads (reconnect).
        if (message && message.type === 'METHEUS_OUTBOX_FLUSH') {
            if (!isBridgeSender(sender, browser.runtime.id)) {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            flushOutbox(deliveryDeps).then(
                (sent) => sendResponse({ success: true, sent }),
                (error) => sendResponse({ success: false, error: error?.message || 'Flush failed' })
            );
            return true;
        }

        // "N pending cards" for the popup.
        if (message && message.type === 'METHEUS_OUTBOX_STATUS') {
            getOutboxStatus(deliveryDeps).then(
                (counts) => sendResponse({ success: true, ...counts }),
                (error) => sendResponse({ success: false, error: error?.message || 'Status failed' })
            );
            return true;
        }

        if (message && message.type === 'METHEUS_OPEN_CARD_EDITOR') {
            const cardId = message?.payload?.cardId;
            if (!cardId) {
                sendResponse({ success: false, error: 'Missing cardId' });
                return true;
            }

            settings
                .getSingle('metheusUrl')
                .then((origin) => {
                    const baseOrigin =
                        typeof origin === 'string' && origin.trim().length > 0
                            ? origin.replace(/\/$/, '')
                            : 'https://metheus.app';
                    const url = `${baseOrigin}/browser?mode=edit&cardId=${encodeURIComponent(cardId)}`;
                    return browser.tabs.create({ url, active: true });
                })
                .then(() => sendResponse({ success: true }))
                .catch((error) => {
                    console.error('[LN Background] Failed to open card editor URL', error);
                    sendResponse({ success: false, error: error?.message || 'Unknown error' });
                });

            return true;
        }

        if (message && message.type === 'METHEUS_CREATE_CARD') {
            const payload = message.payload || {};
            const syncService = getMetheusSyncService(settings);

            syncService
                .waitForCache()
                .then(async () => {
                    const lnSettings = await settings.get(['metheusTargetDeckId']);
                    const card = {
                        fields: payload.fields || {},
                        deckId: payload.deckId || lnSettings.metheusTargetDeckId || '',
                        noteTypeId: METHEUS_STANDARD_NOTE_TYPE,
                        targetLanguage: payload.language || 'en',
                        createdAt: Date.now(),
                    };
                    const requestId = payload.requestId || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                    const senderTabId = sender?.tab?.id;

                    // Stored in the outbox before anything else: the card is safe even if no tab is open. The popup
                    // resends the same requestId when it got no ACK in time: that must not count (or log) the card twice.
                    const { duplicate } = await submitMinedCardOnce(
                        deliveryDeps,
                        { card, requestId, senderTabId },
                        async () => {
                            await syncService.recordMiningActivity();

                            // Save to mining history
                            try {
                                const copyHistorySettings = await settings.get(['miningHistoryStorageLimit']);
                                const copyHistoryRepo = new IndexedDBCopyHistoryRepository(
                                    copyHistorySettings.miningHistoryStorageLimit ?? 1000
                                );
                                await copyHistoryRepo.save(popupHistoryItem(requestId, payload));
                            } catch (e) {
                                console.warn('[LN Background] Failed to save to mining history:', e);
                            }
                        }
                    );

                    console.log('[LN Background] Card broadcasted to web', {
                        deckId: card.deckId,
                        noteTypeId: card.noteTypeId,
                        requestId,
                        senderTabId,
                        duplicate,
                    });

                    sendResponse({ success: true, card, requestId, senderTabId });
                })
                .catch((error) => {
                    console.error('[LN Background] Internal create-card failed', error);
                    sendResponse({ success: false, error: error?.message || 'Unknown error' });
                });

            return true;
        }

        if (message && message.type === 'METHEUS_UPDATE_STATS') {
            if (!isBridgeSender(sender, browser.runtime.id)) {
                return false;
            }
            console.log('[LN Background] Received stats update via Bridge');
            const syncService = getMetheusSyncService(settings);
            requireAuthorized(sender)
                .then(() => syncService.applyWebStats(message.stats))
                .catch(() => undefined);
            return; // Don't keep port open for this one
        }

        // MOCHILA: Receive config (decks, noteTypes) from Web App via Bridge
        if (message && message.type === 'METHEUS_UPDATE_CONFIG') {
            const config: any = sanitizeBridgeConfig(message.config);
            const claimed = readClaimedAccount(message);
            if (!isBridgeSender(sender, browser.runtime.id) || !config || !claimed.ok || !allowBridgeConfig()) {
                sendResponse({ success: false, error: 'Rejected' });
                return false;
            }
            const syncService = getMetheusSyncService(settings);

            // A config that names its account is applied only if it is the account THIS tab answered the handshake
            // with (otherwise it is the previous account's config arriving late); without the field: as before.
            requireAuthorized(sender, claimed.accountId)
                .then(() => syncService.updateConfig(config))
                .then(async () => {
                    const settingsUpdates: Record<string, string> = {};
                    const currentDeckSetting = await settings.getSingle('metheusTargetDeckId');

                    if (typeof config.targetLanguage === 'string' && config.targetLanguage.length > 0) {
                        settingsUpdates.metheusTargetLanguage = config.targetLanguage;
                    }

                    if (typeof config.miningDeckId === 'string') {
                        const incomingDeckId = config.miningDeckId.trim();
                        const currentDeckId = typeof currentDeckSetting === 'string' ? currentDeckSetting.trim() : '';
                        const shouldKeepCurrentDeck =
                            (incomingDeckId === '' || incomingDeckId === 'default') &&
                            currentDeckId.length > 0 &&
                            currentDeckId !== 'default';

                        if (!shouldKeepCurrentDeck) {
                            settingsUpdates.metheusTargetDeckId = incomingDeckId;
                        }
                    }

                    if (typeof config.interfaceLanguage === 'string' && config.interfaceLanguage.length > 0) {
                        settingsUpdates.language = config.interfaceLanguage;
                    }

                    settingsUpdates.metheusNoteType = METHEUS_STANDARD_NOTE_TYPE;

                    if (Object.keys(settingsUpdates).length > 0) {
                        await settings.set(settingsUpdates as any);
                    }

                    // Store auxiliary language metadata for future use
                    await browser.storage.local.set({
                        ln_cached_native_language: config.nativeLanguage || '',
                        ln_cached_interface_language: config.interfaceLanguage || '',
                    });

                    // Notify extension UIs to refresh deck/noteType lists instantly
                    console.log('[LN Bridge] Config applied', {
                        decks: Array.isArray(config.decks) ? config.decks.length : 0,
                        noteTypes: Array.isArray(config.noteTypes) ? config.noteTypes.length : 0,
                        targetLanguage: config.targetLanguage,
                        miningDeckId: config.miningDeckId,
                    });
                    void ensureDictionaryDownloadedForLanguage(config.targetLanguage, 'bridge-config');
                    browser.runtime.sendMessage({ type: 'METHEUS_CONFIG_UPDATED' }).catch(() => undefined);

                    sendResponse({ success: true });
                })
                .catch((error) => {
                    console.error('[LN Background] Failed to apply config update', error);
                    sendResponse({ success: false, error: error?.message || 'Unknown error' });
                });

            return true;
        }

        // v0 pages: AUTH_PUSH announces the account. v1 pages answer the HELLO instead and never push auth.
        if (message && message.type === 'METHEUS_AUTH_PUSH') {
            reply(bridgeHandlers.authPush(message, sender), sendResponse);
            return true;
        }

        // v1 handshake: the page answered our HELLO with the account it is signed in with.
        if (message && message.type === 'METHEUS_HELLO_ACK') {
            reply(bridgeHandlers.helloAck(message, sender), sendResponse);
            return true;
        }

        // v1 transport of the backpack (v0 pages use the external channel).
        if (
            message &&
            (message.type === 'METHEUS_GET_BACKPACK' ||
                message.type === 'METHEUS_CLEAR_BACKPACK' ||
                message.type === 'METHEUS_WORDS_SNAPSHOT' ||
                message.type === 'METHEUS_WORDS_DELTA')
        ) {
            reply(bridgeHandlers.backpack(message, sender), sendResponse);
            return true;
        }

        // Live connection for the popup: connected = a Metheus page answered the handshake.
        if (message && message.type === 'METHEUS_GET_CONNECTION') {
            Promise.all([bridgeSession.status(), settings.getSingle('metheusUserId')]).then(
                ([status, held]) =>
                    sendResponse({
                        success: true,
                        ...status,
                        heldAccountId: typeof held === 'string' && held.length > 0 ? held : undefined,
                    }),
                (error) => sendResponse({ success: false, error: error?.message || 'Status failed' })
            );
            return true;
        }
    });

    const installListener = async (details: Browser.runtime.InstalledDetails) => {
        if (details.reason !== browser.runtime.OnInstalledReason.INSTALL) {
            return;
        }

        // getUILanguage() reports regional codes ('en-US', 'es-419', 'pt-BR'): the language is what counts, not the whole string.
        const defaultUiLanguage = matchInterfaceLanguage(browser.i18n.getUILanguage());

        if (defaultUiLanguage) {
            await settings.set({ language: defaultUiLanguage });
        }

        const targetLanguage = await settings.getSingle('metheusTargetLanguage');
        void ensureDictionaryDownloadedForLanguage(targetLanguage, 'install');

        if (isMobile) {
            // Set reasonable defaults for mobile
            await settings.set({
                streamingTakeScreenshot: false, // Kiwi Browser does not support captureVisibleTab
                subtitleSize: 18,
                subtitlePositionOffset: 25,
                topSubtitlePositionOffset: 25,
                subtitlesWidth: 100,
            });
        }

        browser.tabs.create({ url: 'https://metheus.app', active: true });
    };

    browser.runtime.onInstalled.addListener(installListener);
    browser.runtime.onStartup.addListener(startListener);

    browser.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') {
            return;
        }

        void (async () => {
            // The plain keys, or the active profile's (`_prof_<name>_...`), or all of them when the profile changes.
            const changed = await webSyncedSettingsChange(changes, {
                activeProfile: async () => (await settingsStorage.activeProfile())?.name,
                readStored: (storageKeys) => browser.storage.local.get(storageKeys),
            });
            if (!changed) {
                return;
            }

            const syncService = getMetheusSyncService(settings);
            const cachedLanguageMeta = await browser.storage.local.get([
                'ln_cached_native_language',
                'ln_cached_interface_language',
            ]);

            const payload = {
                miningDeckId: changed.metheusTargetDeckId,
                targetLanguage: changed.metheusTargetLanguage,
                noteTypeId: METHEUS_STANDARD_NOTE_TYPE,
                interfaceLanguage: changed.language || cachedLanguageMeta?.ln_cached_interface_language || undefined,
                nativeLanguage: cachedLanguageMeta?.ln_cached_native_language || undefined,
            };

            if ('metheusTargetLanguage' in changed) {
                const nextTargetLanguage =
                    typeof changed.metheusTargetLanguage === 'string' ? changed.metheusTargetLanguage : undefined;
                void ensureDictionaryDownloadedForLanguage(nextTargetLanguage, 'settings-change');
            }

            await syncService.broadcastUpdate({ type: 'extension-settings-updated', settings: payload });
        })().catch((e) => console.error('[LN Background] Failed to broadcast extension settings update', e));
    });

    const tabRegistry = new TabRegistry();
    const audioRecorder = new AudioRecorderService(
        tabRegistry,
        isFirefoxBuild ? new CaptureStreamAudioRecorder() : new OffscreenAudioRecorder()
    );
    const imageCapturer = new ImageCapturer(settings);
    const cardPublisher = new CardPublisher(settings);

    const handlers: CommandHandler[] = [
        new VideoHeartbeatHandler(tabRegistry),
        new RecordMediaHandler(audioRecorder, imageCapturer, cardPublisher, settings),
        new RerecordMediaHandler(audioRecorder, cardPublisher),
        new StartRecordingMediaHandler(audioRecorder, imageCapturer, cardPublisher, settings),
        new StopRecordingMediaHandler(audioRecorder, imageCapturer, cardPublisher, settings),
        new TakeScreenshotHandler(imageCapturer, cardPublisher),
        new ToggleSubtitlesHandler(settings, tabRegistry),
        new SyncHandler(tabRegistry),
        new HttpPostHandler(settings),
        new ToggleSidePanelHandler(tabRegistry),
        new OpenSidePanelHandler(),
        new OpenAsbplayerSettingsHandler(),
        new CopyToClipboardHandler(),
        new EncodeMp3Handler(),
        new VideoDisappearedHandler(tabRegistry),
        new RequestingActiveTabPermissionHandler(),
        new CopySubtitleHandler(tabRegistry),
        new LoadSubtitlesHandler(tabRegistry),
        new RequestSubtitlesHandler(),
        new RequestCurrentSubtitleHandler(),
        new RequestCopyHistoryHandler(),
        new SaveCopyHistoryHandler(settings),
        new DeleteCopyHistoryHandler(settings),
        new ClearCopyHistoryHandler(settings),
        new PublishCardHandler(cardPublisher),
        new BulkExportCancellationHandler(cardPublisher),
        new BulkExportStartedHandler(cardPublisher),
        new AckMessageHandler(tabRegistry),
        new AudioBase64Handler(audioRecorder),
        new UpdateMobileOverlayModelHandler(),
        new RefreshSettingsHandler(tabRegistry),
        new VideoToAsbplayerCommandForwardingHandler(tabRegistry),
        new AsbplayerToVideoCommandForwardingHandler(),
        new AsbplayerHeartbeatHandler(tabRegistry),
        new AckTabsHandler(tabRegistry),
        new SettingsUpdatedHandler(tabRegistry),
        new OpenExtensionShortcutsHandler(),
        new ExtensionCommandsHandler(),
        new PageConfigHandler(),
        new AsbplayerV2ToVideoCommandForwardingHandler(),
        new CaptureVisibleTabHandler(),
        new RequestModelHandler(),
        new CurrentTabHandler(),
        new MobileOverlayForwarderHandler(),
        (_dictionaryHandler = new DictionaryMessageHandler(settings)),
        new MetheusTogglePopupHandler(),
        new MetheusShowPopupHandler(),
    ];

    // E-C4: Second onMessageExternal listener removed — all external message handling
    // is now in the unified listener above (see E-C4 FIX comment).

    browser.runtime.onMessage.addListener((request: any, sender, sendResponse) => {
        // Locale files for content scripts (see localization-fetcher.ts).
        if (request?.message?.command === 'get-localization' && sender.id === browser.runtime.id) {
            void fetchLocalization(String(request.message.lang ?? 'en'))
                .then((loc) => sendResponse(loc))
                .catch(() => sendResponse(undefined));
            return true;
        }

        if (request?.message?.command === 'activate-on-page') {
            const { tabId } = request.message;
            // Only the popup (an extension page, not a tab's content script) may inject into arbitrary tabs.
            if (!tabId || sender.tab || sender.id !== browser.runtime.id) return false;

            chrome.scripting
                .executeScript({
                    target: { tabId },
                    files: ['content-scripts/dictionary-hover.js', 'content-scripts/page-colorizer.js'],
                    world: 'ISOLATED',
                    injectImmediately: true,
                })
                .then(async () => {
                    console.log('[Background] Activated content scripts via executeScript');

                    // Revive smart pill if user previously hid it
                    try {
                        await chrome.storage.local.set({ ln_global_pill_hidden: false });
                        await browser.tabs.sendMessage(tabId, {
                            sender: 'asbplayer-background',
                            message: { command: 'show-global-pill' },
                        });
                    } catch {
                        // page-colorizer may not be ready yet; storage reset handles it next init
                    }

                    // Register persistent scripts so they survive page refreshes
                    try {
                        const tab = await chrome.tabs.get(tabId);
                        if (tab.url) {
                            const url = new URL(tab.url);
                            const origin = url.origin;
                            const pattern =
                                url.protocol + '//' + url.hostname + (url.port ? ':' + url.port : '') + '/*';
                            const scriptId = 'activated_' + origin.replace(/[^a-zA-Z0-9_-]/g, '_');

                            const existing = await chrome.scripting.getRegisteredContentScripts();
                            if (!existing.some((s) => s.id === scriptId)) {
                                await chrome.scripting.registerContentScripts([
                                    {
                                        id: scriptId,
                                        matches: [pattern],
                                        js: [
                                            'content-scripts/dictionary-hover.js',
                                            'content-scripts/page-colorizer.js',
                                        ],
                                        runAt: 'document_idle',
                                        world: 'ISOLATED',
                                        persistAcrossSessions: true,
                                    },
                                ]);
                                console.log('[Background] Registered persistent scripts for', pattern);
                            }

                            // Persist to storage so popup can detect active origins
                            const { activatedOrigins = [] } = await chrome.storage.local.get('activatedOrigins');
                            if (!activatedOrigins.includes(origin)) {
                                await chrome.storage.local.set({
                                    activatedOrigins: [...activatedOrigins, origin],
                                });
                            }
                        }
                    } catch (e) {
                        console.warn('[Background] Failed to register persistent scripts', e);
                    }
                })
                .catch((e: any) => console.error('[Background] Failed to execute scripts', e));

            return false;
        }
    });

    browser.runtime.onMessage.addListener((request: Command<Message>, sender, sendResponse) => {
        const incomingSender = request?.sender;
        const incomingCommand = request?.message?.command;

        if (!incomingSender && !incomingCommand) {
            return false;
        }

        // A v0 web only learns the account when it pushes it: ask for it while none is known and the page never
        // answered a handshake. A v1 page answers our HELLO and ignores this.
        const askerTabId = sender.tab?.id;
        if (askerTabId && isBridgePageOrigin(sender.url, isLocalCardChannelAllowed())) {
            Promise.all([settings.getSingle('metheusUserId'), bridgeSession.connectionFor(askerTabId)])
                .then(([account, connection]) => {
                    if (!account && !connection) {
                        return browser.tabs.sendMessage(askerTabId, { type: 'METHEUS_AUTH_REQUEST' });
                    }
                    return undefined;
                })
                .catch(() => undefined);
        }

        for (const handler of handlers) {
            const senderMatches =
                (typeof handler.sender === 'string' && handler.sender === request.sender) ||
                (typeof handler.sender === 'object' && handler.sender.includes(request.sender));

            const commandMatches = handler.command === null || handler.command === request.message?.command;

            if (senderMatches) {
                if (commandMatches) {
                    if (handler.handle(request, sender, sendResponse) === true) {
                        return true;
                    }

                    break;
                }
            }
        }
    });

    browser.runtime.onInstalled.addListener(() => {
        browser.contextMenus?.create({
            id: 'load-subtitles',
            title: browser.i18n.getMessage('contextMenuLoadSubtitles'),
            contexts: ['page', 'video'],
        });

        browser.contextMenus?.create({
            id: 'mine-subtitle',
            title: browser.i18n.getMessage('contextMenuMineSubtitle'),
            contexts: ['page', 'video'],
        });
    });

    browser.contextMenus?.onClicked.addListener((info) => {
        if (info.menuItemId === 'load-subtitles') {
            const toggleVideoSelectCommand: ExtensionToVideoCommand<ToggleVideoSelectMessage> = {
                sender: 'asbplayer-extension-to-video',
                message: {
                    command: 'toggle-video-select',
                },
            };
            tabRegistry.publishCommandToVideoElementTabs((tab): ExtensionToVideoCommand<Message> | undefined => {
                if (info.pageUrl !== tab.url) {
                    return undefined;
                }

                return toggleVideoSelectCommand;
            });
        } else if (info.menuItemId === 'mine-subtitle') {
            tabRegistry.publishCommandToVideoElements((videoElement): ExtensionToVideoCommand<Message> | undefined => {
                if (info.srcUrl !== undefined && videoElement.src !== info.srcUrl) {
                    return undefined;
                }

                if (info.srcUrl === undefined && info.pageUrl !== videoElement.tab.url) {
                    return undefined;
                }

                const copySubtitleCommand: ExtensionToVideoCommand<CopySubtitleMessage> = {
                    sender: 'asbplayer-extension-to-video',
                    message: {
                        command: 'copy-subtitle',
                        postMineAction: 1, // showAnkiDialog fallback
                    },
                    src: videoElement.src,
                };
                return copySubtitleCommand;
            });
        }
    });

    browser.commands?.onCommand.addListener((command) => {
        browser.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const validAsbplayer = (asbplayer: Asbplayer) => {
                if (asbplayer.sidePanel) {
                    return false;
                }

                const tab = asbplayer.tab;

                if (tab && tabs.find((t) => t.id === tab.id) === undefined) {
                    return false;
                }

                return true;
            };

            switch (command) {
                case 'metheus-toggle-popup':
                    // Forward to the active tab; content script will render the popup.
                    if (tabs[0]?.id !== undefined) {
                        const msg: any = {
                            sender: 'asbplayer-extension-to-video',
                            message: { command: 'metheus-toggle-popup' },
                        };
                        // No content script in the active tab (chrome://, a tab not reloaded yet): nothing to do.
                        browser.tabs.sendMessage(tabs[0].id, msg).catch(() => undefined);
                    }
                    break;
                case 'copy-subtitle':
                case 'export-card':
                case 'copy-subtitle-with-dialog':
                    const postMineAction = postMineActionFromCommand(command);
                    tabRegistry.publishCommandToVideoElements((videoElement) => {
                        if (tabs.find((t) => t.id === videoElement.tab.id) === undefined) {
                            return undefined;
                        }

                        const extensionToVideoCommand: ExtensionToVideoCommand<CopySubtitleMessage> = {
                            sender: 'asbplayer-extension-to-video',
                            message: {
                                command: 'copy-subtitle',
                                postMineAction: postMineAction,
                            },
                            src: videoElement.src,
                        };
                        return extensionToVideoCommand;
                    });

                    tabRegistry.publishCommandToAsbplayers({
                        commandFactory: (asbplayer) => {
                            if (!validAsbplayer(asbplayer)) {
                                return undefined;
                            }

                            const extensionToPlayerCommand: ExtensionToAsbPlayerCommand<CopySubtitleMessage> = {
                                sender: 'asbplayer-extension-to-player',
                                message: {
                                    command: 'copy-subtitle',
                                    postMineAction: postMineAction,
                                },
                                asbplayerId: asbplayer.id,
                            };
                            return extensionToPlayerCommand;
                        },
                    });
                    break;
                case 'toggle-video-select':
                    for (const tab of tabs) {
                        if (typeof tab.id !== 'undefined') {
                            const extensionToVideoCommand: ExtensionToVideoCommand<ToggleVideoSelectMessage> = {
                                sender: 'asbplayer-extension-to-video',
                                message: {
                                    command: 'toggle-video-select',
                                },
                            };
                            browser.tabs.sendMessage(tab.id, extensionToVideoCommand).catch(() => undefined);
                        }
                    }
                    break;
                case 'take-screenshot':
                    tabRegistry.publishCommandToVideoElements((videoElement) => {
                        if (tabs.find((t) => t.id === videoElement.tab.id) === undefined) {
                            return undefined;
                        }

                        const extensionToVideoCommand: ExtensionToVideoCommand<TakeScreenshotMessage> = {
                            sender: 'asbplayer-extension-to-video',
                            message: {
                                command: 'take-screenshot',
                            },
                            src: videoElement.src,
                        };
                        return extensionToVideoCommand;
                    });

                    tabRegistry.publishCommandToAsbplayers({
                        commandFactory: (asbplayer) => {
                            if (!validAsbplayer(asbplayer)) {
                                return undefined;
                            }

                            const extensionToPlayerCommand: ExtensionToAsbPlayerCommand<TakeScreenshotMessage> = {
                                sender: 'asbplayer-extension-to-player',
                                message: {
                                    command: 'take-screenshot',
                                },
                                asbplayerId: asbplayer.id,
                            };
                            return extensionToPlayerCommand;
                        },
                    });
                    break;
                case 'toggle-recording':
                    tabRegistry.publishCommandToVideoElements((videoElement) => {
                        if (tabs.find((t) => t.id === videoElement.tab.id) === undefined) {
                            return undefined;
                        }

                        const extensionToVideoCommand: ExtensionToVideoCommand<ToggleRecordingMessage> = {
                            sender: 'asbplayer-extension-to-video',
                            message: {
                                command: 'toggle-recording',
                            },
                            src: videoElement.src,
                        };
                        return extensionToVideoCommand;
                    });
                    tabRegistry.publishCommandToAsbplayers({
                        commandFactory: (asbplayer) => {
                            if (!validAsbplayer(asbplayer)) {
                                return undefined;
                            }

                            const extensionToPlayerCommand: ExtensionToAsbPlayerCommand<ToggleRecordingMessage> = {
                                sender: 'asbplayer-extension-to-player',
                                message: {
                                    command: 'toggle-recording',
                                },
                                asbplayerId: asbplayer.id,
                            };
                            return extensionToPlayerCommand;
                        },
                    });
                    break;
                default:
                    throw new Error('Unknown command ' + command);
            }
        });
    });

    function postMineActionFromCommand(command: string) {
        switch (command) {
            case 'copy-subtitle':
                return 0; // none
            case 'copy-subtitle-with-dialog':
                return 1; // showAnkiDialog
            case 'export-card':
                return 3; // exportCard
            default:
                throw new Error('Cannot determine post mine action for unknown command ' + command);
        }
    }

    const action = browser.action || browser.browserAction;

    const defaultAction = (tab: Browser.tabs.Tab) => {
        if (isMobile) {
            if (tab.id !== undefined) {
                const extensionToVideoCommand: ExtensionToVideoCommand<ToggleVideoSelectMessage> = {
                    sender: 'asbplayer-extension-to-video',
                    message: {
                        command: 'toggle-video-select',
                    },
                };
                browser.tabs.sendMessage(tab.id, extensionToVideoCommand).catch(() => undefined);
            }
        } else {
            action.openPopup();
        }
    };

    if (isFirefoxBuild) {
        let hasHostPermission = true;

        browser.permissions.contains({ origins: ['<all_urls>'] }, (result) => {
            hasHostPermission = result;

            if (hasHostPermission && !isMobile) {
                action.setPopup({
                    popup: 'popup-ui.html',
                });
            }
        });

        action.onClicked.addListener(async (tab) => {
            if (hasHostPermission) {
                defaultAction(tab);
            } else {
                try {
                    const obtainedHostPermission = await browser.permissions.request({ origins: ['<all_urls>'] });

                    if (obtainedHostPermission) {
                        hasHostPermission = true;
                        browser.runtime.reload();
                    }
                } catch (e) {
                    console.error(e);
                }
            }
        });
    } else {
        if (!isMobile) {
            action.setPopup({
                popup: 'popup-ui.html',
            });
        }

        action.onClicked.addListener(defaultAction);
    }

    if (isFirefoxBuild) {
        // Firefox requires the use of iframe.srcdoc in order to load UI into an about:blank iframe
        // (which is required for UI to be scannable by other extensions like Yomitan).
        // However, such an iframe inherits the content security directives of the parent document,
        // which may prevent loading of extension scripts into the iframe.
        // Because of this, we modify CSP headers below to explicitly allow access to extension-packaged resources.
        // Needs the optional <all_urls> permission: register only once the user has granted it
        // (granting reloads the extension, see the toolbar button handler above).
        browser.permissions
            .contains({ origins: ['<all_urls>'] })
            .then((granted) => {
                if (!granted) {
                    return;
                }

                browser.webRequest.onHeadersReceived.addListener(
                    (details) => {
                        const responseHeaders = details.responseHeaders;

                        if (!responseHeaders) {
                            return;
                        }

                        for (const header of responseHeaders) {
                            if (header.name.toLowerCase() === 'content-security-policy') {
                                // E-C1 FIX: Must write modified value back to header.value
                                header.value += ` ; script-src moz-extension://${browser.runtime.id}`;
                            }
                        }

                        return { responseHeaders };
                    },
                    { urls: ['<all_urls>'] },
                    ['blocking', 'responseHeaders']
                );
            })
            .catch((e) => console.warn('[Background] Could not register the CSP listener', e));
    }
});
