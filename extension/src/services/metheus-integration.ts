/**
 * METHEUS INTEGRATION
 *
 * Entry point for integrating Metheus features with the extension.
 * This module initializes and coordinates all Metheus services.
 */

import { SettingsProvider } from '@metheus/common/settings';
import { PostMineAction } from '@metheus/common';
import { getMetheusController, MetheusController, resetMetheusController } from '../controllers/metheus-controller';
import SubtitleController from '../controllers/subtitle-controller';
import type { WordStatus } from './metheus-sync';
import { getSubtitleColorizer } from './subtitle-colorizer';
import { normalizeLangCode, scriptLanguageOf } from './language-utils';
import { createRepaintScheduler } from './repaint-scheduler';
import { internalEvents } from './internal-events';
import { pickWordTranslation } from './word-translation';
import { popupMediaPositionMs, videoSourceName } from './popup-history-item';
import { ReadingsClient } from './readings/readings-client';
import { capMiningClipEndMs, findMiningLine, MINING_CLIP_MAX_MS } from './mining-line';
import { hideForVideoCapture } from './capture-cleanup';

let _controller: MetheusController | null = null;
let _subtitleController: SubtitleController | null = null;
let _initialized = false;
// Runtime/storage listeners live as long as the content script: they are registered once, not per init.
let _runtimeListenersBound = false;
let _vocabularyListenerBound = false;
let _pageListenersBound = false;
let _recolorSubtitles: (() => Promise<void>) | null = null;
let _onColorizeStateChanged: EventListener | null = null;
let _onWordStatusUpdated: EventListener | null = null;
let _boundLnWordPointerOverCapture: ((event: PointerEvent) => void) | null = null;
let _boundLnWordPointerOutCapture: ((event: PointerEvent) => void) | null = null;
let _lastHoveredLnWord: HTMLElement | null = null;
let _readingsClient: ReadingsClient | null = null;
let _readingsPrefetchedFor: unknown = null;

/** Redibuja las lineas del video (lecturas que llegaron o ajuste que cambio). */
function redrawSubtitles(): void {
    const sc = _subtitleController;
    if (!sc) return;
    void sc.cacheHtml().then(() => {
        sc.refreshCurrentSubtitle = true;
    });
}

/** Lee el ajuste de lecturas y lo aplica al colorizer; redibuja si cambio. */
async function applyReadingsSettings(settingsProvider: SettingsProvider): Promise<void> {
    const colorizer = getSubtitleColorizer(settingsProvider);
    if (!_readingsClient) {
        _readingsClient = new ReadingsClient();
        _readingsClient.onUpdate = redrawSubtitles;
    }
    colorizer.readings = _readingsClient;
    const s = await settingsProvider.get(['metheusReadingsEnabled', 'metheusReadingsMode']);
    const mode = s.metheusReadingsEnabled === false ? null : s.metheusReadingsMode === 'all' ? 'all' : 'unknown';
    if (colorizer.readingsMode !== mode) {
        colorizer.readingsMode = mode;
        redrawSubtitles();
    }
}

/**
 * Initialize Metheus integration
 */
