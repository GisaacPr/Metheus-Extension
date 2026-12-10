/**
 * Paints the words of a web page: every visible-kind text, except what the user operates (buttons, fields,
 * menus, editors), code, our own UI and video captions (those belong to caption-hunter.ts).
 *
 * How it works:
 * - It walks text nodes, not a list of "safe" selectors. A list misses any site that names its classes in
 *   another way and paints half a page; the walker skips whole excluded subtrees in one step instead.
 * - Only what is on screen (or about to be) is judged and painted; the rest waits until it scrolls near.
 *   Finding the text goes in slices of a few milliseconds while the page is idle, so a long article or a
 *   feed that keeps growing never blocks the tab.
 * - Only text in the language being learned is painted. A Spanish comment under an English video stays
 *   plain for an English learner.
 * - Its own edits are DOM mutations too; they are dropped so they never start another round.
 * - Open shadow roots are walked as well (many sites build their text with web components).
 */

import { rememberPaintedFragment } from './painted-text';

/** What the user operates or what is not prose. Matching elements are skipped with their whole subtree. */
const RUN_ATTR = 'data-ln-run';
const EXCLUDED_SELECTOR = [
    'script',
    'style',
    'noscript',
    'template',
    'head',
    'textarea',
    'input',
    'select',
    'option',
    'button',
    '[role="button"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="tab"]',
    '[role="switch"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="slider"]',
    '[role="spinbutton"]',
    '[role="textbox"]',
    '[role="combobox"]',
    '[role="searchbox"]',
    '[role="option"]',
    // Site chrome: navigation, menus, toolbars, search, tooltips. Interface labels, not something to read.
    'nav',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="menu"]',
    '[role="menubar"]',
    '[role="tablist"]',
    '[role="toolbar"]',
    '[role="search"]',
    '[role="tooltip"]',
    '[contenteditable]:not([contenteditable="false"])',
    'code',
    'pre',
    'kbd',
    'samp',
    'var',
    'svg',
    'math',
    'canvas',
    'video',
    'audio',
    'iframe',
    'object',
    'embed',
    '[aria-hidden="true"]',
    '[translate="no"]',
    '.notranslate',
    // Ours.
    '.ln-word',
    '[data-ln-page-colorizer-ignore="true"]',
    '#metheus-popup-host',
    '#ln-smart-hub-pill-iframe',
    '[data-track]',
    '[data-ln-subtitle-fallback="true"]',
    '.asbplayer-subtitles',
    '.asbplayer-subtitles-container-bottom',
    '.asbplayer-subtitles-container-top',
    '.asbplayer-bottom-subtitles',
    '.asbplayer-top-subtitles',
    '.asbplayer-mobile-video-overlay',
    '.player-timedtext',
    '[data-uia="subtitle-text"]',
].join(',');

const LETTER = /\p{L}/u;
const SLICE_MS = 8;
/**
 * Safety ceiling only. Painting follows what the user sees (see inView), so a normal page or a feed scrolled
 * for a long time stays far below it; past it nothing more is painted on that page.
 */
const DEFAULT_MAX_WORDS = 300_000;
/** Paint a little ahead of the screen, so a word is already painted when it scrolls into view. */
const AHEAD = '600px 0px';

export interface LanguageDetection {
    isReliable: boolean;
    languages: { language: string; percentage: number }[];
}

interface PageTextPainterDeps {
    /** HTML with the words wrapped in `.ln-word` spans, or the same text when there is nothing to paint. */
    paint(text: string): string;
    /** Language being learned ('en', 'ja', 'zh-CN'...). Read on every decision, so a change applies at once. */
    targetLanguage(): string;
    /** The browser's language detector (browser.i18n.detectLanguage); undefined where there is none. */
    detectLanguage?: (text: string) => Promise<LanguageDetection>;
    /** Elements another part of the extension paints (video captions). */
    isCaptionElement?: (el: Element) => boolean;
}

const primary = (lang: string) => lang.toLowerCase().split(/[-_]/)[0];

// Scripts that tell a language apart without a detector: no Han characters, no Chinese; no kana or Han, no
// Japanese; and so on. A Latin-script target only needs some Latin letter.
const SCRIPT_OF: Record<string, RegExp> = {
    ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u,
    zh: /\p{Script=Han}/u,
    ko: /\p{Script=Hangul}/u,
    ru: /\p{Script=Cyrillic}/u,
    uk: /\p{Script=Cyrillic}/u,
    bg: /\p{Script=Cyrillic}/u,
    sr: /[\p{Script=Cyrillic}\p{Script=Latin}]/u,
    ar: /\p{Script=Arabic}/u,
    fa: /\p{Script=Arabic}/u,
    he: /\p{Script=Hebrew}/u,
    el: /\p{Script=Greek}/u,
    hi: /\p{Script=Devanagari}/u,
    th: /\p{Script=Thai}/u,
};
const LATIN = /\p{Script=Latin}/u;
const scriptFits = (text: string, target: string) => (SCRIPT_OF[target] ?? LATIN).test(text);

