import { OffscreenDomCache } from '@metheus/common';

// Ancho de video desde el que el tamano de letra del usuario se respeta tal cual. Mas angosto (miniplayer, ventana
// chica, zoom alto) se maqueta como si midiera esto y se reduce todo en bloque, para que el texto no caiga palabra
// por palabra ni se salga de pantalla. Nunca agranda.
const REFERENCE_VIDEO_WIDTH = 720;
// Con menos escala la letra ya no se lee: en el miniplayer de YouTube se oculta en vez de taparle el video.
const MIN_READABLE_SCALE = 0.5;
// Lugar que el subtitulo de abajo deja libre arriba suyo dentro del video: el grupo de controles (42 px) y su
// separacion (10 px).
export const CEILING_RESERVE_PX = 56;

export const overlayScale = (videoWidth: number) =>
    videoWidth > 0 && videoWidth < REFERENCE_VIDEO_WIDTH ? videoWidth / REFERENCE_VIDEO_WIDTH : 1;

export enum OffsetAnchor {
    bottom,
    top,
}

export interface KeyedHtml {
    key?: string;
    html: () => string;
}

export interface ElementOverlayParams {
    targetElement: HTMLElement;
    nonFullscreenContainerClassName: string;
    nonFullscreenContentClassName: string;
    fullscreenContainerClassName: string;
    fullscreenContentClassName: string;
    offsetAnchor: OffsetAnchor;
    contentPositionOffset?: number;
    contentWidthPercentage: number;
    horizontalAlign?: 'center' | 'right';
    onMouseOver: (event: MouseEvent) => void;
    onMouseOut: (event: MouseEvent) => void;
}

export interface ElementOverlay {
    setHtml(htmls: KeyedHtml[]): void;
    appendHtml(html: string): void;
    refresh(): void;
    hide(): void;
    dispose(): void;
    nonFullscreenContainerClassName: string;
    nonFullscreenContentClassName: string;
    fullscreenContainerClassName: string;
    fullscreenContentClassName: string;
    offsetAnchor: OffsetAnchor;
    contentPositionOffset: number;
    contentWidthPercentage: number;
    horizontalAlign: 'center' | 'right';
    displayingElements: () => Iterable<HTMLElement>;
    containerElement: HTMLElement | undefined;
}

export class CachingElementOverlay implements ElementOverlay {
    private readonly targetElement: HTMLElement;

    private readonly domCache: OffscreenDomCache = new OffscreenDomCache();

    private fullscreenContainerElement?: HTMLElement;
    private defaultContentElement?: HTMLElement;
    private nonFullscreenContainerElement?: HTMLElement;
    private nonFullscreenElementFullscreenChangeListener?: (this: any, event: Event) => any;
    private nonFullscreenStylesInterval?: NodeJS.Timeout;
    private nonFullscreenElementFullscreenPollingInterval?: NodeJS.Timeout;
    private fullscreenElementFullscreenChangeListener?: (this: any, event: Event) => any;
    private fullscreenElementFullscreenPollingInterval?: NodeJS.Timeout;
    private fullscreenStylesInterval?: NodeJS.Timeout;
    private onMouseOver: (event: MouseEvent) => void;
    private onMouseOut: (event: MouseEvent) => void;

    nonFullscreenContainerClassName: string;
    nonFullscreenContentClassName: string;
    fullscreenContainerClassName: string;
    fullscreenContentClassName: string;
    offsetAnchor: OffsetAnchor = OffsetAnchor.bottom;
    contentPositionOffset: number;
    contentWidthPercentage: number;
    horizontalAlign: 'center' | 'right';

    constructor({
        targetElement,
        nonFullscreenContainerClassName,
        nonFullscreenContentClassName,
        fullscreenContainerClassName,
        fullscreenContentClassName,
        offsetAnchor,
        contentPositionOffset,
        contentWidthPercentage,

        horizontalAlign,
        onMouseOver,
        onMouseOut,
    }: ElementOverlayParams) {
        this.targetElement = targetElement;
        this.nonFullscreenContainerClassName = nonFullscreenContainerClassName;
        this.nonFullscreenContentClassName = nonFullscreenContentClassName;
        this.fullscreenContainerClassName = fullscreenContainerClassName;
        this.fullscreenContentClassName = fullscreenContentClassName;
        this.offsetAnchor = offsetAnchor;
        this.contentPositionOffset = contentPositionOffset ?? 75;
        this.contentWidthPercentage = contentWidthPercentage;
        this.horizontalAlign = horizontalAlign ?? 'center';
        this.onMouseOver = onMouseOver;
        this.onMouseOut = onMouseOut;
    }