export async function initializeMetheus(
    settingsProvider: SettingsProvider,
    subtitleController?: SubtitleController
): Promise<MetheusController | null> {
    if (subtitleController) {
        bindSubtitleController(subtitleController, settingsProvider);
    }

    if (_initialized && _controller) {
        return _controller;
    }

    try {
        _subtitleController = subtitleController ?? null;

        // Check if Metheus is enabled
        const settings = await settingsProvider.get(['metheusEnabled']);

        console.log('[LN Debug] Initialization settings:', {
            enabled: settings.metheusEnabled,
        });

        // Listen for settings changes to enable/disable dynamically
        // utilizing the unified message bus or storage listener if available
        // For now, we poll or listen to the extension message 'settings-updated'
        if (!_runtimeListenersBound) {
            _runtimeListenersBound = true;
            browser.runtime.onMessage.addListener((payload: any) => {
                const command = payload.command || payload.message?.command;

                if (command === 'settings-updated') {
                    console.log('[LN Debug] Settings updated signal received inside integration. Re-evaluating...');
                    void applyReadingsSettings(settingsProvider);

                    // Re-fetch settings and re-evaluate
                    settingsProvider.get(['metheusEnabled']).then((newSettings) => {
                        if (newSettings.metheusEnabled) {
                            if (!_controller) {
                                console.log('[LN Debug] Enabling Metheus after settings update');
                                getMetheusController(settingsProvider)
                                    .initialize(_subtitleController ?? undefined)
                                    .then(() => {
                                        _controller = getMetheusController(settingsProvider);
                                        _initialized = true;
                                        internalEvents().addEventListener('metheus-create-card', handleCreateCard);
                                        console.log('[LN Debug] Metheus Enabled & Initialized Live');
                                    });
                            }
                        } else if (_controller) {
                            console.log('[LN Debug] Disabling Metheus after settings update');
                            cleanupMetheus();
                        }
                    });
                } else if (command === 'metheus-force-sync') {
                    console.log('[LN Debug] Force sync signal received');
                    if (_controller) {
                        _controller.forceSync().then(() => console.log('[LN Debug] Force sync complete'));
                    } else {
                        console.warn('[LN Debug] Cannot sync: Controller not initialized');
                    }
                } else if (command === 'metheus-word-status-updated') {
                    const updateWord = payload?.message?.word;
                    const updateStatus = payload?.message?.status;
                    const updateLanguage = payload?.message?.language;

                    if (!updateWord || typeof updateStatus !== 'number') {
                        return;
                    }

                    const colorizer = getSubtitleColorizer(settingsProvider);
                    if (typeof updateLanguage === 'string' && updateLanguage) {
                        // The subtitle lines are rebuilt below (cacheHtml) from this script's replica: without the
                        // change they came back in the old color until the next vocabulary reload.
                        colorizer
                            .getSyncService()
                            .applyBackgroundWordStatus(updateWord, updateLanguage, updateStatus as WordStatus);
                    }
                    colorizer.applyWordStatusLocally(updateWord, updateStatus as WordStatus, updateLanguage);

                    internalEvents().dispatchEvent(
                        new CustomEvent('metheus-word-status-updated', {
                            detail: {
                                word: updateWord,
                                status: updateStatus,
                                language: updateLanguage,
                                source: 'background',
                            },
                        })
                    );

                    const activeSubtitleController = _subtitleController;
                    if (activeSubtitleController) {
                        void activeSubtitleController.cacheHtml().then(() => {
                            activeSubtitleController.refreshCurrentSubtitle = true;
                        });
                    }
                } else if (command === 'ln-colorize-state-changed') {
                    const enabled = payload?.enabled ?? payload?.message?.enabled !== false;
                    const colorizer = getSubtitleColorizer(settingsProvider);
                    colorizer.colorizeEnabled = enabled;
                    if (_subtitleController) {
                        _subtitleController.forceHideSubtitles = !enabled;
                        void _subtitleController.cacheHtml().then(() => {
                            _subtitleController!.refreshCurrentSubtitle = true;
                        });
                    }
                }
            });

            browser.storage.onChanged.addListener((changes, areaName) => {
                if (areaName === 'local' && 'ln_global_colorizer_enabled' in changes) {
                    const enabled = changes['ln_global_colorizer_enabled'].newValue !== false;
                    const colorizer = getSubtitleColorizer(settingsProvider);
                    colorizer.colorizeEnabled = enabled;
                    if (_subtitleController) {
                        _subtitleController.forceHideSubtitles = !enabled;
                        void _subtitleController.cacheHtml().then(() => {
                            _subtitleController!.refreshCurrentSubtitle = true;
                        });
                    }
                }
            });
        }

        // Apply initial colorize state from storage
        browser.storage.local.get(['ln_global_colorizer_enabled']).then((storage) => {
            const enabled = storage?.['ln_global_colorizer_enabled'] !== false;
            getSubtitleColorizer(settingsProvider).colorizeEnabled = enabled;
            if (_subtitleController) {
                _subtitleController.forceHideSubtitles = !enabled;
                void _subtitleController.cacheHtml().then(() => {
                    _subtitleController!.refreshCurrentSubtitle = true;
                });
            }
        });

        // Listen for colorize toggle events from page-colorizer content script
        if (_onColorizeStateChanged) {
            internalEvents().removeEventListener('ln-colorize-state-changed', _onColorizeStateChanged);
        }
        _onColorizeStateChanged = ((e: CustomEvent) => {
            const enabled = e.detail?.enabled !== false;
            getSubtitleColorizer(settingsProvider).colorizeEnabled = enabled;
            const sc = _subtitleController;
            if (sc) {
                // Same page as the pill: act now. The show/hide message that goes through the background
                // (which the browser puts to sleep) can arrive much later, and only then did the line show.
                sc.displaySubtitles = enabled;
                sc.forceHideSubtitles = !enabled;
                void sc.cacheHtml().then(() => {
                    sc.refreshCurrentSubtitle = true;
                });
            }
        }) as EventListener;
        internalEvents().addEventListener('ln-colorize-state-changed', _onColorizeStateChanged);

        console.log('[LN Integration] Initializing...');

        _controller = getMetheusController(settingsProvider);
        await _controller.initialize(subtitleController);

        // Hook into SubtitleController for native rendering
        if (subtitleController) {
            bindSubtitleController(subtitleController, settingsProvider);
        }

        // Set up event listener for card creation from popup
        internalEvents().addEventListener('metheus-create-card', handleCreateCard);

        // Apply immediate color updates when the popup changes a word status
        // (so the underline changes instantly without waiting for a full refresh/sync)
        if (_onWordStatusUpdated) {
            internalEvents().removeEventListener('metheus-word-status-updated', _onWordStatusUpdated);
        }
        _onWordStatusUpdated = (event: Event) => {
            try {
                const customEvent = event as CustomEvent;
                const { word, status, source, language } = customEvent.detail ?? {};
                if (!word || typeof status !== 'number') {
                    return;
                }

                const colorizer = getSubtitleColorizer(settingsProvider);
                if (source === 'background') {
                    colorizer.applyWordStatusLocally(word, status as WordStatus, language);
                    return;
                }

                void colorizer.updateWordStatus(word, status as WordStatus);
            } catch (e) {
                console.error('[LN Integration] Failed to apply immediate word status update', e);
            }
        };
        internalEvents().addEventListener('metheus-word-status-updated', _onWordStatusUpdated);

        // Force automatic recolorization when new subtitle tracks are loaded/synced
        const forceRecolorizeSubtitles = async () => {
            try {
                const colorizer = getSubtitleColorizer(settingsProvider);
                await colorizer.refreshLocal();
                // The controller bound NOW, not the one this init call received: a later video/binding replaces it
                // and the first one is dead (this closure outlives the init call).
                const activeController = _subtitleController ?? subtitleController;
                if (activeController) {
                    activeController.uncacheHtml();
                    await activeController.cacheHtml();
                    activeController.refreshCurrentSubtitle = true;
                    activeController.refresh();
                }
            } catch (e) {
                console.error('[LN Integration] Failed to force recolorize subtitles', e);
            }
        };
        _recolorSubtitles = forceRecolorizeSubtitles;

        // The vocabulary changed in another context (the web pushed a snapshot/delta to the background while this
        // video was open): the colors on screen are from the replica this script loaded earlier. The background bumps
        // `ln_last_sync_ts`/`ln_words_version` only for web-driven changes; a word marked from this very script writes
        // neither, so it does not trigger a second repaint of itself.
        if (!_vocabularyListenerBound) {
            _vocabularyListenerBound = true;
            // Debounced (a web import emits many events), capped in wait, never overlapped, and deferred in hidden tabs
            // until they become visible: a repaint re-reads the vocabulary and rebuilds every cached subtitle line.
            const repaint = createRepaintScheduler({
                run: async () => {
                    await _recolorSubtitles?.();
                },
            });
            browser.storage.onChanged.addListener((changes, areaName) => {
                if (areaName !== 'local' || !('ln_last_sync_ts' in changes || 'ln_words_version' in changes)) {
                    return;
                }

                repaint.notify();
            });
        }

        // Page listeners live as long as the content script. A binding calls cleanupMetheus() and the next one
        // initializes again every time the site replaces its <video> (next episode, SPA navigation), so they are
        // registered once; otherwise each re-init stacks another copy and every navigation repaints N times.
        if (!_pageListenersBound) {
            _pageListenersBound = true;

            document.addEventListener('asbplayer-synced-data', () => {
                setTimeout(() => void _recolorSubtitles?.(), 150);
            });

            window.addEventListener('yt-navigate-finish', () => {
                setTimeout(() => void _recolorSubtitles?.(), 300);
            });

            window.addEventListener('yt-page-data-updated', () => {
                setTimeout(() => void _recolorSubtitles?.(), 300);
            });

            // Clean Video Pause-on-Hover for subtitle words.
            // Pauses playback while hovering over a word in subtitles so it doesn't disappear.
            // Clicks open the full DictionaryPopup directly.
            let _hoverTimer: any = null;
            let _unhoverTimer: any = null;
            let _pausedByHover = false;
            let _popupPinned = false;

            // Click on a subtitle word pins the popup (stays until X or outside click)
            // NOTE: pointerdown is used instead of click because subtitle-colorizer's
            // global click handler (window, capture) calls stopImmediatePropagation,
            // which prevents click from reaching document listeners.
            document.addEventListener(
                'pointerdown',
                (e: PointerEvent) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest('.ln-word')) {
                        _popupPinned = true;
                    }
                },
                true
            );

            // Clear pin when popup class is removed (closed via X or outside click)
            const _popupObserver = new MutationObserver(() => {
                if (!document.body.classList.contains('asbplayer-popup-active')) {
                    _popupPinned = false;
                }
            });
            _popupObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

            const isInsidePopupOrWord = (el: Element | null): boolean => {
                if (!el) return false;
                if (el.closest?.('#metheus-popup-host') || el.closest?.('#ln-popup-root')) return true;
                if (el.closest?.('.ln-word')) return true;
                return false;
            };

            if (!_boundLnWordPointerOverCapture) {
                _boundLnWordPointerOverCapture = (event: PointerEvent) => {
                    const target = event.target as HTMLElement | null;
                    const wordEl = target?.closest('.ln-word') as HTMLElement | null;
                    if (!wordEl) {
                        return;
                    }

                    // REQUIREMENT 1: Only for video subtitles (overlay or sidebar), not generic webpage article text
                    const subtitleContainer =
                        wordEl.closest('[class*="subtitle"]') ||
                        wordEl.closest('[class*="Subtitle"]') ||
                        wordEl.closest('[data-track]') ||
                        wordEl.closest('[data-ln-subtitle-fallback]') ||
                        wordEl.closest('tr');

                    if (!subtitleContainer) {
                        return;
                    }

                    if (_unhoverTimer) {
                        clearTimeout(_unhoverTimer);
                        _unhoverTimer = null;
                    }

                    // REQUIREMENT 3: Don't lock on previous word if hovering a new word
                    if (wordEl === _lastHoveredLnWord && document.body.classList.contains('asbplayer-popup-active')) {
                        return;
                    }

                    _lastHoveredLnWord = wordEl;

                    if (_hoverTimer) {
                        clearTimeout(_hoverTimer);
                    }

                    _hoverTimer = setTimeout(() => {
                        const word = (wordEl.dataset.word || wordEl.textContent || '').trim();
                        const sentence = (
                            wordEl.dataset.sentence ||
                            subtitleContainer.textContent ||
                            wordEl.parentElement?.textContent ||
                            word
                        ).trim();

                        if (word && _controller) {
                            // Paint word as active
                            document
                                .querySelectorAll('.ln-word-active')
                                .forEach((el) => el.classList.remove('ln-word-active'));
                            wordEl.classList.add('ln-word-active');

                            const video = document.querySelector('video') as HTMLVideoElement | null;
                            if (video && !video.paused) {
                                _pausedByHover = true;
                            }
                            void _controller.handleWordClick(word, sentence, wordEl);
                        }
                    }, 0);
                };
            }

            if (!_boundLnWordPointerOutCapture) {
                _boundLnWordPointerOutCapture = (event: PointerEvent) => {
                    const relatedTarget = event.relatedTarget as HTMLElement | null;

                    if (isInsidePopupOrWord(relatedTarget)) {
                        if (_unhoverTimer) {
                            clearTimeout(_unhoverTimer);
                            _unhoverTimer = null;
                        }
                        return;
                    }

                    // Popup pinned by click — don't auto-hide on pointerout
                    if (_popupPinned) {
                        if (_unhoverTimer) {
                            clearTimeout(_unhoverTimer);
                            _unhoverTimer = null;
                        }
                        return;
                    }

                    _lastHoveredLnWord = null;
                    if (_hoverTimer) {
                        clearTimeout(_hoverTimer);
                        _hoverTimer = null;
                    }

                    // REQUIREMENT 2: Resume playback and close popup when leaving word/popup
                    if (_unhoverTimer) {
                        clearTimeout(_unhoverTimer);
                    }

                    _unhoverTimer = setTimeout(() => {
                        const activeEl = document.elementFromPoint(event.clientX, event.clientY);
                        if (isInsidePopupOrWord(activeEl)) {
                            return;
                        }

                        if (_controller) {
                            _controller.hidePopup();
                        }

                        if (_pausedByHover) {
                            const video = document.querySelector('video') as HTMLVideoElement | null;
                            if (video && video.paused) {
                                void video.play().catch(() => {});
                            }
                            _pausedByHover = false;
                        }
                        _unhoverTimer = null;
                    }, 220);
                };
            }
        }

        document.addEventListener('pointerover', _boundLnWordPointerOverCapture!, true);
        document.addEventListener('pointerout', _boundLnWordPointerOutCapture!, true);

        _initialized = true;
        console.log('[LN Integration] Initialized successfully');

        return _controller;
    } catch (error) {
        console.error('[LN Integration] Failed to initialize:', error);
        return null;
    }
}

