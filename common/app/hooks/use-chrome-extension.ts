import { ExtensionVersionMessage } from '@metheus/common';
import { chromeCommandBindsToKeyBinds } from '@metheus/common/settings';
import ChromeExtension from '../services/chrome-extension';
import { useEffect, useState } from 'react';

const initialExtension = new ChromeExtension();
let realExtension: ChromeExtension | undefined;

const listenForVersion = (callback: (extension: ChromeExtension) => void) => {
    const versionListener = (event: MessageEvent) => {
        if (event.source !== window) {
            return;
        }

        if (event.data.sender === 'asbplayer-extension-to-player') {
            if (event.data.message.command === 'version') {
                const message = event.data.message as ExtensionVersionMessage;
                const extensionCommands = message.extensionCommands ?? {};
                const pageConfig = message.pageConfig;
                callback(
                    new ChromeExtension(message.version, chromeCommandBindsToKeyBinds(extensionCommands), pageConfig)
                );
            }
        }
    };

    window.addEventListener('message', versionListener);

    return () => {
        window.removeEventListener('message', versionListener);
    };
};

const unbindInitialListener = listenForVersion((extension) => (realExtension = extension));
type AsbplayerComponent = 'sidePanel' | 'videoPlayer' | 'application';

interface ChromeExtensionOptions {
    component: AsbplayerComponent;
}

export const useChromeExtension = ({ component }: ChromeExtensionOptions) => {
    const [extension, setExtension] = useState<ChromeExtension>(initialExtension);
    extension.sidePanel = component === 'sidePanel';
    extension.videoPlayer = component === 'videoPlayer';

    useEffect(() => {
        unbindInitialListener();

        if (realExtension) {
            initialExtension.unbind();
            setExtension(realExtension);
        } else {
            const unbindNextListener = listenForVersion((extension) => {
                initialExtension.unbind();
                setExtension(extension);
                unbindNextListener();
            });
        }
    }, []);

    return extension;
};
