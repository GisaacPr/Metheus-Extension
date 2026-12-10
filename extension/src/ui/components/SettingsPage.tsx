import { CardModel } from '@metheus/common';
import { useCallback, useMemo, useState, useEffect } from 'react';
import { makeStyles } from '@mui/styles';
import { useTranslation } from 'react-i18next';
import SettingsForm from '@metheus/common/components/SettingsForm';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import { useCommandKeyBinds } from '../hooks/use-command-key-binds';
import { useLocalFontFamilies } from '@metheus/common/hooks';
import { useI18n } from '../hooks/use-i18n';
import Paper from '@mui/material/Paper';
import { useSupportedLanguages } from '../hooks/use-supported-languages';
import { isFirefoxBuild } from '../../services/build-flags';
import { AsbplayerSettings, testCard } from '@metheus/common/settings';
import { type Theme } from '@mui/material/styles';
import { settingsPageConfigs } from '@/services/pages';
// import { OfflineDictionaryManager } from './OfflineDictionaryManager'; // REMOVED
import { SettingsProvider } from '@metheus/common/settings';
import { getMetheusDictionaryService, SUPPORTED_LANGUAGES } from '../../services/metheus-dictionary';
import { useStoredVocabulary } from '../hooks/use-stored-vocabulary';

const SUPPORTED_LANGUAGE_CODES = Object.keys(SUPPORTED_LANGUAGES);

const useStyles = makeStyles<Theme>((theme) => ({
    root: {
        '& .MuiPaper-root': {
            height: '100vh',
        },
    },
    content: {
        maxHeight: '100%',
    },
}));

interface Props {
    settings: AsbplayerSettings;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    inTutorial?: boolean;
    settingsProvider: SettingsProvider;
}

const extensionTestCard: () => Promise<CardModel> = () => {
    return testCard({
        imageUrl: browser.runtime.getURL('/assets/test-card.jpeg'),
        audioUrl: browser.runtime.getURL('/assets/test-card.mp3'),
    });
};

