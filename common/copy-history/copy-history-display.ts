import type { CopyHistoryItem } from '../src/model';

type Source = Pick<CopyHistoryItem, 'subtitleFileName' | 'url'>;

// Only subtitle/caption extensions: a title like "Dr. Strange" must keep its dot.
const SUBTITLE_EXTENSION = /\.(srt|vtt|ass|ssa|sub|sbv|lrc|ytsrv3|srv1|srv2|srv3|dfxp|ttml|xml|json|sup|txt)$/i;

const isUrl = (value: string) => /^https?:\/\//i.test(value);

const hostOf = (value?: string): string | undefined => {
    const url = value?.trim();

    if (!url || !isUrl(url)) {
        return undefined;
    }

    try {
        return new URL(url).hostname.replace(/^www\./i, '') || undefined;
    } catch {
        return undefined;
    }
};

/**
 * Name of the video a card came from, as a person would say it: the subtitle file without its extension
 * ("Title - English.ytsrv3" -> "Title - English"), or the site when all that was stored is a URL.
 */
export const sourceDisplayName = ({ subtitleFileName, url }: Source): string => {
    const name = (subtitleFileName ?? '').trim();

    if (name === '') {
        return hostOf(url) ?? '';
    }

    if (isUrl(name)) {
        return hostOf(name) ?? name;
    }

    return name.replace(SUBTITLE_EXTENSION, '').trim() || (hostOf(url) ?? '');
};

/** "141s", "141", "2m21s", "1h2m3s" -> milliseconds. */
const timeParamMs = (raw: string | null | undefined): number | undefined => {
    const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/i.exec((raw ?? '').trim());

    if (!match || (match[1] === undefined && match[2] === undefined && match[3] === undefined)) {
        return undefined;
    }

    return Math.round((Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0)) * 1000);
};

/** Position stored in a video link: `?t=141s`, `?start=61` (YouTube embed) or the `#t=12,15` media fragment. */
const urlPositionMs = (value?: string): number | undefined => {
    if (!value) {
        return undefined;
    }

    try {
        const url = new URL(value);
        const raw =
            url.searchParams.get('t') ?? url.searchParams.get('start') ?? /(?:^#|&)t=([^,&]+)/.exec(url.hash)?.[1];
        return timeParamMs(raw);
    } catch {
        return undefined;
    }
};

/**
 * Where in the video the card was mined, in ms, or undefined when the card has no position at all (a word mined on
 * a page with no video). Cards mined from the dictionary popup used to be stored at 0; their link still says where.
 */
export const miningPositionMs = (item: CopyHistoryItem): number | undefined => {
    if (item.subtitle.start > 0) {
        return item.subtitle.start;
    }

    if (item.mediaTimestamp > 0) {
        return item.mediaTimestamp;
    }

    const fromLink = urlPositionMs(item.url) ?? urlPositionMs(item.subtitleFileName);

    if (fromLink !== undefined) {
        return fromLink;
    }

    // Media was recorded, so it did come from a video, and from its very beginning.
    return item.image || item.audio ? 0 : undefined;
};

const normalize = (value?: string) => (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

// Mining the same line again a moment later (or the popup inferring the start from the clock) still lands within this.
const SAME_MOMENT_MS = 5000;

/** What makes two history rows the same mining. Light on purpose: the migration keeps one per row, rows carry media. */
export interface MiningKey {
    readonly text: string;
    readonly word: string;
    readonly source: string;
    readonly position: number | undefined;
}

export const miningKey = (item: CopyHistoryItem): MiningKey => ({
    text: normalize(item.subtitle.text),
    word: normalize(item.word),
    source: normalize(sourceDisplayName(item)),
    position: miningPositionMs(item),
});

export const isSameMining = (a: MiningKey, b: MiningKey): boolean => {
    if (a.text !== b.text || a.word !== b.word || a.source !== b.source) {
        return false;
    }

    if (a.position === undefined || b.position === undefined) {
        return a.position === b.position;
    }

    return Math.abs(a.position - b.position) <= SAME_MOMENT_MS;
};
