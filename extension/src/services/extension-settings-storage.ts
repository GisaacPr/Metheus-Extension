import {
    AsbplayerSettings,
    SettingsStorage,
    unprefixedSettings,
    prefixedSettings,
    defaultSettings,
    Profile,
} from '@metheus/common/settings';

const activeProfileKey = 'activeSettingsProfile';
const profilesKey = 'settingsProfiles';

/**
 * Settings of the browser, not of a settings profile: the Metheus account the extension holds. Per profile, switching
 * profiles switched the account the background believes it holds, and the next handshake wiped the replica, the
 * backpack and the stats as if another account had signed in. Stored unprefixed.
 *
 * Older versions stored it in the active profile, and the unprefixed value could be a stale one left by the default
 * profile: the first read after the upgrade takes the active profile's value (when not empty) as the global one, once
 * (`globalSettingsMigrated`). After that, other profiles' old values are ignored.
 */
const GLOBAL_SETTINGS_KEYS: ReadonlySet<string> = new Set(['metheusUserId']);
const globalSettingsMigratedKey = 'globalSettingsMigrated';

const isPresent = (value: unknown) => value !== undefined && value !== null && value !== '';

const splitGlobal = (settings: Partial<AsbplayerSettings>) => {
    const global: Record<string, any> = {};
    const profile: Record<string, any> = {};
    for (const [key, value] of Object.entries(settings)) {
        (GLOBAL_SETTINGS_KEYS.has(key) ? global : profile)[key] = value;
    }
    return { global, profile: profile as Partial<AsbplayerSettings> };
};

export interface StorageArea {
    set(items: { [key: string]: any }): Promise<void>;

    remove(keys: string | string[]): Promise<void>;

    get(keys?: string | string[] | { [key: string]: any } | null): Promise<{ [key: string]: any }>;

    clear(): Promise<void>;
}

export class ExtensionSettingsStorage implements SettingsStorage {
    private readonly _storage: StorageArea;
    private _globalSettingsMigrated = false;

    constructor(storage?: StorageArea) {
        this._storage = storage ?? browser.storage.local;
    }

    async get(keysAndDefaults: Partial<AsbplayerSettings>) {
        const activeProfile = await this.activeProfile();

        if (activeProfile === undefined) {
            if (Object.keys(splitGlobal(keysAndDefaults).global).length > 0) {
                await this._migrateGlobalSettings(undefined);
            }
            return await this._storage.get(keysAndDefaults);
        }

        const { global, profile } = splitGlobal(keysAndDefaults);
        const result: Record<string, any> =
            Object.keys(profile).length === 0
                ? {}
                : unprefixedSettings(
                      await this._storage.get(prefixedSettings(profile, activeProfile.name)),
                      activeProfile.name
                  );
        const globalKeys = Object.keys(global);

        if (globalKeys.length > 0) {
            await this._migrateGlobalSettings(activeProfile);
            const stored = await this._storage.get(globalKeys);
            for (const key of globalKeys) {
                result[key] = isPresent(stored[key]) ? stored[key] : global[key];
            }
        }

        return result;
    }

    async set(settings: Partial<AsbplayerSettings>) {
        const activeProfile = await this.activeProfile();
        const { global, profile } = splitGlobal(settings);
        // A global value written now is the current one: no older profile value may replace it later.
        const migrated = Object.keys(global).length > 0 ? { [globalSettingsMigratedKey]: true } : {};

        if (activeProfile === undefined) {
            await this._storage.set({ ...settings, ...migrated });
        } else {
            await this._storage.set({ ...global, ...migrated, ...prefixedSettings(profile, activeProfile.name) });
        }

        if (Object.keys(migrated).length > 0) {
            this._globalSettingsMigrated = true;
        }
    }

    /** Once: the active profile's value of each global setting (from an older version) becomes the global one. */
    private async _migrateGlobalSettings(activeProfile: Profile | undefined) {
        if (this._globalSettingsMigrated) {
            return;
        }

        const globalKeys = [...GLOBAL_SETTINGS_KEYS];
        const legacyKeys =
            activeProfile === undefined
                ? []
                : globalKeys.map((key) => Object.keys(prefixedSettings({ [key]: true }, activeProfile.name))[0]);
        const stored = await this._storage.get([globalSettingsMigratedKey, ...legacyKeys]);

        if (!stored[globalSettingsMigratedKey]) {
            const values: Record<string, any> = {};
            legacyKeys.forEach((legacyKey, index) => {
                if (isPresent(stored[legacyKey])) {
                    values[globalKeys[index]] = stored[legacyKey];
                }
            });
            await this._storage.set({ ...values, [globalSettingsMigratedKey]: true });
        }

        this._globalSettingsMigrated = true;
    }

    async activeProfile(): Promise<Profile | undefined> {
        const result = await this._storage.get(activeProfileKey);
        const name = result && result[activeProfileKey];

        if (name === undefined) {
            return undefined;
        }

        const profiles = await this.profiles();
        return profiles.find((p) => p.name === name);
    }

    async setActiveProfile(name: string | undefined): Promise<void> {
        if (name === undefined) {
            await this._storage.remove(activeProfileKey);
        } else {
            const profiles = await this.profiles();
            const profileExists = profiles.find((p) => p.name === name) !== undefined;

            if (!profileExists) {
                throw new Error(`Cannot set active profile to non-existant profile ${name}`);
            }

            await this._storage.set({ [activeProfileKey]: name });
        }
    }

    async profiles(): Promise<Profile[]> {
        const result = await this._storage.get({ [profilesKey]: [] });
        return result ? (result[profilesKey] ?? []) : [];
    }

    async addProfile(name: string): Promise<void> {
        const profiles = await this.profiles();
        const existing = profiles.find((p) => p.name === name);

        if (existing !== undefined) {
            // Never overwrite the values of a profile that already exists.
            return;
        }

        profiles.push({ name });

        await this._storage.set({ [profilesKey]: profiles });
        const initialValues = await this._storage.get(Object.keys(defaultSettings));
        await this._storage.set(prefixedSettings(initialValues, name));
    }

    async removeProfile(name: string): Promise<void> {
        const profiles = await this.profiles();
        const activeProfile = await this.activeProfile();

        if (name === activeProfile?.name) {
            throw new Error('Cannot remove active profile');
        }

        const newProfiles = profiles.filter((p) => p.name !== name);
        const prefixedKeys = Object.keys(prefixedSettings(defaultSettings, name));
        await this._storage.remove(prefixedKeys);
        await this._storage.set({ [profilesKey]: newProfiles });
    }

    async clear() {
        await this._storage.clear();
        this._globalSettingsMigrated = false;
    }
}
