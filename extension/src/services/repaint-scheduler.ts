/**
 * Coalesces "the vocabulary changed" notifications into as few repaints as possible.
 *
 * A repaint re-reads the whole replica and rebuilds the cached HTML of every subtitle line, so it must not run:
 *  - once per notification (a web import emits dozens): notifications are debounced, but never for longer than
 *    `maxWaitMs`, so a steady stream cannot postpone the repaint forever;
 *  - in a tab nobody is looking at: the tab is marked dirty and repainted when it becomes visible again;
 *  - overlapped with itself: a notification that arrives while a repaint runs schedules exactly one more afterwards.
 */
interface RepaintSchedulerOptions {
    /** The expensive work. A rejection is logged and does not stop later repaints. */
    run: () => Promise<void>;
    debounceMs?: number;
    maxWaitMs?: number;
    /** Defaults to `document.hidden`. */
    isHidden?: () => boolean;
    /** Defaults to `document`; receives `visibilitychange`. */
    visibilityTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

interface RepaintScheduler {
    notify(): void;
    /** True while a repaint is owed (scheduled, waiting for the tab to be visible, or running). */
    readonly dirty: boolean;
    dispose(): void;
}

export const createRepaintScheduler = (options: RepaintSchedulerOptions): RepaintScheduler => {
    const debounceMs = options.debounceMs ?? 400;
    const maxWaitMs = options.maxWaitMs ?? 3000;
    const isHidden = options.isHidden ?? (() => typeof document !== 'undefined' && document.hidden);
    const target = options.visibilityTarget ?? (typeof document !== 'undefined' ? document : undefined);

    let dirty = false;
    let running = false;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** When the oldest notification still waiting arrived (for the max wait). */
    let firstNotifyAt = 0;

    const clearTimer = () => {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
    };

    const schedule = () => {
        if (disposed || !dirty || running || isHidden()) {
            return;
        }

        const now = Date.now();
        if (timer === undefined) {
            firstNotifyAt = now;
        }
        clearTimer();
        const delay = Math.max(0, Math.min(debounceMs, firstNotifyAt + maxWaitMs - now));
        timer = setTimeout(() => {
            timer = undefined;
            void fire();
        }, delay);
    };

    const fire = async () => {
        if (disposed || !dirty || running) {
            return;
        }
        if (isHidden()) {
            // Stays dirty: repainted by `onVisibilityChange`.
            return;
        }

        dirty = false;
        running = true;
        try {
            await options.run();
        } catch (e) {
            console.error('[LN Integration] Repaint failed', e);
        } finally {
            running = false;
        }

        // Notified while running: one more pass, not one per notification.
        if (dirty) {
            schedule();
        }
    };

    const onVisibilityChange = () => {
        if (!isHidden() && dirty) {
            schedule();
        }
    };

    target?.addEventListener('visibilitychange', onVisibilityChange);

    return {
        notify() {
            dirty = true;
            schedule();
        },
        get dirty() {
            return dirty || running;
        },
        dispose() {
            disposed = true;
            clearTimer();
            target?.removeEventListener('visibilitychange', onVisibilityChange);
        },
    };
};