    *displayingElements() {
        function* grandChildren(container: HTMLElement) {
            for (const content of container.childNodes) {
                for (const el of content.childNodes) {
                    if (el instanceof HTMLElement) {
                        yield el as HTMLElement;
                    }
                }
            }
        }

        const container = this.containerElement;

        if (container !== undefined) {
            for (const el of grandChildren(container)) {
                yield el;
            }
        }
    }

    get containerElement() {
        if (document.fullscreenElement && this.fullscreenContainerElement !== undefined) {
            return this.fullscreenContainerElement;
        } else if (!document.fullscreenElement && this.nonFullscreenContainerElement !== undefined) {
            return this.nonFullscreenContainerElement;
        }

        return undefined;
    }

    uncacheHtml() {
        this.domCache.clear();
    }

    uncacheHtmlKey(key: string) {
        this.domCache.delete(key);
    }

    cacheHtml(key: string, html: string) {
        this.domCache.add(key, html);
    }

    setHtml(htmls: KeyedHtml[]) {
        if (document.fullscreenElement) {
            this._displayFullscreenContentElementsWithHtml(htmls);
            this._clearChildren(this.nonFullscreenContainerElement);
        } else {
            this._displayNonFullscreenContentElementsWithHtml(htmls);
            this._clearChildren(this.fullscreenContainerElement);
        }
    }

    private _clearChildren(containerElement: HTMLElement | undefined) {
        if (!containerElement) {
            return;
        }

        while (containerElement.firstChild) {
            this.domCache.return(containerElement.lastChild! as HTMLElement);
        }
    }

    private _displayNonFullscreenContentElementsWithHtml(htmls: KeyedHtml[]) {
        this._displayNonFullscreenContentElements(htmls.map((html) => this._cachedContentElement(html.html, html.key)));
    }

    private _displayNonFullscreenContentElements(contentElements: HTMLElement[]) {
        for (const contentElement of contentElements) {
            contentElement.className = this.nonFullscreenContentClassName;
        }

        this._setChildren(this._nonFullscreenContainerElement(), contentElements);
    }

    private _displayFullscreenContentElementsWithHtml(htmls: KeyedHtml[]) {
        this._displayFullscreenContentElements(htmls.map((html) => this._cachedContentElement(html.html, html.key)));
    }

    private _displayFullscreenContentElements(contentElements: HTMLElement[]) {
        for (const contentElement of contentElements) {
            contentElement.className = this.fullscreenContentClassName;
        }

        this._setChildren(this._fullscreenContainerElement(), contentElements);
    }

    private _nonFullscreenContainerElement() {
        if (this.nonFullscreenContainerElement) {
            return this.nonFullscreenContainerElement;
        }

        const container = document.createElement('div');
        container.className = this.nonFullscreenContainerClassName;
        container.onmouseover = this.onMouseOver;
        container.onmouseout = this.onMouseOut;
        this._applyContainerStyles(container);
        document.body.appendChild(container);

        const toggle = () => {
            if (document.fullscreenElement) {
                container.style.setProperty('display', 'none', 'important');
            } else {
                container.style.display = '';

                if (this.fullscreenContainerElement) {
                    this._transferChildren(this.fullscreenContainerElement, container);
                }
            }
        };

        toggle();
        this.nonFullscreenElementFullscreenChangeListener = (e) => toggle();
        this.nonFullscreenStylesInterval = setInterval(() => this._applyContainerStyles(container), 1000);
        this.nonFullscreenElementFullscreenPollingInterval = setInterval(() => toggle(), 1000);
        document.addEventListener('fullscreenchange', this.nonFullscreenElementFullscreenChangeListener);
        this.nonFullscreenContainerElement = container;
        return container;
    }

    private _fullscreenContainerElement() {
        if (this.fullscreenContainerElement) {
            return this.fullscreenContainerElement;
        }

        const container = document.createElement('div');
        container.className = this.fullscreenContainerClassName;
        container.onmouseover = this.onMouseOver;
        container.onmouseout = this.onMouseOut;
        this._applyContainerStyles(container);
        this._findFullscreenParentElement(container).appendChild(container);
        container.style.setProperty('display', 'none', 'important');
        const that = this;

        const toggle = () => {
            if (document.fullscreenElement) {
                if (container.style.display === 'none') {
                    container.style.display = '';
                    container.remove();
                    that._findFullscreenParentElement(container).appendChild(container);
                }

                if (this.nonFullscreenContainerElement) {
                    this._transferChildren(this.nonFullscreenContainerElement, container);
                }
            } else if (!document.fullscreenElement) {
                container.style.setProperty('display', 'none', 'important');
            }
        };

        toggle();
        this.fullscreenElementFullscreenChangeListener = (e) => toggle();
        this.fullscreenStylesInterval = setInterval(() => this._applyContainerStyles(container), 1000);
        this.fullscreenElementFullscreenPollingInterval = setInterval(() => toggle(), 1000);
        document.addEventListener('fullscreenchange', this.fullscreenElementFullscreenChangeListener);
        this.fullscreenContainerElement = container;
        return this.fullscreenContainerElement;
    }

