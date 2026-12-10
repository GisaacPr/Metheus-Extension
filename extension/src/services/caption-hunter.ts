/**
 * Finds and paints the captions a site draws over its own video player, on any site.
 *
 * Class names cannot be trusted (each player names things its own way, many obfuscate them), so a caption
 * is recognized by what every caption has in common:
 * - it is text drawn over the video (its box lies inside the video's box);
 * - it sits in the lower part of the picture (or the top, for some players), roughly centered;
 * - it changes as the video plays, while a title, a logo or a "More videos" label stays the same;
 * - often, but not always, its element or an ancestor says so (subtitle, caption, cue, vtt, lyrics...).
 * Each piece of evidence adds points; text is painted once it has enough. A hint in the name is enough on its
 * own when the text is in the picture; text with no hint needs to have changed at least once in the same
 * place, which a static label never does.
 *
 * Only the player is watched (the closest container around each video), with a mutation observer whose work
 * waits for the next frame: a caption shows painted on the frame after it appears, and a busy page outside
 * the player costs nothing. Open shadow roots inside the player are watched too.
 *
 * Captions the browser draws itself from a <track> (::cue) are not in the DOM and cannot be painted; those
 * cues are read by the generic page discovery (aggressive-generic-page.ts) and shown by our own overlay.
 */

import { rememberPaintedFragment, unpaintWords } from './painted-text';

const HINT = /subtitle|caption|\bcue|vtt|timedtext|lyric|transcript|\bsubs?\b|sub-?text|srt|closed-?caption|\bcc\b/i;
/** Player chrome: never a caption even when it sits over the picture. */
const CHROME =
    /control|menu|tooltip|setting|progress|scrub|seek|time-?display|duration|chapter|title|badge|\bad[-_s]|ads\b|sponsor|endscreen|end-?card|watermark|logo|branding|share|overlay-?button|volume/i;
const CONTROL_SELECTOR =
    'button,a,input,select,textarea,[role="button"],[role="slider"],[role="menu"],[role="menuitem"],[role="progressbar"],[role="tooltip"],[role="dialog"]';
/** Ours: the extension's own subtitle overlay and UI. */
const OWN_SELECTOR =
    '.ln-word,[data-track],.asbplayer-subtitles,.asbplayer-subtitles-container-bottom,.asbplayer-subtitles-container-top,.asbplayer-mobile-video-overlay,#metheus-popup-host,#ln-smart-hub-pill-iframe,[data-ln-page-colorizer-ignore="true"]';
const LETTER = /\p{L}/u;
const MAX_CAPTION_LENGTH = 400;
const MIN_VIDEO_WIDTH = 200;
const MIN_VIDEO_HEIGHT = 112;
const PAINT_SCORE = 3;
const VIDEO_SCAN_MS = 1500;

interface CaptionHunterDeps {
    paint(text: string): string;
    /** Our own subtitles are showing on this video: the site's captions are not needed then. */
    ownSubtitlesShowing?(video: HTMLVideoElement): boolean;
}

interface Watched {
    video: HTMLVideoElement;
    container: Element;
    observers: MutationObserver[];
    observedRoots: WeakSet<Node>;
    frame: number | null;
    /** Distinct texts seen per caption slot (same tag and class path inside the player). */
    textsBySlot: Map<string, Set<string>>;
}

export class CaptionHunter {
    private readonly deps: CaptionHunterDeps;
    private readonly watched = new Map<HTMLVideoElement, Watched>();
    /** Text each caption element had when it was painted; the same text is not painted again. */
    private paintedText = new WeakMap<Element, string>();
    private scanTimer: ReturnType<typeof setInterval> | null = null;
    private doc: Document = document;
    private shadowLookups = 0;

    constructor(deps: CaptionHunterDeps) {
        this.deps = deps;
    }

