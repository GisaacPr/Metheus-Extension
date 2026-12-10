import React, { useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { Check, Search, Loader2, Plus } from 'lucide-react';
import { cn } from '../utils';
import { UnifiedEntry } from '../dictionary-adapter';
import { useTranslation, useTTS, useGoogleTranslation } from '../hooks';
import { DictionaryHeader } from './dictionary/DictionaryHeader';
import { DictionaryMeaning } from './dictionary/DictionaryMeaning';
import { DictionaryExamples } from './dictionary/DictionaryExamples';
import { DictionaryMetadata } from './dictionary/DictionaryMetadata';
import { sanitizeAnchorAwareText, sanitizeText } from './dictionary/entry-merge';
import { anchorFromPlain, contextWindow } from './dictionary/context-window';
import { useDictionaryLookup } from './dictionary/use-dictionary-lookup';
import { pickSenseByTranslation } from '../../services/sense-cues';
import { applyContextSense, type ContextSense } from '../../services/context-sense';
import { isKnownWordStatus, isLearningWordStatus } from '@metheus/common/word-status';
import {
    buildCardDetails,
    buildDetailRows,
    cardFrontText,
    entryForCard,
    isProperNounEntry,
    resolveEntryBadges,
} from './dictionary/card-fields';
import { pickWordTranslation } from '../../services/word-translation';
import type { DictionaryNotice } from './dictionary/use-dictionary-availability';

// Status Constants
// NOTE (contrato common/contracts/word.ts): 0=New, 1-4=Learning, 5=Known, 99=ignored (cuenta como conocida)
const STATUS = {
    NEW: 0,
    SEEN: 1,
    LEARNING_1: 1,
    KNOWN: 5,
};

// Botones del pie: comparten la fila y nunca cortan una palabra. Si la etiqueta no entra pasa a una segunda linea
// (el boton, por defecto, no parte el texto: de ahi whitespace-normal) y, si ni la palabra mas larga entra en la fila,
// el boton baja a la fila siguiente.
const FOOTER_BUTTON =
    'flex-1 min-w-min min-h-11 py-1.5 px-3 rounded-full flex items-center justify-center gap-1 text-center whitespace-normal leading-tight font-bold text-xs uppercase tracking-wide transition-[color,background-color,scale] duration-150 ease-out enabled:active:scale-[0.96] cursor-pointer';

// Botones inactivos del pie: con las variables del cartel para que se lean en claro y en oscuro.
const FOOTER_IDLE_BUTTON =
    'bg-(--dp-chip) text-(color:--dp-text-2) hover:bg-black/[0.06] hover:text-(color:--dp-text) dark:hover:bg-white/[0.12]';

/**
 * Variables del cartel (--dp-*) por modo; apuntan a los tokens --prime-*.
 * Los hijos usan estas variables en vez de pisar clases de color de Tailwind.
 * Oscuro: vidrio #0A0A0A con borde fino. Claro: superficie blanca solida con tinta #007A8A.
 */
const dictionaryThemeVars = (themeType: 'dark' | 'light'): React.CSSProperties =>
    (themeType === 'dark'
        ? {
              '--dp-surface': '#0c0c0e',
              '--dp-border': 'rgba(255, 255, 255, 0.08)',
              '--dp-text': '#f4f4f5',
              '--dp-text-2': '#a1a1aa',
              '--dp-muted': '#71717a',
              '--dp-ink': 'var(--prime-accent)',
              '--dp-hover': 'rgba(255, 255, 255, 0.05)',
              '--dp-chip': 'rgba(255, 255, 255, 0.05)',
              '--dp-new': 'var(--prime-accent)',
              '--dp-learning': '#fbbf24',
              '--dp-known': '#22c55e',
              '--dp-lplus1': 'var(--prime-violet)',
              '--dp-on-state': '#000000',
          }
        : {
              '--dp-surface': '#ffffff',
              '--dp-border': 'rgba(0, 0, 0, 0.08)',
              '--dp-text': '#18181b',
              '--dp-text-2': '#52525b',
              '--dp-muted': '#71717a',
              '--dp-ink': '#007a8a',
              '--dp-hover': '#f4f4f5',
              '--dp-chip': '#f4f4f5',
              '--dp-new': '#007a8a',
              '--dp-learning': '#b45309',
              '--dp-known': '#15803d',
              '--dp-lplus1': '#7e22ce',
              '--dp-on-state': '#ffffff',
          }) as React.CSSProperties;

const normalizeLookupWord = (value?: string | null) =>
    sanitizeText(value || '')
        .replace(/[.,!?;:()]/g, '')
        .trim();

const buildAnchoredContextText = (contextText: string, lookupWord: string): string => {
    const cleanContext = sanitizeText(contextText);
    const cleanLookup = normalizeLookupWord(lookupWord);
    if (!cleanContext || !cleanLookup) {
        return cleanContext;
    }

    const loweredContext = cleanContext.toLowerCase();
    const loweredLookup = cleanLookup.toLowerCase();
    const index = loweredContext.indexOf(loweredLookup);

    if (index === -1) {
        return cleanContext;
    }

    const originalSlice = cleanContext.slice(index, index + cleanLookup.length);
    return `${cleanContext.slice(0, index)}[ln]${originalSlice}[/ln]${cleanContext.slice(index + cleanLookup.length)}`;
};

const extractQuotedTranslation = (translatedText?: string | null): string | null => {
    const cleanText = sanitizeAnchorAwareText(translatedText || '');
    if (!cleanText) {
        return null;
    }

    const match = cleanText.match(/\[ln]\s*([^[\]]{1,80}?)\s*\[\/ln]/i);
    return match?.[1] ? sanitizeText(match[1]) : null;
};

const uniqueNonEmpty = (items: Array<string | null | undefined>): string[] =>
    Array.from(new Set(items.map((item) => sanitizeText(item)).filter(Boolean)));

interface DictionaryPopupProps {
    word: string;
    context?: string; // Sentence
    contextLanguage?: string;
    longestMatch?: string;
    themeType?: 'dark' | 'light';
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
    isOpen: boolean;
    onClose: () => void;

    // Service Methods (injected)
    onGetDefinition: (word: string) => Promise<UnifiedEntry | null>;
    /**
     * Streaming online enrichment.
     * Fires parallel per-provider requests. Each provider batch is delivered
     * via the onBatch callback as it arrives, giving a progressive loading effect.
     */
    onOnlineEnrich?: (word: string, language: string, onBatch: (batch: UnifiedEntry) => void) => Promise<void>;
    /** Sense in context (Gemini Decision 1 through the web): the picked or generated sense, or null. */
    onPickContextSense?: (entry: UnifiedEntry, nativeCode: string) => Promise<ContextSense | null>;
    onMarkKnown: (word: string, status: number) => Promise<void>;
    onCreateCard: (
        entry: UnifiedEntry,
        context: string,
        definition: string,
        metadata?: {
            /** The word as the card shows it (keeps the capitals of a name); the known-word key stays lowercase. */
            front?: string;
            contextTranslation?: string;
            definitionTranslation?: string;
            wordTranslation?: string;
            anchoredContextTranslation?: string;
            phonetic?: string;
            phoneticLabel?: string;
            details?: string;
        }
    ) => Promise<{ requestId?: string; cardId?: string } | void>;
    onOpenSavedCard?: (cardId: string) => Promise<void> | void;
    onGetWordStatus: (word: string) => Promise<number>;
    /** The dictionary of the learning language is downloading or missing: say so, or every word looks unknown. */
    dictionaryNotice?: DictionaryNotice | null;

    variant?: 'popup' | 'sidebar';
    /** Show the original definitions instead of their translation (setting metheusOriginalDefinitions). */
    originalDefinitions?: boolean;
}

const languageDisplayName = (code: string, displayLocale: string) => {
    try {
        return new Intl.DisplayNames([displayLocale || 'en'], { type: 'language' }).of(code) || code;
    } catch {
        return code;
    }
};

export const DictionaryPopup: React.FC<DictionaryPopupProps> = ({
    word,
    originalDefinitions,
    context,
    contextLanguage,
    longestMatch,
    themeType,
    position,
    isOpen,
    onClose,
    onGetDefinition,
    onOnlineEnrich,
    onPickContextSense,
    onMarkKnown,
    onCreateCard,
    onOpenSavedCard,
    onGetWordStatus,
    dictionaryNotice,
    variant = 'popup',
}) => {
    const [activeTab, setActiveTab] = useState<'definitions' | 'examples' | 'details'>('definitions');
    const [savedCardId, setSavedCardId] = useState<string | null>(null);
    const [isCapturing, setIsCapturing] = useState(false);
    // Why the card was not created, shown above the buttons (nothing to save / the save failed).
    const [cardError, setCardError] = useState<'empty' | 'failed' | null>(null);
    const [selectedDefinitionIndex, setSelectedDefinitionIndex] = useState<number | undefined>(undefined);
    const [hoveredDefinitionIndex, setHoveredDefinitionIndex] = useState<number | undefined>(undefined);
    const [showLearningLevels, setShowLearningLevels] = useState(false);
    const [contextTranslation, setContextTranslation] = useState<string | null>(null);
    const [anchoredContextTranslation, setAnchoredContextTranslation] = useState<string | null>(null);

    const {
        entry: lookedUpEntry,
        status,
        setStatus,
        loading,
        isEnriching,
        requestedWord,
    } = useDictionaryLookup({
        word,
        context,
        contextLanguage,
        longestMatch,
        isOpen,
        onGetDefinition,
        onGetWordStatus,
        onOnlineEnrich,
        onLookupReset: () => setShowLearningLevels(false),
    });

    // Acepción elegida por la traducción de la línea (pickSenseByTranslation, igual que la web): se guarda su
    // significado, no el índice, porque la entrada puede crecer al completarse en línea. Se decide una vez y nunca
    // después de que el usuario eligió una acepción.
    const [translationPick, setTranslationPick] = useState<string | null>(null);
    // Acepción en contexto (Gemini Decision 1 vía la web): llega después y manda sobre la de la traducción. Puede ser
    // una que el paquete no tiene (generada). Solo antes de que el usuario elija una a mano.
    const [contextPick, setContextPick] = useState<ContextSense | null>(null);
    const selectedDefinitionRef = useRef(selectedDefinitionIndex);
    selectedDefinitionRef.current = selectedDefinitionIndex;
    const entry = useMemo(() => {
        const defs = lookedUpEntry?.definitions;
        if (lookedUpEntry && defs && contextPick) {
            return { ...lookedUpEntry, definitions: applyContextSense(defs, contextPick) };
        }
        const i = translationPick ? (defs?.findIndex((d) => d.meaning === translationPick) ?? -1) : -1;
        if (!lookedUpEntry || !defs || i <= 0) return lookedUpEntry;
        return { ...lookedUpEntry, definitions: [defs[i], ...defs.slice(0, i), ...defs.slice(i + 1)] };
    }, [lookedUpEntry, translationPick, contextPick]);

    const popupRef = useRef<HTMLDivElement>(null);
    const { t, locale } = useTranslation();

    const hasLocalDefinitions = (lookedUpEntry?.definitions?.length || 0) >= 1;
    useEffect(() => {
        setContextPick(null);
        if (!isOpen || !hasLocalDefinitions || !lookedUpEntry || !onPickContextSense || !context) return;
        let cancelled = false;
        void onPickContextSense(lookedUpEntry, (locale || '').toLowerCase().split('-')[0])
            .catch(() => null)
            .then((picked) => {
                if (!cancelled && selectedDefinitionRef.current === undefined) setContextPick(picked);
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- una consulta por palabra y frase, con las acepciones locales
    }, [isOpen, hasLocalDefinitions, lookedUpEntry?.word, word, context]);
    const tabsId = React.useId();
    const { translateText } = useGoogleTranslation();
    const { speak, state } = useTTS({ language: entry?.language || 'en' });
    const isSpeakingWord = state.isPlaying;
    const contextAnchorWord = useMemo(
        () => normalizeLookupWord(word) || normalizeLookupWord(requestedWord || word),
        [word, requestedWord]
    );

    // Palabra y contexto que muestra el cartel ahora mismo. handleCreateCard la compara al terminar
    // (la captura puede tardar ~20 s) para no asignar la tarjeta guardada a otra palabra.
    const currentLookupKey = `${word}\u0000${context ?? ''}`;
    const currentLookupKeyRef = useRef(currentLookupKey);
    currentLookupKeyRef.current = currentLookupKey;

    useEffect(() => {
        setContextTranslation(null);
        setAnchoredContextTranslation(null);
        setSavedCardId(null);
        setCardError(null);
        setSelectedDefinitionIndex(undefined);
        setHoveredDefinitionIndex(undefined);
        setTranslationPick(null);
    }, [word, context]);

    useEffect(() => {
        const cleanContext = contextWindow(sanitizeText(context), contextAnchorWord);
        if (!cleanContext || !locale) {
            return;
        }

        const sourceLanguage = contextLanguage || entry?.language || 'en';
        if (locale === sourceLanguage) {
            setContextTranslation(cleanContext);
            setAnchoredContextTranslation(buildAnchoredContextText(cleanContext, contextAnchorWord));
            return;
        }

        let cancelled = false;
        const anchoredContext = buildAnchoredContextText(cleanContext, contextAnchorWord);

        Promise.all([
            translateText(cleanContext, locale, sourceLanguage, {
                cacheKind: 'phrase',
                sourceFingerprint: 'popup-context-v2',
                sourceScope: 'private-local',
            }),
            anchoredContext && anchoredContext !== cleanContext
                ? translateText(anchoredContext, locale, sourceLanguage, {
                      cacheKind: 'phrase',
                      sourceFingerprint: 'popup-context-anchored-v3',
                      sourceScope: 'private-local',
                  })
                : Promise.resolve(null),
        ])
            .then(([translated, anchoredTranslated]) => {
                if (cancelled) {
                    return;
                }

                if (translated) {
                    setContextTranslation(sanitizeText(translated));
                }

                // El traductor del navegador deja la palabra marcada sin traducir ("subieron a board el barco"):
                // se marca en la traducción simple lo que cambia ("subieron a bordo del barco").
                const anchoredWord = extractQuotedTranslation(anchoredTranslated);
                const keptSource = !!anchoredWord && anchoredWord.toLowerCase() === contextAnchorWord.toLowerCase();
                const located =
                    keptSource && anchoredTranslated && translated
                        ? anchorFromPlain(sanitizeText(translated), sanitizeAnchorAwareText(anchoredTranslated))
                        : null;
                if (located) {
                    setAnchoredContextTranslation(located);
                } else if (anchoredTranslated && !keptSource) {
                    setAnchoredContextTranslation(sanitizeAnchorAwareText(anchoredTranslated));
                } else if (translated) {
                    setAnchoredContextTranslation(sanitizeText(translated));
                }
            })
            .catch((e) => console.warn('[Metheus] Context translation failed', e));

        return () => {
            cancelled = true;
        };
    }, [context, contextAnchorWord, contextLanguage, entry?.language, locale, translateText, word]);

    // Con la traducción real de la línea, sube la acepción cuya traducción aparece en ella. Medido en la web con
    // el banco de 10.000 frases: +3 a +10 puntos sobre el orden del diccionario.
    useEffect(() => {
        const defs = lookedUpEntry?.definitions;
        if (translationPick !== null || selectedDefinitionIndex !== undefined || !defs || defs.length < 2) return;
        if (!contextTranslation || contextTranslation === sanitizeText(context)) return;
        const lang = (locale || '').toLowerCase().split('-')[0];
        const i = pickSenseByTranslation(
            defs.map((d) => d.translations?.[lang]),
            contextTranslation
        );
        if (i >= 0) setTranslationPick(defs[i].meaning);
    }, [lookedUpEntry, contextTranslation, context, locale, selectedDefinitionIndex, translationPick]);

    // Prefer platform-provided audio when available, else fallback to browser TTS
    const playAudioUrl = (url: string) => {
        try {
            const audio = new Audio(url);
            void audio.play().catch(() => {
                // Fallback to TTS if autoplay blocked or other error
                speak(entry?.word ?? word);
            });
        } catch {
            speak(entry?.word ?? word);
        }
    };

    // Close existing TTS/etc when closing
    const handleClose = () => {
        onClose();
    };

    // Close on outside click
    // NOTE: Use CAPTURE phase so that React event ordering doesn't cause the popup to close
    // before the internal onClick handlers run.
    useEffect(() => {
        if (!isOpen) {
            return;
        }

        const handlePointerDownOutsideCapture = (e: PointerEvent) => {
            if (!popupRef.current) {
                return;
            }

            // In Shadow DOM, e.target can be retargeted.
            // Use composedPath to detect whether the click was inside our popup/shadow host.
            const path = e.composedPath?.() ?? [];
            const clickedInsideHost = path.some(
                (node) => node instanceof HTMLElement && node.id === 'metheus-popup-host'
            );
            if (clickedInsideHost) {
                return;
            }

            const target = e.target as HTMLElement | null;
            if (!target) {
                return;
            }

            // Ignore clicks inside popup
            if (popupRef.current.contains(target)) {
                return;
            }

            // Ignore clicks in the learning menu portal
            if (target.closest('.learning-menu')) {
                return;
            }

            // CRITICAL FIX: Ignore clicks on other words (.ln-word).
            // If we close the popup here, the 'close' cleanup logic runs immediately
            // and clears the highlight that the Integration script just added to the NEW word.
            // By returning here, we let the Integration script handle the switch (it calls popup.show -> closes old -> opens new).
            if (target.closest('.ln-word') || target.closest('.ln-word-active')) {
                return;
            }

            // Do not auto-close while actions are running
            if (isCapturing) {
                return;
            }

            onClose();
        };

        document.addEventListener('pointerdown', handlePointerDownOutsideCapture, true);
        return () => document.removeEventListener('pointerdown', handlePointerDownOutsideCapture, true);
    }, [isOpen, onClose, isCapturing]);

    // Foco gestionado: al abrir se enfoca el dialogo y al cerrar se devuelve el foco a quien lo tenia.
    useEffect(() => {
        if (!isOpen) {
            return;
        }
        const previouslyFocused = document.activeElement as HTMLElement | null;
        const raf = requestAnimationFrame(() => {
            popupRef.current?.focus({ preventScroll: true });
        });
        return () => {
            cancelAnimationFrame(raf);
            try {
                if (previouslyFocused && previouslyFocused.isConnected) {
                    previouslyFocused.focus({ preventScroll: true });
                }
            } catch {
                // El elemento anterior ya no admite foco; se ignora.
            }
        };
    }, [isOpen]);

    const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            e.preventDefault();
            handleClose();
        }
    };

    const handleCreateCard = async () => {
        if (savedCardId) {
            try {
                await onOpenSavedCard?.(savedCardId);
            } catch (e) {
                console.error('Failed to open saved card editor', e);
            }
            return;
        }

        // A card only needs something to hold, and the word is always there: one without a definition still makes a
        // card (the sentence and its translation are the useful part), so the button never silently does nothing.
        const cardWord = sanitizeText(entry?.word && entry.word !== 'Unknown' ? entry.word : requestedWord || word);
        if (!cardWord) {
            setCardError('empty');
            return;
        }
        const cardEntry = entryForCard(entry, cardWord, contextLanguage || 'en');
        const captureLookupKey = currentLookupKey;
        setCardError(null);
        setIsCapturing(true);

        try {
            const definitions = cardEntry.definitions || [];
            const defIndex = selectedDefinitionIndex ?? 0;
            const def = definitions[defIndex]?.meaning ?? '';
            let inferredDefinitionTranslation =
                definitions[defIndex]?.examples?.find((example) => !!example.translation)?.translation ||
                definitions.flatMap((item) => item.examples || []).find((example) => !!example.translation)
                    ?.translation ||
                undefined;
            // A "translation" equal to the word (a name left as it is) is not one: it is neither saved nor shown.
            let inferredWordTranslation =
                pickWordTranslation(cardEntry.word, cardEntry.translations || []) || undefined;
            const sourceLanguage = cardEntry.language || contextLanguage || 'en';
            // The word as the sentence writes it ("Stanford", not the dictionary's "stanford"): front and translated text.
            const front = cardFrontText(cardEntry.word, context, { properNoun: isProperNounEntry(cardEntry) });
            // A failed translation never blocks the card.
            const translateOrNull = (text: string, options: Parameters<typeof translateText>[3]) =>
                translateText(text, locale, sourceLanguage, options).catch(() => null);

            if (locale && locale !== sourceLanguage) {
                // Both at once: one after the other they added up to the wait before the card is sent.
                const [translatedWord, translatedDefinition] = await Promise.all([
                    inferredWordTranslation
                        ? null
                        : translateOrNull(front, { cacheKind: 'phrase', sourceScope: 'private-local' }),
                    inferredDefinitionTranslation || !def.trim()
                        ? null
                        : translateOrNull(def, { cacheKind: 'definition' }),
                ]);
                if (!inferredWordTranslation) {
                    inferredWordTranslation = pickWordTranslation(cardEntry.word, [translatedWord]) || undefined;
                }
                if (!inferredDefinitionTranslation) {
                    inferredDefinitionTranslation = translatedDefinition || undefined;
                }
            }

            const result = await onCreateCard(cardEntry, context || '', def, {
                front,
                contextTranslation: contextTranslation || undefined,
                anchoredContextTranslation: anchoredContextTranslation || undefined,
                definitionTranslation: inferredDefinitionTranslation,
                wordTranslation: inferredWordTranslation,
                phonetic: cardEntry.phonetic,
                phoneticLabel: cardEntry.phoneticLabel,
                details: buildCardDetails(cardEntry, defIndex),
            });
            // Si el usuario cambio de palabra durante la captura, la tarjeta pertenece a la anterior.
            if (result?.cardId && currentLookupKeyRef.current === captureLookupKey) {
                setSavedCardId(result.cardId);
            }
        } catch (e) {
            console.error('Failed to create card', e);
            if (currentLookupKeyRef.current === captureLookupKey) {
                setCardError('failed');
            }
        } finally {
            setIsCapturing(false);
        }
    };

    const statusChangeSeqRef = useRef(0);
    const isLearning = isLearningWordStatus(status);
    const isKnown = isKnownWordStatus(status);

    const handleStatusChange = async (newStatus: number) => {
        const previousStatus = status;
        const changeLookupKey = currentLookupKey;
        const seq = ++statusChangeSeqRef.current;
        setStatus(newStatus);

        try {
            await onMarkKnown(word, newStatus);
        } catch (e) {
            console.error('Failed to save word status', e);
            // No se guardo: no seguir mostrandola como marcada (salvo que ya se haya marcado otra cosa o el
            // cartel muestre otra palabra).
            if (seq === statusChangeSeqRef.current && currentLookupKeyRef.current === changeLookupKey) {
                setStatus(previousStatus);
            }
        }
    };

    // Responsive sizing + positioning (prefer ABOVE subtitles)
    const margin = 6;

    // Initial coordinates typically come from ClientRect
    let { x: viewportLeft, y: viewportAnchorY, anchorRect } = position;

    // Determine the "avoid" rectangle (subtitle overlay) from the real page DOM.
    // This makes the popup robust across platforms and user-controlled subtitle offsets.
    const avoidRect = useMemo(() => {
        const candidates = [
            ...Array.from(document.querySelectorAll<HTMLElement>('.asbplayer-subtitles-container-bottom')),
            ...Array.from(document.querySelectorAll<HTMLElement>('.asbplayer-subtitles-container-top')),
        ];

        const visibles = candidates
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight);

        if (visibles.length === 0) {
            return anchorRect
                ? {
                      top: anchorRect.top,
                      bottom: anchorRect.bottom,
                      left: anchorRect.left,
                      right: anchorRect.right,
                      width: anchorRect.width,
                      height: anchorRect.height,
                  }
                : undefined;
        }

        const top = Math.min(...visibles.map((r) => r.top));
        const bottom = Math.max(...visibles.map((r) => r.bottom));
        const left = Math.min(...visibles.map((r) => r.left));
        const right = Math.max(...visibles.map((r) => r.right));

        return {
            top,
            bottom,
            left,
            right,
            width: right - left,
            height: bottom - top,
        };
    }, [anchorRect]);

    // Base "subtitle box" to avoid covering.
    const subtitleTop = avoidRect ? avoidRect.top : anchorRect ? anchorRect.top : viewportAnchorY;
    const subtitleBottom = avoidRect ? avoidRect.bottom : anchorRect ? anchorRect.bottom : viewportAnchorY + 24;

    // Calculate available space
    const spaceAbove = subtitleTop;
    const spaceBelow = window.innerHeight - subtitleBottom;

    // INTELLIGENT COMPACT MODE DETECTION
    // Use compact mode when there isn't enough vertical space for full popup
    const isTextSurface = position.surfaceKind === 'text';
    const availableVerticalSpace = Math.max(spaceAbove, spaceBelow);
    const sideSpaceLeft = anchorRect ? anchorRect.left : viewportLeft;
    const sideSpaceRight = anchorRect ? window.innerWidth - anchorRect.right : window.innerWidth - viewportLeft;
    const availableSideSpace = Math.max(sideSpaceLeft, sideSpaceRight);
    const comfortableHeight = isTextSurface ? 500 : 580;
    const compactHeight = isTextSurface ? 400 : 440;
    const useCompactMode = !(availableVerticalSpace >= comfortableHeight || availableSideSpace >= 500);
    const density: 'comfortable' | 'compact' = useCompactMode ? 'compact' : 'comfortable';

    // Dynamic dimensions based on mode
    const maxHeight = useCompactMode
        ? Math.min(compactHeight, window.innerHeight - margin * 2)
        : Math.min(comfortableHeight, window.innerHeight - margin * 2);
    const maxWidth = useCompactMode
        ? Math.min(isTextSurface ? 520 : 520, window.innerWidth - margin * 2)
        : Math.min(isTextSurface ? 520 : 520, window.innerWidth - margin * 2);
    const popupWidth = Math.max(isTextSurface ? 380 : 380, maxWidth);

    // Horizontal center logic
    let left = Math.max(margin, Math.min(viewportLeft - popupWidth / 2, window.innerWidth - popupWidth - margin));

    const preferAbove = spaceAbove >= 120 || spaceAbove >= spaceBelow;

    const [measuredHeight, setMeasuredHeight] = useState<number>(420);

    // Measure after render so we can do hard no-overlap clamping.
    useLayoutEffect(() => {
        if (!isOpen) return;
        const el = popupRef.current;
        if (!el) return;

        const measure = () => {
            const h = el.getBoundingClientRect().height;
            if (h > 0 && Math.abs(h - measuredHeight) > 2) {
                setMeasuredHeight(h);
            }
        };

        measure();

        // Re-measure on next frame as content can load async (definition/status).
        const raf = requestAnimationFrame(measure);
        return () => cancelAnimationFrame(raf);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, word, loading, entry]);

    // Compute a placement that avoids covering the anchor (selected word / subtitle line).
    // Priority:
    // 1) Above (if no overlap with "avoid" band)
    // 2) Below (if no overlap)
    // 3) Left of anchor (if possible)
    // 4) Right of anchor (if possible)
    // 5) Fallback: clamp to viewport (minimize overlap)
    const {
        top,
        transform,
        transformOrigin,
        left: computedLeft,
    } = useMemo(() => {
        const anchor = anchorRect
            ? {
                  top: anchorRect.top,
                  bottom: anchorRect.bottom,
                  left: anchorRect.left,
                  right: anchorRect.right,
                  width: anchorRect.width,
                  height: anchorRect.height,
              }
            : {
                  top: viewportAnchorY,
                  bottom: viewportAnchorY + 24,
                  left: viewportLeft,
                  right: viewportLeft + 1,
                  width: 1,
                  height: 24,
              };

        // Helper functions defined first to avoid TDZ
        const clampTop = (t: number) => Math.max(margin, Math.min(t, window.innerHeight - margin - measuredHeight));
        const clampLeft = (l: number) => Math.max(margin, Math.min(l, window.innerWidth - margin - popupWidth));

        const intersectsVerticalBand = (candidateTop: number) => {
            const candidateBottom = candidateTop + measuredHeight;
            return candidateBottom > subtitleTop && candidateTop < subtitleBottom;
        };

        // Helper to check if a rect intersects the anchor (subtitle text)
        const intersectsAnchor = (candidateLeft: number, candidateTop: number) => {
            const r = {
                left: candidateLeft,
                right: candidateLeft + popupWidth,
                top: candidateTop,
                bottom: candidateTop + measuredHeight,
            };
            return !(r.right < anchor.left || r.left > anchor.right || r.bottom < anchor.top || r.top > anchor.bottom);
        };

        // Vertical candidates
        const aboveFinalTop = Math.max(margin, subtitleTop - margin) - measuredHeight;
        const belowFinalTop = subtitleBottom + margin;

        // Horizontal candidates (Left/Right of anchor)
        // Center vertically relative to anchor
        const sideCenterY = (anchor.top + anchor.bottom) / 2 - measuredHeight / 2;
        const sideTop = clampTop(sideCenterY);

        const leftOfFinalLeft = anchor.left - margin - popupWidth;
        const rightOfFinalLeft = anchor.right + margin;

        // Strategy:
        // 1. If anchor is in middle vertical third, PREFER SIDE positioning.
        const anchorCenterY = (anchor.top + anchor.bottom) / 2;
        const isInMiddleThird = anchorCenterY > window.innerHeight * 0.33 && anchorCenterY < window.innerHeight * 0.66;

        // Side Candidates
        const canFitLeft = leftOfFinalLeft >= margin;
        const canFitRight = rightOfFinalLeft + popupWidth <= window.innerWidth - margin;

        if (isInMiddleThird) {
            // Try Right first (reading direction usually LTR, so popup on right doesn't block Start of line)
            // unless we are close to right edge.
            if (canFitRight) {
                return {
                    top: sideTop,
                    left: rightOfFinalLeft,
                    transform: undefined,
                    transformOrigin: 'center left',
                };
            }
            if (canFitLeft) {
                return {
                    top: sideTop,
                    left: leftOfFinalLeft,
                    transform: undefined,
                    transformOrigin: 'center right',
                };
            }
        }

        // A) Above (Standard preference)
        const aboveTop = clampTop(aboveFinalTop);
        const aboveLeft = clampLeft(viewportLeft - popupWidth / 2);
        // Strict check: Must not intersect the text line
        if (preferAbove && !intersectsVerticalBand(aboveTop) && !intersectsAnchor(aboveLeft, aboveTop)) {
            return {
                top: aboveTop,
                left: aboveLeft,
                transform: undefined,
                transformOrigin: 'bottom left',
            };
        }

        // B) Below
        const belowTop = clampTop(belowFinalTop);
        const belowLeft = clampLeft(viewportLeft - popupWidth / 2);
        if (!intersectsVerticalBand(belowTop) && !intersectsAnchor(belowLeft, belowTop)) {
            return {
                top: belowTop,
                left: belowLeft,
                transform: undefined,
                transformOrigin: 'top left',
            };
        }

        // C) Fallback: If Above was preferred but blocked/overflowed, forcing overlap?
        // Actually, if we are here, standard Above/Below failed intersection checks.
        // Try sides again as fallback even if not in middle third.
        if (canFitRight) {
            return {
                top: sideTop,
                left: rightOfFinalLeft,
                transform: undefined,
                transformOrigin: 'center left',
            };
        }
        if (canFitLeft) {
            return {
                top: sideTop,
                left: leftOfFinalLeft,
                transform: undefined,
                transformOrigin: 'center right',
            };
        }

        // D) Desperate Fallback: Just put it Above or Below (clamped), even if it overlaps.
        return {
            top: preferAbove ? aboveTop : belowTop,
            left: aboveLeft,
            transform: undefined,
            transformOrigin: preferAbove ? 'bottom left' : 'top left',
        };
    }, [
        anchorRect,
        viewportAnchorY,
        viewportLeft,
        measuredHeight,
        margin,
        popupWidth,
        subtitleTop,
        subtitleBottom,
        preferAbove,
    ]);

    // NOTE: Keep the popup in viewport coordinates.
    const style: React.CSSProperties = {
        position: 'fixed',
        top,
        left: computedLeft ?? left,
        width: popupWidth,
        // Enforce a stable popup size. Content scrolls inside (not the whole popup).
        height: maxHeight,
        maxHeight: maxHeight,
        zIndex: 2147483647,
        transform,
        transformOrigin,
        pointerEvents: 'auto',
    };

    const translationCandidates = useMemo(() => {
        const anchoredCandidate = extractQuotedTranslation(anchoredContextTranslation);
        if (anchoredCandidate) {
            return [anchoredCandidate];
        }

        // No anchors preserved: use entry-translations if ready, else empty.
        // Avoids showing stale highlights for a previous word while entry is loading.
        return entry?.translations ? uniqueNonEmpty(entry.translations) : [];
    }, [anchoredContextTranslation, entry?.translations, word]);

    const detailsData = useMemo(() => buildDetailRows(entry), [entry]);

    const resolvedBadges = useMemo(() => resolveEntryBadges(entry), [entry]);

    const saveIsHighlighted = selectedDefinitionIndex !== undefined || hoveredDefinitionIndex !== undefined;

    // Without the dictionary of the learning language every word looks unknown: say why (and how far the download is).
    const dictionaryNoticeElement = dictionaryNotice ? (
        <div
            role="status"
            aria-live="polite"
            className="rounded-2xl bg-(--dp-chip) px-3.5 py-2.5 text-left text-[13px] leading-snug text-(color:--dp-text-2)"
        >
            <p>
                {t(
                    dictionaryNotice.state === 'downloading'
                        ? 'dictionary.popup.dictionary_downloading'
                        : 'dictionary.popup.dictionary_missing',
                    {
                        language: languageDisplayName(dictionaryNotice.language, locale),
                        progress: dictionaryNotice.progress,
                    }
                )}
            </p>
            {dictionaryNotice.state === 'downloading' && (
                <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={dictionaryNotice.progress}
                    className="mt-2 h-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10"
                >
                    <div
                        className="h-full rounded-full bg-(--dp-learning) transition-[width] duration-300"
                        style={{ width: `${dictionaryNotice.progress}%` }}
                    />
                </div>
            )}
        </div>
    ) : null;

    // StatusButton removed in favor of segmented control in footer

    if (!isOpen) return null;

    return (
        <>
            <div
                ref={popupRef}
                role="dialog"
                aria-modal="false"
                aria-label={t('dictionaryPopup.dialogLabel', { word })}
                tabIndex={-1}
                onKeyDown={handleDialogKeyDown}
                // IMPORTANT:
                // This component relies heavily on Tailwind's `dark:` variants.
                // In Shadow DOM, those variants only work if some ancestor has the `dark` class.
                // The dictionary popup is mounted in its own shadow root, so it does NOT inherit
                // the page/extension `dark` class automatically.
                //
                // Force Tailwind dark-mode activation to follow the actual MUI theme mode.
                className={cn(
                    'shadow-[0_24px_64px_rgba(0,0,0,0.85)] border flex flex-col overflow-hidden font-sans text-left outline-none',
                    'rounded-3xl bg-[#0c0c0e]/95 backdrop-blur-2xl border-white/10 text-white',
                    themeType === 'dark' ? 'dark' : ''
                )}
                style={{
                    ...style,
                    ...dictionaryThemeVars(themeType ?? 'dark'),
                    width: '460px',
                    minWidth: 'min(380px, 92vw)',
                    maxWidth: 'min(92vw, 480px)',
                    maxHeight: 'min(74vh, 450px)',
                    borderRadius: '16px',
                }}
                onClick={(e) => e.stopPropagation()}
            >
                {loading && (
                    <div
                        role="status"
                        aria-live="polite"
                        className={cn(
                            'flex flex-col items-center justify-center h-full gap-4',
                            density === 'compact' ? 'p-8 min-h-[220px]' : 'p-12 min-h-[300px]'
                        )}
                    >
                        <Loader2
                            aria-hidden="true"
                            className={cn(
                                'motion-safe:animate-spin text-(color:--prime-accent)',
                                density === 'compact' ? 'w-8 h-8' : 'w-10 h-10'
                            )}
                        />
                        <p
                            className={cn(
                                'text-(color:--dp-muted)',
                                density === 'compact' ? 'text-[0.95em]' : 'text-[1em]'
                            )}
                        >
                            {t('dictionary.popup.searching')}
                        </p>
                    </div>
                )}

                {/* Content: Header stays fixed, only body scrolls */}
                <div
                    className={cn(
                        'flex-1 min-h-0 flex flex-col',
                        // Claro: fondo solido sin desenfoque. Oscuro: vidrio con desenfoque.
                        themeType === 'dark' ? 'bg-(--dp-surface)/95 backdrop-blur-3xl' : 'bg-(--dp-surface)'
                    )}
                >
                    {!loading && entry && (
                        <>
                            <DictionaryHeader
                                word={entry.word && entry.word !== 'Unknown' ? entry.word : requestedWord || word}
                                phonetic={entry.phonetic}
                                badges={resolvedBadges}
                                onSpeak={() =>
                                    entry.audio
                                        ? playAudioUrl(entry.audio)
                                        : speak(
                                              entry.word && entry.word !== 'Unknown'
                                                  ? entry.word
                                                  : requestedWord || word
                                          )
                                }
                                isSpeaking={isSpeakingWord}
                                translation={contextTranslation ?? null}
                                anchoredTranslation={anchoredContextTranslation ?? null}
                                translationCandidates={translationCandidates}
                                status={status}
                                themeType={themeType}
                                density={density}
                                surfaceKind={position.surfaceKind}
                                onClose={handleClose}
                            />

                            {/* Tabs: no track behind them (one surface less), same as the web */}
                            <div role="tablist" className="flex gap-1.5 mx-5 my-2 flex-shrink-0">
                                {[
                                    { id: 'definitions', label: t('dictionary.popup.tabs.definitions') },
                                    { id: 'examples', label: t('dictionary.popup.tabs.examples') },
                                    { id: 'details', label: t('dictionary.popup.tabs.details') },
                                ].map((tab) => {
                                    const isActive = activeTab === tab.id;
                                    return (
                                        <button
                                            key={tab.id}
                                            id={`${tabsId}-tab-${tab.id}`}
                                            data-tab={tab.id}
                                            role="tab"
                                            aria-selected={isActive}
                                            aria-controls={`${tabsId}-panel`}
                                            tabIndex={isActive ? 0 : -1}
                                            onClick={() => setActiveTab(tab.id as any)}
                                            className={cn(
                                                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(color:--dp-text)',
                                                'flex-1 py-2 px-3 rounded-full text-[13px] font-semibold transition-colors duration-75 cursor-pointer text-center',
                                                isActive
                                                    ? 'bg-black/[0.08] text-(color:--dp-text) dark:bg-white/[0.12]'
                                                    : 'text-(color:--dp-text-2) hover:bg-black/[0.04] hover:text-(color:--dp-text) dark:hover:bg-white/[0.06]'
                                            )}
                                        >
                                            {tab.label}
                                        </button>
                                    );
                                })}
                            </div>

                            {dictionaryNoticeElement && (
                                <div className="mx-5 mb-2 flex-shrink-0">{dictionaryNoticeElement}</div>
                            )}

                            {/* Online enrichment indicator */}
                            {isEnriching && (
                                <div className={cn('flex-shrink-0 py-1', density === 'compact' ? 'px-4' : 'px-8')}>
                                    <div
                                        className={cn('flex items-center gap-2 text-(color:--dp-muted)', 'text-[12px]')}
                                    >
                                        <Loader2 aria-hidden="true" className="w-3 h-3 motion-safe:animate-spin" />
                                        <span role="status">{t('dictionary.popup.enriching')}</span>
                                    </div>
                                </div>
                            )}

                            {/* Body - Tab Content (scrollable; header+tabs remain fixed) */}
                            <div
                                id={`${tabsId}-panel`}
                                role="tabpanel"
                                aria-labelledby={`${tabsId}-tab-${activeTab}`}
                                className="flex-1 min-h-0 overflow-y-auto p-5 pt-2 space-y-3 text-sm text-zinc-100"
                                style={{ scrollbarGutter: 'stable' }}
                            >
                                {activeTab === 'definitions' && (
                                    <DictionaryMeaning
                                        definitions={entry.definitions || []}
                                        word={entry.word}
                                        language={entry.language || contextLanguage}
                                        selectedIndex={selectedDefinitionIndex}
                                        onSelectDefinition={setSelectedDefinitionIndex}
                                        onHoverDefinition={setHoveredDefinitionIndex}
                                        themeType={themeType}
                                        density={density}
                                        originalDefinitions={originalDefinitions}
                                    />
                                )}
                                {activeTab === 'examples' && (
                                    <DictionaryExamples
                                        definitions={entry.definitions || []}
                                        word={entry.word}
                                        onSpeakExample={speak}
                                        sourceLanguage={entry.language || 'en'}
                                        translationTargetLanguage={locale}
                                        themeType={themeType}
                                        density={density}
                                        surfaceKind={position.surfaceKind}
                                    />
                                )}
                                {activeTab === 'details' && (
                                    <DictionaryMetadata data={detailsData} themeType={themeType} density={density} />
                                )}
                            </div>
                        </>
                    )}

                    {/* Not Found */}
                    {!loading && !entry && (
                        <div
                            className={cn(
                                'text-center space-y-4',
                                density === 'compact' ? 'p-8 min-h-[220px]' : 'p-12 min-h-[300px]'
                            )}
                        >
                            <div
                                className={cn(
                                    'mx-auto rounded-(--prime-r-lg) bg-(--prime-accent-soft) flex items-center justify-center',
                                    density === 'compact' ? 'w-14 h-14' : 'w-20 h-20'
                                )}
                            >
                                <Search
                                    className={cn(
                                        'text-(color:--dp-ink)',
                                        density === 'compact' ? 'w-7 h-7' : 'w-10 h-10'
                                    )}
                                />
                            </div>
                            <div className="space-y-2">
                                <p
                                    className={cn(
                                        'font-semibold',
                                        density === 'compact' ? 'text-[1em]' : 'text-[1.125em]'
                                    )}
                                >
                                    {t('dictionary.popup.no_def_title')}
                                </p>
                                <p className={cn('text-(color:--dp-muted)', 'text-[13px]')}>
                                    {t('dictionary.popup.no_def_desc', { word: requestedWord || word })}
                                </p>
                            </div>
                            {dictionaryNoticeElement}
                        </div>
                    )}
                </div>

                {/* Footer: 4 Action Buttons for Subtitle Immersion */}
                {/* Mismo fondo que el contenido: sin él, la barra solo tiene la capa de afuera y se transparenta la página (gris). */}
                <div
                    className={cn(
                        'p-3.5 border-t border-(--dp-border) flex flex-wrap gap-2 flex-shrink-0',
                        themeType === 'dark' ? 'bg-(--dp-surface)/95' : 'bg-(--dp-surface)'
                    )}
                >
                    {cardError && (
                        <p
                            role="alert"
                            className="basis-full text-[12.5px] leading-snug text-red-600 dark:text-red-400"
                        >
                            {t(cardError === 'empty' ? 'dictionary.popup.card_empty' : 'dictionary.popup.card_failed')}
                        </p>
                    )}
                    {/* 1. New Word (Electric Neon Cyan) */}
                    <button
                        type="button"
                        onClick={() => {
                            setShowLearningLevels(false);
                            handleStatusChange(STATUS.NEW);
                        }}
                        className={cn(
                            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00f0ff]',
                            FOOTER_BUTTON,
                            status === STATUS.NEW ? 'bg-[#00f0ff] text-black' : FOOTER_IDLE_BUTTON
                        )}
                    >
                        {status === STATUS.NEW && <Check size={16} className="stroke-[3]" />}
                        <span>{t('dictionaryPopup.new', { defaultValue: 'Nueva' })}</span>
                    </button>

                    {/* 2. Learning Word (Electric Neon Yellow - clean text without L1) */}
                    <div className="relative flex flex-1 min-w-min">
                        <button
                            type="button"
                            onClick={() => {
                                if (isLearning) {
                                    setShowLearningLevels(!showLearningLevels);
                                } else {
                                    setShowLearningLevels(false);
                                    handleStatusChange(STATUS.LEARNING_1);
                                }
                            }}
                            className={cn(
                                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fcee0a]',
                                FOOTER_BUTTON,
                                isLearning ? 'bg-[#fcee0a] text-black' : FOOTER_IDLE_BUTTON
                            )}
                        >
                            {isLearning && <Check size={16} className="stroke-[3]" />}
                            <span>{t('dictionaryPopup.learning', { defaultValue: 'Aprendiendo' })}</span>
                        </button>

                        {/* Learning Levels Dropdown: Comfortable text size & Apple styling */}
                        {showLearningLevels && (
                            <div className="absolute bottom-full left-0 right-0 mb-2 rounded-2xl shadow-2xl border border-white/10 p-2 flex flex-col gap-1 z-50 bg-[#161619]/95 backdrop-blur-xl">
                                {[1, 2, 3].map((level) => {
                                    // Como en la web: el nivel 4 (casi conocida) se muestra como el nivel 3.
                                    const isCurrent = status === level || (status === 4 && level === 3);
                                    return (
                                        <button
                                            key={level}
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleStatusChange(level);
                                                setShowLearningLevels(false);
                                            }}
                                            className={cn(
                                                'flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-bold transition-colors cursor-pointer text-left',
                                                isCurrent
                                                    ? 'bg-[#fcee0a] text-black shadow-sm'
                                                    : 'hover:bg-white/10 text-zinc-200'
                                            )}
                                        >
                                            <span>Nivel {level}</span>
                                            {isCurrent && <Check size={16} className="stroke-[3]" />}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* 3. Known Word (Electric Neon Lime Green) */}
                    <button
                        type="button"
                        onClick={() => {
                            setShowLearningLevels(false);
                            handleStatusChange(STATUS.KNOWN);
                        }}
                        className={cn(
                            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#39ff14]',
                            FOOTER_BUTTON,
                            isKnown ? 'bg-[#39ff14] text-black' : FOOTER_IDLE_BUTTON
                        )}
                    >
                        {isKnown && <Check size={16} className="stroke-[3]" />}
                        <span>{t('dictionaryPopup.known', { defaultValue: 'Conocida' })}</span>
                    </button>

                    {/* 4. Flashcard Action (Apagado por defecto, se activa en Cyan Neón al hacer hover o seleccionar definición) */}
                    <button
                        type="button"
                        onClick={handleCreateCard}
                        disabled={isCapturing || loading}
                        className={cn(
                            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00f0ff]',
                            FOOTER_BUTTON,
                            savedCardId
                                ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                                : saveIsHighlighted
                                  ? 'bg-[#00f0ff] text-black hover:bg-[#33f3ff]'
                                  : FOOTER_IDLE_BUTTON
                        )}
                    >
                        {isCapturing ? (
                            <Loader2 size={16} className="animate-spin" />
                        ) : savedCardId ? (
                            <>
                                <Check size={16} className="stroke-[2.5]" />
                                <span>{t('dictionaryPopup.saved', { defaultValue: 'Guardada' })}</span>
                            </>
                        ) : (
                            <>
                                <Plus size={16} className="stroke-[2.5]" />
                                <span>{t('dictionaryPopup.addCard', { defaultValue: 'Tarjeta' })}</span>
                            </>
                        )}
                    </button>
                </div>
            </div>
        </>
    );
};
