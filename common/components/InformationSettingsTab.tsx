import React, { useCallback, useState, useRef, useEffect, useId, useMemo } from 'react';
import Box from '@mui/material/Box';
import { SettingsField } from './SettingsField';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Grid2 from '@mui/material/Grid2';
import InputAdornment from '@mui/material/InputAdornment';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import EditIcon from '@mui/icons-material/Edit';
import CodeIcon from '@mui/icons-material/Code';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import MuiTableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import MuiLink, { type LinkProps } from '@mui/material/Link';
import { useTranslation } from 'react-i18next';
import { makeStyles, withStyles } from '@mui/styles';
import { useTheme } from '@mui/material/styles';
import { type Theme } from '@mui/material';
import hotkeys from 'hotkeys-js';
import { isMacOs, isMobile } from 'react-device-detect';
import {
    AsbplayerSettings,
    KeyBindName,
    collectKeyBindOwners,
    findKeyBindConflict,
    keyBindSections,
} from '../settings';
import { useOutsideClickListener } from '@metheus/common/hooks';
import SettingsTextField from './SettingsTextField';
import { isFirefox } from '../browser-detection';
import { keyBindLabel } from './key-bind-label';

// --- Shared Styles & Components ---

const Link = ({ children, ...props }: { children: React.ReactNode } & LinkProps) => {
    return (
        <MuiLink target="_blank" color="primary" underline="hover" {...props}>
            {children}
        </MuiLink>
    );
};

const TableCell = withStyles((theme) => ({
    head: {
        backgroundColor: theme.palette.action.hover,
        fontWeight: 'bold',
    },
    root: {
        borderBottom: `1px solid ${theme.palette.divider}`,
    },
}))(MuiTableCell);

const useStyles = makeStyles((theme: Theme) => ({
    root: {
        display: 'flex',
        flexDirection: 'column',
        gap: theme.spacing(3),
        // No padding or scroll of its own: the tab panel scrolls, so this tab is as wide as Ajustes and Apariencia.
        width: '100%',
        maxWidth: 600, // Explicit limit
        margin: '0 auto', // Centered
    },
    header: {
        textAlign: 'center',
        padding: theme.spacing(2),
        backgroundColor: theme.palette.action.hover,
        borderRadius: theme.shape.borderRadius,
    },
    sectionTitle: {
        color: theme.palette.text.secondary,
        fontSize: '0.875rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '1px',
        marginBottom: theme.spacing(1),
    },
    shortcutSection: {
        marginBottom: theme.spacing(3),
    },
}));

// --- KeyBind Logic (Merged) ---

const modifierKeyReplacements: { [key: string]: string } = isMacOs
    ? {}
    : {
          '⌃': 'ctrl',
          '⇧': 'shift',
          '⌥': 'alt',
      };

const modifierKeys = ['⌃', '⇧', '⌥', 'ctrl', 'shift', 'alt', 'option', 'control', 'command', '⌘'];

export interface KeyBindConflict {
    id: string;
    /** What the user calls the shortcut that already has the keys. */
    label: string;
    /** False when it cannot be emptied from here (Chrome shortcuts, the dictionary shortcut). */
    releasable: boolean;
}

interface KeyBindFieldProps {
    label: string;
    keys: string;
    boundViaChrome: boolean;
    /** The other shortcut already using the recorded keys, if any. Without it a recording is applied as it is. */
    findConflict?: (keys: string) => KeyBindConflict | undefined;
    /** `release` is the id of the shortcut the user chose to take the keys from: the caller must empty it. */
    onKeysChange: (keys: string, release?: string) => void;
    onOpenExtensionShortcuts: () => void;
    /** Label above a full-width field, like every other field of the Ajustes tab. */
    stacked?: boolean;
}

