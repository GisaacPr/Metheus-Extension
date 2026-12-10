/**
 * SUBTITLE COLORIZER
 *
 * Colorizes subtitle text based on word knowledge levels from Metheus.
 * Integrates with the sync service to get word status and updates colors in real-time.
 */

import { SettingsProvider } from '@metheus/common/settings';
import { getMetheusSyncService, MetheusSyncService, WordStatus } from './metheus-sync';
import { getMetheusDictionaryService } from './metheus-dictionary';
import { normalizeWord, segmentJapanese, splitElisions } from '@metheus/common/l-plus-one';
import { JA_LEXICON } from '@metheus/common/l-plus-one/ja-lexicon';
import { escapeHtml } from './html-escape';
import { isUserGesture } from './user-gesture';
import { SENTENCE_SPLIT_THRESHOLD } from './word-sentence';
import type { ReadingsClient } from './readings/readings-client';
import { readingLanguage, type ReadingsMode, type RubySeg } from './readings/types';
import { isInRanges, nonSpeechRanges } from './non-speech-tags';

// Word status to CSS class mapping
const STATUS_CLASSES: Record<WordStatus, string> = {
    0: 'ln-unknown',
    1: 'ln-learning',
    2: 'ln-familiar',
    3: 'ln-almost-known',
    4: 'ln-almost-known',
    5: 'ln-known',
};

/** Written without spaces between words: the hover background cannot borrow the gap. */
const TIGHT_LANGUAGES = ['zh', 'ja', 'th', 'lo', 'km', 'my'];

// E-M2 FIX: Cache Intl.Segmenter instances per language to avoid re-instantiation
const _segmenterCache = new Map<string, any>();

