import {
    AutoPauseContext,
    CopyToClipboardMessage,
    OffsetFromVideoMessage,
    SubtitleModel,
    SubtitleHtml,
    VideoToExtensionCommand,
    IndexedSubtitleModel,
    RichSubtitleModel,
} from '@metheus/common';
import { sanitizeSubtitleHtml } from '@metheus/common/util/sanitize-subtitle-html';
import { escapeHtml } from '../services/html-escape';
import {
    SettingsProvider,
    SubtitleAlignment,
    SubtitleSettings,
    TextSubtitleSettings,
    allTextSubtitleSettings,
} from '@metheus/common/settings';
import { SubtitleSlice } from '@metheus/common/subtitle-collection';
import { SubtitleCollection } from '@metheus/common/subtitle-collection';
import { arrayEquals, computeStyleString, surroundingSubtitles } from '@metheus/common/util';
import i18n from 'i18next';

import {
    CachingElementOverlay,
    ElementOverlay,
    ElementOverlayParams,
    KeyedHtml,
    OffsetAnchor,
} from '../services/element-overlay';
import { getMetheusDictionaryService } from '../services/metheus-dictionary';
import { subtitleTrackElements } from './subtitle-track-elements';
import { translateWithExtensionProviders } from '../services/browser-translation';
import { joinPlatformLines } from '../services/subtitle-line-join';
import { setNativeCaptionsHidden } from '../services/native-captions';

const BOUNDING_BOX_PADDING = 25;

const _intersects = (clientX: number, clientY: number, element: HTMLElement): boolean => {
    const rect = element.getBoundingClientRect();
    return (
        clientX >= rect.x - BOUNDING_BOX_PADDING &&
        clientX <= rect.x + rect.width + BOUNDING_BOX_PADDING &&
        clientY >= rect.y - BOUNDING_BOX_PADDING &&
        clientY <= rect.y + rect.height + BOUNDING_BOX_PADDING
    );
};

// Only track 0 is drawn on the video (and in the side panel); the others (e.g. the native-language track the
// auto-sync loads) stay hidden. Playback follows what is drawn: auto-pause, repeat, condensed and fast-forward
// playback, the current line and seeking to the previous/next line.
const isDisplayedTrack = (s: SubtitleModel) => s.track === 0 || s.track === undefined;
// Line translations are asked this far ahead of the line, and a line not asked ahead waits this long for its own.
const TRANSLATION_LOOKAHEAD_MS = 10000;
const TRANSLATION_WAIT_MS = 700;

export default class SubtitleController {
    private readonly video: HTMLMediaElement;
    private readonly settings: SettingsProvider;

    private showingSubtitles?: IndexedSubtitleModel[];
    private lastLoadedMessageTimestamp: number;
    private lastOffsetChangeTimestamp: number;
    private showingOffset?: number;
    private subtitlesInterval?: NodeJS.Timeout;
    private showingLoadedMessage: boolean;
    private subtitleSettings?: SubtitleSettings;
    private subtitleStyles?: string[];
    private subtitleClasses?: string[];
    private notificationElementOverlayHideTimeout?: NodeJS.Timeout;
    subtitleCollection: SubtitleCollection<RichSubtitleModel>;

    get videoElement(): HTMLMediaElement {
        return this.video;
    }

    private bottomSubtitlesElementOverlay: ElementOverlay;
    private topSubtitlesElementOverlay: ElementOverlay;
    private notificationElementOverlay: ElementOverlay;
    private shouldRenderBottomOverlay: boolean;
    private shouldRenderTopOverlay: boolean;
    private subtitleTrackAlignments: { [key: number]: SubtitleAlignment | undefined };
    private unblurredSubtitleTracks: { [key: number]: boolean | undefined };
    disabledSubtitleTracks: { [key: number]: boolean | undefined };
    subtitleFileNames?: string[];
    _forceHideSubtitles: boolean;
    _displaySubtitles: boolean;
    surroundingSubtitlesCountRadius: number;
    surroundingSubtitlesTimeRadius: number;
    autoCopyCurrentSubtitle: boolean;
    convertNetflixRuby: boolean;
    subtitleHtml: SubtitleHtml;
    refreshCurrentSubtitle: boolean;
    _preCacheDom;
    private _subtitles: RichSubtitleModel[] = [];
    private _displayedSubtitles: RichSubtitleModel[] = [];
    private secondarySubtitleVisible: boolean = true;

    /**
     * Dual subtitles: every line of track 0 is translated in the user's browser and drawn under it, so both lines
     * always say the same thing (a platform's own translated track is not aligned line by line).
     * `source` is the language the user is learning, `target` their own. Undefined = off.
     */
    private _lineTranslation?: { source: string; target: string };
    // Bumped whenever the translations on hand stop being valid (another video, another language pair): a request
    // still on its way from before must not land in the new map.
    private lineTranslationGeneration = 0;

    /** CSS selector of the site's own captions, hidden while these subtitles are drawn (`nativeSubtitlesSelector`). */
    nativeSubtitlesSelector?: string;
    // Per video: line text -> translation (null while pending, or when it could not be translated).
    private lineTranslations = new Map<string, string | null>();
    private pendingLineTranslations = new Map<string, Promise<void>>();

    readonly autoPauseContext: AutoPauseContext = new AutoPauseContext();

    onNextToShow?: (subtitle: SubtitleModel) => void;
    onSlice?: (subtitle: SubtitleSlice<IndexedSubtitleModel>) => void;
    onOffsetChange?: () => void;
    onMouseOver?: (event: MouseEvent) => void;
    onMouseOut?: (event: MouseEvent) => void;

