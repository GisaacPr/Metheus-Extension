import type { VideoDataSubtitleTrack, VideoDataSubtitleTrackDef } from '@metheus/common';
import { extractExtension, trackId } from '@/pages/util';

/**
 * Pistas de `timedTextUrls.result.subtitleUrls`. Una entrada sin `url` o sin `languageCode` se salta: antes
 * `languageCode.toLowerCase()` lanzaba y el video quedaba sin ninguna pista.
 */
export const amazonSubtitleTracks = (subtitleUrls: unknown): VideoDataSubtitleTrack[] => {
    if (!Array.isArray(subtitleUrls)) {
        return [];
    }

    const tracks: VideoDataSubtitleTrack[] = [];

    for (const track of subtitleUrls) {
        if (typeof track?.url !== 'string' || track.url === '') {
            continue;
        }

        const language = typeof track.languageCode === 'string' ? track.languageCode.toLowerCase() : undefined;
        const def: VideoDataSubtitleTrackDef = {
            label: typeof track.displayName === 'string' ? track.displayName : (language ?? 'subtitle'),
            language,
            url: track.url,
            extension: extractExtension(track.url, 'ttml2'),
        };

        tracks.push({ id: trackId(def), ...def });
    }

    return tracks;
};
