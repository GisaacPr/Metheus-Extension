/**
 * Word counters on YouTube thumbnails, like the ones on the web library covers (known / learning / new).
 *
 * Only for the thumbnail the user points at: that is when YouTube plays its inline preview and its player
 * (`#inline-preview-player`) already holds the video's caption tracks, signed with the token (`pot`) that
 * timedtext asks for. `youtube-page.ts` (page world) reads them and sends `metheus-inline-preview-tracks`;
 * here the track in the target language is downloaded once, its distinct words are kept, and the counters
 * are drawn on the thumbnail. They stay on every thumbnail already counted and follow the Colors button.
 *
 * Same rule as the web (`content-stats-cache.ts`): distinct words with a letter; 5 and up known (99, ignored,
 * included), 1-4 learning, everything else new. Forms painted through their lemma are not counted as known.
 * After the counters, the comprehension % in the web's colors, and on hover the web's table (word-stats chips of the
 * library covers, `Metheus/src/components/library/WordStatChip.tsx`).
 *
 * YouTube's inline preview is a layer of its own (`ytd-video-preview`) laid over the thumbnail: the counters are also
 * drawn on it, top left (bottom left is taken by the subtitles and the progress bar).
 */
import { normalizeWord } from '@metheus/common/l-plus-one';
import { isKnownWordStatus, isLearningWordStatus } from '@metheus/common/word-status';
import { type ContributionWord, toSrt } from './subtitle-contributions';
import { normalizeLangCode } from './language-utils';
import { tokenizeText } from './subtitle-colorizer';

export const INLINE_PREVIEW_TRACKS_EVENT = 'metheus-inline-preview-tracks';

export interface PreviewTrack {
    language: string;
    /** 'asr' for automatic captions, '' for the uploader's. */
    kind: string;
    url: string;
}

/** What the preview player says about its video (for the subtitles collected for the web). */
export interface PreviewMeta {
    title?: string;
    channel?: string;
    durationSeconds?: number;
}

export interface WordStats {
    known: number;
    learning: number;
    newWords: number;
}

// Same test as the web tokenizer: a token without a letter (a number, a symbol) is not a word.
const HAS_LETTER = /[A-Za-zÀ-ÿĀ-ſƀ-ɏͰ-ϿЀ-ӿ぀-ヿ㐀-鿿가-힯]/;

/** Distinct normalized words of a text, as the web counts them. */
export const distinctWords = (text: string, language: string): string[] => {
    const words = new Set<string>();
    for (const token of tokenizeText(text, language)) {
        if (!token.isWord || !HAS_LETTER.test(token.text)) continue;
        const word = normalizeWord(token.text, language);
        if (word) words.add(word);
    }
    return [...words];
};

export const countWordStats = (words: string[], statusOf: (word: string) => number | null): WordStats => {
    const stats: WordStats = { known: 0, learning: 0, newWords: 0 };
    for (const word of words) {
        const status = statusOf(word);
        if (isKnownWordStatus(status)) stats.known++;
        else if (isLearningWordStatus(status)) stats.learning++;
        else stats.newWords++;
    }
    return stats;
};

// Comprehension, copied from the web (`Metheus/src/lib/comprehension.ts`): keep both in step.
/** Known distinct words over distinct words. */
export const knownPercent = (stats: WordStats): number | null => {
    const total = stats.known + stats.learning + stats.newWords;
    return total > 0 ? Math.round((stats.known / total) * 100) : null;
};

export type ComprehensionBand = 'easy' | 'ideal' | 'hard';
const IDEAL_BAND = { min: 70, max: 85 } as const;
/** Below this many known words in the language the % says nothing about the video yet: no band. */
export const MIN_VOCABULARY_FOR_BAND = 100;

export const comprehensionBand = (percent: number | null, knownVocabulary: number): ComprehensionBand | null => {
    if (percent === null || knownVocabulary < MIN_VOCABULARY_FOR_BAND) return null;
    if (percent > IDEAL_BAND.max) return 'easy';
    return percent >= IDEAL_BAND.min ? 'ideal' : 'hard';
};

