import {Piece} from '../model/transform';
import {Point} from '../model/select';
import {BitmapSession} from './session';
import {imagePiece} from './use';
import {Carried, carry, isCarried} from '@/ui/imageClipboard';

/**
 * 复制、剪切、粘贴。
 *
 * 最后一次复制的是谁就贴谁，见 ui/imageClipboard。贴自己的用这里记着的一份：没有压缩过，也记得原来的位置。
 */

interface Copied {
    piece: Piece;
    /** 原来的左上角，减掉了画布原点，画布变过大小也对得上。 */
    at: Point;
    carried: Carried;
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
    copied = {piece, at: {x: box.x - origin.x, y: box.y - origin.y}, carried: carry(encode(piece))};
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
    if (mine && (!file || await isCarried(mine.carried, file))) {
        pasteOwn(session, mine);
        return true;
    }
    if (!file) {
        return false;
    }
    session.paste(await imagePiece(file));
    return true;
};

export const canPaste = (): boolean => copied !== null;

/** 菜单里的「粘贴」：没有粘贴事件，只能用自己这份。 */
export const pasteCopied = (session: BitmapSession): void => {
    if (copied) {
        pasteOwn(session, copied);
    }
};
