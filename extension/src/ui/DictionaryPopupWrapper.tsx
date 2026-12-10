import React, { useMemo } from 'react';
import {
    MAX_CONTEXT_SENSES,
    readContextSense,
    senseOption,
    type ContextSense,
    type ContextSenseAnswer,
} from '../services/context-sense';
import { rankSensesByCues } from '../services/sense-cues';
import { createRoot, Root } from 'react-dom/client';
import { SettingsProvider } from '@metheus/common/settings';
import { getMetheusDictionaryService, SUPPORTED_LANGUAGES } from '../services/metheus-dictionary';
import { getMetheusSyncService } from '../services/metheus-sync';
import { currentPageWordSource } from '../services/page-word-source';
import { getOnlineDictionaryService } from '../services/online-dictionary';
import { normalizeAndMergeEntries, tokenizeText } from './dictionary-adapter';
import { DictionaryPopup } from './components/DictionaryPopup';
import { isEchoOfWord, pickWordTranslation } from '../services/word-translation';
import { useDictionaryAvailability } from './components/dictionary/use-dictionary-availability';
import { UnifiedEntry } from './types';
import { getSubtitleColorizer } from '../services/subtitle-colorizer';
// Note: Dictionary popup must use the *same* SettingsProvider instance passed in props,
// otherwise it can read from a different storage namespace and never reflect theme updates.
import { analyzeLexicalUnit } from '../services/lexical-analysis';
import { resolveSenseRanking } from '../services/sense-ranking';
import type { HoverSenseCandidate } from '../services/language-intelligence';
import { internalEvents } from '../services/internal-events';
import { _settingsSnapshots, readPopupSettings } from './popup-settings-cache';
import { PRIME } from '@metheus/common/theme/prime';

