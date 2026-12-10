/**
 * Frase de contexto de una palabra coloreada (.ln-word) para la tarjeta y el diccionario.
 * Compartida por page-colorizer y dictionary-hover.
 */

// A partir de este largo, data-sentence lleva solo la frase del token y no el texto entero
// (ver splitSentenceRanges en subtitle-colorizer). Los cues de subtitulos son mas cortos y
// conservan el texto completo como contexto de la tarjeta.
export const SENTENCE_SPLIT_THRESHOLD = 300;

const VIDEO_WORD_SELECTOR =
    '[data-track], .asbplayer-subtitles, .asbplayer-subtitles-container-bottom, .asbplayer-subtitles-container-top, .asbplayer-bottom-subtitles, .asbplayer-top-subtitles, .player-timedtext, [data-uia="subtitle-text"]';

const normalizeSentence = (text: string): string => {
    return text
        .replace(/\u200B/g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s+([,.;!?])/g, '$1')
        .replace(/\s*-\s*/g, '-')
        .trim();
};

/**
 * Texto de un elemento sin las lecturas del subtitulo: una palabra con furigana, pinyin o romanizacion (<rt>) o con el
 * acento ruso agregado lleva `ln-rd` y su texto original en data-text. Con textContent la frase de la tarjeta salia
 * "안녕annyeong" o "приве́т".
 */
export const textWithoutReadings = (el: Element): string => {
    if (!el.querySelector('.ln-rd[data-text]')) return el.textContent || '';
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll<HTMLElement>('.ln-rd[data-text]').forEach((word) => {
        word.textContent = word.dataset.text ?? word.textContent;
    });
    return clone.textContent || '';
};

/** La palabra vive en un reproductor de video (subtítulos), no en el texto de una página. */
export const isVideoManagedWord = (wordEl: HTMLElement): boolean => Boolean(wordEl.closest(VIDEO_WORD_SELECTOR));

/** Closest element that reads as one block of text (same idea as BLOCK_SELECTOR in page-text-painter.ts). */
const PAGE_BLOCK_SELECTOR =
    'p,li,dd,dt,td,th,blockquote,figcaption,caption,h1,h2,h3,h4,h5,h6,summary,label,article,section,div';

const SENTENCE_FALLBACK_RE = /[^.!?\u3002\uff01\uff1f\u2026]*(?:[.!?\u3002\uff01\uff1f\u2026]+\s*|$)/g;

/** [start, end) of each sentence of `text`. */
const sentenceRanges = (text: string): { start: number; end: number }[] => {
    const ranges: { start: number; end: number }[] = [];
    const SegmenterCtor = (Intl as any).Segmenter;
    if (typeof SegmenterCtor === 'function') {
        try {
            for (const segment of new SegmenterCtor(undefined, { granularity: 'sentence' }).segment(text)) {
                ranges.push({ start: segment.index, end: segment.index + segment.segment.length });
            }
            return ranges;
        } catch {
            ranges.length = 0;
        }
    }
    SENTENCE_FALLBACK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SENTENCE_FALLBACK_RE.exec(text)) !== null) {
        if (match[0].length === 0) {
            if (++SENTENCE_FALLBACK_RE.lastIndex > text.length) break;
            continue;
        }
        ranges.push({ start: match.index, end: match.index + match[0].length });
    }
    return ranges;
};

/**
 * The sentence of `block` that holds `wordEl`. The painter paints text node by text node, so data-sentence only sees
 * the piece between two links or bold words; the sentence is taken from the whole block instead.
 */
const sentenceInBlock = (block: Element, wordEl: HTMLElement): string => {
    const text = block.textContent || '';
    let at: number;
    try {
        const range = document.createRange();
        range.setStart(block, 0);
        range.setEndBefore(wordEl);
        at = range.toString().length;
    } catch {
        return '';
    }
    const sentence = sentenceRanges(text).find((r) => at >= r.start && at < r.end);
    return sentence ? normalizeSentence(text.slice(sentence.start, sentence.end)) : '';
};

export const resolveSentenceForWord = (wordEl: HTMLElement): string => {
    if (!isVideoManagedWord(wordEl) && !wordEl.closest('[data-ln-subtitle-fallback="true"]')) {
        // Page text: the block around the word (a word inside a link or a bold is still part of its paragraph).
        const block = wordEl.closest(PAGE_BLOCK_SELECTOR);
        if (block) {
            const normalized = normalizeSentence(block.textContent || '');
            if (normalized.length >= 8 && normalized.split(' ').length >= 2) {
                if (normalized.length <= SENTENCE_SPLIT_THRESHOLD) {
                    return normalized;
                }
                const sentence = sentenceInBlock(block, wordEl);
                if (sentence.length > 0) {
                    return sentence;
                }
            }
        }
    }

    const candidateContainers = [
        wordEl.closest('[data-ln-subtitle-fallback="true"]'),
        wordEl.closest('.subtitle-text'),
        wordEl.closest('.subtitle-container'),
        wordEl.closest('[data-track]'),
        wordEl.closest('.asbplayer-subtitles'),
        wordEl.parentElement,
    ].filter(Boolean) as HTMLElement[];

    const dataSentence = normalizeSentence(wordEl.dataset.sentence || '');
    const isVideo = isVideoManagedWord(wordEl);

    for (const container of candidateContainers) {
        const normalized = normalizeSentence(textWithoutReadings(container));
        if (normalized.length >= 8 && normalized.split(' ').length >= 2) {
            // En páginas, un contenedor largo es un párrafo entero: el colorizador ya guardó en
            // data-sentence solo la frase del token, que es la que debe llevar la tarjeta.
            if (!isVideo && normalized.length > SENTENCE_SPLIT_THRESHOLD && dataSentence.length > 0) {
                return dataSentence;
            }
            return normalized;
        }
    }

    if (dataSentence.length > 0) {
        return dataSentence;
    }

    return normalizeSentence(textWithoutReadings(wordEl));
};
