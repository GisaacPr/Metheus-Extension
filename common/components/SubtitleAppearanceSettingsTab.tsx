import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import {
    AsbplayerSettings,
    TextSubtitleSettings,
    changeForTextSubtitleSetting,
    defaultSettings,
    textSubtitleSettingsForTrack,
} from '@metheus/common/settings';
import SubtitlePreview from './SubtitlePreview';
import SubtitleContentControls from './SubtitleContentControls';
import { ColorField, SettingsField, SettingsGroup, SettingsStack } from './SettingsField';

const BASE_FONTS = ['sans-serif', 'serif', 'monospace', 'Arial', 'Helvetica', 'Verdana', 'Georgia', 'Courier New'];

// UTF-8 read as Latin-1 ("ã‚¢" for "ア"): an old copy of the preview text was saved like that.
const looksGarbled = (text: string) => /[ÃÂãåæçäâ][\u0080-¿Œ-ƒˆ-˜–-›€™]/.test(text);

// The position is one slider: 0-50 is the offset from the bottom, 50-100 the offset from the top.
const positionFromSettings = (alignment: string | undefined, bottomOffset: number, topOffset: number) =>
    alignment === 'top' ? Math.max(50, 100 - topOffset / 5) : Math.min(50, bottomOffset / 5);

interface Props {
    settings: AsbplayerSettings;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    /** The options page and the popup show a sample line; the side panel sits next to the video itself. */
    showPreview?: boolean;
    localFontsAvailable?: boolean;
    localFontsPermission?: PermissionState;
    localFontFamilies?: string[];
    onUnlockLocalFonts?: () => void;
}