/** Gradual color of the % on a dark background: green in the ideal band, toward red below it, paler above it. */
export const comprehensionColor = (percent: number): string => {
    const p = Math.max(0, Math.min(100, percent));
    const RED_AT = 40;
    let hue = 111;
    let saturation = 100;
    let lightness = 54;
    if (p < IDEAL_BAND.min) {
        const t = Math.max(0, (p - RED_AT) / (IDEAL_BAND.min - RED_AT));
        hue = (352 + (111 + 8) * t) % 360;
        lightness = 62 - 8 * t;
    } else if (p > IDEAL_BAND.max) {
        const t = (p - IDEAL_BAND.max) / (100 - IDEAL_BAND.max);
        saturation = 100 - 45 * t;
        lightness += 24 * t;
    }
    return `hsl(${Math.round(hue)} ${Math.round(saturation)}% ${Math.round(lightness)}%)`;
};

/** The uploader's track wins over the automatic one: the automatic one mishears words. */
export const pickTrack = (tracks: PreviewTrack[], target: string): PreviewTrack | undefined => {
    const wanted = normalizeLangCode(target);
    const matching = tracks.filter((track) => track.url && normalizeLangCode(track.language) === wanted);
    return matching.find((track) => track.kind !== 'asr') ?? matching[0];
};

const json3Lines = (payload: any): { start: number; end: number; text: string }[] =>
    (Array.isArray(payload?.events) ? payload.events : []).flatMap((event: any) => {
        const text = (Array.isArray(event?.segs) ? event.segs : [])
            .map((seg: any) => (typeof seg?.utf8 === 'string' ? seg.utf8 : ''))
            .join('')
            .trim();
        const start = Number(event?.tStartMs);
        if (!text || !Number.isFinite(start)) return [];
        return [{ start, end: start + (Number(event?.dDurationMs) || 0), text }];
    });

/** A timedtext response in `fmt=json3` as SRT. */
export const json3Srt = (payload: any): string => toSrt(json3Lines(payload));

/** Words of a timedtext response in `fmt=json3`, each with its start (`tOffsetMs` is relative to the line). */
export const json3Words = (payload: any): ContributionWord[] =>
    (Array.isArray(payload?.events) ? payload.events : []).flatMap((event: any) => {
        const start = Number(event?.tStartMs);
        if (!Number.isFinite(start) || !Array.isArray(event?.segs)) return [];
        return event.segs.flatMap((seg: any): ContributionWord[] => {
            const text = typeof seg?.utf8 === 'string' ? seg.utf8.trim() : '';
            return text ? [[start + (Number(seg.tOffsetMs) || 0), text]] : [];
        });
    });

/** Text of a timedtext response in `fmt=json3`. */
export const json3Text = (payload: any): string =>
    (Array.isArray(payload?.events) ? payload.events : [])
        .flatMap((event: any) => (Array.isArray(event?.segs) ? event.segs : []))
        .map((seg: any) => (typeof seg?.utf8 === 'string' ? seg.utf8 : ''))
        .join(' ');

export const videoIdOfHref = (href: string | null | undefined): string | undefined => {
    if (!href) return undefined;
    try {
        const url = new URL(href, 'https://www.youtube.com');
        return url.searchParams.get('v') ?? /^\/shorts\/([\w-]+)/.exec(url.pathname)?.[1] ?? undefined;
    } catch {
        return undefined;
    }
};

const CHIP_HOST = 'metheus-thumb-stats';
const MAX_VIDEOS = 300;

/** The counters themselves (also next to the title of the video being watched: video-word-stats-controller). */
export const CHIPS_CSS = `
.row { display: inline-flex; gap: 4px; pointer-events: auto; }
.chip { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 999px;
    font: 700 12px/1 Roboto, Arial, sans-serif; font-variant-numeric: tabular-nums; color: #000; }
.known { background: rgba(57, 255, 20, 0.95); }
.learning { background: rgba(255, 184, 0, 0.95); }
.new { background: rgba(0, 240, 255, 0.95); }
.none { background: rgba(0, 0, 0, 0.75); color: #fff; padding: 0 5px; }
.fit { background: rgba(0, 0, 0, 0.85); }
`;

