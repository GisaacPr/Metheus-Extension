import { ExtensionSettingsStorage } from '@/services/extension-settings-storage';
import { renderPopupUi } from '@/ui/popup';
import { AsbplayerSettings, SettingsProvider } from '@metheus/common/settings';

const fetchShortcuts = () => {
    return new Promise((resolve, reject) => {
        if (browser.commands === undefined) {
            resolve({});
            return;
        }

        browser.commands.getAll((commands) => {
            const commandsObj: any = {};

            for (const c of commands) {
                if (c.name && c.shortcut) {
                    commandsObj[c.name] = c.shortcut;
                }
            }

            resolve(commandsObj);
        });
    });
};

document.addEventListener('DOMContentLoaded', async (e) => {
    const settingsProvider = new SettingsProvider(new ExtensionSettingsStorage());
    const commandsPromise = fetchShortcuts();

    // Sin caché: uno de 10 s mostraba los ajustes viejos si se cambiaban en Opciones.
    const currentSettings: AsbplayerSettings = await settingsProvider.getAll();

    const commands = await commandsPromise;
    const rootElement = document.getElementById('root')!;
    await renderPopupUi(rootElement, { currentSettings, commands });
});
