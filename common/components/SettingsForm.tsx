import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { type CreateCSSProperties, makeStyles } from '@mui/styles';
import { useTheme } from '@mui/material/styles';
import Box from '@mui/material/Box';
import { type Theme } from '@mui/material';
import { CardModel } from '@metheus/common';
import { AsbplayerSettings, PageConfig, PageSettings } from '@metheus/common/settings';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
// import { Anki } from '../anki';
import useMediaQuery from '@mui/material/useMediaQuery';
import { TutorialStep } from './settings-model';
import SubtitleAppearanceSettingsTab from './SubtitleAppearanceSettingsTab';
import StreamingVideoSettingsTab from './StreamingVideoSettingsTab';
import MetheusSettingsTab from './MetheusSettingsTab';
import InformationSettingsTab from './InformationSettingsTab';
import SettingsBackup from './SettingsBackup';

interface StylesProps {
    smallScreen: boolean;
    heightConstrained?: boolean;
}

const useStyles = makeStyles<Theme, StylesProps>((theme) => ({
    root: ({ smallScreen }) => {
        let styles: any = {
            maxHeight: '100%',
            height: 'calc(100% - 48px)',
        };

        if (!smallScreen) {
            styles = { ...styles, flexGrow: 1, display: 'flex', height: '100%' };
        }

        return styles;
    },
    tabs: ({ smallScreen, heightConstrained }) => {
        let buttonStyles: React.CSSProperties = {
            paddingInlineStart: 0,
            paddingInlineEnd: theme.spacing(1),
        };
        if (heightConstrained) {
            buttonStyles = { ...buttonStyles, minHeight: 38, fontSize: 12 };
        }
        let styles: CreateCSSProperties<StylesProps> = {
            '& .MuiButtonBase-root': buttonStyles,
            '& .MuiTab-root': {
                minWidth: 120,
                // A long single word broke out of the tab ("Erscheinungsbild" in German) and lost its first letters.
                hyphens: 'auto',
                overflowWrap: 'break-word',
            },
            '& .MuiTabs-scroller': {
                height: '100%',
            },
            '& .MuiTabs-flexContainer': {
                height: '100%',
            },
        };

        if (!smallScreen) {
            // As wide as the longest label (up to 160, see maxWidth below): 120 in English, a bit more in German.
            styles = { ...styles, minWidth: 120, width: 'max-content', flexShrink: 0 };
        }

        return styles;
    },
    tabsFlexContainer: ({ smallScreen }) => {
        if (!smallScreen) {
            return {
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
            };
        }
        return {};
    },

    formGroup: {
        '& .MuiTextField-root': {
            marginTop: theme.spacing(1),
            marginBottom: theme.spacing(1),
        },
    },
    subtitleSetting: {
        '& .MuiTextField-root': {
            marginTop: theme.spacing(1),
            marginBottom: theme.spacing(1),
        },
    },
    subtitlePreview: {
        backgroundImage: `linear-gradient(45deg, ${theme.palette.action.disabledBackground} 25%, transparent 25%), linear-gradient(-45deg, ${theme.palette.action.disabledBackground} 25%, transparent 25%), linear-gradient(45deg, transparent 75%, ${theme.palette.action.disabledBackground} 75%), linear-gradient(-45deg, transparent 75%,${theme.palette.action.disabledBackground} 75%)`,
        backgroundSize: '20px 20px',
        backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0px',
        marginTop: theme.spacing(1),
        marginBottom: theme.spacing(1),
        maxWidth: '100%',
        padding: 10,
    },
    subtitlePreviewInput: {
        border: 'none',
        width: '100%',
        textAlign: 'center',
        backgroundColor: 'rgba(0,0,0,0)',
        '&:focus': {
            outline: 'none',
        },
    },
    switchLabel: {
        justifyContent: 'space-between',
        marginLeft: 0,
        marginRight: -8,
    },
    verticallyCentered: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
    },
}));

type TabsOrientation = 'horizontal' | 'vertical';

interface PanelStyleProps {
    tabsOrientation: TabsOrientation;
}

const usePanelStyles = makeStyles<Theme, PanelStyleProps>((theme: Theme) => ({
    panel: ({ tabsOrientation }) => ({
        // Logical sides: with the interface mirrored (Arabic) the gap to the tabs moves with them.
        paddingInlineStart: tabsOrientation === 'horizontal' ? theme.spacing(1) : theme.spacing(2),
        paddingInlineEnd: theme.spacing(1),
        paddingTop: tabsOrientation === 'horizontal' ? theme.spacing(1) : 0,
        overflowY: 'scroll',
        maxHeight: '100%',
        height: '100%',
        width: '100%',
    }),
}));

interface TabPanelProps {
    children?: React.ReactNode;
    index: any;
    value: any;
    tabsOrientation: TabsOrientation;
}