    constructor(video: HTMLMediaElement, settings: SettingsProvider) {
        this.video = video;
        this.settings = settings;
        this._preCacheDom = false;
        this.showingSubtitles = [];
        this.shouldRenderBottomOverlay = true;
        this.shouldRenderTopOverlay = false;
        this.unblurredSubtitleTracks = {};
        this.disabledSubtitleTracks = {};
        this.subtitleTrackAlignments = { 0: 'bottom' };
        this._forceHideSubtitles = false;
        this._displaySubtitles = true;
        this.lastLoadedMessageTimestamp = 0;
        this.lastOffsetChangeTimestamp = 0;
        this.showingOffset = undefined;
        this.surroundingSubtitlesCountRadius = 1;
        this.surroundingSubtitlesTimeRadius = 5000;
        this.showingLoadedMessage = false;
        this.autoCopyCurrentSubtitle = false;
        this.convertNetflixRuby = false;
        this.subtitleHtml = SubtitleHtml.remove;
        this.refreshCurrentSubtitle = false;
        const { subtitlesElementOverlay, topSubtitlesElementOverlay, notificationElementOverlay } = this._overlays();
        this.bottomSubtitlesElementOverlay = subtitlesElementOverlay;
        this.topSubtitlesElementOverlay = topSubtitlesElementOverlay;
        this.notificationElementOverlay = notificationElementOverlay;
        this.subtitleCollection = new SubtitleCollection({ showingCheckRadiusMs: 150, returnNextToShow: true });
    }

    private resizeObserver?: ResizeObserver;
    // Building a line's HTML is async (dictionary lookups), so a render can land late. Only the latest render of
    // each overlay may draw, and none after unbind(): drawing then creates the overlay again, with its timers and
    // its fullscreen listener, and nobody is left to remove it.
    private renderGenerations = { top: 0, bottom: 0 };
    private unbindCount = 0;

    htmlProcessor?: (text: string, track?: number) => Promise<string>;

    get subtitles() {
        return this._subtitles;
    }

    get lineTranslation(): { source: string; target: string } | undefined {
        return this._lineTranslation;
    }

    /** The pair the lines are translated with. A new pair (the user changed a language) drops the translations shown. */
    set lineTranslation(config: { source: string; target: string } | undefined) {
        const previous = this._lineTranslation;
        this._lineTranslation = config;
        if (previous?.source === config?.source && previous?.target === config?.target) return;
        this._resetLineTranslations();
        if (previous) this.refreshCurrentSubtitle = true;
    }

    private _resetLineTranslations() {
        this.lineTranslations.clear();
        this.pendingLineTranslations.clear();
        this.lineTranslationGeneration++;
    }

    /** The subtitles of the tracks drawn on the video, in order. */
    get displayedSubtitles(): IndexedSubtitleModel[] {
        return this._displayedSubtitles;
    }

    set subtitles(subtitles) {
        this._subtitles = subtitles;
        this._displayedSubtitles = subtitles.filter(isDisplayedTrack);
        // A hidden line ending mid-sentence used to auto-pause (or loop, in repeat) the line being shown.
        this.subtitleCollection.setSubtitles(this._displayedSubtitles);
        this._syncNativeCaptions();
        this.autoPauseContext.clear();
        this._resetLineTranslations();

        // Language Reactor architecture pattern: asynchronously prewarm video subtitle words in memory
        if (subtitles && subtitles.length > 0) {
            try {
                const words: string[] = [];
                for (let i = 0; i < Math.min(subtitles.length, 250); i++) {
                    const text = subtitles[i].text;
                    if (text) {
                        const parts = text.split(/\s+/);
                        for (const p of parts) {
                            if (p.length > 1) words.push(p);
                        }
                    }
                }
                const dict = getMetheusDictionaryService(this.settings);
                void dict.prewarmVideoWords(words);
            } catch {
                // Non-fatal prewarm
            }
        }
    }

    reset() {
        this.subtitles = [];
        this.subtitleFileNames = undefined;
        this.cacheHtml();
        // this.subtitleCollection.reset(); // SubtitleCollection might not have reset(), setSubtitles([]) is enough
    }

    async cacheHtml() {
        if (this.shouldRenderBottomOverlay && this.bottomSubtitlesElementOverlay instanceof CachingElementOverlay) {
            this.bottomSubtitlesElementOverlay.uncacheHtml();
        }
        if (this.shouldRenderTopOverlay && this.topSubtitlesElementOverlay instanceof CachingElementOverlay) {
            this.topSubtitlesElementOverlay.uncacheHtml();
        }
    }

    /** Las lineas que se dibujan (pista 0): anterior/siguiente/repetir saltan solo entre estas. */
    get primarySubtitles() {
        return this.subtitles.filter((s) => s.track === 0 || s.track === undefined);
    }

    /** Contenedor del subtitulo de abajo que se ve ahora (normal o pantalla completa), si ya se dibujo. */
    get bottomSubtitlesContainer(): HTMLElement | undefined {
        return this.bottomSubtitlesElementOverlay.containerElement;
    }

    get bottomSubtitlePositionOffset(): number {
        return this.bottomSubtitlesElementOverlay.contentPositionOffset;
    }

    set bottomSubtitlePositionOffset(value: number) {
        this.bottomSubtitlesElementOverlay.contentPositionOffset = value;
    }

    get topSubtitlePositionOffset(): number {
        return this.topSubtitlesElementOverlay.contentPositionOffset;
    }

    set topSubtitlePositionOffset(value: number) {
        this.topSubtitlesElementOverlay.contentPositionOffset = value;
    }

    set subtitlesWidth(value: number) {
        this.bottomSubtitlesElementOverlay.contentWidthPercentage = value;
        this.topSubtitlesElementOverlay.contentWidthPercentage = value;
    }

