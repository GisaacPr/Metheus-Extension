/**
 * A word "translation" that is the word itself (any case) is not a translation: it is a proper noun or a loanword the
 * translator left as it was ("Stanford" -> "stanford"). It is neither saved on the card nor shown as one.
 */
const EDGE_PUNCTUATION = /^[\s"'“”‘’«»()[\]¿¡.,;:!?…]+|[\s"'“”‘’«»()[\]¿¡.,;:!?…]+$/gu;

const comparable = (value?: string | null) =>
    (value || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\[\[\[|\]\]\]/g, '')
        .replace(/\s+/g, ' ')
        .replace(EDGE_PUNCTUATION, '')
        .toLowerCase();

export const isEchoOfWord = (translation?: string | null, word?: string | null): boolean => {
    const text = comparable(translation);
    return text.length > 0 && text === comparable(word);
};

/** First candidate that is a real translation of the word: not empty and not the word itself. */
export const pickWordTranslation = (
    word: string | null | undefined,
    candidates: Array<string | null | undefined>
): string => {
    for (const candidate of candidates) {
        const text = (candidate || '').trim();
        if (text && !isEchoOfWord(text, word)) {
            return text;
        }
    }
    return '';
};
