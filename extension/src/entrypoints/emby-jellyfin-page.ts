import type { VideoData, VideoDataSubtitleTrack } from '@metheus/common';
import { trackFromDef } from '@/pages/util';
import { asbError } from '@metheus/common/util/log';

declare const ApiClient: any | undefined;

export default defineUnlistedScript(() => {
    document.addEventListener(
        'asbplayer-get-synced-data',
        () => {
            void (async () => {
                const response: VideoData = { error: '', basename: '', subtitles: [] };
                if (!ApiClient) {
                    response.error = 'ApiClient is undefined';
                    return document.dispatchEvent(
                        new CustomEvent('asbplayer-synced-data', {
                            detail: response,
                        })
                    );
                }

                const deviceID = ApiClient.deviceId();

                let session;
                for (let attempt = 0; attempt < 5; attempt++) {
                    // Sin sesion todavia (el reproductor recien arranca) se reintenta: antes
                    // `sessions[0].PlayState` lanzaba en el primer intento y no habia reintento.
                    const sessions = await ApiClient.getSessions({ deviceId: deviceID }).catch(() => []);
                    session = Array.isArray(sessions) ? sessions[0] : undefined;
                    if (session?.PlayState?.MediaSourceId) {
                        break;
                    }
                    await new Promise((resolve) => setTimeout(resolve, 1000));
                }

                if (!session?.PlayState?.MediaSourceId || !session.NowPlayingItem) {
                    response.error = 'Failed to retrieve a valid MediaSourceId after 5 attempts';
                    return document.dispatchEvent(
                        new CustomEvent('asbplayer-synced-data', {
                            detail: response,
                        })
                    );
                }

                const mediaID = session.PlayState.MediaSourceId;
                const nowPlayingItem = session.NowPlayingItem;
                const path = nowPlayingItem.Path;
                response.basename = nowPlayingItem.FileName ?? (path ? path.split(/[\\/]/).pop() : nowPlayingItem.Name);

                const subtitles: VideoDataSubtitleTrack[] = [];
                (nowPlayingItem.MediaStreams ?? [])
                    .filter((stream: { IsTextSubtitleStream: any }) => stream.IsTextSubtitleStream)
                    .forEach(
                        (sub: { Codec: string; DisplayTitle: any; Language: any; Index: number; Path: string }) => {
                            const extension = 'srt';
                            const url =
                                ApiClient.serverAddress() +
                                '/Videos/' +
                                nowPlayingItem.Id +
                                '/' +
                                mediaID +
                                '/Subtitles/' +
                                sub.Index +
                                '/Stream.' +
                                extension;
                            subtitles.push(
                                trackFromDef({
                                    label: sub.DisplayTitle,
                                    language: sub.Language || '',
                                    url: url,
                                    extension,
                                })
                            );
                        }
                    );

                response.subtitles = subtitles;

                document.dispatchEvent(
                    new CustomEvent('asbplayer-synced-data', {
                        detail: response,
                    })
                );
            })().catch((e) => {
                asbError('emby-jellyfin', e);
                const error = e instanceof Error ? e.message : String(e);
                document.dispatchEvent(
                    new CustomEvent('asbplayer-synced-data', {
                        detail: { error },
                    })
                );
            });
        },
        false
    );
});