    setSubtitleSettings(newSubtitleSettings: SubtitleSettings) {
        const styles = this._computeStyles(newSubtitleSettings);
        const classes = this._computeClasses(newSubtitleSettings);
        const secondaryVisibilityChanged =
            this.subtitleSettings?.showSecondarySubtitles !== newSubtitleSettings.showSecondarySubtitles;
        const secondaryBlurChanged =
            this.subtitleSettings?.secondarySubtitleBlur !== newSubtitleSettings.secondarySubtitleBlur;

        if (
            this.subtitleStyles === undefined ||
            !arrayEquals(styles, this.subtitleStyles, (a, b) => a === b) ||
            this.subtitleClasses === undefined ||
            !arrayEquals(classes, this.subtitleClasses, (a, b) => a === b) ||
            secondaryVisibilityChanged ||
            secondaryBlurChanged
        ) {
            this.subtitleStyles = styles;
            this.subtitleClasses = classes;
            this.cacheHtml();
            this.refreshCurrentSubtitle = true;
            this.refresh();
        }

        const newAlignments = allTextSubtitleSettings(newSubtitleSettings).map((s) => s.subtitleAlignment);
        if (!arrayEquals(newAlignments, Object.values(this.subtitleTrackAlignments), (a, b) => a === b)) {
            this.subtitleTrackAlignments = newAlignments;
            this.shouldRenderBottomOverlay = Object.values(this.subtitleTrackAlignments).includes(
                'bottom' as SubtitleAlignment
            );
            this.shouldRenderTopOverlay = Object.values(this.subtitleTrackAlignments).includes(
                'top' as SubtitleAlignment
            );
            const { subtitleOverlayParams, topSubtitleOverlayParams, notificationOverlayParams } =
                this._elementOverlayParams();
            this._applyElementOverlayParams(this.bottomSubtitlesElementOverlay, subtitleOverlayParams);
            this._applyElementOverlayParams(this.topSubtitlesElementOverlay, topSubtitleOverlayParams);
            this._applyElementOverlayParams(this.notificationElementOverlay, notificationOverlayParams);
            this.bottomSubtitlesElementOverlay.hide();
            this.topSubtitlesElementOverlay.hide();
            this.notificationElementOverlay.hide();
        }

        this.unblurredSubtitleTracks = {};

        this.subtitleSettings = newSubtitleSettings;
    }

    private _computeStyles(settings: SubtitleSettings) {
        return allTextSubtitleSettings(settings).map((s) => computeStyleString(s));
    }

    private _computeClasses(settings: SubtitleSettings) {
        const classes = allTextSubtitleSettings(settings).map((s) => this._computeClassesForTrack(s));
        if (classes.length > 1) {
            classes[1] = settings.secondarySubtitleBlur ? 'asbplayer-subtitles-blurred' : '';
        } else {
            classes.push(settings.secondarySubtitleBlur ? 'asbplayer-subtitles-blurred' : '');
        }
        return classes;
    }

    private _computeClassesForTrack(settings: TextSubtitleSettings) {
        return settings.subtitleBlur ? 'asbplayer-subtitles-blurred' : '';
    }

    private _getSubtitleTrackAlignment(trackIndex: number) {
        return this.subtitleTrackAlignments[trackIndex] || this.subtitleTrackAlignments[0];
    }

    private _applyElementOverlayParams(overlay: ElementOverlay, params: ElementOverlayParams) {
        overlay.offsetAnchor = params.offsetAnchor;
        overlay.fullscreenContainerClassName = params.fullscreenContainerClassName;
        overlay.fullscreenContentClassName = params.fullscreenContentClassName;
        overlay.nonFullscreenContainerClassName = params.nonFullscreenContainerClassName;
        overlay.nonFullscreenContentClassName = params.nonFullscreenContentClassName;
    }

    hide() {
        ++this.renderGenerations.bottom;
        ++this.renderGenerations.top;
        this.bottomSubtitlesElementOverlay.hide();
        this.topSubtitlesElementOverlay.hide();
    }

    set displaySubtitles(displaySubtitles: boolean) {
        this._displaySubtitles = displaySubtitles;
        this.showingSubtitles = undefined;
        this._syncNativeCaptions();
        if (!displaySubtitles) {
            this.hide();
        }
    }

    set forceHideSubtitles(forceHideSubtitles: boolean) {
        this._forceHideSubtitles = forceHideSubtitles;
        this.showingSubtitles = undefined;
        this._syncNativeCaptions();
        if (forceHideSubtitles) {
            this.hide();
        }
    }

    private _bound = false;

    /** The site's captions stay hidden only while this controller is bound and drawing subtitles. */
    private _syncNativeCaptions() {
        const drawing =
            this._bound && this._displayedSubtitles.length > 0 && this._displaySubtitles && !this._forceHideSubtitles;
        setNativeCaptionsHidden(this, this.nativeSubtitlesSelector, drawing);
    }

    private _overlays() {
        const { subtitleOverlayParams, topSubtitleOverlayParams, notificationOverlayParams } =
            this._elementOverlayParams();

        return {
            subtitlesElementOverlay: new CachingElementOverlay(subtitleOverlayParams),
            topSubtitlesElementOverlay: new CachingElementOverlay(topSubtitleOverlayParams),
            notificationElementOverlay: new CachingElementOverlay(notificationOverlayParams),
        };
    }

