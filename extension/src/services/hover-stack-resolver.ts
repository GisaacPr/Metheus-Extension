import type { SettingsProvider } from '@metheus/common/settings';
import { getMetheusDictionaryService } from './metheus-dictionary';
import { normalizeAndMergeEntries, tokenizeText } from '../ui/dictionary-adapter';
import { analyzeLexicalUnit } from './lexical-analysis';
import { resolveSenseRanking } from './sense-ranking';
import type { HoverSenseCandidate } from './language-intelligence';
import type { HoverContextCacheEntry, HoverLexemeCacheEntry } from './db/dictionary-db';
import { getTranslationCache, putTranslationCache } from './translation-cache-store';
import {
    getCachedPhraseTranslation,
    normalizeLanguageCode,
    normalizePhraseText,
    persistPhraseTranslation,
    sanitizeCacheText,
} from './language-cache';
import { translateWithExtensionProviders } from './browser-translation';
import { rankSensesByCues } from './sense-cues';
import { traceStart } from './dictionary-trace';

export interface HoverStackResolution {
    bestTranslation: string;
    alternatives: string[];
    orderedCandidates: string[];
}

const stripAnchorMarkers = (value?: string | null): string => (value || '').replace(/\[\[\[|\]\]\]/g, '');

const sanitizeAnchorAwareText = (value?: string | null): string =>
    sanitizeCacheText(value)
        .replace(/<\/?c[^>]*>/gi, ' ')
        .replace(/\[(?:\/)?c\]/gi, ' ')
        .trim();

const sanitizeText = (value?: string | null): string => stripAnchorMarkers(sanitizeAnchorAwareText(value));

const normalizeLookupWord = (value?: string | null): string =>
    sanitizeText(value || '')
        .replace(/[.,!?;:()]/g, '')
        .trim();

const uniqueNonEmpty = (items: Array<string | null | undefined>) =>
    Array.from(new Set(items.map((item) => sanitizeText(item)).filter(Boolean)));

const isSameWord = (a: string, b: string) => sanitizeText(a).toLowerCase() === sanitizeText(b).toLowerCase();

const isTranslationCandidate = (value: string, sourceWord: string): boolean => {
    const clean = sanitizeText(value);
    return Boolean(clean) && !isSameWord(clean, sourceWord);
};

const buildAnchoredContextText = (contextText: string, lookupWord: string): string => {
    const cleanContext = sanitizeText(contextText);
    const cleanLookup = sanitizeText(lookupWord);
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

    const match = cleanText.match(/\[ln\]\s*([^[\]]{1,80}?)\s*\[\/ln\]/i);
    return match?.[1] ? sanitizeText(match[1]) : null;
};

const extractLocalSynonyms = (definitions: Array<{ synonyms?: string[] }>): string[] =>
    uniqueNonEmpty((definitions || []).flatMap((definition) => definition.synonyms || [])).slice(0, 6);

const buildExamples = (definitions: Array<{ examples?: Array<{ sentence: string }> }>): string[] =>
    uniqueNonEmpty(
        (definitions || []).flatMap((definition) => (definition.examples || []).map((example) => example.sentence))
    ).slice(0, 3);

const buildLexemeKey = (sourceLanguage: string, targetLanguage: string, lookupText: string) =>
    `${normalizeLanguageCode(sourceLanguage)}:${normalizeLanguageCode(targetLanguage)}:${normalizeLookupWord(lookupText)}`;

const buildContextKey = (sourceLanguage: string, targetLanguage: string, lookupText: string, contextText: string) =>
    `${buildLexemeKey(sourceLanguage, targetLanguage, lookupText)}:${normalizePhraseText(contextText)}`;

const rankDefinitionsByContext = (definitions: any[], contextText: string, language: string) => {
    if (!definitions || definitions.length <= 1 || !contextText) {
        return definitions || [];
    }

    const contextTokens = tokenizeText(contextText, language)
        .filter((token) => token.isWord)
        .map((token) => token.text.toLowerCase())
        .filter(Boolean);

    if (contextTokens.length === 0) {
        return definitions;
    }

    return rankSensesByCues(definitions, contextTokens);
};

