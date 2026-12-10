import { DictionaryEntry } from '../services/metheus-dictionary';
import { segmentJapanese, splitElisions } from '@metheus/common/l-plus-one';
import { JA_LEXICON } from '@metheus/common/l-plus-one/ja-lexicon';

export interface UnifiedEntry {
    id: string;
    word: string;
    phonetic?: string;
    phoneticLabel?: string; // e.g., "IPA", "Pinyin", "Romaji"

    // Core badges
    badges: {
        type: 'pos' | 'level' | 'frequency' | 'other';
        label: string;
        color?: string; // Optional hint for UI
    }[];

    // Data for Metadata Tab
    linguisticData: {
        label: string;
        value: string | number;
        key: string;
    }[];

    // Normalized Definitions
    definitions: {
        index: number;
        meaning: string;
        context?: string;
        /** Dictionary v2, per sense: part of speech, register, domain, translations by language and cue words. */
        partOfSpeech?: string;
        register?: string;
        domain?: string;
        translations?: Record<string, string>;
        cues?: string[];
        /** The sense belongs to another word, found because the written one is a form of it ("left" -> leave). */
        viaForm?: boolean;
        synonyms: string[];
        antonyms: string[];
        examples: {
            sentence: string;
            translation?: string;
            grammarNote?: string;
            collocations: string[];
        }[];
    }[];

    language: string; // 'en', 'es', 'zh', etc.
    source?: 'local' | 'api' | 'cache';
    audio?: string;
    translations?: string[]; // Top level translations of the word itself
    partOfSpeech?: string;
    cefr?: string;
    frequency?: number;
}

function toTitleLabel(rawKey: string): string {
    return rawKey
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

function toMetadataValue(value: unknown): string | number | undefined {
    if (value === null || value === undefined) {
        return undefined;
    }

    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }

    if (typeof value === 'string') {
        const normalized = value.replace(/\s+/g, ' ').trim();
        return normalized.length > 0 ? normalized : undefined;
    }

    if (typeof value === 'boolean') {
        return value ? 'Yes' : 'No';
    }

    if (Array.isArray(value)) {
        const normalized = value
            .map((item) => toMetadataValue(item))
            .filter((item): item is string | number => item !== undefined)
            .map((item) => String(item).trim())
            .filter((item) => item.length > 0);

        if (normalized.length === 0) {
            return undefined;
        }

        return normalized.join(', ');
    }

    return undefined;
}

/**
 * Tokenizes text into an array of { text: string, isWord: boolean } objects.
 * Uses Intl.Segmenter for robust, language-aware segmentation (supports CJK).
 */
