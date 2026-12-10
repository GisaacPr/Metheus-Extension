/**
 * Resolves the elements that carry `data-track` (and the blur class) from the overlay's displaying elements.
 *
 * Text subtitles are rendered as `<div wrapper><span data-track>…</span></div>`, so the overlay yields the
 * decorative wrapper; image subtitles yield the `div[data-track]` itself. Both shapes must be handled, or
 * `Number(element.dataset.track)` is `NaN` and unblur silently does nothing.
 */
export function* subtitleTrackElements(elements: Iterable<HTMLElement>): Generator<HTMLElement> {
    for (const element of elements) {
        if (element.dataset.track !== undefined) {
            yield element;
            continue;
        }

        for (const child of element.querySelectorAll<HTMLElement>('[data-track]')) {
            yield child;
        }
    }
}
