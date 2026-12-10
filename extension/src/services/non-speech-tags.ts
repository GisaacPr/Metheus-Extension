/**
 * Parts of a subtitle line that are not speech: speaker tags ("[Lucas]", "(LUCAS)", "LUCAS:") and sound tags
 * ("[music]", "(sighs)", "（笑い）"). Their words are not vocabulary: they are neither colored nor looked up.
 */
export interface TextRange {
    start: number;
    end: number;
}

// Square and lenticular brackets are always tags in subtitles.
const BRACKETS = /[[［【][^[\]［］【】\n]{1,60}[\]］】]/g;
// Parentheses also hold real speech ("I'll go (alone)", "(¿Sí?)", Japanese inner monologue "（どうしよう…）"), so only
// clear cues count as tags: see isTagContent.
const PARENTHESES = /[(（]([^()（）\n]{1,60})[)）]/g;
// "LUCAS:" / "- DR. SMITH:" at the start of a line: capitals only, at most two words (see isSpeakerName).
const SPEAKER_LABEL = /(^|\n)([ \t]*[-‐–—]?[ \t]*)(\p{Lu}[\p{Lu}\p{M}\d '’.-]{1,30}):/gu;

// Sound cues often written in lowercase, also in the middle of a line ("I know (laughs) right").
const SOUND_WORDS = new Set([
    'applause',
    'chuckles',
    'coughs',
    'cries',
    'crying',
    'gasps',
    'giggles',
    'groans',
    'inaudible',
    'indistinct',
    'laughing',
    'laughs',
    'laughter',
    'music',
    'screams',
    'sighs',
    'sniffles',
    'sobs',
    'whispering',
    'whispers',
    'aplausos',
    'grita',
    'llora',
    'música',
    'ríe',
    'risas',
    'susurra',
    'suspira',
    'tose',
    'musique',
    'rires',
    'soupire',
    'lacht',
    'musik',
    'seufzt',
    'risate',
    'sospira',
]);
// Sound cues of scripts without case (Japanese, Chinese, Korean).
const CASELESS_SOUND_WORDS = new Set([
    '音楽',
    '笑い',
    '笑',
    '拍手',
    'ため息',
    '泣き声',
    '歓声',
    '悲鳴',
    '咳',
    '音乐',
    '笑声',
    '掌声',
    '叹气',
    '웃음',
    '한숨',
    '음악',
    '박수',
]);
// Short all-kanji/katakana content is a name or a sound in practice ("（拓也）", "（ナレーター）"); kana speech
// ("（はい）", "（どうしよう…）") has hiragana or punctuation.
const KANJI_KATAKANA = /^[\p{Script=Han}\p{Script=Katakana}ー・]{1,4}$/u;
const KANJI_KATAKANA_LONG = /^[\p{Script=Han}\p{Script=Katakana}ー・]{1,6}$/u;
// "（ドアの開く音）" / "（男の声）": a description that ends in sound or voice.
const CASELESS_SOUND_DESCRIPTION = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・]{1,10}[音声]$/u;
// Capitals interjections that start a line of speech ("OK: let's go", "NO: never").
const INTERJECTIONS = new Set([
    'AH',
    'AY',
    'BIEN',
    'EH',
    'FYI',
    'HEY',
    'LOOK',
    'MIRA',
    'NB',
    'NO',
    'NOTE',
    'NOW',
    'OH',
    'OK',
    'OKAY',
    'OYE',
    'PERO',
    'PS',
    'SI',
    'SÍ',
    'SO',
    'VALE',
    'WAIT',
    'WELL',
    'YES',
]);

const isCaselessTag = (content: string) =>
    CASELESS_SOUND_WORDS.has(content) ||
    KANJI_KATAKANA.test(content) ||
    (KANJI_KATAKANA_LONG.test(content) && /\p{Script=Katakana}/u.test(content)) ||
    CASELESS_SOUND_DESCRIPTION.test(content);

const isTagContent = (inner: string, atLineStart: boolean) => {
    const content = inner.trim();

    if (!content) {
        return false;
    }

    if (!/[\p{Lu}\p{Ll}]/u.test(content)) {
        return isCaselessTag(content);
    }

    // "(MUSIC)", "(LUCAS)", "(RÍE)", "(MAN SHOUTING)": capitals, without question or exclamation marks.
    if (!/\p{Ll}/u.test(content)) {
        return (
            content.length <= 40 &&
            (content.match(/\p{Lu}/gu) ?? []).length >= 2 &&
            /^[\p{Lu}\p{M}\d\s'’.,&/-]+$/u.test(content)
        );
    }

    // "(sighs)", "(music playing)": a sound word anywhere, or a word or two leading the line.
    if (!/^[\p{L}\p{M}'’-]+(?: [\p{L}\p{M}'’-]+)*$/u.test(content)) {
        return false;
    }

    const words = content.split(' ');
    return SOUND_WORDS.has(words[0].toLowerCase()) || (atLineStart && words.length <= 2);
};

const isSpeakerName = (name: string) => {
    const words = name.trim().split(/\s+/);
    return (
        words.length <= 2 &&
        (name.match(/\p{Lu}/gu) ?? []).length >= 2 &&
        !(words.length === 1 && INTERJECTIONS.has(words[0].replace(/[.'’-]/g, '')))
    );
};

const LINE_START_PREFIX = /(^|\n)[ \t]*[-‐–—]?[ \t]*$/;

export function nonSpeechRanges(text: string): TextRange[] {
    if (!text) {
        return [];
    }

    const ranges: TextRange[] = [];

    for (const match of text.matchAll(BRACKETS)) {
        ranges.push({ start: match.index!, end: match.index! + match[0].length });
    }

    for (const match of text.matchAll(PARENTHESES)) {
        if (isTagContent(match[1], LINE_START_PREFIX.test(text.slice(0, match.index!)))) {
            ranges.push({ start: match.index!, end: match.index! + match[0].length });
        }
    }

    for (const match of text.matchAll(SPEAKER_LABEL)) {
        const name = match[3];
        if (isSpeakerName(name)) {
            const start = match.index! + match[1].length + match[2].length;
            ranges.push({ start, end: start + name.length + 1 });
        }
    }

    return ranges.sort((a, b) => a.start - b.start);
}

export const isInRanges = (ranges: readonly TextRange[], position: number) =>
    ranges.some((range) => position >= range.start && position < range.end);