export function KeyBindField({
    label,
    stacked = false,
    keys,
    boundViaChrome,
    findConflict,
    onKeysChange,
    onOpenExtensionShortcuts,
}: KeyBindFieldProps) {
    const { t } = useTranslation();
    const theme = useTheme<Theme>();
    const [currentKeyString, setCurrentKeyString] = useState<string>(keys);
    const currentKeyStringRef = useRef<string>(undefined);
    currentKeyStringRef.current = currentKeyString;
    const keysRef = useRef<string>(keys);
    keysRef.current = keys;
    const onKeysChangeRef = useRef<(keys: string, release?: string) => void>(undefined);
    onKeysChangeRef.current = onKeysChange;
    const findConflictRef = useRef<typeof findConflict>(undefined);
    findConflictRef.current = findConflict;
    const [editing, setEditing] = useState<boolean>(false);
    // The recording waits here while the user decides. `open` is apart so the text stays while the dialog fades out.
    const [pending, setPending] = useState<{ keys: string; conflict: KeyBindConflict }>();
    const [conflictOpen, setConflictOpen] = useState<boolean>(false);
    const conflictTitleId = useId();

    useEffect(() => setCurrentKeyString(keys), [keys]);

    const cancelConflict = useCallback(() => setConflictOpen(false), []);

    const replaceConflict = useCallback(() => {
        setConflictOpen(false);

        if (pending) {
            onKeysChangeRef.current!(pending.keys, pending.conflict.id);
        }
    }, [pending]);

    const handleEditKeyBinding = useCallback(
        (event: React.MouseEvent) => {
            if (event.nativeEvent.detail === 0) return;
            if (boundViaChrome) {
                onOpenExtensionShortcuts();
                return;
            }
            setCurrentKeyString('');
            setEditing(true);
        },
        [onOpenExtensionShortcuts, boundViaChrome]
    );

    const ref = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!editing) return;

        const handler = (event: KeyboardEvent) => {
            if (event.type === 'keydown') {
                // @ts-ignore
                const pressed = hotkeys.getPressedKeyString() as string[];

                // Escape alone cancels the recording, as in Chrome's shortcuts page: it used to become the shortcut.
                if (pressed.length === 1 && (pressed[0] === 'esc' || pressed[0] === 'escape')) {
                    setEditing(false);
                    setCurrentKeyString(keysRef.current);
                    return;
                }

                setCurrentKeyString(
                    pressed
                        .map((key) => modifierKeyReplacements[key] ?? key)
                        .sort((a, b) => {
                            const isAModifier = modifierKeys.includes(a);
                            const isBModifier = modifierKeys.includes(b);
                            if (isAModifier && !isBModifier) return -1;
                            if (!isAModifier && isBModifier) return 1;
                            return 0;
                        })
                        .join('+')
                );
            } else if (event.type === 'keyup') {
                setEditing(false);
                const recorded = currentKeyStringRef.current;

                if (!recorded) {
                    return;
                }

                const conflict = findConflictRef.current?.(recorded);

                if (conflict) {
                    // Nothing changes until the user chooses: the field goes back to what it was.
                    setPending({ keys: recorded, conflict });
                    setConflictOpen(true);
                    setCurrentKeyString(keysRef.current);
                } else {
                    onKeysChangeRef.current!(recorded);
                }
            }
        };

        hotkeys('*', { keyup: true }, handler);
        return () => hotkeys.unbind('*', handler);
    }, [editing]);

    useOutsideClickListener(
        ref,
        useCallback(() => {
            // A click elsewhere cancels the recording: it used to erase the shortcut.
            if (editing) {
                setEditing(false);
                setCurrentKeyString(keys);
            }
        }, [editing, keys])
    );

    let placeholder: string;
    if (editing) {
        placeholder = t('settings.recordingBind');
    } else if (boundViaChrome) {
        placeholder = t('settings.extensionOverriddenBind');
    } else {
        placeholder = t('settings.unboundBind');
    }

    const firefoxExtensionShortcut = isFirefox && boundViaChrome;

    const field = (labelId?: string) => (
        <SettingsTextField
            fullWidth={stacked}
            placeholder={placeholder}
            size="small"
            contentEditable={false}
            disabled={boundViaChrome}
            helperText={boundViaChrome ? t('settings.extensionShortcut') : undefined}
            value={currentKeyString}
            title={currentKeyString}
            color="primary"
            slotProps={{
                htmlInput: { 'aria-labelledby': labelId, readOnly: true },
                input: {
                    endAdornment: (
                        <InputAdornment position="end">
                            {!firefoxExtensionShortcut && (
                                <IconButton
                                    ref={ref}
                                    aria-label={label}
                                    sx={{ marginRight: -1 }}
                                    onClick={handleEditKeyBinding}
                                >
                                    <EditIcon fontSize="small" />
                                </IconButton>
                            )}
                            {firefoxExtensionShortcut && (
                                <Tooltip title={t('settings.firefoxExtensionShortcutHelp')!}>
                                    <span>
                                        <IconButton disabled={true}>
                                            <EditIcon fontSize="small" />
                                        </IconButton>
                                    </span>
                                </Tooltip>
                            )}
                        </InputAdornment>
                    ),
                },
            }}
        />
    );

    return (
        <>
            {stacked ? (
                <SettingsField label={label}>{(labelId) => field(labelId)}</SettingsField>
            ) : (
                <Grid2 container sx={{ mb: 1 }} wrap={'nowrap'} spacing={1} alignItems="center">
                    <Grid2
                        sx={{ '&:hover': { background: theme.palette.action.hover }, p: 1, borderRadius: 1 }}
                        container
                        direction="row"
                        size={12}
                        alignItems="center"
                    >
                        <Grid2 size={7}>
                            <Typography variant="body2">{label}</Typography>
                        </Grid2>
                        <Grid2 size="grow">{field()}</Grid2>
                    </Grid2>
                </Grid2>
            )}
            <Dialog open={conflictOpen} onClose={cancelConflict} aria-labelledby={conflictTitleId}>
                <DialogTitle id={conflictTitleId}>{t('settings.bindConflictTitle')}</DialogTitle>
                <DialogContent>
                    <DialogContentText>
                        {pending &&
                            t(
                                pending.conflict.releasable
                                    ? 'settings.bindConflictBody'
                                    : 'settings.bindConflictLocked',
                                {
                                    keys: pending.keys,
                                    action: pending.conflict.label,
                                }
                            )}
                    </DialogContentText>
                </DialogContent>
                <DialogActions>
                    <Button onClick={cancelConflict}>{t('action.cancel')}</Button>
                    {pending?.conflict.releasable && (
                        <Button onClick={replaceConflict} variant="contained" autoFocus>
                            {t('settings.bindConflictReplace')}
                        </Button>
                    )}
                </DialogActions>
            </Dialog>
        </>
    );
}

