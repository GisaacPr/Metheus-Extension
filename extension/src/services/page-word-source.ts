import { parseWordSource, platformFromUrl, type WordSource } from '@metheus/common/contracts';
import { videoSourceName } from './popup-history-item';

const SITE_SUFFIX = /\s*[|\-–—]\s*(YouTube|Netflix|Disney\+|Prime Video|Max|HBO Max|Crunchyroll|Twitch|Wikipedia)\s*$/i;
const SITE_ONLY = /^(YouTube|Netflix|Disney\+|Prime Video|Amazon\.?\w*|Max|HBO Max|Crunchyroll|Twitch)$/i;

/** Address worth keeping: YouTube with the second, streaming sites without tracking params, any other page as is. */
const sourceUrl = (href: string, platform: string, seconds?: number): string | undefined => {
    try {
        const url = new URL(href);
        if (platform === 'youtube') {
            const id = url.hostname.endsWith('youtu.be') ? url.pathname.slice(1) : url.searchParams.get('v');
            if (!id) return url.origin + url.pathname;
            return `https://www.youtube.com/watch?v=${id}${seconds ? `&t=${seconds}s` : ''}`;
        }
        if (platform === 'web' || platform === 'wikipedia') return url.origin + url.pathname + url.search;
        return url.origin + url.pathname;
    } catch {
        return undefined;
    }
};

/**
 * Where the word being mined on this page comes from: the site, the video or page title, the second of the video and
 * the sentence. It goes with the change that mines the word; the web keeps the first one.
 */
export const pageWordSource = (
    sentence: string | undefined,
    page: { href: string; title: string; videoTime?: number },
    now = Date.now()
): WordSource | undefined => {
    const platform = platformFromUrl(page.href);
    const seconds =
        typeof page.videoTime === 'number' && Number.isFinite(page.videoTime) && page.videoTime > 0
            ? Math.floor(page.videoTime)
            : undefined;
    const title = videoSourceName(undefined, page.title).replace(SITE_SUFFIX, '').trim();
    return parseWordSource({
        platform,
        title: SITE_ONLY.test(title) ? undefined : title,
        url: sourceUrl(page.href, platform, seconds),
        t: seconds,
        sentence,
        at: now,
    });
};

/** The same, read from the current tab. */
export const currentPageWordSource = (sentence: string | undefined): WordSource | undefined => {
    if (typeof window === 'undefined') return undefined;
    const video = document.querySelector('video');
    // Netflix keeps the tab title as "Netflix": the player's own title says the show and episode.
    const playerTitle = document.querySelector<HTMLElement>('[data-uia="video-title"]')?.innerText;
    return pageWordSource(sentence, {
        href: window.location.href,
        title: playerTitle?.replace(/\s+/g, ' ').trim() || document.title,
        videoTime: video?.currentTime,
    });
};
