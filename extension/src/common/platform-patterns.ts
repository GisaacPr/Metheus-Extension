export const STREAMING_PLATFORMS: string[] = [
    '*://www.netflix.com/*',
    '*://*.youtube.com/*',
    '*://tver.jp/*',
    '*://www.b-ch.com/*',
    '*://www.amazon.com/*',
    '*://www.primevideo.com/*',
    '*://www.hulu.jp/*',
    '*://www.hulu.com/*',
    '*://www.disneyplus.com/*',
    '*://www.apps.disneyplus.com/*',
    '*://video.unext.jp/*',
    '*://*.viki.com/*',
    '*://osnplus.com/*',
    '*://*.osnplus.com/*',
    '*://www.bilibili.tv/*',
    '*://tv.nrk.no/*',
    '*://areena.yle.fi/*',
    // Only the player hosts: any subdomain would widen the permissions and Chrome would disable the
    // extension on update until each user accepts them again.
    '*://play.max.com/*',
    '*://play.hbomax.com/*',
    '*://web.stremio.com/*',
    '*://cijapanese.com/*',
    '*://*.cijapanese.com/*',
    '*://www.iwanttfc.com/*',
    '*://www.svtplay.se/*',
    '*://urplay.se/*',
    '*://archive.org/*',
    '*://*.archive.org/*',
    '*://www.twitch.tv/*',
    '*://*.twitch.tv/*',
    '*://*.crunchyroll.com/*',
    '*://www.bilibili.com/*',
    '*://nijapanese.com/*',
    '*://*.nijapanese.com/*',
    '*://rutube.ru/*',
    '*://*.rutube.ru/*',
    '*://ok.ru/*',
    '*://*.ok.ru/*',
    '*://vkvideo.ru/*',
    '*://*.vkvideo.ru/*',
    '*://app.dreaming.com/*',
];

const POPULAR_SITES: string[] = [
    '*://*.reddit.com/*',
    '*://*.github.com/*',
    '*://*.x.com/*',
    '*://*.twitter.com/*',
    '*://*.instagram.com/*',
    '*://*.facebook.com/*',
    '*://*.tiktok.com/*',
    '*://*.wikipedia.org/*',
    '*://*.linkedin.com/*',
    '*://*.medium.com/*',
    '*://*.quora.com/*',
    '*://*.stackoverflow.com/*',
    '*://*.stackexchange.com/*',
    '*://*.tumblr.com/*',
    '*://*.discord.com/*',
    '*://web.whatsapp.com/*',
    '*://web.telegram.org/*',
    '*://*.bbc.com/*',
    '*://*.bbc.co.uk/*',
    '*://*.theguardian.com/*',
    '*://*.nytimes.com/*',
    '*://*.cnn.com/*',
    '*://*.wired.com/*',
    '*://*.theverge.com/*',
    '*://*.substack.com/*',
    '*://*.imdb.com/*',
    '*://*.goodreads.com/*',
    '*://news.ycombinator.com/*',
    '*://*.dev.to/*',
    '*://*.forbes.com/*',
    '*://*.bloomberg.com/*',
    '*://*.pinterest.com/*',
    '*://open.spotify.com/*',
    '*://*.producthunt.com/*',
    '*://*.patreon.com/*',
    '*://*.genius.com/*',
    '*://*.wordpress.com/*',
    '*://*.duolingo.com/*',
];

export const ALL_PLATFORMS: string[] = [...STREAMING_PLATFORMS, ...POPULAR_SITES];

export function isUrlInPatterns(url: string, patterns: string[]): boolean {
    try {
        const urlObj = new URL(url);
        const hostname = urlObj.hostname;

        for (const pattern of patterns) {
            const match = pattern.match(/^\*:\/\/(\*\.)?(.+?)\/\*$/);
            if (!match) continue;

            const hasWildcard = !!match[1];
            const domain = match[2];

            if (hasWildcard) {
                if (hostname === domain || hostname.endsWith('.' + domain)) return true;
            } else {
                if (hostname === domain) return true;
            }
        }
    } catch {
        return false;
    }
    return false;
}
