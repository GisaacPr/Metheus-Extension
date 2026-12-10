/**
 * METHEUS PAGE COLORIZER - Global Web Page Support
 *
 * Colorizes vocabulary on any web page (not just video subtitles).
 * Shows REAL SmartHubPill (SmartHudPill React component) in top-right corner via iframe.
 */

import type { ContentScriptContext } from '#imports';
import { SettingsProvider } from '@metheus/common/settings';
import { ExtensionSettingsStorage } from '../services/extension-settings-storage';
import type { WordStatus } from '../services/metheus-sync';
import { SubtitleColorizer } from '../services/subtitle-colorizer';
import { getWordPopup, WordPopup } from '../services/word-popup';
import { getWordHoverStack, WordHoverStack } from '../services/word-hover-stack';
import { isVideoManagedWord, resolveSentenceForWord } from '../services/word-sentence';
import { ALL_PLATFORMS } from '@/common/platform-patterns';
import { internalEvents } from '../services/internal-events';
import { extensionOriginOf, isFromPillFrame } from '../services/pill-frame-guard';
import { startGlobalDictionaryHover } from '../services/dictionary-hover';
import { PageTextPainter, type LanguageDetection } from '../services/page-text-painter';
import { CaptionHunter } from '../services/caption-hunter';
import { json3Srt, json3Words, ThumbnailWordStats, type ThumbStatsLabels } from '../services/thumbnail-word-stats';
import { queueContribution } from '../services/subtitle-contributions';
import { getMetheusSyncService } from '../services/metheus-sync';
import { fetchLocalization } from '../services/localization-fetcher';
import { unpaintWords } from '../services/painted-text';

const GLOBAL_PILL_HIDDEN_KEY = 'ln_global_pill_hidden';
// Until the user drags it, the pill starts below the site header: at the very top it covered Sign up, Create account,
// the YouTube avatar. Most headers are 48-64 px tall.
const DEFAULT_PILL_OFFSET_Y = 56;
const INIT_DELAY_AFTER_LOAD_MS = 250;
const GLOBAL_COLORIZER_ENABLED_KEY = 'ln_global_colorizer_enabled';
const GLOBAL_PILL_OFFSET_X_KEY = 'ln_global_pill_offset_x';
const GLOBAL_PILL_OFFSET_Y_KEY = 'ln_global_pill_offset_y';
// Settings keys (ExtensionSettingsStorage, browser.storage.local). With a settings profile active the key is
// profile-prefixed, so match the suffix; switching profiles can change the language too.
const TARGET_LANGUAGE_SETTING_KEY = 'metheusTargetLanguage';
const ACTIVE_SETTINGS_PROFILE_KEY = 'activeSettingsProfile';
// Page text and the site's own captions are painted in place: a newline stays the text it was (see
// tokenizeAndColorizeSync), so the page's white-space rules still decide whether it breaks the line.
const PAGE_TEXT = { newlinesAsBreaks: false, nonSpeechTags: false };
// The site's captions: speaker and sound tags ("[Lucas]", "(SIGHS)") are not words, as in our own subtitles.
const CAPTION_TEXT = { newlinesAsBreaks: false, nonSpeechTags: true };

function touchesTargetLanguage(changes: Record<string, unknown>, area: string): boolean {
    if (area !== 'local') {
        return false;
    }
    return Object.keys(changes).some(
        (key) => key === ACTIVE_SETTINGS_PROFILE_KEY || key.endsWith(TARGET_LANGUAGE_SETTING_KEY)
    );
}

// Detect if page has active video (visible and playing)
function hasActiveVideo(): boolean {
    const videos = document.querySelectorAll('video');
    for (const video of videos) {
        if (video.offsetWidth > 100 && video.offsetHeight > 100 && !video.paused) {
            return true;
        }
    }
    return false;
}

