/**
 * Content script: lecturas por línea, pedidas al background por lote y guardadas por texto. `get` contesta al instante
 * desde la caché o pone la línea en cola; cuando llega un lote se avisa (`onUpdate`) para redibujar el subtítulo.
 */
import { v4 as uuidv4 } from 'uuid';
import type { LineReadings, ReadingToken } from './types';

const BATCH = 200;
const RETRY_MS = 30_000;

export class ReadingsClient {
    private cache = new Map<string, LineReadings>();
    private queue = new Map<string, { lang: string; tokens: ReadingToken[]; urgent: boolean }>();
    private inflight = new Set<string>();
    private failedUntil = new Map<string, number>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    onUpdate?: () => void;

    constructor(private readonly send: (message: unknown) => Promise<unknown> = defaultSend) {}

    /** Lecturas de la línea si ya están; si no, la pide (antes que las precargadas) y devuelve undefined. */
    get(lang: string, text: string, tokens: ReadingToken[]): LineReadings | undefined {
        return this.request(lang, text, tokens, true);
    }

    /** Pide la línea sin apuro: va detrás de las que se están por dibujar (precarga de la pista entera). */
    prefetch(lang: string, text: string, tokens: ReadingToken[]): void {
        this.request(lang, text, tokens, false);
    }

    private request(lang: string, text: string, tokens: ReadingToken[], urgent: boolean): LineReadings | undefined {
        const key = `${lang}\u0001${text}`;
        const hit = this.cache.get(key);
        if (hit) return hit;
        if (!this.inflight.has(key) && (this.failedUntil.get(lang) ?? 0) <= Date.now()) {
            const queued = this.queue.get(key);
            this.queue.set(key, { lang, tokens, urgent: urgent || !!queued?.urgent });
            if (!this.timer) this.timer = setTimeout(() => void this.flush(), 16);
        }
        return undefined;
    }

    private async flush(): Promise<void> {
        this.timer = null;
        const byLang = new Map<string, [string, ReadingToken[]][]>();
        // Las líneas que se van a dibujar primero: la precarga de una película son miles de líneas en lotes
        // seguidos, y la línea en pantalla (en el medio de la pista, al retomar un capítulo) esperaba a todos.
        const entries = Array.from(this.queue);
        const ordered = [...entries.filter(([, e]) => e.urgent), ...entries.filter(([, e]) => !e.urgent)];
        for (const [key, { lang, tokens }] of ordered) {
            let list = byLang.get(lang);
            if (!list) byLang.set(lang, (list = []));
            list.push([key, tokens]);
            this.inflight.add(key);
        }
        this.queue.clear();
        for (const [lang, list] of byLang) {
            for (let i = 0; i < list.length; i += BATCH) {
                const chunk = list.slice(i, i + BATCH);
                let result: unknown = null;
                try {
                    result = await this.send({
                        sender: 'metheus-client',
                        message: {
                            command: 'subtitle-readings',
                            messageId: uuidv4(),
                            language: lang,
                            lines: chunk.map(([, tokens]) => tokens),
                        },
                    });
                } catch {
                    result = null;
                }
                chunk.forEach(([key]) => this.inflight.delete(key));
                if (!Array.isArray(result) || result.length !== chunk.length) {
                    this.failedUntil.set(lang, Date.now() + RETRY_MS);
                    continue;
                }
                if (this.cache.size > 5000) this.cache.clear();
                chunk.forEach(([key], k) => this.cache.set(key, result[k] as LineReadings));
                // Cada lote se dibuja al llegar, no al final de toda la pista.
                this.onUpdate?.();
            }
        }
    }
}

const defaultSend = (message: unknown) => browser.runtime.sendMessage(message);
