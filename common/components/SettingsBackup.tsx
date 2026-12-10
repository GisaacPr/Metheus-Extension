import React, { useCallback, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import Typography from '@mui/material/Typography';
import {
    AsbplayerSettings,
    exportSettings,
    parseSettingsBackup,
    settingsAfterReset,
    settingsBackupFileName,
} from '../settings';

// A backup is a few KB: anything much bigger is not one, and is not read at all.
const maxBackupBytes = 1024 * 1024;

interface Props {
    settings: AsbplayerSettings;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
}

/** Export, import and reset of the preferences. The account is never part of any of the three. */
export default function SettingsBackup({ settings, onSettingsChanged }: Props) {
    const { t } = useTranslation();
    const fileInput = useRef<HTMLInputElement>(null);
    const [notice, setNotice] = useState<{ severity: 'success' | 'error'; text: string }>();
    const [confirmingReset, setConfirmingReset] = useState(false);
    const resetTitleId = useId();

    const handleExport = useCallback(() => {
        const url = URL.createObjectURL(new Blob([exportSettings(settings)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = settingsBackupFileName();
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice(undefined);
    }, [settings]);

    const handleImport = useCallback(
        async (event: React.ChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0];
            // So that choosing the same file again still fires a change.
            event.target.value = '';

            if (!file) {
                return;
            }

            let result: ReturnType<typeof parseSettingsBackup> = { ok: false };

            try {
                if (file.size <= maxBackupBytes) {
                    result = parseSettingsBackup(await file.text());
                }
            } catch {
                // unreadable file: same answer as one that is not a backup
            }

            if (result.ok) {
                onSettingsChanged(result.settings);
                setNotice({ severity: 'success', text: t('settings.importSettingsDone') });
            } else {
                setNotice({ severity: 'error', text: t('settings.importSettingsInvalid') });
            }
        },
        [onSettingsChanged, t]
    );

    const handleReset = useCallback(() => {
        setConfirmingReset(false);
        onSettingsChanged(settingsAfterReset());
        setNotice({ severity: 'success', text: t('settings.resetSettingsDone') });
    }, [onSettingsChanged, t]);

    return (
        <Box sx={{ mt: 3 }}>
            <Divider sx={{ mb: 3 }} />
            <Typography variant="h6" gutterBottom>
                {t('settings.backupTitle')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {t('settings.backupDescription')}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                <Button variant="outlined" onClick={handleExport}>
                    {t('settings.exportSettings')}
                </Button>
                <Button variant="outlined" onClick={() => fileInput.current?.click()}>
                    {t('settings.importSettings')}
                </Button>
                <Button variant="outlined" color="error" onClick={() => setConfirmingReset(true)}>
                    {t('settings.resetSettings')}
                </Button>
            </Box>
            <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                hidden
                data-testid="settings-import-input"
                onChange={handleImport}
            />
            {notice && (
                <Alert severity={notice.severity} sx={{ mt: 2 }} onClose={() => setNotice(undefined)}>
                    {notice.text}
                </Alert>
            )}
            <Dialog open={confirmingReset} onClose={() => setConfirmingReset(false)} aria-labelledby={resetTitleId}>
                <DialogTitle id={resetTitleId}>{t('settings.resetSettingsTitle')}</DialogTitle>
                <DialogContent>
                    <DialogContentText>{t('settings.resetSettingsBody')}</DialogContentText>
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setConfirmingReset(false)} autoFocus>
                        {t('action.cancel')}
                    </Button>
                    <Button onClick={handleReset} color="error" variant="contained">
                        {t('settings.resetSettings')}
                    </Button>
                </DialogActions>
            </Dialog>
        </Box>
    );
}
