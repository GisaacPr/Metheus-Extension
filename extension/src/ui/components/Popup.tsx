import Grid from '@mui/material/Grid';
import { AsbplayerSettings, Profile, chromeCommandBindsToKeyBinds } from '@metheus/common/settings';
import SettingsForm from '@metheus/common/components/SettingsForm';
import PanelIcon from '@metheus/common/components/PanelIcon';
import LaunchIcon from '@mui/icons-material/Launch';
import YouTubeIcon from '@mui/icons-material/YouTube';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import Tooltip from '@mui/material/Tooltip';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import ButtonGroup from '@mui/material/ButtonGroup';
import { useTranslation } from 'react-i18next';
import { useLocalFontFamilies } from '@metheus/common/hooks';

import { useSupportedLanguages } from '../hooks/use-supported-languages';
import { useI18n } from '../hooks/use-i18n';
import { isMobile } from 'react-device-detect';
import { isFirefoxBuild } from '../../services/build-flags';
import { useTheme } from '@mui/material/styles';

import { settingsPageConfigs } from '@/services/pages';
import Stack from '@mui/material/Stack';
import Paper from '@mui/material/Paper';
import { SettingsProvider } from '@metheus/common/settings';
import { getMetheusDictionaryService, SUPPORTED_LANGUAGES } from '../../services/metheus-dictionary';
import { useOutboxStatus } from '../hooks/use-outbox-status';
import { useBridgeConnection } from '../hooks/use-bridge-connection';
import { useStoredVocabulary } from '../hooks/use-stored-vocabulary';
import Typography from '@mui/material/Typography';

const SUPPORTED_LANGUAGE_CODES = Object.keys(SUPPORTED_LANGUAGES);

interface Props {
    settings: AsbplayerSettings;
    commands: any;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    onOpenApp: () => void;
    onOpenSidePanel: () => void;
    onSendYoutubeToWeb: () => void;
    canSendYoutubeToWeb: boolean;
    onOpenExtensionShortcuts: () => void;
    profiles: Profile[];
    activeProfile?: string;
    onNewProfile: (name: string) => void;
    onRemoveProfile: (name: string) => void;
    onSetActiveProfile: (name: string | undefined) => void;
    settingsProvider: SettingsProvider;
    isUnsupportedSite?: boolean;
    isActivating?: boolean;
    isActivated?: boolean;
    scriptsRegistered?: boolean;
    onActivatePage?: () => void;
}

// Fingers need 44px on touch devices; with a mouse the compact 36px keeps the popup short.
const touchTarget = { minHeight: isMobile ? 44 : 36 };

