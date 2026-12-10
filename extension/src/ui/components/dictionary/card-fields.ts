/**
 * Pure helpers for what the popup puts into a mined card: the front (the word as it is written) and the details,
 * plus the header pills and Details-tab rows they share. Kept out of the .tsx so they can be tested directly.
 * (What counts as a real word translation lives in services/word-translation.ts.)
 *
 * Contract note: the known-word key (buildWordKey in common/contracts/word.ts) stays lowercase and is NOT built here.
 * Only the visible text of the card changes.
 */
import type { UnifiedEntry } from '../../dictionary-adapter';
import { sanitizeMultiline, sanitizeText } from './entry-merge';

const LETTERS = '\\p{L}\\p{N}\\p{M}';
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "Mr. Smith" counts as a sentence start too: a missed proper noun there is cheaper than a wrong capital.
const startsSentence = (text: string, index: number) => {
    const before = text.slice(0, index).replace(/[\s"'“”‘’«»([¿¡\-–—]+$/u, '');
    return before === '' || /[.!?…。！？]$/u.test(before);
};

const capitalizeFirst = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

// A sentence in capitals, or a Title Case Headline, capitalizes every word: its capitals say nothing about one of them.
const capitalsSayNothing = (text: string) => {
    if (text === text.toUpperCase() && text !== text.toLowerCase()) {
        return true;
    }
    const words = text.split(/\s+/).filter((token) => /\p{L}{2}/u.test(token));
    const capitalized = words.filter((token) => /^[^\p{L}]*\p{Lu}/u.test(token));
    return words.length >= 4 && capitalized.length / words.length >= 0.8;
};

/**
 * Front of the card: the word as the dictionary and the sentence write it.
 *  - The dictionary stores most headwords in lowercase ("stanford"); one that already has capitals stays as is.
 *  - A capital in the middle of the sentence is how the text writes it (a name, a German noun): that form is kept.
 *  - If the same word also appears in lowercase it is a common word: lowercase.
 *  - At the start of a sentence a capital proves nothing; only a proper-noun entry capitalizes there.
 *  - A sentence written all in capitals (or in Title Case) says nothing about the word.
 */
export const cardFrontText = (
    headword: string,
    sentence?: string | null,
    options: { properNoun?: boolean } = {}
): string => {
    const word = sanitizeText(headword);
    if (!word) {
        return headword;
    }
    if (word !== word.toLowerCase()) {
        return word;
    }

    const text = sanitizeText(sentence);
    const occurrences: Array<{ surface: string; initial: boolean }> = [];
    if (text && !capitalsSayNothing(text)) {
        const pattern = new RegExp(`(?<![${LETTERS}])${escapeRegExp(word)}(?![${LETTERS}])`, 'giu');
        for (const match of text.matchAll(pattern)) {
            occurrences.push({ surface: match[0], initial: startsSentence(text, match.index ?? 0) });
        }
    }

    if (occurrences.some((item) => item.surface === word)) {
        return word;
    }
    const inTheMiddle = occurrences.find((item) => !item.initial);
    if (inTheMiddle) {
        return inTheMiddle.surface;
    }
    if (options.properNoun) {
        return occurrences[0]?.surface ?? capitalizeFirst(word);
    }
    return word;
};

const PROPER_NOUN = /proper\s*(noun|name)|propn|nombre propio|nom propre|nome pr[oó]prio|nome proprio|eigenname/i;

/** The entry's own part of speech says it is a proper noun (a name). */
export const isProperNounEntry = (entry?: Pick<UnifiedEntry, 'partOfSpeech' | 'badges'> | null): boolean =>
    !!entry &&
    [
        entry.partOfSpeech,
        ...(entry.badges || []).filter((badge) => badge.type === 'pos').map((badge) => badge.label),
    ].some((value) => typeof value === 'string' && PROPER_NOUN.test(value));

/** Entry to build a card from when the dictionary had none (or a nameless one): the word alone still makes a card. */
export const entryForCard = (entry: UnifiedEntry | null, word: string, language: string): UnifiedEntry => {
    if (entry && entry.word && entry.word !== 'Unknown') {
        return entry;
    }
    return {
        id: word,
        badges: [],
        linguisticData: [],
        definitions: [],
        translations: [],
        ...(entry || {}),
        word,
        language: entry?.language || language,
    } as UnifiedEntry;
};

/** The pills the header shows: one category, one level, one frequency (taken from the badges, else from the data). */
export const resolveEntryBadges = (entry: UnifiedEntry | null | undefined): UnifiedEntry['badges'] => {
    if (!entry) {
        return [];
    }

    const rawBadges = [...(entry.badges || [])].filter(
        (badge) => !['AI', 'LOW', 'MEDIUM', 'HIGH'].includes(sanitizeText(badge.label).toUpperCase())
    );

    const findValue = (...keys: string[]) => {
        const match = (entry.linguisticData || []).find((item) =>
            keys.includes(sanitizeText(item.key || item.label).toLowerCase())
        );
        return match?.value;
    };

    // 1. Word type (cyan) - exactly 1 pill
    const firstPosBadge = rawBadges.find((b) => b.type === 'pos');
    let posLabel = firstPosBadge ? sanitizeText(firstPosBadge.label) : '';
    if (!posLabel) {
        const posValue = findValue('part_of_speech', 'part of speech', 'pos') || entry.partOfSpeech;
        if (posValue) posLabel = String(posValue);
    }

    // 2. CEFR / level (amber) - exactly 1 pill
    const levelBadge = rawBadges.find((b) => b.type === 'level');
    let levelLabel = levelBadge ? sanitizeText(levelBadge.label) : '';
    if (!levelLabel) {
        const levelValue = findValue('cefr', 'level', 'cefr level', 'hsk', 'jlpt') || entry.cefr;
        if (levelValue) levelLabel = String(levelValue);
    }

    // 3. Frequency / top (green) - exactly 1 pill
    const freqBadge = rawBadges.find((b) => b.type === 'frequency');
    let freqLabel = freqBadge ? sanitizeText(freqBadge.label) : '';
    if (!freqLabel) {
        const frequencyValue = findValue('frequency', 'freq', 'word_rank', 'rank') ?? entry.frequency;
        if (frequencyValue !== undefined && frequencyValue !== null && `${frequencyValue}`.trim().length > 0) {
            freqLabel = typeof frequencyValue === 'number' ? `Top ${frequencyValue}` : String(frequencyValue);
        }
    }

    const output: UnifiedEntry['badges'] = [];
    if (posLabel) {
        output.push({ type: 'pos', label: posLabel });
    }
    if (levelLabel) {
        output.push({ type: 'level', label: levelLabel });
    }
    if (freqLabel) {
        output.push({ type: 'frequency', label: freqLabel });
    }

    return output;
};

const priorityByKey: Record<string, number> = {
    origin: 0,
    etymology: 0,
    root: 1,
    root_letters: 1,
    radical: 1,
    rad: 1,
    strokes: 1,
    strk: 1,
    reading: 1,
    kana: 1,
    romanization: 1,
    phonetic_variants: 2,
    register: 2,
    common: 2,
    usage: 2,
    usage_note: 2,
    domain: 2,
};

// What the header already shows (IPA, part of speech, level, the tags) and the lists the other tabs carry stay out.
const HIDDEN_DETAIL_TOKENS = [
    'license',
    'sourceurl',
    'language',
    'wikilanguage',
    'source',
    'phonetic',
    'ipa',
    'partofspeech',
    'pos',
    'badge',
    'synonyms',
    'translations',
    'cefr',
    'level',
    'cefrlevel',
    'aisource',
    'aiconfidence',
];

// "Part of Speech", "PartOfSpeech", "part_of_speech" are the same label.
const flat = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Rows of the Details tab. Same rules as the web: repeated rows and keys go once; provenance (license, source URL)
 * is not shown (the attribution lives in the Terms). `extraHidden` drops more tokens (the card carries those itself).
 */
export const buildDetailRows = (entry: UnifiedEntry | null | undefined, extraHidden: string[] = []) => {
    if (!entry) {
        return [];
    }

    const hidden = [...HIDDEN_DETAIL_TOKENS, ...extraHidden];
    const isHidden = (item: { key: string; label: string }) =>
        hidden.some((token) => flat(item.key) === token || flat(item.label).startsWith(token));
    const shownBadgeValues = new Set((entry.badges || []).map((b) => sanitizeText(b.label).toLowerCase()));
    // "made, made" -> "made". Only short lists of one line; prose is left as it is.
    const dedupeList = (value: string) => {
        const parts = value.split(/,\s*/);
        if (value.includes('\n') || parts.some((part) => part.split(' ').length > 3)) return value;
        return Array.from(new Set(parts)).join(', ');
    };
    const seenKeys = new Set<string>();
    const seenRows = new Set<string>();

    return (entry.linguisticData || [])
        .filter((item) => item && item.value !== undefined && item.value !== null)
        .map((item) => ({
            label: sanitizeText(item.label),
            value: dedupeList(sanitizeMultiline(String(item.value))),
            key: sanitizeText(item.key || item.label).toLowerCase(),
        }))
        .filter((item) => item.label.length > 0 && item.value.length > 0)
        .filter((item) => !isHidden(item) && !shownBadgeValues.has(item.value.toLowerCase()))
        .filter((item) => {
            const rowKey = `${flat(item.label)}::${item.value.toLowerCase()}`;
            if (seenKeys.has(flat(item.key)) || seenRows.has(rowKey)) return false;
            seenKeys.add(flat(item.key));
            seenRows.add(rowKey);
            return true;
        })
        .sort((x, y) => {
            const px = priorityByKey[x.key] ?? 50;
            const py = priorityByKey[y.key] ?? 50;
            return px !== py ? px - py : x.label.localeCompare(y.label);
        });
};

// The card's own pills (category, level, frequency) already say these: their rows would repeat them.
const COVERED_BY_CARD_LINES = ['hsk', 'jlpt', 'frequency', 'freq', 'wordrank', 'rank'];

/**
 * "Details" field of the card: every fact once. The IPA is not here (the card has its own phonetic field);
 * category, level and frequency come from the same resolution as the header pills, then the Details tab rows,
 * then the synonyms and antonyms of the chosen sense.
 */
export const buildCardDetails = (entry: UnifiedEntry, definitionIndex = 0): string => {
    const badges = resolveEntryBadges(entry);
    const pill = (type: UnifiedEntry['badges'][number]['type']) => badges.find((badge) => badge.type === type)?.label;
    const level = pill('level');
    const sense = entry.definitions?.[definitionIndex];

    const lines = [
        pill('pos') ? `Part of speech: ${pill('pos')}` : '',
        level ? `${/^[a-c][12]\+?$/i.test(level) ? 'CEFR' : 'Level'}: ${level}` : '',
        pill('frequency') ? `Frequency: ${pill('frequency')}` : '',
        ...buildDetailRows(entry, COVERED_BY_CARD_LINES).map((row) => `${row.label}: ${row.value}`),
        sense?.synonyms?.length ? `Synonyms: ${sense.synonyms.join(', ')}` : '',
        sense?.antonyms?.length ? `Antonyms: ${sense.antonyms.join(', ')}` : '',
    ].filter(Boolean);

    return Array.from(new Set(lines)).join('\n');
};