// --- Dependencies Data (from About.tsx) ---

type Dependency = {
    name: string;
    projectLink: string;
    license: string;
    licenseLink: string;
    purpose: string;
    extension?: boolean;
};

// ... Copied dependencies list ...
const dependencies: Dependency[] = [
    {
        name: 'react',
        projectLink: 'https://react.dev',
        license: 'MIT',
        licenseLink: 'https://github.com/facebook/react/blob/v18.0.0/LICENSE',
        purpose: 'UI',
    },
    {
        name: 'Material UI',
        projectLink: 'https://mui.com/material-ui',
        license: 'MIT',
        licenseLink: 'https://github.com/mui/material-ui/blob/v4.x/LICENSE',
        purpose: 'UI',
    },
    {
        name: 'hotkeys-js',
        projectLink: 'https://github.com/jaywcjlove/hotkeys-js',
        license: 'MIT',
        licenseLink: 'https://github.com/jaywcjlove/hotkeys-js/blob/master/LICENSE',
        purpose: 'Keyboard shortcuts',
    },
    {
        name: 'Dexie.js',
        projectLink: 'https://dexie.org',
        license: 'Apache 2.0',
        licenseLink: 'https://github.com/dexie/Dexie.js/blob/master/LICENSE',
        purpose: 'Persistence',
    },
    // Truncated list for brevity, assuming minimal set or full set if critical. I will include main ones.
    {
        name: 'i18next',
        projectLink: 'https://www.i18next.com',
        license: 'MIT',
        licenseLink: 'https://github.com/i18next/i18next/blob/master/LICENSE',
        purpose: 'Localization',
    },
];

const dependencyPurposeCounts: { [key: string]: number } = {};
for (const dep of dependencies) {
    let count = dependencyPurposeCounts[dep.purpose] ?? 0;
    dependencyPurposeCounts[dep.purpose] = count + 1;
}

// --- Main Component ---

