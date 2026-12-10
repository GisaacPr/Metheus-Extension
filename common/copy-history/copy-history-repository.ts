import { CopyHistoryItem, FileModel, SubtitleModel } from '@metheus/common';
import Dexie, { liveQuery } from 'dexie';
import { isSameMining, miningKey, type MiningKey } from './copy-history-display';

class CopyHistoryDatabase extends Dexie {
    copyHistoryItems!: Dexie.Table<CopyHistoryRecord, number>;

    constructor() {
        super('CopyHistoryDatabase');
        this.version(1).stores({
            copyHistoryItems: '++index,id,timestamp',
        });
        this.version(2)
            .stores({
                copyHistoryItems: '++index,id,timestamp',
            })
            .upgrade((trans) => {
                return trans
                    .table('copyHistoryItems')
                    .toCollection()
                    .modify((item) => {
                        const subtitle: SubtitleModel = {
                            text: item.text,
                            textImage: item.textImage,
                            start: item.start,
                            end: item.end,
                            originalStart: item.originalStart,
                            originalEnd: item.originalEnd,
                            track: item.track,
                            index: item.index,
                            richText: item.richText,
                        };
                        item.subtitle = subtitle;
                        delete item.text;
                        delete item.textImage;
                        delete item.start;
                        delete item.end;
                        delete item.originalStart;
                        delete item.originalEnd;
                        delete item.track;

                        if (item.videoFileName || item.audioFileName) {
                            const file: FileModel = {
                                name: item.videoFileName || item.audioFileName,
                                blobUrl: '',
                                playbackRate: item.filePlaybackRate,
                                audioTrack: item.audioTrack,
                            };
                            item.file = file;

                            delete item.videoFileName;
                            delete item.audioFileName;
                            delete item.filePlaybackRate;
                            delete item.audioTrack;
                        }
                    });
            });
        // Indexed by line so a repeated mining is found without loading every row (rows carry their media). The
        // upgrade also collapses the repeats already stored: the same line mined 7 times used to be 7 rows.
        this.version(3)
            .stores({
                copyHistoryItems: '++index,id,timestamp,subtitle.text',
            })
            .upgrade(async (trans) => {
                const table = trans.table('copyHistoryItems');
                const keptByText = new Map<string, MiningKey[]>();
                const repeated: unknown[] = [];

                // Newest first, so the row that stays is the latest one.
                await table
                    .orderBy('index')
                    .reverse()
                    .each((row: CopyHistoryRecord, cursor) => {
                        const key = miningKey(row);
                        const kept = keptByText.get(key.text) ?? [];

                        if (kept.some((other) => isSameMining(other, key))) {
                            repeated.push(cursor.primaryKey);
                        } else {
                            kept.push(key);
                            keptByText.set(key.text, kept);
                        }
                    });

                await table.bulkDelete(repeated);
            });
    }
}

interface CopyHistoryRecord extends CopyHistoryItem {
    index?: number;
    metheusCardId?: string;
    metheusDeckId?: string;
    metheusRequestId?: string;
}

export interface CopyHistoryRepository {
    clear: () => Promise<void>;
    fetch: (count: number) => Promise<CopyHistoryItem[]>;
    liveFetch: (count: number, callback: (items: CopyHistoryItem[]) => void) => () => void;
    save: (item: CopyHistoryItem) => Promise<void>;
    delete: (id: string) => Promise<void>;
    updateMetheusIds: (requestId: string, cardId: string, deckId?: string) => Promise<void>;
}

export class IndexedDBCopyHistoryRepository implements CopyHistoryRepository {
    private readonly _db = new CopyHistoryDatabase();
    private _limit: number;

    constructor(limit: number) {
        this._limit = limit;
    }

    set limit(limit: number) {
        this._limit = limit;
    }

    async clear() {
        await this._db.copyHistoryItems.clear();
    }

    async fetch(count: number): Promise<CopyHistoryItem[]> {
        if (count <= 0) {
            return [];
        }

        const result = await this._db.copyHistoryItems.reverse().limit(count).toArray();
        result.reverse();
        return result;
    }

    liveFetch(count: number, callback: (items: CopyHistoryItem[]) => void): () => void {
        const observable = liveQuery(() => {
            return this.fetch(count);
        });
        const subscription = observable.subscribe(callback);
        return () => subscription.unsubscribe();
    }

    async save(item: CopyHistoryItem) {
        if (this._limit <= 0) {
            return;
        }

        const itemWithMeta = item as CopyHistoryRecord;
        const record: CopyHistoryRecord = {
            id: item.id,
            timestamp: item.timestamp,
            subtitle: item.subtitle,
            surroundingSubtitles: item.surroundingSubtitles,
            subtitleFileName: item.subtitleFileName,
            url: item.url,
            image: item.image,
            audio: item.audio,
            file: item.file,
            mediaTimestamp: item.mediaTimestamp,
            word: item.word,
            metheusCardId: itemWithMeta.metheusCardId,
            metheusDeckId: itemWithMeta.metheusDeckId,
            metheusRequestId: itemWithMeta.metheusRequestId,
        };
        const existingPrimaryKeys = await this._db.copyHistoryItems.where('id').equals(item.id).primaryKeys();

        if (existingPrimaryKeys.length > 0) {
            record.index = existingPrimaryKeys[0];
        } else if (await this._refreshRepeated(record)) {
            return;
        }

        const index = await this._db.copyHistoryItems.put(record);
        await this._prune(index);
    }

    /**
     * The same line (and word) mined again is not a new row: the row that is already there is refreshed, keeping
     * the media of whichever mining actually captured it. Returns whether there was such a row.
     */
    private async _refreshRepeated(record: CopyHistoryRecord): Promise<boolean> {
        if (typeof record.subtitle?.text !== 'string') {
            return false;
        }

        const key = miningKey(record);
        const sameLine = await this._db.copyHistoryItems.where('subtitle.text').equals(record.subtitle.text).toArray();
        const existing = sameLine.find((row) => isSameMining(miningKey(row), key));

        if (existing === undefined) {
            return false;
        }

        await this._db.copyHistoryItems.put({
            ...existing,
            timestamp: record.timestamp,
            word: record.word ?? existing.word,
            image: record.image?.base64 ? record.image : (existing.image ?? record.image),
            audio: record.audio?.base64 ? record.audio : (existing.audio ?? record.audio),
            file: record.file ?? existing.file,
        });
        return true;
    }

    private async _prune(lastIndex: number) {
        const size = await this._db.copyHistoryItems.count();

        if (size > this._limit) {
            const keys = await this._db.copyHistoryItems
                .where('index')
                .belowOrEqual(lastIndex - this._limit)
                .primaryKeys();

            if (keys.length > 0) {
                await this._db.copyHistoryItems.bulkDelete(keys);
            }
        }
    }

    async delete(id: string) {
        const keys = await this._db.copyHistoryItems.where('id').equals(id).primaryKeys();
        await this._db.copyHistoryItems.bulkDelete(keys);
    }

    async updateMetheusIds(requestId: string, cardId: string, deckId?: string): Promise<void> {
        const keys = await this._db.copyHistoryItems.where('id').equals(requestId).primaryKeys();
        if (keys.length === 0) return;
        await this._db.copyHistoryItems.update(keys[0], {
            metheusCardId: cardId,
            metheusDeckId: deckId,
        });
    }
}