const CHIP_CSS = `
:host { all: initial; position: absolute; left: 6px; bottom: 6px; z-index: 5; pointer-events: none; }
:host([data-at='top']) { top: 6px; bottom: auto; }
${CHIPS_CSS}`;

const TIP_HOST = 'metheus-thumb-stats-tip';
const TIP_WIDTH = 232;
const TIP_GAP = 8;
const TIP_MARGIN = 8;
// The web's table: dark glass without a drop shadow, 12 px text, one row per color.
const TIP_CSS = `
:host { all: initial; position: fixed; z-index: 2147483647; pointer-events: none; }
.tip { box-sizing: border-box; width: ${TIP_WIDTH}px; padding: 16px; border-radius: 16px; color: #fff;
    font: 400 12px/1.25 Roboto, Arial, sans-serif; background: rgba(0, 0, 0, 0.8); border: 1px solid rgba(255, 255, 255, 0.1);
    -webkit-backdrop-filter: blur(20px) saturate(1.6); backdrop-filter: blur(20px) saturate(1.6);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08); }
.head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.label { color: #d4d4d8; font-weight: 500; }
.band { margin-top: 4px; font-size: 14px; font-weight: 700; line-height: 1; }
.pct { font-size: 28px; font-weight: 900; line-height: 1; font-variant-numeric: tabular-nums; }
.bars { display: flex; gap: 2px; height: 6px; margin-bottom: 16px; }
.bars span { min-width: 4px; border-radius: 999px; }
.rows { display: grid; gap: 10px; }
.r { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.r .label { display: flex; align-items: center; gap: 8px; }
.dot { width: 10px; height: 10px; border-radius: 999px; flex-shrink: 0; }
.n { font: 700 14px/1 ui-monospace, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
`;
const KIND_COLOR = { known: '#39ff14', learning: '#ffb800', new: '#00f0ff' } as const;

/** Texts of the table, in the extension's language (common/locales, `thumbStats.*`). */
export type ThumbStatsLabels = Partial<
    Record<'comprehension' | 'known' | 'learning' | 'new' | 'ideal' | 'hard' | 'easy', string>
>;

const escapeHtml = (text: string) =>
    text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// "CC" crossed out: the video has no track in the language studied. No text, it reads in any language.
const NO_TRACK_ICON =
    '<svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true"><rect x="1" y="1" width="16" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><text x="9" y="8.6" text-anchor="middle" font-size="6.5" font-weight="700" fill="currentColor" font-family="Arial">CC</text><line x1="2" y1="11" x2="16" y2="1" stroke="currentColor" stroke-width="1.4"/></svg>';

type VideoEntry = {
    tracks: PreviewTrack[];
    meta?: PreviewMeta;
    language?: string;
    words?: string[] | null;
    loading?: boolean;
};

export interface FetchedPreviewTrack {
    videoId: string;
    track: PreviewTrack;
    /** Every track the video has: the automatic one tells the spoken language. */
    tracks: PreviewTrack[];
    meta: PreviewMeta;
    /** The timedtext response, `fmt=json3`. */
    payload: any;
}

export interface ThumbnailWordStatsDeps {
    targetLanguage: () => string;
    statusOf: (word: string, language: string) => number | null;
    /** Downloads a track in `fmt=json3`. */
    fetchTrack?: (url: string) => Promise<any>;
    /** A track was downloaded (its subtitles go to the queue for the web). */
    onTrackFetched?: (fetched: FetchedPreviewTrack) => void;
    /** Known words of the language: under `MIN_VOCABULARY_FOR_BAND` there is no band nor % chip. */
    knownVocabulary?: (language: string) => number;
    /** Texts of the hover table. */
    labels?: () => ThumbStatsLabels;
}

const defaultFetchTrack = async (url: string) => {
    const u = new URL(url, location.href);
    u.searchParams.set('fmt', 'json3');
    const response = await fetch(u.toString(), { credentials: 'include' });
    if (!response.ok) throw new Error(`timedtext ${response.status}`);
    const body = await response.text();
    if (!body) throw new Error('timedtext empty');
    return JSON.parse(body);
};

