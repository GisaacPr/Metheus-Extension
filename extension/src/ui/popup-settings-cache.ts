import type { SettingsProvider } from '@metheus/common/settings';

/** Last settings read per provider: the dictionary popup renders from RAM instead of waiting on storage. */
export const _settingsSnapshots = new WeakMap<SettingsProvider, Record<string, any>>();
const _settingsReads = new WeakMap<SettingsProvider, Promise<Record<string, any>>>();

export const readPopupSettings = (
    settingsProvider: SettingsProvider,
    forceRefresh = false
): Promise<Record<string, any>> => {
    if (!forceRefresh) {
        const snapshot = _settingsSnapshots.get(settingsProvider);
        if (snapshot) {
            return Promise.resolve(snapshot);
        }

        const inFlight = _settingsReads.get(settingsProvider);
        if (inFlight) {
            return inFlight;
        }
    }

    const read = settingsProvider.getAll().then(
        (settings) => {
            const snapshot = settings as Record<string, any>;
            _settingsSnapshots.set(settingsProvider, snapshot);
            return snapshot;
        },
        (error) => {
            // Never keep a failed read: it would be handed to every later popup and the popup would never render.
            if (_settingsReads.get(settingsProvider) === read) {
                _settingsReads.delete(settingsProvider);
            }
            throw error;
        }
    );
    _settingsReads.set(settingsProvider, read);
    return read;
};
