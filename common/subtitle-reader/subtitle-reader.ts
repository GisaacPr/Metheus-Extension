import { compile as parseAss } from 'ass-compiler';
import SrtParser from '@qgustavor/srt-parser';
import { WebVTT } from 'vtt.js';
import { XMLParser } from 'fast-xml-parser';
import { decodeHtml } from './decode-html';
import { decodeSubtitleBytes } from './decode-subtitle-bytes';
import { mergeAsrCues } from './merge-asr-cues';
import { SubtitleHtml, SubtitleTextImage, Token, Tokenization } from '@metheus/common';

const vttClassRegex = /<(\/)?c(\.[^>]*)?>/g;
const assNewLineRegex = RegExp(/\\[nN]/, 'ig');
// \h = hard space; ass-compiler leaves it as literal text.
const assHardSpaceRegex = /\\h/g;
// Character classes shared by the Netflix ruby regexes below so they cannot drift apart.
const netflixRubyKanaClass = '\\p{sc=Hira}\\p{sc=Kana}';
const netflixRubyBaseClass = `${netflixRubyKanaClass}\\p{sc=Han}々〆〤ヶ`;
// Invisible sentinel placed before a ruby base so netflixRubyRegex cannot capture back
// into preceding kanji or kana. U+2063 is an invisible separator that in practice never
// appears in subtitle text and is a valid scalar, so extension loaders accept it in
// bundled files. The optional leading match consumes it.
const netflixRubyBaseMarker = '\u2063';
const netflixRubyRegex = new RegExp(
    `${netflixRubyBaseMarker}?([${netflixRubyBaseClass}]+)\\((?=[^)]*[${netflixRubyKanaClass}])([^)]+)\\)`,
    'gu'
);
// A base is fenceable when every character is rubyable and the reading has kana before
// any closing paren, which is when netflixRubyRegex matches, so an inserted marker is
// always consumed.
const netflixRubyBaseRegex = new RegExp(`^[${netflixRubyBaseClass}]+$`, 'u');
const netflixRubyReadingRegex = new RegExp(`^[^)]*[${netflixRubyKanaClass}]`, 'u');

interface SubtitleNode {
    start: number;
    end: number;
    text: string;
    textImage?: SubtitleTextImage;
    track: number;
    tokenization?: Tokenization;
}

interface TextFilter {
    regex: RegExp;
    replacement: string;
}

const sortVttCue = (a: VTTCue, b: VTTCue) => {
    if (typeof a.line === 'number' && typeof b.line === 'number') {
        if (a.line < b.line) {
            return -1;
        }

        if (a.line > b.line) {
            return 1;
        }

        if (typeof a.position === 'number' && typeof b.position === 'number') {
            if (a.position < b.position) {
                return -1;
            }

            if (a.position > b.position) {
                return 1;
            }

            return 0;
        }
    }

    return 0;
};

const sortVttCues = (list: VTTCue[]) => {
    if (list.length <= 1) {
        return list;
    }

    return list.sort(sortVttCue);
};

// Tope de tamano de los archivos de subtitulos de texto (se leen enteros en memoria).
const maxSubtitleFileBytes = 50 * 1024 * 1024;
// Texto mas largo que esto no se pasa por el regex del usuario (evita retroceso catastrofico).
const maxRegexFilterTextLength = 5000;

// La hora es opcional ("00:04,000 --> 00:05,000" circula en archivos hechos a mano): sin ella el parser
// de la libreria pegaba el cue al anterior.
const srtTimeRegex = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d+)\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d+)/;
// Coordenadas de posicion en la linea de tiempo ("--> 00:00:03,000 X1:100 X2:200 Y1:10 Y2:20"): la libreria
// las dejaba como primera linea del texto del subtitulo.
const srtCoordinatesRegex = /-->[^\n]*\sX1:\s*\d+/;

const countSrtBlocks = (text: string) =>
    text
        .replace(/\r\n?/g, '\n')
        .split(/\n[ \t]*\n/)
        .filter((block) => block.includes('-->')).length;

const srtSeconds = (h: string | undefined, m: string, s: string, fraction: string) =>
    Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number('0.' + fraction);

