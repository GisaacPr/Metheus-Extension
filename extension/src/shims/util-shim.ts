export function inspect(_value: unknown, _options?: unknown): string {
    return String(_value);
}
inspect.custom = Symbol.for('nodejs.util.inspect.custom');

export function promisify<T extends Function>(fn: T): T & { custom: symbol } {
    const result = ((...args: unknown[]) => {
        return new Promise((resolve, reject) => {
            try {
                const cb = (err: unknown, val: unknown) => (err ? reject(err) : resolve(val));
                fn(...args, cb);
            } catch (err) {
                reject(err);
            }
        });
    }) as unknown as T & { custom: symbol };
    result.custom = Symbol.for('nodejs.util.inspect.custom');
    return result;
}

export default { inspect, promisify };
