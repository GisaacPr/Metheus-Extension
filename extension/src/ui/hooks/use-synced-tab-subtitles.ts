import { useEffect, useRef } from 'react';
import type {
    ExtensionToVideoCommand,
    RequestSubtitlesMessage,
    RequestSubtitlesResponse,
    VideoTabModel,
} from '@metheus/common';

const sameVideoTab = (a: VideoTabModel, b: VideoTabModel) => {
    return a.id === b.id && a.src === b.src && a.synced === b.synced && a.syncedTimestamp === b.syncedTimestamp;
};

interface TabsSource {
    subscribeTabs: (callback: (tabs: VideoTabModel[]) => void) => () => void;
}

interface Params {
    extension: TabsSource;
    currentTabId: number | undefined;
    syncedVideoTab: VideoTabModel | undefined;
    // Only used to re-subscribe when they change (same dependencies the side panel always had).
    subtitles: unknown;
    initializing: boolean;
    onSubtitlesReceived: (videoTab: VideoTabModel, response: RequestSubtitlesResponse) => void;
    onSettled: () => void;
}

/**
 * Asks the most recently synced video element of the current tab for its subtitles.
 *
 * - A rejected `tabs.sendMessage` (content script gone) is caught and still settles initialization.
 * - Responses that arrive after the effect was cleaned up (tab switched, panel unmounted) are ignored.
 * - While a request is in flight, further tab updates do not fire duplicate requests.
 */
export const useSyncedTabSubtitles = ({
    extension,
    currentTabId,
    syncedVideoTab,
    subtitles,
    initializing,
    onSubtitlesReceived,
    onSettled,
}: Params) => {
    const onSubtitlesReceivedRef = useRef(onSubtitlesReceived);
    onSubtitlesReceivedRef.current = onSubtitlesReceived;
    const onSettledRef = useRef(onSettled);
    onSettledRef.current = onSettled;

    useEffect(() => {
        if (currentTabId === undefined) {
            return;
        }

        let cancelled = false;
        let requestInFlight = false;

        const unsubscribe = extension.subscribeTabs(async (tabs) => {
            if (cancelled) {
                return;
            }

            let lastSyncedVideoTab: VideoTabModel | undefined;

            for (const t of tabs) {
                if (t.id !== currentTabId || !t.synced) {
                    continue;
                }

                if (lastSyncedVideoTab === undefined || t.syncedTimestamp! > lastSyncedVideoTab.syncedTimestamp!) {
                    lastSyncedVideoTab = t;
                }
            }

            if (
                lastSyncedVideoTab !== undefined &&
                (syncedVideoTab === undefined || !sameVideoTab(lastSyncedVideoTab, syncedVideoTab))
            ) {
                if (requestInFlight) {
                    // The pending request settles initialization when it finishes.
                    return;
                }

                const message: ExtensionToVideoCommand<RequestSubtitlesMessage> = {
                    sender: 'asbplayer-extension-to-video',
                    message: {
                        command: 'request-subtitles',
                    },
                    src: lastSyncedVideoTab.src,
                };

                requestInFlight = true;
                let response: RequestSubtitlesResponse | undefined;

                try {
                    response = (await browser.tabs.sendMessage(lastSyncedVideoTab.id, message)) as
                        | RequestSubtitlesResponse
                        | undefined;
                } catch (e) {
                    // The content script is gone (tab navigated or closed); nothing to load.
                    console.warn('[SidePanel] request-subtitles failed', e);
                } finally {
                    requestInFlight = false;
                }

                if (cancelled) {
                    return;
                }

                if (response !== undefined) {
                    onSubtitlesReceivedRef.current(lastSyncedVideoTab, response);
                }
            }

            onSettledRef.current();
        });

        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [extension, subtitles, initializing, currentTabId, syncedVideoTab]);
};