const parseSrtLenient = (text: string) => {
    const nodes: { id: string; startTime: number; endTime: number; text: string }[] = [];

    for (const block of text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
        const lines = block.split('\n');
        const timeIndex = lines.findIndex((line) => line.includes('-->'));
        const match = timeIndex === -1 ? null : srtTimeRegex.exec(lines[timeIndex]);

        if (match === null) {
            continue;
        }

        nodes.push({
            id: String(nodes.length + 1),
            startTime: srtSeconds(match[1], match[2], match[3], match[4]),
            endTime: srtSeconds(match[5], match[6], match[7], match[8]),
            text: lines
                .slice(timeIndex + 1)
                .join('\n')
                .trim(),
        });
    }

    return nodes;
};

export default class SubtitleReader {
    private readonly _textFilter?: TextFilter;
    private readonly _removeXml: boolean;
    private readonly _convertNetflixRuby: boolean;
    private readonly _pgsWorkerFactory: () => Promise<Worker>;
    private xmlParser?: XMLParser;

    constructor({
        regexFilter,
        regexFilterTextReplacement,
        subtitleHtml,
        convertNetflixRuby,
        pgsParserWorkerFactory: pgsWorkerFactory,
    }: {
        regexFilter: string;
        regexFilterTextReplacement: string;
        subtitleHtml: SubtitleHtml;
        convertNetflixRuby: boolean;
        pgsParserWorkerFactory: () => Promise<Worker>;
    }) {
        let regex: RegExp | undefined;

        try {
            regex = regexFilter.trim() === '' ? undefined : new RegExp(regexFilter, 'gv');
        } catch (e) {
            console.warn('Invalid subtitle regex filter, ignoring it', e);
            regex = undefined;
        }

        if (regex === undefined) {
            this._textFilter = undefined;
        } else {
            this._textFilter = { regex, replacement: regexFilterTextReplacement };
        }

        this._removeXml = subtitleHtml === SubtitleHtml.remove;
        this._convertNetflixRuby = convertNetflixRuby;

        this._pgsWorkerFactory = pgsWorkerFactory;
    }

    /**
     * `fileTracks[i]` is the track of `files[i]`. Several files can share a track (the segments of one HLS/DASH
     * track): without it, flatten put every file, from every track, on track 0.
     */
    async subtitles(files: File[], flatten?: boolean, fileTracks?: number[]) {
        const allNodes = (
            await Promise.all(files.map((f, i) => this._subtitles(f, fileTracks?.[i] ?? (flatten === true ? 0 : i))))
        )
            .flatMap((nodes) => nodes)
            .filter((node) => node.textImage !== undefined || node.text !== '')
            .sort((n1, n2) => n1.start - n2.start);

        if (this._convertNetflixRuby) {
            if (flatten) {
                // Flattened output keeps inline base(reading) without tokenizing, so
                // the ruby base markers are simply dropped here.
                for (const node of allNodes) {
                    node.text = node.text.replaceAll(netflixRubyBaseMarker, '');
                }
            } else {
                for (const node of allNodes) {
                    this._convertNetflixRubyToHtml(node);
                }
            }
        }

        if (flatten) {
            return this._deduplicate(allNodes);
        }

        return allNodes;
    }

    private _deduplicate(nodes: SubtitleNode[]) {
        const deduplicated: SubtitleNode[] = [];
        // Per track: the cue a segment repeats from the previous one can have another track's cue in between.
        const lastByTrack = new Map<number, SubtitleNode>();

        for (const node of nodes) {
            const last = lastByTrack.get(node.track);

            if (last === undefined || !this._isSame(node, last)) {
                deduplicated.push(node);
                lastByTrack.set(node.track, node);
            }
        }

        return deduplicated;
    }

    private _isSame(a: SubtitleNode, b: SubtitleNode) {
        if (a.textImage || b.textImage) {
            return false;
        }

        return a.start === b.start && a.end === b.end && a.text === b.text;
    }