    private _elementOverlayParams() {
        const subtitleOverlayParams: ElementOverlayParams = {
            targetElement: this.video,
            nonFullscreenContainerClassName: 'asbplayer-subtitles-container-bottom',
            nonFullscreenContentClassName: 'asbplayer-subtitles',
            fullscreenContainerClassName: 'asbplayer-subtitles-container-bottom',
            fullscreenContentClassName: 'asbplayer-fullscreen-subtitles',
            offsetAnchor: OffsetAnchor.bottom,
            contentWidthPercentage: -1,
            onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
            onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
        };
        const topSubtitleOverlayParams: ElementOverlayParams = {
            targetElement: this.video,
            nonFullscreenContainerClassName: 'asbplayer-subtitles-container-top',
            nonFullscreenContentClassName: 'asbplayer-subtitles',
            fullscreenContainerClassName: 'asbplayer-subtitles-container-top',
            fullscreenContentClassName: 'asbplayer-fullscreen-subtitles',
            offsetAnchor: OffsetAnchor.top,
            contentWidthPercentage: -1,
            onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
            onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
        };
        const notificationOverlayParams: ElementOverlayParams =
            this._getSubtitleTrackAlignment(0) === 'bottom'
                ? {
                      targetElement: this.video,
                      nonFullscreenContainerClassName: 'asbplayer-notification-container-top',
                      nonFullscreenContentClassName: 'asbplayer-notification',
                      fullscreenContainerClassName: 'asbplayer-notification-container-top',
                      fullscreenContentClassName: 'asbplayer-notification',
                      offsetAnchor: OffsetAnchor.top,
                      contentWidthPercentage: -1,
                      onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
                      onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
                  }
                : {
                      targetElement: this.video,
                      nonFullscreenContainerClassName: 'asbplayer-notification-container-bottom',
                      nonFullscreenContentClassName: 'asbplayer-notification',
                      fullscreenContainerClassName: 'asbplayer-notification-container-bottom',
                      fullscreenContentClassName: 'asbplayer-notification',
                      offsetAnchor: OffsetAnchor.bottom,
                      contentWidthPercentage: -1,
                      onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
                      onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
                  };

        return { subtitleOverlayParams, topSubtitleOverlayParams, notificationOverlayParams };
    }

    /*
    private _subtitleColorsUpdated(updatedSubtitles: RichSubtitleModel[]): void {
        for (const updatedSubtitle of updatedSubtitles) {
            if (this._getSubtitleTrackAlignment(updatedSubtitle.track) === 'bottom') {
                if (
                    this.shouldRenderBottomOverlay &&
                    this.bottomSubtitlesElementOverlay instanceof CachingElementOverlay
                ) {
                    this.bottomSubtitlesElementOverlay.uncacheHtmlKey(String(updatedSubtitle.index));
                }
            } else {
                if (this.shouldRenderTopOverlay && this.topSubtitlesElementOverlay instanceof CachingElementOverlay) {
                    this.topSubtitlesElementOverlay.uncacheHtmlKey(String(updatedSubtitle.index));
                }
            }
            if (this.showingSubtitles?.some((s) => s.index === updatedSubtitle.index)) {
                this.refreshCurrentSubtitle = true;
            }
        }
        const command: VideoToExtensionCommand<SubtitlesUpdatedFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'subtitlesUpdated',
                updatedSubtitles,
            },
            src: this.video.src,
        };
        browser.runtime.sendMessage(command);
    }
    */

    uncacheHtml() {
        if (this.bottomSubtitlesElementOverlay instanceof CachingElementOverlay) {
            this.bottomSubtitlesElementOverlay.uncacheHtml();
        }
        if (this.topSubtitlesElementOverlay instanceof CachingElementOverlay) {
            this.topSubtitlesElementOverlay.uncacheHtml();
        }
    }

    bind() {
        this.resizeObserver = new ResizeObserver(() => {
            this.refreshCurrentSubtitle = true;
        });
        this.resizeObserver.observe(this.video);
        this._bound = true;
        this._syncNativeCaptions();

        document.addEventListener('click', this.handleDocumentClick);
        document.addEventListener('mouseover', this.handleDocumentMouseOver);

        // this.subtitleColoring.bind();

        this.subtitlesInterval = setInterval(async () => {
            if (this.lastLoadedMessageTimestamp > 0 && Date.now() - this.lastLoadedMessageTimestamp < 1000) {
                return;
            }

            if (this.showingLoadedMessage) {
                this._setSubtitlesHtml(this.bottomSubtitlesElementOverlay, [{ html: () => '' }]);
                this._setSubtitlesHtml(this.topSubtitlesElementOverlay, [{ html: () => '' }]);
                this.showingLoadedMessage = false;
            }

            if (this.subtitles.length === 0) {
                return;
            }

            const showOffset = this.lastOffsetChangeTimestamp > 0 && Date.now() - this.lastOffsetChangeTimestamp < 1000;
            const offset = showOffset ? this._computeOffset() : 0;
            const slice = this.subtitleCollection.subtitlesAt(this.video.currentTime * 1000);
            const showingSubtitles = this._findShowingSubtitles(slice);

            // Single Subtitle Focus: Render primary Track 0 (Interactive Target Language)
            // Secondary track (Track 1) is not rendered on screen to prevent mismatched text confusion.
            const primarySubtitles = showingSubtitles.filter(isDisplayedTrack);
            showingSubtitles.splice(0, showingSubtitles.length, ...primarySubtitles);

            this.onSlice?.(slice);

            if (slice.willStopShowing && this._trackEnabled(slice.willStopShowing)) {
                this.autoPauseContext.willStopShowing(slice.willStopShowing);
            }

            if (slice.startedShowing && this._trackEnabled(slice.startedShowing)) {
                this.autoPauseContext.startedShowing(slice.startedShowing);
            }

            if (slice.nextToShow && slice.nextToShow.length > 0) {
                this.onNextToShow?.(slice.nextToShow[0]);
            }
            this._prefetchTranslations(this.video.currentTime * 1000);

            const subtitlesAreNew =
                this.showingSubtitles === undefined ||
                !arrayEquals(showingSubtitles, this.showingSubtitles, (a, b) => a.index === b.index);

            if (subtitlesAreNew) {
                this.showingSubtitles = showingSubtitles;
                this._autoCopyToClipboard(showingSubtitles);
            }

            const shouldRenderOffset =
                (showOffset && offset !== this.showingOffset) || (!showOffset && this.showingOffset !== undefined);

            if ((!showOffset && !this._displaySubtitles) || this._forceHideSubtitles) {
                this.hide();
            } else if (subtitlesAreNew || shouldRenderOffset || this.refreshCurrentSubtitle) {
                if (this.refreshCurrentSubtitle) {
                    this.refreshCurrentSubtitle = false;
                    if (this.bottomSubtitlesElementOverlay instanceof CachingElementOverlay) {
                        this.bottomSubtitlesElementOverlay.uncacheHtml();
                    }
                    if (this.topSubtitlesElementOverlay instanceof CachingElementOverlay) {
                        this.topSubtitlesElementOverlay.uncacheHtml();
                    }
                }
                this._resetUnblurState();
                const renders: Promise<boolean>[] = [];
                if (this.shouldRenderBottomOverlay) {
                    const showingSubtitlesBottom = showingSubtitles.filter(
                        (s) => this._getSubtitleTrackAlignment(s.track) === 'bottom'
                    );
                    renders.push(this._renderSubtitles(showingSubtitlesBottom, OffsetAnchor.bottom));
                }
                if (this.shouldRenderTopOverlay) {
                    const showingSubtitlesTop = showingSubtitles.filter(
                        (s) => this._getSubtitleTrackAlignment(s.track) === 'top'
                    );
                    renders.push(this._renderSubtitles(showingSubtitlesTop, OffsetAnchor.top));
                }

                if (showOffset) {
                    this.showingOffset = offset;
                    const offsetHtml = await this._buildTextHtml(
                        this._formatOffset(offset),
                        undefined,
                        undefined,
                        true
                    );
                    // The renders replace the overlay contents: appending before they land wiped the indicator.
                    // A render that did not land was replaced by a newer one, which brings its own indicator.
                    if ((await Promise.all(renders)).every((landed) => landed)) {
                        this._appendSubtitlesHtml(offsetHtml);
                    }
                } else {
                    this.showingOffset = undefined;
                }
            }
        }, 100);
    }

