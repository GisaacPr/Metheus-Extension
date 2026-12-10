import ControlsController from '../controllers/controls-controller';

/** Our own layers on top of the video: they must not show up in the card's picture. */
const OVERLAY_SELECTORS = [
    '#ln-smart-hub-pill-iframe',
    '.asbplayer-subtitles-container-bottom',
    '.asbplayer-subtitles-container-top',
    '.asbplayer-bottom-subtitles',
    '.asbplayer-top-subtitles',
    '.metheus-subtitle-controls',
    // Netflix's own subtitles.
    '.player-timedtext',
    '[data-uia="subtitle-text"]',
];

export interface VideoCaptureCleanup {
    /** Hides the controls the site drew since (Netflix redraws some when playback resumes). */
    rehide: () => Promise<void>;
    restore: () => void;
}

/**
 * Hides what would end up in a screenshot of the video for a mined card, and returns the function that brings it
 * back: the dictionary popup, our subtitles, pill and subtitle buttons, and the site's player controls (Netflix
 * shows its bar and buttons while paused or after the mouse moves; the same `ControlsController` the mining
 * shortcuts use finds whatever covers the video).
 */
export async function hideForVideoCapture(
    video: HTMLMediaElement,
    controls: Pick<ControlsController, 'hide' | 'show'> = new ControlsController(video)
): Promise<VideoCaptureCleanup> {
    // If the caller (DictionaryPopupWrapper) already hid the host, restoring it is its job: here 'none' would be
    // read as the previous state and, if the ack arrived first, the host would stay hidden until a reload.
    const popupHostEl = document.getElementById('metheus-popup-host') as HTMLElement | null;
    const popupHost = popupHostEl?.style.display === 'none' ? null : popupHostEl;
    const popupPrev = popupHost
        ? {
              visibility: popupHost.style.visibility,
              pointerEvents: popupHost.style.pointerEvents,
              display: popupHost.style.display,
          }
        : undefined;

    const hidden = OVERLAY_SELECTORS.flatMap((selector) =>
        Array.from(document.querySelectorAll<HTMLElement>(selector))
    ).map((el) => ({
        el,
        visibility: el.style.visibility,
        opacity: el.style.opacity,
        pointerEvents: el.style.pointerEvents,
    }));

    if (popupHost) {
        popupHost.style.visibility = 'hidden';
        popupHost.style.pointerEvents = 'none';
        popupHost.style.display = 'none';
    }
    for (const item of hidden) {
        item.el.style.visibility = 'hidden';
        item.el.style.opacity = '0';
        item.el.style.pointerEvents = 'none';
    }

    // After our layers are gone, so that only the site's elements are found on top of the video.
    let controlsHidden = false;
    const hideControls = async () => {
        try {
            await controls.hide();
            controlsHidden = true;
        } catch {
            // A picture with the controls beats no card.
        }
    };
    await hideControls();

    const restore = () => {
        if (popupHost && popupPrev) {
            popupHost.style.visibility = popupPrev.visibility || '';
            popupHost.style.pointerEvents = popupPrev.pointerEvents || '';
            popupHost.style.display = popupPrev.display || '';
        }
        for (const item of hidden) {
            item.el.style.visibility = item.visibility;
            item.el.style.opacity = item.opacity;
            item.el.style.pointerEvents = item.pointerEvents;
        }
        if (controlsHidden) {
            controls.show();
        }
    };

    return { rehide: hideControls, restore };
}
