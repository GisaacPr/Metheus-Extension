import { prefixedSettings } from '@metheus/common/settings';

/** Settings the web mirrors (`extension-settings-updated`): the mining deck, the language studied, the interface. */
export const WEB_SYNCED_SETTINGS = ['metheusTargetDeckId', 'metheusTargetLanguage', 'language'] as const;
export type WebSyncedSetting = (typeof WEB_SYNCED_SETTINGS)[number];

const ACTIVE_PROFILE_KEY = 'activeSettingsProfile';

const storageKeyFor = (setting: WebSyncedSetting, profile: string | undefined) =>
    profile === undefined ? setting : Object.keys(prefixedSettings({ [setting]: '' }, profile))[0];

type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

interface Deps {
    /** The active settings profile stored now (undefined: none). */
    activeProfile: () => Promise<string | undefined>;
    /** The raw storage.local values of these keys (no defaults). */
    readStored: (storageKeys: string[]) => Promise<Record<string, unknown>>;
}

/**
 * The web-synced settings a storage.local change touched, as the active settings profile sees them, or undefined when
 * it touched none. With a profile active the settings are stored under its prefix (`_prof_<name>_language`): watching
 * only the plain keys missed every change, and a change of the plain keys is not the active setting then. Switching
 * profiles changes all of them at once.
 */
export const webSyncedSettingsChange = async (
    changes: StorageChanges,
    deps: Deps
): Promise<Partial<Record<WebSyncedSetting, unknown>> | undefined> => {
    if (ACTIVE_PROFILE_KEY in changes) {
        // Only what the new profile has stored: its defaults or an empty deck are not a choice, and pushing them
        // overwrote the web's mining deck and study language with '' and 'en'.
        const profile = await deps.activeProfile();
        const stored = await deps.readStored(WEB_SYNCED_SETTINGS.map((setting) => storageKeyFor(setting, profile)));
        const result: Partial<Record<WebSyncedSetting, unknown>> = {};
        for (const setting of WEB_SYNCED_SETTINGS) {
            const value = stored[storageKeyFor(setting, profile)];
            if (typeof value === 'string' && value !== '') {
                result[setting] = value;
            }
        }
        return Object.keys(result).length > 0 ? result : undefined;
    }

    const touchesSetting = Object.keys(changes).some((key) =>
        WEB_SYNCED_SETTINGS.some((setting) => key === setting || key.endsWith(`_${setting}`))
    );
    if (!touchesSetting) {
        return undefined;
    }

    const profile = await deps.activeProfile();
    const result: Partial<Record<WebSyncedSetting, unknown>> = {};
    for (const setting of WEB_SYNCED_SETTINGS) {
        const storageKey = storageKeyFor(setting, profile);
        if (storageKey in changes) {
            result[setting] = changes[storageKey].newValue;
        }
    }
    return Object.keys(result).length > 0 ? result : undefined;
};