function bindSubtitleController(subtitleController: SubtitleController, settingsProvider: SettingsProvider) {
    if (_subtitleController && _subtitleController !== subtitleController) {
        try {
            _subtitleController.subtitles = [];
            _subtitleController.forceHideSubtitles = true;
            if (typeof (_subtitleController as any).hideSubtitles === 'function') {
                (_subtitleController as any).hideSubtitles();
            }
        } catch (e) {}
    }

    _subtitleController = subtitleController;
    _subtitleController.forceHideSubtitles = false;

    const colorizer = getSubtitleColorizer(settingsProvider);
    void applyReadingsSettings(settingsProvider);

    // Kanji-only Japanese lines are Japanese for a Japanese learner (scriptLanguageOf), not Chinese.
    const detectLangFromText = (t: string): string | undefined => scriptLanguageOf(t, colorizer.getLanguage());

    const detectLangFromTrackElement = (el: HTMLElement | null): string | undefined => {
        if (!el) return undefined;
        const attrCandidates = [
            el.getAttribute('data-track-language'),
            el.getAttribute('data-language'),
            el.getAttribute('data-lang'),
            el.getAttribute('lang'),
            el.getAttribute('title'),
            el.getAttribute('aria-label'),
        ];
        for (const c of attrCandidates) {
            const code = normalizeLangCode(c);
            if (code) return code;
        }
        return undefined;
    };

    subtitleController.htmlProcessor = async (text, track) => {
        let trackLang: string | undefined;
        if (track !== undefined) {
            const el = document.querySelector(`[data-track="${track}"]`) as HTMLElement | null;
            trackLang = detectLangFromTrackElement(el);
        }

        const langOverride = trackLang || detectLangFromText(text);

        // Lecturas: la primera linea de una pista nueva pide la pista entera en lote, asi las que siguen ya estan.
        const lines = subtitleController.displayedSubtitles;
        if (colorizer.readingsMode && _readingsPrefetchedFor !== lines) {
            _readingsPrefetchedFor = lines;
            for (const line of lines) {
                if ((line.track === 0 || line.track === undefined) && line.text) {
                    // Mismo texto que dibuja el controlador (saltos de linea -> espacio): si no, la cache no
                    // coincide y la linea de dos renglones salia sin lectura y la recibia un tick despues.
                    const lineText = line.text.replace(/[\r\n]/g, ' ');
                    // Y el idioma de cada linea, como al dibujarla (no el de la primera para toda la pista).
                    const lang = trackLang || detectLangFromText(lineText) || colorizer.getLanguage();
                    colorizer.prefetchReadings(lineText, lang);
                }
            }
        }
        return colorizer.getHtmlForSubtitles(text, langOverride);
    };

    void subtitleController.cacheHtml().then(() => {
        subtitleController.refreshCurrentSubtitle = true;
        subtitleController.refresh();
    });
}

