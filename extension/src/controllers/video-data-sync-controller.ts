import {
    ActiveProfileMessage,
    ConfirmedVideoDataSubtitleTrack,
    OpenAsbplayerSettingsMessage,
    SerializedSubtitleFile,
    SettingsUpdatedMessage,
    SubtitleHtml,
    VideoData,
    VideoDataSubtitleTrack,
    VideoDataUiBridgeConfirmMessage,
    VideoDataUiBridgeOpenFileMessage,
    VideoDataUiModel,
    VideoDataUiOpenReason,
    VideoToExtensionCommand,
} from '@metheus/common';
import { AsbplayerSettings, SettingsProvider } from '@metheus/common/settings';
import { base64ToBlob, bufferToBase64 } from '@metheus/common/base64';
import { arrayEquals } from '@metheus/common/util';
import { normalizeLangCode, detectLanguage } from '../services/language-utils';
import Binding from '../services/binding';
import { currentPageDelegate } from '../services/pages';
import UiFrame from '../services/ui-frame';
import { fetchLocalization } from '../services/localization-fetcher';
import i18n from 'i18next';
import { ExtensionGlobalStateProvider } from '@/services/extension-global-state-provider';
import { fetchSubtitleBytes, isBlockedSubtitleUrl, SubtitleFetchError } from '../services/subtitle-fetch';
import { loadTracks, LoadResult, TrackRequest } from '../services/subtitle-track-loader';
import { mediaOfLocation, queueContribution, srv3Words, toSrt } from '../services/subtitle-contributions';

async function html(lang: string) {
    return `<!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="utf-8" />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <title>asbplayer - Video Data Sync</title>
                <style>
                    @import url(${browser.runtime.getURL('/fonts/fonts.css')});
                </style>
            </head>
            <body>
                <div id="root" style="width:100%;height:100vh;"></div>
                <script type="application/json" id="loc">${JSON.stringify(await fetchLocalization(lang))}</script>
                <script type="module" src="${browser.runtime.getURL('/video-data-sync-ui.js')}"></script>
            </body>
            </html>`;
}

interface ShowOptions {
    reason: VideoDataUiOpenReason;
    fromAsbplayerId?: string;
}

const LAZY_LANGUAGE_TIMEOUT_MS = 15_000;

const fetchDataForLanguageOnDemand = (language: string): Promise<VideoData> => {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            document.removeEventListener('asbplayer-synced-language-data', listener, false);
            reject(new SubtitleFetchError('Timed out waiting for the subtitle track of the requested language'));
        }, LAZY_LANGUAGE_TIMEOUT_MS);
        const listener = (event: Event) => {
            const data = (event as CustomEvent).detail as VideoData;
            clearTimeout(timer);
            resolve(data);
            document.removeEventListener('asbplayer-synced-language-data', listener, false);
        };
        document.addEventListener('asbplayer-synced-language-data', listener, false);
        document.dispatchEvent(new CustomEvent('asbplayer-get-synced-language-data', { detail: language }));
    });
};

const globalStateProvider = new ExtensionGlobalStateProvider();
const REQUEST_SUBTITLES_MIN_INTERVAL_MS = 4000;

export default class VideoDataSyncController {
    private readonly _context: Binding;
    private _announcedSubtitleAvailability?: string;
    private readonly _domain: string;
    private readonly _frame: UiFrame;
    private readonly _settings: SettingsProvider;

    private _autoSync?: boolean;
    private _lastLanguagesSynced: { [key: string]: string[] };
    private _emptySubtitle: VideoDataSubtitleTrack;
    private _syncedData?: VideoData;
    private _wasPaused?: boolean;
    private _fullscreenElement?: Element;
    private _activeElement?: Element;
    private _autoSyncAttempted: boolean = false;
    private _refreshingOpenPicker: boolean = false;
    private _dataReceivedListener?: (event: Event) => void;
    private _dataReceivedEventTarget?: EventTarget;
    private _requestSubtitlesInFlight: boolean = false;
    private _lastRequestSubtitlesAt: number = 0;
    private _trailingRequestTimer?: ReturnType<typeof setTimeout>;
    /** Bumped whenever the video's subtitles are requested anew or the controller unbinds: downloads of an older one are dropped. */
    private _syncGeneration: number = 0;

