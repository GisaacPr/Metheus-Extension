import { useEffect, useRef, useState } from 'react';

export interface RichTextColorizer {
    initialize(): Promise<void>;
    getHtmlForSubtitlesSync(text: string): string;
}

interface ColorizableSubtitle {
    text: string;
    track: number;
}

const BATCH = 50;

/**
 * Colorized HTML of the side panel's subtitle list, computed in batches so the panel stays responsive.
 * `cacheVersion` changes whenever new HTML landed in the cache; bump `recolorVersion` to recompute everything
 * (a word changed status).
 */
export const useSubtitleRichText = (
    subtitles: ColorizableSubtitle[] | undefined,
    getColorizer: () => RichTextColorizer,
    recolorVersion: number
) => {
    const richTextCache = useRef<Map<string, string>>(new Map());
    const [cacheVersion, setCacheVersion] = useState(0);

    useEffect(() => {
        if (!subtitles || subtitles.length === 0) {
            return;
        }

        let cancelled = false;

        const run = async () => {
            // Ensure colorizer is fully initialized (with frequency data) before processing
            const colorizer = getColorizer();
            await colorizer.initialize(); // Wait for frequency data to load for L+1 detection

            if (cancelled) return;

            const items = subtitles;
            let count = 0;

            const processBatch = () => {
                if (cancelled) return;

                const end = Math.min(count + BATCH, items.length);
                let batchUpdates = 0;

                for (let i = count; i < end; i++) {
                    const sub = items[i];

                    // Do not colorize secondary tracks (track > 0)
                    if (sub.track > 0) {
                        continue;
                    }

                    try {
                        const html = colorizer.getHtmlForSubtitlesSync(sub.text);

                        // Only update and trigger re-render if the HTML actually changed
                        // (e.g. status of a word inside changed)
                        if (richTextCache.current.get(sub.text) !== html) {
                            richTextCache.current.set(sub.text, html);
                            batchUpdates++;
                        }
                    } catch (e) {
                        // Ignore errors
                    }
                }

                if (cancelled) return;

                // Trigger re-render if we found new rich text in this batch
                if (batchUpdates > 0) {
                    setCacheVersion((v) => v + 1);
                }

                count = end;

                if (count < items.length) {
                    setTimeout(processBatch, 0);
                }
            };

            processBatch();
        };

        run();

        return () => {
            cancelled = true;
        };
        // cacheVersion is an output, not an input: depending on it restarted the loop from the first batch after
        // every batch that found new HTML (quadratic work on long subtitle files).
    }, [subtitles, getColorizer, recolorVersion]);

    return { richTextCache, cacheVersion };
};
