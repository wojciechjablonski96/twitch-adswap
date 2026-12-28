export type Logger = (...args: unknown[]) => void;

/** Debug log lines kept in the page (and relayed from the worker), for a reader with no access to the console. */
const MAX_RECORDED = 3000;

export function recordLogLine(line: string): void {
    const g = globalThis as { __adswapLog?: string[] };
    const lines = (g.__adswapLog ??= []);
    lines.push(line);
    if (lines.length > MAX_RECORDED) lines.splice(0, lines.length - MAX_RECORDED);
}

function format(arg: unknown): string {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) return String(arg);
    try {
        return JSON.stringify(arg);
    } catch {
        return String(arg);
    }
}

/** The time now, in UTC, as `HH:MM:SS.mmm`: the timestamp every AdSwap console message carries after its prefix. */
export function logTime(): string {
    return new Date().toISOString().slice(11, 23);
}

export function createLogger(prefix: string, enabled: boolean, sink: (line: string) => void = recordLogLine): Logger {
    if (!enabled) return () => {};
    return (...args) => {
        const time = logTime();
        console.log(prefix, time, ...args);
        sink([prefix, time, ...args.map(format)].join(' '));
    };
}

/** What each logger has already shown with `reportError`. */
const reported = new WeakMap<Logger, Set<string>>();

/**
 * Logs an error AdSwap did not expect: a bug, or something Twitch changed. With debug logs off it would leave no trace,
 * so the first one of each kind (`what`) is also shown as a console warning. Not for the failures that are part of
 * normal use, such as a backup that does not answer: those only go to the log.
 */
export function reportError(log: Logger, what: string, ...details: unknown[]): void {
    log(what, ...details);
    let shown = reported.get(log);
    if (!shown) reported.set(log, (shown = new Set()));
    if (shown.has(what)) return;
    shown.add(what);
    console.warn('[AdSwap]', logTime(), what, ...details);
}

/** Runs one setup step. If it throws, reports the error and returns `fallback`, so the steps after it still run. */
export function guarded<T>(log: Logger, what: string, run: () => T, fallback: T): T {
    try {
        return run();
    } catch (error) {
        reportError(log, `${what} setup failed:`, error);
        return fallback;
    }
}
