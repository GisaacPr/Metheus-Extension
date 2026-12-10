/**
 * Hides the site's own captions while Metheus draws its subtitles over the same video, so the two are never on
 * screen together (YouTube showed its auto-translated captions next to ours). The selector comes from the page
 * config (`nativeSubtitlesSelector` in pages.json).
 *
 * One style element per document, shared by every video bound there: the captions stay hidden while at least one
 * of them is drawing, and come back when the last one stops (subtitles off, unloaded, or the video unbound).
 */
const styleElementId = 'metheus-hide-native-captions';

const owners = new Map<object, string>();

function updateStyle(doc: Document) {
    const selectors = [...new Set(owners.values())];
    let style = doc.getElementById(styleElementId);

    if (selectors.length === 0) {
        style?.remove();
        return;
    }

    if (style === null) {
        style = doc.createElement('style');
        style.id = styleElementId;
        (doc.head ?? doc.documentElement).appendChild(style);
    }

    const css = `${selectors.join(', ')} { display: none !important; }`;

    if (style.textContent !== css) {
        style.textContent = css;
    }
}

export function setNativeCaptionsHidden(owner: object, selector: string | undefined, hidden: boolean, doc = document) {
    if (hidden && selector) {
        if (owners.get(owner) === selector && doc.getElementById(styleElementId) !== null) {
            return;
        }

        owners.set(owner, selector);
    } else if (!owners.delete(owner)) {
        return;
    }

    updateStyle(doc);
}
