import {
    parseAuthPush,
    parseWordRef,
    parseWordStatusUpdate,
    readClaimedAccount,
    sanitizeBridgeConfig,
} from '@/services/bridge-guard';
import { relayCardAck } from '@/services/bridge-ack-relay';
import { translateWithBrowserApi } from '@/services/browser-translation';
import { allowLocalCardChannel } from '@/services/build-flags';
import { isBridgePageOrigin, isCardChannelOrigin } from '@/services/trusted-origin';
import { createBridgeRelay } from '@/services/bridge-relay';
import { SUBTITLE_CONTRIBUTION_KEYS_KEY } from '@/services/subtitle-contributions';
import {
    PROTOCOL_VERSION,
    WORDS_DELTA_FEATURE,
    buildHello,
    parseCardCreated,
    parseCardCreatedAck,
} from '@metheus/common/contracts';
import type { ContentScriptContext } from '#imports';

/**
 * METHEUS BRIDGE
 *
 * Announces the extension to the Web App (METHEUS_EXTENSION_DETECTED for v0 pages, METHEUS_HELLO for v1) and
 * relays messages between the page and the background.
 * Production builds run only on https://metheus.app and https://www.metheus.app. A development build also runs on
 * localhost and 127.0.0.1 (any port).
 */

const PRODUCTION_MATCHES = ['https://metheus.app/*', 'https://www.metheus.app/*'];
const DEVELOPMENT_MATCHES = [
    ...PRODUCTION_MATCHES,
    'http://localhost/*',
    'https://localhost/*',
    'http://127.0.0.1/*',
    'https://127.0.0.1/*',
];

