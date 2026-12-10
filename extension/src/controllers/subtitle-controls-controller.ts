import { PlayMode } from '@metheus/common';
import { adjacentSubtitle, currentOrPreviousSubtitle } from '@metheus/common/key-binder';
import type { KeyBindName, KeyBindSet } from '@metheus/common/settings';
import i18n from 'i18next';
import type Binding from '../services/binding';
import { CEILING_RESERVE_PX, overlayScale } from '../services/element-overlay';

// Tras mover el puntero sobre el video, los controles quedan visibles este tiempo aunque el video corra. Corto: con
// el video andando no deben estorbar (la pildora tambien se aparta al instante).
const HOVER_LINGER_MS = 900;
// Sin subtitulo en pantalla no hay controles. Tras una linea quedan este tiempo del video (repetir, la pausa
// automatica al final de la linea) y despues se van hasta la proxima.
const SUBTITLE_LINGER_MS = 3000;
// En un video mas angosto (miniplayer, ventana chica) no hay lugar: no se muestran.
const MIN_VIDEO_WIDTH = 400;
// Separacion entre el grupo y el borde de arriba del subtitulo.
const GAP_PX = 10;

export type SubtitleControlAction = 'previous' | 'repeat' | 'next' | 'autoPause';

const shortcuts: { [action in SubtitleControlAction]: KeyBindName } = {
    previous: 'seekToPreviousSubtitle',
    repeat: 'seekToBeginningOfCurrentSubtitle',
    next: 'seekToNextSubtitle',
    autoPause: 'toggleAutoPause',
};

// Trazos de Lucide (ISC), 24x24.
const icons: { [action in SubtitleControlAction]: string } = {
    previous: '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>',
    repeat: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    next: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
    autoPause:
        '<circle cx="12" cy="12" r="10"/><line x1="10" x2="10" y1="15" y2="9"/><line x1="14" x2="14" y1="15" y2="9"/>',
};
const moveIcon = '<path d="M12 2v20"/><path d="m8 18 4 4 4-4"/><path d="m8 6 4-4 4 4"/>';