    start(doc: Document = document) {
        this.doc = doc;
        this.findVideos();
        // Players are created late and replaced on navigation; looking for them is cheap (a live collection).
        this.scanTimer = setInterval(() => this.findVideos(), VIDEO_SCAN_MS);
    }

    stop() {
        if (this.scanTimer !== null) clearInterval(this.scanTimer);
        this.scanTimer = null;
        for (const watched of this.watched.values()) this.unwatch(watched);
        this.watched.clear();
    }

    /** Painting was undone (turned off, known words reloaded): paint the current captions again. */
    repaint() {
        this.paintedText = new WeakMap();
        for (const watched of this.watched.values()) this.scan(watched);
    }

    /**
     * Is this element ours to paint (so the page painter leaves it alone)? Everything inside a watched player
     * is: a caption the page painter got to first would be painted as page text and then fought over.
     */
    isCaption(el: Element): boolean {
        if (el.closest('[data-ln-subtitle-fallback="true"]')) return true;
        for (const watched of this.watched.values()) {
            // Only what lies over the picture: a container measured while the page was still short can hold
            // the comments below the player too (YouTube), and those are page text.
            if (watched.container.contains(el) && overPicture(el.getBoundingClientRect(), watched.video)) return true;
        }
        return false;
    }

    /** For tests and debugging: paint what is on screen now, synchronously. */
    scanNow() {
        this.findVideos();
        for (const watched of this.watched.values()) this.scan(watched);
    }

    private findVideos() {
        for (const [video, watched] of this.watched) {
            // Gone, or the page around it changed (a column that grew below the player): measure it again.
            if (!video.isConnected || playerContainer(video) !== watched.container) {
                this.unwatch(watched);
                this.watched.delete(video);
            }
        }
        for (const video of this.videosIn(this.doc)) {
            if (this.watched.has(video)) continue;
            const rect = video.getBoundingClientRect();
            if (rect.width < MIN_VIDEO_WIDTH || rect.height < MIN_VIDEO_HEIGHT) continue;
            const container = playerContainer(video);
            const watched: Watched = {
                video,
                container,
                observers: [],
                observedRoots: new WeakSet(),
                frame: null,
                textsBySlot: new Map(),
            };
            this.watched.set(video, watched);
            this.observe(watched, container);
            this.scan(watched);
        }
    }

    /** Videos in the page, in open shadow roots, and in same-origin frames. */
    private videosIn(doc: Document): HTMLVideoElement[] {
        const videos = Array.from(doc.getElementsByTagName('video'));
        for (const frame of Array.from(doc.getElementsByTagName('iframe'))) {
            try {
                const inner = frame.contentDocument;
                if (inner) videos.push(...Array.from(inner.getElementsByTagName('video')));
            } catch {
                // Cross-origin: its own content script (if any) handles it.
            }
        }
        // Players built as web components keep the <video> in a shadow root. Looking means visiting every
        // element, so it is done only now and then, and only while no video was found the cheap way.
        if (videos.length === 0 && this.shadowLookups++ % 10 === 0) {
            for (const host of Array.from(doc.querySelectorAll('*'))) {
                if (host.shadowRoot) videos.push(...Array.from(host.shadowRoot.querySelectorAll('video')));
            }
        }
        return videos;
    }

    private observe(watched: Watched, root: Node) {
        if (watched.observedRoots.has(root)) return;
        watched.observedRoots.add(root);
        const observer = new MutationObserver((records) => {
            if (records.every(isOwnMutation)) return;
            this.schedule(watched);
        });
        observer.observe(root, { childList: true, subtree: true, characterData: true });
        watched.observers.push(observer);
    }

    private unwatch(watched: Watched) {
        for (const observer of watched.observers) observer.disconnect();
        watched.observers = [];
        if (watched.frame !== null) cancelAnimationFrame(watched.frame);
        watched.frame = null;
    }

    private schedule(watched: Watched) {
        if (watched.frame !== null) return;
        watched.frame = requestAnimationFrame(() => {
            watched.frame = null;
            this.scan(watched);
        });
    }

