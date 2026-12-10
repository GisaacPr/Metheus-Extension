/**
 * Bus de eventos interno de los content scripts (S-005).
 *
 * Antes las piezas del content script se hablaban con `document.dispatchEvent(new CustomEvent(...))`.
 * El `document` es compartido con la pagina (Netflix, YouTube, cualquier sitio activado): un script
 * de la pagina podia disparar `metheus-create-card` o `metheus-word-status-updated` y la extension
 * creaba tarjetas o cambiaba el estado de palabras en la cuenta del usuario.
 *
 * Este `EventTarget` vive en el mundo aislado de la extension (una propiedad de `globalThis` del
 * content script, que la pagina no ve) y se comparte entre los bundles de content scripts del
 * mismo frame. La pagina no tiene referencia a el, asi que no puede escuchar ni disparar.
 */
export const METHEUS_CREATE_CARD_EVENT = 'metheus-create-card';
export const METHEUS_WORD_STATUS_EVENT = 'metheus-word-status-updated';

const BUS_KEY = '__metheusInternalEventBus';

export function internalEvents(): EventTarget {
    const g = globalThis as unknown as Record<string, unknown>;
    const existing = g[BUS_KEY];
    if (existing instanceof EventTarget) {
        return existing;
    }
    const bus = new EventTarget();
    Object.defineProperty(g, BUS_KEY, { value: bus, configurable: false, enumerable: false, writable: false });
    return bus;
}
