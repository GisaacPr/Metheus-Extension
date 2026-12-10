import type { ImmersionSession } from '@metheus/common/contracts';
import { pageWordSource } from './page-word-source';

/** Streaming platforms whose time counts as immersion. Any other site does not. */
const TRACKED = new Set(['youtube', 'netflix', 'disney_plus', 'prime_video', 'hbo_max', 'crunchyroll', 'twitch']);
/** A tick never adds more than this (the tab slept, the machine was suspended). */
const MAX_STEP_MS = 15_000;
/** While it plays, the session is handed to the background at most this often. */
export const SEND_EVERY_MS = 60_000;
/** A pause this long ends the session: coming back later is a new one. */
const IDLE_MS = 30 * 60_000;

export interface PlaybackPage {
    href: string;
    /** Best title known: the subtitle file name, else the tab title. */
    title: string;
}

interface Open extends ImmersionSession {
    key: string;
    day: string;
    ms: number;
    sentSeconds: number;
    sentAt: number;
}

const localDay = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** Same video: origin + path, plus `v` on YouTube (an episode change on Netflix changes the path). */
const videoKey = (href: string) => {
    try {
        const url = new URL(href);
        return `${url.origin}${url.pathname}?${url.searchParams.get('v') ?? ''}`;
    } catch {
        return href;
    }
};

const randomId = () =>
    `imm_${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;

/**
 * Counts the time a video really plays. One session per video and day; `tick` is called every few seconds with
 * whether it counts now (playing, with subtitles), and returns the sessions due to be handed over.
 */
export class ImmersionClock {
    private open?: Open;
    private lastTick?: number;
    /** The span since the last tick counts only if it was playing at both ends. */
    private lastCounting = false;

    constructor(private readonly newId: () => string = randomId) {}

    tick(now: number, counting: boolean, page: PlaybackPage): ImmersionSession[] {
        const due: ImmersionSession[] = [];
        const key = videoKey(page.href);
        const day = localDay(now);
        if (this.open && (this.open.key !== key || this.open.day !== day || now - this.open.at > IDLE_MS)) {
            const last = this.flush();
            if (last) due.push(last);
            this.open = undefined;
        }

        const step =
            this.lastTick === undefined || !this.lastCounting
                ? 0
                : Math.max(0, Math.min(now - this.lastTick, MAX_STEP_MS));
        this.lastTick = now;
        this.lastCounting = counting;
        if (!counting) return due;

        const source = pageWordSource(undefined, { href: page.href, title: page.title }, now);
        if (!source || !TRACKED.has(source.platform)) return due;

        if (!this.open) {
            this.open = {
                id: this.newId(),
                key,
                day,
                platform: source.platform,
                seconds: 0,
                startedAt: now,
                at: now,
                ms: 0,
                sentSeconds: 0,
                sentAt: now,
            };
        }
        const open = this.open;
        open.ms += step;
        open.seconds = Math.floor(open.ms / 1000);
        open.at = now;
        // The title can show up later (the subtitles load after the video starts).
        if (source.title) open.title = source.title;
        if (source.url) open.url = source.url;

        if (now - open.sentAt >= SEND_EVERY_MS) {
            const snapshot = this.flush();
            if (snapshot) due.push(snapshot);
        }
        return due;
    }

    /** The open session if it grew since it was last handed over (pause, leaving the page). */
    flush(): ImmersionSession | undefined {
        const open = this.open;
        if (!open || open.seconds < 1 || open.seconds === open.sentSeconds) return undefined;
        open.sentSeconds = open.seconds;
        open.sentAt = open.at;
        const { id, platform, title, url, seconds, startedAt, at } = open;
        return { id, platform, ...(title ? { title } : {}), ...(url ? { url } : {}), seconds, startedAt, at };
    }
}

/**
 * Video title from a subtitle file name, "<video> - <track label>.<ext>" (video-data-sync-controller). Netflix
 * labels start with a language tag ("Sinners - en - English [CC].nfimsc"); elsewhere the label is one segment
 * ("How cells work - English.ytsrv3").
 */
export const titleFromSubtitleFile = (name: string | undefined) => {
    const base = (name ?? '').replace(/\.[a-z0-9]{2,8}$/i, '').trim();
    const tagged = base.search(/ - [a-z]{2,3}(?:-[A-Za-z0-9]{2,8})* - /);
    if (tagged > 0) return base.slice(0, tagged).trim();
    const last = base.lastIndexOf(' - ');
    return last > 0 ? base.slice(0, last).trim() : base;
};

/** Tabs whose title is only the site name: there the subtitle file names the video. */
const GENERIC_TAB = /^(netflix|disney\+|prime video|max|hbo max|crunchyroll)$/i;

/** Best title: the tab's (YouTube, Twitch...), or the one from the subtitle file when the tab only says "Netflix". */
export const playbackTitle = (tabTitle: string, subtitleFile: string | undefined) =>
    GENERIC_TAB.test(tabTitle.trim()) ? titleFromSubtitleFile(subtitleFile) || tabTitle : tabTitle;

const TICK_MS = 5_000;

/**
 * Runs the clock for one video of the page: it counts while the video plays with subtitles loaded, in the top
 * frame (an embedded player on another site, or the library player inside Metheus, does not count). Returns stop.
 */
export function trackImmersion(
    video: HTMLMediaElement,
    hasSubtitles: () => boolean,
    subtitleTitle: () => string | undefined
): () => void {
    if (typeof window === 'undefined' || window.top !== window) return () => undefined;
    const clock = new ImmersionClock();
    const send = (sessions: ImmersionSession[]) => {
        for (const session of sessions) {
            browser.runtime.sendMessage({ type: 'METHEUS_IMMERSION_SESSION', session }).catch(() => undefined);
        }
    };
    const page = (): PlaybackPage => ({
        href: window.location.href,
        title: playbackTitle(document.title, subtitleTitle()),
    });
    const playing = () =>
        !video.paused && !video.ended && video.readyState >= 3 && video.playbackRate > 0 && hasSubtitles();
    const tick = () => send(clock.tick(Date.now(), playing(), page()));
    const flush = () => {
        tick();
        const last = clock.flush();
        if (last) send([last]);
    };
    const onHidden = () => {
        if (document.visibilityState === 'hidden') flush();
    };
    const interval = setInterval(tick, TICK_MS);
    video.addEventListener('pause', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
        clearInterval(interval);
        video.removeEventListener('pause', flush);
        window.removeEventListener('pagehide', flush);
        document.removeEventListener('visibilitychange', onHidden);
        flush();
    };
}