async function translateCachedText(
    sourceLanguage: string,
    targetLanguage: string,
    text: string,
    sourceFingerprint: string
): Promise<string | null> {
    const cleanText = sanitizeText(text);
    if (!cleanText) {
        return null;
    }

    if (normalizeLanguageCode(sourceLanguage) === normalizeLanguageCode(targetLanguage)) {
        return cleanText;
    }

    const cached = await getCachedPhraseTranslation(sourceLanguage, targetLanguage, cleanText, sourceFingerprint);
    if (cached?.translatedText) {
        return cached.translatedText;
    }

    const translated = await translateWithExtensionProviders(cleanText, targetLanguage, sourceLanguage);
    if (!translated.translated) {
        return null;
    }

    // Bookkeeping: a failing or slow cache write never delays or loses a translation we already have.
    void persistPhraseTranslation({
        sourceLanguage,
        targetLanguage,
        text: cleanText,
        translatedText: translated.translated,
        sourceFingerprint,
        sourceScope: 'private-local',
    }).catch(() => undefined);

    return translated.translated;
}

function buildSenseCandidates(params: {
    orderedSeed: string[];
    meaning: string;
    examples: string[];
    lemma?: string | null;
    matchedVariant?: string | null;
    pos?: string | null;
    localTranslations: string[];
    translatedSynonyms: string[];
}): HoverSenseCandidate[] {
    const candidates = new Map<string, HoverSenseCandidate>();
    const localSet = new Set(params.localTranslations.map((item) => sanitizeText(item)));
    const synonymSet = new Set(params.translatedSynonyms.map((item) => sanitizeText(item)));

    for (const [index, translation] of params.orderedSeed.entries()) {
        const normalized = sanitizeText(translation);
        if (!normalized) {
            continue;
        }

        const key = normalized.toLowerCase();
        const source: HoverSenseCandidate['source'] = localSet.has(normalized)
            ? 'local-translation'
            : synonymSet.has(normalized)
              ? 'translated-synonym'
              : 'cached-lexeme';

        if (!candidates.has(key)) {
            candidates.set(key, {
                senseKey: `${source}:${key}:${index}`,
                translation: normalized,
                meaning: params.meaning,
                shortDefinition: params.meaning,
                translations: [normalized],
                examples: params.examples,
                source,
                lemma: params.lemma || null,
                matchedVariant: params.matchedVariant || null,
                pos: params.pos || null,
            });
        }
    }

    return Array.from(candidates.values());
}

/** Languages used by the hover tooltip. Read straight from storage: `ln_cached_*` are not SettingsProvider keys. */
interface HoverLanguageSettings {
    studyLanguage: string;
    nativeLanguage: string;
}

let languageSettingsCache: { at: number; value: HoverLanguageSettings } | null = null;
const LANGUAGE_SETTINGS_TTL_MS = 15_000;
const LANGUAGE_SETTING_KEYS = [
    'metheusTargetLanguage',
    'language',
    'ln_cached_native_language',
    'ln_cached_interface_language',
];
let languageSettingsWatched = false;

/**
 * The 15 s TTL only bounds how stale the languages can be if the storage event never arrives; a language change
 * (also through a settings profile switch, where keys are profile-prefixed) takes effect on the very next hover.
 */
function watchLanguageSettings(): void {
    if (languageSettingsWatched) return;
    try {
        const onChanged = typeof browser !== 'undefined' ? browser.storage?.onChanged : undefined;
        if (!onChanged?.addListener) return;
        languageSettingsWatched = true;
        onChanged.addListener((changes, area) => {
            if (area !== 'local') return;
            const touched = Object.keys(changes).some(
                (key) => /rofile/.test(key) || LANGUAGE_SETTING_KEYS.some((name) => key === name || key.endsWith(name))
            );
            if (touched) languageSettingsCache = null;
        });
    } catch {
        // No storage events here: the TTL is the fallback.
    }
}

