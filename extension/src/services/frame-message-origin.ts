/**
 * Origin the UI iframe shares with its host page (it is an about:blank/srcdoc frame that inherits it).
 * Posting to it instead of '*' keeps the messages from reaching a navigated or foreign window.
 * Opaque origins ('null', e.g. file://) cannot be targeted, so '*' is the only option there.
 */
export const frameMessageTargetOrigin = (): string => {
    // window.origin (not location.origin): inside an about:blank frame location.origin is the string 'null'.
    const origin = window.origin || window.location.origin;
    return origin && origin !== 'null' ? origin : '*';
};
