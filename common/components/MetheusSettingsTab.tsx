import { useTranslation } from 'react-i18next';
import {
    AsbplayerSettings,
    collectKeyBindOwners,
    findKeyBindConflict,
    hoverShortcutId,
    interfaceLanguageNames,
    interfaceLanguages,
    resolveInterfaceLanguage,
    targetLanguages,
} from '@metheus/common/settings';
import Typography from '@mui/material/Typography';
import LinearProgress from '@mui/material/LinearProgress';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Select, { SelectChangeEvent } from '@mui/material/Select';
import MenuItem from '@mui/material/MenuItem';
import { Flag } from './Flag';
import { KeyBindField } from './InformationSettingsTab';
import { keyBindLabel } from './key-bind-label';
import { SegmentedControl, SettingsField, SettingsStack } from './SettingsField';

// The languages that can be learned (the ones with a dictionary), named in the interface language.
// The interface languages are another, longer list: `interfaceLanguages`.
const getSupportedLanguages = (i18nLang: string) =>
    targetLanguages.map((code) => ({
        code,
        name: new Intl.DisplayNames([i18nLang], { type: 'language' }).of(code) || code,
    }));

const iconProps = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
};

const CloudDownloadIcon = () => (
    <svg {...iconProps}>
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
);

const CheckCircleIcon = () => (
    <svg {...iconProps} stroke="#22c55e">
        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
        <polyline points="22 4 12 14.01 9 11.01" />
    </svg>
);

const Trash2Icon = () => (
    <svg {...iconProps}>
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        <line x1="10" y1="11" x2="10" y2="17" />
        <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
);

const FlagBox = ({ code }: { code: string }) => (
    <Box sx={{ width: 24, height: 16, flexShrink: 0 }}>
        <Flag code={code} />
    </Box>
);

interface Props {
    settings: AsbplayerSettings;
    extensionVersion?: string;
    onSettingChanged: (key: keyof AsbplayerSettings, value: any) => void;
    supportedLanguages?: string[];
    extensionInstalled?: boolean;
    /** Shortcuts Chrome holds, keyed like keyBindSet: a recording must not take one of them. */
    chromeKeyBinds?: { [key: string]: string | undefined };
    extensionSupportsPauseOnHover?: boolean;
    installedDictionaries?: Record<string, boolean>;
    downloadingDictionaries?: Record<string, number>;
    onManageDictionary?: (langCode: string) => void;
    onDeleteDictionary?: (langCode: string) => void;
    pendingSyncCount?: number;
    knownWordCounts?: Record<string, number>;
    decks?: { id: string; name: string }[];
}