// Resolutions already computed in this page: repeated hovers cost nothing (no IPC, no IndexedDB).
const contextResolutionCache = new Map<string, HoverStackResolution>();
const CONTEXT_CACHE_MAX = 300;
const rememberResolution = (key: string, resolution: HoverStackResolution) => {
    contextResolutionCache.delete(key);
    contextResolutionCache.set(key, resolution);
    if (contextResolutionCache.size > CONTEXT_CACHE_MAX) {
        const oldest = contextResolutionCache.keys().next().value;
        if (oldest !== undefined) contextResolutionCache.delete(oldest);
    }
};

export function resetHoverResolverCaches(): void {
    languageSettingsCache = null;
    contextResolutionCache.clear();
    languageSettingsWatched = false;
}

async function readHoverLanguageSettings(settingsProvider: SettingsProvider): Promise<HoverLanguageSettings> {
    watchLanguageSettings();
    const now = Date.now();
    if (languageSettingsCache && now - languageSettingsCache.at < LANGUAGE_SETTINGS_TTL_MS) {
        return languageSettingsCache.value;
    }

    const [settings, cached] = await Promise.all([
        settingsProvider.get(['metheusTargetLanguage', 'language']),
        (async () => {
            try {
                return (await browser.storage.local.get([
                    'ln_cached_native_language',
                    'ln_cached_interface_language',
                ])) as Record<string, unknown>;
            } catch {
                return {} as Record<string, unknown>;
            }
        })(),
    ]);

    const asString = (value: unknown) => (typeof value === 'string' ? value : '');
    const value: HoverLanguageSettings = {
        studyLanguage: normalizeLanguageCode(settings.metheusTargetLanguage || 'en'),
        nativeLanguage: normalizeLanguageCode(
            asString(cached.ln_cached_native_language) ||
                settings.language ||
                asString(cached.ln_cached_interface_language) ||
                'en'
        ),
    };
    languageSettingsCache = { at: now, value };
    return value;
}

const cachedContextToResolution = (cached: {
    bestCandidate: string;
    orderedCandidates?: string[];
}): HoverStackResolution => ({
    bestTranslation: cached.bestCandidate,
    alternatives: (cached.orderedCandidates || []).filter(Boolean).slice(1, 4),
    orderedCandidates: (cached.orderedCandidates || []).filter(Boolean).slice(0, 5),
});

export const sameHoverResolution = (a: HoverStackResolution, b: HoverStackResolution) =>
    a.bestTranslation === b.bestTranslation && a.alternatives.join('|') === b.alternatives.join('|');

/**
 * Collects dictionary entries for the first lookup variant that has any.
 * Variants (case/lemma) x languages are queried in parallel, but the first variant in priority order wins.
 */
export async function lookupFirstVariant(
    dictionaryService: Pick<ReturnType<typeof getMetheusDictionaryService>, 'lookup'>,
    variants: string[],
    languages: string[]
): Promise<{ entries: any[]; variant: string } | null> {
    // Dictionary keys are case-insensitive, so "Run", "run" and "RUN" are one lookup.
    const unique = Array.from(new Map(variants.map((variant) => [variant.trim().toLowerCase(), variant])).values());
    const perVariant = await Promise.all(
        unique.map(async (variant) => {
            const perLanguage = await Promise.all(
                languages.map((language) =>
                    dictionaryService
                        .lookup(variant, language, undefined, { skipBlockingOnline: true })
                        .catch(() => null)
                )
            );
            const collected: any[] = [];
            for (const result of perLanguage) {
                if (!result) continue;
                if (result.allEntries && result.allEntries.length > 0) {
                    collected.push(...result.allEntries);
                } else if (result.found && result.entry) {
                    collected.push(result.entry);
                }
            }
            return { variant, entries: collected };
        })
    );
    return perVariant.find((item) => item.entries.length > 0) ?? null;
}

/**
 * Resolves the hover tooltip for a word in a sentence.
 *
 * Progressive: `onPartial` fires as soon as something useful is known (cache / local translation / the
 * word's own translation); the returned promise resolves with the context-aware final ranking. The caller
 * decides whether the hover is still current before painting either.
 */