// Tokenization using Intl.Segmenter (same as web app)
export function tokenizeText(text: string, language: string = 'en'): { text: string; isWord: boolean }[] {
    if (!text) return [];

    try {
        // Use cached Intl.Segmenter instance
        let segmenter = _segmenterCache.get(language);
        if (!segmenter) {
            // @ts-ignore
            segmenter = new Intl.Segmenter(language, { granularity: 'word' });
            _segmenterCache.set(language, segmenter);
        }

        // @ts-ignore
        const segments = segmenter.segment(text);

        const tokens: { text: string; isWord: boolean }[] = [];

        // @ts-ignore
        for (const segment of segments) {
            // isWordLike is available in most modern browsers for 'word' granularity
            // Fallback: simple regex check if isWordLike is undefined
            const isWord =
                segment.isWordLike !== undefined
                    ? segment.isWordLike
                    : /[a-zA-Z0-9À-ÿ\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(segment.segment);

            tokens.push({
                text: segment.segment,
                isWord,
            });
        }

        return segmentJapanese(splitElisions(tokens, language), language, JA_LEXICON);
    } catch (e) {
        console.warn('Intl.Segmenter not supported or failed, falling back to regex', e);
        // Fallback to original regex logic for older environments or errors
        const parts = text.split(/([a-zA-Z0-9À-ÿ]+)/g);
        return parts
            .map((token) => {
                if (!token) return null;
                const isWord = /[a-zA-Z0-9À-ÿ]/.test(token);
                return { text: token, isWord };
            })
            .filter((t): t is { text: string; isWord: boolean } => t !== null);
    }
}

export { SENTENCE_SPLIT_THRESHOLD };

const _sentenceSegmenterCache = new Map<string, any>();

interface SentenceRange {
    start: number;
    end: number;
    text: string;
}

const SENTENCE_FALLBACK_RE =
    /[^.!?\u3002\uff01\uff1f\u2026]*(?:[.!?\u3002\uff01\uff1f\u2026]+["'\u201d\u2019)\]\u300d\u300f]*\s*|$)/g;

/** Rangos [start, end) de las frases de `text` (indices UTF-16, igual que los tokens). */
function splitSentenceRanges(text: string, language: string = 'en'): SentenceRange[] {
    const raw: { start: number; segment: string }[] = [];
    let segmented = false;
    try {
        const SegmenterCtor = (Intl as any).Segmenter;
        if (typeof SegmenterCtor === 'function') {
            let segmenter = _sentenceSegmenterCache.get(language);
            if (!segmenter) {
                segmenter = new SegmenterCtor(language, { granularity: 'sentence' });
                _sentenceSegmenterCache.set(language, segmenter);
            }
            for (const segment of segmenter.segment(text)) {
                raw.push({ start: segment.index, segment: segment.segment });
            }
            segmented = true;
        }
    } catch {
        raw.length = 0;
    }

    if (!segmented) {
        SENTENCE_FALLBACK_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = SENTENCE_FALLBACK_RE.exec(text)) !== null) {
            if (match[0].length === 0) {
                SENTENCE_FALLBACK_RE.lastIndex++;
                if (SENTENCE_FALLBACK_RE.lastIndex > text.length) break;
                continue;
            }
            raw.push({ start: match.index, segment: match[0] });
        }
    }

    return raw.map(({ start, segment }) => ({
        start,
        end: start + segment.length,
        text: segment.trim() || segment,
    }));
}

/**
 * Whether a word token becomes a clickable .ln-word: at least one letter, in any script ("11.5", "1,000" or "2026" are
 * words for Intl.Segmenter but not vocabulary).
 */
export function isClickableWordText(token: string): boolean {
    const normalized = normalizeWord(token);
    return !!normalized && /\p{L}/u.test(normalized);
}

/**
 * Index in `tokens` (tokenization of the line) of the painted word `element`. The line's painted words are counted, not
 * every word token: a number is a word for Intl.Segmenter but is not painted, so after "3" in "I have 3 dogs" the
 * click on "dogs" was taken for the token before it. -1 if it cannot be placed.
 */
export function tokenIndexOfPaintedWord(element: Element, tokens: { text: string; isWord: boolean }[]): number {
    // The colorizer writes each word's token index. Counting painted words is only the fallback: a token left
    // unpainted ("[music]", a speaker tag) shifts the count onto another word.
    const fromAttr = Number(element.getAttribute('data-token-index') ?? NaN);
    const text = element.getAttribute('data-text') ?? element.textContent;
    if (Number.isInteger(fromAttr) && tokens[fromAttr]?.isWord && tokens[fromAttr].text === text) return fromAttr;
    const line = element.closest('[data-track]') ?? element.parentElement;
    if (!line) return -1;
    const domIndex = Array.from(line.querySelectorAll('.ln-word')).indexOf(element);
    if (domIndex === -1) return -1;
    let count = 0;
    for (let i = 0; i < tokens.length; i++) {
        if (!tokens[i].isWord || !isClickableWordText(tokens[i].text)) continue;
        if (count === domIndex) return i;
        count++;
    }
    return -1;
}

// normalizeWord from @metheus/common/l-plus-one/tokenizer for consistent normalization

interface ColorizerOptions {
    skipCommonWords?: boolean;
    minWordLength?: number;
}

export class SubtitleColorizer {
    private syncService: MetheusSyncService;
    private settingsProvider: SettingsProvider;
    private language: string = 'en';
    private options: ColorizerOptions;
    private styleInjected: boolean = false;
    public onWordClick?: (word: string, sentence: string, element: HTMLElement) => void;
    public colorizeEnabled: boolean = true;
    /** Lecturas sobre el subtítulo del video (null = apagadas). Solo las líneas del video, no el texto de páginas. */
    public readings: ReadingsClient | null = null;
    public readingsMode: ReadingsMode | null = null;

    // Formas sin estado propio se pintan con el estado de su lema ("studies" con el de "study"). Solo pintado:
    // nada de esto se guarda ni cuenta como palabra conocida. Las claves son `${lang}:${palabra}`.
    private lemmaOf = new Map<string, string | null>();
    private formsOfLemma = new Map<string, Set<string>>();
    private pendingLemmas = new Map<string, Set<string>>();
    private lemmaFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private lemmaUnavailableUntil = new Map<string, number>();

    constructor(settingsProvider: SettingsProvider, options: ColorizerOptions = {}) {
        this.settingsProvider = settingsProvider;
        this.syncService = getMetheusSyncService(settingsProvider);
        this.options = {
            skipCommonWords: true,
            minWordLength: 1,
            ...options,
        };
    }

    /**
     * Initialize the colorizer
     */
    async initialize(): Promise<void> {
        const settings = await this.settingsProvider.get([
            'metheusEnabled',
            'metheusSyncKnownWords',
            'metheusTargetLanguage',
        ]);

        if (!settings.metheusEnabled || !settings.metheusSyncKnownWords) {
            console.log('[LN Colorizer] Disabled or sync not enabled');
            return;
        }

        this.language = settings.metheusTargetLanguage || 'en';

        // Load known words
        await this.syncService.loadKnownWords(this.language);

        // Inject styles
        this.injectStyles();

        // Global Capture Trap for Netflix/etc. Same function every time: a second initialize() does not add more.
        window.addEventListener('click', this.boundHandleGlobalClick, { capture: true });
        window.addEventListener('mousedown', this.boundHandleGlobalClick, { capture: true });
        window.addEventListener('mouseup', this.boundHandleGlobalClick, { capture: true });

        console.log('[LN Colorizer] Initialized for language:', this.language);
    }

    private readonly boundHandleGlobalClick = (e: MouseEvent): void => this.handleGlobalClick(e);

    /**
     * Global Capture Handler to intercept clicks before video players
     */
    private handleGlobalClick(e: MouseEvent): void {
        if (!isUserGesture(e)) return; // S-019
        const target = e.target as HTMLElement;
        const wordEl = target.closest('.ln-word') as HTMLElement;
        // A painted word inside a link: a plain click follows the link, Alt+click looks the word up.
        if (wordEl && wordEl.closest('a[href]') && !e.altKey) return;

        // Texto de una página (no un subtítulo sobre el video): mousedown/mouseup siguen su curso para que se pueda
        // seleccionar y copiar, y un clic que termina una selección no abre el popup.
        if (wordEl && wordEl.closest('[data-ln-page-colorized]')) {
            if (e.type !== 'click' || !window.getSelection()?.isCollapsed) return;
        }

        if (wordEl) {
            // It's one of ours! Kill the event immediately.
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            // Only trigger action on correct event phase (usually click)
            if (e.type === 'click') {
                const word = wordEl.dataset.word || wordEl.textContent || '';
                const sentence = wordEl.dataset.sentence || '';

                // Reuse existing logic
                // Clear previous active highlights
                this.clearActiveHighlight();
                wordEl.classList.add('ln-word-active');

                if (this.onWordClick) {
                    this.onWordClick(word, sentence, wordEl);
                }
            }
        }
    }

    /**
     * Set the target language
     */
    setLanguage(language: string): void {
        if (this.language !== language) {
            this.language = language;
            console.log('[LN Colorizer] Language changed to:', language);
        }
    }

    /**
     * Get the current language
     */
    getLanguage(): string {
        return this.language;
    }

    /**
     * Inject CSS styles into the page
     */
    private injectStyles(): void {
        if (this.styleInjected) return;

        const styleId = 'ln-subtitle-styles';
        if (document.getElementById(styleId)) {
            this.styleInjected = true;
            return;
        }

        // Context-aware separation strategy - BORDER APPROACH
        // Panel: background-image works perfectly
        // Video: Use border-bottom which ALWAYS puts line below content

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            /* BASE - applies to all ln-word (subtitle + page text).
               Page text gets no display/margin/padding/font-weight/shadows modifications.
               Subtitle words restore those in the block below. */
            .ln-word {
                cursor: pointer;
                pointer-events: auto !important;
                color: inherit;
                text-shadow: inherit;
                vertical-align: baseline;
                line-height: inherit;
                border-radius: 6px;
                -webkit-box-decoration-break: clone;
                box-decoration-break: clone;
            }

            /* SUBTITLE WORDS ONLY - restore display/padding/margin/weight/shadow */
            .asbplayer-subtitles-container-bottom .ln-word,
            .asbplayer-subtitles-container-top .ln-word,
            .asbplayer-subtitles .ln-word,
            [data-track] .ln-word {
                display: inline-block;
                /* El fondo del hover usa 3 px del espacio entre palabras: el relleno lo pinta y el margen
                   negativo lo devuelve, asi el hueco es el de la fuente. Una sola capa (sin borde doble). */
                margin: 0 -3px;
                padding: 1px 3px 2px 3px;
                border-radius: 6px;
                /* Renglon propio: con el del subtitulo (mas alto) el subrayado quedaba lejos del texto. */
                line-height: 1.2;
                filter: drop-shadow(0 1px 1px rgba(0,0,0,0.35));
            }

            /* Sin espacios (chino, japones): no hay hueco que tomar; el fondo cubre solo sus caracteres. */
            .asbplayer-subtitles-container-bottom .ln-word.ln-tight,
            .asbplayer-subtitles-container-top .ln-word.ln-tight,
            .asbplayer-subtitles .ln-word.ln-tight,
            [data-track] .ln-word.ln-tight {
                margin: 0;
                padding: 1px 0 2px 0;
            }

            .ln-word:hover {
                background-color: rgba(255, 255, 255, 0.18);
                border-radius: 6px;
            }

            /* El drop-shadow de la palabra tambien sombreaba la caja del fondo: se veia un borde oscuro por
               dentro. Con fondo, sin filtro. */
            .ln-word:hover,
            .ln-word-active {
                filter: none !important;
            }

            /* KNOWN - no underline by default, only bold in subtitles */
            .ln-known { 
            }

            /* NEW = Cyan underline (scales with text size, 80% width) */
            .ln-unknown { 
                text-decoration: none;
                border-bottom: none;
                background-image: linear-gradient(to right, #00F0FF, #00F0FF);
                background-repeat: no-repeat;
                background-position: center bottom;
                background-size: 80% 0.15em;
            }

            /* LEARNING = Yellow underline */
            .ln-learning {
                color: inherit !important;
                text-decoration: none !important;
                border-bottom: none !important;
                background-image: linear-gradient(to right, #FCEE0A, #FCEE0A) !important;
                background-repeat: no-repeat !important;
                background-position: center bottom !important;
                background-size: 80% 0.15em !important;
            }

            /* FAMILIAR = Yellow underline (78% opacity) */
            .ln-familiar {
                color: inherit !important;
                text-decoration: none !important;
                border-bottom: none !important;
                background-image: linear-gradient(to right, rgba(252, 238, 10, 0.78), rgba(252, 238, 10, 0.78)) !important;
                background-repeat: no-repeat !important;
                background-position: center bottom !important;
                background-size: 80% 0.15em !important;
            }

            /* ALMOST KNOWN = Yellow underline (58% opacity) */
            .ln-almost-known {
                color: inherit !important;
                text-decoration: none !important;
                border-bottom: none !important;
                background-image: linear-gradient(to right, rgba(252, 238, 10, 0.58), rgba(252, 238, 10, 0.58)) !important;
                background-repeat: no-repeat !important;
                background-position: center bottom !important;
                background-size: 80% 0.15em !important;
            }

            /* SUBTITLE STATUS BOLD - weight only in subtitle context */
            .asbplayer-subtitles-container-bottom .ln-unknown,
            .asbplayer-subtitles-container-top .ln-unknown,
            .asbplayer-subtitles .ln-unknown,
            [data-track] .ln-unknown,
            .asbplayer-subtitles-container-bottom .ln-learning,
            .asbplayer-subtitles-container-top .ln-learning,
            .asbplayer-subtitles .ln-learning,
            [data-track] .ln-learning,
            .asbplayer-subtitles-container-bottom .ln-familiar,
            .asbplayer-subtitles-container-top .ln-familiar,
            .asbplayer-subtitles .ln-familiar,
            [data-track] .ln-familiar,
            .asbplayer-subtitles-container-bottom .ln-almost-known,
            .asbplayer-subtitles-container-top .ln-almost-known,
            .asbplayer-subtitles .ln-almost-known,
            [data-track] .ln-almost-known,
            .asbplayer-subtitles-container-bottom .ln-known,
            .asbplayer-subtitles-container-top .ln-known,
            .asbplayer-subtitles .ln-known,
            [data-track] .ln-known {
                font-weight: 700 !important;
            }

            /* Active highlight:
               FOR WEBPAGE TEXT: Keep display: inline, 0 padding, 0 margin so text flow,
               line-height, and paragraph wraps are 100% preserved without any layout shifts or jumping. */
            .ln-word-active {
                text-decoration: none !important;
                border: none !important;
                border-radius: 3px !important;
                z-index: 2147483640 !important;
                position: relative;
                display: inline !important;
                margin: 0 !important;
                padding: 0 !important;
                color: inherit !important;
                box-shadow: none !important;
                --ln-active-bg: rgba(0, 240, 255, 0.35);
                background-color: var(--ln-active-bg) !important;
            }

            .ln-word-active.ln-learning,
            .ln-word-active.ln-familiar,
            .ln-word-active.ln-almost-known {
                --ln-active-bg: rgba(252, 238, 10, 0.35);
            }

            .ln-word-active.ln-known {
                background-image: linear-gradient(to right, rgba(57, 255, 20, 0.9), rgba(57, 255, 20, 0.9)) !important;
                background-repeat: no-repeat !important;
                background-position: center bottom !important;
                background-size: 80% 0.15em !important;
                --ln-active-bg: rgba(57, 255, 20, 0.35);
            }

            /* SUBTITLE WORDS ONLY: Here words are standalone video overlays, so rounded pill & glow look great */
            .asbplayer-subtitles-container-bottom .ln-word-active,
            .asbplayer-subtitles-container-top .ln-word-active,
            .asbplayer-subtitles .ln-word-active,
            [data-track] .ln-word-active {
                display: inline-block !important;
                /* La misma caja que sin marcar: la palabra no salta. */
                padding: 1px 3px 2px 3px !important;
                margin: 0 -3px !important;
                border-radius: 6px !important;
            }

            .asbplayer-subtitles-container-bottom .ln-word-active.ln-tight,
            .asbplayer-subtitles-container-top .ln-word-active.ln-tight,
            .asbplayer-subtitles .ln-word-active.ln-tight,
            [data-track] .ln-word-active.ln-tight {
                padding: 1px 0 2px 0 !important;
                margin: 0 !important;
            }

            /* Compound phrase hover highlighting (Language Reactor pattern) */
            .ln-phrase-linked-hover {
                background-color: rgba(0, 240, 255, 0.25) !important;
                border-radius: 4px;
            }

            /* Lecturas (furigana, pinyin, romanizacion): encima de la palabra, sin negrita ni seleccion. */
            .ln-word ruby {
                ruby-position: over;
                ruby-align: center;
            }
            .ln-word rt {
                font-size: 0.5em;
                line-height: 1.1;
                font-weight: 500;
                letter-spacing: 0;
                /* Sin espacios entre palabras (chino, japones) las lecturas de dos palabras se tocaban. */
                padding: 0 0.2em;
                opacity: 0.9;
                user-select: none;
                -webkit-user-select: none;
            }
            /* Modo "solo nuevas": una palabra que pasa a conocida deja de mostrarla al instante. */
            .ln-rd-new.ln-known rt {
                display: none;
            }
        `;
        document.head.appendChild(style);
        this.styleInjected = true;
    }

    /**
     * Set word click handler
     */
    setOnWordClick(handler: (word: string, sentence: string, element: HTMLElement) => void): void {
        this.onWordClick = handler;
    }

    /**
     * Process text and return HTML with Metheus coloring.
     * This replaces the old DOM mutation approach.
     */
    /**
     * Get HTML for subtitles (Synchronous version for performance)
     */
    getHtmlForSubtitlesSync(text: string, languageOverride?: string): string {
        if (!this.colorizeEnabled) return text;
        return this.tokenizeAndColorizeSync(text, languageOverride);
    }

    /**
     * Process text and return HTML with Metheus coloring.
     * This replaces the old DOM mutation approach.
     */
    async getHtmlForSubtitles(text: string, languageOverride?: string): Promise<string> {
        if (!this.colorizeEnabled) return text;
        return this.tokenizeAndColorizeSync(text, languageOverride, { withReadings: true });
    }

    /**
     * Tokenize text and wrap words with appropriate classes (Synchronous)
     *
     * `newlinesAsBreaks` (default true): a subtitle's "\n" separates its lines, so it becomes a <br>. Text taken from
     * a web page passes false: the painted words replace a text node in place and keep the page's own white-space
     * rules, under which a newline of the HTML source is just a space (a <br> broke paragraphs mid-sentence).
     *
     * `nonSpeechTags` (default true): words of speaker and sound tags ("[Lucas]", "(SIGHS)", "LUCAS:") stay plain
     * text, not unknown words. Page text passes false: there brackets and capitals are ordinary text.
     */
    public tokenizeAndColorizeSync(
        text: string,
        languageOverride?: string,
        {
            newlinesAsBreaks = true,
            withReadings = false,
            nonSpeechTags = true,
        }: {
            newlinesAsBreaks?: boolean;
            withReadings?: boolean;
            nonSpeechTags?: boolean;
        } = {}
    ): string {
        const lang = languageOverride || this.language;
        const tokens = tokenizeText(text, lang);
        const result: string[] = [];
        const readingsLang = withReadings && this.readings && this.readingsMode ? readingLanguage(lang) : null;
        const lineReadings = readingsLang
            ? this.readings!.get(
                  readingsLang,
                  text,
                  tokens.map((t) => ({ t: t.text, w: t.isWord }))
              )
            : undefined;
        const tagRanges = nonSpeechTags ? nonSpeechRanges(text) : [];

        // Textos largos (paginas): cada token guarda solo su frase. Evita repetir el nodo entero en cada
        // palabra (megas de HTML) y que la tarjeta use como frase un parrafo completo.
        const sentenceRanges = text.length > SENTENCE_SPLIT_THRESHOLD ? splitSentenceRanges(text, lang) : null;
        const escapedFullText = sentenceRanges ? '' : this.escapeHtml(text);
        let rangeIdx = 0;
        let offset = 0;
        for (let idx = 0; idx < tokens.length; idx++) {
            const token = tokens[idx];
            const tokenStart = text.startsWith(token.text, offset) ? offset : text.indexOf(token.text, offset);
            if (tokenStart >= 0) {
                offset = tokenStart + token.text.length;
            }
            if (!token.isWord) {
                // Preserve newlines as <br> so multi-line subtitles render correctly in innerHTML
                const escaped = this.escapeHtml(token.text);
                result.push(newlinesAsBreaks ? escaped.replace(/\n/g, '<br>') : escaped);
                continue;
            }

            if (tagRanges.length && tokenStart >= 0 && isInRanges(tagRanges, tokenStart)) {
                result.push(this.escapeHtml(token.text));
                continue;
            }

            if (this.isClickableToken(token.text)) {
                // With the language: without it normalizeWord strips accents for every language ("año" -> "ano"),
                // so the known-word status (keys keep accents) never matched and a click looked up another word.
                const normalized = normalizeWord(token.text, lang);

                let className = 'ln-unknown';
                let status: WordStatus | null = null;
                if (this.shouldApplyStatusStyle(token.text)) {
                    status =
                        this.syncService.getWordStatusSync(normalized, lang) ?? this.inheritedStatus(normalized, lang);
                    className = this.getWordClass(normalized, status);
                }

                // Lectura: todas, o solo las palabras que todavia no son conocidas.
                const segs = lineReadings?.[idx];
                const showReading = !!segs && (this.readingsMode === 'all' || status !== 5);
                const inner = showReading ? this.rubyHtml(segs!) : this.escapeHtml(token.text);
                // ln-rd + data-text: la palabra tal cual, para quien lee el texto de la linea (la frase de la tarjeta
                // por el atajo del diccionario) sin las lecturas (<rt>, o el acento ruso dentro de la palabra).
                const readingClass = showReading ? ` ln-rd${this.readingsMode === 'unknown' ? ' ln-rd-new' : ''}` : '';
                const textAttr = showReading ? ` data-text="${this.escapeHtml(token.text)}"` : '';

                // Scripts written without spaces: the word box stays on its own characters (see .ln-tight).
                const cjkClass = TIGHT_LANGUAGES.includes(lang.toLowerCase().split(/[-_]/)[0]) ? ' ln-tight' : '';

                let sentenceAttr = escapedFullText;
                if (sentenceRanges) {
                    const at = tokenStart >= 0 ? tokenStart : offset;
                    while (rangeIdx < sentenceRanges.length - 1 && sentenceRanges[rangeIdx].end <= at) {
                        rangeIdx++;
                    }
                    sentenceAttr = this.escapeHtml(sentenceRanges[rangeIdx]?.text ?? text);
                }

                result.push(
                    `<span class="ln-word ${className}${cjkClass}${readingClass}" data-word="${this.escapeHtml(normalized)}" data-token-index="${idx}" data-sentence="${sentenceAttr}"${textAttr}>${inner}</span>`
                );
            } else {
                result.push(this.escapeHtml(token.text));
            }
        }

        return result.join('');
    }

    /** Pide las lecturas de una línea sin dibujarla (precarga de la pista entera). */
    prefetchReadings(text: string, language: string): void {
        const lang = readingLanguage(language);
        if (!lang || !this.readings || !this.readingsMode) return;
        this.readings.prefetch(
            lang,
            text,
            tokenizeText(text, language).map((t) => ({ t: t.text, w: t.isWord }))
        );
    }

    /** Tramos de la lectura como HTML: <ruby> donde hay lectura, texto suelto donde no (okurigana, ruso con tilde). */
    private rubyHtml(segs: RubySeg[]): string {
        return segs
            .map(([base, reading]) =>
                reading
                    ? `<ruby>${this.escapeHtml(base)}<rt>${this.escapeHtml(reading)}</rt></ruby>`
                    : this.escapeHtml(base)
            )
            .join('');
    }

    /**
     * Determine if a token should be clickable.
     *
     * Important: Clickability must be more permissive than styling.
     * Otherwise, tokens in some languages (CJK, etc.) will remain plain text and cannot open the popup.
     */
    private isClickableToken(token: string): boolean {
        return isClickableWordText(token);
    }

    /**
     * Determine if a token should receive status styling.
     * Kept for compatibility with previous behavior.
     */
    private shouldApplyStatusStyle(token: string): boolean {
        const normalized = normalizeWord(token);

        // Check minimum length
        if (normalized.length < (this.options.minWordLength || 1)) {
            return false;
        }

        // Exclude pure numbers
        if (/^\d+$/.test(normalized)) {
            return false;
        }

        return true;
    }

    /**
     * Get CSS class for a word based on its status
     */
    private getWordClass(word: string, status: WordStatus | null): string {
        if (status === null || status === 0) {
            return 'ln-unknown';
        }
        return STATUS_CLASSES[status] || 'ln-unknown';
    }

    /**
     * Escape HTML special characters
     */
    private escapeHtml(text: string): string {
        return escapeHtml(text);
    }

    /**
     * Update word status and re-colorize
     */
    async updateWordStatus(word: string, status: WordStatus): Promise<void> {
        await this.syncService.updateWordStatus(word, this.language, status);
        this.applyWordStatusLocally(word, status);
    }

    /** `language`: the language of the change when the caller knows it; a change of another language is ignored. */
    applyWordStatusLocally(word: string, status: WordStatus, language?: string): void {
        const baseLanguage = (code: string) => code.trim().toLowerCase().split(/[-_]/)[0];
        if (typeof language === 'string' && language && baseLanguage(language) !== baseLanguage(this.language)) {
            return;
        }

        const normalizedWord = normalizeWord(word, this.language);
        this.paintWord(normalizedWord, status);

        // Las formas de esta palabra que no tienen estado propio la siguen.
        const forms = this.formsOfLemma.get(`${this.language}:${normalizedWord}`);
        forms?.forEach((form) => {
            if (this.syncService.getWordStatusSync(form, this.language) === null) this.paintWord(form, status);
        });
    }

    /** Pone la clase de `status` en cada aparición de `normalizedWord` en el DOM. */
    private paintWord(normalizedWord: string, status: WordStatus): void {
        const escapedWord =
            typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? CSS.escape(normalizedWord)
                : normalizedWord.replace(/["\\]/g, '\\$&');
        document.querySelectorAll(`[data-word="${escapedWord}"]`).forEach((el) => {
            const htmlEl = el as HTMLElement;
            Object.values(STATUS_CLASSES).forEach((cls) => htmlEl.classList.remove(cls));
            htmlEl.classList.add(STATUS_CLASSES[status] ?? 'ln-unknown');
        });
    }

    /**
     * Estado del lema de una forma sin estado propio. La primera vez no se sabe todavía: se pide al diccionario
     * en tanda y, cuando llega, se repintan las apariciones.
     */
    private inheritedStatus(word: string, lang: string): WordStatus | null {
        const key = `${lang}:${word}`;
        if (!this.lemmaOf.has(key)) {
            this.queueLemma(word, lang);
            return null;
        }
        const lemma = this.lemmaOf.get(key);
        return lemma ? this.syncService.getWordStatusSync(lemma, lang) : null;
    }

    private queueLemma(word: string, lang: string): void {
        if ((this.lemmaUnavailableUntil.get(lang) ?? 0) > Date.now()) return;
        let pending = this.pendingLemmas.get(lang);
        if (!pending) this.pendingLemmas.set(lang, (pending = new Set()));
        pending.add(word);
        if (!this.lemmaFlushTimer) this.lemmaFlushTimer = setTimeout(() => void this.flushLemmas(), 60);
    }

    private async flushLemmas(): Promise<void> {
        this.lemmaFlushTimer = null;
        for (const [lang, pending] of Array.from(this.pendingLemmas)) {
            const words = Array.from(pending).slice(0, 400);
            words.forEach((w) => pending.delete(w));
            if (pending.size === 0) this.pendingLemmas.delete(lang);
            const lemmas = await getMetheusDictionaryService(this.settingsProvider)
                .lemmasOf(words, lang)
                .catch(() => null);
            if (!lemmas) {
                // Sin diccionario instalado: no se recuerda nada y se vuelve a probar en un minuto.
                this.lemmaUnavailableUntil.set(lang, Date.now() + 60_000);
                this.pendingLemmas.delete(lang);
                continue;
            }
            if (this.lemmaOf.size > 20_000) {
                this.lemmaOf.clear();
                this.formsOfLemma.clear();
            }
            for (const word of words) {
                const raw = lemmas[word];
                const lemma = typeof raw === 'string' && raw ? normalizeWord(raw, lang) : null;
                this.lemmaOf.set(`${lang}:${word}`, lemma);
                if (!lemma) continue;
                const lemmaKey = `${lang}:${lemma}`;
                let forms = this.formsOfLemma.get(lemmaKey);
                if (!forms) this.formsOfLemma.set(lemmaKey, (forms = new Set()));
                forms.add(word);
                const status = this.syncService.getWordStatusSync(lemma, lang);
                if (status && this.syncService.getWordStatusSync(word, lang) === null) this.paintWord(word, status);
            }
        }
        if (this.pendingLemmas.size > 0 && !this.lemmaFlushTimer) {
            this.lemmaFlushTimer = setTimeout(() => void this.flushLemmas(), 60);
        }
    }

    /**
     * Get sync service instance
     */
    getSyncService(): MetheusSyncService {
        return this.syncService;
    }

    /**
     * Refresh known words from local storage (useful for syncing between extension components)
     */
    async refreshLocal(): Promise<void> {
        await this.syncService.reloadLocalCache();
    }

    /**
     * Cleanup
     */
    destroy(): void {
        // Remove injected styles
        const style = document.getElementById('ln-subtitle-styles');
        if (style) {
            style.remove();
        }

        this.styleInjected = false;

        _segmenterCache.clear();

        window.removeEventListener('click', this.boundHandleGlobalClick, { capture: true });
        window.removeEventListener('mousedown', this.boundHandleGlobalClick, { capture: true });
        window.removeEventListener('mouseup', this.boundHandleGlobalClick, { capture: true });
    }
    /**
     * Clear any active word highlights
     */
    clearActiveHighlight(): void {
        document.querySelectorAll('.ln-word-active').forEach((el) => {
            el.classList.remove('ln-word-active');
        });
    }
}

// Singleton instance
let _colorizer: SubtitleColorizer | null = null;

export function getSubtitleColorizer(settingsProvider: SettingsProvider): SubtitleColorizer {
    if (!_colorizer) {
        _colorizer = new SubtitleColorizer(settingsProvider);
    }
    return _colorizer;
}