    async _subtitles(file: File, track: number): Promise<SubtitleNode[]> {
        // Archivo vacio = la pista que no se pudo bajar (subtitle-track-loader deja uno en su lugar) o "sin subtitulo".
        // Los formatos XML/JSON/PGS fallaban al parsearlo y tiraban abajo tambien las pistas que si llegaron.
        if (file.size === 0) {
            return [];
        }

        if (file.name.endsWith('.srt') || file.name.endsWith('.subrip')) {
            const parser = new SrtParser({ numericTimestamps: true });
            const srtText = await this._readText(file);
            let nodes = parser.fromSrt(srtText);
            // El parser deja pegados al cue anterior los bloques que no calzan con su regex.
            // Si hay mas bloques con '-->' que cues, se reparsea de forma tolerante.
            if (nodes.length < countSrtBlocks(srtText) || srtCoordinatesRegex.test(srtText)) {
                nodes = parseSrtLenient(srtText);
            }
            return nodes.map((node) => {
                return {
                    start: Math.floor((node.startTime as number) * 1000),
                    end: Math.floor((node.endTime as number) * 1000),
                    text: this._filterText(node.text),
                    track: track,
                };
            });
        }

        if (file.name.endsWith('.vtt') || file.name.endsWith('.nfvtt')) {
            return new Promise((resolve, reject) => {
                const isFromNetflix = file.name.endsWith('.nfvtt');
                const parser = new WebVTT.Parser(window, WebVTT.StringDecoder());
                const allBuffers: VTTCue[][] = [];
                let lastTimestamp: number | undefined = undefined;
                let buffer: VTTCue[] = [];

                parser.oncue = (c: VTTCue) => {
                    c.text = this._filterText(c.text.replaceAll(vttClassRegex, ''));

                    if (isFromNetflix) {
                        const lines = c.text.split('\n');
                        const newLines: string[] = [];

                        for (const line of lines) {
                            newLines.push(this._fixRTL(line));
                        }
                        c.text = newLines.join('\n');
                    }

                    const startTime = Math.floor(c.startTime * 1000);

                    if (lastTimestamp === undefined || lastTimestamp === startTime) {
                        buffer.push(c);
                    } else {
                        buffer = sortVttCues(buffer);
                        allBuffers.push(buffer);
                        buffer = [c];
                    }

                    lastTimestamp = startTime;
                };
                parser.onflush = () => {
                    buffer = sortVttCues(buffer);
                    allBuffers.push(buffer);
                    const nodes: SubtitleNode[] = [];

                    for (const buffer of allBuffers) {
                        for (const c of buffer) {
                            nodes.push({
                                start: Math.floor(c.startTime * 1000),
                                end: Math.floor(c.endTime * 1000),
                                text: c.text,
                                track: track,
                            });
                        }
                    }

                    resolve(nodes);
                };
                this._readText(file)
                    .then((text) => {
                        // vtt.js solo corta lineas en \n o \r\n: un archivo con \r solo (Mac viejo) daba cero lineas.
                        parser.parse(text.replace(/\r\n?/g, '\n'));
                        parser.flush();
                    })
                    .catch(reject);
            });
        }

        if (file.name.endsWith('.ass')) {
            const nodes = parseAss(await this._readText(file), {});
            return nodes.dialogues.map((dialogue) => {
                return {
                    start: Math.round(dialogue.start * 1000),
                    end: Math.round(dialogue.end * 1000),
                    text: this._filterText(
                        dialogue.slices.flatMap((slice) => slice.fragments.map((fragment) => fragment.text)).join('')
                    )
                        .replace(assNewLineRegex, '\n')
                        .replace(assHardSpaceRegex, '\u00a0'),
                    track: track,
                };
            });
        }

        if (file.name.endsWith('.ytsrv3')) {
            const text = await this._readText(file);
            const xml = this._xmlParser().parse(text);
            // fast-xml-parser entrega un objeto (no un arreglo) si hay un solo <p>.
            const subtitleRows: any[] = [].concat(xml?.['timedtext']?.['body']?.['p'] ?? []);
            const subtitles: SubtitleNode[] = [];
            // Captions with styled effects (outline, shadow) repeat each <p> once per layer: one line, not two.
            const seenRows = new Map<string, SubtitleNode>();

            for (let i = 0; i < subtitleRows.length; i++) {
                const row = subtitleRows[i];

                if (typeof row !== 'object' || row === null) {
                    continue;
                }

                if (typeof row['@_t'] !== 'string' || typeof row['@_d'] !== 'string') {
                    continue;
                }

                const start = Number(row['@_t']);
                let duration = Number(row['@_d']);

                if (Number.isNaN(start) || Number.isNaN(duration)) {
                    continue;
                }

                const parts = [];

                if (typeof row['#text'] === 'string') {
                    parts.push(row['#text']);
                }

                const words = row['s'];

                if (words !== undefined) {
                    if (typeof words === 'object' && Array.isArray(words)) {
                        for (const word of row['s']) {
                            if (typeof word === 'string') {
                                parts.push(word);
                            } else if (typeof word['#text'] === 'string') {
                                parts.push(word['#text']);
                            }
                        }
                    } else if (typeof words === 'string') {
                        // Un solo <s> sin atributos: fast-xml-parser lo da como texto, no como objeto.
                        parts.push(words);
                    } else if (typeof words['#text'] === 'string') {
                        parts.push(words['#text']);
                    }
                }

                // Captions with effects pad words with zero-width spaces ("weeks,\u200b \u200b months"): the browser
                // does not merge those runs, so one gap showed as two. A run with a space is one space.
                const text = parts
                    .join('')
                    .replace(/[ \u200b]*\n[ \u200b\n]*/g, '\n')
                    .replace(/[ \u200b]* [ \u200b]*/g, ' ')
                    .replace(/^[\s\u200b]+|[\s\u200b]+$/g, '');

                if (text) {
                    const nextRow = subtitleRows[i + 1];

                    // Prevent subtitle from overlapping with next one by reading ahead to see where the next one starts.
                    // Usually text rows are separated by empty newline rows.

                    if (nextRow?.['#text'] === '\n' && typeof nextRow['@_t'] === 'string') {
                        const nextStart = Number(nextRow['@_t']);

                        if (!Number.isNaN(nextStart)) {
                            duration = Math.min(duration, nextStart - start);
                        }
                    }

                    const key = `${start}|${text}`;
                    const copyOf = seenRows.get(key);

                    if (copyOf !== undefined) {
                        // The copy that reads ahead to an empty row knows where the next line starts.
                        copyOf.end = Math.min(copyOf.end, start + duration);
                        continue;
                    }

                    const node: SubtitleNode = {
                        start,
                        end: start + duration,
                        text: this._filterText(text),
                        track,
                    };
                    seenRows.set(key, node);
                    subtitles.push(node);
                }
            }

            // Solo las pistas automaticas (asr) traen <s ac="..."> y las filas a="1"; las manuales se respetan tal cual.
            const isAutoGenerated = subtitleRows.some(
                (row) =>
                    typeof row === 'object' &&
                    row !== null &&
                    (row['@_a'] !== undefined || [].concat(row['s'] ?? []).some((s: any) => s?.['@_ac'] !== undefined))
            );

            return isAutoGenerated ? mergeAsrCues(subtitles) : subtitles;
        }

        if (file.name.endsWith('.ytxml')) {
            const text = await this._readText(file);
            const xml = this._xmlParser().parse(text);

            if (Object.keys(xml).length === 0) {
                return [];
            }

            const textNodes: any[] = [].concat(xml?.['transcript']?.['text'] ?? []);
            const subtitles: SubtitleNode[] = [];
            let overlappingCount = 0;
            let lastSubtitle: SubtitleNode | undefined;

            for (let index = 0, length = textNodes.length; index < length; index++) {
                const elm = textNodes[index];

                if (
                    typeof elm !== 'object' ||
                    elm === null ||
                    !('#text' in elm) ||
                    !('@_dur' in elm) ||
                    !('@_start' in elm)
                ) {
                    continue;
                }

                const start = parseFloat(elm['@_start']);
                const subtitle = {
                    start: Math.floor(start * 1000),
                    end: Math.floor((start + parseFloat(elm['@_dur'])) * 1000),
                    text: this._filterText(this._decodeHTML(String(elm['#text']))),
                    track,
                };

                if (lastSubtitle !== undefined && lastSubtitle.end > subtitle.start) {
                    ++overlappingCount;
                }

                subtitles.push(subtitle);
                lastSubtitle = subtitle;
            }

            const probablyAutoGenerated = subtitles.length > 0 && overlappingCount / subtitles.length > 0.5;

            if (probablyAutoGenerated) {
                return subtitles.map((subtitle, index) => {
                    // Remove overlaps if possible since auto-generated YT subs almost always overlap significantly with the previous one
                    if (index < subtitles.length - 1) {
                        return {
                            ...subtitle,
                            end: Math.max(subtitle.start, Math.min(subtitles[index + 1].start - 1, subtitle.end)),
                        };
                    }

                    return subtitle;
                });
            }

            return subtitles;
        }

        if (file.name.endsWith('.sup')) {
            return this._parsePgs(file, track);
        }

        if (file.name.endsWith('.nfimsc')) {
            return this._parseNetflixImsc(await this._readText(file), track);
        }

        if (file.name.endsWith('.dfxp') || file.name.endsWith('ttml2')) {
            const text = await this._readText(file);
            const doc = this._parseXmlDocument(text);
            const root = doc.documentElement;
            const tickRate = Number(root.getAttribute('ttp:tickRate') ?? '') || undefined;
            const frameRate = Number(root.getAttribute('ttp:frameRate') ?? '') || undefined;
            // Todos los <p>, sin importar en cuantos <div> esten repartidos.
            const nodes = Array.from(doc.getElementsByTagNameNS('*', 'p'));
            const subtitles: SubtitleNode[] = [];

            for (let index = 0, length = nodes.length; index < length; index++) {
                const elm = nodes[index];
                const beginAttribute = elm.getAttribute('begin');
                const endAttribute = elm.getAttribute('end');
                const durAttribute = elm.getAttribute('dur');

                if (beginAttribute === null || (endAttribute === null && durAttribute === null)) {
                    continue;
                }

                const start = this._parseTtmlTimestamp(beginAttribute, tickRate, frameRate);
                const end =
                    endAttribute !== null
                        ? this._parseTtmlTimestamp(endAttribute, tickRate, frameRate)
                        : start + this._parseTtmlTimestamp(durAttribute!, tickRate, frameRate);

                // Skip cues whose timestamps did not parse to a finite number.
                if (!Number.isFinite(start) || !Number.isFinite(end)) {
                    continue;
                }

                // Se recorre el DOM en vez de reinterpretar innerHTML como HTML: un <tt:br/> con prefijo
                // (TTML de Amazon) no calzaba con el regex de <br> y pegaba las dos lineas.
                const text = this._ttmlParagraphText(elm);
                subtitles.push({
                    text: this._filterText(text),
                    start,
                    end,
                    track,
                });
            }

            return subtitles;
        }

        if (file.name.endsWith('.bbjson')) {
            const body = JSON.parse(await this._readText(file))?.body;

            if (!Array.isArray(body)) {
                throw new Error('Invalid bbjson subtitle file');
            }

            return body
                .filter((s: any) => typeof s?.content === 'string' && Number.isFinite(s.from) && Number.isFinite(s.to))
                .map((s: any) => ({
                    text: this._filterText(s.content),
                    start: s.from * 1000,
                    end: s.to * 1000,
                    track,
                }));
        }

        throw new Error('Unsupported subtitle file format');
    }

