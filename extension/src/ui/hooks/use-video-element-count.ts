import { VideoTabModel } from '@metheus/common';
import { ChromeExtension } from '@metheus/common/app';
import { useEffect, useState } from 'react';

export const useVideoElementCount = ({
    extension,
    currentTabId,
}: {
    extension: ChromeExtension;
    currentTabId?: number;
}) => {
    const [videoElementCount, setVideoElementCount] = useState<number>(0);

    useEffect(() => {
        if (currentTabId === undefined) {
            return;
        }

        const countInCurrentTab = (tabs: VideoTabModel[]) =>
            tabs.filter((t) => t.id === currentTabId && t.subscribed).length;

        if (extension.tabs !== undefined) {
            setVideoElementCount(countInCurrentTab(extension.tabs));
        }

        return extension.subscribeTabs((tabs) => {
            setVideoElementCount(countInCurrentTab(tabs));
        });
    }, [extension, currentTabId]);

    return videoElementCount;
};