    constructor(context: Binding, settings: SettingsProvider) {
        this._context = context;
        this._settings = settings;
        this._autoSync = false;
        this._lastLanguagesSynced = {};
        this._emptySubtitle = {
            id: '-',
            language: '-',
            url: '-',
            label: i18n.t('extension.videoDataSync.emptySubtitleTrack'),
            extension: 'srt',
        };
        this._domain = new URL(window.location.href).host;
        this._frame = new UiFrame(html);
    }

    private get lastLanguagesSynced(): string[] {
        // Las pistas traducidas de YouTube (xx_from_yy) ya no existen: si el historial las trae, el auto-sync no
        // encontraba coincidencia completa y abria el dialogo en cada video.
        return (this._lastLanguagesSynced[this._domain] ?? []).map((lang) => (/_from_/.test(lang) ? '-' : lang));
    }

    private set lastLanguagesSynced(value: string[]) {
        this._lastLanguagesSynced[this._domain] = value;
    }

    unbind() {
        if (this._dataReceivedListener) {
            // It lives on the video for pages whose discovery target is the video, not always on the document.
            (this._dataReceivedEventTarget ?? document).removeEventListener(
                'asbplayer-synced-data',
                this._dataReceivedListener,
                false
            );
        }

        this._dataReceivedListener = undefined;
        this._dataReceivedEventTarget = undefined;
        this._syncedData = undefined;
        this._refreshingOpenPicker = false;
        ++this._syncGeneration;

        if (this._trailingRequestTimer !== undefined) {
            clearTimeout(this._trailingRequestTimer);
            this._trailingRequestTimer = undefined;
        }
    }

    updateSettings({ streamingAutoSync, streamingLastLanguagesSynced }: AsbplayerSettings) {
        this._autoSync = streamingAutoSync;
        this._lastLanguagesSynced = streamingLastLanguagesSynced;

        if (this._frame.clientIfLoaded !== undefined) {
            this._context.settings.getSingle('themeType').then((themeType) => {
                const profilesPromise = this._context.settings.profiles();
                const activeProfilePromise = this._context.settings.activeProfile();
                Promise.all([profilesPromise, activeProfilePromise]).then(([profiles, activeProfile]) => {
                    this._frame.clientIfLoaded?.updateState({
                        settings: {
                            themeType,
                            profiles,
                            activeProfile: activeProfile?.name,
                        },
                    });
                });
            });
        }
    }

    /**
     * A request that arrives inside the throttle window is not dropped: it is postponed to the end of the window and
     * collapsed with any other one. Dropping it left the video without subtitles: every `loadedmetadata` (a new video
     * on the same <video> element, or an ad followed by the real video within 4 s) wipes the loaded subtitles
     * (Binding._resetSubtitles) and relies on this request to bring the new ones.
     */
    private _scheduleTrailingRequest(delayMs: number) {
        if (this._trailingRequestTimer !== undefined) {
            return;
        }

        this._trailingRequestTimer = setTimeout(
            () => {
                this._trailingRequestTimer = undefined;
                void this.requestSubtitles().catch((e) =>
                    console.warn('[VideoDataSync] Delayed subtitle request failed', e)
                );
            },
            Math.max(delayMs, 250)
        );
    }

    async requestSubtitles() {
        if (!this._context.hasPageScript) {
            return;
        }

        // Right away, even when the request itself is postponed below: it means another video is playing (or the
        // binding just started), and a download still running for the previous one must not land on it.
        ++this._syncGeneration;

        const now = Date.now();
        const sinceLastRequest = now - this._lastRequestSubtitlesAt;
        if (this._requestSubtitlesInFlight || sinceLastRequest < REQUEST_SUBTITLES_MIN_INTERVAL_MS) {
            this._scheduleTrailingRequest(REQUEST_SUBTITLES_MIN_INTERVAL_MS - sinceLastRequest);
            return;
        }

        const pageDelegate = await currentPageDelegate();

        if (!pageDelegate?.isVideoPage()) {
            return;
        }

        this._requestSubtitlesInFlight = true;
        this._lastRequestSubtitlesAt = now;

        try {
            this._syncedData = undefined;
            this._autoSyncAttempted = false;
            this._refreshingOpenPicker = false;
            ++this._syncGeneration;

            const eventTargetIsVideo =
                pageDelegate.config.subtitleDiscoveryRequestTarget === 'video' || pageDelegate.config.generic === true;
            const eventTarget = eventTargetIsVideo ? this._context.video : document;
            if (!this._dataReceivedListener || this._dataReceivedEventTarget !== eventTarget) {
                if (this._dataReceivedListener) {
                    this._dataReceivedEventTarget?.removeEventListener(
                        'asbplayer-synced-data',
                        this._dataReceivedListener,
                        false
                    );
                }
                this._dataReceivedListener = (event: Event) => {
                    const data = (event as CustomEvent).detail as VideoData;
                    this._setSyncedData(data);
                };
                this._dataReceivedEventTarget = eventTarget;
                eventTarget.addEventListener('asbplayer-synced-data', this._dataReceivedListener, false);
            }

            eventTarget.dispatchEvent(new CustomEvent('asbplayer-get-synced-data'));
        } finally {
            this._requestSubtitlesInFlight = false;
        }
    }