export class PageColorizer {
    private settingsProvider: SettingsProvider;
    private colorizer: SubtitleColorizer | null = null;
    private popup: WordPopup;
    private hoverStack: WordHoverStack;
    private colorizeEnabled: boolean = true;
    private thumbStats: ThumbnailWordStats | null = null;
    private userHidden: boolean = false;
    private iframe: HTMLIFrameElement | null = null;
    /** Page text (everything but controls, code and captions); see page-text-painter.ts. */
    private painter: PageTextPainter | null = null;
    /** Captions drawn by the site's own player; see caption-hunter.ts. */
    private hunter: CaptionHunter | null = null;
    private visibilityIntervalId: number | null = null;
    private pillUpdateRafId: number | null = null;
    private lastSentPlaybackState: boolean | null = null;
    private collapseResizeTimeoutId: number | null = null;
    private horizontalOffsetX: number = 0;
    private verticalOffsetY: number = 0;
    private isDraggingPill: boolean = false;
    private runtimeMessageListener?: (message: any) => void;
    private documentWordStatusListener?: (event: Event) => void;
    private storageChangeListener?: (changes: Record<string, unknown>, area: string) => void;
    // Current target language: read at start, then kept up to date from storage changes.
    private targetLanguage: string = 'en';
    private targetLanguageReadSeq: number = 0;
    // Set by destroy(). initialize() awaits several times; if the context is invalidated meanwhile it must stop
    // before creating the iframe, interval, observers or listeners, which nothing would clean up afterwards.
    private destroyed: boolean = false;
    // EXTCS-002 FIX: Track all resources for cleanup
    private videoObserver: IntersectionObserver | null = null;
    private videoMutationObserver: MutationObserver | null = null;
    private scrollHandler: (() => void) | null = null;
    private resizeHandler: (() => void) | null = null;

    private getMaxHorizontalOffset(): number {
        const minVisiblePixels = 120;
        return Math.max(0, window.innerWidth - minVisiblePixels);
    }

    private getMaxVerticalOffset(): number {
        const minVisiblePixels = 60;
        return Math.max(0, window.innerHeight - minVisiblePixels);
    }

    private clampHorizontalOffset(value: number): number {
        return Math.max(0, Math.min(this.getMaxHorizontalOffset(), value));
    }

    private clampVerticalOffset(value: number): number {
        return Math.max(0, Math.min(this.getMaxVerticalOffset(), value));
    }

    private applyIframeTransform(): void {
        if (!this.iframe) {
            return;
        }

        this.horizontalOffsetX = this.clampHorizontalOffset(this.horizontalOffsetX);
        this.verticalOffsetY = this.clampVerticalOffset(this.verticalOffsetY);
        this.iframe.style.transform = `translate(${-this.horizontalOffsetX}px, ${this.verticalOffsetY}px)`;
        this.iframe.style.transition = this.isDraggingPill
            ? 'none'
            : 'width 0.28s ease, height 0.34s ease, transform 0.22s ease';
    }

    private async applyRuntimeWordStatusUpdate(word: string, status: number, language?: string): Promise<void> {
        if (!this.colorizer) {
            return;
        }

        if (language) {
            // One word changed: the background sends it after storing it, so the replica takes it as is. Re-reading
            // the whole vocabulary here cost every open tab a full storage read per marked word.
            this.colorizer.getSyncService().applyBackgroundWordStatus(word, language, status as WordStatus);
        } else {
            await this.colorizer.refreshLocal();
        }
        this.colorizer.applyWordStatusLocally(word, status as WordStatus, language);
        this.thumbStats?.redrawAll();
    }

    private async refreshKnownWordsAndRecolorize(): Promise<void> {
        if (!this.colorizer) {
            return;
        }

        await this.colorizer.refreshLocal();
        this.thumbStats?.redrawAll();

        if (!this.colorizeEnabled) {
            return;
        }

        this.stopPainting();
        this.decolorizeElements();
        this.startPainting();
    }

    private startPainting(): void {
        if (!this.colorizer || !this.colorizeEnabled || this.destroyed) {
            return;
        }
        const colorizer = this.colorizer;
        if (!this.hunter) {
            this.hunter = new CaptionHunter({
                paint: (text) => colorizer.tokenizeAndColorizeSync(text, undefined, CAPTION_TEXT),
                // Our own subtitles (YouTube and supported players) are painted already.
                ownSubtitlesShowing: () => document.querySelector('[data-track]') !== null,
            });
        }
        const hunter = this.hunter;
        if (!this.painter) {
            const detect = browser.i18n?.detectLanguage;
            this.painter = new PageTextPainter({
                paint: (text) => colorizer.tokenizeAndColorizeSync(text, undefined, PAGE_TEXT),
                targetLanguage: () => this.targetLanguage,
                detectLanguage: detect
                    ? (text) => Promise.resolve(detect(text) as unknown as LanguageDetection)
                    : undefined,
                isCaptionElement: (el) => hunter.isCaption(el),
            });
        }
        hunter.stop();
        hunter.start();
        this.painter.restart();
    }