    private scan(watched: Watched) {
        const { video, container } = watched;
        if (!video.isConnected || !container.isConnected) return;
        if (this.deps.ownSubtitlesShowing?.(video)) return;
        const box = video.getBoundingClientRect();
        if (box.width < MIN_VIDEO_WIDTH || box.height < MIN_VIDEO_HEIGHT) return;

        const lines = new Set<Element>();
        this.collectTextParents(watched, container, lines);

        for (const el of lines) {
            const text = normalize(el.textContent || '');
            if (!text || text.length > MAX_CAPTION_LENGTH || !LETTER.test(text)) continue;
            if (this.paintedText.get(el) === text && el.querySelector('.ln-word')) continue;
            if (this.score(watched, el, text, box) < PAINT_SCORE) continue;
            this.paintLine(el, text);
        }
        // Our own spans: do not let them come back as a mutation and start another scan.
        for (const observer of watched.observers) observer.takeRecords();
    }

    /** Elements that directly hold text inside the player (and inside its open shadow roots). */
    private collectTextParents(watched: Watched, root: Node, out: Set<Element>) {
        const walker = (root.ownerDocument ?? this.doc).createTreeWalker(
            root,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
            {
                acceptNode: (node) => {
                    if (node.nodeType === Node.TEXT_NODE) {
                        return LETTER.test(node.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
                    }
                    const el = node as Element;
                    if (el.matches(CONTROL_SELECTOR) || (el.matches(OWN_SELECTOR) && !el.matches('.ln-word'))) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    if (el.shadowRoot) {
                        this.observe(watched, el.shadowRoot);
                        this.collectTextParents(watched, el.shadowRoot, out);
                    }
                    return NodeFilter.FILTER_SKIP;
                },
            }
        );
        while (walker.nextNode()) {
            let parent = (walker.currentNode as Text).parentElement;
            if (!parent) continue;
            // A painted line: its words are spans; the line is the element around them.
            while (parent && parent.classList.contains('ln-word')) parent = parent.parentElement;
            if (parent) out.add(lineOf(parent));
        }
    }

    private score(watched: Watched, el: Element, text: string, box: DOMRect): number {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return 0;
        if (!within(rect, box) || !isShown(el)) return 0;

        const path = ancestry(el, watched.container);
        if (CHROME.test(path) && !HINT.test(path)) return 0;

        let score = 0;
        if (HINT.test(path) || el.closest('[aria-live]')) score += 3;

        const centerX = (rect.left + rect.right) / 2;
        const videoCenterX = (box.left + box.right) / 2;
        if (Math.abs(centerX - videoCenterX) < box.width * 0.2) score += 1;
        const relativeTop = (rect.top - box.top) / box.height;
        if (relativeTop > 0.5 || (rect.bottom - box.top) / box.height < 0.25) score += 1;

        const slot = slotOf(el, watched.container);
        let seen = watched.textsBySlot.get(slot);
        if (!seen) {
            seen = new Set();
            watched.textsBySlot.set(slot, seen);
        }
        if (seen.size < 50) seen.add(text);
        if (seen.size >= 2) score += 2;
        return score;
    }

    private paintLine(el: Element, text: string) {
        // A line painted before and then changed by the player in place: back to plain text first (joining only
        // our own pieces; the player's text nodes are left as they are).
        unpaintWords(el);

        const doc = el.ownerDocument;
        const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];
        while (walker.nextNode()) nodes.push(walker.currentNode as Text);
        let painted = false;
        for (const node of nodes) {
            const value = node.nodeValue || '';
            if (!LETTER.test(value)) continue;
            const html = this.deps.paint(value);
            if (html === value) continue;
            const template = doc.createElement('template');
            template.innerHTML = html;
            rememberPaintedFragment(template.content);
            node.replaceWith(template.content);
            painted = true;
        }
        if (painted && el instanceof HTMLElement) {
            el.dataset.lnPageColorized = 'true';
            el.dataset.lnSubtitleFallback = 'true';
        }
        this.paintedText.set(el, text);
    }
}