    async show({ reason, fromAsbplayerId }: ShowOptions) {
        const client = await this._client();
        const additionalFields: Partial<VideoDataUiModel> = {
            open: true,
            openReason: reason,
        };

        if (fromAsbplayerId !== undefined) {
            additionalFields.openedFromAsbplayerId = fromAsbplayerId;
        }

        const model = await this._buildModel(additionalFields);
        this._prepareShow();
        client.updateState(model);

        if ((await currentPageDelegate())?.config?.refreshSubtitleDataOnPickerOpen === true) {
            this._refreshOpenPicker();
        }
    }

    /**
     * Asks the page script for its tracks again while the picker is open, without clearing what the picker shows:
     * tracks discovered after the first request (generic parser, language switched in the player) are added in place.
     */
    private _refreshOpenPicker() {
        const eventTarget = this._dataReceivedEventTarget;
        if (eventTarget === undefined || this._syncedData?.subtitles === undefined) {
            return;
        }

        this._refreshingOpenPicker = true;
        eventTarget.dispatchEvent(new CustomEvent('asbplayer-get-synced-data'));
    }

    /** Applies the answer to `_refreshOpenPicker`: the picker is only touched when the list of tracks changed. */
    private _updateOpenPickerFromRefresh(previousData: VideoData | undefined, data: VideoData): boolean {
        if (!this._refreshingOpenPicker || this._frame.hidden || previousData?.subtitles === undefined) {
            return false;
        }

        const trackIds = (videoData: VideoData) => (videoData.subtitles ?? []).map((track) => track.id);
        if (!arrayEquals(trackIds(previousData), trackIds(data))) {
            this._frame.clientIfLoaded?.updateState({
                subtitles: data.subtitles ?? [],
                suggestedName: data.basename,
                error: data.error ?? '',
                isLoading: false,
            });
        }

        return true;
    }

    private async _buildModel(additionalFields: Partial<VideoDataUiModel>) {
        const subtitleTrackChoices = this._syncedData?.subtitles ?? [];
        const hideRememberTrackPreferenceToggle = await this._pageHidesTrackPrefToggle();
        const hasMetheusAuth = !!(await this._context.settings.getSingle('metheusUserId'));
        const targetLanguage = hasMetheusAuth
            ? await this._context.settings.getSingle('metheusTargetLanguage')
            : undefined;
        const platformLanguage = await this._context.settings.getSingle('language');
        const subs = await this._matchLastSyncedWithAvailableTracks(targetLanguage, platformLanguage);
        const autoSelectedTracks: VideoDataSubtitleTrack[] = subs.autoSelectedTracks;
        const autoSelectedTrackIds = autoSelectedTracks.map((subtitle) => subtitle.id || '-');
        const defaultCheckboxState = subs.completeMatch;
        const themeType = await this._context.settings.getSingle('themeType');
        const profilesPromise = this._context.settings.profiles();
        const activeProfilePromise = this._context.settings.activeProfile();
        const hasSeenFtue = (await globalStateProvider.get(['ftueHasSeenSubtitleTrackSelector']))
            .ftueHasSeenSubtitleTrackSelector;

        return this._syncedData
            ? {
                  isLoading: this._syncedData.subtitles === undefined,
                  suggestedName: this._syncedData.basename,
                  selectedSubtitle: autoSelectedTrackIds,
                  subtitles: subtitleTrackChoices,
                  error: this._syncedData.error,
                  defaultCheckboxState: defaultCheckboxState,
                  openedFromAsbplayerId: '',
                  settings: {
                      themeType: themeType,
                      profiles: await profilesPromise,
                      activeProfile: (await activeProfilePromise)?.name,
                  },
                  hasSeenFtue,
                  hideRememberTrackPreferenceToggle,
                  ...additionalFields,
              }
            : {
                  isLoading: this._context.hasPageScript,
                  suggestedName: document.title,
                  selectedSubtitle: autoSelectedTrackIds,
                  error: '',
                  showSubSelect: true,
                  subtitles: subtitleTrackChoices,
                  defaultCheckboxState: defaultCheckboxState,
                  openedFromAsbplayerId: '',
                  settings: {
                      themeType: themeType,
                      profiles: await profilesPromise,
                      activeProfile: (await activeProfilePromise)?.name,
                  },
                  hasSeenFtue,
                  hideRememberTrackPreferenceToggle,
                  ...additionalFields,
              };
    }