const METHEUS_STANDARD_NOTE_TYPE = 'STANDARD' as const;
// Module-level cache so callbacks read target language from RAM, not storage I/O.
let _cachedTargetLanguage = 'en';
let _cachedTargetDeckId = '';
const sanitizeText = (value?: string | null) =>
    (value || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

const uniqueNonEmpty = (items: Array<string | null | undefined>) =>
    Array.from(new Set(items.map((item) => sanitizeText(item)).filter(Boolean)));

const extractBestDefinitionIndex = (senseKey?: string | null): number | null => {
    const match = (senseKey || '').match(/^def:(\d+):/);
    if (!match) {
        return null;
    }
    const index = Number.parseInt(match[1], 10);
    return Number.isFinite(index) ? index : null;
};

interface DictionaryPopupWrapperProps {
    word: string;
    sentence: string;
    /** Detected language of the active subtitle track (not the user's target language) */
    subtitleLanguage?: string;
    longestMatch?: string;
    isOpen?: boolean;
    position: {
        x: number;
        y: number;
        anchorRect?: {
            top: number;
            bottom: number;
            left: number;
            right: number;
            width: number;
            height: number;
        };
        surfaceKind?: 'video' | 'text';
    };
    onClose: () => void;
    settingsProvider: SettingsProvider;
    rootElement?: HTMLElement;
}

const DictionaryPopupWrapper: React.FC<DictionaryPopupWrapperProps> = ({
    word,
    sentence,
    subtitleLanguage,
    longestMatch,

    position,
    isOpen = true,
    onClose,
    settingsProvider,
    rootElement,
}) => {
    // IMPORTANT: use the SettingsProvider instance we receive via props (single source of truth)
    const [settings, setSettings] = React.useState<any>(() => _settingsSnapshots.get(settingsProvider));

    // Track whether the initial definition lookup has already completed.
    // When updateLongestMatch fires (late arrival), handleGetDefinition runs again
    // with longestMatch included, but DictionaryPopup won't reset entry/loading
    // thanks to its prevLookupWordRef guard.

    const refreshSettingsCache = React.useCallback(
        (s: Record<string, any>) => {
            _settingsSnapshots.set(settingsProvider, s);
            _cachedTargetLanguage = s.metheusTargetLanguage || 'en';
            _cachedTargetDeckId = s.metheusTargetDeckId || '';
        },
        [settingsProvider]
    );

    React.useEffect(() => {
        let alive = true;
        // Also on every open: the root stays mounted between popups, so a failed first read is retried by the next
        // click instead of leaving the popup blank for good (a snapshot makes this a RAM read).
        readPopupSettings(settingsProvider).then(
            (s) => {
                if (alive) {
                    setSettings(s);
                    refreshSettingsCache(s);
                }
            },
            (e) => console.warn('[DictionaryPopup] Could not read settings; retrying on the next open', e)
        );
        return () => {
            alive = false;
        };
    }, [settingsProvider, refreshSettingsCache, isOpen]);

    React.useEffect(() => {
        // Use the same message shape used across the extension: { sender, message: { command: ... } }
        const listener = (request: any) => {
            const command = request?.message?.command ?? request?.command;
            if (command === 'settings-updated') {
                readPopupSettings(settingsProvider, true).then(
                    (s) => {
                        setSettings(s);
                        refreshSettingsCache(s);
                    },
                    (e) => console.warn('[DictionaryPopup] Could not refresh settings', e)
                );
            }
        };
        browser.runtime.onMessage.addListener(listener);
        return () => {
            browser.runtime.onMessage.removeListener(listener);
        };
    }, [settingsProvider]);

    // CRITICAL FIX: Also listen to storage changes directly (more reliable in Shadow DOM)
    React.useEffect(() => {
        const handleStorageChange = (changes: any, areaName: string) => {
            // Check if themeType changed
            const themeChanged = Object.keys(changes).some((key) => key.includes('themeType'));
            if (themeChanged) {
                console.log('[DictionaryPopup] Theme changed via storage, refreshing settings...');
                readPopupSettings(settingsProvider, true).then(
                    (s) => {
                        setSettings(s);
                        refreshSettingsCache(s);
                    },
                    (e) => console.warn('[DictionaryPopup] Could not refresh settings', e)
                );
            }
        };

        if (browser?.storage?.onChanged) {
            browser.storage.onChanged.addListener(handleStorageChange);
        }
        return () => {
            if (browser?.storage?.onChanged) {
                browser.storage.onChanged.removeListener(handleStorageChange);
            }
        };
    }, [settingsProvider]);

    const dictionaryService = getMetheusDictionaryService(settingsProvider);
    const syncService = getMetheusSyncService(settingsProvider);

    const rankDefinitionsByContext = (entry: UnifiedEntry, ctx: string): UnifiedEntry => {
        if (!entry.definitions || entry.definitions.length <= 1 || !ctx) {
            return entry;
        }

        const contextTokens = tokenizeText(ctx, entry.language || 'en')
            .filter((t) => t.isWord)
            .map((t) => t.text.toLowerCase())
            .filter(Boolean);

        if (contextTokens.length === 0) {
            return entry;
        }

        const ranked = rankSensesByCues(entry.definitions, contextTokens).map((def, i) => ({ ...def, index: i + 1 }));

        return {
            ...entry,
            definitions: ranked,
        };
    };

    const buildSenseCandidates = React.useCallback(
        (
            entry: UnifiedEntry,
            lexical: ReturnType<typeof analyzeLexicalUnit>,
            matchedVariant: string | null
        ): HoverSenseCandidate[] => {
            const wordTranslations = uniqueNonEmpty(entry.translations || []);
            return (entry.definitions || []).flatMap((definition, definitionIndex) => {
                const meaning = sanitizeText(definition.meaning);
                const examples = uniqueNonEmpty((definition.examples || []).map((example) => example.sentence)).slice(
                    0,
                    3
                );
                const translations = wordTranslations.length > 0 ? wordTranslations : [meaning];
                return translations.slice(0, 4).map((translation, translationIndex) => ({
                    senseKey: `def:${definitionIndex}:${translationIndex}`,
                    translation,
                    meaning,
                    shortDefinition: meaning,
                    translations: [translation],
                    examples,
                    source: 'local-translation' as const,
                    lemma: lexical.lemma,
                    matchedVariant,
                    pos: null,
                }));
            });
        },
        []
    );

    const applySenseResolution = React.useCallback(
        (
            entry: UnifiedEntry,
            lexical: ReturnType<typeof analyzeLexicalUnit>,
            matchedVariant: string | null,
            sourceLanguage: string
        ): UnifiedEntry => {
            const candidates = buildSenseCandidates(entry, lexical, matchedVariant);
            const resolution = resolveSenseRanking({
                candidates,
                sourceLanguage,
                translatedContext: sentence,
                preferredPos: null,
                localTranslationSet: entry.translations || [],
                usedLemma: Boolean(lexical.lemma && matchedVariant === lexical.lemma),
            });

            if (!resolution) {
                return entry;
            }

            const bestDefinitionIndex = extractBestDefinitionIndex(resolution.bestCandidate.senseKey);
            const reorderedDefinitions =
                bestDefinitionIndex === null
                    ? entry.definitions
                    : [
                          entry.definitions[bestDefinitionIndex],
                          ...entry.definitions.filter((_, index) => index !== bestDefinitionIndex),
                      ].map((definition, index) => ({
                          ...definition,
                          index: index + 1,
                      }));

            const reorderedTranslations = uniqueNonEmpty([
                resolution.bestCandidate.translation,
                ...(entry.translations || []),
                ...resolution.orderedCandidates.map((candidate) => candidate.translation),
            ]);

            return {
                ...entry,
                definitions: reorderedDefinitions,
                translations: reorderedTranslations.length > 0 ? reorderedTranslations : entry.translations,
            };
        },
        [buildSenseCandidates, sentence]
    );

    const lookupEntry = React.useCallback(
        async (text: string, langOrder: string[]): Promise<UnifiedEntry | null> => {
            const results = await Promise.all(
                langOrder.map(async (lang) => {
                    try {
                        const r = await dictionaryService.lookup(text, lang, undefined, { skipBlockingOnline: true });
                        return r.allEntries && r.allEntries.length > 0
                            ? r.allEntries
                            : r.found && r.entry
                              ? [r.entry]
                              : [];
                    } catch (e) {
                        console.error(`[PopupWrapper] Error looking up '${text}' in '${lang}':`, e);
                        return [];
                    }
                })
            );
            const collected = results.flat();
            if (collected.length > 0) {
                return normalizeAndMergeEntries(collected as any);
            }
            return null;
        },
        [dictionaryService]
    );

    const lookupEntryByVariants = React.useCallback(
        async (
            text: string,
            langOrder: string[],
            sourceLanguage: string
        ): Promise<{
            entry: UnifiedEntry | null;
            lexical: ReturnType<typeof analyzeLexicalUnit>;
            matchedVariant: string | null;
        }> => {
            const lexical = analyzeLexicalUnit({
                text,
                language: sourceLanguage,
                contextText: sentence,
            });

            // Dictionary keys are case-insensitive ("Run", "run" and "RUN" are the same key), and local
            // lookups are cheap, so every distinct variant is asked at once instead of one round trip each.
            const variants = Array.from(
                new Map(
                    (lexical.lookupVariants.length > 0 ? lexical.lookupVariants : [text]).map((variant) => [
                        variant.trim().toLowerCase(),
                        variant,
                    ])
                ).values()
            );
            const found = await Promise.all(
                variants.map(async (variant) => ({ variant, entry: await lookupEntry(variant, langOrder) }))
            );
            const hit = found.find((item) => item.entry);
            if (hit?.entry) {
                return {
                    entry: hit.entry,
                    lexical,
                    matchedVariant: hit.variant,
                };
            }

            return {
                entry: null,
                lexical,
                matchedVariant: null,
            };
        },
        [lookupEntry, sentence]
    );

    const handleGetDefinition = React.useCallback(
        async (w: string): Promise<UnifiedEntry | null> => {
            if (!isOpen) return null; // Avoid work during preload/hidden state

            const targetLang = _cachedTargetLanguage;
            const sourceLanguage = subtitleLanguage || targetLang || 'en';

            // Search the active subtitle language first because that is the language of
            // the clicked token. Keep the target language as a compatibility fallback.
            const languageOrder = Array.from(new Set([subtitleLanguage, targetLang].filter(Boolean))) as string[];

            // 1. Lookup Longest Match (if exists).
            let longestEntry: UnifiedEntry | null = null;
            let longestLexical: ReturnType<typeof analyzeLexicalUnit> | null = null;
            let longestMatchedVariant: string | null = null;
            const longestLookupPromise =
                longestMatch && longestMatch.length > w.length
                    ? lookupEntryByVariants(
                          longestMatch.trim().replace(/[.,!?;:()]/g, ''),
                          languageOrder,
                          sourceLanguage
                      )
                    : Promise.resolve(null);

            // Run phrase and clicked-word lookups concurrently. Phrase data is enrichment;
            // it must never make the base word wait behind another lookup waterfall.
            const [longestLookup, mainLookup] = await Promise.all([
                longestLookupPromise,
                lookupEntryByVariants(w, languageOrder, sourceLanguage),
            ]);

            if (longestLookup) {
                longestEntry = longestLookup.entry;
                longestLexical = longestLookup.lexical;
                longestMatchedVariant = longestLookup.matchedVariant;
            }

            // 2. Lookup Clicked Word
            const mainEntry = mainLookup.entry;

            // 3. Merge Strategies
            if (mainEntry) {
                // Context ranking first
                let result = rankDefinitionsByContext(mainEntry, sentence);
                result = applySenseResolution(result, mainLookup.lexical, mainLookup.matchedVariant, sourceLanguage);

                // If we found a longest match, prepend its definitions!
                if (longestEntry && longestEntry.definitions.length > 0) {
                    const rankedLongest = longestLexical
                        ? applySenseResolution(
                              rankDefinitionsByContext(longestEntry, sentence),
                              longestLexical,
                              longestMatchedVariant,
                              sourceLanguage
                          )
                        : rankDefinitionsByContext(longestEntry, sentence);
                    // We might want to mark them visually as "Phrase Match" in the future
                    result.definitions = [...rankedLongest.definitions, ...result.definitions];
                    // Also merge badges if useful
                    if (rankedLongest.badges) {
                        result.badges = [...rankedLongest.badges, ...result.badges];
                    }
                }
                return result;
            } else if (longestEntry) {
                // Fallback: Clicked word not found, but phrase was? Show phrase.
                const rankedLongest = longestLexical
                    ? applySenseResolution(
                          rankDefinitionsByContext(longestEntry, sentence),
                          longestLexical,
                          longestMatchedVariant,
                          sourceLanguage
                      )
                    : rankDefinitionsByContext(longestEntry, sentence);
                return rankedLongest;
            }

            return null;
        },
        [
            applySenseResolution,
            isOpen,
            lookupEntryByVariants,
            longestMatch,
            sentence,
            settingsProvider,
            subtitleLanguage,
        ]
    );

    /** Sense in context: the background asks the web (Gemini Decision 1). See services/context-sense.ts. */
    const handlePickContextSense = React.useCallback(
        async (entry: UnifiedEntry, nativeCode: string): Promise<ContextSense | null> => {
            const defs = (entry.definitions || []).filter((d) => d.meaning).slice(0, MAX_CONTEXT_SENSES);
            if (defs.length < 1 || !sentence) return null;
            const response = (await browser.runtime.sendMessage({
                sender: 'metheus-client',
                message: {
                    command: 'dictionary-context-sense',
                    messageId: `sense-${Date.now()}`,
                    lang: entry.language || subtitleLanguage || 'en',
                    word: entry.word || word,
                    line: sentence,
                    senses: defs.map((d) => senseOption(d, nativeCode)),
                },
            })) as { answer?: ContextSenseAnswer } | undefined;
            return readContextSense(response?.answer, defs);
        },
        [sentence, subtitleLanguage, word]
    );

    /**
     * Online enrichment: fetch additional definitions/examples/audio from external APIs.
     * Called after local results are shown.
     * STREAMING MODE: Fires separate parallel requests per provider.
     * Each provider's results are merged into the popup as they arrive via onBatch callback.
     */
    const handleOnlineEnrich = React.useCallback(
        async (w: string, language: string, onBatch: (entry: UnifiedEntry) => void): Promise<void> => {
            // Only providers that support the language are asked (each one is a message round trip),
            // all in parallel; every batch is delivered as soon as it arrives.
            const PROVIDER_NAMES = getOnlineDictionaryService().getCompatibleProviderNames(language);

            const promises = PROVIDER_NAMES.map(async (providerName) => {
                try {
                    const response = await browser.runtime.sendMessage({
                        sender: 'metheus-client',
                        message: {
                            command: 'dictionary-online-enrich',
                            messageId: `enrich-${providerName}-${Date.now()}`,
                            word: w,
                            language,
                            provider: providerName,
                        },
                    });

                    const result = response as { entries?: any[]; fromCache?: boolean; sources?: string[] } | undefined;
                    if (!result?.entries || result.entries.length === 0) return;

                    // Normalize through the adapter pipeline and deliver to popup
                    const unified = normalizeAndMergeEntries(result.entries);
                    if (unified) {
                        onBatch(unified);
                    }
                } catch (e) {
                    // Individual provider failure is fine — others keep running
                    console.warn(`[PopupWrapper] Online enrichment (${providerName}) failed:`, e);
                }
            });

            await Promise.allSettled(promises);
        },
        []
    );

    const handleMarkKnown = React.useCallback(
        async (w: string, status: number) => {
            const lang = _cachedTargetLanguage;

            // Update status in sync service. Where it came from goes along (kept only when this mines the word).
            await syncService.updateWordStatus(w, lang, status as any, undefined, currentPageWordSource(sentence));

            // Immediately update subtitle styling on the page
            internalEvents().dispatchEvent(
                new CustomEvent('metheus-word-status-updated', {
                    detail: {
                        word: w,
                        status,
                        language: lang,
                    },
                })
            );

            // Notify other extension parts (Side Panel) via runtime message
            try {
                // Small delay to ensure storage write propagates to other views
                await new Promise((r) => setTimeout(r, 200));
                await browser.runtime.sendMessage({
                    sender: 'metheus-popup',
                    message: {
                        command: 'metheus-word-status-updated',
                        word: w,
                        status,
                        language: lang,
                    },
                });
            } catch (e) {
                console.error('Failed to broadcast status update via runtime:', e);
            }
        },
        [settingsProvider, syncService, sentence]
    );

    const handleCreateCard = React.useCallback(
        async (
            entry: UnifiedEntry,
            context: string,
            definition: string,
            metadata?: {
                /** The word as the card shows it (keeps the capitals of a name); the known-word key stays lowercase. */
                front?: string;
                contextTranslation?: string;
                anchoredContextTranslation?: string;
                definitionTranslation?: string;
                wordTranslation?: string;
                phonetic?: string;
                phoneticLabel?: string;
                details?: string;
            }
        ) => {
            const lang = _cachedTargetLanguage;
            const deckId = _cachedTargetDeckId;
            const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const activeVideoForMediaCapture = document.querySelector('video') as HTMLVideoElement | null;
            const mediaCaptureLikely =
                !!activeVideoForMediaCapture &&
                Number.isFinite(activeVideoForMediaCapture.currentTime) &&
                activeVideoForMediaCapture.readyState >= 2;
            const ackTimeoutMs = mediaCaptureLikely ? 22000 : 12000;

            const popupHideSelectors = ['#metheus-popup-host'];

            const hiddenPopupElements = popupHideSelectors
                .flatMap((selector) => Array.from(document.querySelectorAll<HTMLElement>(selector)))
                .map((el) => ({
                    el,
                    visibility: el.style.visibility,
                    opacity: el.style.opacity,
                    pointerEvents: el.style.pointerEvents,
                    display: el.style.display,
                }));

            for (const item of hiddenPopupElements) {
                item.el.style.visibility = 'hidden';
                item.el.style.opacity = '0';
                item.el.style.pointerEvents = 'none';
                item.el.style.display = 'none';
            }

            await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
            await new Promise((resolve) => setTimeout(resolve, 220));

            try {
                // The card shows the word as the sentence writes it ("Stanford"); the known-word key stays lowercase.
                const cardWord = metadata?.front || entry.word;
                // A translation equal to the word is not one. The web falls back to `translations` when it has no
                // word translation, so the echo must not travel there either.
                const realTranslations = (entry.translations || []).filter((item) => !isEchoOfWord(item, cardWord));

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

                const extractCyanWord = (text?: string | null): string | undefined => {
                    if (!text) return undefined;
                    const match = text.match(/\[ln]\s*([^[\]]{1,80}?)\s*\[\/ln]/i);
                    return match?.[1]?.trim() || undefined;
                };

                const resolvedWordTranslation = pickWordTranslation(cardWord, [
                    extractCyanWord(metadata?.anchoredContextTranslation),
                    metadata?.wordTranslation,
                    extractTranslation(metadata?.definitionTranslation),
                    definition,
                ]);

                const cardId = await new Promise<string | undefined>((resolve) => {
                    let listener: (request: any) => void;
                    const timeout = window.setTimeout(() => {
                        browser.runtime.onMessage.removeListener(listener);
                        resolve(undefined);
                    }, ackTimeoutMs);

                    listener = (request: any) => {
                        const command = request?.message?.command ?? request?.command;
                        if (command !== 'metheus-card-created-ack') {
                            return;
                        }

                        if (request?.message?.requestId !== requestId) {
                            return;
                        }

                        window.clearTimeout(timeout);
                        browser.runtime.onMessage.removeListener(listener);
                        resolve(request?.message?.cardId);
                    };

                    browser.runtime.onMessage.addListener(listener);

                    internalEvents().dispatchEvent(
                        new CustomEvent('metheus-create-card', {
                            detail: {
                                word: cardWord,
                                sentence: context,
                                definition: definition,
                                language: lang,
                                deckId: deckId,
                                noteTypeId: METHEUS_STANDARD_NOTE_TYPE,
                                translations: realTranslations,
                                wordTranslation: resolvedWordTranslation,
                                anchoredContextTranslation: metadata?.anchoredContextTranslation,
                                definitionTranslation: metadata?.definitionTranslation,
                                contextTranslation: metadata?.contextTranslation,
                                phonetic: metadata?.phonetic || entry.phonetic,
                                phoneticLabel: metadata?.phoneticLabel || entry.phoneticLabel,
                                details: metadata?.details,
                                audio: entry.audio,
                                mediaTimestampMs:
                                    activeVideoForMediaCapture &&
                                    Number.isFinite(activeVideoForMediaCapture.currentTime)
                                        ? Math.max(0, Math.floor(activeVideoForMediaCapture.currentTime * 1000))
                                        : undefined,
                                requestId,
                            },
                        })
                    );
                });

                if (cardId) {
                    return { requestId, cardId };
                }

                const sourceUrl = window.location.href;
                const isYoutubeSource = /(?:youtube\.com|youtu\.be)/i.test(sourceUrl);
                const activeVideo = activeVideoForMediaCapture;

                const hideForCaptureSelectors = ['#ln-smart-hub-pill-iframe'];

                const temporarilyHidden = hideForCaptureSelectors
                    .flatMap((selector) => Array.from(document.querySelectorAll<HTMLElement>(selector)))
                    .map((el) => ({
                        el,
                        visibility: el.style.visibility,
                        opacity: el.style.opacity,
                        pointerEvents: el.style.pointerEvents,
                        display: el.style.display,
                    }));

                for (const item of temporarilyHidden) {
                    item.el.style.visibility = 'hidden';
                    item.el.style.opacity = '0';
                    item.el.style.pointerEvents = 'none';
                    item.el.style.display = 'none';
                }

                await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

                let screenshotUrl = '';
                try {
                    const dataUrl = await browser.runtime.sendMessage({
                        sender: 'asbplayer-foreground',
                        message: { command: 'capture-visible-tab' },
                    });
                    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
                        screenshotUrl = dataUrl;
                    }
                } catch (captureError) {
                    console.warn('[DictionaryPopup] Fallback screenshot capture failed', captureError);
                } finally {
                    for (const item of temporarilyHidden) {
                        item.el.style.visibility = item.visibility;
                        item.el.style.opacity = item.opacity;
                        item.el.style.pointerEvents = item.pointerEvents;
                        item.el.style.display = item.display;
                    }
                }

                const cardFields: Record<string, any> = {
                    front: cardWord,
                    back: definition,
                    source: sourceUrl,
                    word: cardWord,
                    sentence: context,
                    definition,
                    url: sourceUrl,
                    wordTranslation: resolvedWordTranslation,
                    definitionTranslation: extractTranslation(metadata?.definitionTranslation),
                    contextTranslation: extractTranslation(metadata?.contextTranslation),
                    phonetic: metadata?.phonetic || entry.phonetic || '',
                    phoneticLabel: metadata?.phoneticLabel || entry.phoneticLabel || '',
                    details: typeof metadata?.details === 'string' ? metadata.details : '',
                    frontAudioUrl: typeof entry.audio === 'string' ? entry.audio : '',
                };

                if (screenshotUrl) {
                    cardFields.imageUrl = screenshotUrl;
                }

                if (isYoutubeSource) {
                    cardFields.videoUrl = sourceUrl;
                } else if (activeVideo) {
                    cardFields.videoUrl = sourceUrl;
                }

                const response = await browser.runtime.sendMessage({
                    type: 'METHEUS_CREATE_CARD',
                    payload: {
                        fields: cardFields,
                        deckId: deckId,
                        noteTypeId: METHEUS_STANDARD_NOTE_TYPE,
                        language: lang,
                        requestId,
                    },
                });

                if (!response?.success) {
                    throw new Error(response?.error || 'Fallback create card failed');
                }

                return { requestId, cardId: response?.card?.id };
            } finally {
                await new Promise((resolve) => setTimeout(resolve, 900));
                for (const item of hiddenPopupElements) {
                    item.el.style.visibility = item.visibility;
                    item.el.style.opacity = item.opacity;
                    item.el.style.pointerEvents = item.pointerEvents;
                    item.el.style.display = item.display;
                }
            }
        },
        [settingsProvider]
    );

    const handleOpenSavedCard = React.useCallback(
        async (cardId: string) => {
            const response = await browser.runtime.sendMessage({
                type: 'METHEUS_OPEN_CARD_EDITOR',
                payload: { cardId },
            });

            if (response?.success) {
                return;
            }

            const settings = await settingsProvider.get(['metheusUrl']);
            const baseOrigin =
                typeof settings.metheusUrl === 'string' && settings.metheusUrl.trim().length > 0
                    ? settings.metheusUrl.replace(/\/$/, '')
                    : 'https://metheus.app';
            window.open(`${baseOrigin}/browser?mode=edit&cardId=${encodeURIComponent(cardId)}`, '_blank');
        },
        [settingsProvider]
    );

    const handleGetWordStatus = React.useCallback(
        async (w: string): Promise<number> => {
            const lang = _cachedTargetLanguage;
            const status = await syncService.getWordStatus(w, lang);
            return status ?? 0;
        },
        [syncService]
    );

    // The dictionary of the learning language: without it every word looks unknown, so the popup says why.
    // A word of another language than the one being learned is not covered by that dictionary.
    const targetLanguage = String(settings?.metheusTargetLanguage || 'en').toLowerCase();
    const clickedLanguage = (subtitleLanguage || targetLanguage).toLowerCase().split(/[-_]/)[0];
    const noticeLanguage =
        targetLanguage in SUPPORTED_LANGUAGES && clickedLanguage === targetLanguage ? targetLanguage : undefined;
    const getDictionaryStatus = React.useCallback(
        (language: string) => dictionaryService.getLanguageStatus(language),
        [dictionaryService]
    );
    const dictionaryNotice = useDictionaryAvailability({
        language: noticeLanguage,
        isOpen,
        getStatus: getDictionaryStatus,
    });

    // Early return if settings not loaded yet (like SettingsUi pattern)
    if (!settings) {
        return null;
    }

    const dark = settings.themeType === 'dark';

    // The popup is plain Tailwind: no MUI component inside. The old MUI ThemeProvider + ScopedCssBaseline +
    // emotion cache only gave this baseline, and cost ~70 kB in the script injected into every supported site.
    return (
        <div className={dark ? 'dark' : ''}>
            <style>{POPUP_BASELINE_CSS}</style>
            <div className="metheus-popup-baseline" style={{ color: dark ? PRIME.color.text : 'rgba(0, 0, 0, 0.87)' }}>
                <DictionaryPopup
                    word={word}
                    context={sentence}
                    contextLanguage={subtitleLanguage}
                    longestMatch={longestMatch}
                    themeType={settings.themeType}
                    position={position}
                    isOpen={isOpen}
                    onClose={() => {
                        const colorizer = getSubtitleColorizer(settingsProvider);
                        colorizer.clearActiveHighlight();
                        onClose();
                    }}
                    onGetDefinition={handleGetDefinition}
                    onPickContextSense={handlePickContextSense}
                    onOnlineEnrich={settings.metheusOnlineDictionary !== false ? handleOnlineEnrich : undefined}
                    originalDefinitions={settings.metheusOriginalDefinitions === true}
                    onMarkKnown={handleMarkKnown}
                    onCreateCard={handleCreateCard}
                    onOpenSavedCard={handleOpenSavedCard}
                    onGetWordStatus={handleGetWordStatus}
                    dictionaryNotice={dictionaryNotice}
                />
            </div>
        </div>
    );
};

