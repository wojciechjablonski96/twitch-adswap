export type Logger = (...args: unknown[]) => void;

export function createLogger(prefix: string, enabled: boolean): Logger {
    return enabled ? (...args) => console.log(prefix, ...args) : () => {};
}