    private async _matchLastSyncedWithAvailableTracks(targetLanguage?: string, platformLanguage?: string) {
        const subtitleTrackChoices = this._syncedData?.subtitles ?? [];
        let tracks = {
            autoSelectedTracks: [this._emptySubtitle, this._emptySubtitle, this._emptySubtitle],
            completeMatch: false,
        };

        const emptyChoice = this.lastLanguagesSynced.find((lang) => lang !== '-') === undefined;

        if (!subtitleTrackChoices.length && emptyChoice) {
            tracks.completeMatch = true;
        } else {
            const normalizedTarget = normalizeLangCode(targetLanguage);
            const normalizedPlatform = normalizeLangCode(platformLanguage);

            // Entre varias pistas del idioma, la escrita a mano antes que la automatica de YouTube (kind=asr):
            // sin esto ganaba la que viniera primero en la lista.
            const isAutoGenerated = (t: VideoDataSubtitleTrack) =>
                typeof t.url === 'string' && /[?&]kind=asr(&|$)/.test(t.url);
            const preferred = (matches: VideoDataSubtitleTrack[]) =>
                matches.find((t) => !isAutoGenerated(t)) ?? matches[0];

            // Helper to find a matching track by code or label
            const findTrack = (langCode: string | undefined) => {
                if (!langCode) return undefined;
                // 1. Exact meta match
                const match = preferred(subtitleTrackChoices.filter((t) => normalizeLangCode(t.language) === langCode));
                if (match) return match;
                // 2. Label match
                return preferred(subtitleTrackChoices.filter((t) => normalizeLangCode(t.label) === langCode));
            };

            // Helper to detect language from content if simple metadata match failed
            const findTrackDeep = async (langCode: string | undefined): Promise<VideoDataSubtitleTrack | undefined> => {
                if (!langCode) return undefined;

                // Iterate candidates that have a URL and aren't obviously another language
                // We limit to first 3 candidates to avoid performance hit
                const candidates = subtitleTrackChoices
                    .filter((t) => t.url && t.url !== '-' && t.url !== 'lazy')
                    .slice(0, 5);

                for (const track of candidates) {
                    // Skip if already assigned or obvious
                    const obviousLang = normalizeLangCode(track.language) || normalizeLangCode(track.label);
                    if (obviousLang && obviousLang !== langCode) continue;

                    try {
                        if (!track.url) continue;
                        // Fetch snippet (first 2KB)
                        let url = typeof track.url === 'string' ? track.url : track.url[0];
                        if (isBlockedSubtitleUrl(url)) continue; // S-024
                        const response = await fetch(url, { headers: { Range: 'bytes=0-2048' } });
                        if (!response.ok || (response.url && isBlockedSubtitleUrl(response.url))) continue;
                        const text = await response.text();
                        const detected = await detectLanguage(text);

                        if (detected === langCode) {
                            return track;
                        }
                    } catch (e) {
                        console.warn('Deep detection failed for track', track.label, e);
                    }
                }
                return undefined;
            };

            // --- 1. Target Language (Slot 0) ---
            if (normalizedTarget) {
                let targetTrack = findTrack(normalizedTarget);
                // If simple match fails, try deep detection
                if (!targetTrack && subtitleTrackChoices.length > 0) {
                    targetTrack = await findTrackDeep(normalizedTarget);
                }

                if (targetTrack) {
                    tracks.autoSelectedTracks[0] = targetTrack;
                }
            }

            // --- 2. Platform Language (Slot 1) ---
            // Only if different from target or if target wasn't found (to avoid duplicate unless intent is distinct)
            if (normalizedPlatform && normalizedPlatform !== normalizedTarget) {
                let platformTrack = findTrack(normalizedPlatform);
                // If simple match fails, try deep detection
                // Note: We avoid re-scanning if possible, but safe to try if needed
                if (!platformTrack && subtitleTrackChoices.length > 0) {
                    platformTrack = await findTrackDeep(normalizedPlatform);
                }

                if (platformTrack) {
                    tracks.autoSelectedTracks[1] = platformTrack;
                }
            }

            // --- 3. Fill remaining/fallback from history ---

            // Re-eval matches for "Complete Match" status
            let matches = 0;

            // Check Slot 0 (Target)
            if (tracks.autoSelectedTracks[0].id !== '-') {
                matches++; // We found the target!
            } else if (this.lastLanguagesSynced.length > 0 && this.lastLanguagesSynced[0] !== '-') {
                // Fallback to history only if we failed to find target
                const histLang = this.lastLanguagesSynced[0];
                const histTrack = subtitleTrackChoices.find((t) => t.language === histLang);
                if (histTrack) {
                    tracks.autoSelectedTracks[0] = histTrack;
                    matches++;
                }
            } else {
                matches++;
            }

            // Check Slot 1 (Platform)
            if (tracks.autoSelectedTracks[1].id !== '-') {
                matches++;
            } else if (this.lastLanguagesSynced.length > 1 && this.lastLanguagesSynced[1] !== '-') {
                const histLang = this.lastLanguagesSynced[1];
                const histTrack = subtitleTrackChoices.find((t) => t.language === histLang);
                if (histTrack) {
                    tracks.autoSelectedTracks[1] = histTrack;
                    matches++;
                }
            } else {
                matches++;
            }

            // Check Slot 2 (History only)
            if (this.lastLanguagesSynced.length > 2 && this.lastLanguagesSynced[2] !== '-') {
                const histLang = this.lastLanguagesSynced[2];
                const histTrack = subtitleTrackChoices.find((t) => t.language === histLang);
                if (histTrack) {
                    tracks.autoSelectedTracks[2] = histTrack;
                    matches++;
                }
            } else {
                matches++;
            }

            // Logic for "Complete Match" (Auto-start)
            if (normalizedTarget && tracks.autoSelectedTracks[0].id !== '-') {
                tracks.completeMatch = true;
            } else if (matches >= 3) {
                tracks.completeMatch = true;
            }
        }

        return tracks;
    }