    private stopPainting(): void {
        this.painter?.stop();
        this.hunter?.stop();
    }

    /**
     * The background announces config changes with runtime.sendMessage, which never reaches content scripts, so the
     * target language is followed through storage instead: re-read it, tell the colorizer and recolor the page.
     */
    private watchTargetLanguage(): void {
        if (this.storageChangeListener) {
            return;
        }
        this.storageChangeListener = (changes, area) => {
            if (touchesTargetLanguage(changes, area)) {
                void this.reloadTargetLanguage();
            }
        };
        browser.storage.onChanged.addListener(this.storageChangeListener);
    }

    private async reloadTargetLanguage(): Promise<void> {
        const seq = ++this.targetLanguageReadSeq;
        const { metheusTargetLanguage } = await this.settingsProvider.get([TARGET_LANGUAGE_SETTING_KEY]);
        // A newer change superseded this read, or the colorizer was torn down meanwhile.
        if (seq !== this.targetLanguageReadSeq || !this.colorizer) {
            return;
        }
        const language = metheusTargetLanguage || 'en';
        if (language === this.targetLanguage) {
            return;
        }
        this.targetLanguage = language;
        this.colorizer.setLanguage(language);
        this.painter?.forgetLanguage();
        await this.refreshKnownWordsAndRecolorize();
    }

    constructor() {
        const storage = new ExtensionSettingsStorage();
        this.settingsProvider = new SettingsProvider(storage);
        this.popup = getWordPopup(this.settingsProvider);
        this.hoverStack = getWordHoverStack(this.settingsProvider);
    }