export default defineContentScript({
    matches: import.meta.env.DEV ? DEVELOPMENT_MATCHES : PRODUCTION_MATCHES,
    main(ctx: ContentScriptContext) {
        // Belt and braces: the manifest already limits where this runs, never rely on it alone.
        if (!isBridgePageOrigin(window.location.origin, allowLocalCardChannel())) {
            return;
        }

        const pendingImportStorageKey = 'metheusPendingYoutubeImport';
        const pendingYoutubeImportRetries = new Map<string, number>();
        const pendingCardCreateRetries = new Map<string, number>();
        const youtubeImportRetryIntervalMs = 1000;
        const youtubeImportMaxAttempts = 12;

        const stopYoutubeImportRetries = (requestId: string) => {
            const intervalId = pendingYoutubeImportRetries.get(requestId);
            if (intervalId !== undefined) {
                window.clearInterval(intervalId);
                pendingYoutubeImportRetries.delete(requestId);
            }
        };

        const forwardYoutubeImportToWeb = (payload: any, requestId?: string) => {
            if (!payload?.youtubeUrl || typeof payload.youtubeUrl !== 'string') {
                return;
            }

            const effectiveRequestId = requestId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            let attempts = 0;

            // Avoid duplicate retry loops when the same request is flushed/replayed.
            stopYoutubeImportRetries(effectiveRequestId);

            const post = () => {
                attempts += 1;
                window.postMessage(
                    {
                        type: 'METHEUS_IMPORT_YOUTUBE_VIDEO',
                        payload,
                        requestId: effectiveRequestId,
                    },
                    window.location.origin
                );

                if (attempts >= youtubeImportMaxAttempts) {
                    console.warn('[Metheus Extension] YouTube import ACK timeout; stopping retries', {
                        requestId: effectiveRequestId,
                        attempts,
                    });
                    stopYoutubeImportRetries(effectiveRequestId);
                }
            };

            post();
            const intervalId = window.setInterval(post, youtubeImportRetryIntervalMs);
            pendingYoutubeImportRetries.set(effectiveRequestId, intervalId);
        };

        const stopCardCreateRetries = (requestId: string) => {
            const intervalId = pendingCardCreateRetries.get(requestId);
            if (intervalId !== undefined) {
                window.clearInterval(intervalId);
                pendingCardCreateRetries.delete(requestId);
            }
        };

        // The outbox lives in the background (its own IndexedDB). This script only relays: it never stores cards.
        // Cards the web already acknowledged are remembered so a late replay is not delivered twice.
        // Keys are the cardUid (v1) or the requestId (v0 cards); a v0 web only echoes the requestId.
        const ackedCardKeys = new Set<string>();
        const cardKeyByRequestId = new Map<string, string>();

        const forwardCardCreateToWeb = (data: any, requestId: string) => {
            // `requestId` here is the retry key: the cardUid when the card has one.
            if (ackedCardKeys.has(requestId)) {
                return;
            }

            // EXT-BUG1 FIX: Clear any existing retry interval for the same requestId
            // to prevent leaked intervals when both flush and onMessage trigger for the same card
            stopCardCreateRetries(requestId);

            let attempts = 0;
            const maxAttempts = 40;

            const post = () => {
                attempts += 1;
                window.postMessage(
                    {
                        type: 'METHEUS_BACKPACK_UPDATED',
                        timestamp: Date.now(),
                        data,
                    },
                    window.location.origin
                );

                if (attempts >= maxAttempts) {
                    console.warn('[Metheus Extension] Card create ACK timeout; stopping retries', {
                        requestId,
                        attempts,
                    });
                    stopCardCreateRetries(requestId);
                }
            };

            post();
            const intervalId = window.setInterval(post, 500);
            pendingCardCreateRetries.set(requestId, intervalId);
        };

        const flushPendingYoutubeImport = async () => {
            try {
                const result = await browser.storage.local.get(pendingImportStorageKey);
                const pending = result?.[pendingImportStorageKey] as
                    | { requestId?: string; payload?: any; createdAt?: number }
                    | undefined;

                if (!pending?.payload) {
                    return;
                }

                const ageMs = Date.now() - (pending.createdAt ?? 0);
                if (Number.isFinite(ageMs) && ageMs > 10 * 60 * 1000) {
                    await browser.storage.local.remove(pendingImportStorageKey);
                    return;
                }

                console.log('[Metheus Extension] Flushing pending YouTube import to Web');
                forwardYoutubeImportToWeb(pending.payload, pending.requestId);
            } catch (error) {
                console.warn('[Metheus Extension] Failed to flush pending YouTube import', error);
            }
        };

        // Subtitles collected on YouTube/Netflix (subtitle-contributions.ts): offered to the page, which uploads them and
        // answers with the keys it resolved. Offered on start, on PING, when the queue grows and every minute (the user
        // may sign in later, or the page may have stopped at a limit).
        // The queue goes in batches of a few MB (subtitle-contributions.ts list): the next offer continues after the last
        // key of this one, so a track the web never resolves does not hold back the rest. A resolved batch leaves the
        // queue, and that change offers the next one.
        let offerTimer: number | undefined;
        let contributionsCursor: string | undefined;
        const offerSubtitleContributions = () => {
            window.clearTimeout(offerTimer);
            offerTimer = window.setTimeout(() => {
                // The background keeps the queue (one writer for every tab).
                void browser.runtime
                    .sendMessage({ type: 'METHEUS_CONTRIBUTIONS_LIST', after: contributionsCursor })
                    .then((response) => {
                        const items = response?.items;
                        const last = Array.isArray(items) ? items[items.length - 1]?.key : undefined;
                        contributionsCursor = typeof last === 'string' ? last : undefined;
                        if (Array.isArray(items) && items.length > 0) {
                            window.postMessage(
                                { type: 'METHEUS_SUBTITLE_CONTRIBUTIONS', items },
                                window.location.origin
                            );
                        }
                    })
                    .catch(() => undefined);
            }, 2000);
        };
        const contributionsInterval = window.setInterval(offerSubtitleContributions, 60_000);
        const contributionsStorageListener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
            const queue = changes[SUBTITLE_CONTRIBUTION_KEYS_KEY]?.newValue;
            if (area === 'local' && Array.isArray(queue) && queue.length > 0) offerSubtitleContributions();
        };
        browser.storage.onChanged.addListener(contributionsStorageListener);

        // Reconnect: ask the background to offer every card still waiting for its ACK to this page.
        const flushPendingCardCreates = async () => {
            try {
                await browser.runtime.sendMessage({ type: 'METHEUS_OUTBOX_FLUSH' });
            } catch (error) {
                console.warn('[Metheus Extension] Failed to request the card outbox flush', error);
            }
        };

        let lastRehello = 0;
        const relay = createBridgeRelay({
            sendToBackground: (message) => browser.runtime.sendMessage(message),
            postToPage: (message) => window.postMessage(message, window.location.origin),
            // The background lost this page's handshake (restart): say hello again so the page answers.
            // At most once every 15 s: if the page keeps being refused (wrong host) this must not become a loop.
            onNotConnected: () => {
                const now = Date.now();
                if (now - lastRehello < 15_000) return;
                lastRehello = now;
                injectExtensionId();
            },
        });

        const postDetected = () => {
            window.postMessage(
                {
                    type: 'METHEUS_EXTENSION_DETECTED',
                    extensionId: browser.runtime.id,
                    version: browser.runtime.getManifest().version,
                    protocol: PROTOCOL_VERSION,
                },
                window.location.origin
            );
        };

        const injectExtensionId = () => {
            const extensionId = browser.runtime.id;

            // Method 1: Post Message (Immediate)
            // E-H6 FIX: Use specific target origin instead of '*' to avoid leaking extension ID
            window.postMessage(
                {
                    type: 'METHEUS_EXTENSION_DETECTED',
                    extensionId: extensionId,
                    version: browser.runtime.getManifest().version,
                    protocol: PROTOCOL_VERSION,
                },
                window.location.origin
            );

            console.log('[Metheus Extension] Bridge established. ID:', extensionId);

            // v1 handshake. The account (if any) is only informative: the extension switches accounts when the
            // page answers with its uid. A v0 page ignores this message.
            void (async () => {
                let accountId: string | undefined;
                try {
                    const connection = await browser.runtime.sendMessage({ type: 'METHEUS_GET_CONNECTION' });
                    if (typeof connection?.heldAccountId === 'string') accountId = connection.heldAccountId;
                } catch {
                    // The background may be waking up; the HELLO does not need the account.
                }
                window.postMessage(
                    buildHello(browser.runtime.getManifest().version, accountId, [WORDS_DELTA_FEATURE]),
                    window.location.origin
                );
            })();
        };

        // Forward messages from Extension Background -> Web Page
        const backgroundMessageListener = (message: any) => {
            if (message && message.type === 'METHEUS_BACKPACK_UPDATED') {
                const cardCreated = parseCardCreated(message.data);
                if (cardCreated && (cardCreated.cardUid || cardCreated.requestId)) {
                    const key = (cardCreated.cardUid ?? cardCreated.requestId) as string;
                    if (cardCreated.requestId) {
                        cardKeyByRequestId.set(cardCreated.requestId, key);
                    }
                    forwardCardCreateToWeb(message.data, key);
                } else {
                    console.log('[Metheus Extension] Forwarding Backpack Update signal to Web', message.data);
                    window.postMessage(
                        {
                            type: 'METHEUS_BACKPACK_UPDATED',
                            timestamp: Date.now(),
                            data: message.data,
                        },
                        window.location.origin
                    );
                }
            }

            if (message && message.type === 'METHEUS_AUTH_REQUEST') {
                console.log('[Metheus Extension] Forwarding Auth Request from Background to Web');
                window.postMessage(
                    {
                        type: 'METHEUS_AUTH_REQUEST',
                    },
                    window.location.origin
                );
            }

            if (message && message.type === 'METHEUS_EXTENSION_SETTINGS_UPDATED') {
                window.postMessage(
                    {
                        type: 'METHEUS_EXTENSION_SETTINGS_UPDATED',
                        settings: message.settings || {},
                    },
                    window.location.origin
                );
            }

            if (message && message.type === 'METHEUS_IMPORT_YOUTUBE_VIDEO') {
                void browser.storage.local.set({
                    [pendingImportStorageKey]: {
                        requestId: message.requestId,
                        payload: message.payload,
                        createdAt: Date.now(),
                    },
                });
                forwardYoutubeImportToWeb(message.payload, message.requestId);
            }
        };
        browser.runtime.onMessage.addListener(backgroundMessageListener);

        // Extension reloaded or updated under this page: nothing here can reach the background any more, so stop
        // the retry loops and listeners (the page listener goes with the context signal).
        ctx.onInvalidated(() => {
            [...pendingYoutubeImportRetries.keys()].forEach(stopYoutubeImportRetries);
            [...pendingCardCreateRetries.keys()].forEach(stopCardCreateRetries);
            window.clearTimeout(offerTimer);
            window.clearInterval(contributionsInterval);
            try {
                browser.storage.onChanged.removeListener(contributionsStorageListener);
                browser.runtime.onMessage.removeListener(backgroundMessageListener);
            } catch {
                // The runtime API is already gone with the context.
            }
        });

        // Listen for PING from Web App (Late Discovery) & Upstream Stats
        ctx.addEventListener(window, 'message', (event) => {
            // E-L8 FIX: Validate event.origin to prevent cross-origin message injection
            if (event.origin !== window.location.origin) {
                console.log('[Bridge] Ignoring message from different origin:', event.origin);
                return;
            }
            // Only the page itself: same-origin iframes and popups are not the app.
            if (event.source !== window) {
                return;
            }

            const eventType = typeof event.data?.type === 'string' ? event.data.type : '';
            const isWxtLifecycleNoise = eventType.includes(':wxt:content-script-started');

            if (!isWxtLifecycleNoise && eventType) {
                console.log('[Bridge] Received from Web:', eventType);
            }

            // Unknown METHEUS_* types, the v1 handshake and the v1 backpack transport live in the relay.
            if (relay.handle(event.data)) {
                return;
            }

            if (event.data?.type === 'METHEUS_PING') {
                console.log('[Bridge] Web sent PING, re-injecting Extension ID');
                injectExtensionId();
                offerSubtitleContributions();
            }

            if (event.data?.type === 'METHEUS_SUBTITLE_CONTRIBUTIONS_ACK' && Array.isArray(event.data?.keys)) {
                const keys = event.data.keys
                    .filter((key: unknown): key is string => typeof key === 'string')
                    .slice(0, 100);
                void browser.runtime
                    .sendMessage({ type: 'METHEUS_CONTRIBUTIONS_RESOLVED', keys })
                    .catch(() => undefined);
            }

            if (event.data?.type === 'METHEUS_IMPORT_YOUTUBE_VIDEO_ACK' && event.data?.requestId) {
                stopYoutubeImportRetries(event.data.requestId);
                void browser.storage.local
                    .get(pendingImportStorageKey)
                    .then((result) => {
                        const pending = result?.[pendingImportStorageKey] as { requestId?: string } | undefined;
                        if (pending?.requestId && pending.requestId === event.data.requestId) {
                            return browser.storage.local.remove(pendingImportStorageKey);
                        }

                        return undefined;
                    })
                    .catch(() => undefined);
            }

            if (
                event.data?.type === 'METHEUS_CARD_CREATED_ACK' &&
                // The background re-checks against metheusUrl; this drops local pages outside dev builds early.
                isCardChannelOrigin(window.location.origin, {
                    configuredUrl: window.location.origin,
                    allowLocal: allowLocalCardChannel(),
                })
            ) {
                const ack = parseCardCreatedAck(event.data);
                if (ack) {
                    const key = ack.cardUid ?? (ack.requestId ? cardKeyByRequestId.get(ack.requestId) : undefined);
                    const candidates = [key, ack.cardUid, ack.requestId].filter((c): c is string => !!c);
                    for (const candidate of candidates) {
                        stopCardCreateRetries(candidate);
                        ackedCardKeys.add(candidate);
                    }
                    // The background marks the card as confirmed (idempotent: a repeated ACK changes nothing).
                    relayCardAck(
                        (message) => browser.runtime.sendMessage(message),
                        {
                            type: 'METHEUS_CARD_CREATED_ACK',
                            requestId: ack.requestId,
                            cardUid: ack.cardUid,
                            cardId: ack.cardId,
                            senderTabId: ack.senderTabId,
                        },
                        candidates,
                        ackedCardKeys
                    );
                }
            }

            // NEW: Forward Stats from Web App to Extension Background
            if (event.data?.type === 'METHEUS_UPDATE_STATS') {
                console.log('[Bridge] Forwarding Stats to Background');
                browser.runtime
                    .sendMessage({
                        type: 'METHEUS_UPDATE_STATS',
                        stats: event.data.stats,
                    })
                    .catch(() => undefined);
            }

            // NEW: Forward Config (decks, noteTypes) from Web App to Extension Background
            if (event.data?.type === 'METHEUS_UPDATE_CONFIG') {
                const config = sanitizeBridgeConfig(
                    event.data.config || {
                        decks: event.data.decks,
                        noteTypes: event.data.noteTypes,
                        nativeLanguage: event.data.nativeLanguage,
                        targetLanguage: event.data.targetLanguage,
                        miningDeckId: event.data.miningDeckId,
                        interfaceLanguage: event.data.interfaceLanguage,
                        knownWords: event.data.knownWords,
                        vocabularyCache: event.data.vocabularyCache,
                        vocabulary: event.data.vocabulary,
                    }
                );
                if (!config) {
                    return;
                }
                // The account the page says the config belongs to (optional: an older web does not send it). The
                // background compares it with the handshake of this tab; a malformed one never passes as "absent".
                const claimed = readClaimedAccount(event.data);
                if (!claimed.ok) {
                    console.warn('[Bridge] Dropping config with a malformed accountId');
                    return;
                }

                console.log('[Bridge] Forwarding Config to Background');
                browser.runtime
                    .sendMessage({
                        type: 'METHEUS_UPDATE_CONFIG',
                        config,
                        ...(claimed.accountId !== undefined ? { accountId: claimed.accountId } : {}),
                    })
                    .catch(() => undefined);
            }

            // FORWARD DELETE
            if (event.data?.type === 'METHEUS_DELETE_WORD') {
                const ref = parseWordRef(event.data);
                if (ref) {
                    console.log('[Bridge] Forwarding delete request');
                    browser.runtime.sendMessage({ type: 'METHEUS_DELETE_WORD', ...ref }).catch(() => undefined);
                }
            }

            if (event.data?.type === 'METHEUS_UPDATE_WORD_STATUS') {
                const update = parseWordStatusUpdate(event.data);
                if (update) {
                    browser.runtime
                        .sendMessage({ type: 'METHEUS_UPDATE_WORD_STATUS', ...update })
                        .catch(() => undefined);
                }
            }

            if (event.data?.type === 'METHEUS_TRANSLATE_REQUEST' && typeof event.data.requestId === 'string') {
                const requestId = event.data.requestId;
                const payload = event.data.payload || {};
                const text = typeof payload.text === 'string' ? payload.text : '';
                const sourceLang = typeof payload.sourceLang === 'string' ? payload.sourceLang : 'auto';
                const targetLang = typeof payload.targetLang === 'string' ? payload.targetLang : 'en';

                void (async () => {
                    const browserNative = await translateWithBrowserApi(text, targetLang, sourceLang);
                    if (browserNative) {
                        window.postMessage(
                            {
                                type: 'METHEUS_TRANSLATE_RESPONSE',
                                requestId,
                                translated: browserNative,
                                provider: 'browser-native',
                                sourceLang,
                                targetLang,
                            },
                            window.location.origin
                        );
                        return;
                    }

                    const backgroundResponse = await browser.runtime.sendMessage({
                        type: 'METHEUS_TRANSLATE_REQUEST',
                        payload: {
                            text,
                            sourceLang,
                            targetLang,
                        },
                    });

                    window.postMessage(
                        {
                            type: 'METHEUS_TRANSLATE_RESPONSE',
                            requestId,
                            translated:
                                typeof backgroundResponse?.translated === 'string'
                                    ? backgroundResponse.translated
                                    : null,
                            provider:
                                typeof backgroundResponse?.provider === 'string' ? backgroundResponse.provider : 'none',
                            sourceLang,
                            targetLang,
                            error: typeof backgroundResponse?.error === 'string' ? backgroundResponse.error : undefined,
                        },
                        window.location.origin
                    );
                })().catch((error) => {
                    window.postMessage(
                        {
                            type: 'METHEUS_TRANSLATE_RESPONSE',
                            requestId,
                            translated: null,
                            provider: 'none',
                            sourceLang,
                            targetLang,
                            error: error instanceof Error ? error.message : 'Translation failed',
                        },
                        window.location.origin
                    );
                });
            }

            // NEW: Forward Auth Push from Web App to Extension Background
            if (event.data?.type === 'METHEUS_AUTH_PUSH') {
                console.log('[Bridge] Received AUTH_PUSH from Web');
                const auth = parseAuthPush(event.data);
                if (!auth) {
                    console.warn('[Metheus Extension] Ignoring malformed AUTH_PUSH');
                    return;
                }
                browser.runtime.sendMessage(
                    {
                        type: 'METHEUS_AUTH_PUSH',
                        userId: auth.userId,
                    },
                    (response) => {
                        if (response?.success) {
                            console.log('[Bridge] Auth Push confirmed by background');
                            // A v0 page sent its config and asked for the backpack before its account was known and was
                            // refused: announcing again makes it start over now that the account is accepted.
                            postDetected();
                            // Notify web app that auth was successful
                            window.postMessage(
                                {
                                    type: 'METHEUS_AUTH_CONFIRMED',
                                    timestamp: Date.now(),
                                },
                                window.location.origin
                            );
                        } else {
                            console.error('[Metheus Extension] Auth Push failed or got no response');
                        }
                    }
                );
            }
        });

        injectExtensionId();
        void flushPendingYoutubeImport();
        void flushPendingCardCreates();
        offerSubtitleContributions();
    },
});
