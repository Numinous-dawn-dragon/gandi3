// Shared by the browser and Node. Keep the old single-frame wire format for small calls.
export const FRAME_BYTES = 12 * 1024 * 1024;
export const ARCHIVE_BYTES = 256 * 1024 * 1024;
// Allow for base64 and the envelope. This is also the combined reassembly budget per connection.
export const TRANSFER_BYTES = 352 * 1024 * 1024;
export const largeWrites = new Set(['write_files', 'write_file']);
// write_file echoes the complete stored content, even for binary assets.
export const largeResponses = new Set(['read_file', 'list_files', 'export_project', 'write_file', 'run']);
const PART = 1024 * 1024; // UTF-16 units, at most 6 MiB even with JSON escaping
const encoder = new TextEncoder();
export function* slices(text) {
    for (let i = 0; i < text.length;) {
        let end = Math.min(text.length, i + PART);
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        yield text.slice(i, end);
        i = end;
    }
}
export const byteLength = text => {
    let bytes = 0;
    for (const part of slices(text)) bytes += encoder.encode(part).length;
    return bytes;
};

export const sendParts = async (socket, id, text, check) => {
    for (let offset = 0; offset < text.length; offset += PART) {
        while (socket.bufferedAmount > 4 * PART) {
            check();
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        check();
        socket.send(JSON.stringify({type: 'part', id, offset, length: text.length, data: text.slice(offset, offset + PART)}));
    }
};

// Only complete, ordered messages may reach the normal request/response dispatcher.
export class Transfers {
    #active = new Map();
    #used = 0;
    clear(id) {
        if (id === undefined) {
            this.#active.clear();
            this.#used = 0;
        } else {
            this.#used -= this.#active.get(id)?.bytes ?? 0;
            this.#active.delete(id);
        }
    }
    accept({id, offset, length, data}, type) {
        const state = this.#active.get(id) ?? {parts: [], length, offset: 0, bytes: 0};
        if (!Number.isSafeInteger(id) || !Number.isSafeInteger(length) || length < 1 || length > TRANSFER_BYTES ||
            length !== state.length || offset !== state.offset || typeof data !== 'string' ||
            data.length !== Math.min(PART, length - offset)) throw new Error('Invalid transfer sequence');
        const bytes = encoder.encode(data).length;
        if (this.#used + bytes > TRANSFER_BYTES) throw new Error('Transfer budget exceeded');
        this.#used += bytes;
        state.bytes += bytes;
        state.offset += data.length;
        state.parts.push(data);
        this.#active.set(id, state);
        if (state.offset < length) return null;
        this.clear(id);
        const message = JSON.parse(state.parts.join(''));
        if (message?.type !== type || message.id !== id) throw new Error('Transfer envelope mismatch');
        return message;
    }
}