/** What MUI's ScopedCssBaseline applied (font, smoothing, box-sizing), without MUI. */
const POPUP_BASELINE_CSS = `
.metheus-popup-baseline {
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
    box-sizing: border-box;
    -webkit-text-size-adjust: 100%;
    font-family: "Roboto", "Helvetica", "Arial", sans-serif;
    font-weight: 400;
    font-size: 1rem;
    line-height: 1.5;
    letter-spacing: 0.00938em;
}
.metheus-popup-baseline *, .metheus-popup-baseline *::before, .metheus-popup-baseline *::after {
    box-sizing: inherit;
}
.metheus-popup-baseline strong, .metheus-popup-baseline b {
    font-weight: 700;
}
`;

// Mount helper
let popupRoot: Root | null = null;

export function mountDictionaryPopup(container: HTMLElement, props: DictionaryPopupWrapperProps) {
    if (!popupRoot) {
        popupRoot = createRoot(container);
    }

    // We need to wrap in StrictMode or similar if desired, but direct is fine.
    // Important: styling injection. Tailwind styles must be present in the shadow root.
    // The container should be inside the shadow root.

    popupRoot.render(<DictionaryPopupWrapper {...props} rootElement={container} />);
}

export function unmountDictionaryPopup() {
    if (popupRoot) {
        popupRoot.unmount();
        popupRoot = null;
    }
}
