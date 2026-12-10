import {
    MobileOverlayToVideoCommand,
    MobileOverlayModel,
    UpdateMobileOverlayModelMessage,
    VideoToExtensionCommand,
    PlayModeMessage,
} from '@metheus/common';
import Binding from '../services/binding';
import { CachingElementOverlay, OffsetAnchor } from '../services/element-overlay';
import { adjacentSubtitle } from '@metheus/common/key-binder';

export class MobileVideoOverlayController {
    private readonly _context: Binding;
    private _overlay: CachingElementOverlay;
    private _pauseListener?: () => void;
    private _playListener?: () => void;
    private _seekedListener?: () => void;
    private _fullscreenListener?: () => void;
    private _forceHiding: boolean = false;
    private _showing: boolean = false;
    private _uiInitialized: boolean = false;
    private _messageListener?: (
        message: any,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: any) => void
    ) => void;
    private _bound = false;

    private _hasEnabledSubtitleTrack(): boolean {
        const subtitles = this._context.subtitleController.subtitles;
        if (subtitles.length === 0) {
            return false;
        }

        const disabledTracks = this._context.subtitleController.disabledSubtitleTracks;
        return subtitles.some((subtitle) => subtitle.track === undefined || !disabledTracks[subtitle.track]);
    }

    constructor(context: Binding, offsetAnchor: OffsetAnchor) {
        this._context = context;
        this._overlay = MobileVideoOverlayController._elementOverlay(context.video, offsetAnchor);
    }

    private static _elementOverlay(video: HTMLMediaElement, offsetAnchor: OffsetAnchor) {
        const containerClassName =
            offsetAnchor === OffsetAnchor.top
                ? 'asbplayer-mobile-video-overlay-container-top'
                : 'asbplayer-mobile-video-overlay-container-bottom';
        return new CachingElementOverlay({
            targetElement: video,
            nonFullscreenContainerClassName: containerClassName,
            fullscreenContainerClassName: containerClassName,
            nonFullscreenContentClassName: 'asbplayer-mobile-video-overlay',
            fullscreenContentClassName: 'asbplayer-mobile-video-overlay',
            offsetAnchor,
            contentPositionOffset: offsetAnchor === OffsetAnchor.bottom ? 48 : 8,
            contentWidthPercentage: -1,
            horizontalAlign: 'right',
            onMouseOver: () => {},
            onMouseOut: () => {},
        });
    }

    set offsetAnchor(value: OffsetAnchor) {
        if (this._overlay.offsetAnchor === value) {
            return;
        }

        this._overlay.dispose();
        this._overlay = MobileVideoOverlayController._elementOverlay(this._context.video, value);

        if (this._showing) {
            this._doShow();
        }
    }

    set forceHide(forceHide: boolean) {
        if (!this._bound) {
            return;
        }

        if (forceHide) {
            if (this._showing) {
                this._doHide();
            }

            this._forceHiding = true;
        } else {
            if (this._forceHiding) {
                this._forceHiding = false;
                this._show();
            }
        }
    }

    bind() {
        if (this._bound) {
            return;
        }

        this._pauseListener = () => {
            this._show();
            this.updateModel();
        };
        this._playListener = () => {
            this.updateModel();
        };
        this._seekedListener = () => {
            this.updateModel();
        };

        this._context.video.addEventListener('pause', this._pauseListener);
        this._context.video.addEventListener('play', this._playListener);
        this._context.video.addEventListener('seeked', this._seekedListener);
        this._fullscreenListener = () => this._show();
        document.addEventListener('fullscreenchange', this._fullscreenListener);
        this._messageListener = (
            message: any,
            sender: Browser.runtime.MessageSender,
            sendResponse: (response?: any) => void
        ) => {
            if (message.sender !== 'asbplayer-mobile-overlay-to-video' || message.src !== this._context.video.src) {
                return;
            }

            if (message.message.command === 'request-mobile-overlay-model') {
                this._model().then(sendResponse);
                this._uiInitialized = true;
                return true;
            }

            if (message.message.command === 'playMode') {
                const command = message as MobileOverlayToVideoCommand<PlayModeMessage>;
                this._context.playMode = command.message.playMode;
            } else if (message.message.command === 'toggle-subtitles') {
                this._context.settings
                    .getSingle('streamingDisplaySubtitles')
                    .then(async (current) => {
                        const next = !current;
                        this._context.subtitleController.displaySubtitles = next;
                        this._context.subtitleController.forceHideSubtitles = !next;
                        if (!next) {
                            this._context.subtitleController.hide();
                            this.hide();
                        } else {
                            await browser.storage.local.set({ ln_global_pill_hidden: false });
                            this.show();
                            this._context.subtitleController.refresh();
                        }
                        return this._context.settings.set({ streamingDisplaySubtitles: next });
                    })
                    .then(() =>
                        browser.runtime.sendMessage({
                            sender: 'asbplayerv2',
                            message: { command: 'settings-updated' },
                        })
                    )
                    .then(() => this.updateModel())
                    .catch((e) => console.error('[MobileOverlay] toggle-subtitles failed', e));
            }
        };
        browser.runtime.onMessage.addListener(this._messageListener);

        this._bound = true;

        // Custom modification: Show immediately instead of waiting for pause (only if not hidden)
        browser.storage.local.get(['ln_global_pill_hidden']).then((stored) => {
            if (stored?.ln_global_pill_hidden !== true) {
                this._show();
            }
        });
    }

    async updateModel() {
        if (!this._bound || !this._uiInitialized) {
            return;
        }

        if (!this._hasEnabledSubtitleTrack()) {
            if (this._showing) {
                this._doHide();
            }
        } else if (!this._forceHiding) {
            this._show();
        }

        const model = await this._model();
        const command: VideoToExtensionCommand<UpdateMobileOverlayModelMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'update-mobile-overlay-model',
                model,
            },
            src: this._context.video.src,
        };
        browser.runtime.sendMessage(command);
    }

    private async _model() {
        const subtitles = this._context.subtitleController.subtitles;
        const hasEnabledTrack = this._hasEnabledSubtitleTrack();
        const subtitleDisplaying = hasEnabledTrack && this._context.subtitleController.currentSubtitle()[0] !== null;
        const timestamp = this._context.video.currentTime * 1000;
        const { language, clickToMineDefaultAction, themeType, streamingDisplaySubtitles } =
            await this._context.settings.get([
                'language',
                'clickToMineDefaultAction',
                'themeType',
                'streamingDisplaySubtitles',
            ]);
        const model: MobileOverlayModel = {
            offset: subtitles.length === 0 ? 0 : subtitles[0].start - subtitles[0].originalStart,
            playbackRate: this._context.video.playbackRate,
            emptySubtitleTrack: !hasEnabledTrack,
            recordingEnabled: this._context.recordMedia,
            recording: this._context.recordingMedia,
            previousSubtitleTimestamp: adjacentSubtitle(false, timestamp, subtitles)?.originalStart ?? undefined,
            nextSubtitleTimestamp: adjacentSubtitle(true, timestamp, subtitles)?.originalStart ?? undefined,
            currentTimestamp: timestamp,
            language,
            postMineAction: clickToMineDefaultAction,
            subtitleDisplaying,
            subtitlesAreVisible: streamingDisplaySubtitles,
            playMode: this._context.playMode,
            themeType,
            isPaused: this._context.video.paused,
        };
        return model;
    }

    show() {
        if (!this._bound) {
            return;
        }

        this._show();
    }

    disposeOverlay() {
        this._overlay.dispose();
        this._overlay = MobileVideoOverlayController._elementOverlay(this._context.video, this._overlay.offsetAnchor);
    }

    private _show() {
        if (!this._context.synced || this._forceHiding) {
            return;
        }

        if (!this._hasEnabledSubtitleTrack()) {
            if (this._showing) {
                this._doHide();
            }
            return;
        }

        this._doShow();
    }

    private _doShow() {
        this._showing = true;
    }

    hide() {
        if (!this._bound) {
            return;
        }

        this._hide();
    }

    unhideFromPopupAction() {
        if (!this._bound) {
            return;
        }

        this._show();
    }

    private _hide() {
        if (!this._context.synced || this._context.recordingMedia) {
            return;
        }

        this._doHide();
    }

    private _doHide() {
        this._overlay.hide();
        this._showing = false;
    }

    unbind() {
        if (this._pauseListener) {
            this._context.video.removeEventListener('pause', this._pauseListener);
            this._pauseListener = undefined;
        }

        if (this._playListener) {
            this._context.video.removeEventListener('play', this._playListener);
            this._playListener = undefined;
        }

        if (this._seekedListener) {
            this._context.video.removeEventListener('seeked', this._seekedListener);
            this._seekedListener = undefined;
        }

        if (this._fullscreenListener) {
            document.removeEventListener('fullscreenchange', this._fullscreenListener);
            this._fullscreenListener = undefined;
        }

        if (this._messageListener) {
            browser.runtime.onMessage.removeListener(this._messageListener);
            this._messageListener = undefined;
        }

        this._overlay.dispose();
        this._overlay = MobileVideoOverlayController._elementOverlay(this._context.video, this._overlay.offsetAnchor);
        this._showing = false;
        this._bound = false;
    }
}
