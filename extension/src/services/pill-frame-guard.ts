/**
 * S-006: el iframe del pill (pagina de la extension) le habla al content script por postMessage.
 * La pagina anfitriona y cualquier iframe suyo tambien pueden hacer postMessage a la ventana, y
 * antes bastaba con poner `sender: 'asbplayer-mobile-overlay'` para ocultar subtitulos o cambiar
 * ajustes globales. Solo se acepta lo que viene de NUESTRO iframe (`event.source`) y, ademas, con
 * el origen de la extension: la pagina puede navegar ese mismo iframe a `about:blank` o a una URL
 * suya y escribir desde adentro (el WindowProxy es el mismo), pero entonces el origen ya no es el
 * de la extension (S-020).
 */
export function isFromPillFrame(
    event: Pick<MessageEvent, 'source' | 'origin'>,
    pillFrame: HTMLIFrameElement | null | undefined,
    extensionOrigin: string
): boolean {
    const frameWindow = pillFrame?.contentWindow;
    if (!frameWindow || event.source !== frameWindow) return false;
    return !!extensionOrigin && event.origin === extensionOrigin;
}

/**
 * Origen `esquema://host` de una URL de la extension, calculado como texto: `new URL(...).origin`
 * devuelve `null` para esquemas no especiales (`chrome-extension:`, `moz-extension:`) en algunos
 * motores, mientras que `MessageEvent.origin` si trae `chrome-extension://<id>`.
 */
export function extensionOriginOf(extensionUrl: string): string {
    const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)/i.exec(extensionUrl);
    return match ? match[1] : '';
}
