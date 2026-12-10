import type { CopyHistoryItem } from '@metheus/common';

/** What the mining history needs from the `METHEUS_CREATE_CARD` payload the dictionary popup sends. */
export interface PopupCardPayload {
    fields?: Record<string, any>;
    /** Where in the video the popup was opened, in ms. */
    mediaTimestampMs?: number;
    /** Name of the video (its subtitle file, else the page title). */
    sourceName?: string;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

const finiteMs = (...values: unknown[]): number | undefined => {
    for (const value of values) {
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
            return Math.floor(value);
        }
    }

    return undefined;
};

/**
 * Name of the video: its subtitle file, as the mining shortcuts report it (so both ways of mining group under one
 * heading in the history), else the page title without the "(3)" notification count and the site's name.
 */
export const videoSourceName = (subtitleFileName?: string, pageTitle?: string): string =>
    text(subtitleFileName) ||
    text(pageTitle)
        .replace(/^\(\d+\)\s*/, '')
        .replace(/\s+-\s+YouTube$/i, '')
        .trim();

/** Where in the video the popup was opened, in ms: the line's own start when it is known, else the clock. */
export const popupMediaPositionMs = (detail: Record<string, any>, currentVideoTimeSeconds?: number) =>
    finiteMs(
        detail.mediaStartMs,
        detail.subtitleStartMs,
        detail.startMs,
        detail.start,
        detail.originalStart,
        detail.mediaTimestampMs,
        currentVideoTimeSeconds === undefined ? undefined : currentVideoTimeSeconds * 1000
    );

/**
 * Mining-history row of a card mined from the dictionary popup. It used to be stored at 00:00 with the sentence as
 * its only text, and the link as the name of the video: now it keeps where in the video it was, the word it was
 * mined for and the video's name.
 */
export const popupHistoryItem = (
    requestId: string,
    payload: PopupCardPayload,
    now = Date.now()
): CopyHistoryItem & { metheusRequestId: string } => {
    const fields = payload.fields ?? {};
    const word = text(fields.word) || text(fields.front);
    // `videoStart` is in seconds; the popup has always written it for videos.
    const position = finiteMs(payload.mediaTimestampMs, Number(fields.videoStart) * 1000) ?? 0;

    return {
        id: requestId,
        timestamp: now,
        subtitle: {
            text: text(fields.sentence) || word,
            start: position,
            end: position,
            originalStart: position,
            originalEnd: position,
            track: 0,
        },
        surroundingSubtitles: [],
        subtitleFileName: text(payload.sourceName),
        url: text(fields.url),
        image: undefined,
        audio: undefined,
        file: undefined,
        mediaTimestamp: position,
        word: word || undefined,
        metheusRequestId: requestId,
    };
};