    /** Resolves to whether it drew: false when a newer render, hide() or unbind() came first. */
    private async _renderSubtitles(subtitles: IndexedSubtitleModel[], offset: OffsetAnchor) {
        const anchor = offset == OffsetAnchor.top ? 'top' : 'bottom';
        const generation = ++this.renderGenerations[anchor];
        const htmls = await this._buildSubtitlesHtml(subtitles);

        if (generation !== this.renderGenerations[anchor]) {
            return false;
        }

        this._setSubtitlesHtml(
            anchor === 'top' ? this.topSubtitlesElementOverlay : this.bottomSubtitlesElementOverlay,
            htmls
        );
        return true;
    }

    private _resetUnblurState() {
        if (Object.keys(this.unblurredSubtitleTracks).length === 0) {
            return;
        }

        for (const element of this._displayingTrackElements()) {
            const track = Number(element.dataset.track);

            if (this.unblurredSubtitleTracks[track] === true) {
                element.classList.add('asbplayer-subtitles-blurred');
            }
        }

        this.unblurredSubtitleTracks = {};
    }

    private _autoCopyToClipboard(subtitles: SubtitleModel[]) {
        if (this.autoCopyCurrentSubtitle && subtitles.length > 0 && document.hasFocus()) {
            const text = subtitles
                .map((s) => s.text)
                .filter((text) => text !== '')
                .join('\n');

            if (text !== '') {
                const command: VideoToExtensionCommand<CopyToClipboardMessage> = {
                    sender: 'asbplayer-video',
                    message: {
                        command: 'copy-to-clipboard',
                        dataUrl: `data:,${encodeURIComponent(text)}`,
                    },
                    src: this.video.src,
                };

                browser.runtime.sendMessage(command);
            }
        }
    }

    private _findShowingSubtitles(slice: SubtitleSlice<IndexedSubtitleModel>): IndexedSubtitleModel[] {
        return slice.showing.filter((s) => this._trackEnabled(s)).sort((s1, s2) => s1.track - s2.track);
    }

    private _trackEnabled(subtitle: SubtitleModel) {
        return subtitle.track === undefined || !this.disabledSubtitleTracks[subtitle.track];
    }