/**
 * Cleanup Metheus integration.
 *
 * `owner` is the subtitle controller of the video binding that goes away. The integration is one per page and follows
 * the last video that bound; when the site inserts the next <video> before it removes the old one, the old binding
 * unbinds last and used to take the hover/click dictionary away from the video that is playing. Without `owner`
 * (Metheus turned off in the settings) it always cleans up.
 */
export function cleanupMetheus(owner?: SubtitleController): void {
    if (owner) {
        if (_subtitleController && _subtitleController !== owner) {
            return;
        }
        _subtitleController = null;
    }

    if (_controller) {
        _controller.unbind();
        resetMetheusController();
        _controller = null;
    }

    internalEvents().removeEventListener('metheus-create-card', handleCreateCard);
    if (_boundLnWordPointerOverCapture) {
        document.removeEventListener('pointerover', _boundLnWordPointerOverCapture, true);
    }
    if (_boundLnWordPointerOutCapture) {
        document.removeEventListener('pointerout', _boundLnWordPointerOutCapture, true);
    }
    _lastHoveredLnWord = null;
    _initialized = false;

    console.log('[LN Integration] Cleaned up');
}

/**
 * Handle card creation event from popup — uses MOCHILA pattern.
 * Instead of calling an API (which doesn't exist), we buffer the card
 * locally and broadcast to the Web App to absorb it.
 */