    async initialize(): Promise<void> {
        console.log('[LN Page Colorizer] Starting...');

        const persisted = await browser.storage.local.get([
            GLOBAL_PILL_HIDDEN_KEY,
            GLOBAL_COLORIZER_ENABLED_KEY,
            GLOBAL_PILL_OFFSET_X_KEY,
            GLOBAL_PILL_OFFSET_Y_KEY,
        ]);
        if (this.destroyed) {
            return;
        }
        this.userHidden = persisted?.[GLOBAL_PILL_HIDDEN_KEY] === true;
        this.colorizeEnabled = persisted?.[GLOBAL_COLORIZER_ENABLED_KEY] !== false;
        const storedOffsetX = Number(persisted?.[GLOBAL_PILL_OFFSET_X_KEY] ?? 0);
        if (Number.isFinite(storedOffsetX)) {
            this.horizontalOffsetX = this.clampHorizontalOffset(storedOffsetX);
        }
        const storedOffsetY = Number(persisted?.[GLOBAL_PILL_OFFSET_Y_KEY] ?? DEFAULT_PILL_OFFSET_Y);
        if (Number.isFinite(storedOffsetY)) {
            this.verticalOffsetY = this.clampVerticalOffset(storedOffsetY);
        }

        this.createIframeOverlay();
        this.updateGlobalPillVisibility();

        this.runtimeMessageListener = (message: any) => {
            const payload = message?.message ?? message;
            const command = payload?.command ?? message?.command ?? message?.type;

            if (command === 'show-global-pill') {
                this.userHidden = false;
                void browser.storage.local.set({
                    [GLOBAL_PILL_HIDDEN_KEY]: false,
                    streamingDisplaySubtitles: true,
                });
                if (!this.iframe) {
                    this.createIframeOverlay();
                }
                this.updateGlobalPillVisibility();
                // Also re-enable colorizer when pill is revived
                if (!this.colorizeEnabled) {
                    this.colorizeEnabled = true;
                    void browser.storage.local.set({ [GLOBAL_COLORIZER_ENABLED_KEY]: true });
                    this.thumbStats?.start();
                    void this.refreshKnownWordsAndRecolorize();
                }
                browser.runtime
                    .sendMessage({
                        sender: 'asbplayer-mobile-overlay-to-video',
                        message: { command: 'show-all-subtitles' },
                    })
                    .catch(() => {});
                return;
            }

            if (command === 'metheus-word-status-updated') {
                const word = payload?.word;
                const status = payload?.status;

                if (!word || typeof status !== 'number') {
                    return;
                }

                void this.applyRuntimeWordStatusUpdate(
                    word,
                    status,
                    typeof payload?.language === 'string' ? payload.language : undefined
                );
                return;
            }

            if (command === 'METHEUS_CONFIG_UPDATED') {
                void this.refreshKnownWordsAndRecolorize();
            }
        };
        browser.runtime.onMessage.addListener(this.runtimeMessageListener);

        const settings = await this.settingsProvider.get([
            'metheusEnabled',
            'metheusSyncKnownWords',
            'metheusTargetLanguage',
        ]);
        if (this.destroyed) {
            return;
        }

        // If disabled, just stop here.
        if (!settings.metheusEnabled || !settings.metheusSyncKnownWords) {
            console.log('[LN Page Colorizer] Metheus disabled, stopping colorizer');
            return;
        }
        this.targetLanguage = settings.metheusTargetLanguage || 'en';

        // 2. Logic for Colorizer (Text)
        console.log('[LN Page Colorizer] Initializing colorizer...');

        // 3. Logic for Smart Visibility (Video Scroll)
        // If active video is ON SCREEN -> Hide Global Pill
        // If active video is OFF SCREEN -> Show Global Pill
        const videoObserver = new IntersectionObserver(
            () => {
                this.schedulePillVisibilityUpdate();
            },
            { threshold: [0, 0.1, 0.25, 0.5] }
        );
        this.videoObserver = videoObserver;

        // Observe existing videos
        document.querySelectorAll('video').forEach((v) => {
            if (v.offsetWidth > 100 && v.offsetHeight > 100) {
                videoObserver.observe(v);
            }
        });

        // Also observe new videos (if user navigates SPA)
        const videoMutationObserver = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.addedNodes.length) {
                    m.addedNodes.forEach((node) => {
                        if (node instanceof HTMLVideoElement) videoObserver.observe(node);
                        if (node instanceof HTMLElement) {
                            node.querySelectorAll('video').forEach((v) => videoObserver.observe(v));
                        }
                    });
                }
            }
            this.schedulePillVisibilityUpdate();
        });
        videoMutationObserver.observe(document.body, { childList: true, subtree: true });
        this.videoMutationObserver = videoMutationObserver;

        this.scrollHandler = () => this.schedulePillVisibilityUpdate();
        this.resizeHandler = () => this.schedulePillVisibilityUpdate();
        window.addEventListener('scroll', this.scrollHandler, { passive: true });
        window.addEventListener('resize', this.resizeHandler, { passive: true });
        document.addEventListener('fullscreenchange', this.handleFullscreenChange);

        if (this.visibilityIntervalId !== null) {
            clearInterval(this.visibilityIntervalId);
        }
        // Fallback only (play/pause): scroll, resize, new videos and the IntersectionObserver already update it.
        this.visibilityIntervalId = window.setInterval(() => this.updateGlobalPillVisibility(), 1000);

        try {
            const colorizer = new SubtitleColorizer(this.settingsProvider, {
                skipCommonWords: true,
                minWordLength: 1,
            });

            await colorizer.initialize();
            if (this.destroyed) {
                colorizer.destroy();
                return;
            }
            this.colorizer = colorizer;
            this.colorizer.colorizeEnabled = this.colorizeEnabled;
            this.colorizer.setLanguage(this.targetLanguage);
            // Word counters on the YouTube thumbnail the user points at; they follow the Colors button.
            if (/(^|\.)youtube\.com$/.test(location.hostname)) {
                const sync = getMetheusSyncService(this.settingsProvider);
                let labels: ThumbStatsLabels = {};
                void this.settingsProvider
                    .get(['language'])
                    .then(({ language }) => fetchLocalization(language))
                    .then((loc) => (labels = loc.strings?.thumbStats ?? {}))
                    .catch(() => undefined);
                this.thumbStats = new ThumbnailWordStats({
                    targetLanguage: () => this.targetLanguage,
                    statusOf: (word, language) => sync.getWordStatusSync(word, language),
                    knownVocabulary: (language) => sync.countKnownWordsSync(language),
                    labels: () => labels,
                    // The track downloaded for the counters also goes to the shared store, through the web.
                    onTrackFetched: ({ videoId, track, tracks, meta, payload }) => {
                        void queueContribution({
                            platform: 'youtube',
                            mediaId: videoId,
                            language: track.language,
                            isAutoGenerated: track.kind === 'asr',
                            spokenLanguage: tracks.find((t) => t.kind === 'asr')?.language,
                            ...meta,
                            srt: json3Srt(payload),
                            words: track.kind === 'asr' ? json3Words(payload) : undefined,
                        }).catch(() => undefined);
                    },
                });
                if (this.colorizeEnabled) this.thumbStats.start();
            }
            this.watchTargetLanguage();

            // The only click path for page words: the colorizer's capture trap on window (which also lets a plain
            // click on a word inside a link follow the link). Its `sentence` is data-sentence, which only covers the
            // word's text node.
            this.colorizer.onWordClick = async (word: string, _sentence: string, element: HTMLElement) => {
                if (isVideoManagedWord(element)) return;
                this.hoverStack.hide();
                const sentence = resolveSentenceForWord(element);
                const rect = element.getBoundingClientRect();
                await this.popup.show(word, sentence, {
                    x: rect.left + rect.width / 2,
                    y: rect.bottom + 10,
                    anchorRect: rect,
                    subtitleLanguage: this.targetLanguage,
                    surfaceKind: 'text',
                });
            };

            this.startPainting();

            console.log('[LN Page Colorizer] Colorizer ready');

            // Load the popup bundle while the page is idle so the first word click does not pay for it.
            const whenIdle: (cb: () => void) => void =
                (window as any).requestIdleCallback?.bind(window) ?? ((cb: () => void) => window.setTimeout(cb, 1500));
            whenIdle(() => {
                if (this.destroyed) {
                    return;
                }
                void this.popup.preload().catch(() => undefined);
            });

            this.documentWordStatusListener = (event: Event) => {
                const customEvent = event as CustomEvent;
                const { word, status, language, source } = customEvent.detail ?? {};

                if (!word || typeof status !== 'number' || !this.colorizer) {
                    return;
                }

                // A change relayed from the background may belong to another tab's language; one made here does not.
                this.colorizer.applyWordStatusLocally(
                    word,
                    status as WordStatus,
                    source === 'background' && typeof language === 'string' ? language : undefined
                );
                this.thumbStats?.redrawAll();
            };

            internalEvents().addEventListener('metheus-word-status-updated', this.documentWordStatusListener);
        } catch (e) {
            console.error('[LN Page Colorizer] Error:', e);
        }
    }

    private _pillMessageHandler: ((event: MessageEvent) => void) | null = null;

    private createIframeOverlay(): void {
        console.log('[LN Page Colorizer] Creating REAL SmartHubPill with iframe...');

        try {
            // Remove existing iframe and stale listeners
            const existing = document.getElementById('ln-smart-hub-pill-iframe');
            if (existing) existing.remove();
            if (this._pillMessageHandler) {
                window.removeEventListener('message', this._pillMessageHandler);
                this._pillMessageHandler = null;
            }

            // Create iframe
            const iframe = document.createElement('iframe');
            iframe.id = 'ln-smart-hub-pill-iframe';
            iframe.src = browser.runtime.getURL('/smart-hub-pill-ui.html' as any);
            iframe.style.cssText = `
                position: fixed !important;
                top: 0px !important;
                right: 0px !important;
                width: 320px !important;
                height: 108px !important;
                z-index: 2147483647 !important;
                border: none !important;
                background: transparent !important;
                background-color: transparent !important;
                color-scheme: dark !important;
                transition: height 0.34s ease, transform 0.22s ease !important;
                pointer-events: auto !important;
                overflow: visible !important;
                transform: translate(${-this.horizontalOffsetX}px, ${this.verticalOffsetY}px) !important;
            `;

            // Allow transparency
            iframe.setAttribute('allowtransparency', 'true');

            // Add message listener for iframe communication
            const pillOrigin = extensionOriginOf(iframe.src);
            this._pillMessageHandler = (event) => {
                // Handle messages from SmartHudPill (S-006: only from our own iframe)
                if (!isFromPillFrame(event, this.iframe, pillOrigin)) {
                    return;
                }
                const sender = event.data?.sender;
                const message = event.data?.message;

                if (sender !== 'asbplayer-mobile-overlay') {
                    return;
                }

                switch (message?.command) {
                    case 'pill-state-changed':
                        // Adjust iframe size based on pill state
                        if (message.isExpanded) {
                            if (this.collapseResizeTimeoutId !== null) {
                                clearTimeout(this.collapseResizeTimeoutId);
                                this.collapseResizeTimeoutId = null;
                            }
                            if (this.iframe) {
                                this.iframe.style.width = '320px';
                                this.iframe.style.height = '380px';
                            }
                        } else {
                            if (this.collapseResizeTimeoutId !== null) {
                                clearTimeout(this.collapseResizeTimeoutId);
                            }

                            // The frame follows the pill (16px around it for its shadow): a bigger frame takes the
                            // page's clicks. Without a size (older pill) the old bounds.
                            const pillWidth = Number(message.width);
                            const pillHeight = Number(message.height);
                            const sized = pillWidth > 0 && pillHeight > 0;
                            const width = sized ? Math.min(320, Math.max(60, pillWidth + 32)) : 320;
                            const height = sized ? Math.min(108, Math.max(40, pillHeight + 32)) : 108;
                            const iframe = this.iframe;
                            const currentWidth = parseFloat(iframe?.style.width ?? '') || 0;
                            const currentHeight = parseFloat(iframe?.style.height ?? '') || 0;
                            if (iframe && (width > currentWidth || height > currentHeight)) {
                                // The pill unfolds on hover: the frame has to be there first or the pill is cut.
                                iframe.style.width = `${Math.max(width, currentWidth)}px`;
                                iframe.style.height = `${Math.max(height, currentHeight)}px`;
                            }
                            // Shrinking waits a little, so the collapse animation is not cut.
                            this.collapseResizeTimeoutId = window.setTimeout(() => {
                                if (!this.iframe) return;
                                this.iframe.style.width = `${width}px`;
                                this.iframe.style.height = `${height}px`;
                                this.collapseResizeTimeoutId = null;
                            }, 450);
                        }
                        break;
                    case 'pill-drag-delta':
                        if (message.source !== 'global' || !this.iframe) {
                            break;
                        }

                        {
                            const deltaX = Number(message.deltaX ?? 0);
                            const deltaY = Number(message.deltaY ?? 0);
                            if (Number.isFinite(deltaX)) {
                                this.horizontalOffsetX = this.clampHorizontalOffset(this.horizontalOffsetX + deltaX);
                            }
                            if (Number.isFinite(deltaY)) {
                                this.verticalOffsetY = this.clampVerticalOffset(this.verticalOffsetY + deltaY);
                            }
                            this.isDraggingPill = true;
                            this.applyIframeTransform();
                        }
                        break;
                    case 'pill-drag-end':
                        if (message.source !== 'global') {
                            break;
                        }

                        this.isDraggingPill = false;
                        this.applyIframeTransform();
                        void browser.storage.local.set({
                            [GLOBAL_PILL_OFFSET_X_KEY]: Math.round(this.horizontalOffsetX),
                            [GLOBAL_PILL_OFFSET_Y_KEY]: Math.round(this.verticalOffsetY),
                        });
                        break;
                    case 'hide-overlay':
                        // Hide the pill
                        if (this.collapseResizeTimeoutId !== null) {
                            clearTimeout(this.collapseResizeTimeoutId);
                            this.collapseResizeTimeoutId = null;
                        }
                        this.userHidden = true;
                        void browser.storage.local.set({
                            [GLOBAL_PILL_HIDDEN_KEY]: true,
                            streamingDisplaySubtitles: false,
                        });
                        if (this.iframe) {
                            this.iframe.remove();
                            this.iframe = null;
                        }
                        browser.runtime
                            .sendMessage({
                                sender: 'asbplayer-mobile-overlay-to-video',
                                message: { command: 'hide-all-subtitles' },
                            })
                            .catch(() => {});
                        break;
                    case 'toggle-colorize':
                        this.colorizeEnabled = !this.colorizeEnabled;
                        void browser.storage.local.set({
                            [GLOBAL_COLORIZER_ENABLED_KEY]: this.colorizeEnabled,
                            streamingDisplaySubtitles: this.colorizeEnabled,
                        });

                        if (this.colorizer) {
                            this.colorizer.colorizeEnabled = this.colorizeEnabled;
                        }

                        internalEvents().dispatchEvent(
                            new CustomEvent('ln-colorize-state-changed', {
                                detail: { enabled: this.colorizeEnabled },
                            })
                        );

                        browser.runtime
                            .sendMessage({
                                sender: 'asbplayer-page-colorizer',
                                command: 'ln-colorize-state-changed',
                                enabled: this.colorizeEnabled,
                            })
                            .catch(() => {});

                        browser.runtime
                            .sendMessage({
                                sender: 'asbplayer-mobile-overlay-to-video',
                                message: {
                                    command: this.colorizeEnabled ? 'show-all-subtitles' : 'hide-all-subtitles',
                                },
                            })
                            .catch(() => {});

                        if (this.colorizeEnabled) {
                            this.startPainting();
                            this.thumbStats?.start();
                        } else {
                            this.stopPainting();
                            this.decolorizeElements();
                            this.thumbStats?.stop();
                        }
                        break;
                }
            };

            window.addEventListener('message', this._pillMessageHandler);

            // Add to page
            if (document.body) {
                document.body.appendChild(iframe);
            } else {
                document.documentElement.appendChild(iframe);
            }

            this.iframe = iframe;
            this.applyIframeTransform();
            this.updateGlobalPillVisibility();
            console.log('[LN Page Colorizer] REAL SmartHubPill iframe mounted successfully!');
        } catch (e) {
            console.error('[LN Page Colorizer] Error creating iframe overlay:', e);
        }
    }

    /** Agrupa los avisos de scroll, resize y mutaciones del DOM en una sola actualizacion por cuadro. */
    private schedulePillVisibilityUpdate(): void {
        if (this.pillUpdateRafId !== null) {
            return;
        }
        this.pillUpdateRafId = requestAnimationFrame(() => {
            this.pillUpdateRafId = null;
            this.updateGlobalPillVisibility(false);
        });
    }

    /**
     * `resend` false (scroll, resize and DOM mutations, up to once per frame) only tells the iframe about a change of
     * the playback state; the 1 s interval and the direct calls repeat it, which is what covers an iframe that was
     * still loading.
     */
    private updateGlobalPillVisibility(resend: boolean = true): void {
        if (!this.iframe) {
            return;
        }

        this.applyIframeTransform();

        if (this.userHidden) {
            this.iframe.style.display = 'none';
            return;
        }

        const playingVideoNow = hasActiveVideo();

        if (resend || playingVideoNow !== this.lastSentPlaybackState) {
            this.lastSentPlaybackState = playingVideoNow;
            this.iframe.contentWindow?.postMessage(
                {
                    sender: 'asbplayer-page-colorizer',
                    message: {
                        command: 'global-playback-state',
                        isPlaying: playingVideoNow,
                    },
                },
                '*'
            );
        }

        this.iframe.style.display = 'block';
    }

    private decolorizeElements(): void {
        console.log('[LN Page Colorizer] Restoring original text...');

        // Unwrap the word spans rather than restoring an innerHTML snapshot: snapshots break frameworks that
        // mutate their own DOM (the YouTube comments feed got stuck in a reload loop). Only the painted pieces are
        // joined back (see painted-text.ts); normalizing the whole body merged the page's own text nodes too.
        for (const el of document.querySelectorAll('[data-ln-page-colorized="true"]')) {
            const htmlElement = el as HTMLElement;
            delete htmlElement.dataset.lnPageColorized;
            delete htmlElement.dataset.lnSubtitleFallback;
        }

        // Every painted word, wherever it ended up (dynamic comments feeds...), except in extension-owned UI roots.
        const restoredCount = unpaintWords(document.body, (word) =>
            Boolean(word.closest('#metheus-popup-host, #ln-smart-hub-pill-iframe'))
        );

        console.log('[LN Page Colorizer] Restored', restoredCount, 'elements');
    }

    /**
     * In fullscreen only the fullscreen element and its children are drawn: the pill, a child of <body>, vanished.
     * It moves into that element and back on exit. A <video> or <iframe> in fullscreen cannot hold children, so
     * there it stays out. Moving an iframe reloads it; the pill reads its state again from storage.
     */
    private readonly handleFullscreenChange = () => {
        const iframe = this.iframe;
        if (!iframe) return;
        const fullscreen = document.fullscreenElement;
        const host =
            fullscreen && !(fullscreen instanceof HTMLVideoElement) && !(fullscreen instanceof HTMLIFrameElement)
                ? fullscreen
                : (document.body ?? document.documentElement);
        if (iframe.parentElement !== host) host.appendChild(iframe);
        this.schedulePillVisibilityUpdate();
    };

    // EXTCS-002 FIX: Tear down all observers, intervals, and listeners
    destroy(): void {
        this.destroyed = true;
        this.stopPainting();
        this.thumbStats?.stop();
        this.thumbStats = null;
        this.painter = null;
        this.hunter = null;
        this.videoObserver?.disconnect();
        this.videoObserver = null;
        this.videoMutationObserver?.disconnect();
        this.videoMutationObserver = null;
        if (this.visibilityIntervalId !== null) {
            clearInterval(this.visibilityIntervalId);
            this.visibilityIntervalId = null;
        }
        if (this.pillUpdateRafId !== null) {
            cancelAnimationFrame(this.pillUpdateRafId);
            this.pillUpdateRafId = null;
        }
        if (this.collapseResizeTimeoutId !== null) {
            clearTimeout(this.collapseResizeTimeoutId);
            this.collapseResizeTimeoutId = null;
        }
        if (this.scrollHandler) {
            window.removeEventListener('scroll', this.scrollHandler);
            this.scrollHandler = null;
        }
        if (this.resizeHandler) {
            window.removeEventListener('resize', this.resizeHandler);
            this.resizeHandler = null;
        }
        document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
        if (this.runtimeMessageListener) {
            browser.runtime.onMessage.removeListener(this.runtimeMessageListener);
            this.runtimeMessageListener = undefined;
        }
        if (this.storageChangeListener) {
            browser.storage.onChanged.removeListener(this.storageChangeListener);
            this.storageChangeListener = undefined;
        }
        this.targetLanguageReadSeq++;
        if (this.documentWordStatusListener) {
            internalEvents().removeEventListener('metheus-word-status-updated', this.documentWordStatusListener);
            this.documentWordStatusListener = undefined;
        }
        if (this.colorizer) {
            this.colorizer.destroy();
            this.colorizer = null;
        }
        if (this.iframe) {
            this.iframe.remove();
            this.iframe = null;
        }
        if (this._pillMessageHandler) {
            window.removeEventListener('message', this._pillMessageHandler);
            this._pillMessageHandler = null;
        }
        this.popup?.destroy?.();
    }
}