/** Closest element that reads as one block of text (its language is decided once). */
const BLOCK_SELECTOR =
    'p,li,dd,dt,td,th,blockquote,figcaption,caption,h1,h2,h3,h4,h5,h6,article,section,summary,label,div';

export class PageTextPainter {
    private readonly deps: PageTextPainterDeps;
    private readonly maxWords: number;
    private queue: Node[] = [];
    private queued = new WeakSet<Node>();
    private observers: MutationObserver[] = [];
    private observedRoots = new WeakSet<Node>();
    /**
     * Language verdict per block, with the text it was decided on. Sites build a block first and fill it later
     * (YouTube comments): a verdict taken on the empty block must not stick once the text arrives.
     */
    private blockVerdicts = new WeakMap<Element, { sample: string; verdict: Promise<boolean> }>();
    private pageVerdict: Promise<boolean> | undefined;
    private words = 0;
    private running = false;
    private stopped = true;
    /** Watches text that is not on screen yet; it is painted once it comes near the viewport. */
    private viewport: IntersectionObserver | null = null;
    /**
     * Text waiting for its element to come into view. A Set, and pruned of nodes the page took out: an off-screen
     * clock or a label re-rendered on every tick queues the same (or a fresh) text node again and again.
     */
    private waiting = new Map<Element, Set<Text>>();
    private seen = new WeakSet<Element>();
    /** Page text node (left empty) → the span with its painted words. */
    private runs = new WeakMap<Text, Element>();

    constructor(deps: PageTextPainterDeps, options?: { maxWords?: number }) {
        this.deps = deps;
        this.maxWords = options?.maxWords ?? DEFAULT_MAX_WORDS;
    }

    start(root: Document | ShadowRoot = document) {
        this.stopped = false;
        const body = root instanceof Document ? root.body : root;
        if (!body) return;
        if (!this.viewport && typeof IntersectionObserver !== 'undefined') {
            this.viewport = new IntersectionObserver((entries) => this.onVisible(entries), { rootMargin: AHEAD });
        }
        this.observe(body);
        this.enqueue(body);
    }

    stop() {
        this.stopped = true;
        for (const observer of this.observers) observer.disconnect();
        this.observers = [];
        this.observedRoots = new WeakSet();
        this.queue = [];
        this.queued = new WeakSet();
        this.viewport?.disconnect();
        this.viewport = null;
        this.waiting.clear();
    }

    /** After the page was restored to plain text (painting off, known words reloaded): paint it all again. */
    restart(root: Document = document) {
        this.stop();
        this.words = 0;
        this.seen = new WeakSet();
        this.blockVerdicts = new WeakMap();
        this.pageVerdict = undefined;
        this.start(root);
    }

    /** The language changed: what was decided for the old one no longer holds. */
    forgetLanguage() {
        this.blockVerdicts = new WeakMap();
        this.pageVerdict = undefined;
    }

    /** Resolves when everything queued so far is done (tests, and callers that need the page settled). */
    async idle(): Promise<void> {
        while (this.running || (this.queue.length > 0 && !this.stopped && this.words < this.maxWords)) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
    }

    private observe(root: Node) {
        if (this.observedRoots.has(root)) return;
        this.observedRoots.add(root);
        const observer = new MutationObserver((records) => this.onMutations(records));
        observer.observe(root, { childList: true, subtree: true, characterData: true, characterDataOldValue: true });
        this.observers.push(observer);
    }

    private onMutations(records: MutationRecord[]) {
        for (const record of records) {
            // The page wrote to a painted text (its anchor was empty since we painted it): the old paint goes and
            // the new text is painted. Our own emptying has the original text as its old value.
            const anchorRun = this.runs.get(record.target as Text);
            if (record.type === 'characterData' && anchorRun && record.oldValue === '') {
                anchorRun.remove();
                this.runs.delete(record.target as Text);
            }
            for (const node of Array.from(record.removedNodes)) {
                const run = this.runs.get(node as Text);
                if (!run) continue;
                // Moved (frameworks reorder with insertBefore): the paint follows it. Removed: it goes too.
                if (node.isConnected) (node as Text).after(run);
                else run.remove();
            }
            if (record.type === 'characterData') {
                const parent = record.target.parentElement;
                if (parent && !parent.closest('.ln-word')) this.enqueue(record.target);
                continue;
            }
            for (const node of Array.from(record.addedNodes)) {
                if (node.nodeType === Node.TEXT_NODE) {
                    if (!node.parentElement?.closest('.ln-word')) this.enqueue(node);
                } else if (
                    node instanceof Element &&
                    !node.classList.contains('ln-word') &&
                    !node.hasAttribute(RUN_ATTR)
                ) {
                    this.enqueue(node);
                }
            }
        }
    }