    private _defaultVideoName(basename: string | undefined, subtitleTrack: VideoDataSubtitleTrack) {
        if (subtitleTrack.url === '-') {
            return basename ?? '';
        }

        if (basename) {
            return `${basename} - ${subtitleTrack.label}`;
        }

        return subtitleTrack.label;
    }

    private async _setSyncedData(data: VideoData) {
        const previousData = this._syncedData;
        this._syncedData = data;
        void this._announceSubtitleAvailability().catch(() => undefined);

        if (this._updateOpenPickerFromRefresh(previousData, data)) {
            return;
        }

        if (this._syncedData?.subtitles !== undefined && (await this._canAutoSync())) {
            if (!this._autoSyncAttempted) {
                this._autoSyncAttempted = true;
                const hasMetheusAuth = !!(await this._context.settings.getSingle('metheusUserId'));
                const targetLanguage = hasMetheusAuth
                    ? await this._context.settings.getSingle('metheusTargetLanguage')
                    : undefined;
                const platformLanguage = await this._context.settings.getSingle('language');
                const subs = await this._matchLastSyncedWithAvailableTracks(targetLanguage, platformLanguage);

                if (subs.completeMatch) {
                    const autoSelectedTracks: VideoDataSubtitleTrack[] = subs.autoSelectedTracks;
                    const result = await this._syncData(autoSelectedTracks);

                    // A failed auto-sync only posts a notice; the dialog is hidden here when something opened it.
                    if (result === 'synced' && !this._frame.hidden) {
                        this._hideAndResume();
                    }
                } else {
                    const shouldPrompt = await this._settings.getSingle('streamingAutoSyncPromptOnFailure');

                    if (shouldPrompt) {
                        await this.show({ reason: VideoDataUiOpenReason.failedToAutoLoadPreferredTrack });
                    }
                }
            }
        } else if (this._frame.clientIfLoaded !== undefined) {
            this._frame.clientIfLoaded.updateState(await this._buildModel({}));
        }
    }

