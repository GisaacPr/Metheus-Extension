/**
 * Line of the subtitles a card mined from the dictionary popup comes from.
 *
 * The popup only knows the sentence and the video position, so the clip of the card used to start 4 s before the
 * position and last a guessed time: on Netflix the audio did not match the line. With the line we use its own
 * start and end.
 */
export interface TimedLine {
    text: string;
    start: number;
    end: number;
    /** Track of the line: only the displayed track (0, or none) is used. */
    track?: number;
}

/** Margin around the line, so the first and last syllables are not cut. */
export const MINING_LINE_PAD_START_MS = 200;
export const MINING_LINE_PAD_END_MS = 300;

/** A line farther than this from the video position is not the one being mined. */
const MAX_DISTANCE_MS = 15000;

/**
 * Longest clip a mined card records. The capture is left running for at most 12 s (restoreDelayMs = clip + 500 ms,
 * capped at 12 s): a longer clip ends in dead audio. A line longer than this is a sign or song lyrics, not speech.
 */
export const MINING_CLIP_MAX_MS = 11500;

export const capMiningClipEndMs = (startMs: number, endMs: number) => Math.min(endMs, startMs + MINING_CLIP_MAX_MS);

const isDisplayedTrack = (line: TimedLine) => line.track === undefined || line.track === 0;

const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
// Scripts written without spaces: a line can sit right next to other words of the sentence.
const NO_SPACE_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

const isBoundary = (outside: string | undefined, edge: string) =>
    outside === undefined ||
    !WORD_CHAR.test(outside) ||
    !WORD_CHAR.test(edge) ||
    NO_SPACE_CHAR.test(outside) ||
    NO_SPACE_CHAR.test(edge);

/** Whether `phrase` appears in `text` as whole words ("Oh" is in "Oh, John" but not in "John"). */
const containsPhrase = (text: string, phrase: string) => {
    for (let index = text.indexOf(phrase); index !== -1; index = text.indexOf(phrase, index + 1)) {
        const before = index > 0 ? text[index - 1] : undefined;
        const afterIndex = index + phrase.length;
        const after = afterIndex < text.length ? text[afterIndex] : undefined;

        if (isBoundary(before, phrase[0]) && isBoundary(after, phrase[phrase.length - 1])) {
            return true;
        }
    }

    return false;
};

const normalize = (value: string) =>
    (value || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

const distanceMs = (line: TimedLine, atMs: number) => {
    if (atMs >= line.start && atMs < line.end) {
        return 0;
    }
    return Math.min(Math.abs(atMs - line.start), Math.abs(atMs - line.end));
};

/**
 * The line whose text is the mined sentence (or holds it, or is held by it, as whole words: the popup's sentence can
 * carry the line translation too), the closest to `atMs`. Without a text match, the only line of the displayed track
 * on screen at `atMs`. Lines longer than a clip are never used.
 * Returns the line's start and end with a small margin, or `undefined` when no line fits (the caller then keeps its
 * window around the position).
 */
export function findMiningLine(
    lines: readonly TimedLine[] | undefined,
    sentence: string | undefined,
    atMs: number
): { start: number; end: number } | undefined {
    if (!lines?.length || !Number.isFinite(atMs)) {
        return undefined;
    }

    const target = normalize(sentence || '');
    let best: TimedLine | undefined;
    let bestDistance = Infinity;
    const showing: TimedLine[] = [];

    for (const line of lines) {
        if (
            !isDisplayedTrack(line) ||
            !Number.isFinite(line.start) ||
            !Number.isFinite(line.end) ||
            line.end <= line.start
        ) {
            continue;
        }

        const distance = distanceMs(line, atMs);
        if (distance === 0) {
            showing.push(line);
        }

        if (!target || distance > MAX_DISTANCE_MS) {
            continue;
        }

        const text = normalize(line.text);
        if (!text || !(containsPhrase(target, text) || containsPhrase(text, target))) {
            continue;
        }

        if (distance < bestDistance) {
            best = line;
            bestDistance = distance;
        }
    }

    const line = best ?? (showing.length === 1 ? showing[0] : undefined);
    if (!line || line.end - line.start + MINING_LINE_PAD_START_MS + MINING_LINE_PAD_END_MS > MINING_CLIP_MAX_MS) {
        return undefined;
    }

    return {
        start: Math.max(0, Math.floor(line.start - MINING_LINE_PAD_START_MS)),
        end: Math.ceil(line.end + MINING_LINE_PAD_END_MS),
    };
}
