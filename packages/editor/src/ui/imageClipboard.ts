import {isSourceReadOnly} from '@/client/sourcePolicy';

/**
 * 画板的复制，同时放一张图进系统剪贴板。
 *
 * 画板各有自己的剪贴板（图形、像素），系统剪贴板放不下那些。但只记在自己这里，之前截的图就还留在系统
 * 剪贴板里，粘贴时分不清哪个是后来复制的。所以复制时也写一张图进去：粘贴时拿到的还是这张，就用自己那份；
 * 不是，说明后来在别处又复制了。写进去的图别的软件也能贴。
 */

export interface Carried {
    png: Promise<Blob>;
    /** 写进系统剪贴板了没有；null 是还在写。 */
    written: boolean | null;
    /** 复制之后切走过窗口，或者在别的画板里又复制过。写不进系统剪贴板时只能靠它猜。 */
    left: boolean;
}

let last: Carried | null = null;
if (typeof window !== 'undefined') {
    window.addEventListener('blur', () => {
        if (last) last.left = true;
    });
}

/** 要在按键或点击里直接调用，不然浏览器不让写。 */
export const carry = (png: Promise<Blob>): Carried => {
    if (last) last.left = true;
    const mine: Carried = {png, written: null, left: false};
    last = mine;
    png.catch(() => undefined);
    // 只开放查看源码的作品，素材不能带出去。
    if (isSourceReadOnly()) {
        mine.written = false;
        return mine;
    }
    try {
        navigator.clipboard.write([new ClipboardItem({'image/png': png})]).then(() => {
            mine.written = true;
        }, () => {
            mine.written = false;
        });
    } catch {
        // 不是 https，或者浏览器不支持。
        mine.written = false;
    }
    return mine;
};

const pixelsOf = (image: ImageBitmap): Uint8ClampedArray => {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d', {willReadFrequently: true}) as CanvasRenderingContext2D;
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, image.width, image.height).data;
};

/** 进出系统剪贴板会重新压一次，半透明的地方颜色会差一点。 */
const same = async (one: Blob, other: Blob): Promise<boolean> => {
    const [p, q] = await Promise.all([createImageBitmap(one), createImageBitmap(other)]);
    if (p.width !== q.width || p.height !== q.height) {
        return false;
    }
    const [a, b] = [pixelsOf(p), pixelsOf(q)];
    const step = Math.max(1, Math.floor(a.length / 4 / 20000)) * 4;
    for (let i = 0; i < a.length; i += step) {
        if (Math.abs(a[i + 3] - b[i + 3]) > 3 ||
            (a[i + 3] > 200 && [0, 1, 2].some(c => Math.abs(a[i + c] - b[i + c]) > 6))) {
            return false;
        }
    }
    return true;
};

/** 系统剪贴板里的这张图，是不是还是当初写进去的那张。 */
export const isCarried = async (mine: Carried, file: Blob): Promise<boolean> => {
    if (mine.written !== true && !mine.left) {
        return true;
    }
    try {
        return await same(await mine.png, file);
    } catch {
        return false;
    }
};
