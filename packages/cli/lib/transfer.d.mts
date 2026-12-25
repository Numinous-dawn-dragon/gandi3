export const FRAME_BYTES: number;
export const ARCHIVE_BYTES: number;
export const TRANSFER_BYTES: number;
export const largeWrites: ReadonlySet<string>;
export const largeResponses: ReadonlySet<string>;
export function byteLength(text: string): number;
export function sendParts(socket: WebSocket, id: number, text: string, check: () => void): Promise<void>;
export class Transfers {
    clear(id?: number): void;
    accept(part: unknown, type: 'request' | 'response'): unknown;
}