const SettingsPage = ({ settings, inTutorial, onSettingsChanged, settingsProvider }: Props) => {
    const { t } = useTranslation();
    const anki = undefined;
    const classes = useStyles();

    const {
        updateLocalFontsPermission,
        updateLocalFonts,
        localFontsAvailable,
        localFontsPermission,
        localFontFamilies,
    } = useLocalFontFamilies();

    const handleUnlockLocalFonts = useCallback(() => {
        updateLocalFontsPermission();
        updateLocalFonts();
    }, [updateLocalFontsPermission, updateLocalFonts]);

    const commands = useCommandKeyBinds();

    const handleOpenExtensionShortcuts = useCallback(() => {
        browser.tabs.create({ active: true, url: 'chrome://extensions/shortcuts' });
    }, []);

    const { initialized: i18nInitialized } = useI18n({ language: settings?.language ?? 'en' });
    const section = useMemo(() => {
        if (location.hash && location.hash.startsWith('#')) {
            return location.hash.substring(1, location.hash.length);
        }

        return undefined;
    }, []);
    const { supportedLanguages } = useSupportedLanguages();

    // Dictionary Management Logic
    const [installedDictionaries, setInstalledDictionaries] = useState<Record<string, boolean>>({});
    const [downloadingDictionaries, setDownloadingDictionaries] = useState<Record<string, number>>({});
    const dictionaryService = useMemo(() => getMetheusDictionaryService(settingsProvider), [settingsProvider]);

    // Sync Status Logic: counted from storage and kept current from its events (no copy of the replica here).
    const { knownWordCounts, pendingWords: pendingSyncCount, decks } = useStoredVocabulary(SUPPORTED_LANGUAGE_CODES);

    // Check status on mount
    useEffect(() => {
        const checkStatus = async () => {
            const installed: Record<string, boolean> = {};
            const downloading: Record<string, number> = {};
            try {
                const statuses = await dictionaryService.getAllLanguageStatuses();
                for (const [lang, state] of Object.entries(statuses)) {
                    installed[lang] = state.isDownloaded;
                    if (state.isDownloading) {
                        downloading[lang] = state.progress;
                    }
                }
            } catch (e) {
                console.error('Failed to check dictionary statuses', e);
            }
            setInstalledDictionaries(installed);
            setDownloadingDictionaries(downloading);
        };

        checkStatus();
    }, [dictionaryService]);

    useEffect(() => {
        const listener = (message: any) => {
            if (message?.type !== 'METHEUS_DICTIONARY_DOWNLOAD_PROGRESS' || !message.language) {
                return;
            }

            const lang = String(message.language);
            const progress = typeof message.progress === 'number' ? Math.round(message.progress) : 0;
            const isDownloading = !!message.isDownloading;
            const isDownloaded = !!message.isDownloaded || progress >= 100;

            setInstalledDictionaries((prev) => ({ ...prev, [lang]: isDownloaded }));
            setDownloadingDictionaries((prev) => {
                const next = { ...prev };
                if (isDownloading) {
                    next[lang] = Math.max(0, Math.min(100, progress));
                } else {
                    delete next[lang];
                }
                return next;
            });
        };

        browser.runtime.onMessage.addListener(listener);
        return () => browser.runtime.onMessage.removeListener(listener);
    }, []);

    const handleManageDictionary = useCallback(
        async (langCode: string) => {
            // If already downloading or installed, ignore
            if (downloadingDictionaries[langCode] !== undefined || installedDictionaries[langCode]) {
                return;
            }

            try {
                setDownloadingDictionaries((prev) => ({ ...prev, [langCode]: 0 }));
                await dictionaryService.downloadLanguage(langCode);
            } catch (error) {
                console.error(`Failed to download dictionary for ${langCode}`, error);
                setDownloadingDictionaries((prev) => {
                    const next = { ...prev };
                    delete next[langCode];
                    return next;
                });
            }
        },
        [downloadingDictionaries, installedDictionaries, dictionaryService]
    );

    const handleDeleteDictionary = useCallback(
        async (langCode: string) => {
            try {
                await dictionaryService.deleteLanguage(langCode);
                setInstalledDictionaries((prev) => ({ ...prev, [langCode]: false }));
            } catch (error) {
                console.error(`Failed to delete dictionary for ${langCode}`, error);
            }
        },
        [dictionaryService]
    );

    if (!settings || !commands || !i18nInitialized) {
        return null;
    }

    return (
        <Paper square style={{ height: '100vh' }}>
            <Dialog open={true} maxWidth="md" fullWidth className={classes.root} onClose={() => {}}>
                <DialogTitle>{t('settings.title')}</DialogTitle>
                <DialogContent className={classes.content}>
                    <SettingsForm
                        anki={anki}
                        extensionInstalled
                        extensionVersion={browser.runtime.getManifest().version}
                        extensionSupportsAppIntegration
                        extensionSupportsOverlay
                        extensionSupportsSidePanel={!isFirefoxBuild}
                        extensionSupportsOrderableAnkiFields
                        extensionSupportsSubtitlesWidthSetting
                        extensionSupportsPauseOnHover
                        extensionSupportsExportCardBind
                        extensionSupportsPageSettings
                        chromeKeyBinds={commands}
                        onOpenChromeExtensionShortcuts={handleOpenExtensionShortcuts}
                        onSettingsChanged={onSettingsChanged}
                        settings={settings}
                        pageConfigs={settingsPageConfigs}
                        localFontsAvailable={localFontsAvailable}
                        localFontsPermission={localFontsPermission}
                        localFontFamilies={localFontFamilies}
                        supportedLanguages={supportedLanguages}
                        onUnlockLocalFonts={handleUnlockLocalFonts}
                        scrollToId={section}
                        inTutorial={inTutorial}
                        showSettingsBackup
                        testCard={extensionTestCard}
                        // Dictionary Props passed down
                        installedDictionaries={installedDictionaries}
                        downloadingDictionaries={downloadingDictionaries}
                        onManageDictionary={handleManageDictionary}
                        onDeleteDictionary={handleDeleteDictionary}
                        pendingSyncCount={pendingSyncCount}
                        knownWordCounts={knownWordCounts}
                        decks={decks}
                    />
                </DialogContent>
            </Dialog>
        </Paper>
    );
};

export default SettingsPage;