const normalize = (text: string) => text.replace(/​/g, '').replace(/\s+/g, ' ').trim();

/** Mutations that only add or remove our own word spans. */
const isOwnMutation = (record: MutationRecord): boolean => {
    if (record.type === 'characterData') return Boolean(record.target.parentElement?.closest('.ln-word'));
    const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
    return nodes.length > 0 && nodes.every((node) => node instanceof Element && node.classList.contains('ln-word'));
};

/**
 * The player around a video: the highest ancestor that is still about the video's size. Captions are drawn
 * in a sibling layer of the video inside it, never far up the page.
 */
const playerContainer = (video: HTMLVideoElement): Element => {
    const box = video.getBoundingClientRect();
    const area = Math.max(1, box.width * box.height);
    let container: Element = video.parentElement ?? video;
    let current = video.parentElement;
    for (let depth = 0; current && depth < 12; depth++) {
        const rect = current.getBoundingClientRect();
        const currentArea = rect.width * rect.height;
        if (currentArea > area * 2.2) break;
        // A wrapper with no box of its own (display: contents, absolute children) says nothing: look past it.
        if (currentArea > 0) container = current;
        current = current.parentElement;
    }
    return container;
};

/**
 * A caption line is usually a few inline spans inside one block (YouTube: segments inside a line). Climb from
 * the text's element while the parent is still a small box holding only this caption's text.
 */
const lineOf = (el: Element): Element => {
    let line = el;
    for (let depth = 0; depth < 3; depth++) {
        const parent = line.parentElement;
        if (!parent) break;
        const display = getComputedStyle(line).display;
        if (display !== 'inline' && display !== 'inline-block' && display !== 'contents') break;
        if ((parent.textContent || '').length > MAX_CAPTION_LENGTH) break;
        line = parent;
    }
    return line;
};

/** id, classes and labels of the element and its ancestors up to the player, as one string to test. */
const ancestry = (el: Element, stop: Element): string => {
    const parts: string[] = [];
    let current: Element | null = el;
    for (let depth = 0; current && depth < 10; depth++) {
        parts.push(
            current.id,
            typeof current.className === 'string' ? current.className : '',
            current.getAttribute('data-testid') || '',
            current.getAttribute('aria-label') || '',
            current.getAttribute('role') || '',
            current.tagName
        );
        if (current === stop) break;
        current = current.parentElement;
    }
    return parts.join(' ');
};

/** Where in the player this element is: the same place keeps the same key while its text changes. */
const slotOf = (el: Element, stop: Element): string => {
    const parts: string[] = [];
    let current: Element | null = el;
    for (let depth = 0; current && current !== stop && depth < 8; depth++) {
        parts.push(`${current.tagName}.${typeof current.className === 'string' ? current.className : ''}`);
        current = current.parentElement;
    }
    return parts.join('>');
};

/** Inside the video's box, with a little slack: some players draw the caption box partly outside. */
const within = (rect: DOMRect, box: DOMRect): boolean => {
    const slack = box.height * 0.05;
    return (
        rect.top >= box.top - slack &&
        rect.bottom <= box.bottom + slack &&
        rect.left >= box.left - slack &&
        rect.right <= box.right + slack
    );
};

const overPicture = (rect: DOMRect, video: HTMLVideoElement): boolean =>
    rect.width > 0 && rect.height > 0 && within(rect, video.getBoundingClientRect());

const isShown = (el: Element): boolean => {
    const check = (el as HTMLElement).checkVisibility as
        | ((options?: { opacityProperty?: boolean; visibilityProperty?: boolean }) => boolean)
        | undefined;
    if (check) return check.call(el, { opacityProperty: true, visibilityProperty: true });
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0.01;
};
