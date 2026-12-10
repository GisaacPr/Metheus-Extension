import { useEffect, useState } from 'react';

export const useCurrentTabId = () => {
    const [currentTabId, setCurrentTabId] = useState<number>();

    useEffect(() => {
        const fetchCurrentTab = async () => {
            try {
                let tabs = await browser.tabs.query({ active: true, currentWindow: true });
                if (tabs.length === 0) {
                    tabs = await browser.tabs.query({ active: true, lastFocusedWindow: true });
                }
                if (tabs.length > 0 && tabs[0].id !== undefined) {
                    setCurrentTabId(tabs[0].id);
                }
            } catch (e) {
                console.error('[useCurrentTabId] Failed to query active tab', e);
            }
        };

        void fetchCurrentTab();
    }, []);

    useEffect(() => {
        const listener = (info: { tabId: number; windowId: number }) => setCurrentTabId(info.tabId);
        browser.tabs.onActivated.addListener(listener);
        return () => browser.tabs.onActivated.removeListener(listener);
    }, []);

    return currentTabId;
};