export function tokenizeText(text: string, language: string = 'en'): { text: string; isWord: boolean }[] {
    if (!text) return [];

    try {
        // Use native Intl.Segmenter
        // @ts-ignore
        const segmenter = new Intl.Segmenter(language, { granularity: 'word' });
        // @ts-ignore
        const segments = segmenter.segment(text);
        const tokens: { text: string; isWord: boolean }[] = [];

        // @ts-ignore
        for (const segment of segments) {
            const isWord =
                segment.isWordLike !== undefined
                    ? segment.isWordLike
                    : /[a-zA-Z0-9À-ÿ\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(segment.segment);

            tokens.push({
                text: segment.segment,
                isWord,
            });
        }
        return segmentJapanese(splitElisions(tokens, language), language, JA_LEXICON);
    } catch (e) {
        // Fallback
        const parts = text.split(/([a-zA-Z0-9À-ÿ]+)/g);
        return parts
            .map((token) => {
                if (!token) return null;
                const isWord = /[a-zA-Z0-9À-ÿ]/.test(token);
                return { text: token, isWord };
            })
            .filter((t): t is { text: string; isWord: boolean } => t !== null);
    }
}

/**
 * Normalizes raw dictionary data (optimized, legacy, or mixed) into a clean UI-ready structure.
 * This acts as an Anti-Corruption Layer between chaotic optimized JSONs and the UI.
 */
function normalizeEntry(raw: DictionaryEntry): UnifiedEntry {
    const entry = raw as any; // Allow relaxed access for dynamic audit keys
    const entryData = entry.d && typeof entry.d === 'object' && !Array.isArray(entry.d) ? entry.d : entry;

    // 1. Resolve Headword
    const word =
        entryData.w || entry.w || entryData.word || entry.word || entryData.entry_word || entry.entry_word || 'Unknown';

    // 2. Resolve Phonetic
    // Priority: IPA (European) > Pinyin (CN) > Kana/Romaji (JP) > Others
    let phonetic =
        entry.phonetic ||
        entryData.phonetic ||
        entry.ipa ||
        entryData.ipa ||
        entry.r ||
        entryData.r ||
        entry.py ||
        entryData.py ||
        entry.kana ||
        entryData.kana;
    let phoneticLabel = 'IPA';

    // Helper to safely get the linguistic data object
    const langData =
        (typeof entry.lang === 'object' && entry.lang !== null ? entry.lang : undefined) ||
        (typeof entry.language_specific_data === 'object' && entry.language_specific_data !== null
            ? entry.language_specific_data
            : undefined) ||
        (typeof entry.langData === 'object' && entry.langData !== null ? entry.langData : undefined) ||
        (typeof entryData.lang === 'object' && entryData.lang !== null ? entryData.lang : undefined);

    if (!phonetic && langData) {
        if (langData.py) {
            phonetic = langData.py;
            phoneticLabel = 'Pinyin';
        } else if (langData.kana || langData.kana_equivalents) {
            phonetic = langData.kana || langData.kana_equivalents;
            phoneticLabel = 'Kana';
        } else if (langData.romanization) {
            phonetic = langData.romanization;
            phoneticLabel = 'Romanization';
        } else if (langData.zh_py) {
            phonetic = langData.zh_py;
            phoneticLabel = 'Pinyin';
        }
    }

    // Fallback path specifically for "pron" object seen in some legacy/mixed data
    if (!phonetic && (entry.pron?.romanization || entryData.pron?.romanization)) {
        phonetic = entry.pron?.romanization || entryData.pron?.romanization;
        phoneticLabel = 'Romanization';
    }

    // 3. Resolve Badges (POS, Level, Frequency)
    const badges: UnifiedEntry['badges'] = [];

    // Part of Speech
    const pos =
        entry.partOfSpeech ||
        entryData.partOfSpeech ||
        entry.pos ||
        entryData.pos ||
        entry.part_of_speech ||
        entryData.part_of_speech;
    if (pos && typeof pos === 'string' && pos.toLowerCase() !== 'unknown') {
        badges.push({ type: 'pos', label: pos });
    }

    // Level (CEFR, HSK, JLPT)
    const level =
        entry.cefr ||
        entryData.cefr ||
        entry.lvl ||
        entryData.lvl ||
        entry.l ||
        entryData.l ||
        entry.cefr_level ||
        entry.level ||
        langData?.hsk ||
        langData?.jlpt;
    if (level) {
        badges.push({ type: 'level', label: String(level) });
    }

    // Frequency
    const freq =
        entry.frequency ??
        entryData.frequency ??
        entry.f ??
        entryData.f ??
        entry.freq ??
        entryData.freq ??
        entry.rank ??
        entryData.rank;
    if (freq !== undefined && freq !== null && `${freq}`.trim().length > 0) {
        const label = typeof freq === 'number' ? `Top ${freq}` : freq;
        badges.push({ type: 'frequency', label: label.toString() });
    }

    // 4. Resolve Metadata (Linguistic Details)
    // Flatten attributes from 'lang' object
    const linguisticData: UnifiedEntry['linguisticData'] = [];
    const seenMetadataKeys = new Set<string>();

    const pushMetadata = (key: string, label: string, value: unknown) => {
        const normalizedValue = toMetadataValue(value);
        if (normalizedValue === undefined) {
            return;
        }
        if (seenMetadataKeys.has(key)) {
            return;
        }

        seenMetadataKeys.add(key);
        linguisticData.push({
            label,
            value: normalizedValue,
            key,
        });
    };

    if (langData) {
        if (Array.isArray(langData)) {
            // Already mapped array
            langData.forEach((item: any) => {
                const key = String(item?.key || item?.label || `meta_${linguisticData.length + 1}`);
                const label = String(item?.label || toTitleLabel(key));
                pushMetadata(key, label, item?.value);
            });
        } else {
            // Object map
            const metadataMap: Record<string, string> = {
                strk: 'Strokes',
                stroke_count: 'Strokes',
                rad: 'Radical',
                radical: 'Radical',
                tone: 'Tones',
                tone_number: 'Tones',
                scr: 'Script',
                wazn: 'Weight',
                root: 'Root',
                root_letters: 'Root',
                cases: 'Cases',
                gender: 'Gender',
                aspect: 'Aspect',
                hanja: 'Hanja',
                onyomi: 'On Reading',
                on: 'On Reading',
                kunyomi: 'Kun Reading',
                kun: 'Kun Reading',
                kana: 'Reading',
                romaji: 'Romaji',
                hsk: 'HSK Level',
                jlpt: 'JLPT Level',
                py: 'Pinyin',
                zh_py: 'Pinyin',
                pym: 'Pinyin (Marks)',
                pyn: 'Pinyin (Numbers)',
                hrk: 'Vocalization',
                devanagari: 'Devanagari',
                postpositions: 'Postpositions',
                postpositions_notes: 'Postpositions Notes',
                copula_omission_notes: 'Copula Omission',
                vowel_harmony: 'Vowel Harmony',
                pol: 'Politeness Level',
                declension: 'Declension',
                conjugation: 'Conjugation',
            };

            Object.keys(langData).forEach((key) => {
                const label = metadataMap[key];
                if (label) {
                    pushMetadata(key, label, langData[key]);
                }
            });

            // Keep extra language metadata keys instead of dropping them.
            Object.keys(langData).forEach((key) => {
                if (metadataMap[key]) {
                    return;
                }

                const rawValue = langData[key];
                if (typeof rawValue === 'object' && rawValue !== null && !Array.isArray(rawValue)) {
                    return;
                }
                pushMetadata(key, toTitleLabel(key), rawValue);
            });
        }
    }

    if (entry.register) {
        pushMetadata('register', 'Register', entry.register);
    }

    // The word was found through one of its forms ("went" -> go): keep what was actually written visible.
    if (entry.formOf && String(entry.formOf).toLowerCase() !== String(word).toLowerCase()) {
        pushMetadata('form_of', 'Form', entry.formOf);
    }

    // Keep core high-value metrics in Details as well.
    if (pos && typeof pos === 'string' && pos.toLowerCase() !== 'unknown') {
        pushMetadata('part_of_speech', 'Part of Speech', pos);
    }

    if (level !== undefined && level !== null && `${level}`.trim().length > 0) {
        pushMetadata('cefr', 'CEFR / Level', level);
    }

    if (freq !== undefined && freq !== null && `${freq}`.trim().length > 0) {
        pushMetadata('frequency', 'Frequency', freq);
    }

    if (phonetic) {
        pushMetadata('phonetic', phoneticLabel || 'Phonetic', phonetic);
    }

    // Preserve additional scalar top-level metadata keys from local dictionaries.
    const ignoredTopLevel = new Set([
        'id',
        'w',
        'word',
        'entry_word',
        'd',
        'definitions',
        'examples',
        'pos',
        'part_of_speech',
        'lvl',
        'l',
        'cefr',
        'cefr_level',
        'level',
        'frequency',
        'f',
        'freq',
        'rank',
        'frequency_rank',
        'word_rank',
        'lang',
        'langData',
        'language_specific_data',
        'linguisticData',
        'register',
        'ipa',
        'phonetic',
        'phoneticLabel',
        'pron',
        'audio',
        'translations',
        'source',
        'language',
        'lem',
        'formOf',
        'src',
    ]);

    const extraIgnoredKeys = new Set(['rel', 'ex', 's', 'examples', 'ctx', 'context', 'm', 'meaning', 'definition']);

    Object.keys(entryData).forEach((key) => {
        if (ignoredTopLevel.has(key) || extraIgnoredKeys.has(key) || /^\d+$/.test(key)) {
            return;
        }
        const rawValue = entryData[key];
        if (typeof rawValue === 'object' && rawValue !== null && !Array.isArray(rawValue)) {
            return;
        }

        pushMetadata(key, toTitleLabel(key), rawValue);
    });

    // 5. Resolve Definitions
    const definitions: UnifiedEntry['definitions'] = [];
    const viaForm = !!entry.formOf && String(entry.formOf).toLowerCase() !== String(word).toLowerCase();
    const rawDefs = entry.d || entry.definitions || [];

    // Map raw definitions
    if (Array.isArray(rawDefs)) {
        rawDefs.forEach((d: any, index: number) => {
            let rawMeaning = '';
            let context = undefined;
            let synonyms: string[] = [];
            let antonyms: string[] = [];
            let exList: any[] = [];
            const sense: Pick<
                UnifiedEntry['definitions'][number],
                'partOfSpeech' | 'register' | 'domain' | 'translations' | 'cues'
            > = {};

            // 1. Extract Raw Data based on type
            if (typeof d === 'string') {
                rawMeaning = d;
            } else {
                if (typeof d.pos === 'string' && d.pos) sense.partOfSpeech = d.pos;
                if (typeof d.reg === 'string' && d.reg) sense.register = d.reg;
                if (typeof d.dom === 'string' && d.dom) sense.domain = d.dom;
                if (d.t && typeof d.t === 'object' && !Array.isArray(d.t)) sense.translations = d.t;
                if (Array.isArray(d.cue) && d.cue.length > 0) sense.cues = d.cue;
                rawMeaning = d.m || d.meaning || 'No definition text';
                context = d.ctx || d.usage_context || d.context;
                synonyms = d.rel?.syn || d.rel?.synonyms || d.relations?.synonyms || d.synonyms || [];
                antonyms = d.rel?.ant || d.rel?.antonyms || d.relations?.antonyms || d.antonyms || [];

                // Extract Examples
                const rawExamples = d.ex || d.examples || [];
                if (Array.isArray(rawExamples)) {
                    rawExamples.forEach((ex: any) => {
                        let sentence = '';
                        let grammarNote = undefined;
                        let collocations: string[] = [];
                        let translation = undefined;

                        if (typeof ex === 'string') {
                            sentence = ex;
                        } else {
                            sentence = ex.s || ex.sentence || '';
                            grammarNote = ex.gn || ex.grammatical_note || ex.grammarNote;
                            collocations = ex.collocations || [];
                            translation = ex.translation;
                        }

                        if (sentence) {
                            exList.push({
                                sentence,
                                grammarNote,
                                collocations,
                                translation,
                            });
                        }
                    });
                }
            }

            // 2. Expand Clumped Definitions (1. A<br>2. B)
            const expandedMeanings: string[] = [];
            // Pattern: Split by <br>, <br/>, or newlines
            const lines = rawMeaning
                .split(/(?:<br\s*\/?>|\r?\n)+/)
                .map((l) => l.trim())
                .filter((l) => l);
            // Heuristic: Check if we have numbered items "1. ", "2. "
            const hasNumberedList = lines.some((l) => /^\d+[\.)]/.test(l));

            if (hasNumberedList && lines.length > 1) {
                lines.forEach((line) => {
                    if (/^\d+[\.)]\s+/.test(line)) {
                        expandedMeanings.push(line.replace(/^\d+[\.)]\s+/, ''));
                    } else if (line.length > 2 && !/^\d+$/.test(line)) {
                        expandedMeanings.push(line);
                    }
                });
            }

            if (expandedMeanings.length === 0) {
                expandedMeanings.push(rawMeaning);
            }

            // 3. Push to Definitions
            expandedMeanings.forEach((m) => {
                if (isNoiseDefinition(m)) return;
                definitions.push({
                    index: definitions.length + 1,
                    meaning: m,
                    context,
                    ...sense,
                    ...(viaForm ? { viaForm } : {}),
                    synonyms,
                    antonyms,
                    examples: exList,
                });
            });
        });
    } else if (entry.definition) {
        // Legacy single definition fallback
        definitions.push({
            index: 1,
            meaning: entry.definition,
            synonyms: [],
            antonyms: [],
            examples: [],
        });
    }

    return {
        id: entry.id || word,
        word,
        phonetic,
        phoneticLabel,
        badges,
        linguisticData,
        definitions,
        language: entry.language || 'en',
        source: entry.source as any,
        audio: entry.audio,
        translations: entry.translations,
        partOfSpeech: pos,
        cefr: level,
        frequency: typeof freq === 'number' ? freq : undefined,
    };
}

