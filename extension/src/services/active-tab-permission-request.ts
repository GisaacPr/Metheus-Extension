const key = 'tabRequestingActiveTabPermission';

interface SavedTabData {
    tabId: number;
    url: string;
    src: string;
}

export const getTabRequestingActiveTabPermission = async () => {
    const result = await browser.storage.session.get(key);
    const savedTab = result ? (result[key] as SavedTabData | undefined) : undefined;

    if (savedTab === undefined) {
        return undefined;
    }

    const currentTabInfo = await tabInfo(savedTab.tabId);

    if (currentTabInfo === undefined || currentTabInfo.url !== savedTab.url) {
        await browser.storage.session.remove(key);
        return undefined;
    }

    return { tabId: savedTab.tabId, src: savedTab.src };
};

export const setRequestingActiveTabPermission = async (tabId: number, src: string, requesting: boolean) => {
    if (requesting) {
        const tab = await tabInfo(tabId);

        if (tab === undefined) {
            await browser.storage.session.remove(key);
        } else {
            await browser.storage.session.set({ [key]: { tabId, src, url: tab.url } });
        }
    } else {
        await browser.storage.session.remove(key);
    }
};

const tabInfo = async (tabId: number) => {
    try {
        return await browser.tabs.get(tabId);
    } catch {
        // The tab was closed: tabs.get rejects instead of returning undefined.
        return undefined;
    }
};
