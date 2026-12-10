/**
 * Pure helpers that clean dictionary entries and merge partial results (local dictionary first,
 * online providers as they arrive, in any order).
 */
import type { UnifiedEntry } from '../../dictionary-adapter';

const stripAnchorMarkers = (value?: string | null) => (value || '').replace(/\[\[\[|\]\]\]/g, '');

export const sanitizeAnchorAwareText = (value?: string | null) =>
    (value || '')
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/\.mw-parser-output[^{}]*\{[^}]*\}/gi, '')
        .replace(/<\/?c[^>]*>/gi, '')
        .replace(/\[(?:\/)?c\]/gi, '')
        .replace(/<[^>]*>/g, '')
        .replace(/\s+/g, ' ')
        .trim();

export const sanitizeText = (value?: string | null) => stripAnchorMarkers(sanitizeAnchorAwareText(value));

export const sanitizeMultiline = (value?: string | null) =>
    (value || '')
        .split('\n')
        .map((line) => sanitizeText(line))
        .filter((line) => line.length > 0)
        .join('\n');

const normalizeMeaningKey = (value?: string | null) =>
    sanitizeMultiline(value || '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/[“”"']/g, '')
        .trim();

const normalizeExampleKey = (value?: string | null) =>
    sanitizeText(value || '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();

const POPUP_POS_RANK_MAP: Record<string, number> = {
    verb: 30,
    noun: 28,
    'proper noun': 27,
    adjective: 26,
    adverb: 25,
    pronoun: 20,
    preposition: 19,
    conjunction: 18,
    determiner: 17,
    article: 16,
    numeral: 15,
    interjection: 14,
    phrase: 13,
    idiom: 12,
    prefix: 8,
    suffix: 7,
    abbreviation: 5,
    acronym: 5,
    initialism: 4,
    symbol: 1,
    letter: 1,
    character: 1,
    'punctuation mark': 1,
    punctuation: 1,
};

const getPosQuality = (pos?: string): number => {
    if (!pos) return 10;
    return POPUP_POS_RANK_MAP[pos.toLowerCase().trim()] ?? 10;
};

const isNoiseDefinition = (meaning?: string | null) => {
    const normalized = normalizeMeaningKey(meaning || '');
    if (!normalized) return true;
    if (/^\d+\s+no definition text(?:\s+sin texto de definición)?$/i.test(normalized)) return true;
    if (normalized === 'no definition text') return true;
    if (normalized === 'sin texto de definición' || normalized === 'sin texto de definicion') return true;
    if (normalized === 'undefined') return true;
    if (/\biso\s*\d{3}(?:-\d+)?\b/i.test(normalized)) return true;
    if (/\b(?:language|country|currency)\s+code\s+for\b/i.test(normalized)) return true;
    if (/\bcódigo\s+de\s+(?:idioma|lengua|país|moneda)\b/i.test(normalized)) return true;
    if (/\b(?:iata|icao)\s+(?:airport\s+)?code\b/i.test(normalized)) return true;
    if (normalized.includes('.mw-parser-output') || /\{[a-z\-]+:[^}]+\}/.test(normalized)) return true;
    return false;
};

const mergeDefinitionLists = (
    primary: UnifiedEntry['definitions'],
    secondary: UnifiedEntry['definitions']
): UnifiedEntry['definitions'] => {
    const merged: UnifiedEntry['definitions'] = [];
    const byMeaning = new Map<string, number>();

    const mergeInto = (def: UnifiedEntry['definitions'][number]) => {
        if (!def) return;
        if (isNoiseDefinition(def.meaning)) return;

        const normalized = normalizeMeaningKey(def.meaning);
        if (!normalized) return;

        const normalizedExamples = (def.examples || []).filter((example) => {
            const key = normalizeExampleKey(example.sentence);
            return key.length > 0;
        });

        const existingIndex = byMeaning.get(normalized);
        if (existingIndex === undefined) {
            byMeaning.set(normalized, merged.length);
            merged.push({
                ...def,
                meaning: sanitizeMultiline(def.meaning),
                examples: normalizedExamples,
                synonyms: Array.from(new Set((def.synonyms || []).filter(Boolean))),
                antonyms: Array.from(new Set((def.antonyms || []).filter(Boolean))),
                index: merged.length + 1,
            });
            return;
        }

        const existing = merged[existingIndex];
        const existingExampleKeys = new Set(
            (existing.examples || []).map((example) => normalizeExampleKey(example.sentence)).filter(Boolean)
        );
        const extraExamples = normalizedExamples.filter(
            (example) => !existingExampleKeys.has(normalizeExampleKey(example.sentence))
        );

        merged[existingIndex] = {
            ...existing,
            context: existing.context || def.context,
            synonyms: Array.from(new Set([...(existing.synonyms || []), ...(def.synonyms || [])].filter(Boolean))),
            antonyms: Array.from(new Set([...(existing.antonyms || []), ...(def.antonyms || [])].filter(Boolean))),
            examples: [...(existing.examples || []), ...extraExamples],
        };
    };

    (primary || []).forEach(mergeInto);
    (secondary || []).forEach(mergeInto);

    return merged.map((def, idx) => ({
        ...def,
        index: idx + 1,
    }));
};