const POS_RANK_MAP: Record<string, number> = {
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

function getPosQuality(pos?: string): number {
    if (!pos) return 10;
    return POS_RANK_MAP[pos.toLowerCase().trim()] ?? 10;
}

function isNoiseDefinition(text?: string | null): boolean {
    if (!text) return true;
    const clean = text.toLowerCase().trim();
    if (!clean) return true;
    if (clean === 'no definition text' || clean === 'sin texto de definición' || clean === 'sin texto de definicion')
        return true;
    if (/^\d+\s+no definition text(?:\s+sin texto de definici[oó]n)?$/i.test(clean)) return true;
    if (clean === 'undefined') return true;
    if (/\biso\s*\d{3}(?:-\d+)?\b/i.test(clean)) return true;
    if (/\b(?:language|country|currency)\s+code\s+for\b/i.test(clean)) return true;
    if (/\bcódigo\s+de\s+(?:idioma|lengua|país|moneda)\b/i.test(clean)) return true;
    if (/\b(?:iata|icao)\s+(?:airport\s+)?code\b/i.test(clean)) return true;
    if (clean.includes('.mw-parser-output') || /\{[a-z\-]+:[^}]+\}/.test(clean)) return true;
    return false;
}

/**
 * Greedily merges multiple dictionary entries into a single UnifiedEntry.
 */