export default defineContentScript({
    matches: ALL_PLATFORMS,
    excludeGlobs: ['http://localhost/*', 'http://127.0.0.1/*', 'https://localhost/*', 'https://127.0.0.1/*'],
    allFrames: false,
    runAt: 'document_idle',

    main(ctx: ContentScriptContext) {
        const host = window.location.hostname.toLowerCase();
        const referrer = document.referrer.toLowerCase();
        const shouldDisableOnHost =
            host === 'metheus.app' || host === 'www.metheus.app' || host === 'localhost' || host === '127.0.0.1';
        const shouldDisableOnReferrer =
            referrer.includes('metheus.app') || referrer.includes('localhost') || referrer.includes('127.0.0.1');

        if (shouldDisableOnHost || shouldDisableOnReferrer) {
            return;
        }

        // Mismo bundle para el diccionario por atajo: comparte React y el popup con el coloreado.
        startGlobalDictionaryHover(ctx);

        console.log('[LN Page Colorizer] Loaded - REAL SmartHubPill iframe version');

        browser.runtime.onMessage.addListener((msg: any) => {
            if (msg?.command === 'ping' || msg?.message?.command === 'ping') {
                return Promise.resolve({ pong: true });
            }
        });

        // Wait for page to fully load, then initialize
        const init = () => {
            const colorizer = new PageColorizer();
            void colorizer.initialize();
            // EXTCS-002 FIX: Clean up all resources when content script context is invalidated
            ctx.onInvalidated(() => colorizer.destroy());
        };

        // ctx.setTimeout does not fire once the context is invalidated (extension reloaded or updated).
        // A short wait after load lets the page's framework finish hydrating before its text is painted (it was 1 s:
        // the first coloured word came ~1.3 s after load).
        if (document.readyState === 'complete') {
            ctx.setTimeout(init, INIT_DELAY_AFTER_LOAD_MS);
        } else {
            ctx.addEventListener(window, 'load', () => ctx.setTimeout(init, INIT_DELAY_AFTER_LOAD_MS));
        }
    },
});