export const sanitizeEntryDefinitions = (candidate: UnifiedEntry | null): UnifiedEntry | null => {
    if (!candidate) {
        return null;
    }

    const normalizedDefinitions = mergeDefinitionLists(candidate.definitions || [], []);
    const hasRenderableMetadata =
        (candidate.linguisticData?.length ?? 0) > 0 ||
        (candidate.badges?.length ?? 0) > 0 ||
        (candidate.translations?.length ?? 0) > 0 ||
        !!candidate.phonetic ||
        !!candidate.audio;

    if (normalizedDefinitions.length === 0 && !hasRenderableMetadata) {
        return null;
    }

    return {
        ...candidate,
        definitions: normalizedDefinitions,
    };
};

/**
 * Merges a partial result into what the popup already shows. Order independent: the local dictionary
 * result and each online provider batch may arrive in any order and none of them is ever lost.
 * `batch` is sanitized here; the first argument is assumed to be already clean (or null).
 * The better part of speech wins the primary slot; otherwise `prev` stays primary.
 * With `keepPrimaryPos` (`prev` came from the local dictionary) the local part of speech always stays primary over
 * online data, as long as it has one.
 */
export const mergeEntryBatch = (
    prev: UnifiedEntry | null,
    batch: UnifiedEntry | null,
    options: { keepPrimaryPos?: boolean } = {}
): UnifiedEntry | null => {
    const cleanBatch = sanitizeEntryDefinitions(batch);
    if (!cleanBatch) {
        return prev;
    }
    if (!prev) {
        return cleanBatch;
    }

    const lockPrimary = !!options.keepPrimaryPos && !!prev.partOfSpeech;
    const preferBatchAsPrimary =
        !lockPrimary && getPosQuality(cleanBatch.partOfSpeech) > getPosQuality(prev.partOfSpeech);

    const mergedDefinitions = preferBatchAsPrimary
        ? mergeDefinitionLists(cleanBatch.definitions || [], prev.definitions || [])
        : mergeDefinitionLists(prev.definitions || [], cleanBatch.definitions || []);

    const rowKey = (item: { key?: string; label?: string; value: unknown }) =>
        `${sanitizeText(item.key || item.label).toLowerCase()}::${sanitizeMultiline(`${item.value}`).toLowerCase()}`;

    const mergedLinguistic = [...(prev.linguisticData || [])];
    const seenLinguisticRows = new Set(mergedLinguistic.map(rowKey));
    for (const item of cleanBatch.linguisticData || []) {
        const key = rowKey(item);
        if (!seenLinguisticRows.has(key)) {
            seenLinguisticRows.add(key);
            mergedLinguistic.push(item);
        }
    }

    const mergedBadges = [...(prev.badges || [])];
    for (const badge of cleanBatch.badges || []) {
        const exists = mergedBadges.some(
            (existing) =>
                existing.type === badge.type &&
                sanitizeText(existing.label).toLowerCase() === sanitizeText(badge.label).toLowerCase()
        );
        if (!exists) {
            mergedBadges.push(badge);
        }
    }

    const mergedTranslations = Array.from(
        new Set([...(prev.translations || []), ...(cleanBatch.translations || [])])
    ).filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

    const bestPartOfSpeech = preferBatchAsPrimary
        ? cleanBatch.partOfSpeech || prev.partOfSpeech
        : prev.partOfSpeech || cleanBatch.partOfSpeech;

    return {
        ...prev,
        partOfSpeech: bestPartOfSpeech,
        definitions: mergedDefinitions,
        audio: prev.audio || cleanBatch.audio,
        phonetic: prev.phonetic || cleanBatch.phonetic,
        phoneticLabel: prev.phoneticLabel || cleanBatch.phoneticLabel,
        translations: mergedTranslations.length > 0 ? mergedTranslations : undefined,
        linguisticData: mergedLinguistic,
        badges: mergedBadges,
    };
};