    private enqueue(node: Node) {
        if (this.stopped || this.queued.has(node)) return;
        this.queued.add(node);
        this.queue.push(node);
        if (!this.running) void this.run();
    }

    private async run() {
        this.running = true;
        try {
            while (this.queue.length > 0 && !this.stopped && this.words < this.maxWords) {
                await nextIdle();
                if (this.stopped) break;
                const found = this.collect(performance.now() + SLICE_MS).filter((hit) => this.inView(hit.node));
                if (found.length === 0) continue;
                const verdicts = await Promise.all(found.map(({ block, text }) => this.fitsTarget(block, text)));
                if (this.stopped) break;
                this.paintNodes(found.filter((_, i) => verdicts[i]).map(({ node }) => node));
            }
        } finally {
            this.running = false;
        }
    }

    /**
     * Only text the user sees (or is about to) is judged and painted. The rest waits on an IntersectionObserver:
     * a long article, a hidden tab panel or a feed scrolled for an hour cost nothing until they are looked at.
     * Once an element was in view it stays eligible (its later changes are painted at once).
     */
    private inView(node: Text): boolean {
        const parent = node.parentElement;
        if (!this.viewport || !parent || this.seen.has(parent)) return true;
        let nodes = this.waiting.get(parent);
        if (!nodes) {
            // Limpia solo cuando el mapa duplicó su tamaño: en una página estática no se desconecta nada, y
            // limpiar en cada padre nuevo era cuadrático (3-6 s de página congelada en artículos largos).
            if (this.waiting.size > this.dropAt) {
                this.dropGone();
                this.dropAt = Math.max(5000, this.waiting.size * 2);
            }
            nodes = new Set();
            this.waiting.set(parent, nodes);
            this.viewport.observe(parent);
        } else {
            for (const waiting of nodes) if (!waiting.isConnected) nodes.delete(waiting);
        }
        nodes.add(node);
        return false;
    }

