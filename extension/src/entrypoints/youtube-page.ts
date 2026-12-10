import { asbError } from '@metheus/common/util/log';
import type { VideoData, VideoDataSubtitleTrack } from '@metheus/common';
import { poll, trackFromDef } from '@/pages/util';
import { createPublishGate } from '@/pages/publish-gate';
import { decodePoToken, fetchPlayerContextForPage } from '@/services/youtube';

declare global {
    interface Window {
        ytcfg: any;
    }
}

const inferVideoId = () => {
    const pathname = window.location.pathname;

    if (pathname) {
        const pathVideoId = /\/(shorts|embed)\/(.*)/.exec(pathname)?.[2];

        if (pathVideoId) {
            return pathVideoId;
        }
    }

    const params = new URLSearchParams(window.location.search);
    return params.get('v') ?? undefined;
};

const trackLabel = (track: any) =>
    track.name?.simpleText ||
    track.name?.runs?.[0]?.text ||
    track.displayName ||
    track.languageName ||
    track.languageCode;

const prepareTimedTextUrl = (url: URL) => {
    url.searchParams.set('fmt', 'srv3');
    url.searchParams.set('c', window.ytcfg?.get?.('INNERTUBE_CLIENT_NAME') || 'WEB');
};

const trackToSubtitleTrack = (track: any): VideoDataSubtitleTrack | undefined => {
    const timedTextUrl = track.url || track.baseUrl;
    const language = track.languageCode;

    if (!timedTextUrl || !language) {
        return undefined;
    }

    const url = new URL(timedTextUrl, window.location.href);
    prepareTimedTextUrl(url);

    const def = {
        label: trackLabel(track),
        language,
        url: url.toString(),
        extension: 'ytsrv3',
    };
    return trackFromDef(def);
};

const tracksToSubtitleTracks = (tracks: any[]): VideoDataSubtitleTrack[] =>
    tracks.flatMap((track) => {
        const subtitleTrack = trackToSubtitleTrack(track);
        return subtitleTrack === undefined ? [] : [subtitleTrack];
    });

interface YouTubeMoviePlayerElement extends Element {
    getAudioTrack?: () => { captionTracks?: any[] };
    getVideoData?: () => { title?: string; video_id?: string; author?: string };
    getDuration?: () => number;
}

const tracksFromPlayerAudioTrack = async (videoId: string) => {
    // YouTube's player exposes caption URLs after it has initialized the audio track. These URLs can include
    // runtime-only params such as POT that are not available in ytInitialPlayerResponse or sessionStorage.
    let info: { basename: string; subtitles: VideoDataSubtitleTrack[] } | undefined;
    const ready = await poll(() => {
        const player = document.querySelector<YouTubeMoviePlayerElement>('#movie_player');
        const playerVideoId = player?.getVideoData?.()?.video_id;
        const tracks = player?.getAudioTrack?.()?.captionTracks;

        if ((playerVideoId === undefined || playerVideoId === videoId) && Array.isArray(tracks) && tracks.length > 0) {
            // One entry without a usable url (the list is rebuilt while a video loads) must not hide the others.
            const trackWithPotParam = tracks.find((t) => {
                try {
                    return new URL(t?.url).searchParams.get('pot') !== null;
                } catch {
                    return false;
                }
            });
            if (trackWithPotParam === undefined) {
                return false;
            }

            const subtitles = tracksToSubtitleTracks(tracks);

            if (subtitles.length > 0) {
                info = {
                    basename: player?.getVideoData?.()?.title || '',
                    subtitles,
                };
                return true;
            }
        }

        return false;
    }, 5000);

    return ready ? info : undefined;
};

const androidInnerTubeTracks = async (videoId: string) => {
    if (typeof window.ytcfg?.get !== 'function') {
        return undefined;
    }

    const apiKey = window.ytcfg.get('INNERTUBE_API_KEY');

    if (!apiKey) {
        return undefined;
    }

    const response = await fetch(`https://${window.location.host}/youtubei/v1/player?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            context: {
                client: {
                    clientName: 'ANDROID',
                    clientVersion: '20.10.38',
                    hl: window.ytcfg.get('HL') || 'en',
                },
            },
            videoId,
        }),
    });

    if (response.status !== 200) {
        return undefined;
    }

    const payload = await response.json();
    const basename = payload.videoDetails?.title;

    if (typeof payload?.captions?.playerCaptionsTracklistRenderer?.captionTracks !== 'object') {
        return { basename };
    }

    const tracks = payload.captions.playerCaptionsTracklistRenderer.captionTracks;
    const subtitles: VideoDataSubtitleTrack[] = tracksToSubtitleTracks(tracks);
    return { basename, subtitles };
};

const timedTextTracksUsingPot = async (videoId: string) => {
    const pot = decodePoToken(videoId);

    if (!pot) {
        return undefined;
    }

    const playerContext = await fetchPlayerContextForPage();
    const tracks = playerContext?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const tracksWithPot = tracks.map((track: any) => {
        const baseUrl = track.baseUrl as string;
        const baseUrlWithHost = baseUrl.startsWith('/') ? `https://${window.location.host}${baseUrl}` : baseUrl;
        const url = new URL(baseUrlWithHost);
        url.searchParams.set('pot', pot.poToken);
        return { ...track, url: url.toString() };
    });
    const subtitles = tracksToSubtitleTracks(tracksWithPot);
    const basename = playerContext.videoDetails?.title;
    return { basename, subtitles };
};