    private async _buildSubtitlesHtml(subtitles: IndexedSubtitleModel[]) {
        const promises = subtitles.map(async (subtitle) => {
            if (subtitle.textImage) {
                const className = this.subtitleClasses?.[subtitle.track] ?? '';
                const imageScale =
                    ((this.subtitleSettings?.imageBasedSubtitleScaleFactor ?? 1) *
                        this.video.getBoundingClientRect().width) /
                    subtitle.textImage.screen.width;
                const width = imageScale * subtitle.textImage.image.width;

                const htmlString = `
                    <div data-track="${Number(subtitle.track ?? 0)}" style="max-width:${Number(width)}px;margin:auto;" class="${escapeHtml(String(className))}">
                        <img
                            style="width:100%;"
                            alt="subtitle"
                            src="${escapeHtml(subtitle.textImage.dataUrl)}"
                        />
                    </div>
                `;
                return {
                    html: () => htmlString,
                    key: String(subtitle.index),
                };
            } else {
                // Platform lines joined, except a new speaker's (see joinPlatformLines).
                const text = subtitle.richText ? subtitle.text : joinPlatformLines(subtitle.text);
                let htmlString = await this._buildTextHtml(text, subtitle.track, subtitle.richText);
                let translated = !subtitle.track ? this._translatedLine(subtitle.text) : undefined;
                if (translated === null) {
                    // Not asked ahead (a seek, say): the line waits a moment so it mounts with its translation.
                    await this._awaitTranslation(subtitle.text);
                    translated = this._translatedLine(subtitle.text);
                }
                if (translated) {
                    htmlString += await this._buildTextHtml(translated, 1, undefined, true);
                } else if (translated === null) {
                    // Still on its way: an invisible line holds its place, so the line above does not show up
                    // low and then jump up when the translation lands.
                    htmlString += `<div style="visibility:hidden">${await this._buildTextHtml(' ', 1, undefined, true)}</div>`;
                }
                return {
                    html: () => htmlString,
                    key: String(subtitle.index),
                };
            }
        });

        const result = await Promise.all(promises);

        // Inject toggle button independently if secondary track exists (Track 1) and video is paused
        const hasSecondaryTrack = subtitles.some((s) => s.track === 1);
        const secondaryEnabled = this.subtitleSettings?.showSecondarySubtitles ?? true;
        if (hasSecondaryTrack && secondaryEnabled && this.video.paused) {
            const toggleButtonHtml = `<div class="asbplayer-toggle-container"><span class="asbplayer-secondary-track-toggle" role="button" title="Toggle secondary subtitle">${this.secondarySubtitleVisible ? '▼' : '▲'}</span></div>`;
            result.unshift({
                html: () => toggleButtonHtml,
                key: 'secondary-toggle-btn',
            });
        }

        return result;
    }

    /**
     * Translation of a line of track 0 if it is ready; `null` while it is on its way (asks for it and redraws when
     * it arrives); `undefined` when there is none (off, empty line, or the translation failed).
     */
    /** Traducción ya en pantalla de una línea (sin pedir una nueva): la usan las tarjetas minadas por atajo. */
    knownLineTranslation(text: string): string | undefined {
        const known = this.lineTranslations.get((text || '').replace(/\s+/g, ' ').trim());
        return known || undefined;
    }

    private _translatedLine(text: string): string | null | undefined {
        const config = this.lineTranslation;
        const line = (text || '').replace(/\s+/g, ' ').trim();
        if (!config || !line || !(this.subtitleSettings?.showSecondarySubtitles ?? true)) {
            return undefined;
        }

        const known = this.lineTranslations.get(line);
        if (known !== undefined) {
            // '' = no translation for this line.
            return known === '' ? undefined : known;
        }

        this.lineTranslations.set(line, null);
        const generation = this.lineTranslationGeneration;
        const settle = (translated: string) => {
            if (this.pendingLineTranslations.get(line) === pending) this.pendingLineTranslations.delete(line);
            // Another video or another language pair meanwhile: this answer is not for the lines on hand.
            if (generation !== this.lineTranslationGeneration || this.lineTranslations.get(line) !== null) return;
            this.lineTranslations.set(line, translated);
            this.refreshCurrentSubtitle = true;
        };
        const pending: Promise<void> = translateWithExtensionProviders(line, config.target, config.source)
            .then(({ translated }) => settle(translated || ''))
            .catch(() => settle(''));
        this.pendingLineTranslations.set(line, pending);
        return null;
    }

    /**
     * Asks now for the translations of the lines in the next seconds. Lines that follow each other with no gap
     * have no `nextToShow`, so asking only for that one left the translation landing after its line.
     */
    private _prefetchTranslations(now: number) {
        if (!this.lineTranslation) return;
        for (const s of this._displayedSubtitles) {
            if (s.start > now + TRANSLATION_LOOKAHEAD_MS) break;
            if (s.end > now && !s.textImage) this._translatedLine(s.text);
        }
    }