/** The Ajustes tab of the popup, the options page and the side panel: one label above one control, top to bottom. */
export default function MetheusSettingsTab({
    settings,
    onSettingChanged,
    extensionInstalled,
    chromeKeyBinds = {},
    installedDictionaries = {},
    downloadingDictionaries = {},
    onManageDictionary,
    onDeleteDictionary,
    knownWordCounts = {},
    decks = [],
}: Props) {
    const { t, i18n } = useTranslation();
    // Study settings show once the extension knows the account (a Metheus page answered the handshake before).
    const isConnected = !!settings.metheusUserId;
    const localizedSupportedLanguages = getSupportedLanguages(i18n.language);

    const handleThemeChange = (theme: 'light' | 'dark') => {
        onSettingChanged('themeType', theme);
        // The subtitle colors follow the theme only while the user has not picked their own.
        const themeDefaults = [
            ['#ffffff', '#000000'],
            ['#000000', '#ffffff'],
        ].some(
            ([color, bg]) =>
                settings.subtitleColor?.toLowerCase() === color &&
                settings.subtitleBackgroundColor?.toLowerCase() === bg
        );
        if (!themeDefaults) return;
        const light = theme === 'light';
        onSettingChanged('subtitleColor', light ? '#000000' : '#ffffff');
        onSettingChanged('subtitleBackgroundColor', light ? '#ffffff' : '#000000');
        onSettingChanged('subtitleShadowColor', light ? '#ffffff' : '#000000');
        onSettingChanged('subtitleShadowThickness', 3);
    };

    const handleTargetLanguageChange = (event: SelectChangeEvent<string>) => {
        const newLang = event.target.value;
        onSettingChanged('metheusTargetLanguage', newLang);
        if (onManageDictionary && !installedDictionaries[newLang] && downloadingDictionaries[newLang] === undefined) {
            onManageDictionary(newLang);
        }
    };

    // The dropdown closes when a language is picked, so the state of the dictionary of the chosen language is shown
    // outside it: without that dictionary every word looks unknown and nothing else says why.
    const targetLanguage = settings.metheusTargetLanguage || 'en';
    const targetLanguageName =
        localizedSupportedLanguages.find((l) => l.code === targetLanguage)?.name || targetLanguage;
    const targetDownloadProgress = downloadingDictionaries[targetLanguage];
    const targetIsDownloading = targetDownloadProgress !== undefined;
    // `=== false`: the status check already answered (an empty map only means it has not answered yet).
    const targetIsMissing = !targetIsDownloading && installedDictionaries[targetLanguage] === false;

    return (
        <SettingsStack>
            <SettingsField label={t('settings.theme')}>
                {(labelId) => (
                    <SegmentedControl<'light' | 'dark'>
                        labelId={labelId}
                        value={settings.themeType === 'light' ? 'light' : 'dark'}
                        options={[
                            { value: 'light', label: t('settings.themeLight') },
                            { value: 'dark', label: t('settings.themeDark') },
                        ]}
                        onChange={handleThemeChange}
                    />
                )}
            </SettingsField>

            <SettingsField label={t('settings.language')}>
                {(labelId) => (
                    <Select
                        labelId={labelId}
                        // A stored 'pt_BR' or a language we no longer ship still shows an entry of the list.
                        value={resolveInterfaceLanguage(settings.language)}
                        onChange={(event) => onSettingChanged('language', event.target.value)}
                        fullWidth
                        size="small"
                        renderValue={(selected) => (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                                <FlagBox code={selected} />
                                {interfaceLanguageNames[selected as keyof typeof interfaceLanguageNames] ?? selected}
                            </Box>
                        )}
                    >
                        {interfaceLanguages.map((code) => (
                            <MenuItem key={code} value={code} lang={code}>
                                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                                    <FlagBox code={code} />
                                    {interfaceLanguageNames[code]}
                                </Box>
                            </MenuItem>
                        ))}
                    </Select>
                )}
            </SettingsField>

            {isConnected && (
                <SettingsField label={t('settings.targetLanguage')}>
                    {(labelId) => (
                        <>
                            <Select
                                labelId={labelId}
                                value={targetLanguage}
                                onChange={handleTargetLanguageChange}
                                fullWidth
                                size="small"
                                renderValue={(selected) => (
                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                                        <FlagBox code={selected} />
                                        {localizedSupportedLanguages.find((l) => l.code === selected)?.name || selected}
                                    </Box>
                                )}
                            >
                                {localizedSupportedLanguages.map((lang) => {
                                    const isInstalled = installedDictionaries[lang.code];
                                    const downloadProgress = downloadingDictionaries[lang.code];
                                    return (
                                        <MenuItem key={lang.code} value={lang.code}>
                                            <Box
                                                sx={{ display: 'flex', alignItems: 'center', gap: 1.5, width: '100%' }}
                                            >
                                                <FlagBox code={lang.code} />
                                                <Typography variant="body2" sx={{ flexGrow: 1 }}>
                                                    {lang.name}
                                                    {knownWordCounts[lang.code] > 0 && (
                                                        <Box
                                                            component="span"
                                                            sx={{
                                                                ml: 0.75,
                                                                color: 'text.secondary',
                                                                fontSize: '0.85em',
                                                            }}
                                                        >
                                                            ({knownWordCounts[lang.code]})
                                                        </Box>
                                                    )}
                                                </Typography>
                                                <Box
                                                    sx={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        gap: 0.5,
                                                        color: 'text.secondary',
                                                    }}
                                                >
                                                    {downloadProgress !== undefined ? (
                                                        <Typography
                                                            variant="caption"
                                                            sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
                                                        >
                                                            {downloadProgress}%
                                                        </Typography>
                                                    ) : isInstalled ? (
                                                        <>
                                                            <CheckCircleIcon />
                                                            {onDeleteDictionary && (
                                                                <IconButton
                                                                    size="small"
                                                                    aria-label={`${t('action.delete')} ${lang.name}`}
                                                                    title={t('action.delete')!}
                                                                    onMouseDown={(e) => e.stopPropagation()}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        onDeleteDictionary(lang.code);
                                                                    }}
                                                                    sx={{
                                                                        color: 'inherit',
                                                                        '@media (hover: hover)': {
                                                                            '&:hover': { color: 'error.main' },
                                                                        },
                                                                    }}
                                                                >
                                                                    <Trash2Icon />
                                                                </IconButton>
                                                            )}
                                                        </>
                                                    ) : (
                                                        <CloudDownloadIcon />
                                                    )}
                                                </Box>
                                            </Box>
                                        </MenuItem>
                                    );
                                })}
                            </Select>
                            {targetIsDownloading && (
                                <Box role="status" sx={{ mt: 1 }}>
                                    <Typography variant="caption" color="text.secondary">
                                        {t('settings.dictionaryDownloading', {
                                            language: targetLanguageName,
                                            progress: targetDownloadProgress,
                                            defaultValue: 'Downloading the {{language}} dictionary… {{progress}}%',
                                        })}
                                    </Typography>
                                    <LinearProgress
                                        variant="determinate"
                                        value={targetDownloadProgress}
                                        sx={{ mt: 0.5, height: 4, borderRadius: 2, bgcolor: 'action.hover' }}
                                    />
                                </Box>
                            )}
                            {targetIsMissing && (
                                <Box
                                    role="status"
                                    sx={{ mt: 1, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}
                                >
                                    <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
                                        {t('settings.dictionaryMissing', {
                                            language: targetLanguageName,
                                            defaultValue:
                                                'The {{language}} dictionary is not downloaded, so words show as unknown.',
                                        })}
                                    </Typography>
                                    {onManageDictionary && (
                                        <Button
                                            size="small"
                                            variant="outlined"
                                            onClick={() => onManageDictionary(targetLanguage)}
                                        >
                                            {t('settings.dictionaryDownload', { defaultValue: 'Download' })}
                                        </Button>
                                    )}
                                </Box>
                            )}
                        </>
                    )}
                </SettingsField>
            )}

            {isConnected && (
                // Recorded like the other shortcuts: as free text every keystroke was saved and "Ctrl + K" never worked.
                <KeyBindField
                    stacked
                    label={keyBindLabel(t, hoverShortcutId)}
                    keys={(settings.metheusGlobalHoverShortcut || 'ctrl+d').toLowerCase()}
                    boundViaChrome={false}
                    findConflict={(keys) => {
                        const owner = findKeyBindConflict(
                            keys,
                            hoverShortcutId,
                            collectKeyBindOwners({
                                keyBindSet: settings.keyBindSet,
                                chromeKeyBinds: extensionInstalled ? chromeKeyBinds : {},
                            })
                        );
                        return (
                            owner && { id: owner.id, label: keyBindLabel(t, owner.id), releasable: owner.releasable }
                        );
                    }}
                    onKeysChange={(keys, release) => {
                        // The shortcut that had these keys is left without them: the dictionary one takes them.
                        if (release) {
                            onSettingChanged('keyBindSet', { ...settings.keyBindSet, [release]: { keys: '' } });
                        }
                        onSettingChanged('metheusGlobalHoverShortcut', keys || 'ctrl+d');
                    }}
                    onOpenExtensionShortcuts={() => undefined}
                />
            )}

            {/* Cards go to the Inbox unless the user picks one of their decks; with no decks there is nothing to pick. */}
            {isConnected && decks.length > 0 && (
                <SettingsField label={t('settings.deck')}>
                    {(labelId) => (
                        <Select
                            labelId={labelId}
                            value={settings.metheusTargetDeckId || ''}
                            onChange={(event) => onSettingChanged('metheusTargetDeckId', event.target.value)}
                            fullWidth
                            size="small"
                            displayEmpty
                        >
                            <MenuItem value="">{t('settings.newDeckLabel', { defaultValue: 'Inbox' })}</MenuItem>
                            {decks.map((deck) => (
                                <MenuItem key={deck.id} value={deck.id}>
                                    {deck.name}
                                </MenuItem>
                            ))}
                        </Select>
                    )}
                </SettingsField>
            )}
        </SettingsStack>
    );
}