    /**
     * Says on the video, once per video, when it has no tracks or none in the target language: otherwise the user
     * only sees that nothing happens. It used to live in the pill, where it broke the pill's layout.
     */
    private async _announceSubtitleAvailability() {
        const tracks = this._syncedData?.subtitles;
        if (tracks === undefined) return;
        const target = normalizeLangCode(await this._context.settings.getSingle('metheusTargetLanguage'));
        const hasTarget = tracks.some(
            (t) => normalizeLangCode(t.language) === target || normalizeLangCode(t.label) === target
        );
        const state = tracks.length === 0 ? 'none' : target && !hasTarget ? 'otherLanguage' : 'ok';
        const announced = `${location.href}|${state}`;
        if (state === 'ok' || announced === this._announcedSubtitleAvailability) return;
        this._announcedSubtitleAvailability = announced;
        void this._context.subtitleController.notification(
            state === 'none' ? 'info.noSubtitles' : 'info.noTargetSubtitles'
        );
    }

    private async _canAutoSync(): Promise<boolean> {
        const page = await currentPageDelegate();

        if (page === undefined) {
            return this._autoSync ?? false;
        }

        return this._autoSync === true && page.canAutoSync(this._context.video);
    }

    private async _pageHidesTrackPrefToggle() {
        return (await currentPageDelegate())?.config?.hideRememberTrackPreferenceToggle ?? false;
    }

    private async _client() {
        this._frame.language = await this._settings.getSingle('language');
        const isNewClient = await this._frame.bind();
        const client = await this._frame.client();

        if (isNewClient) {
            client.onMessage(async (message) => {
                if ('openSettings' === message.command) {
                    const openSettingsCommand: VideoToExtensionCommand<OpenAsbplayerSettingsMessage> = {
                        sender: 'asbplayer-video',
                        message: {
                            command: 'open-asbplayer-settings',
                        },
                        src: this._context.video.src,
                    };
                    browser.runtime.sendMessage(openSettingsCommand);
                    return;
                }

                if ('activeProfile' === message.command) {
                    const activeProfileMessage = message as ActiveProfileMessage;
                    await this._context.settings.setActiveProfile(activeProfileMessage.profile);
                    const settingsUpdatedCommand: VideoToExtensionCommand<SettingsUpdatedMessage> = {
                        sender: 'asbplayer-video',
                        message: {
                            command: 'settings-updated',
                        },
                        src: this._context.video.src,
                    };
                    browser.runtime.sendMessage(settingsUpdatedCommand);
                    return;
                }

                if ('dismissFtue' === message.command) {
                    globalStateProvider.set({ ftueHasSeenSubtitleTrackSelector: true }).catch(console.error);
                    return;
                }

                let dataWasSynced = true;

                if ('confirm' === message.command) {
                    const confirmMessage = message as VideoDataUiBridgeConfirmMessage;

                    if (confirmMessage.shouldRememberTrackChoices) {
                        this.lastLanguagesSynced = confirmMessage.data
                            .map((track) => track.language)
                            .filter((language) => language !== undefined) as string[];
                        await this._context.settings
                            .set({ streamingLastLanguagesSynced: this._lastLanguagesSynced })
                            .catch(() => {});
                    }

                    const data = confirmMessage.data as ConfirmedVideoDataSubtitleTrack[];

                    // 'stale': the video changed meanwhile, so the dialog (about the old video) is closed too.
                    dataWasSynced = (await this._syncDataArray(data, confirmMessage.syncWithAsbplayerId)) !== 'failed';
                } else if ('openFile' === message.command) {
                    const openFileMessage = message as VideoDataUiBridgeOpenFileMessage;
                    const subtitles = openFileMessage.subtitles as SerializedSubtitleFile[];

                    try {
                        await this._syncSubtitles(subtitles, false);
                        dataWasSynced = true;
                    } catch (e) {
                        if (e instanceof Error) {
                            await this._reportError(e.message);
                        }
                    }
                }

                if (dataWasSynced) {
                    this._hideAndResume();
                }
            });
        }

        this._frame.show();
        return client;
    }