    private onVisible(entries: IntersectionObserverEntry[]) {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target;
            this.seen.add(el);
            this.viewport?.unobserve(el);
            const nodes = this.waiting.get(el);
            this.waiting.delete(el);
            if (nodes) for (const node of nodes) if (node.isConnected) this.enqueue(node);
        }
    }

    /** Feeds remove what scrolled far away: stop waiting for elements that left the page. */
    private dropAt = 5000;

    private dropGone() {
        for (const [el] of this.waiting) {
            if (el.isConnected) continue;
            this.viewport?.unobserve(el);
            this.waiting.delete(el);
        }
    }

    /** Text nodes to paint from the queue, until the time slice ends. */
    private collect(deadline: number): { node: Text; block: Element | null; text: string }[] {
        const found: { node: Text; block: Element | null; text: string }[] = [];
        while (this.queue.length > 0 && performance.now() < deadline) {
            const root = this.queue.shift()!;
            this.queued.delete(root);
            if (!root.isConnected) continue;

            if (root.nodeType === Node.TEXT_NODE) {
                const hit = this.candidate(root as Text);
                if (hit) found.push(hit);
                continue;
            }
            if (root instanceof Element && (this.excluded(root) || root.closest(EXCLUDED_SELECTOR))) continue;

            const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
                acceptNode: (node) => {
                    if (node.nodeType === Node.TEXT_NODE) {
                        return LETTER.test(node.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
                    }
                    const el = node as Element;
                    if (this.excluded(el)) return NodeFilter.FILTER_REJECT;
                    if (el.shadowRoot) {
                        this.observe(el.shadowRoot);
                        this.enqueue(el.shadowRoot);
                    }
                    return NodeFilter.FILTER_SKIP;
                },
            });
            while (walker.nextNode()) {
                const parent = (walker.currentNode as Text).parentElement;
                if (parent) found.push({ node: walker.currentNode as Text, block: blockOf(parent), text: '' });
            }
        }
        for (const hit of found) hit.text = hit.node.nodeValue || '';
        return found;
    }

    private candidate(node: Text) {
        const parent = node.parentElement;
        if (!parent || !LETTER.test(node.nodeValue || '') || parent.closest(EXCLUDED_SELECTOR)) return undefined;
        if (this.deps.isCaptionElement?.(parent)) return undefined;
        return { node, block: blockOf(parent), text: node.nodeValue || '' };
    }

    private excluded(el: Element) {
        return el.matches(EXCLUDED_SELECTOR) || this.deps.isCaptionElement?.(el) === true;
    }

    /**
     * The painted words go in one span right after the page's own text node, which stays as an empty anchor.
     * React, Vue or Svelte keep a reference to that node and write to it (status labels, counters): replacing it
     * froze those texts and broke the framework's later removeChild. One span also keeps flex/grid layouts, where
     * loose words became one item each.
     */
    private paintNodes(nodes: Text[]) {
        for (const node of nodes) {
            if (this.words >= this.maxWords) break;
            const parent = node.parentElement;
            if (!parent || !node.isConnected) continue;
            const text = node.nodeValue || '';
            const html = this.deps.paint(text);
            if (html === text) continue;

            const template = document.createElement('template');
            template.innerHTML = html;
            this.words += template.content.querySelectorAll('.ln-word').length;
            rememberPaintedFragment(template.content);
            const run = document.createElement('span');
            run.setAttribute(RUN_ATTR, '');
            run.append(template.content);
            this.runs.get(node)?.remove();
            node.after(run);
            node.nodeValue = '';
            this.runs.set(node, run);
            parent.dataset.lnPageColorized = 'true';
        }
        // Take the pending records now: our own spans are skipped by onMutations, while what the page added
        // meanwhile (comments loading) still gets queued instead of being thrown away with them.
        for (const observer of this.observers) this.onMutations(observer.takeRecords());
    }

    /** Is this text in the language being learned? Decided once per block, and once for the whole page. */
    private fitsTarget(block: Element | null, text: string): Promise<boolean> {
        const target = primary(this.deps.targetLanguage() || 'en');
        if (!scriptFits(text, target)) return Promise.resolve(false);

        // An explicit lang below <html> is the author telling us (a quote in another language, say). The one on
        // <html> is often the site's interface language (YouTube in Spanish shows English titles), so it is not.
        const declared = block?.closest('[lang]');
        if (declared && declared !== document.documentElement) {
            const lang = declared.getAttribute('lang');
            if (lang) return Promise.resolve(primary(lang) === target);
        }

        if (!block) return this.pageFits(target);
        const context = contextOf(block);
        const sample = squash(context.textContent || '').slice(0, 600);
        const cached = this.blockVerdicts.get(context);
        if (cached && cached.sample === sample) return cached.verdict;
        const verdict = this.decide(sample, target);
        this.blockVerdicts.set(context, { sample, verdict });
        return verdict;
    }

    private pageFits(target: string): Promise<boolean> {
        if (!this.pageVerdict) {
            this.pageVerdict = this.detectFits((document.body?.innerText || '').slice(0, 3000), target);
        }
        return this.pageVerdict;
    }

    /**
     * Languages with their own script were settled by scriptFits. For the rest a short text says too little
     * (names, "OK", "Video"): it follows the page. A longer one is detected; when the detector is not sure,
     * it is painted (a missed word costs more than a stray one).
     */
    private async decide(text: string, target: string): Promise<boolean> {
        if (SCRIPT_OF[target] && target !== 'sr') return true;
        const sample = text.replace(/\s+/g, ' ').trim();
        if (sample.length === 0) return false;
        // Short text inside a page that is clearly in another language stays plain; anywhere else it is painted.
        if (sample.length < 40) return this.pageFits(target);
        return this.detectFits(sample, target);
    }

    /** Detector verdict; when it is not sure (or there is none), paint: a missed word costs more than a stray one. */
    private async detectFits(text: string, target: string): Promise<boolean> {
        const sample = text.replace(/\s+/g, ' ').trim();
        if (sample.length < 40) return true;
        const detection = await this.detect(sample);
        if (!detection || !detection.isReliable || detection.languages.length === 0) return true;
        return detection.languages.some((l) => primary(l.language) === target && l.percentage >= 20);
    }

    private async detect(text: string): Promise<LanguageDetection | undefined> {
        if (!this.deps.detectLanguage) return undefined;
        try {
            return await this.deps.detectLanguage(text);
        } catch {
            return undefined;
        }
    }
}

const blockOf = (el: Element): Element | null => el.closest(BLOCK_SELECTOR);

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Too little text to tell its language ("Atrás", "hace 2 años"): judge it with what surrounds it. */
const CONTEXT_MIN = 40;
const CONTEXT_MAX = 3000;
const contextOf = (block: Element): Element => {
    let context = block;
    for (let depth = 0; depth < 5 && squash(context.textContent || '').length < CONTEXT_MIN; depth++) {
        const parent = context.parentElement;
        if (!parent || parent === document.body || (parent.textContent || '').length > CONTEXT_MAX) break;
        context = parent;
    }
    return context;
};

const nextIdle = (): Promise<void> =>
    new Promise((resolve) => {
        const ric = (globalThis as any).requestIdleCallback as
            | ((cb: () => void, options?: { timeout: number }) => number)
            | undefined;
        if (ric) ric(() => resolve(), { timeout: 200 });
        else setTimeout(resolve, 0);
    });
