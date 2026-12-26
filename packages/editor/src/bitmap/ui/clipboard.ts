import {Piece} from '../model/transform';
import {Point} from '../model/select';
import {BitmapSession} from './session';
import {imagePiece} from './use';

/**
 * 复制、剪切、粘贴。
 *
 * 复制时同时放进系统剪贴板，别的软件能贴，最后一次复制的是谁就贴谁。粘贴时系统剪贴板里有图：和刚才复制的
 * 一样，就用自己这份（没有压缩、记得原来的位置）；不一样，说明后来在别处又复制了，贴新的那张。
 */

interface Copied {
    piece: Piece;
    /** 原来的左上角，减掉了画布原点，画布变过大小也对得上。 */
    at: Point;
    /** 写进系统剪贴板了没有；null 是还在写。 */
    written: boolean | null;
    /** 复制之后窗口切走过：写不进系统剪贴板时，只能靠它猜后来有没有在别处复制。 */
    left: boolean;
}

let copied: Copied | null = null;

const encode = async ({width, height, data}: Piece): Promise<Blob> => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')?.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    return new Promise((done, fail) => {
        canvas.toBlob(blob => (blob ? done(blob) : fail(new Error('PNG'))), 'image/png');
    });
};

/** 放进剪贴板。返回 false 是没有东西可复制。 */
export const copyFrom = (session: BitmapSession): boolean => {
    const got = session.copied();
    if (!got) {
        return false;
    }
    const {piece, box} = got;
    const origin = session.state.doc.origin ?? {x: 0, y: 0};
    const mine: Copied = {piece, at: {x: box.x - origin.x, y: box.y - origin.y}, written: null, left: false};
    copied = mine;
    window.addEventListener('blur', () => {
        mine.left = true;
    }, {once: true});
    try {
        navigator.clipboard.write([new ClipboardItem({'image/png': encode(piece)})]).then(() => {
            mine.written = true;
        }, () => {
            mine.written = false;
        });
    } catch {
        // 不是 https，或者浏览器不支持。
        mine.written = false;
    }
    return true;
};

/** 进出系统剪贴板会重新压一次，半透明的地方颜色会差一点。 */
const same = (a: Piece, b: Piece): boolean => {
    if (a.width !== b.width || a.height !== b.height) {
        return false;
    }
    const step = Math.max(1, Math.floor(a.data.length / 4 / 20000)) * 4;
    for (let p = 0; p < a.data.length; p += step) {
        if (Math.abs(a.data[p + 3] - b.data[p + 3]) > 3 ||
            (a.data[p + 3] > 200 && [0, 1, 2].some(c => Math.abs(a.data[p + c] - b.data[p + c]) > 6))) {
            return false;
        }
    }
    return true;
};

const pasteOwn = (session: BitmapSession, {piece, at}: Copied): void => {
    const {doc: {width, height, origin = {x: 0, y: 0}}} = session.state;
    const [x, y] = [at.x + origin.x, at.y + origin.y];
    // 贴到另一张画上、原来的地方不在画布里时放到正中。
    const fits = x >= 0 && y >= 0 && x + piece.width <= width && y + piece.height <= height;
    session.paste(piece, fits ? {x, y} : null);
};

/** 没有东西可贴时返回 false。 */
export const pasteInto = async (session: BitmapSession, data: DataTransfer | null): Promise<boolean> => {
    const file = [...data?.files ?? []].find(f => f.type.startsWith('image/'));
    const mine = copied;
    if (mine && (!file || mine.written === null || (mine.written === false && !mine.left))) {
        pasteOwn(session, mine);
        return true;
    }
    if (!file) {
        return false;
    }
    const piece = await imagePiece(file);
    if (mine && same(mine.piece, piece)) {
        pasteOwn(session, mine);
    } else {
        session.paste(piece);
    }
    return true;
};

export const canPaste = (): boolean => copied !== null;

/** 菜单里的「粘贴」：没有粘贴事件，只能用自己这份。 */
export const pasteCopied = (session: BitmapSession): void => {
    if (copied) {
        pasteOwn(session, copied);
    }
};
