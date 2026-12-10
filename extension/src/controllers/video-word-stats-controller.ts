import i18n from 'i18next';
import type Binding from '../services/binding';
import { getMetheusSyncService } from '../services/metheus-sync';
import {
    chipsHtml,
    CHIPS_CSS,
    comprehensionBand,
    countWordStats,
    distinctWords,
    hideWordStatsTip,
    knownPercent,
    showWordStatsTip,
    type ThumbStatsLabels,
} from '../services/thumbnail-word-stats';

const HOST = 'metheus-video-stats';
const REFRESH_MS = 1500;
const LABEL_KEYS = ['comprehension', 'known', 'learning', 'new', 'ideal', 'hard', 'easy'] as const;

/**
 * Where each platform shows the title of what is playing: YouTube under the video, Netflix in its control bar (it
 * appears with the controls). The counters go right after it, like next to the title of the web's player. Only the
 * main player: YouTube's inline previews are videos too.
 */
const TITLES: { player: string; title: string; besideColumn?: boolean }[] = [
    { player: '#movie_player', title: 'ytd-watch-flexy ytd-watch-metadata #title h1' },
    // Netflix cuts its title with an ellipsis: the counters go in the bar's row, after the title's column.
    { player: '.watch-video', title: '[data-uia="video-title"]', besideColumn: true },
];

const HOST_CSS = `
:host { all: initial; display: inline-flex; vertical-align: middle; align-self: center; flex-shrink: 0; margin-left: 10px; }
${CHIPS_CSS}
.row { cursor: default; }
`;

/**
 * Counters of the video being watched (known / learning / new distinct words of the track studied, and the
 * comprehension %), next to its title, with the web's table on hover. Recounted while it plays: marking words moves
 * them.
 */
export class VideoWordStatsController {
    private readonly _context: Binding;
    private _interval?: ReturnType<typeof setInterval>;
    private _observer?: MutationObserver;
    private _frame?: number;
    private _host?: HTMLElement;
    private _html = '';
    private _words?: { for: unknown; language: string; words: string[] };
    private _knownVocabulary?: { language: string; known: number; at: number };
    /** Language studied (metheusTargetLanguage): the one of the words counted. */
    language = 'en';

    constructor(context: Binding) {
        this._context = context;
    }

    bind() {
        if (this._interval !== undefined) return;
        this._interval = setInterval(() => this.update(), REFRESH_MS);
        // Netflix mounts its control bar (and the title) each time the controls show: the counters go in on the next
        // frame, not up to REFRESH_MS later, when the bar may already be gone.
        this._observer = new MutationObserver(() => {
            if (this._frame !== undefined) return;
            this._frame = requestAnimationFrame(() => {
                this._frame = undefined;
                const title = this._title();
                if (title && !this._placed(title)) this.update();
            });
        });
        this._observer.observe(document.body, { childList: true, subtree: true });
        this.update();
    }

    unbind() {
        clearInterval(this._interval);
        this._interval = undefined;
        this._observer?.disconnect();
        this._observer = undefined;
        if (this._frame !== undefined) cancelAnimationFrame(this._frame);
        this._frame = undefined;
        this._host?.remove();
        this._host = undefined;
        this._html = '';
        hideWordStatsTip();
    }

    update() {
        const title = this._title();
        const current = title ? this._stats() : undefined;
        if (!title || !current) {
            this._host?.remove();
            return;
        }
        const html = chipsHtml(current.stats, current.percent, current.band);
        const host = this._ensureHost();
        if (title.besideColumn) {
            const column = title.element.parentElement;
            if (column && host.previousElementSibling !== column) column.after(host);
        } else if (host.parentElement !== title.element) title.element.appendChild(host);
        if (html !== this._html) {
            this._html = html;
            host.shadowRoot!.innerHTML = `<style>${HOST_CSS}</style>${html}`;
        }
    }

    private _title(): { element: HTMLElement; besideColumn?: boolean } | undefined {
        const video = this._context.video;
        for (const { player, title, besideColumn } of TITLES) {
            if (!video.closest(player)) continue;
            const element = document.querySelector<HTMLElement>(title);
            return element ? { element, besideColumn } : undefined;
        }
        return undefined;
    }

    private _placed(title: { element: HTMLElement; besideColumn?: boolean }) {
        const host = this._host;
        if (!host?.isConnected) return false;
        return title.besideColumn
            ? host.previousElementSibling === title.element.parentElement
            : host.parentElement === title.element;
    }

    private _stats() {
        const language = this.language;
        const subtitleController = this._context.subtitleController;
        if (this._words?.for !== subtitleController.subtitles || this._words.language !== language) {
            const text = subtitleController.primarySubtitles.map((s) => s.text).join('\n');
            this._words = { for: subtitleController.subtitles, language, words: distinctWords(text, language) };
        }
        const sync = getMetheusSyncService(this._context.settings);
        // One pass over the vocabulary cache: once a minute is enough for the band (100+ known words). Zero is not
        // kept: the vocabulary may still be loading when the video opens.
        let vocabulary = this._knownVocabulary;
        if (vocabulary?.language !== language || vocabulary.known === 0 || Date.now() - vocabulary.at > 60_000) {
            vocabulary = { language, known: sync.countKnownWordsSync(language), at: Date.now() };
            this._knownVocabulary = vocabulary;
        }
        // Without known words (no account, vocabulary not loaded) everything would be "new": nothing is shown.
        if (this._words.words.length === 0 || vocabulary.known === 0) return undefined;
        const stats = countWordStats(this._words.words, (word) => sync.getWordStatusSync(word, language));
        const percent = knownPercent(stats);
        return { stats, percent, band: comprehensionBand(percent, vocabulary.known) };
    }

    private _ensureHost() {
        if (this._host) return this._host;
        const host = document.createElement(HOST);
        host.attachShadow({ mode: 'open' });
        // On Netflix the title sits in the player: a click on the counters must not pause the video.
        for (const type of ['click', 'pointerdown', 'mousedown', 'dblclick']) {
            host.addEventListener(type, (event) => event.stopPropagation());
        }
        host.addEventListener('mouseenter', () => {
            const current = this._stats();
            const row = host.shadowRoot?.querySelector('.row');
            if (!current || !row) return;
            const labels: ThumbStatsLabels = {};
            for (const key of LABEL_KEYS) labels[key] = i18n.t(`thumbStats.${key}`);
            showWordStatsTip(row, current.stats, current.percent, current.band, labels);
        });
        host.addEventListener('mouseleave', () => hideWordStatsTip());
        this._host = host;
        return host;
    }
}