const TabPanel = React.forwardRef<HTMLDivElement, TabPanelProps>(function TabPanel(
    { children, value, index, tabsOrientation, ...other }: TabPanelProps,
    ref
) {
    const classes = usePanelStyles({ tabsOrientation });
    return (
        <Box ref={ref} className={classes.panel} hidden={value !== index} {...other}>
            {value === index && children}
        </Box>
    );
});

type TabName =
    | 'anki-settings'
    | 'mining-settings'
    | 'dictionary'
    | 'subtitle-appearance'
    | 'keyboard-shortcuts'
    | 'streaming-video'
    | 'misc-settings';

interface SettingsFormPageConfig extends PageConfig {
    faviconUrl: string;
}

export type PageConfigMap = { [K in keyof PageSettings]: SettingsFormPageConfig };

interface Props {
    anki?: any; // Made optional/any to easier removal
    extensionInstalled: boolean;
    extensionVersion?: string;
    extensionSupportsAppIntegration: boolean;
    extensionSupportsOverlay: boolean;
    extensionSupportsSidePanel: boolean;
    extensionSupportsOrderableAnkiFields: boolean;
    extensionSupportsSubtitlesWidthSetting: boolean;
    extensionSupportsPauseOnHover: boolean;
    extensionSupportsExportCardBind: boolean;
    extensionSupportsPageSettings: boolean;
    insideApp?: boolean;
    appVersion?: string;
    settings: AsbplayerSettings;
    pageConfigs?: PageConfigMap;
    scrollToId?: string;
    chromeKeyBinds: { [key: string]: string | undefined };
    localFontsAvailable: boolean;
    localFontsPermission?: PermissionState;
    localFontFamilies: string[];
    supportedLanguages: string[];
    forceVerticalTabs?: boolean;
    inTutorial?: boolean;
    /** Export, import and reset of the settings. Off in the popup: choosing a file closes it before it can answer. */
    showSettingsBackup?: boolean;
    heightConstrained?: boolean;
    testCard?: () => Promise<CardModel>;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    onOpenChromeExtensionShortcuts: () => void;
    onUnlockLocalFonts: () => void;

    // Dictionary Props
    installedDictionaries?: Record<string, boolean>;
    downloadingDictionaries?: Record<string, number>;
    onManageDictionary?: (langCode: string) => void;
    onDeleteDictionary?: (langCode: string) => void;
    pendingSyncCount?: number;
    knownWordCounts?: Record<string, number>;
    decks?: { id: string; name: string }[];
}

