import { extractBilibiliInitialStateTracks, extractBilibiliTracks } from '@/pages/bilibili';
import { inferTracks } from '@/pages/util';

const getCacheKey = () => {
    if (window.location.hostname !== 'www.bilibili.com') {
        return window.location.pathname;
    }

    const part = new URLSearchParams(window.location.search).get('p') ?? '1';
    return `${window.location.pathname}?p=${part}`;
};

export default defineUnlistedScript(() => {
    // Con una pista de Metheus en pantalla, los subtitulos de bilibili.tv (ASS dibujado por el sitio) quedarian
    // duplicados debajo. Se ocultan solo mientras la capa de Metheus tiene texto.
    const style = document.createElement('style');
    style.textContent =
        'body:has(.asbplayer-subtitles-container-bottom .asbplayer-subtitles:not(:empty)) .player-mobile-ass-subtitle { visibility: hidden !important; }';
    (document.head ?? document.documentElement).appendChild(style);
    inferTracks({
        onJson: (value, addTrack) => {
            for (const track of extractBilibiliTracks(value, window.location.href)) {
                addTrack(track);
            }
        },
        onRequest: async (addTrack, setBasename) => {
            setBasename(document.title);
            // bilibili.tv: la lista del episodio abierto viene en el HTML (`__initialState`) y el sitio la
            // actualiza ahi mismo al pasar a otro episodio; no la pide por red.
            const state = (window as unknown as { __initialState?: unknown }).__initialState;
            for (const track of extractBilibiliInitialStateTracks(state, window.location.href)) {
                addTrack(track);
            }
        },
        observeResponseJson: true,
        getCacheKey,
        waitForBasename: false,
    });
});