    private async _readText(file: File) {
        if (file.size > maxSubtitleFileBytes) {
            throw new Error(`Subtitle file too large: ${file.name}`);
        }

        return decodeSubtitleBytes(new Uint8Array(await file.arrayBuffer()));
    }

    private _parsePgs(file: File, track: number): Promise<SubtitleNode[]> {
        const subtitles: SubtitleNode[] = [];
        // Lecturas de imagen en curso: 'finished' puede llegar antes de que termine la ultima.
        const pending: Promise<void>[] = [];
        return new Promise((resolve, reject) => {
            let worker: Worker | undefined;

            void (async () => {
                worker = await this._pgsWorkerFactory();
                worker.onmessage = (e) => {
                    void (async () => {
                        switch (e.data.command) {
                            case 'subtitle': {
                                const subtitle = { ...e.data.subtitle, track };
                                const imageBlob = e.data.imageBlob;
                                const read = this._blobToDataUrl(imageBlob).then((dataUrl) => {
                                    subtitle.textImage.dataUrl = dataUrl;
                                    subtitles.push(subtitle);
                                });
                                pending.push(read);
                                await read;
                                break;
                            }
                            case 'finished':
                                await Promise.all(pending);
                                worker?.terminate();
                                // Los mensajes pueden terminar de leerse en otro orden.
                                subtitles.sort((a, b) => a.start - b.start);
                                resolve(subtitles);
                                break;
                            case 'error':
                                worker?.terminate();
                                reject(e.data.error);
                                break;
                        }
                    })().catch((error) => {
                        worker?.terminate();
                        reject(error);
                    });
                };
                worker.onerror = (e) => {
                    const error = e?.error ?? new Error('PGS decoding failed: ' + e?.message);
                    reject(error);
                    worker?.terminate();
                };
                const canvas = document.createElement('canvas');

                const offscreenCanvas = canvas.transferControlToOffscreen();

                // Node ReadableStream clashes with web ReadableStream
                const fileStream = file.stream() as unknown as ReadableStream;
                worker.postMessage({ fileStream, canvas: offscreenCanvas }, [fileStream, offscreenCanvas]);
            })().catch((error) => {
                worker?.terminate();
                reject(error);
            });
        });
    }

