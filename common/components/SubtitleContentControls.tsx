import React from 'react';
import { useTranslation } from 'react-i18next';
import Box from '@mui/material/Box';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import FormControlLabel from '@mui/material/FormControlLabel';
import { AsbplayerSettings } from '../settings';
import { readingLanguage } from '../util/reading-language';
import { SegmentedControl, SettingsField } from './SettingsField';

type ReadingsChoice = 'off' | 'unknown' | 'all';

/** A setting that is on or off: its label on the left, the switch on the right edge. */
export const SwitchRow: React.FC<{
    label: React.ReactNode;
    checked: boolean;
    onChange: (checked: boolean) => void;
}> = ({ label, checked, onChange }) => (
    <FormControlLabel
        labelPlacement="start"
        // The switch draws its track inside its own padding: -8px brings the track to the edge of the fields.
        // Any further and it spills out of the popup's 8px inner padding (a horizontal scrollbar).
        sx={{ m: 0, mr: '-8px', justifyContent: 'space-between', gap: 2 }}
        control={<Switch checked={checked} onChange={(e) => onChange(e.target.checked)} />}
        label={<Typography variant="body2">{label}</Typography>}
    />
);

interface Props {
    settings: AsbplayerSettings;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
}

/**
 * Lo que se muestra sobre el video: la linea de traduccion, las lecturas y el desenfoque.
 * Es el mismo grupo en la pagina de ajustes, el popup y el panel lateral.
 */
const SubtitleContentControls: React.FC<Props> = ({ settings, onSettingsChanged }) => {
    const { t, i18n } = useTranslation();
    let learningLanguage = settings.metheusTargetLanguage || 'en';
    try {
        // No forced capital: each language writes the name its own way (inglés, Englisch).
        learningLanguage =
            new Intl.DisplayNames([i18n.language || 'en'], { type: 'language' }).of(learningLanguage) ||
            learningLanguage;
    } catch {
        // Unknown code or no Intl.DisplayNames: the code stays.
    }
    const readingsLanguage = readingLanguage(settings.metheusTargetLanguage);
    const readings: ReadingsChoice =
        settings.metheusReadingsEnabled === false ? 'off' : settings.metheusReadingsMode === 'all' ? 'all' : 'unknown';

    return (
        <>
            <SwitchRow
                label={t('settings.showSecondarySubtitles')}
                checked={settings.showSecondarySubtitles ?? true}
                onChange={(checked) => onSettingsChanged({ showSecondarySubtitles: checked })}
            />
            <SwitchRow
                label={t('settings.originalDefinitions', { language: learningLanguage })}
                checked={settings.metheusOriginalDefinitions === true}
                onChange={(checked) => onSettingsChanged({ metheusOriginalDefinitions: checked })}
            />
            {readingsLanguage && (
                <SettingsField label={t(`readings.title_${readingsLanguage}`)}>
                    {(labelId) => (
                        <>
                            <SegmentedControl<ReadingsChoice>
                                labelId={labelId}
                                describedBy={`${labelId}-hint`}
                                value={readings}
                                options={(['off', 'unknown', 'all'] as const).map((value) => ({
                                    value,
                                    label: t(`readings.${value}`),
                                }))}
                                onChange={(choice) =>
                                    onSettingsChanged(
                                        choice === 'off'
                                            ? { metheusReadingsEnabled: false }
                                            : { metheusReadingsEnabled: true, metheusReadingsMode: choice }
                                    )
                                }
                            />
                            <Typography
                                id={`${labelId}-hint`}
                                variant="caption"
                                color="text.secondary"
                                sx={{ mt: 0.75, display: 'block' }}
                            >
                                {t(`readings.hint_${readings}`)}
                            </Typography>
                        </>
                    )}
                </SettingsField>
            )}
            <SettingsField label={t('settings.subtitleBlur')}>
                {(labelId) => (
                    <Box role="group" aria-labelledby={labelId} sx={{ display: 'flex', flexDirection: 'column' }}>
                        <SwitchRow
                            label={t('settings.subtitleBlurTrack1')}
                            checked={settings.subtitleBlur || false}
                            onChange={(checked) => onSettingsChanged({ subtitleBlur: checked })}
                        />
                        <SwitchRow
                            label={t('settings.subtitleBlurTrack2')}
                            checked={settings.secondarySubtitleBlur || false}
                            onChange={(checked) => onSettingsChanged({ secondarySubtitleBlur: checked })}
                        />
                    </Box>
                )}
            </SettingsField>
        </>
    );
};

export default SubtitleContentControls;
