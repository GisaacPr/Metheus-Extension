/**
 * METHEUS CONTROLLER
 *
 * Integrates Metheus services with the extension's subtitle system.
 * Handles word colorization, popup lookups, and sync with the platform.
 */

import { SettingsProvider } from '@metheus/common/settings';
import { getMetheusSyncService, MetheusSyncService, WordStatus } from '../services/metheus-sync';
import { getMetheusDictionaryService, MetheusDictionaryService, DictionaryEntry } from '../services/metheus-dictionary';
import { getSubtitleColorizer, SubtitleColorizer, tokenIndexOfPaintedWord } from '../services/subtitle-colorizer';
import { getWordPopup, WordPopup } from '../services/word-popup';
import { getWordHoverStack, WordHoverStack } from '../services/word-hover-stack';
import { resolveHoverStack, sameHoverResolution, HoverStackResolution } from '../services/hover-stack-resolver';
import { VocabularyService } from '../services/vocabulary-service';
import { tokenizeText } from '../ui/dictionary-adapter';
import SubtitleController from './subtitle-controller';
import { internalEvents } from '../services/internal-events';
import { scriptLanguageOf } from '../services/language-utils';

interface MetheusControllerOptions {
    onCardCreated?: (word: string, deckId: string) => void;
    onWordStatusChanged?: (word: string, status: WordStatus) => void;
}

export class MetheusController {
    private readonly _settingsProvider: SettingsProvider;
    private readonly _syncService: MetheusSyncService;
    private readonly _dictionaryService: MetheusDictionaryService;
    private readonly _colorizer: SubtitleColorizer;
    private readonly _popup: WordPopup;
    private readonly _hoverStack: WordHoverStack;
    private readonly _options: MetheusControllerOptions;

    private _enabled: boolean = false;
    private _language: string = 'en';
    private _subtitleController?: SubtitleController;
    private _initialized: boolean = false;
    private _boundHandleWordClick?: (word: string, sentence: string, element: HTMLElement) => void;
    private _pausedForDictionaryPopup: boolean = false;
    private _hoverDebounceTimer: any = null;
    // Incremented on every hover / hover end: a slow resolution must never paint over a newer hover.
    private _hoverToken = 0;

    constructor(settingsProvider: SettingsProvider, options: MetheusControllerOptions = {}) {
        this._settingsProvider = settingsProvider;
        this._syncService = getMetheusSyncService(settingsProvider);
        this._dictionaryService = getMetheusDictionaryService(settingsProvider);
        this._colorizer = getSubtitleColorizer(settingsProvider);
        this._popup = getWordPopup(settingsProvider);
        this._hoverStack = getWordHoverStack(settingsProvider);
        this._options = options;
    }

    /**
     * Initialize the controller with settings and subtitle controller
     */
    async initialize(subtitleController?: SubtitleController): Promise<void> {
        if (this._initialized) {
            return;
        }

        this._subtitleController = subtitleController;

        // Load settings
        const settings = await this._settingsProvider.get([
            'metheusEnabled',
            'metheusUserId',
            'metheusTargetLanguage',
            'metheusSyncKnownWords',
        ]);

        // Relaxed check: ignore settings.metheusEnabled as it may be stale (false).
        // Once a Metheus page has answered the handshake (the account is known), the integration is on.
        this._enabled = !!settings.metheusUserId;
        this._language = settings.metheusTargetLanguage || 'en';

        if (!this._enabled) {
            console.log('[Metheus] Integration disabled or not configured');
            return;
        }

        console.log('[Metheus] Initializing controller for language:', this._language);

        // Initialize services
        try {
            // Load known words
            if (settings.metheusSyncKnownWords) {
                await this._syncService.loadKnownWords(this._language);
            }

            // Initialize colorizer
            await this._colorizer.initialize();
            this._colorizer.setLanguage(this._language);

            // Set up word click handler
            this._boundHandleWordClick = this.handleWordClick.bind(this);
            this._colorizer.setOnWordClick(this._boundHandleWordClick);
            // Initialize popup callbacks
            this._popup.setOnKnowIt((word) => this._handleKnowIt(word));
            this._popup.setOnAddCard((word, sentence, definition) => this._handleAddCard(word, sentence, definition));
            this._popup.setOnClose(() => {
                if (!this._pausedForDictionaryPopup) {
                    return;
                }

                this._pausedForDictionaryPopup = false;
                const video = this._subtitleController?.videoElement;
                if (video && video.paused && !video.ended && video.readyState > 2) {
                    void video.play().catch(() => undefined);
                }
            });

            // Preload popup to avoid cold start delay on first click
            this._popup.preload();

            // Preload dictionary into memory for instant lookups (non-blocking)
            if (this._language) {
                this._dictionaryService.preloadLanguage(this._language).catch((e) => {
                    console.warn('[Metheus] Dictionary memory preload failed (non-fatal):', e);
                });
            }

            // Note: Side Panel popup requests are handled by MetheusShowPopupHandler in background.ts
            // That handler correctly forwards messages with sender='asbplayer-extension-to-video'

            this._initialized = true;
            console.log('[Metheus] Controller initialized successfully');
        } catch (error) {
            console.error('[Metheus] Failed to initialize:', error);
        }
    }

