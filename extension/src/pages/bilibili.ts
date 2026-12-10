import type { VideoDataSubtitleTrackDef } from '@metheus/common';
import { extractExtension } from '@/pages/util';

type JsonObject = Record<string, unknown>;

const objectValue = (value: unknown): JsonObject | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;

const nonEmptyString = (value: unknown): string | undefined =>
    typeof value === 'string' && value.length > 0 ? value : undefined;

const absoluteUrl = (url: string, baseUrl: string): string | undefined => {
    try {
        return new URL(url, baseUrl).href;
    } catch {
        return undefined;
    }
};

export function extractBilibiliTracks(value: unknown, baseUrl: string): VideoDataSubtitleTrackDef[] {
    const tracks: VideoDataSubtitleTrackDef[] = [];
    const data = objectValue(objectValue(value)?.data);

    if (Array.isArray(data?.subtitles)) {
        for (const value of data.subtitles) {
            const track = objectValue(value);
            const label = nonEmptyString(track?.lang);
            const language = nonEmptyString(track?.lang_key);
            const srt = objectValue(track?.srt);
            const rawUrl = nonEmptyString(srt?.url) ?? nonEmptyString(track?.url);

            if (label === undefined || language === undefined || rawUrl === undefined) {
                continue;
            }

            const url = absoluteUrl(rawUrl, baseUrl);

            if (url === undefined) {
                continue;
            }

            const extension = extractExtension(url, 'srt').toLowerCase();
            tracks.push({
                label,
                language,
                url,
                extension: extension === 'json' ? 'bbjson' : extension,
            });
        }
    }

    const mainlandSubtitles = objectValue(data?.subtitle)?.subtitles;

    if (Array.isArray(mainlandSubtitles)) {
        for (const value of mainlandSubtitles) {
            const track = objectValue(value);
            const language = nonEmptyString(track?.lan);
            const rawUrl = nonEmptyString(track?.subtitle_url);

            if (language === undefined || rawUrl === undefined) {
                continue;
            }

            const url = absoluteUrl(rawUrl, baseUrl);

            if (url === undefined) {
                continue;
            }

            tracks.push({
                label: nonEmptyString(track?.lan_doc) ?? language,
                language,
                url,
                extension: 'bbjson',
            });
        }
    }

    return tracks;
}

/**
 * bilibili.tv entrega la lista de subtitulos del episodio que se abre dentro del HTML, en
 * `window.__initialState` (`subtitleList: [{ key, title, url (json), assUrl }]`), y no la vuelve a pedir
 * por red: sin esto la pagina nunca veia pistas. Se busca `subtitleList` en todo el objeto (su
 * ubicacion cambia entre versiones del sitio). Se prefiere el ASS; si no hay, el JSON.
 */
export function extractBilibiliInitialStateTracks(state: unknown, baseUrl: string): VideoDataSubtitleTrackDef[] {
    const tracks: VideoDataSubtitleTrackDef[] = [];
    const seen = new Set<unknown>();
    const visit = (value: unknown, depth: number) => {
        if (depth > 12 || value === null || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) {
            for (const item of value) visit(item, depth + 1);
            return;
        }
        const object = value as JsonObject;
        // Ya montada la pagina, Vue la guarda como ref: `{ _rawValue: [...] }`.
        const ref = objectValue(object.subtitleList);
        const list = Array.isArray(object.subtitleList) ? object.subtitleList : (ref?._rawValue ?? ref?._value);
        if (Array.isArray(list)) {
            for (const item of list) {
                const track = objectValue(item);
                const language = nonEmptyString(track?.key);
                const rawUrl = nonEmptyString(track?.assUrl) ?? nonEmptyString(track?.url);
                const url = rawUrl === undefined ? undefined : absoluteUrl(rawUrl, baseUrl);
                if (language === undefined || url === undefined) continue;
                const extension = extractExtension(url, 'ass').toLowerCase();
                tracks.push({
                    label: nonEmptyString(track?.title) ?? language,
                    language,
                    url,
                    extension: extension === 'json' ? 'bbjson' : extension,
                });
            }
        }
        for (const key of Object.keys(object)) {
            if (key !== 'subtitleList') visit(object[key], depth + 1);
        }
    };
    visit(state, 0);
    return tracks.filter((track, i) => tracks.findIndex((other) => other.url === track.url) === i);
}
