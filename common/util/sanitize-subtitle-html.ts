/**
 * Allowlist sanitizer for subtitle markup that ends up in innerHTML / dangerouslySetInnerHTML.
 *
 * The cue is parsed with DOMParser (an inert document: nothing loads or runs while parsing) and a new
 * tree is built from scratch, copying only allowlisted elements and attributes. Everything else is
 * unwrapped (its text survives) or, for script-like elements, removed together with its content.
 * Entities that were escaped in the source (&lt;img ...&gt;) stay text nodes and are re-escaped on output.
 */

const ALLOWED_TAGS = new Set([
    'b',
    'i',
    'u',
    'em',
    'strong',
    'br',
    'p',
    'ul',
    'ol',
    'li',
    'ruby',
    'rt',
    'rp',
    'span',
    'sub',
    'sup',
    'img',
    'audio',
]);

// Removed with their content (unwrapping would leak their source as visible text).
const DROPPED_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'title']);

// Only inline media: a remote src in a hostile subtitle would be a tracking/exfiltration beacon.
const SAFE_IMAGE_SRC = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i;
const SAFE_AUDIO_SRC = /^data:audio\/(mpeg|mp3|mp4|ogg|wav|webm|aac|x-wav);base64,[a-z0-9+/=]+$/i;
// Classes/data attributes produced by the word colorizer (see subtitle-colorizer.ts).
const SAFE_CLASS_TOKEN = /^ln-[a-z0-9_-]+$/i;

const copyAttributes = (source: Element, target: Element) => {
    const tag = source.tagName.toLowerCase();

    if (tag === 'span') {
        const classes = (source.getAttribute('class') ?? '').split(/\s+/).filter((c) => SAFE_CLASS_TOKEN.test(c));
        if (classes.length > 0) target.setAttribute('class', classes.join(' '));
        for (const name of ['data-word', 'data-sentence', 'data-text']) {
            const value = source.getAttribute(name);
            if (value !== null) target.setAttribute(name, value);
        }
    } else if (tag === 'img') {
        const src = source.getAttribute('src')?.trim();
        if (src && SAFE_IMAGE_SRC.test(src)) target.setAttribute('src', src);
        const alt = source.getAttribute('alt');
        if (alt !== null) target.setAttribute('alt', alt);
    } else if (tag === 'audio') {
        const src = source.getAttribute('src')?.trim();
        if (src && SAFE_AUDIO_SRC.test(src)) target.setAttribute('src', src);
        if (source.hasAttribute('controls')) target.setAttribute('controls', '');
    }
};

const copyChildren = (source: Node, target: Node, doc: Document) => {
    for (const child of [...source.childNodes]) {
        if (child.nodeType === Node.TEXT_NODE) {
            target.appendChild(doc.createTextNode(child.textContent ?? ''));
        } else if (child.nodeType === Node.ELEMENT_NODE) {
            const element = child as Element;
            const tag = element.tagName.toLowerCase();

            if (DROPPED_WITH_CONTENT.has(tag)) {
                continue;
            }

            if (ALLOWED_TAGS.has(tag)) {
                const copy = doc.createElement(tag);
                copyAttributes(element, copy);
                if (tag !== 'br' && tag !== 'img') copyChildren(element, copy, doc);
                target.appendChild(copy);
            } else {
                copyChildren(element, target, doc);
            }
        }
    }
};

export const sanitizeSubtitleHtml = (html: string): string => {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const output = new DOMParser().parseFromString('<!doctype html><body></body>', 'text/html');
    copyChildren(parsed.body, output.body, output);
    return output.body.innerHTML;
};
