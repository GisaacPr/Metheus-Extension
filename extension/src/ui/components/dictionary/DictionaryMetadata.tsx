import React from 'react';
import { useTranslation } from '../../hooks';

interface MetadataItem {
    label: string;
    value: string;
    key: string;
}

interface DictionaryMetadataProps {
    data: MetadataItem[];
    themeType?: 'dark' | 'light';
    density?: 'comfortable' | 'compact';
}

export const DictionaryMetadata: React.FC<DictionaryMetadataProps> = ({
    data,
    themeType = 'dark',
    density = 'comfortable',
}) => {
    const { t } = useTranslation();
    if (!data || data.length === 0) {
        return <div className="text-center py-10 text-sm text-zinc-400">{t('dictionary.popup.no_metadata')}</div>;
    }

    return (
        <div className="rounded-2xl overflow-hidden bg-white/[0.04] p-1 divide-y divide-white/[0.06] text-left">
            {data.map(({ label, value, key }) => (
                <div
                    key={key}
                    className="flex flex-col sm:flex-row sm:items-start gap-1.5 sm:gap-4 p-3.5 px-4 hover:bg-white/[0.04] transition-colors"
                >
                    <span className="font-bold text-zinc-400 sm:w-36 shrink-0 text-[13px] uppercase tracking-wider">
                        {label}
                    </span>
                    <span className="font-medium text-zinc-100 break-words leading-relaxed flex-1 text-[15px]">
                        {value?.toString()}
                    </span>
                </div>
            ))}
        </div>
    );
};