export async function resolveHoverStack(
    settingsProvider: SettingsProvider,
    params: {
        word: string;
        contextText: string;
        sourceLanguage?: string;
        targetLanguage?: string;
    },
    onPartial?: (resolution: HoverStackResolution) => void
): Promise<HoverStackResolution | null> {
    const lookupWord = normalizeLookupWord(params.word);
    const contextText = sanitizeText(params.contextText);
    if (!lookupWord) {
        return null;
    }

    const endTrace = traceStart(`hover resolve '${lookupWord}'`);
    const languages = await readHoverLanguageSettings(settingsProvider);
    const sourceLanguage = normalizeLanguageCode(params.sourceLanguage || languages.studyLanguage);
    const targetLanguage = normalizeLanguageCode(params.targetLanguage || languages.nativeLanguage);

    const contextKey = buildContextKey(sourceLanguage, targetLanguage, lookupWord, contextText);
    const memoryHit = contextResolutionCache.get(contextKey);
    if (memoryHit) {
        endTrace();
        return memoryHit;
    }

    const lexemeKey = buildLexemeKey(sourceLanguage, targetLanguage, lookupWord);
    const lexical = analyzeLexicalUnit({
        text: lookupWord,
        language: sourceLanguage,
        contextText,
    });

    const dictionaryService = getMetheusDictionaryService(settingsProvider);
    const languageOrder = Array.from(new Set([sourceLanguage, languages.studyLanguage])).filter(Boolean);

    // Persistent caches and the dictionary are independent: ask them together instead of one after the other.
    const [cachedContext, cachedLexeme, dictionaryHit] = await Promise.all([
        getTranslationCache<HoverContextCacheEntry>('hoverContextCache', contextKey),
        getTranslationCache<HoverLexemeCacheEntry>('hoverLexemeCache', lexemeKey),
        lookupFirstVariant(
            dictionaryService,
            lexical.lookupVariants.length > 0 ? lexical.lookupVariants : [lookupWord],
            languageOrder
        ),
    ]);

    if (cachedContext?.bestCandidate) {
        const resolution = cachedContextToResolution(cachedContext);
        rememberResolution(contextKey, resolution);
        endTrace();
        return resolution;
    }

    let mergedEntry: any = null;
    let matchedVariant: string | null = null;
    if (dictionaryHit) {
        mergedEntry = normalizeAndMergeEntries(dictionaryHit.entries as any);
        matchedVariant = dictionaryHit.variant;
    }

    if (!mergedEntry) {
        endTrace();
        if (cachedLexeme?.orderedCandidates?.length) {
            return {
                bestTranslation: cachedLexeme.orderedCandidates[0],
                alternatives: cachedLexeme.orderedCandidates.slice(1, 4),
                orderedCandidates: cachedLexeme.orderedCandidates.slice(0, 5),
            };
        }

        // Not in any local dictionary (language not installed, rare word, name): fall back to the plain translation
        // of the word instead of showing nothing.
        const plain = sanitizeText(
            await translateCachedText(sourceLanguage, targetLanguage, lookupWord, 'hover-stack').catch(() => null)
        );
        if (plain && isTranslationCandidate(plain, lookupWord)) {
            const fallback: HoverStackResolution = {
                bestTranslation: plain,
                alternatives: [],
                orderedCandidates: [plain],
            };
            rememberResolution(contextKey, fallback);
            return fallback;
        }

        return null;
    }

    const rankedDefinitions = rankDefinitionsByContext(
        mergedEntry.definitions || [],
        contextText,
        mergedEntry.language || sourceLanguage
    );
    const bestMeaning = sanitizeText(rankedDefinitions[0]?.meaning || '');
    const examples = buildExamples(rankedDefinitions);
    const pos = mergedEntry.badges?.find((badge: any) => badge.type === 'pos')?.label || null;

    const localTranslations = uniqueNonEmpty(mergedEntry.translations || []).slice(0, 4);
    const localSynonyms = extractLocalSynonyms(rankedDefinitions);

    // Every translation request goes out at once (they used to run word -> context -> anchored context,
    // three network round trips in sequence before anything was shown).
    const anchoredContext = contextText ? buildAnchoredContextText(contextText, lookupWord) : '';
    const wordTask = translateCachedText(sourceLanguage, targetLanguage, lookupWord, 'hover-stack');
    const synonymTasks = localSynonyms.map((text) =>
        translateCachedText(sourceLanguage, targetLanguage, text, 'hover-stack')
    );
    const contextTask = contextText
        ? translateCachedText(sourceLanguage, targetLanguage, contextText, 'hover-context-v2')
        : Promise.resolve(null);
    const anchoredTask =
        anchoredContext && anchoredContext !== contextText
            ? translateCachedText(sourceLanguage, targetLanguage, anchoredContext, 'hover-context-anchored-v3')
            : null;

    // Early paint: the first thing we can say without waiting for the sentence translations.
    let partial: HoverStackResolution | null = null;
    const emitPartial = (seed: string[]) => {
        const ordered = seed.slice(0, 5);
        if (ordered.length === 0 || !onPartial) return;
        partial = { bestTranslation: ordered[0], alternatives: ordered.slice(1, 4), orderedCandidates: ordered };
        onPartial(partial);
    };
    const earlySeed = uniqueNonEmpty([...localTranslations, ...(cachedLexeme?.orderedCandidates || [])]).filter(
        (text) => isTranslationCandidate(text, lookupWord)
    );
    if (earlySeed.length > 0) {
        emitPartial(earlySeed);
    } else {
        const translatedWordEarly = await wordTask.catch(() => null);
        emitPartial(uniqueNonEmpty([translatedWordEarly]).filter((text) => isTranslationCandidate(text, lookupWord)));
    }

    const [translatedWord, translatedContext, anchoredTranslatedRaw, ...translatedSynonymsRaw] = await Promise.all([
        wordTask.catch(() => null),
        contextTask.catch(() => null),
        anchoredTask ? anchoredTask.catch(() => null) : Promise.resolve(null),
        ...synonymTasks.map((task) => task.catch(() => null)),
    ]);
    const translatedSynonyms = translatedSynonymsRaw.filter((value): value is string => Boolean(value));
    const anchoredTranslatedContext = anchoredTask ? anchoredTranslatedRaw : translatedContext;
    const anchoredContextCandidate = extractQuotedTranslation(anchoredTranslatedContext);

    const orderedSeed = uniqueNonEmpty([
        ...localTranslations,
        anchoredContextCandidate,
        ...(cachedLexeme?.orderedCandidates || []),
        translatedWord,
        ...translatedSynonyms,
    ]).filter((text) => isTranslationCandidate(text, lookupWord));

    const senseCandidates = buildSenseCandidates({
        orderedSeed,
        meaning: bestMeaning,
        examples,
        lemma: lexical.lemma,
        matchedVariant,
        pos,
        localTranslations,
        translatedSynonyms,
    });

    const resolution = resolveSenseRanking({
        candidates: senseCandidates,
        sourceLanguage,
        translatedContext: anchoredTranslatedContext || translatedContext,
        preferredPos: pos,
        localTranslationSet: localTranslations,
        usedLemma: Boolean(lexical.lemma && matchedVariant === lexical.lemma),
    });

    const orderedCandidates = uniqueNonEmpty(
        (resolution?.orderedCandidates || senseCandidates).flatMap((candidate) => [
            candidate.translation,
            ...(candidate.translations || []),
        ])
    )
        .filter((text) => isTranslationCandidate(text, lookupWord))
        .slice(0, 5);

    endTrace();
    if (orderedCandidates.length === 0) {
        return partial;
    }

    const bestTranslation = orderedCandidates[0];
    const alternatives = orderedCandidates.slice(1, 4);
    const now = Date.now();
    const final: HoverStackResolution = { bestTranslation, alternatives, orderedCandidates };
    rememberResolution(contextKey, final);

    // Persisting is bookkeeping: it must not delay the tooltip.
    void putTranslationCache('hoverLexemeCache', { key: lexemeKey, orderedCandidates, bestMeaning, updatedAt: now });
    void putTranslationCache('hoverContextCache', {
        key: contextKey,
        orderedCandidates,
        bestCandidate: bestTranslation,
        confidence: resolution?.confidence || 'medium',
        updatedAt: now,
    });

    return final;
}