    async handleWordHover(word: string, sentence: string, element: HTMLElement): Promise<void> {
        if (!this._enabled) return;
        if (document.body.classList.contains('asbplayer-popup-active')) return;

        // Same word re-entered (pointerenter + mouseenter + mouseover all fire): keep the pending / shown tooltip.
        if (this._hoveredElement === element && this._hoverResolving) return;
        this._hoveredElement = element;

        // Language Reactor pattern: lightweight, non-blocking hover tooltip with sense ranking.
        // 75 ms only filters out mouse travel across words; the resolution itself is cache-first.
        clearTimeout(this._hoverDebounceTimer);
        const token = ++this._hoverToken;
        this._hoverDebounceTimer = setTimeout(() => {
            void this._resolveAndShowHover(token, word, sentence, element);
        }, 75);
    }

    private _hoveredElement: HTMLElement | null = null;
    private _hoverResolving = false;

    private async _resolveAndShowHover(token: number, word: string, sentence: string, element: HTMLElement) {
        this._hoverResolving = true;
        let shown: HoverStackResolution | null = null;
        const paint = (resolution: HoverStackResolution) => {
            // Stale guard: the pointer moved on (or left) while this resolution was in flight.
            if (token !== this._hoverToken || !resolution.bestTranslation) return;
            if (shown && sameHoverResolution(shown, resolution)) return;
            shown = resolution;
            this._hoverStack.show({
                anchorRect: element.getBoundingClientRect(),
                bestTranslation: resolution.bestTranslation,
                alternatives: resolution.alternatives || [],
            });
        };

        try {
            const final = await resolveHoverStack(
                this._settingsProvider,
                { word, contextText: sentence, sourceLanguage: this._language },
                paint
            );
            if (final) paint(final);
        } catch (e) {
            console.warn('[Metheus] Hover stack resolution failed:', e);
        } finally {
            if (token === this._hoverToken) this._hoverResolving = false;
        }
    }

    cancelWordHover(): void {
        clearTimeout(this._hoverDebounceTimer);
        this._hoverToken++;
        this._hoverResolving = false;
        this._hoveredElement = null;
        this._hoverStack.hide();
    }

    /**
     * Handle word click from colorizer
     */
    async handleWordClick(word: string, sentence: string, element: HTMLElement): Promise<void> {
        if (!this._enabled) return;

        console.log('[Metheus] Word clicked:', word);
        this._hoverStack.hide();

        // Calculate position based on element
        // V3 Fix: Use 'div[data-track]' to find the specific subtitle line container.
        const container = element.closest('div[data-track]') || element.closest('.asbplayer-subtitles') || element;
        const containerRect = container.getBoundingClientRect();
        const wordRect = element.getBoundingClientRect();

        const position = {
            x: wordRect.left + wordRect.width / 2,
            y: wordRect.bottom,
            anchorRect: {
                // Serialized DOMRect for the popup to use
                top: containerRect.top, // Use container top to stack above the whole line
                bottom: containerRect.bottom, // Use container bottom for 'below' positioning too, to clear the line
                left: containerRect.left,
                right: containerRect.right,
                width: containerRect.width,
                height: containerRect.height,
            },
        };

        // Infer subtitle language from the clicked subtitle line (if available), otherwise fallback by script.
        const trackLangAttr = (container as HTMLElement).getAttribute?.('data-track-language') || undefined;
        // Same rule as the painted line: kanji-only Japanese is Japanese for a Japanese learner.
        const subtitleLanguage = trackLangAttr || scriptLanguageOf(sentence, this._language);

        // Show popup IMMEDIATELY — don't wait for phrase detection
        const video = this._subtitleController?.videoElement;
        this._pausedForDictionaryPopup = false;

        if (video && !video.paused && !video.ended && video.readyState > 2) {
            video.pause();
            this._pausedForDictionaryPopup = true;
        }

        await this._popup.show(
            word,
            sentence,
            { ...position, subtitleLanguage, surfaceKind: 'video' } as any,
            undefined // No longestMatch yet — show fast, enrich later
        );

        // PHRASE DETECTION — run AFTER popup is visible (non-blocking)
        try {
            const tokens = tokenizeText(sentence, subtitleLanguage || this._language);
            const validTokenIndex = tokenIndexOfPaintedWord(element, tokens);
            if (validTokenIndex !== -1) {
                const match = await VocabularyService.findLongestMatch(
                    tokens.map((t) => t.text),
                    validTokenIndex,
                    this._dictionaryService,
                    subtitleLanguage || this._language
                );
                if (match && match !== word.toLowerCase()) {
                    console.log(`[Metheus] Phrase detected: "${match}" — enriching popup`);
                    this._popup.updateLongestMatch(match);
                }
            }
        } catch (e) {
            console.error('[Metheus] Phrase detection failed', e);
        }
    }