async function handleCreateCard(event: Event): Promise<void> {
    const customEvent = event as CustomEvent;
    const {
        word,
        sentence,
        definition,
        language,
        deckId,
        noteTypeId,
        translations,
        audio,
        requestId,
        phonetic,
        phoneticLabel,
        details,
        wordTranslation,
        anchoredContextTranslation,
        definitionTranslation,
        contextTranslation,
        mediaStartMs,
        mediaEndMs,
        mediaTimestampMs,
        subtitleStartMs,
        subtitleEndMs,
        startMs: explicitStartMs,
        endMs: explicitEndMs,
    } = customEvent.detail;

    console.log('[LN Integration] Creating card via Mochila:', { word, language, deckId, hasDefinition: !!definition });

    try {
        const extractTranslation = (value: any): string => {
            if (typeof value === 'string') {
                return value;
            }

            if (Array.isArray(value) && value.length > 0) {
                const first = value[0];
                if (typeof first === 'string') {
                    return first;
                }
                if (typeof first?.translation === 'string') {
                    return first.translation;
                }
                if (typeof first?.text === 'string') {
                    return first.text;
                }
            }

            return '';
        };

        const normalizeAudioUrl = (value: any): string => {
            if (!value) {
                return '';
            }

            if (typeof value === 'string') {
                return value;
            }

            if (typeof value?.url === 'string') {
                return value.url;
            }

            if (Array.isArray(value) && typeof value[0]?.url === 'string') {
                return value[0].url;
            }

            return '';
        };

        const extractCyanWord = (text?: string | null): string | undefined => {
            if (!text) return undefined;
            const match = text.match(/\[ln]\s*([^[\]]{1,80}?)\s*\[\/ln]/i);
            return match?.[1]?.trim() || undefined;
        };

        const sourceUrl = window.location.href;
        // A "translation" equal to the word (a name left as it is) is not one: skip it for the next candidate.
        const resolvedWordTranslation = pickWordTranslation(word, [
            extractCyanWord(anchoredContextTranslation),
            extractTranslation(wordTranslation),
            extractTranslation(definitionTranslation),
            definition,
        ]);
        const resolvedDefinitionTranslation = extractTranslation(definitionTranslation);
        const resolvedContextTranslation = extractTranslation(contextTranslation);

        const isYoutubeSource = /(?:youtube\.com|youtu\.be)/i.test(sourceUrl);
        const currentVideoTime = (() => {
            const activeVideo = document.querySelector('video') as HTMLVideoElement | null;
            if (!activeVideo || Number.isNaN(activeVideo.currentTime)) {
                return undefined;
            }

            return Math.max(0, Math.floor(activeVideo.currentTime));
        })();
        // YouTube keeps the clip as a link with times: those of the subtitle line when it is found.
        const youtubeLine =
            isYoutubeSource && currentVideoTime !== undefined
                ? findMiningLine(
                      _subtitleController?.displayedSubtitles,
                      sentence || word,
                      typeof mediaTimestampMs === 'number' && Number.isFinite(mediaTimestampMs)
                          ? mediaTimestampMs
                          : currentVideoTime * 1000
                  )
                : undefined;
        const clipStartSeconds = youtubeLine ? Math.floor(youtubeLine.start / 1000) : currentVideoTime;
        const inferredClipEnd = youtubeLine
            ? Math.min(
                  Math.max(Math.ceil(youtubeLine.end / 1000), (clipStartSeconds ?? 0) + 1),
                  (clipStartSeconds ?? 0) + Math.floor(MINING_CLIP_MAX_MS / 1000)
              )
            : currentVideoTime !== undefined
              ? currentVideoTime + 6
              : undefined;
        // Name the mining history shows (the same one the shortcuts report), not the link.
        const sourceName = videoSourceName(_subtitleController?.subtitleFileNames?.[0], document.title);

        let sourceUrlWithTime = sourceUrl;
        if (isYoutubeSource && currentVideoTime !== undefined) {
            try {
                const parsed = new URL(sourceUrlWithTime);
                parsed.searchParams.set('t', `${clipStartSeconds}s`);
                if (inferredClipEnd !== undefined) {
                    parsed.searchParams.set('end', `${inferredClipEnd}`);
                }
                sourceUrlWithTime = parsed.toString();
            } catch {
                // Keep original URL if parsing fails
            }
        }

        if (!isYoutubeSource) {
            const activeVideo = document.querySelector('video') as HTMLVideoElement | null;
            if (activeVideo) {
                const miningSrc = activeVideo.currentSrc || activeVideo.src || sourceUrl;
                const miningSentence = sentence || word;
                const tokenCount = miningSentence
                    .split(/\s+/)
                    .map((value: string) => value.trim())
                    .filter((value: string) => value.length > 0).length;
                const dynamicCaptureMs = Math.min(10000, Math.max(5000, tokenCount * 520 + 1800));
                const currentMs = Number.isFinite(activeVideo.currentTime)
                    ? Math.max(0, Math.floor(activeVideo.currentTime * 1000))
                    : Date.now();

                const pickFinite = (...values: any[]): number | undefined => {
                    for (const value of values) {
                        const numeric = Number(value);
                        if (Number.isFinite(numeric)) {
                            return numeric;
                        }
                    }

                    return undefined;
                };

                const inferredTimestamp =
                    pickFinite(
                        mediaTimestampMs,
                        customEvent.detail?.mediaTimestamp,
                        customEvent.detail?.timestamp,
                        currentMs
                    ) || currentMs;

                // The popup sends only the position: the clip takes the times of the subtitle line it came from.
                const subtitleLine = findMiningLine(
                    _subtitleController?.displayedSubtitles,
                    miningSentence,
                    inferredTimestamp
                );

                const explicitStart = pickFinite(
                    mediaStartMs,
                    subtitleStartMs,
                    explicitStartMs,
                    customEvent.detail?.start,
                    customEvent.detail?.originalStart,
                    subtitleLine?.start
                );
                const explicitEnd = pickFinite(
                    mediaEndMs,
                    subtitleEndMs,
                    explicitEndMs,
                    customEvent.detail?.end,
                    customEvent.detail?.originalEnd,
                    subtitleLine?.end
                );
                const explicitTiming =
                    explicitStart !== undefined && explicitEnd !== undefined && explicitEnd > explicitStart + 120;

                const startMs = explicitTiming
                    ? Math.max(0, Math.floor(explicitStart!))
                    : Math.max(0, Math.floor(inferredTimestamp - 4000));

                const durationMs = Number.isFinite(activeVideo.duration)
                    ? Math.max(0, Math.floor(activeVideo.duration * 1000))
                    : undefined;

                // The capture is left running for at most 12 s (restoreDelayMs): a longer clip ends in dead audio.
                const rawEndMs = explicitTiming
                    ? capMiningClipEndMs(startMs, Math.floor(explicitEnd!))
                    : Math.max(Math.floor(inferredTimestamp + 2200), Math.floor(startMs + dynamicCaptureMs));
                const endMs = durationMs !== undefined ? Math.min(rawEndMs, durationMs) : rawEndMs;
                const isNetflixSource = /(?:^|\.)netflix\.com$/i.test(window.location.hostname);

                const dispatchNetflixPlayerEvent = (eventName: string, detail?: number) => {
                    const event =
                        detail === undefined ? new CustomEvent(eventName) : new CustomEvent(eventName, { detail });
                    document.dispatchEvent(event);
                };

                const seekVideoToMs = async (targetMs: number): Promise<void> => {
                    const boundedMs = durationMs !== undefined ? Math.min(targetMs, durationMs) : targetMs;
                    const boundedSeconds = Math.max(0, boundedMs / 1000);

                    if (isNetflixSource) {
                        dispatchNetflixPlayerEvent('asbplayer-netflix-seek', Math.floor(boundedSeconds * 1000));
                        await new Promise((resolve) => setTimeout(resolve, 140));
                        return;
                    }

                    if (!Number.isFinite(activeVideo.currentTime)) {
                        activeVideo.currentTime = boundedSeconds;
                        return;
                    }

                    if (Math.abs(activeVideo.currentTime - boundedSeconds) < 0.035) {
                        return;
                    }

                    await new Promise<void>((resolve) => {
                        let settled = false;
                        const done = () => {
                            if (settled) {
                                return;
                            }

                            settled = true;
                            activeVideo.removeEventListener('seeked', onSeeked);
                            clearTimeout(fallbackTimeout);
                            resolve();
                        };

                        const onSeeked = () => done();
                        const fallbackTimeout = window.setTimeout(done, 900);

                        activeVideo.addEventListener('seeked', onSeeked, { once: true });
                        try {
                            activeVideo.currentTime = boundedSeconds;
                        } catch {
                            done();
                        }
                    });
                };

                let clipUrl = sourceUrl;
                try {
                    const parsed = new URL(sourceUrl);
                    parsed.hash = `t=${Math.floor(startMs / 1000)},${Math.floor(endMs / 1000)}`;
                    clipUrl = parsed.toString();
                } catch {
                    // Keep original URL
                }

                const rect = activeVideo.getBoundingClientRect();
                const targetAspect = 16 / 9;
                let captureWidth = rect.width;
                let captureHeight = captureWidth / targetAspect;

                if (captureHeight > rect.height) {
                    captureHeight = rect.height;
                    captureWidth = captureHeight * targetAspect;
                }

                const captureRect = {
                    left: rect.left + (rect.width - captureWidth) / 2,
                    top: rect.top + (rect.height - captureHeight) / 2,
                    width: captureWidth,
                    height: captureHeight,
                };

                const extractFrameDataUrl = (): string | undefined => {
                    try {
                        const vw = activeVideo.videoWidth || 0;
                        const vh = activeVideo.videoHeight || 0;
                        if (vw <= 0 || vh <= 0) {
                            return undefined;
                        }

                        let sw = vw;
                        let sh = sw / targetAspect;
                        if (sh > vh) {
                            sh = vh;
                            sw = sh * targetAspect;
                        }
                        const sx = (vw - sw) / 2;
                        const sy = (vh - sh) / 2;

                        const canvas = document.createElement('canvas');
                        canvas.width = 1280;
                        canvas.height = 720;
                        const ctx = canvas.getContext('2d');
                        if (!ctx) {
                            return undefined;
                        }

                        ctx.drawImage(activeVideo, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

                        try {
                            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                            let maxChannel = 0;
                            for (let i = 0; i < imageData.length; i += 4000) {
                                const r = imageData[i];
                                const g = imageData[i + 1];
                                const b = imageData[i + 2];
                                maxChannel = Math.max(maxChannel, r, g, b);
                            }

                            if (maxChannel < 10) {
                                console.warn(
                                    '[LN Integration] Frame capture appears black; falling back to screenshot capture'
                                );
                                return undefined;
                            }
                        } catch {
                            // Ignore analysis errors and continue with data URL generation
                        }

                        return canvas.toDataURL('image/jpeg', 0.9);
                    } catch {
                        return undefined;
                    }
                };

                const directFrameDataUrl = extractFrameDataUrl();

                const wasPaused = activeVideo.paused;
                const captureCleanup = await hideForVideoCapture(activeVideo);

                await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
                await new Promise((resolve) => setTimeout(resolve, 120));

                try {
                    await seekVideoToMs(startMs);

                    if (wasPaused) {
                        try {
                            if (isNetflixSource) {
                                dispatchNetflixPlayerEvent('asbplayer-netflix-play');
                            } else {
                                await activeVideo.play();
                            }
                        } catch {
                            // Keep going even if autoplay fails
                        }
                    }
                    await captureCleanup.rehide();

                    await browser.runtime.sendMessage({
                        sender: 'asbplayer-video',
                        message: {
                            command: 'record-media-and-forward-subtitle',
                            subtitle: {
                                text: sentence || word,
                                start: startMs,
                                end: endMs,
                                originalStart: startMs,
                                originalEnd: endMs,
                                track: 0,
                            },
                            surroundingSubtitles: [
                                {
                                    text: miningSentence,
                                    start: startMs,
                                    end: endMs,
                                    originalStart: startMs,
                                    originalEnd: endMs,
                                    track: 0,
                                },
                            ],
                            record: true,
                            screenshot: !directFrameDataUrl,
                            url: clipUrl,
                            mediaTimestamp: startMs,
                            subtitleFileName: sourceName,
                            postMineAction: PostMineAction.exportCard,
                            audioPaddingStart: 0,
                            audioPaddingEnd: 0,
                            imageDelay: 150,
                            playbackRate: activeVideo.playbackRate || 1,
                            text: sentence || '',
                            definition: definition || '',
                            word,
                            customFieldValues: {
                                Translation: resolvedWordTranslation,
                                'Definition Translation': resolvedDefinitionTranslation,
                                'Context Translation': resolvedContextTranslation,
                                Phonetic: phonetic || '',
                                Details: typeof details === 'string' ? details : '',
                                'Image URL': directFrameDataUrl || '',
                                __ln_requestId: requestId || '',
                            },
                            maxWidth: 1280,
                            maxHeight: 720,
                            rect: captureRect,
                        },
                        src: miningSrc,
                    });

                    const restoreDelayMs = Math.min(12000, Math.max(1400, endMs - startMs + 500));
                    await new Promise((resolve) => setTimeout(resolve, restoreDelayMs));
                } finally {
                    captureCleanup.restore();
                    if (wasPaused) {
                        if (isNetflixSource) {
                            dispatchNetflixPlayerEvent('asbplayer-netflix-pause');
                        } else {
                            void activeVideo.pause();
                        }
                    }
                }

                console.log('[LN Integration] Card media capture requested via legacy pipeline', {
                    word,
                    requestId,
                    startMs,
                    endMs,
                    dynamicCaptureMs,
                    tokenCount,
                    usedDirectFrame: !!directFrameDataUrl,
                    restoreDelayMs: Math.min(12000, Math.max(1400, endMs - startMs + 500)),
                });
                return;
            }
        }

        // Build card fields
        const cardFields: Record<string, any> = {
            front: word,
            back: definition,
            source: sourceUrlWithTime,
            word,
            sentence,
            definition,
            url: sourceUrlWithTime,
            wordTranslation: resolvedWordTranslation,
            definitionTranslation: resolvedDefinitionTranslation,
            contextTranslation: resolvedContextTranslation,
            phonetic: phonetic || '',
            phoneticLabel: typeof phoneticLabel === 'string' ? phoneticLabel : '',
            details: typeof details === 'string' ? details : '',
            frontAudioUrl: normalizeAudioUrl(audio),
        };
        if (isYoutubeSource) {
            cardFields.videoUrl = sourceUrlWithTime;
            if (clipStartSeconds !== undefined) {
                cardFields.videoStart = clipStartSeconds;
            }
            if (inferredClipEnd !== undefined) {
                cardFields.videoEnd = inferredClipEnd;
            }
        }
        if (translations) cardFields.translations = translations;
        if (audio) cardFields.audio = audio;
        if (language) cardFields.language = language;

        const response = await browser.runtime.sendMessage({
            type: 'METHEUS_CREATE_CARD',
            payload: {
                fields: cardFields,
                deckId,
                noteTypeId,
                language,
                requestId,
                // For the mining history: where in the video, and which video.
                mediaTimestampMs: popupMediaPositionMs(customEvent.detail, currentVideoTime),
                sourceName,
            },
        });

        if (!response?.success) {
            throw new Error(response?.error || 'Failed to create card via background');
        }

        console.log('[LN Integration] Card sent via background bridge', {
            deckId: response?.card?.deckId,
            noteTypeId: response?.card?.noteTypeId,
            word,
            requestId: response?.requestId || requestId,
        });
    } catch (error) {
        console.error('[LN Integration] Error creating card via Mochila:', error);
    }
}