const SubtitleAppearanceSettingsTab: React.FC<Props> = ({
    settings,
    onSettingsChanged,
    showPreview = false,
    localFontsAvailable = false,
    localFontsPermission,
    localFontFamilies = [],
    onUnlockLocalFonts,
}) => {
    const { t } = useTranslation();
    const track = textSubtitleSettingsForTrack(settings, undefined);
    const subtitleSize = track.subtitleSize ?? 36;
    const subtitleColor = track.subtitleColor ?? '#ffffff';
    const subtitleBackgroundColor = track.subtitleBackgroundColor ?? '#000000';
    const subtitleBackgroundOpacity = track.subtitleBackgroundOpacity ?? 0.8;
    const subtitleFontFamily = track.subtitleFontFamily || 'sans-serif';
    const setText = useCallback(
        <K extends keyof TextSubtitleSettings>(key: K, value: TextSubtitleSettings[K]) =>
            // See settings.ts for how text subtitle settings apply to every track.
            onSettingsChanged(changeForTextSubtitleSetting({ [key]: value }, settings, undefined)),
        [settings, onSettingsChanged]
    );

    // Sliders move a local value and save once on release: a drag is not dozens of writes to storage.
    const [size, setSize] = useState(subtitleSize);
    const [opacity, setOpacity] = useState(subtitleBackgroundOpacity);
    const savedPosition = positionFromSettings(
        settings.subtitleAlignment,
        settings.subtitlePositionOffset ?? 0,
        settings.topSubtitlePositionOffset ?? 0
    );
    const [position, setPosition] = useState(savedPosition);
    useEffect(() => setSize(subtitleSize), [subtitleSize]);
    useEffect(() => setOpacity(subtitleBackgroundOpacity), [subtitleBackgroundOpacity]);
    useEffect(() => setPosition(savedPosition), [savedPosition]);

    const positionText = (value: number) =>
        value <= 50
            ? `${t('settings.positionBottom')} ${Math.round(value * 2)}%`
            : `${t('settings.positionTop')} ${Math.round((100 - value) * 2)}%`;

    const fonts = [...new Set([...BASE_FONTS, ...localFontFamilies, subtitleFontFamily].filter(Boolean))];
    const canUnlockFonts =
        onUnlockLocalFonts &&
        localFontFamilies.length === 0 &&
        localFontsAvailable &&
        localFontsPermission === 'prompt';
    const previewText = looksGarbled(settings.subtitlePreview)
        ? defaultSettings.subtitlePreview
        : settings.subtitlePreview;

    return (
        <SettingsStack>
            {showPreview && (
                <SubtitlePreview
                    subtitleSettings={settings}
                    text={previewText}
                    onTextChanged={(text) => onSettingsChanged({ subtitlePreview: text })}
                />
            )}
            <SettingsGroup title={t('settings.subtitleContent')}>
                <SubtitleContentControls settings={settings} onSettingsChanged={onSettingsChanged} />
            </SettingsGroup>

            <SettingsGroup title={t('settings.styling')}>
                <SettingsField label={t('settings.subtitleSize')} value={`${size} px`}>
                    {(labelId) => (
                        <Slider
                            aria-labelledby={labelId}
                            getAriaValueText={(v) => `${v} px`}
                            value={size}
                            min={12}
                            max={72}
                            onChange={(_, v) => setSize(v as number)}
                            onChangeCommitted={(_, v) => setText('subtitleSize', v as number)}
                            sx={{ display: 'block', mx: 1, width: 'auto' }}
                        />
                    )}
                </SettingsField>
                <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
                    <SettingsField label={t('settings.subtitleColor')}>
                        {(labelId) => (
                            <ColorField
                                labelId={labelId}
                                value={subtitleColor}
                                onChange={(value) => setText('subtitleColor', value)}
                            />
                        )}
                    </SettingsField>
                    <SettingsField label={t('settings.subtitleBackgroundColor')}>
                        {(labelId) => (
                            <ColorField
                                labelId={labelId}
                                value={subtitleBackgroundColor}
                                onChange={(value) => setText('subtitleBackgroundColor', value)}
                            />
                        )}
                    </SettingsField>
                </Box>
                <SettingsField label={t('settings.subtitleBackgroundOpacity')} value={`${Math.round(opacity * 100)}%`}>
                    {(labelId) => (
                        <Slider
                            aria-labelledby={labelId}
                            getAriaValueText={(v) => `${Math.round(v * 100)}%`}
                            value={opacity}
                            min={0}
                            max={1}
                            step={0.05}
                            onChange={(_, v) => setOpacity(v as number)}
                            onChangeCommitted={(_, v) => setText('subtitleBackgroundOpacity', v as number)}
                            sx={{ display: 'block', mx: 1, width: 'auto' }}
                        />
                    )}
                </SettingsField>
                <SettingsField label={t('settings.subtitleFontFamily')}>
                    {(labelId) => (
                        <>
                            <Select
                                labelId={labelId}
                                value={subtitleFontFamily}
                                onChange={(e) => setText('subtitleFontFamily', e.target.value)}
                                fullWidth
                                size="small"
                            >
                                {fonts.map((font) => (
                                    <MenuItem key={font} value={font} sx={{ fontFamily: font }}>
                                        {font}
                                    </MenuItem>
                                ))}
                            </Select>
                            {canUnlockFonts && (
                                <Button size="small" onClick={onUnlockLocalFonts} sx={{ mt: 0.5, ml: -0.75 }}>
                                    {t('settings.unlockLocalFonts')}
                                </Button>
                            )}
                        </>
                    )}
                </SettingsField>
            </SettingsGroup>

            <SettingsGroup title={t('settings.layout')}>
                <SettingsField label={t('settings.subtitlePosition')} value={positionText(position)}>
                    {(labelId) => (
                        <Slider
                            aria-labelledby={labelId}
                            getAriaValueText={positionText}
                            value={position}
                            min={0}
                            max={100}
                            onChange={(_, v) => setPosition(v as number)}
                            onChangeCommitted={(_, v) => {
                                const value = v as number;
                                const top = value > 50;
                                onSettingsChanged({
                                    ...changeForTextSubtitleSetting(
                                        { subtitleAlignment: top ? 'top' : 'bottom' },
                                        settings,
                                        undefined
                                    ),
                                    subtitlesWidth: 70,
                                    subtitlePositionOffset: top ? 0 : value * 5,
                                    topSubtitlePositionOffset: top ? (100 - value) * 5 : 0,
                                });
                            }}
                            sx={{ display: 'block', mx: 1, width: 'auto' }}
                        />
                    )}
                </SettingsField>
            </SettingsGroup>
        </SettingsStack>
    );
};

export default SubtitleAppearanceSettingsTab;
