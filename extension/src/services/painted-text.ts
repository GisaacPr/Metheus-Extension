/**
 * Undoing the painting of page text without touching the page's own text nodes.
 *
 * Painting replaces a text node with a fragment of word spans and the text between them. Undoing it has to join
 * those pieces back into one text node (otherwise the next round paints word by word and loses the sentence), but
 * only those: the page's frameworks keep references to their own text nodes ("12" next to " likes" in a React
 * button) and update them in place; merging one of them into its neighbour leaves the framework writing into a
 * node that now holds other text, or into a node that is gone.
 */

/** Text nodes the painters inserted (the text between word spans, and the text of unwrapped spans). */
const ownText = new WeakSet<Node>();

/** Call with the fragment that is about to replace a page text node. */
export const rememberPaintedFragment = (fragment: DocumentFragment) => {
    for (const node of Array.from(fragment.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) ownText.add(node);
    }
};

/** Turns every word span under `root` back into plain text and joins the painted pieces; returns how many. */
export const unpaintWords = (root: ParentNode, skip?: (word: Element) => boolean): number => {
    const parents = new Set<Node>();
    let count = 0;
    for (const word of Array.from(root.querySelectorAll('.ln-word'))) {
        if (skip?.(word) || !word.parentNode) continue;
        const doc = word.ownerDocument;
        const text = doc.createTextNode(word.textContent || '');
        ownText.add(text);
        parents.add(word.parentNode);
        word.replaceWith(text);
        count++;
    }
    for (const parent of parents) joinOwnText(parent);
    // Page text is painted in a span next to the page's own text node, left empty (page-text-painter.ts): the text
    // goes back into that node, so a framework holding it keeps writing to the node on screen.
    for (const run of Array.from(root.querySelectorAll('span[data-ln-run]'))) {
        if (skip?.(run)) continue;
        const anchor = run.previousSibling;
        if (anchor?.nodeType === Node.TEXT_NODE && anchor.nodeValue === '') {
            anchor.nodeValue = run.textContent || '';
            run.remove();
        } else {
            const text = run.ownerDocument.createTextNode(run.textContent || '');
            ownText.add(text);
            run.replaceWith(text);
        }
    }
    return count;
};

const joinOwnText = (parent: Node) => {
    let previous: Node | null = null;
    for (const node of Array.from(parent.childNodes)) {
        if (!ownText.has(node)) {
            previous = null;
            continue;
        }
        if (previous) {
            (previous as Text).appendData((node as Text).data);
            parent.removeChild(node);
        } else {
            previous = node;
        }
    }
};