    private _blobToDataUrl(blob: Blob) {
        return new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(blob);
            reader.onerror = () => reject(reader.error ?? new Error('Failed to read PGS image'));
            reader.onloadend = () => {
                if (reader.result !== null) {
                    resolve(reader.result as string);
                }
            };
        });
    }
    private _parseTtmlTimestamp(timestamp: string, tickRate?: number, frameRate?: number) {
        timestamp = timestamp.trim();

        // Tick-based time (e.g. IMSC 1.1): "<ticks>t" resolved against ttp:tickRate.
        const tickMatch = /^([0-9]+(?:\.[0-9]+)?)t$/.exec(timestamp);

        if (tickMatch) {
            const ticks = parseFloat(tickMatch[1]);
            // Without a tick rate the value is unparseable, so let the caller drop it.
            return tickRate && tickRate > 0 ? Math.floor((ticks / tickRate) * 1000) : NaN;
        }

        // Offset time with a metric unit, e.g. "1234ms", "12.5s", "90m", "1h".
        const offsetMatch = /^([0-9]+(?:\.[0-9]+)?)(h|m|s|ms)$/.exec(timestamp);

        if (offsetMatch) {
            const value = parseFloat(offsetMatch[1]);

            switch (offsetMatch[2]) {
                case 'h':
                    return Math.floor(value * 3600000);
                case 'm':
                    return Math.floor(value * 60000);
                case 's':
                    return Math.floor(value * 1000);
                case 'ms':
                    return Math.floor(value);
            }
        }

        // Clock time: [[HH:]MM:]SS[.mmm], o SMPTE HH:MM:SS:FF (fotogramas al final).
        // Se acepta coma decimal (p. ej. convertido desde SRT).
        const parts = timestamp.replace(',', '.').split(':');

        if (parts.length > 4 || parts.some((part) => !/^[0-9]+(\.[0-9]+)?$/.test(part))) {
            return NaN;
        }

        let frames = 0;

        if (parts.length === 4) {
            frames = Number(parts.pop()) / (frameRate && frameRate > 0 ? frameRate : 30);
        }

        const milliseconds = Math.floor((parseFloat(parts[parts.length - 1]) + frames) * 1000);
        const minutes = parts.length < 2 ? 0 : Number(parts[parts.length - 2]);
        const hours = parts.length < 3 ? 0 : Number(parts[parts.length - 3]);

        return milliseconds + minutes * 60000 + hours * 3600000;
    }

    // Parses the Netflix IMSC 1.1 (TTML) shape seen in subtitle downloads: tick-based
    // timestamps resolved against ttp:tickRate, and furigana as tts:ruby styles
    // (a container span wrapping a base span and a text span).
    private _parseNetflixImsc(text: string, track: number): SubtitleNode[] {
        const parameterNamespace = 'http://www.w3.org/ns/ttml#parameter';
        const stylingNamespace = 'http://www.w3.org/ns/ttml#styling';
        const doc = this._parseXmlDocument(text);
        const root = doc.documentElement;

        // Resolve namespaced attributes by URI, falling back to the conventional prefix.
        const tickRateAttribute =
            root.getAttributeNS(parameterNamespace, 'tickRate') ?? root.getAttribute('ttp:tickRate');
        const tickRate = Number(tickRateAttribute ?? '') || undefined;
        const frameRate = Number(root.getAttribute('ttp:frameRate') ?? '') || undefined;

        // Map each style id to its ruby role (container/base/text), where defined.
        const rubyRoleByStyleId: { [id: string]: string } = {};

        for (const style of Array.from(doc.getElementsByTagNameNS('*', 'style'))) {
            const id = style.getAttribute('xml:id');
            const role = style.getAttributeNS(stylingNamespace, 'ruby') ?? style.getAttribute('tts:ruby');

            if (id !== null && role !== null) {
                rubyRoleByStyleId[id] = role;
            }
        }

        // A style attribute may list several style ids, so use the first ruby one.
        const rubyRoleOf = (element: Element) => {
            const styleRef = element.getAttribute('style');

            if (styleRef === null) {
                return undefined;
            }

            for (const id of styleRef.trim().split(/\s+/)) {
                const role = rubyRoleByStyleId[id];

                if (role !== undefined) {
                    return role;
                }
            }

            return undefined;
        };

        const subtitles: SubtitleNode[] = [];

        // Collect every <p> regardless of how many <div>s the body splits them across.
        for (const paragraph of Array.from(doc.getElementsByTagNameNS('*', 'p'))) {
            const begin = paragraph.getAttribute('begin');
            const end = paragraph.getAttribute('end');
            const dur = paragraph.getAttribute('dur');

            if (begin === null || (end === null && dur === null)) {
                continue;
            }

            const start = this._parseTtmlTimestamp(begin, tickRate, frameRate);
            const stop =
                end !== null
                    ? this._parseTtmlTimestamp(end, tickRate, frameRate)
                    : start + this._parseTtmlTimestamp(dur!, tickRate, frameRate);

            // Skip cues whose timestamps did not parse to a finite number.
            if (!Number.isFinite(start) || !Number.isFinite(stop)) {
                continue;
            }

            subtitles.push({
                start,
                end: stop,
                text: this._filterText(this._imscParagraphText(paragraph, rubyRoleOf)),
                track,
            });
        }

        return subtitles;
    }

    // Flattens an IMSC <p> to text. Furigana renders inline as base(reading)
    // so the existing _convertNetflixRubyToHtml pass tokenizes it.
    private _imscParagraphText(node: Node, rubyRoleOf: (element: Element) => string | undefined): string {
        let text = '';

        for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === Node.TEXT_NODE) {
                text += child.nodeValue ?? '';
            } else if (child.nodeType === Node.ELEMENT_NODE) {
                const element = child as Element;
                const tag = this._dropTagNamespace(element.tagName).toLowerCase();

                if (tag === 'br') {
                    text += '\n';
                } else if (rubyRoleOf(element) === 'container') {
                    text += this._imscRubyText(element, rubyRoleOf);
                } else {
                    text += this._imscParagraphText(element, rubyRoleOf);
                }
            }
        }

        return text;
    }

    private _imscRubyText(container: Element, rubyRoleOf: (element: Element) => string | undefined): string {
        let base = '';
        let reading = '';

        for (const child of Array.from(container.childNodes)) {
            if (child.nodeType === Node.TEXT_NODE) {
                base += child.nodeValue ?? '';
            } else if (child.nodeType === Node.ELEMENT_NODE) {
                const element = child as Element;

                if (rubyRoleOf(element) === 'text') {
                    reading += element.textContent ?? '';
                } else {
                    base += this._imscParagraphText(element, rubyRoleOf);
                }
            }
        }

        reading = reading.trim();

        if (reading.length === 0) {
            return base;
        }

        // Fence the base from any preceding CJK so tokenization binds the reading to this
        // base alone. Only when the shared regex is sure to match, so the marker is consumed.
        if (this._convertNetflixRuby && this._rubyBaseIsFenceable(base, reading)) {
            return `${netflixRubyBaseMarker}${base}(${reading})`;
        }

        return `${base}(${reading})`;
    }

    // Texto de un <p> TTML: solo <br> corta linea. Con xml:space="default" (lo normal), los saltos e indentacion
    // del XML pretty-printed son espacios, como dice TTML; con "preserve" se respetan.
    private _ttmlParagraphText(paragraph: Element): string {
        let preserve = false;

        for (let node: Element | null = paragraph; node !== null; node = node.parentElement) {
            const space = node.getAttribute('xml:space');

            if (space !== null) {
                preserve = space === 'preserve';
                break;
            }
        }

        const walk = (node: Node): string => {
            let text = '';

            for (const child of Array.from(node.childNodes)) {
                if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
                    const value = child.nodeValue ?? '';
                    text += preserve ? value.replace(/\r\n?/g, '\n') : value.replace(/[ \t\r\n]+/g, ' ');
                } else if (child.nodeType === Node.ELEMENT_NODE) {
                    text +=
                        this._dropTagNamespace((child as Element).tagName).toLowerCase() === 'br' ? '\n' : walk(child);
                }
            }

            return text;
        };

        const lines = walk(paragraph).split('\n');
        return (preserve ? lines : lines.map((line) => line.trim()).filter((line) => line !== '')).join('\n');
    }

    private _rubyBaseIsFenceable(base: string, reading: string): boolean {
        return netflixRubyBaseRegex.test(base) && netflixRubyReadingRegex.test(reading);
    }

    // DOMParser no lanza con XML malformado: devuelve un documento con <parsererror>.
    private _parseXmlDocument(text: string): Document {
        const doc = new DOMParser().parseFromString(text, 'application/xml');

        if (doc.getElementsByTagName('parsererror').length > 0 || doc.documentElement === null) {
            throw new Error('Failed to parse XML subtitle file');
        }

        return doc;
    }

    private _dropTagNamespace(tag: string) {
        const colonIndex = tag.lastIndexOf(':');

        if (colonIndex !== -1) {
            return tag.substring(colonIndex + 1);
        }

        return tag;
    }

    private _fixRTL(line: string): string {
        // Lineal y sin recursion: cada marcador abre un embedding y se cierra con un \u202c al final.
        const lrmCount = line.split('&lrm;').length - 1;
        const rlmCount = line.split('&rlm;').length - 1;

        if (lrmCount + rlmCount === 0) {
            return line;
        }

        return line.replaceAll('&lrm;', '\u202a').replaceAll('&rlm;', '\u202b') + '\u202c'.repeat(lrmCount + rlmCount);
    }

    private _decodeHTML(text: string): string {
        return decodeHtml(text);
    }

    private _convertNetflixRubyToHtml(node: SubtitleNode) {
        if (!node.text) {
            return;
        }

        const tokens: Token[] = [];
        let currentLengthChangeDueToStringReplacement = 0;
        node.text = node.text.replace(netflixRubyRegex, (_match, base, reading, offset) => {
            const adjustedOffset = offset + currentLengthChangeDueToStringReplacement;
            tokens.push({
                pos: [adjustedOffset, adjustedOffset + base.length],
                readings: [{ pos: [0, base.length], reading }],
                states: [],
            });
            currentLengthChangeDueToStringReplacement += base.length - _match.length;
            return base;
        });
        if (tokens.length > 0) {
            node.tokenization = { tokens };
        }
    }

    private _xmlParser() {
        if (this.xmlParser === undefined) {
            this.xmlParser = new XMLParser({
                ignoreAttributes: false,
                trimValues: false,
                parseTagValue: false,
                parseAttributeValue: false,
                // Por defecto corta en 1000 entidades por archivo, y un srv3 largo de YouTube trae miles de
                // &#39; y &amp; (los apostrofos): la pista entera fallaba ("Entity expansion limit exceeded").
                // Sin tope de cantidad; los otros topes (tamano y profundidad de entidades del DOCTYPE) quedan.
                processEntities: { maxTotalExpansions: Infinity },
            });
        }

        return this.xmlParser;
    }

    private _filterText(text: string): string {
        text =
            this._textFilter === undefined || text.length > maxRegexFilterTextLength
                ? text
                : text.replace(this._textFilter.regex, this._textFilter.replacement).trim();

        if (this._removeXml) {
            text = this._decodeHTML(text);
        }

        // ">>" = cambio de hablante en los subtítulos automáticos de YouTube; para estudiar es ruido.
        return text.replace(/(^|\s)(?:>>|&gt;&gt;)(?=\s|$)[ \t]*/g, '$1');
    }

    subtitlesToSrt(subtitles: SubtitleNode[]) {
        const parser = new SrtParser({ numericTimestamps: true });
        const nodes = subtitles.map((subtitleNode, i) => {
            return {
                id: String(i),
                startTime: subtitleNode.start,
                endTime: subtitleNode.end,
                text: subtitleNode.text,
            };
        });
        return parser.toSrt(nodes);
    }

    async filesToSrt(files: File[]) {
        return this.subtitlesToSrt(await this.subtitles(files));
    }
}
