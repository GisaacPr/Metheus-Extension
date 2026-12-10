/**
 * Runs async tasks one after another. A failed task rejects its own promise only; the next one still runs.
 * Used for read-modify-write cycles on storage, where two interleaved cycles lose one of the writes.
 */
export class SerialQueue {
    private _tail: Promise<unknown> = Promise.resolve();

    run<T>(task: () => Promise<T>): Promise<T> {
        const result = this._tail.then(task, task);
        this._tail = result.catch(() => undefined);
        return result;
    }
}