    private async _awaitTranslation(text: string) {
        const pending = this.pendingLineTranslations.get((text || '').replace(/\s+/g, ' ').trim());
        if (!pending) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            pending,
            new Promise<void>((resolve) => (timer = setTimeout(resolve, TRANSLATION_WAIT_MS))),
        ]);
        clearTimeout(timer);
    }

    private async _buildTextHtml(text: string, track?: number, richText?: string, forcePlain = false) {
        let processedText: string;

        if (richText) {
            processedText = sanitizeSubtitleHtml(richText);
        } else {
            // forcePlain: our own UI text (notifications, offset, file names), never subtitle words to colorize.
            const processed =
                !forcePlain && this.htmlProcessor && (track === 0 || track === undefined)
                    ? await this.htmlProcessor(text, track)
                    : text;

            if (processed === text && (forcePlain || this.subtitleHtml === SubtitleHtml.remove)) {
                // Plain text that nobody turned into markup: escape it, so decoded entities such as
                // "&lt;img ...&gt;" (already "<img ...>" here) can never become live elements.
                processedText = escapeHtml(text).replace(/\n/g, '<br>');
            } else {
                // Colorizer output (already escaped) or user-allowed markup: keep only the allowlist.
                processedText = sanitizeSubtitleHtml(processed);
            }
        }

        const isSecondaryTrack = track === 1;
        const secondaryEnabled = this.subtitleSettings?.showSecondarySubtitles ?? true;

        if (isSecondaryTrack && (!secondaryEnabled || !this.secondarySubtitleVisible)) {
            return '';
        }
        const className = `${this._subtitleClasses(track)} ${isSecondaryTrack ? 'asbplayer-secondary-track' : ''}`;
        const style = this._subtitleStyles(track);

        const contentVal = isSecondaryTrack && !this.secondarySubtitleVisible ? '' : processedText;
        const contentStyle = isSecondaryTrack ? 'font-weight: normal !important;' : '';

        const wrapperDisplay = isSecondaryTrack ? 'display:block;' : 'display:inline-block;';
        // dir="auto": la linea toma la direccion de su propio texto, no la de la pagina. Sin esto una linea en arabe
        // o hebreo dentro de un reproductor LTR mostraba el "!" o el "..." del lado equivocado (y al reves en una
        // pagina RTL con subtitulos en ingles).
        return `<div style="${wrapperDisplay} position:relative;"><span dir="auto" data-track="${Number(track ?? 0)}" class="${escapeHtml(className)}" style="${escapeHtml(`${style};${contentStyle}`)}">${contentVal}</span></div>`;
    }

    private handleDocumentClick = (e: MouseEvent) => {
        const target = e.target as HTMLElement;
        if (target && target.classList.contains('asbplayer-secondary-track-toggle')) {
            e.preventDefault();
            e.stopPropagation();
            this.toggleSecondarySubtitle();
        }
    };

    private handleDocumentMouseOver = (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        const blurredEl = target.closest('.asbplayer-subtitles-blurred') as HTMLElement | null;
        if (blurredEl) {
            const trackAttr =
                blurredEl.getAttribute('data-track') ?? blurredEl.closest('[data-track]')?.getAttribute('data-track');
            if (trackAttr !== null && trackAttr !== undefined) {
                const track = Number(trackAttr);
                this.unblur(track);
            }
        }
    };

    toggleSecondarySubtitle() {
        this.secondarySubtitleVisible = !this.secondarySubtitleVisible;
        this.refreshCurrentSubtitle = true;
    }

    unbind() {
        ++this.unbindCount;
        this._bound = false;
        this._syncNativeCaptions();
        ++this.renderGenerations.bottom;
        ++this.renderGenerations.top;

        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = undefined;
        }

        document.removeEventListener('click', this.handleDocumentClick);
        document.removeEventListener('mouseover', this.handleDocumentMouseOver);

        // this.subtitleColoring.unbind();

        if (this.subtitlesInterval) {
            clearInterval(this.subtitlesInterval);
            this.subtitlesInterval = undefined;
        }

        if (this.notificationElementOverlayHideTimeout) {
            clearTimeout(this.notificationElementOverlayHideTimeout);
            this.notificationElementOverlayHideTimeout = undefined;
        }

        this.bottomSubtitlesElementOverlay.dispose();
        this.topSubtitlesElementOverlay.dispose();
        this.notificationElementOverlay.dispose();
        this.onNextToShow = undefined;
        this.onSlice = undefined;
        this.onOffsetChange = undefined;
        this.onMouseOver = undefined;
    }

    refresh() {
        if (this.shouldRenderBottomOverlay) this.bottomSubtitlesElementOverlay.refresh();
        if (this.shouldRenderTopOverlay) this.topSubtitlesElementOverlay.refresh();
        this.notificationElementOverlay.refresh();
    }

    currentSubtitle(): [IndexedSubtitleModel | null, SubtitleModel[] | null] {
        const now = 1000 * this.video.currentTime;
        let subtitle = null;
        let index = null;

        for (let i = 0; i < this.subtitles.length; ++i) {
            const s = this.subtitles[i];

            if (
                now >= s.start &&
                now < s.end &&
                isDisplayedTrack(s) &&
                (typeof s.track === 'undefined' || !this.disabledSubtitleTracks[s.track])
            ) {
                subtitle = s;
                index = i;
                break;
            }
        }

        if (subtitle === null || index === null) {
            return [null, null];
        }

        return [
            subtitle,
            surroundingSubtitles(
                this.subtitles,
                index,
                this.surroundingSubtitlesCountRadius,
                this.surroundingSubtitlesTimeRadius
            ),
        ];
    }

    private _displayingTrackElements() {
        return [
            ...subtitleTrackElements([
                ...this.bottomSubtitlesElementOverlay.displayingElements(),
                ...this.topSubtitlesElementOverlay.displayingElements(),
            ]),
        ];
    }

    unblur(track: number) {
        for (const element of this._displayingTrackElements()) {
            const elementTrack = Number(element.dataset.track);

            if (track === elementTrack && element.classList.contains('asbplayer-subtitles-blurred')) {
                this.unblurredSubtitleTracks[track] = true;
                element.classList.remove('asbplayer-subtitles-blurred');
            }
        }
    }

    offset(offset: number, skipNotifyPlayer = false) {
        if (!this.subtitles || this.subtitles.length === 0) {
            return;
        }

        // Same lines at other times: their translations stay. The setter forgets them (it is how a new video
        // arrives), which made the translated line blink and be asked again on every offset step.
        const lineTranslations = [...this.lineTranslations];
        this.subtitles = this.subtitles.map((s) => ({
            text: s.text,
            textImage: s.textImage,
            start: s.originalStart + offset,
            originalStart: s.originalStart,
            end: s.originalEnd + offset,
            originalEnd: s.originalEnd,
            track: s.track,
            index: s.index,
        }));

        for (const [line, translated] of lineTranslations) {
            this.lineTranslations.set(line, translated);
        }

        this.lastOffsetChangeTimestamp = Date.now();

        if (!skipNotifyPlayer) {
            const command: VideoToExtensionCommand<OffsetFromVideoMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'offset',
                    value: offset,
                },
                src: this.video.src,
            };

            browser.runtime.sendMessage(command);
        }

        this.onOffsetChange?.();

        this.settings.getSingle('rememberSubtitleOffset').then((rememberSubtitleOffset) => {
            if (rememberSubtitleOffset) {
                this.settings.set({ lastSubtitleOffset: offset });
            }
        });
    }

    private _computeOffset(): number {
        if (!this.subtitles || this.subtitles.length === 0) {
            return 0;
        }

        const s = this.subtitles[0];
        return s.start - s.originalStart;
    }

    private _formatOffset(offset: number): string {
        const roundedOffset = Math.floor(offset);
        return roundedOffset >= 0 ? '+' + roundedOffset + ' ms' : roundedOffset + ' ms';
    }

    async notification(locKey: string, replacements?: { [key: string]: string }) {
        const text = i18n.t(locKey, replacements ?? {});
        this.notificationElementOverlay.setHtml([{ html: () => escapeHtml(text) }]); // i18n replacements may carry user data
        // Actually, notification probably doesn't need external processing, it's UI text.
        // But if we want consistent styling...
        // The original code was: { html: () => this._buildTextHtml(text) } which means it used the styling.
        // Let's assume notifications don't need the Metheus colorizer (it's not subtitle text).
        // But _buildTextHtml applies style settings (size, color).
        // So we might want to keep it.
        const unbindCount = this.unbindCount;
        const html = await this._buildTextHtml(text, undefined, undefined, true);

        if (unbindCount !== this.unbindCount) {
            return;
        }

        this.notificationElementOverlay.setHtml([{ html: () => html }]);

        if (this.notificationElementOverlayHideTimeout) {
            clearTimeout(this.notificationElementOverlayHideTimeout);
        }

        this.notificationElementOverlayHideTimeout = setTimeout(() => {
            this.notificationElementOverlay.hide();
            this.notificationElementOverlayHideTimeout = undefined;
        }, 3000);
    }

    async showLoadedMessage(nonEmptyTrackIndex: number[]) {
        if (!this.subtitleFileNames) {
            return;
        }

        let loadedMessage: string;

        const nonEmptySubtitleFileNames: string[] = this._nonEmptySubtitleNames(nonEmptyTrackIndex);

        if (nonEmptySubtitleFileNames.length === 0) {
            loadedMessage = this.subtitleFileNames[0];
        } else {
            // Plain text: the line breaks become <br> once the names are escaped.
            loadedMessage = nonEmptySubtitleFileNames.join('\n');
        }

        if (this.subtitles.length > 0) {
            const offset = this.subtitles[0].start - this.subtitles[0].originalStart;

            if (offset !== 0) {
                loadedMessage += `\n${this._formatOffset(offset)}`;
            }
        }

        const overlay =
            this._getSubtitleTrackAlignment(0) === 'bottom'
                ? this.bottomSubtitlesElementOverlay
                : this.topSubtitlesElementOverlay;

        const unbindCount = this.unbindCount;
        const html = await this._buildTextHtml(loadedMessage, undefined, undefined, true);

        if (unbindCount !== this.unbindCount) {
            return;
        }

        this._setSubtitlesHtml(overlay, [
            {
                html: () => html,
            },
        ]);
        this.showingLoadedMessage = true;
        this.lastLoadedMessageTimestamp = Date.now();
    }

    private _nonEmptySubtitleNames(nonEmptyTrackIndex: number[]) {
        if (nonEmptyTrackIndex.length === 0) return [];

        const nonEmptySubtitleFileNames = [];
        for (let i = 0; i < nonEmptyTrackIndex.length; i++) {
            nonEmptySubtitleFileNames.push(this.subtitleFileNames![nonEmptyTrackIndex[i]]);
        }

        return nonEmptySubtitleFileNames;
    }

    private _setSubtitlesHtml(subtitlestOverlay: ElementOverlay, htmls: KeyedHtml[]) {
        subtitlestOverlay.setHtml(htmls);
    }

    private _appendSubtitlesHtml(html: string) {
        if (this.shouldRenderBottomOverlay) this.bottomSubtitlesElementOverlay.appendHtml(html);
        if (this.shouldRenderTopOverlay) this.topSubtitlesElementOverlay.appendHtml(html);
    }

    private _subtitleClasses(track?: number) {
        if (track === undefined || this.subtitleClasses === undefined) {
            return '';
        }

        if (this.unblurredSubtitleTracks[track] === true) {
            return '';
        }

        return (Array.isArray(this.subtitleClasses) ? this.subtitleClasses[track] : this.subtitleClasses) ?? '';
    }

    private _subtitleStyles(track?: number) {
        if (this.subtitleStyles === undefined) {
            return '';
        }

        let style =
            (track === undefined ? this.subtitleStyles[0] : (this.subtitleStyles[track] ?? this.subtitleStyles[0])) ??
            '';

        // La traduccion (pista 1) acompana: letra al 78 % de la principal y caja mas justa.
        if (track === 1) {
            const masterStyle = this.subtitleStyles[0] || '';
            const masterSizeMatch = masterStyle.match(/font-size:\s*(\d+)px/);

            if (masterSizeMatch && masterSizeMatch[1]) {
                const masterSize = parseInt(masterSizeMatch[1], 10);
                const slaveSize = Math.max(10, Math.round(masterSize * 0.78));
                style += `; font-size: ${slaveSize}px !important;`;
            }

            return (
                style +
                '; display: inline-block; margin-top: 0.25em; padding: 0.15em 0.5em; border-radius: 8px; line-height: 1.3 !important;'
            );
        }

        // Un solo bloque (inline-block) para que el fondo envuelva todo lo que dibuja la linea, tambien las lecturas
        // (<ruby>), que agrandan su renglon solas: con fondo inline quedaban afuera de la caja.
        return (
            style + '; display: inline-block; padding: 0.25em 0.6em; border-radius: 8px; line-height: 1.35 !important;'
        );
    }

    intersects(clientX: number, clientY: number): boolean {
        const bottomContainer = this.bottomSubtitlesElementOverlay.containerElement;

        if (bottomContainer !== undefined && _intersects(clientX, clientY, bottomContainer)) {
            return true;
        }

        const topContainer = this.topSubtitlesElementOverlay.containerElement;

        if (topContainer !== undefined && _intersects(clientX, clientY, topContainer)) {
            return true;
        }

        return false;
    }
}