    private _findFullscreenParentElement(container: HTMLElement): HTMLElement {
        const testNode = container.cloneNode(true) as HTMLElement;
        testNode.innerHTML = '&nbsp;'; // The node needs to take up some space to perform test clicks
        testNode.style.setProperty('pointer-events', 'auto', 'important');
        let current = this.targetElement.parentElement;

        if (!current) {
            return document.body;
        }

        let chosen: HTMLElement | undefined = undefined;

        do {
            const rect = current.getBoundingClientRect();

            if (
                rect.height > 0 &&
                (typeof chosen === 'undefined' ||
                    // Typescript is not smart enough to know that it's possible for 'chosen' to be defined here
                    rect.height >= (chosen as HTMLElement).getBoundingClientRect().height) &&
                this._clickable(current, testNode)
            ) {
                chosen = current;
                break;
            }

            current = current.parentElement;
        } while (current && !current.isSameNode(document.body.parentElement));

        if (chosen) {
            return chosen;
        }

        return document.body;
    }

    private _transferChildren(source: HTMLElement, destination: HTMLElement) {
        if (!source) {
            return;
        }

        while (source.firstChild) {
            destination.appendChild(source.firstChild);
        }
    }

    private _setChildren(containerElement: HTMLElement, contentElements: HTMLElement[]) {
        while (containerElement.firstChild) {
            this.domCache.return(containerElement.lastChild! as HTMLElement);
        }

        for (const contentElement of contentElements) {
            containerElement.appendChild(contentElement);
        }

        // El techo depende del alto de la linea nueva: se recalcula ya, no en el proximo intervalo.
        this._applyContainerStyles(containerElement);
    }

    private _cachedContentElement(html: () => string, key: string | undefined) {
        if (key === undefined) {
            if (!this.defaultContentElement) {
                this.defaultContentElement = document.createElement('div');
            }

            this.defaultContentElement.innerHTML = html();
            return this.defaultContentElement;
        }

        return this.domCache.get(key, html);
    }

    appendHtml(html: string) {
        if (document.fullscreenElement) {
            this._appendHtml(`${html}\n`, this.fullscreenContentClassName, this._fullscreenContainerElement());
        } else {
            this._appendHtml(`${html}\n`, this.nonFullscreenContentClassName, this._nonFullscreenContainerElement());
        }
    }

    private _appendHtml(html: string, className: string, container: HTMLElement) {
        const breakLine = document.createElement('br');
        const content = document.createElement('div');
        content.innerHTML = html;
        content.className = className;
        container.appendChild(breakLine);
        container.appendChild(content);
    }

    refresh() {
        if (this.fullscreenContainerElement) {
            this._applyContainerStyles(this.fullscreenContainerElement);
        }

        if (this.nonFullscreenContainerElement) {
            this._applyContainerStyles(this.nonFullscreenContainerElement);
        }
    }

    hide() {
        if (this.nonFullscreenElementFullscreenChangeListener) {
            document.removeEventListener('fullscreenchange', this.nonFullscreenElementFullscreenChangeListener);
        }

        if (this.nonFullscreenStylesInterval) {
            clearInterval(this.nonFullscreenStylesInterval);
        }

        if (this.nonFullscreenElementFullscreenPollingInterval) {
            clearInterval(this.nonFullscreenElementFullscreenPollingInterval);
        }

        if (this.fullscreenElementFullscreenChangeListener) {
            document.removeEventListener('fullscreenchange', this.fullscreenElementFullscreenChangeListener);
        }

        if (this.fullscreenStylesInterval) {
            clearInterval(this.fullscreenStylesInterval);
        }

        if (this.fullscreenElementFullscreenPollingInterval) {
            clearInterval(this.fullscreenElementFullscreenPollingInterval);
        }

        this.defaultContentElement?.remove();
        this.defaultContentElement = undefined;
        this.nonFullscreenContainerElement?.remove();
        this.nonFullscreenContainerElement = undefined;
        this.fullscreenContainerElement?.remove();
        this.fullscreenContainerElement = undefined;
    }

