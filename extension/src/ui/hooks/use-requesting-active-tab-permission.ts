import { useEffect, useState } from 'react';
import { getTabRequestingActiveTabPermission } from '../../services/active-tab-permission-request';

interface Tab {
    tabId: number;
    src: string;
}

export const useRequestingActiveTabPermission = () => {
    const [requestingActiveTabPermission, setRequestingActiveTabPermission] = useState<boolean>();
    const [tabRequestingActiveTabPermission, setTabRequestingActiveTabPermission] = useState<Tab>();
    useEffect(() => {
        const init = async () => {
            const tabRequestingActiveTabPermission = await getTabRequestingActiveTabPermission();

            if (tabRequestingActiveTabPermission === undefined) {
                setRequestingActiveTabPermission(false);
            } else {
                const currentTabs = await browser.tabs.query({ active: true, currentWindow: true });

                if (currentTabs.length > 0 && currentTabs[0].id === tabRequestingActiveTabPermission.tabId) {
                    setRequestingActiveTabPermission(true);
                    setTabRequestingActiveTabPermission(tabRequestingActiveTabPermission);
                } else {
                    setRequestingActiveTabPermission(false);
                }
            }
        };

        // The popup renders nothing until this settles: a failure must not leave it blank.
        init().catch((e) => {
            console.error('[Popup] Failed to check the active tab permission request', e);
            setRequestingActiveTabPermission(false);
        });
    }, []);

    return { requestingActiveTabPermission, tabRequestingActiveTabPermission };
};