    /**
     * Handle "Know It" button click
     */
    private async _handleKnowIt(word: string): Promise<void> {
        console.log('[Metheus] Marking as known:', word);

        try {
            await this._syncService.updateWordStatus(word, this._language, 5);

            // Update colorizer cache and refresh
            this._colorizer.updateWordStatus(word, 5);

            // Notify callback
            this._options.onWordStatusChanged?.(word, 5);
        } catch (error) {
            console.error('[Metheus] Failed to update word status:', error);
        }
    }

    /**
     * Handle "Add Card" button click
     */
    private async _handleAddCard(word: string, sentence: string, definition: DictionaryEntry | null): Promise<void> {
        console.log('[Metheus] Creating card for:', word);

        // This will be handled by the card publisher service
        // Send message to background script
        try {
            const settings = await this._settingsProvider.get(['metheusTargetDeckId']);

            // Dispatch custom event for card creation
            internalEvents().dispatchEvent(
                new CustomEvent('metheus-create-card', {
                    detail: {
                        word,
                        sentence,
                        definition: definition?.definitions?.[0]?.meaning,
                        language: this._language,
                        deckId: settings.metheusTargetDeckId,
                    },
                })
            );

            this._options.onCardCreated?.(word, settings.metheusTargetDeckId || '');
        } catch (error) {
            console.error('[Metheus] Failed to create card:', error);
        }
    }

    /**
     * Update word status manually
     */
    async setWordStatus(word: string, status: WordStatus): Promise<void> {
        if (!this._enabled) return;

        await this._syncService.updateWordStatus(word, this._language, status);
        this._colorizer.updateWordStatus(word, status);
        this._options.onWordStatusChanged?.(word, status);
    }

    /**
     * Get current sync status
     */
    async getSyncStatus() {
        return this._syncService.getSyncStatus();
    }

    /**
     * Force sync with server
     */
    async forceSync(): Promise<void> {
        if (!this._enabled) return;
        await this._syncService.syncToServer();
    }

    /**
     * Check if Metheus is enabled
     */
    get enabled(): boolean {
        return this._enabled;
    }

    /**
     * Get current language
     */
    get language(): string {
        return this._language;
    }

    /**
     * Update language
     */
    async setLanguage(language: string): Promise<void> {
        const prevLanguage = this._language;
        this._language = language;

        if (this._enabled && this._initialized) {
            this._colorizer.setLanguage(language);
            await this._syncService.loadKnownWords(language);
            if (language !== prevLanguage) {
                this._dictionaryService.preloadLanguage(language).catch((e) => {
                    console.warn('[Metheus] Dictionary memory preload failed (non-fatal):', e);
                });
            }
        }
    }

    hidePopup(): void {
        this._popup.hide();
    }

    /**
     * Unbind and cleanup
     */
    unbind(): void {
        this._popup.hide();
        this._initialized = false;
    }
}

// Singleton instance
let metheusControllerInstance: MetheusController | null = null;

export function getMetheusController(settingsProvider: SettingsProvider): MetheusController {
    if (!metheusControllerInstance) {
        metheusControllerInstance = new MetheusController(settingsProvider);
    }
    return metheusControllerInstance;
}

export function resetMetheusController(): void {
    if (metheusControllerInstance) {
        metheusControllerInstance.unbind();
        metheusControllerInstance = null;
    }
}