    private _applyContainerStyles(container: HTMLElement) {
        const rect = this.targetElement.getBoundingClientRect();
        const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
        const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
        const viewportOffsetTop = window.visualViewport?.offsetTop ?? 0;
        const isFullscreenApi = document.fullscreenElement !== null;
        const isRightAligned = this.horizontalAlign === 'right';
        // El overlay del movil (alineado a la derecha) tiene su propio tamano: no se escala.
        const scale = isRightAligned ? 1 : overlayScale(rect.width);
        const tooSmall = scale < MIN_READABLE_SCALE && this.targetElement.closest('.ytp-player-minimized') !== null;

        // visibility y no display: el toggle() de arriba reescribe display cada segundo.
        if (tooSmall) {
            container.style.setProperty('visibility', 'hidden', 'important');
        } else {
            container.style.removeProperty('visibility');
        }

        if (isRightAligned) {
            container.style.setProperty('left', 'auto', 'important');
            const rightOffset = Math.max(0, viewportWidth - rect.right) + 24; // 24px padding from right edge
            container.style.setProperty('right', Math.round(rightOffset) + 'px', 'important');
            container.style.setProperty('transform', 'none', 'important');
        } else {
            container.style.left = rect.left + rect.width / 2 + 'px';
            container.style.right = '';
            container.style.transform = 'translate(-50%)'; // The original class has no transform in styles here, but it's likely in CSS. Wait, the CSS had it!
            // In AsbPlayer CSS: transform: translate(-50%) !important;
            // So we don't strictly need to set it here for 'center' unless we want to be explicit, but we DO need to unset it for 'right'.
            // Actually, the CSS has !important on transform, so unsetting via style='' might not work if it's in the class.
            // But we are using setProperty(..., 'important').

            // Re-reading CSS: .asbplayer-mobile-video-overlay-container-top { transform: translate(-50%) !important; }
            // So for center, we rely on CSS.
            if (scale < 1) {
                // Se reduce el bloque entero (letra, relleno, interlineado) sobre el punto de anclaje del CSS:
                // abajo el bloque crece hacia arriba (-100%), arriba hacia abajo.
                const translateY = this.offsetAnchor === OffsetAnchor.bottom ? '-100%' : '0';
                container.style.setProperty('transform', `scale(${scale}) translate(-50%, ${translateY})`, 'important');
                container.style.transformOrigin = '0 0';
            } else {
                container.style.removeProperty('transform');
                container.style.removeProperty('transform-origin');
            }
        }

        if (this.contentWidthPercentage === -1) {
            container.style.maxWidth = rect.width + 'px';
            container.style.width = '';

            if (scale < 1) {
                // El fit-content del CSS solo cuenta hasta el borde de la pagina: en un video chico y pegado a la
                // derecha (miniplayer) el texto caia palabra por palabra. Se maqueta al ancho del video sin reducir.
                container.style.setProperty('width', 'max-content', 'important');
                container.style.setProperty('max-width', (rect.width * 0.9) / scale + 'px', 'important');
            }
        } else {
            container.style.maxWidth = '';
            container.style.width =
                Math.min(viewportWidth, (rect.width * this.contentWidthPercentage) / 100) / scale + 'px';
        }

        const baseY = isFullscreenApi ? viewportOffsetTop + rect.top : rect.top + window.scrollY;
        const clampedY = Math.max(baseY, 0);

        if (this.offsetAnchor === OffsetAnchor.bottom) {
            const baseBottom = isFullscreenApi ? viewportOffsetTop + rect.top + rect.height : clampedY + rect.height;
            const maxVisibleBottom = isFullscreenApi
                ? viewportOffsetTop + viewportHeight
                : window.innerHeight + window.scrollY;
            const clampedBottom = Math.min(baseBottom, maxVisibleBottom);
            // Techo: la caja crece hacia arriba (-100%) y no pasa del borde de arriba del video, dejando lugar para
            // los controles que van encima. Sin techo, un offset alto con dos renglones y la traduccion se salia del
            // video y tapaba los controles. Si la caja no entra en el video, gana el piso.
            const ceiling = clampedY + CEILING_RESERVE_PX + container.getBoundingClientRect().height;
            const top = Math.max(clampedBottom - this.contentPositionOffset * scale, ceiling);
            container.style.top = Math.min(top, clampedBottom) + 'px';
            container.style.bottom = '';
        } else {
            container.style.top = clampedY + this.contentPositionOffset * scale + 'px';
            container.style.bottom = '';
        }
    }

    private _clickable(container: HTMLElement, element: HTMLElement): boolean {
        container.appendChild(element);
        const rect = element.getBoundingClientRect();
        const clickedElement = document.elementFromPoint(rect.x, rect.y);
        const clickable = element.isSameNode(clickedElement) || element.contains(clickedElement);
        element.remove();
        return clickable;
    }

    dispose() {
        this.hide();
        this.domCache.clear();
    }
}
