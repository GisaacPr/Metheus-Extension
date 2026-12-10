import { useEffect } from 'react';

const refreshIntervalMs = 5000;

/**
 * Refreshes the YouTube transfer candidate once and, if there is one, keeps refreshing it every 5 s and on tab
 * activation/update until unmounted (or until `refresh` changes).
 *
 * If the effect is cleaned up before the first refresh resolves, nothing is installed.
 */
export const useYoutubeTransferCandidatePolling = (refresh: () => Promise<unknown>) => {
    useEffect(() => {
        let cancelled = false;
        let cleanup: (() => void) | undefined;

        void refresh().then((candidate) => {
            if (cancelled || !candidate) return;

            const intervalId = window.setInterval(() => {
                void refresh();
            }, refreshIntervalMs);

            const onTabActivated = () => void refresh();
            const onTabUpdated = () => void refresh();

            browser.tabs.onActivated.addListener(onTabActivated);
            browser.tabs.onUpdated.addListener(onTabUpdated);

            cleanup = () => {
                window.clearInterval(intervalId);
                browser.tabs.onActivated.removeListener(onTabActivated);
                browser.tabs.onUpdated.removeListener(onTabUpdated);
            };
        });

        return () => {
            cancelled = true;
            cleanup?.();
        };
    }, [refresh]);
};