export class ThumbnailWordStats {
    private readonly videos = new Map<string, VideoEntry>();
    private vocabulary: { language: string; known: number } | undefined;
    private running = false;
    private sweepTimer: ReturnType<typeof setInterval> | undefined;

    constructor(private readonly deps: ThumbnailWordStatsDeps) {}

    start() {
        if (this.running) return;
        this.running = true;
        document.addEventListener(INLINE_PREVIEW_TRACKS_EVENT, this.onTracks);
        document.addEventListener('mouseover', this.onMouseOver, { capture: true, passive: true });
        // YouTube reuses thumbnail elements for other videos (scroll, navigation): a counter must not stay on one.
        this.sweepTimer = setInterval(() => this.sweep(), 2000);
        this.redrawAll();
    }

    stop() {
        if (!this.running) return;
        this.running = false;
        document.removeEventListener(INLINE_PREVIEW_TRACKS_EVENT, this.onTracks);
        document.removeEventListener('mouseover', this.onMouseOver, { capture: true });
        clearInterval(this.sweepTimer);
        document.querySelectorAll(CHIP_HOST).forEach((chip) => chip.remove());
        this.hideTip();
    }

    /** Statuses changed (a word marked, sync): every counter shown is recounted. */
    redrawAll() {
        if (!this.running) return;
        this.vocabulary = undefined;
        for (const videoId of this.videos.keys()) this.render(videoId);
    }

    private readonly onTracks = (event: Event) => {
        const detail = (event as CustomEvent).detail;
        const videoId = typeof detail?.videoId === 'string' ? detail.videoId : undefined;
        if (!videoId || !Array.isArray(detail.tracks)) return;
        const tracks: PreviewTrack[] = detail.tracks
            .filter((track: any) => track && typeof track.language === 'string' && typeof track.url === 'string')
            .map((track: any) => ({ language: track.language, kind: String(track.kind ?? ''), url: track.url }));
        const meta: PreviewMeta = {
            title: typeof detail.title === 'string' ? detail.title : undefined,
            channel: typeof detail.channel === 'string' ? detail.channel : undefined,
            durationSeconds: typeof detail.durationSeconds === 'number' ? detail.durationSeconds : undefined,
        };
        const previous = this.videos.get(videoId);
        this.videos.delete(videoId);
        this.videos.set(videoId, previous?.words !== undefined ? { ...previous, tracks, meta } : { tracks, meta });
        if (this.videos.size > MAX_VIDEOS) this.videos.delete(this.videos.keys().next().value!);
        void this.ensureWords(videoId);
    };

    private readonly onMouseOver = (event: Event) => {
        const anchor = (event.target as Element | null)?.closest?.('a[href]');
        const videoId = videoIdOfHref(anchor?.getAttribute('href'));
        if (videoId && this.videos.has(videoId)) this.render(videoId);
        // The preview closes a moment after the pointer leaves it: its thumbnail's counters come back then.
        else setTimeout(hideCoveredChips, 400);
    };

    private async ensureWords(videoId: string) {
        const entry = this.videos.get(videoId);
        if (!entry || entry.loading) return;
        const language = this.deps.targetLanguage();
        if (entry.words !== undefined && entry.language === language) {
            this.render(videoId);
            return;
        }
        const track = pickTrack(entry.tracks, language);
        entry.language = language;
        if (!track) {
            entry.words = null;
            this.render(videoId);
            return;
        }
        entry.loading = true;
        try {
            const payload = await (this.deps.fetchTrack ?? defaultFetchTrack)(track.url);
            entry.words = distinctWords(json3Text(payload), language);
            this.deps.onTrackFetched?.({ videoId, track, tracks: entry.tracks, meta: entry.meta ?? {}, payload });
        } catch {
            // Nothing is drawn; the next hover tries again.
            entry.words = undefined;
        } finally {
            entry.loading = false;
        }
        this.render(videoId);
    }

