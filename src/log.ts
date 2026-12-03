// Console helpers. We capture the native console methods at document_start,
// before the page has a chance to wrap or silence them.

const nativeLog = console.log.bind(console);
const nativeWarn = console.warn.bind(console);
const nativeTable = console.table.bind(console);

const TAG = '%c[VoiceBalance]';
const STYLE = 'color:#7c5cff;font-weight:bold';

export function log(...args: unknown[]): void {
  nativeLog(TAG, STYLE, ...args);
}

export function warn(...args: unknown[]): void {
  nativeWarn(TAG, STYLE, ...args);
}

export function table(data: unknown): void {
  nativeTable(data);
}

/** Short, human-friendly form of a long track/stream id. */
export function shortId(id: string): string {
  return id.replace(/[{}]/g, '').slice(0, 8);
}