export function normalizeAndMergeEntries(rawEntries: DictionaryEntry[]): UnifiedEntry | null {
    if (!rawEntries || rawEntries.length === 0) return null;

    // 1. Normalize all individually first
    const unifiedEntries = rawEntries.map(normalizeEntry);

    // 2. Find the "Best" Base Entry (scoring phonetics, CEFR level, POS linguistic quality, and valid definitions).
    // Only among entries of the same kind as the first one: lookupWithForms already put first either the word's own
    // entries or, when the form is mainly a conjugation, its lemma. Without this a spurious form row won on part of
    // speech ("the" showed "they", "code" showed "cod").
    const viaForm = (raw: DictionaryEntry) => {
        const e = raw as any;
        const headword = e.d?.w || e.w || e.word || '';
        return !!e.formOf && String(e.formOf).toLowerCase() !== String(headword).toLowerCase();
    };
    const firstKind = viaForm(rawEntries[0]);
    const pool = unifiedEntries.filter((_, i) => viaForm(rawEntries[i]) === firstKind);
    const base = pool.reduce((prev, curr) => {
        const prevCleanDefs = prev.definitions.filter((d) => !isNoiseDefinition(d.meaning)).length;
        const currCleanDefs = curr.definitions.filter((d) => !isNoiseDefinition(d.meaning)).length;

        const prevScore =
            (prev.phonetic ? 10 : 0) +
            (prev.badges.find((b) => b.type === 'level') ? 5 : 0) +
            getPosQuality(prev.partOfSpeech) +
            Math.min(prevCleanDefs, 10);

        const currScore =
            (curr.phonetic ? 10 : 0) +
            (curr.badges.find((b) => b.type === 'level') ? 5 : 0) +
            getPosQuality(curr.partOfSpeech) +
            Math.min(currCleanDefs, 10);

        return currScore > prevScore ? curr : prev;
    }, pool[0]);

    // 3. Merge Data (clean base definitions first)
    const cleanBaseDefs = base.definitions.filter((d) => !isNoiseDefinition(d.meaning));
    const mergedDefinitions = cleanBaseDefs.map((d, i) => ({ ...d, index: i + 1 }));
    const mergedBadges = [...base.badges];
    const mergedLinguistic = [...base.linguisticData];

    const defSignatures = new Set(mergedDefinitions.map((d) => d.meaning.toLowerCase().trim()));

    unifiedEntries.forEach((entry) => {
        if (entry === base) return;

        // A. Merge Definitions
        entry.definitions.forEach((def) => {
            if (isNoiseDefinition(def.meaning)) return;
            const signature = def.meaning.toLowerCase().trim();

            // Skip empty definitions (e.g. Tatoeba example-only entries)
            if (!signature) {
                // But steal their examples and attach to existing definitions
                if (def.examples && def.examples.length > 0) {
                    _distributeExamples(mergedDefinitions, def.examples);
                }
                return;
            }

            if (!defSignatures.has(signature)) {
                defSignatures.add(signature);
                mergedDefinitions.push({
                    ...def,
                    index: mergedDefinitions.length + 1,
                });
            } else {
                // Definition already exists — enrich it with examples from the new source
                if (def.examples && def.examples.length > 0) {
                    const existing = mergedDefinitions.find((d) => d.meaning.toLowerCase().trim() === signature);
                    if (existing) {
                        const existingSentences = new Set(
                            existing.examples.map((e) => e.sentence.toLowerCase().trim())
                        );
                        const newExamples = def.examples.filter(
                            (e) => !existingSentences.has(e.sentence.toLowerCase().trim())
                        );
                        if (newExamples.length > 0) {
                            existing.examples = [...existing.examples, ...newExamples];
                        }
                    }
                }
            }
        });

        // B. Merge Badges
        entry.badges.forEach((badge) => {
            const exists = mergedBadges.some((b) => b.type === badge.type && b.label === badge.label);
            if (!exists) {
                if (badge.type === 'frequency') {
                    const existingFreq = mergedBadges.findIndex((b) => b.type === 'frequency');
                    if (existingFreq === -1) {
                        mergedBadges.push(badge);
                    }
                } else {
                    mergedBadges.push(badge);
                }
            }
        });

        // C. Merge Linguistic Data
        entry.linguisticData.forEach((item) => {
            const exists = mergedLinguistic.some((l) => l.key === item.key);
            if (!exists) mergedLinguistic.push(item);
        });
    });

    // D. Fill gaps: audio, phonetic, translations from any entry
    let mergedAudio = base.audio;
    let mergedPhonetic = base.phonetic;
    let mergedPhoneticLabel = base.phoneticLabel;
    let mergedTranslations = base.translations;

    for (const entry of unifiedEntries) {
        if (entry === base) continue;
        if (!mergedAudio && entry.audio) mergedAudio = entry.audio;
        if (!mergedPhonetic && entry.phonetic) {
            mergedPhonetic = entry.phonetic;
            mergedPhoneticLabel = entry.phoneticLabel;
        }
        if (!mergedTranslations && entry.translations) mergedTranslations = entry.translations;
    }

    return {
        ...base,
        definitions: mergedDefinitions,
        badges: mergedBadges,
        linguisticData: mergedLinguistic,
        audio: mergedAudio,
        phonetic: mergedPhonetic,
        phoneticLabel: mergedPhoneticLabel,
        translations: mergedTranslations,
    };
}

/**
 * Distributes orphan examples (from example-only entries like Tatoeba)
 * across existing definitions that lack examples.
 */
function _distributeExamples(
    definitions: UnifiedEntry['definitions'],
    examples: UnifiedEntry['definitions'][0]['examples']
): void {
    if (!examples || examples.length === 0) return;

    // Find definitions with no examples and give them some
    const defsWithoutExamples = definitions.filter((d) => d.examples.length === 0);
    let exIndex = 0;

    for (const def of defsWithoutExamples) {
        if (exIndex >= examples.length) break;
        // Give each empty definition 1-2 examples
        const count = Math.min(2, examples.length - exIndex);
        def.examples = examples.slice(exIndex, exIndex + count);
        exIndex += count;
    }

    // If there are leftover examples and the first definition exists, append to it
    if (exIndex < examples.length && definitions.length > 0) {
        const firstDef = definitions[0];
        const existingSentences = new Set(firstDef.examples.map((e) => e.sentence.toLowerCase().trim()));
        const remaining = examples
            .slice(exIndex)
            .filter((e) => !existingSentences.has(e.sentence.toLowerCase().trim()));
        firstDef.examples = [...firstDef.examples, ...remaining];
    }
}