    private render(videoId: string) {
        if (!this.running) return;
        const entry = this.videos.get(videoId);
        if (!entry) return;
        const language = this.deps.targetLanguage();
        if (entry.language !== language) {
            void this.ensureWords(videoId);
            return;
        }
        if (entry.words === undefined) return;
        const stats = entry.words && countWordStats(entry.words, (word) => this.deps.statusOf(word, language));
        const percent = stats ? knownPercent(stats) : null;
        const band = comprehensionBand(percent, this.knownVocabulary(language));
        const html = `<style>${CHIP_CSS}</style>${chipsHtml(stats, percent, band)}`;
        const targets = [
            ...thumbnailsOf(videoId).map((element) => ({ element, top: false })),
            ...previewsOf(videoId).map((element) => ({ element, top: true })),
        ];
        for (const { element, top } of targets) {
            let host = element.querySelector<HTMLElement>(`:scope > ${CHIP_HOST}`);
            if (!host) {
                host = document.createElement(CHIP_HOST);
                host.attachShadow({ mode: 'open' });
                if (getComputedStyle(element).position === 'static') element.style.position = 'relative';
                if (top) host.dataset.at = 'top';
                host.addEventListener('mouseenter', () => this.showTip(host!));
                host.addEventListener('mouseleave', () => this.hideTip());
                element.appendChild(host);
            }
            host.dataset.videoId = videoId;
            host.shadowRoot!.innerHTML = html;
        }
        hideCoveredChips();
    }

    private knownVocabulary(language: string) {
        if (this.vocabulary?.language !== language) {
            this.vocabulary = { language, known: this.deps.knownVocabulary?.(language) ?? 0 };
        }
        return this.vocabulary.known;
    }

    /** The web's table, over the counters (below them when there is no room above). */
    private showTip(host: HTMLElement) {
        const entry = host.dataset.videoId ? this.videos.get(host.dataset.videoId) : undefined;
        const row = host.shadowRoot?.querySelector('.row');
        if (!entry?.words || !row) return;
        const language = this.deps.targetLanguage();
        const stats = countWordStats(entry.words, (word) => this.deps.statusOf(word, language));
        const percent = knownPercent(stats);
        const band = comprehensionBand(percent, this.knownVocabulary(language));
        showWordStatsTip(row, stats, percent, band, this.deps.labels?.() ?? {});
    }

    private readonly hideTip = () => hideWordStatsTip();

    private sweep() {
        document.querySelectorAll<HTMLElement>(CHIP_HOST).forEach((host) => {
            if (hostVideoId(host) !== host.dataset.videoId) host.remove();
        });
        hideCoveredChips();
    }
}

/**
 * While the preview plays, the thumbnail's own counters are hidden: on the home grid the preview is shorter than the
 * thumbnail and they peeked out under it (the preview carries its own, at the top).
 */
const hideCoveredChips = () => {
    const playing = new Set(
        [...document.querySelectorAll(`${PREVIEW}.ytdVideoPreviewActive`)].map((preview) => previewVideoId(preview))
    );
    document.querySelectorAll<HTMLElement>(`${CHIP_HOST}:not([data-at])`).forEach((host) => {
        host.style.visibility = playing.has(host.dataset.videoId) ? 'hidden' : '';
    });
};

let tipHost: HTMLElement | undefined;

/**
 * The web's table over the counters (below them when there is no room above). In fullscreen only the fullscreen
 * element is drawn: the table goes inside it.
 */
