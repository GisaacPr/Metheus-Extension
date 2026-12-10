/**
 * Is the dictionary of the learning language ready? Without it every word looks unknown and nothing says why.
 * While the popup is open this asks the background for the language status (the download progress broadcast only
 * reaches extension pages, not the content script that hosts the popup) and keeps asking until it is installed.
 */
import { useEffect, useState } from 'react';

export interface DictionaryLanguageStatus {
    isDownloaded: boolean;
    isDownloading: boolean;
    progress: number;
}

export interface DictionaryNotice {
    language: string;
    state: 'downloading' | 'missing';
    progress: number;
}

export const DICTIONARY_STATUS_POLL_MS = 2000;

export function useDictionaryAvailability({
    language,
    isOpen,
    getStatus,
    pollMs = DICTIONARY_STATUS_POLL_MS,
}: {
    /** Language to check; nothing is checked (and nothing warned) when there is none. */
    language?: string;
    isOpen: boolean;
    /** Must keep its identity between renders. */
    getStatus: (language: string) => Promise<DictionaryLanguageStatus>;
    pollMs?: number;
}): DictionaryNotice | null {
    const [notice, setNotice] = useState<DictionaryNotice | null>(null);

    useEffect(() => {
        if (!isOpen || !language) {
            setNotice(null);
            return;
        }

        // A notice of another language is not this language's.
        setNotice((previous) => (previous && previous.language === language ? previous : null));

        let cancelled = false;
        let failures = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const check = async () => {
            let next: DictionaryNotice | null = null;
            let failed = false;
            try {
                const status = await getStatus(language);
                if (!status.isDownloaded) {
                    next = {
                        language,
                        state: status.isDownloading ? 'downloading' : 'missing',
                        progress: Math.max(0, Math.min(100, Math.round(status.progress || 0))),
                    };
                }
            } catch {
                // Status unavailable (service worker waking up): no warning rather than a false one. A few more tries.
                failed = ++failures <= 3;
            }
            if (cancelled) {
                return;
            }
            if (!failed || next) {
                setNotice((previous) =>
                    previous && next && previous.state === next.state && previous.progress === next.progress
                        ? previous
                        : next
                );
            }
            if (next || failed) {
                timer = setTimeout(check, pollMs);
            }
        };

        void check();
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [isOpen, language, getStatus, pollMs]);

    return notice;
}