    private _prepareShow() {
        this._wasPaused = this._wasPaused ?? this._context.video.paused;
        this._context.pause();

        if (document.fullscreenElement) {
            this._fullscreenElement = document.fullscreenElement;
            document.exitFullscreen();
        }

        if (document.activeElement) {
            this._activeElement = document.activeElement;
        }

        this._context.keyBindings.suspend();
        this._context.subtitleController.forceHideSubtitles = true;
        this._context.mobileVideoOverlayController.forceHide = true;
    }

    private async _hideAndResume() {
        this._refreshingOpenPicker = false;
        this._context.keyBindings.resume(this._context);
        const storedHidden = await browser.storage.local.get(['ln_global_pill_hidden']);
        const displaySubs = await this._context.settings.getSingle('streamingDisplaySubtitles');
        const isHidden = displaySubs === false || storedHidden?.ln_global_pill_hidden === true;

        this._context.subtitleController.forceHideSubtitles = isHidden;
        this._context.mobileVideoOverlayController.forceHide = isHidden;
        if (isHidden) {
            this._context.subtitleController.hide();
            this._context.mobileVideoOverlayController.hide();
        }
        this._frame?.hide();

        if (this._fullscreenElement) {
            this._fullscreenElement.requestFullscreen();
            this._fullscreenElement = undefined;
        }

        if (this._activeElement) {
            if (typeof (this._activeElement as HTMLElement).focus === 'function') {
                (this._activeElement as HTMLElement).focus();
            }

            this._activeElement = undefined;
        } else {
            window.focus();
        }

        if (!this._wasPaused) {
            this._context.play();
        }

        this._wasPaused = undefined;
    }

    private _loadTracks(
        requests: TrackRequest[],
        options: { interactive: boolean; syncWithAsbplayerId?: string }
    ): Promise<LoadResult> {
        const generation = this._syncGeneration;

        return loadTracks(
            requests,
            {
                subtitlesForUrl: async (r) => {
                    const files = await this._subtitlesForUrl(r.name, r.language, r.extension, r.url!, r.localFile);
                    this._contribute(r, files);
                    return files;
                },
                applySubtitles: (files, flatten, syncWithAsbplayerId, fileTracks) =>
                    this._syncSubtitles(files, flatten, syncWithAsbplayerId, fileTracks),
                reportInDialog: (message) => this._reportError(message),
                // Non-blocking: unlike the dialog it does not pause the video or leave fullscreen.
                reportNotice: (message) => this._context.subtitleController.notification(message),
                isCurrent: () => generation === this._syncGeneration,
            },
            options
        );
    }

    /**
     * A track loaded while watching YouTube or Netflix goes to the queue the web uploads to the shared store
     * (subtitle-contributions.ts). Local files are the user's own and are never collected.
     */
    private _contribute(request: TrackRequest, files: SerializedSubtitleFile[] | undefined) {
        const media = mediaOfLocation(window.location);
        if (!media || !files?.length || request.localFile || !request.language || request.url === '-') return;
        const isAsr = (url: unknown) => typeof url === 'string' && /[?&]kind=asr(&|$)/.test(url);
        const spoken =
            media.platform === 'youtube'
                ? this._syncedData?.subtitles?.find((track) => isAsr(track.url))?.language
                : undefined;
        const duration = this._context.video.duration;
        const title = this._syncedData?.basename;
        const language = request.language;
        void (async () => {
            const { SubtitleReader } = await import('@metheus/common/subtitle-reader');
            const reader = new SubtitleReader({
                regexFilter: '',
                regexFilterTextReplacement: '',
                subtitleHtml: SubtitleHtml.remove,
                convertNetflixRuby: false,
                // Image subtitles (PGS) carry no text to collect.
                pgsParserWorkerFactory: () => Promise.reject(new Error('image subtitles are not collected')),
            });
            const srt = toSrt(
                await reader.subtitles(files.map((f) => new File([base64ToBlob(f.base64, 'text/plain')], f.name)))
            );
            // YouTube's automatic track comes as srv3, which times every word.
            const isAutoGenerated = media.platform === 'youtube' && isAsr(request.url);
            const srv3 = isAutoGenerated ? files.find((f) => f.name.endsWith('.ytsrv3')) : undefined;
            const words = srv3 ? srv3Words(await base64ToBlob(srv3.base64, 'text/plain').text()) : undefined;
            await queueContribution({
                ...media,
                language,
                label: request.label,
                isAutoGenerated,
                spokenLanguage: spoken,
                title: title || undefined,
                durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : undefined,
                srt,
                words: words?.length ? words : undefined,
            });
        })().catch(() => undefined);
    }