export const showWordStatsTip = (
    anchorElement: Element,
    stats: WordStats,
    percent: number | null,
    band: ComprehensionBand | null,
    labels: ThumbStatsLabels
) => {
    if (!tipHost) {
        tipHost = document.createElement(TIP_HOST);
        tipHost.attachShadow({ mode: 'open' });
    }
    const tip = tipHost;
    tip.shadowRoot!.innerHTML = `<style>${TIP_CSS}</style>${tipHtml(stats, percent, band, labels)}`;
    tip.style.visibility = 'hidden';
    (document.fullscreenElement ?? document.documentElement).appendChild(tip);
    const anchor = anchorElement.getBoundingClientRect();
    const height = tip.getBoundingClientRect().height;
    const left = Math.max(TIP_MARGIN, Math.min(anchor.left, window.innerWidth - TIP_WIDTH - TIP_MARGIN));
    let top = anchor.top - height - TIP_GAP;
    if (top < TIP_MARGIN) top = Math.min(anchor.bottom + TIP_GAP, window.innerHeight - height - TIP_MARGIN);
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(TIP_MARGIN, top)}px`;
    tip.style.visibility = 'visible';
    window.addEventListener('scroll', hideWordStatsTip, { capture: true, passive: true, once: true });
};

export const hideWordStatsTip = () => {
    tipHost?.remove();
};

export const chipsHtml = (stats: WordStats | null, percent: number | null, band: ComprehensionBand | null) => {
    if (!stats) return `<div class="row"><span class="chip none">${NO_TRACK_ICON}</span></div>`;
    return (
        '<div class="row">' +
        `<span class="chip known">${stats.known}</span>` +
        (stats.learning > 0 ? `<span class="chip learning">${stats.learning}</span>` : '') +
        `<span class="chip new">${stats.newWords}</span>` +
        // The % only when it can be judged (band), as on the web: it is what a video is chosen by.
        (band && percent !== null
            ? `<span class="chip fit" style="color:${comprehensionColor(percent)}">${percent}%</span>`
            : '') +
        '</div>'
    );
};

const tipHtml = (
    stats: WordStats,
    percent: number | null,
    band: ComprehensionBand | null,
    labels: ThumbStatsLabels
) => {
    const color = band && percent !== null ? comprehensionColor(percent) : '#fff';
    const rows = [
        { kind: 'known', count: stats.known, label: labels.known ?? 'Known' },
        { kind: 'learning', count: stats.learning, label: labels.learning ?? 'Learning' },
        { kind: 'new', count: stats.newWords, label: labels.new ?? 'New' },
    ] as const;
    const head =
        percent === null
            ? ''
            : '<div class="head"><div>' +
              `<div class="label">${escapeHtml(labels.comprehension ?? 'Comprehension')}</div>` +
              (band ? `<div class="band" style="color:${color}">${escapeHtml(labels[band] ?? band)}</div>` : '') +
              `</div><div class="pct" style="color:${color}">${percent}%</div></div>` +
              '<div class="bars">' +
              rows
                  .filter((row) => row.count > 0)
                  .map((row) => `<span style="flex:${row.count} 1 0;background:${KIND_COLOR[row.kind]}"></span>`)
                  .join('') +
              '</div>';
    return (
        `<div class="tip">${head}<div class="rows">` +
        rows
            .map(
                (row) =>
                    `<div class="r"><span class="label"><span class="dot" style="background:${KIND_COLOR[row.kind]}"></span>` +
                    `${escapeHtml(row.label)}</span><span class="n" style="color:${KIND_COLOR[row.kind]}">` +
                    `${row.count.toLocaleString()}</span></div>`
            )
            .join('') +
        '</div></div>'
    );
};

/** The video a counter belongs to: its thumbnail's link, or the link of the preview it sits on. */
const hostVideoId = (host: HTMLElement): string | undefined => {
    const parent = host.parentElement;
    if (!parent) return undefined;
    if (parent.matches(PREVIEW)) return previewVideoId(parent);
    return videoIdOfHref((parent.closest('a[href]') ?? parent).getAttribute('href'));
};

const PREVIEW = 'ytd-video-preview';
const previewVideoId = (preview: Element) => videoIdOfHref(preview.querySelector('a[href]')?.getAttribute('href'));
const previewsOf = (videoId: string): HTMLElement[] =>
    [...document.querySelectorAll<HTMLElement>(PREVIEW)].filter((preview) => previewVideoId(preview) === videoId);

/** The thumbnail anchors (the ones holding an image) that link to this video. */
// Not thumbnails: a link with a time (`&t=`, a moment of the video), the chapter list of a search result and the
// inline preview's own layer.
const NOT_A_THUMBNAIL = '#video-preview, ytd-macro-markers-list-item-renderer';
const thumbnailsOf = (videoId: string): HTMLElement[] =>
    [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/watch?v="], a[href^="/shorts/"]')].filter(
        (anchor) =>
            videoIdOfHref(anchor.getAttribute('href')) === videoId &&
            !/[?&]t=/.test(anchor.getAttribute('href') ?? '') &&
            !anchor.closest(NOT_A_THUMBNAIL) &&
            anchor.querySelector('img') !== null
    );