// Sin pistas traducidas de YouTube (tlang): responden 429 siempre (verificado en vivo 2026-11-19, con y sin pot) y
// Metheus ya traduce cada linea por su cuenta.
const publishCurrentTracks = async ({
    isCurrent = () => true,
}: {
    /** False once a newer attempt superseded this one: it must not dispatch what it found. */
    isCurrent?: () => boolean;
} = {}) => {
    const response: VideoData = { error: '', basename: '', subtitles: [] };
    let videoId: string | undefined;

    try {
        videoId = inferVideoId();

        if (!videoId) {
            response.error = 'Could not determine video ID';
            return;
        }

        let basename: string = '';
        let subtitles: VideoDataSubtitleTrack[] | undefined;

        // Prefer YouTube's initialized player state because it contains runtime caption URL params that
        // can be absent from static player responses and hardcoded POT caches.
        const playerAudioTrackInfo = await tracksFromPlayerAudioTrack(videoId);

        if (playerAudioTrackInfo) {
            basename = playerAudioTrackInfo.basename;
            subtitles = playerAudioTrackInfo.subtitles;
        }

        const androidInnerTubeInfo = subtitles === undefined ? await androidInnerTubeTracks(videoId) : undefined;

        if (androidInnerTubeInfo) {
            basename = androidInnerTubeInfo.basename;
            subtitles = androidInnerTubeInfo.subtitles;
        }

        if (subtitles === undefined || !basename) {
            const timedTextUsingPotInfo = await timedTextTracksUsingPot(videoId);

            if (timedTextUsingPotInfo) {
                basename = basename || timedTextUsingPotInfo?.basename;
                subtitles = subtitles ?? timedTextUsingPotInfo?.subtitles;
            }
        }

        response.basename = basename || document.title;
        response.subtitles = subtitles ?? [];
        // No tracks yet is not "done": on a slow PC the player can still be starting. Returning nothing lets the
        // gate retry (2, 4, 8 s) instead of leaving the video without subtitles until the user asks by hand.
        return response.subtitles.length > 0 ? videoId : undefined;
    } catch (error) {
        asbError('youtube', error);
        if (error instanceof Error) {
            response.error = error.message;
        } else {
            response.error = String(error);
        }
    } finally {
        // Do not publish subs if the video ID changed during track extraction - e.g. likely to happen on Shorts
        if (videoId === inferVideoId() && isCurrent()) {
            document.dispatchEvent(
                new CustomEvent('asbplayer-synced-data', {
                    detail: response,
                })
            );
        }
    }
};

const hasPot = (track: any) => {
    try {
        return new URL(track?.url).searchParams.get('pot') !== null;
    } catch {
        return false;
    }
};

/** Without the client (`c`) timedtext answers 200 with an empty body, even with the token. */
const previewTrackUrl = (raw: unknown) => {
    try {
        const url = new URL(String(raw), window.location.href);
        url.searchParams.set('c', window.ytcfg?.get?.('INNERTUBE_CLIENT_NAME') || 'WEB');
        return url.toString();
    } catch {
        return '';
    }
};

/**
 * The thumbnail the user points at plays an inline preview: its player already holds that video's caption
 * tracks, with the token timedtext asks for. They go to the thumbnail counters (thumbnail-word-stats.ts).
 * A preview without tracks is told after 4 s (the video has none, or its player never got them).
 */
const watchInlinePreview = () => {
    let told: string | undefined;
    let waiting: { videoId: string; since: number } | undefined;
    setInterval(() => {
        const player = document.getElementById('inline-preview-player') as YouTubeMoviePlayerElement | null;
        const videoId = player?.getVideoData?.()?.video_id;
        if (!videoId || videoId === told) return;
        if (waiting?.videoId !== videoId) waiting = { videoId, since: Date.now() };
        const tracks = player?.getAudioTrack?.()?.captionTracks;
        const ready = Array.isArray(tracks) && tracks.some(hasPot);
        if (!ready && Date.now() - waiting.since < 4000) return;
        told = videoId;
        const data = player?.getVideoData?.();
        const duration = player?.getDuration?.();
        document.dispatchEvent(
            new CustomEvent('metheus-inline-preview-tracks', {
                detail: {
                    videoId,
                    title: typeof data?.title === 'string' ? data.title : undefined,
                    channel: typeof data?.author === 'string' ? data.author : undefined,
                    durationSeconds: typeof duration === 'number' && duration > 0 ? duration : undefined,
                    tracks: (Array.isArray(tracks) ? tracks : []).map((track: any) => ({
                        language: String(track?.languageCode ?? ''),
                        kind: String(track?.kind ?? ''),
                        url: previewTrackUrl(track?.url),
                    })),
                },
            })
        );
    }, 300);
};

export default defineUnlistedScript(() => {
    watchInlinePreview();

    // A fetch that never answers (flaky network, stalled tab) must not stop SPA navigation from publishing another
    // video's tracks, and a video that keeps failing must not be retried on every 500 ms tick.
    const gate = createPublishGate({
        inferVideoId,
        publish: (isCurrent) => publishCurrentTracks({ isCurrent }),
        onError: (error) => asbError('youtube', error),
    });

    document.addEventListener(
        'asbplayer-get-synced-data',
        () => {
            void (async () => {
                // An explicit request wins over an automatic attempt in flight.
                gate.supersede();
                gate.markPublished(await publishCurrentTracks());
            })().catch((error) => {
                document.dispatchEvent(
                    new CustomEvent('asbplayer-synced-data', {
                        detail: { error: error instanceof Error ? error.message : String(error) },
                    })
                );
            });
        },
        false
    );

    // Auto-detect SPA navigation events from YouTube
    window.addEventListener('yt-navigate-finish', () => {
        void gate.check().catch((error) => asbError('youtube', error));
    });

    window.addEventListener('yt-page-data-updated', () => {
        void gate.check().catch((error) => asbError('youtube', error));
    });

    // Fallback polling for shorts and url changes
    setInterval(() => {
        void gate.check().catch((error) => asbError('youtube', error));
    }, 500);
});