export default function SettingsForm({
    anki,
    settings,
    pageConfigs,
    extensionInstalled,
    extensionVersion,
    extensionSupportsAppIntegration,
    extensionSupportsOverlay,
    extensionSupportsSidePanel,
    extensionSupportsOrderableAnkiFields,
    extensionSupportsSubtitlesWidthSetting,
    extensionSupportsPauseOnHover,
    extensionSupportsExportCardBind,
    extensionSupportsPageSettings,
    insideApp,
    appVersion,
    scrollToId,
    chromeKeyBinds,
    localFontsAvailable,
    localFontsPermission,
    localFontFamilies,
    supportedLanguages,
    forceVerticalTabs,
    inTutorial,
    showSettingsBackup,
    heightConstrained,
    testCard,
    onSettingsChanged,
    onOpenChromeExtensionShortcuts,
    onUnlockLocalFonts,
    installedDictionaries,
    downloadingDictionaries,
    onManageDictionary,
    onDeleteDictionary,
    pendingSyncCount,
    knownWordCounts,
    decks,
}: Props) {
    const theme = useTheme();
    const smallScreen = useMediaQuery(theme.breakpoints.down(500)) && !forceVerticalTabs;
    const classes = useStyles({ smallScreen, heightConstrained });
    const handleSettingChanged = useCallback(
        async <K extends keyof AsbplayerSettings>(key: K, value: AsbplayerSettings[K]) => {
            onSettingsChanged({ [key]: value });
        },
        [onSettingsChanged]
    );
    const { t } = useTranslation();
    const { noteType } = settings;
    const tabIndicesById = useMemo(() => {
        const tabs = ['metheus', 'subtitle-appearance', 'keyboard-shortcuts', 'information'];

        return Object.fromEntries(tabs.map((tab, i) => [tab, i]));
    }, []);

    useEffect(() => {
        if (!scrollToId) {
            return;
        }

        if (scrollToId in tabIndicesById) {
            setTabIndex(tabIndicesById[scrollToId as TabName] || 0);
        }
    }, [scrollToId, tabIndicesById]);

    const [tabIndex, setTabIndex] = useState<number>(0);
    const tabsOrientation = smallScreen ? 'horizontal' : 'vertical';
    const [tutorialStep, setTutorialStep] = useState<TutorialStep>(TutorialStep.ankiConnect);

    useEffect(() => {
        if (tutorialStep === TutorialStep.noteType && noteType) {
            setTutorialStep(TutorialStep.ankiFields);
        }
    }, [tutorialStep, noteType]);

    const ankiPanelRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (tutorialStep === TutorialStep.testCard) {
            ankiPanelRef.current?.scrollBy({ behavior: 'smooth', top: 100000 });
        }
    }, [tutorialStep]);

    return (
        <div className={classes.root}>
            {/* HIDDEN COMPONENT TO ENFORCE DEFAULTS */}
            {extensionSupportsAppIntegration && (
                <div style={{ display: 'none' }}>
                    <StreamingVideoSettingsTab
                        settings={settings}
                        onSettingChanged={handleSettingChanged}
                        onSettingsChanged={onSettingsChanged}
                        insideApp={insideApp}
                        extensionSupportsOverlay={extensionSupportsOverlay}
                        extensionSupportsPageSettings={extensionSupportsPageSettings}
                        pageConfigs={pageConfigs}
                    />
                </div>
            )}

            <Tabs
                orientation={tabsOrientation}
                variant="scrollable"
                value={tabIndex}
                className={classes.tabs}
                scrollButtons={false}
                onChange={(event, index) => setTabIndex(index)}
                style={{
                    maxWidth: smallScreen ? '100vw' : 160,
                    marginLeft: smallScreen ? 'auto' : 0,
                    marginRight: smallScreen ? 'auto' : 0,
                }}
            >
                <Tab tabIndex={0} label={t('settings.title')} id="metheus" />
                <Tab tabIndex={1} label={t('settings.subtitleAppearance')} id="subtitle-appearance" />
                <Tab tabIndex={2} label={t('settings.keyboardShortcuts')} id="keyboard-shortcuts" />
                <Tab
                    tabIndex={3}
                    label={t('about.title', { defaultValue: t('info.details') })}
                    id="information"
                    style={{ marginTop: 'auto' }}
                />
            </Tabs>
            <TabPanel value={tabIndex} index={tabIndicesById['metheus']} tabsOrientation={tabsOrientation}>
                <MetheusSettingsTab
                    settings={settings}
                    extensionVersion={extensionVersion}
                    onSettingChanged={handleSettingChanged}
                    supportedLanguages={supportedLanguages}
                    extensionInstalled={extensionInstalled}
                    chromeKeyBinds={chromeKeyBinds}
                    extensionSupportsPauseOnHover={extensionSupportsPauseOnHover}
                    installedDictionaries={installedDictionaries}
                    downloadingDictionaries={downloadingDictionaries}
                    onManageDictionary={onManageDictionary}
                    onDeleteDictionary={onDeleteDictionary}
                    pendingSyncCount={pendingSyncCount}
                    knownWordCounts={knownWordCounts}
                    decks={decks}
                />
                {showSettingsBackup && <SettingsBackup settings={settings} onSettingsChanged={onSettingsChanged} />}
            </TabPanel>
            <TabPanel value={tabIndex} index={tabIndicesById['subtitle-appearance']} tabsOrientation={tabsOrientation}>
                <SubtitleAppearanceSettingsTab
                    settings={settings}
                    onSettingsChanged={onSettingsChanged}
                    showPreview
                    localFontsAvailable={localFontsAvailable}
                    localFontsPermission={localFontsPermission}
                    localFontFamilies={localFontFamilies}
                    onUnlockLocalFonts={onUnlockLocalFonts}
                />
            </TabPanel>
            <TabPanel value={tabIndex} index={tabIndicesById['keyboard-shortcuts']} tabsOrientation={tabsOrientation}>
                <InformationSettingsTab
                    settings={settings}
                    onSettingChanged={handleSettingChanged}
                    chromeKeyBinds={chromeKeyBinds}
                    extensionInstalled={extensionInstalled}
                    onOpenChromeExtensionShortcuts={onOpenChromeExtensionShortcuts}
                    appVersion={insideApp ? appVersion : undefined}
                    extensionVersion={extensionInstalled ? extensionVersion : undefined}
                    insideApp={insideApp}
                    view="shortcuts"
                />
            </TabPanel>
            <TabPanel value={tabIndex} index={tabIndicesById['information']} tabsOrientation={tabsOrientation}>
                <InformationSettingsTab
                    settings={settings}
                    onSettingChanged={handleSettingChanged}
                    chromeKeyBinds={chromeKeyBinds}
                    extensionInstalled={extensionInstalled}
                    onOpenChromeExtensionShortcuts={onOpenChromeExtensionShortcuts}
                    appVersion={insideApp ? appVersion : undefined}
                    extensionVersion={extensionInstalled ? extensionVersion : undefined}
                    insideApp={insideApp}
                    view="info"
                />
            </TabPanel>
        </div>
    );
}