    /** Auto-sync: never opens the dialog on failure. */
    private _syncData(data: VideoDataSubtitleTrack[]) {
        return this._loadTracks(
            data.map((track) => ({
                name: this._defaultVideoName(this._syncedData?.basename, track),
                label: track.label || track.language || track.id || 'subtitle track',
                language: track.language,
                extension: track.extension,
                url: track.url,
                localFile: track.localFile,
            })),
            { interactive: false }
        );
    }

    /** Tracks the user picked by hand: errors are shown in the dialog. */
    private _syncDataArray(data: ConfirmedVideoDataSubtitleTrack[], syncWithAsbplayerId?: string) {
        return this._loadTracks(
            data.map((track) => ({
                name: track.name,
                label: track.language || track.name,
                language: track.language,
                extension: track.extension,
                url: track.url,
                localFile: track.localFile,
            })),
            { interactive: true, syncWithAsbplayerId }
        );
    }

    private async _syncSubtitles(
        serializedFiles: SerializedSubtitleFile[],
        flatten: boolean,
        syncWithAsbplayerId?: string,
        fileTracks?: number[]
    ) {
        const files: File[] = await Promise.all(
            serializedFiles.map(async (f) => new File([base64ToBlob(f.base64, 'text/plain')], f.name))
        );
        // Awaited so a file the player cannot parse reaches the caller's error report instead of an unhandled rejection.
        await this._context.loadSubtitles(files, flatten, syncWithAsbplayerId, fileTracks);
    }

    private async _subtitlesForUrl(
        name: string,
        language: string | undefined,
        extension: string,
        url: string | string[],
        localFile: boolean | undefined
    ): Promise<SerializedSubtitleFile[] | undefined> {
        if (url === '-') {
            return [
                {
                    name: `${name}.${extension}`,
                    base64: '',
                },
            ];
        }

        if (url === 'lazy') {
            // These throw like every other branch: returning undefined here closed the dialog with zero files.
            if (language === undefined) {
                throw new SubtitleFetchError('Unable to determine language');
            }

            const data = await fetchDataForLanguageOnDemand(language);

            if (data.error) {
                throw new SubtitleFetchError(data.error);
            }

            const lazilyFetchedUrl = data.subtitles?.find((t) => t.language === language)?.url;

            if (lazilyFetchedUrl === undefined) {
                throw new SubtitleFetchError('Failed to fetch subtitles for specified language');
            }

            url = lazilyFetchedUrl;
        }

        if (typeof url === 'string') {
            let bytes: ArrayBuffer;

            try {
                bytes = await fetchSubtitleBytes(url);
            } finally {
                if (localFile) {
                    URL.revokeObjectURL(url);
                }
            }

            return [
                {
                    name: `${name}.${extension}`,
                    base64: bufferToBase64(bytes),
                },
            ];
        }

        // `url` is an array

        const firstUri = url[0];
        const partExtension = firstUri.substring(firstUri.lastIndexOf('.') + 1);
        const fileName = `${name}.${partExtension}`;
        const promises = url.map((u) => fetchSubtitleBytes(u, { allowEmpty: true }));
        // They are awaited one by one: one that fails while an earlier one is pending must not become an unhandled rejection.
        promises.forEach((p) => p.catch(() => undefined));
        const tracks = [];
        let totalPromises = promises.length;
        let finishedPromises = 0;

        for (const p of promises) {
            const bytes = await p;

            ++finishedPromises;
            this._context.subtitleController.notification(
                `${fileName} (${Math.floor((finishedPromises / totalPromises) * 100)}%)`
            );

            tracks.push({
                name: fileName,
                base64: bufferToBase64(bytes),
            });
        }

        return tracks;
    }

    private async _reportError(error: string) {
        const client = await this._client();
        const themeType = await this._context.settings.getSingle('themeType');

        this._prepareShow();

        return client.updateState({
            open: true,
            isLoading: false,
            showSubSelect: true,
            error,
            themeType: themeType,
        });
    }
}