const svg = (paths: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const button = (action: SubtitleControlAction, className = '') =>
    `<button type="button" tabindex="-1" data-action="${action}" class="${className}">${svg(icons[action])}</button>`;

const html =
    button('previous') +
    button('repeat', 'metheus-subtitle-controls-primary') +
    button('next') +
    '<span class="metheus-subtitle-controls-divider"></span>' +
    button('autoPause') +
    `<button type="button" tabindex="-1" class="metheus-subtitle-controls-drag">${svg(moveIcon)}</button>`;

interface Drag {
    pointerY: number;
    offset: number;
    moved: boolean;
}

/**
 * Grupo chico de botones encima del subtitulo de abajo: linea anterior, repetir, siguiente, auto-pausa y un asa
 * que se aprieta y arrastra para subir o bajar el subtitulo. Son los mismos comandos que los atajos de teclado
 * (keyBindSet). Se ve con el video
 * en pausa o al mover el puntero sobre el video; corriendo y quieto se esconde.
 */
export class SubtitleControlsController {
    private readonly _context: Binding;
    private _element?: HTMLDivElement;
    private _interval?: ReturnType<typeof setInterval>;
    private _pointerListener?: (event: MouseEvent) => void;
    private _playListener?: () => void;
    private _lastPointerOverVideo = 0;
    private _hovering = false;
    private _keyBindSet?: KeyBindSet;
    private _drag?: Drag;
    // Alto de la ultima linea dibujada: entre dialogos (contenedor vacio) el grupo se queda donde estaba en vez de
    // bajar a la base del subtitulo y volver a subir con la linea siguiente.
    private _lastHeight = 0;
    private _lastHeightFor?: unknown;

    constructor(context: Binding) {
        this._context = context;
    }

    set keyBindSet(keyBindSet: KeyBindSet) {
        this._keyBindSet = keyBindSet;
        this._renderLabels();
    }

    bind() {
        if (this._interval !== undefined) {
            return;
        }

        this._pointerListener = (event: MouseEvent) => {
            const rect = this._context.video.getBoundingClientRect();

            if (
                event.clientX >= rect.left &&
                event.clientX <= rect.right &&
                event.clientY >= rect.top &&
                event.clientY <= rect.bottom
            ) {
                // Solo el primer movimiento despues de una pausa del puntero dibuja: mientras el grupo ya esta por el
                // puntero, el intervalo lo acomoda. Antes cada mousemove (60-120 por segundo) leia y escribia el
                // layout (rects, offsetHeight, top/left) y forzaba un layout de toda la pagina del reproductor.
                const now = Date.now();
                const lingering = now - this._lastPointerOverVideo < HOVER_LINGER_MS;
                this._lastPointerOverVideo = now;
                if (!lingering) {
                    this.update();
                }
            }
        };
        // Captura: algunos reproductores cortan la propagacion del mousemove.
        window.addEventListener('mousemove', this._pointerListener, true);
        // Al reproducir se van ya, aunque el puntero se haya movido recien (el clic de play).
        this._playListener = () => {
            this._lastPointerOverVideo = 0;
            this.update();
        };
        this._context.video.addEventListener('play', this._playListener);
        this._interval = setInterval(() => this.update(), 200);
    }

    unbind() {
        if (this._pointerListener) {
            window.removeEventListener('mousemove', this._pointerListener, true);
            this._pointerListener = undefined;
        }

        if (this._playListener) {
            this._context.video.removeEventListener('play', this._playListener);
            this._playListener = undefined;
        }

        if (this._interval !== undefined) {
            clearInterval(this._interval);
            this._interval = undefined;
        }

        this._element?.remove();
        this._element = undefined;
        this._hovering = false;
        this._drag = undefined;
        this._lastHeight = 0;
    }

    update() {
        if (!this._shouldShow()) {
            this._element?.classList.remove('metheus-subtitle-controls-visible');
            return;
        }

        const element = this._ensureElement();
        const container = this._context.subtitleController.bottomSubtitlesContainer;
        const parent = container?.parentElement ?? document.body;

        if (element.parentElement !== parent) {
            parent.appendChild(element);
        }

        // Quieto mientras el puntero esta encima: al pasar de linea el subtitulo cambia de alto y el boton se iria.
        // Al arrastrar si sigue al subtitulo, asi el asa queda bajo el puntero.
        if (!this._hovering || this._drag) {
            this._position(container);
        }

        element
            .querySelector('[data-action="autoPause"]')
            ?.setAttribute('aria-pressed', String(this._context.playMode === PlayMode.autoPause));
        element.classList.add('metheus-subtitle-controls-visible');
    }

    run(action: SubtitleControlAction) {
        const context = this._context;
        const subtitles = context.subtitleController.primarySubtitles;
        const now = context.video.currentTime * 1000;

        switch (action) {
            case 'previous':
            case 'next': {
                const subtitle = subtitles.length > 0 ? adjacentSubtitle(action === 'next', now, subtitles) : null;

                if (subtitle && subtitle.start >= 0 && subtitle.end >= 0) {
                    context.seek(subtitle.start / 1000);
                }
                break;
            }
            case 'repeat': {
                const subtitle = currentOrPreviousSubtitle(now, subtitles);

                if (subtitle && subtitle.start >= 0 && subtitle.end >= 0) {
                    context.seek(subtitle.start / 1000);

                    if (context.alwaysPlayOnSubtitleRepeat) {
                        context.play();
                    }
                }
                break;
            }
            case 'autoPause':
                context.playMode = context.playMode === PlayMode.autoPause ? PlayMode.normal : PlayMode.autoPause;
                break;
        }

        this.update();
    }

    private _shouldShow() {
        const context = this._context;
        const subtitleController = context.subtitleController;

        if (!context.synced || subtitleController.subtitles.length === 0 || context.recordingMedia) {
            return false;
        }

        if (!subtitleController._displaySubtitles || subtitleController._forceHideSubtitles) {
            return false;
        }

        if (context.video.getBoundingClientRect().width < MIN_VIDEO_WIDTH) {
            return false;
        }

        // Por tiempo del video, no del reloj: en pausa justo despues de una linea siguen ahi.
        const now = context.video.currentTime * 1000;
        const nearLine = subtitleController.primarySubtitles.some(
            (s) => now >= s.start && now < s.end + SUBTITLE_LINGER_MS
        );

        if (!nearLine && !this._hovering && !this._drag) {
            return false;
        }

        return (
            context.video.paused ||
            this._hovering ||
            this._drag !== undefined ||
            Date.now() - this._lastPointerOverVideo < HOVER_LINGER_MS
        );
    }

    private _startDrag(event: PointerEvent) {
        event.preventDefault();
        (event.target as Element).setPointerCapture?.(event.pointerId);
        this._drag = {
            pointerY: event.clientY,
            offset: this._context.subtitleController.bottomSubtitlePositionOffset,
            moved: false,
        };
        this._element?.classList.add('metheus-subtitle-controls-dragging');
    }

    private _moveDrag(event: PointerEvent) {
        const drag = this._drag;

        if (!drag) {
            return;
        }

        const video = this._context.video.getBoundingClientRect();
        // El offset se dibuja multiplicado por la escala del video chico (element-overlay): se divide para que el
        // subtitulo siga al puntero. No sale del video.
        const scale = overlayScale(video.width);
        const offset = Math.round(drag.offset - (event.clientY - drag.pointerY) / scale);
        // Hasta el techo del overlay (borde de arriba del video menos el lugar de los controles): mas alto no se ve y
        // al bajar quedaria un tramo muerto.
        const box = this._context.subtitleController.bottomSubtitlesContainer?.getBoundingClientRect().height ?? 0;
        const max = Math.max(0, (video.height - CEILING_RESERVE_PX - box) / scale);
        const clamped = Math.min(Math.max(offset, 0), max);
        drag.moved = true;
        this._context.setBottomSubtitlePositionOffset(clamped, false);
        this.update();
    }

    private _endDrag() {
        const drag = this._drag;

        if (!drag) {
            return;
        }

        this._drag = undefined;
        this._element?.classList.remove('metheus-subtitle-controls-dragging');

        if (drag.moved) {
            this._context.setBottomSubtitlePositionOffset(
                this._context.subtitleController.bottomSubtitlePositionOffset
            );
        }
    }

    private _position(container: HTMLElement | undefined) {
        const element = this._element!;
        const subtitleController = this._context.subtitleController;
        const videoRect = this._context.video.getBoundingClientRect();
        const anchor = container?.isConnected ? container.getBoundingClientRect() : undefined;

        if (this._lastHeightFor !== subtitleController.subtitles) {
            this._lastHeightFor = subtitleController.subtitles;
            this._lastHeight = 0;
        }

        if (anchor && anchor.height > 0) {
            this._lastHeight = anchor.height;
        }

        // La base del subtitulo (su borde de abajo) solo cambia al moverlo; vacio, el contenedor sigue ahi con alto 0.
        const baseline =
            anchor && (anchor.top !== 0 || anchor.bottom !== 0)
                ? anchor.bottom
                : videoRect.bottom - subtitleController.bottomSubtitlePositionOffset * overlayScale(videoRect.width);
        const bottom = Math.max(baseline - this._lastHeight - GAP_PX, videoRect.top + element.offsetHeight + GAP_PX);
        element.style.left = `${videoRect.left + videoRect.width / 2}px`;
        element.style.top = `${bottom}px`;
    }

    private _ensureElement() {
        if (this._element) {
            return this._element;
        }

        const element = document.createElement('div');
        element.className = 'metheus-subtitle-controls';
        element.innerHTML = html;

        // El grupo puede vivir dentro del reproductor (pantalla completa): un clic no debe pausar el video ni
        // cerrar nada, y mousedown sin foco evita que la barra espaciadora despues "apriete" el boton.
        for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'click']) {
            element.addEventListener(type, (event) => {
                event.stopPropagation();

                if (type === 'mousedown') {
                    event.preventDefault();
                }

                if (type === 'click') {
                    const target = (event.target as Element).closest('button[data-action]') as HTMLElement | null;

                    if (target) {
                        this.run(target.dataset.action as SubtitleControlAction);
                    }
                }
            });
        }

        const handle = element.querySelector('.metheus-subtitle-controls-drag') as HTMLElement;
        handle.addEventListener('pointerdown', (event) => this._startDrag(event));
        handle.addEventListener('pointermove', (event) => this._moveDrag(event));
        handle.addEventListener('pointerup', () => this._endDrag());
        handle.addEventListener('pointercancel', () => this._endDrag());
        handle.addEventListener('lostpointercapture', () => this._endDrag());

        element.addEventListener('mouseenter', () => (this._hovering = true));
        element.addEventListener('mouseleave', () => {
            this._hovering = false;
            this._lastPointerOverVideo = Date.now();
        });
        this._element = element;
        this._renderLabels();
        return element;
    }

    private _renderLabels() {
        if (!this._element) {
            return;
        }

        for (const node of this._element.querySelectorAll<HTMLElement>('button[data-action]')) {
            const action = node.dataset.action as SubtitleControlAction;
            const label = i18n.t(`subtitleControls.${action}`);
            const keys = this._keyBindSet?.[shortcuts[action]]?.keys;
            node.setAttribute('aria-label', label);
            node.title = keys ? `${label} (${keys})` : label;
        }

        const handle = this._element.querySelector('.metheus-subtitle-controls-drag') as HTMLElement;
        const label = i18n.t('subtitleControls.move');
        const up = this._keyBindSet?.moveBottomSubtitlesUp?.keys;
        const down = this._keyBindSet?.moveBottomSubtitlesDown?.keys;
        handle.setAttribute('aria-label', label);
        handle.title = up && down ? `${label} (${up} / ${down})` : label;
    }
}