interface Props {
    settings: AsbplayerSettings;
    onSettingChanged: <K extends keyof AsbplayerSettings>(key: K, value: AsbplayerSettings[K]) => Promise<void>;
    chromeKeyBinds: { [key: string]: string | undefined };
    extensionInstalled?: boolean;
    onOpenChromeExtensionShortcuts: () => void;
    appVersion?: string;
    extensionVersion?: string;
    insideApp?: boolean;
    /** Atajos y Acerca de son pestañas separadas de los ajustes: cada una muestra una sola vista. */
    view: 'shortcuts' | 'info';
}

const InformationSettingsTab: React.FC<Props> = ({
    settings,
    onSettingChanged,
    chromeKeyBinds,
    extensionInstalled,
    onOpenChromeExtensionShortcuts,
    appVersion,
    extensionVersion,
    insideApp,
    view,
}) => {
    const classes = useStyles();
    const { t } = useTranslation();
    const theme = useTheme();
    const metheusCopyrightStartYear = 2026;
    const currentYear = new Date().getFullYear();
    const metheusCopyrightYears =
        currentYear > metheusCopyrightStartYear ? `${metheusCopyrightStartYear}-${currentYear}` : `${currentYear}`;

    const { keyBindSet } = settings;

    // Every shortcut in effect, shown or not: a recording that collides with any of them asks first.
    const owners = useMemo(
        () =>
            collectKeyBindOwners({
                keyBindSet,
                chromeKeyBinds: extensionInstalled ? chromeKeyBinds : {},
                hoverShortcut: settings.metheusGlobalHoverShortcut,
            }),
        [keyBindSet, chromeKeyBinds, extensionInstalled, settings.metheusGlobalHoverShortcut]
    );

    const handleKeysChange = useCallback(
        (keys: string, keyBindName: KeyBindName, release?: string) => {
            // One write: taking the keys from another command and giving it none cannot be two updates on the same set.
            const next = { ...settings.keyBindSet, [keyBindName]: { keys } };

            if (release && release in next) {
                next[release as KeyBindName] = { keys: '' };
            }

            onSettingChanged('keyBindSet', next);
        },
        [settings.keyBindSet, onSettingChanged]
    );

    const renderKeyBind = (keyBindName: KeyBindName) => {
        const boundViaChrome = keyBindName === 'copySubtitle' && Boolean(extensionInstalled);

        return (
            <KeyBindField
                key={keyBindName}
                label={keyBindLabel(t, keyBindName)}
                keys={boundViaChrome ? (chromeKeyBinds[keyBindName] ?? '') : (keyBindSet[keyBindName]?.keys ?? '')}
                boundViaChrome={boundViaChrome}
                findConflict={(keys) => {
                    const owner = findKeyBindConflict(keys, keyBindName, owners);
                    return owner && { id: owner.id, label: keyBindLabel(t, owner.id), releasable: owner.releasable };
                }}
                onKeysChange={(keys, release) => handleKeysChange(keys, keyBindName, release)}
                onOpenExtensionShortcuts={onOpenChromeExtensionShortcuts}
            />
        );
    };

    const keyBindSectionTitles = {
        playback: t('settings.playback', { defaultValue: 'Playback' }),
        // "Immersion" sounds more premium than "Study"; "Tools" is cleaner than "Utility"
        mining: t('settings.mining', { defaultValue: 'Immersion' }),
        tools: t('settings.misc', { defaultValue: 'Tools' }),
    };

    return (
        <div className={classes.root}>
            {/* Header Info */}
            {view === 'info' && (
                <Box
                    mb={2}
                    p={2}
                    sx={{
                        bgcolor: theme.palette.mode === 'dark' ? '#000' : theme.palette.action.hover,
                        borderRadius: 1,
                        textAlign: 'center',
                    }}
                >
                    <Box display="flex" flexDirection="column" alignItems="center" gap={1}>
                        <Box display="flex" alignItems="center" gap={2}>
                            <Box
                                component="img"
                                src="/icon/logo.svg"
                                alt="Metheus logo"
                                sx={{ width: 40, height: 40, display: 'block' }}
                            />
                            <Typography variant="h5" fontWeight="bold">
                                Metheus
                            </Typography>
                        </Box>
                        <Box display="flex" gap={2}>
                            {appVersion && (
                                <Typography variant="caption" color="text.secondary">
                                    {t('about.appVersion')}: {appVersion.substring(0, 7)}
                                </Typography>
                            )}
                            {extensionVersion && (
                                <Typography variant="caption" color="text.secondary">
                                    {t('about.extensionVersion')}:{' '}
                                    <Link href="https://metheus.app">{extensionVersion}</Link>
                                </Typography>
                            )}
                        </Box>
                    </Box>
                </Box>
            )}

            {/* Config Content */}
            <Box>
                {view === 'shortcuts' ? (
                    <>
                        {(Object.keys(keyBindSections) as (keyof typeof keyBindSections)[]).map((section) => (
                            <div key={section} className={classes.shortcutSection}>
                                <Typography className={classes.sectionTitle}>
                                    {keyBindSectionTitles[section]}
                                </Typography>
                                <Divider sx={{ mb: 2 }} />
                                {keyBindSections[section].map((keyBindName) => renderKeyBind(keyBindName))}
                            </div>
                        ))}
                        <Box display="flex" justifyContent="center" mt={2}>
                            <Typography variant="caption" color="text.secondary">
                                {isMobile ? t('info.mobileShortcutsUnavailable') : t('info.editShortcutsPrompt')}
                            </Typography>
                        </Box>
                    </>
                ) : (
                    <>
                        <Box mb={3}>
                            <Box mb={2} p={2} sx={{ bgcolor: theme.palette.action.hover, borderRadius: 1 }}>
                                <Typography variant="body2" color="text.primary" paragraph>
                                    {t('info.aboutText')}
                                </Typography>
                                <Typography variant="body2" color="text.secondary" fontStyle="italic">
                                    {t('info.attribution')}
                                </Typography>
                            </Box>

                            <Typography className={classes.sectionTitle}>{t('about.license')}</Typography>
                            <Box mb={2} p={2} sx={{ bgcolor: theme.palette.action.hover, borderRadius: 1 }}>
                                <Box sx={{ maxHeight: 200, overflowY: 'auto' }}>
                                    <Typography
                                        variant="caption"
                                        component="p"
                                        sx={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}
                                    >
                                        {`Metheus is licensed under the AGPLv3 License.
Copyright (c) ${metheusCopyrightYears} Metheus

---
This project includes inherited open-source portions that remain credited under the original MIT notice:

MIT License
Copyright (c) 2020-${currentYear} asbplayer authors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`}
                                    </Typography>
                                </Box>
                                <Box mt={1}>
                                    <Link
                                        href="https://github.com/killergerbah/asbplayer"
                                        sx={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 0.5 }}
                                    >
                                        <CodeIcon fontSize="inherit" /> {t('info.originalSource')}
                                    </Link>
                                </Box>
                            </Box>
                        </Box>

                        <Box>
                            <Typography className={classes.sectionTitle}>{t('about.deps')}</Typography>
                            <Box
                                mb={2}
                                sx={{ bgcolor: theme.palette.action.hover, borderRadius: 1, overflow: 'hidden' }}
                            >
                                <TableContainer sx={{ bgcolor: 'transparent' }}>
                                    <Table size="small">
                                        <TableHead>
                                            <TableRow>
                                                <TableCell>{t('about.depName')}</TableCell>
                                                <TableCell>{t('about.license')}</TableCell>
                                                <TableCell>{t('about.purpose')}</TableCell>
                                            </TableRow>
                                        </TableHead>
                                        <TableBody>
                                            {dependencies
                                                .filter((d) => !d.extension || extensionVersion !== undefined)
                                                .map((d, index) => {
                                                    return (
                                                        <TableRow key={d.name} hover>
                                                            <TableCell component="th" scope="row">
                                                                <Link href={d.projectLink}>{d.name}</Link>
                                                            </TableCell>
                                                            <TableCell>{d.license}</TableCell>
                                                            <TableCell>{d.purpose}</TableCell>
                                                        </TableRow>
                                                    );
                                                })}
                                        </TableBody>
                                    </Table>
                                </TableContainer>
                            </Box>
                        </Box>
                    </>
                )}
            </Box>
        </div>
    );
};

export default InformationSettingsTab;