const Popup = ({
    settings,
    commands,
    onOpenApp,
    onOpenSidePanel,
    onSendYoutubeToWeb,
    canSendYoutubeToWeb,
    onSettingsChanged,
    onOpenExtensionShortcuts,
    settingsProvider,
    isUnsupportedSite,
    isActivating,
    scriptsRegistered,
    onActivatePage,
    ...profilesContext
}: Props) => {
    const { t } = useTranslation();
    const { initialized: i18nInitialized } = useI18n({ language: settings.language });

    const handleUnlockLocalFonts = useCallback(() => {
        browser.tabs.create({
            url: `${browser.runtime.getURL('/options.html')}#subtitle-appearance`,
            active: true,
        });
    }, []);
    const { supportedLanguages } = useSupportedLanguages();
    const { localFontsAvailable, localFontsPermission, localFontFamilies } = useLocalFontFamilies();
    const theme = useTheme();

    // Dictionary Management Logic (same approach as SettingsPage)
    const [installedDictionaries, setInstalledDictionaries] = useState<Record<string, boolean>>({});
    const [downloadingDictionaries, setDownloadingDictionaries] = useState<Record<string, number>>({});
    const dictionaryService = useMemo(() => getMetheusDictionaryService(settingsProvider), [settingsProvider]);

    // Sync Status Logic: counted from storage and kept current from its events (no copy of the replica here).
    const { knownWordCounts, pendingWords: pendingSyncCount, decks } = useStoredVocabulary(SUPPORTED_LANGUAGE_CODES);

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
                setDownloadingDictionaries((prev) => {
                    const next = { ...prev };
                    delete next[langCode];
                    return next;
                });
            } catch (error) {
                console.error(`Failed to delete dictionary for ${langCode}`, error);
            }
        },
        [dictionaryService]
    );

    const outboxStatus = useOutboxStatus();
    const bridgeConnection = useBridgeConnection();

    if (!i18nInitialized) {
        return null;
    }

    // Connected = a Metheus page answered the handshake and is still open.
    const isConnected = bridgeConnection.connected;
    const pendingCards = outboxStatus.pending;

    return (
        <Paper>
            <Stack direction="column" spacing={1.5} sx={{ padding: theme.spacing(1.5) }}>
                {isUnsupportedSite && !scriptsRegistered && (
                    <Button
                        variant="contained"
                        fullWidth
                        onClick={onActivatePage}
                        disabled={isActivating}
                        sx={{
                            fontWeight: 700,
                            fontSize: '0.9rem',
                            py: 1.5,
                            bgcolor: '#f59e0b',
                            color: '#000',
                            '&:hover': { bgcolor: '#d97706' },
                        }}
                    >
                        {isActivating
                            ? t('action.activating', { defaultValue: 'Activating…' })
                            : t('action.activatePage', { defaultValue: 'Activate Metheus on this page' })}
                    </Button>
                )}
                {isUnsupportedSite && (
                    <Typography variant="caption" color="text.secondary">
                        {t('action.unsupportedSiteHint', {
                            defaultValue:
                                'On this site Metheus colors the page text. Subtitles over videos work on YouTube, Netflix and the other supported streaming sites.',
                        })}
                    </Typography>
                )}
                {pendingCards > 0 && (
                    <Stack direction="row" spacing={1} alignItems="center" role="status">
                        <Typography variant="body2" sx={{ flexGrow: 1 }}>
                            {t('action.pendingCards', {
                                defaultValue: 'Pending cards: {{count}}. Open Metheus to save them.',
                                count: pendingCards,
                            })}
                        </Typography>
                        <Button size="small" variant="outlined" onClick={onOpenApp} sx={touchTarget}>
                            {t('action.openMetheus', { defaultValue: 'Open Metheus' })}
                        </Button>
                    </Stack>
                )}
                <ButtonGroup
                    fullWidth
                    color="primary"
                    orientation="horizontal"
                    sx={{ '& .MuiButton-root': touchTarget }}
                >
                    {isConnected ? (
                        <Button variant="contained" color="primary" startIcon={<LaunchIcon />} onClick={onOpenApp}>
                            {t('action.connected', { defaultValue: 'Connected' })}
                        </Button>
                    ) : settings.metheusUserId ? (
                        // Signed in, no Metheus tab open: nothing is wrong (cards wait in the outbox), so no red.
                        <Button variant="contained" color="primary" startIcon={<LaunchIcon />} onClick={onOpenApp}>
                            {t('action.openMetheus', { defaultValue: 'Open Metheus' })}
                        </Button>
                    ) : (
                        <Tooltip
                            title={t('action.connectInfo', {
                                defaultValue: 'Connect to enable cards, word coloring, and progress sync.',
                            })}
                            placement="top"
                        >
                            <Button
                                variant="contained"
                                color="error"
                                startIcon={<LaunchIcon />}
                                onClick={onOpenApp}
                                sx={{
                                    color: '#000',
                                    '&:hover': { color: '#000' },
                                }}
                            >
                                {t('action.disconnected', { defaultValue: 'Disconnected' })}
                            </Button>
                        </Tooltip>
                    )}
                    {!isMobile && !isFirefoxBuild && (
                        <Button variant="contained" color="primary" startIcon={<PanelIcon />} onClick={onOpenSidePanel}>
                            {t('action.openSidePanel')}
                        </Button>
                    )}
                    <Tooltip
                        title={
                            canSendYoutubeToWeb
                                ? t('action.sendYoutubeToWebInfo', {
                                      defaultValue: 'Send the current YouTube subtitle to the web app for study.',
                                  })
                                : t('action.sendYoutubeToWebDisabled', {
                                      defaultValue: 'Open a YouTube video to send its subtitles to the web app.',
                                  })
                        }
                        placement="top"
                    >
                        <Button
                            variant={canSendYoutubeToWeb ? 'contained' : 'outlined'}
                            color="primary"
                            startIcon={<YouTubeIcon />}
                            onClick={onSendYoutubeToWeb}
                            disabled={!canSendYoutubeToWeb}
                            sx={{
                                whiteSpace: 'normal',
                                lineHeight: 1.1,
                                textAlign: 'center',
                                py: 0.75,
                                '&.Mui-disabled': { pointerEvents: 'auto' },
                            }}
                        >
                            {t('action.sendYoutubeToWeb', { defaultValue: 'Send to Web' })}
                            <HelpOutlineIcon
                                fontSize="small"
                                aria-hidden
                                sx={{ marginInlineStart: 0.25, opacity: 0.6 }}
                            />
                        </Button>
                    </Tooltip>
                </ButtonGroup>
                <Grid
                    item
                    style={{
                        height: isMobile ? 'auto' : 390,
                    }}
                >
                    <SettingsForm
                        heightConstrained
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
                        forceVerticalTabs={false}
                        chromeKeyBinds={chromeCommandBindsToKeyBinds(commands)}
                        settings={settings}
                        pageConfigs={settingsPageConfigs}
                        localFontsAvailable={localFontsAvailable}
                        localFontsPermission={localFontsPermission}
                        localFontFamilies={localFontFamilies}
                        supportedLanguages={supportedLanguages}
                        onSettingsChanged={onSettingsChanged}
                        onOpenChromeExtensionShortcuts={onOpenExtensionShortcuts}
                        onUnlockLocalFonts={handleUnlockLocalFonts}
                        // Dictionary Props passed down
                        installedDictionaries={installedDictionaries}
                        downloadingDictionaries={downloadingDictionaries}
                        onManageDictionary={handleManageDictionary}
                        onDeleteDictionary={handleDeleteDictionary}
                        pendingSyncCount={pendingSyncCount}
                        knownWordCounts={knownWordCounts}
                        decks={decks}
                    />
                </Grid>
            </Stack>
        </Paper>
    );
};

export default Popup;
