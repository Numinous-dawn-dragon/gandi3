import type {Loaded} from './trimesh';

/** 模型用的贴图什么格式都有，作品里只存 PNG 和 JPG。浏览器认得的让浏览器解，TGA 自己解，别的（PSD、DDS、TIFF）不支持。 */

const MAX_SIDE = 8192;

/** TGA：没压缩的和行程压缩的，真彩色、灰度、带调色板。认不出来是 null。 */
export const readTga = (file: Uint8Array): {width: number; height: number; data: Uint8ClampedArray} | null => {
    if (file.length < 18) {
        return null;
    }
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const [mapped, type, bits, flags] = [file[1], file[2], file[16], file[17]];
    const [width, height] = [view.getUint16(12, true), view.getUint16(14, true)];
    const kind = type & 7;
    if (mapped > 1 || ![1, 2, 3].includes(kind) || (type & ~11) || !width || !height || Math.max(width, height) > MAX_SIDE || ![8, 15, 16, 24, 32].includes(bits)) {
        return null;
    }
    const colourOf = (at: number, depth: number): [number, number, number, number] => {
        if (depth === 8) {
            return [file[at], file[at], file[at], 255];
        }
        if (depth < 24) {
            const n = view.getUint16(at, true);
            return [((n >> 10) & 31) * 255 / 31, ((n >> 5) & 31) * 255 / 31, (n & 31) * 255 / 31, 255];
        }
        return [file[at + 2], file[at + 1], file[at], depth === 32 ? file[at + 3] : 255];
    };
    const [first, count, depth] = [view.getUint16(3, true), view.getUint16(5, true), file[7]];
    const table = 18 + file[0];
    let at = table + (mapped ? count * Math.ceil(depth / 8) : 0);
    const wide = Math.ceil(bits / 8);
    const data = new Uint8ClampedArray(width * height * 4);
    const pixel = (from: number): [number, number, number, number] => (kind === 1 ?
        colourOf(table + (((bits === 8 ? file[from] : view.getUint16(from, true)) - first) * Math.ceil(depth / 8)), depth) : colourOf(from, bits));
    let i = 0;
    const put = (colour: [number, number, number, number]): void => {
        const [column, row] = [i % width, Math.floor(i / width)];
        // 默认从左下角开始存
        data.set(colour, ((((flags & 32) ? row : height - 1 - row) * width) + ((flags & 16) ? width - 1 - column : column)) * 4);
        i++;
    };
    try {
        while (i < width * height) {
            const head = type & 8 ? file[at++] : 127;
            const run = Math.min((head & 127) + 1, (width * height) - i);
            if (at + wide > file.length) {
                return null;
            }
            if (head & 128) {
                const colour = pixel(at);
                for (let k = 0; k < run; k++) {
                    put(colour);
                }
                at += wide;
            } else {
                for (let k = 0; k < run; k++, at += wide) {
                    put(pixel(at));
                }
            }
        }
    } catch {
        return null;
    }
    // 有的软件写 32 位却把透明度全填 0
    if (data.every((n, k) => k % 4 !== 3 || n === 0)) {
        for (let k = 3; k < data.length; k += 4) {
            data[k] = 255;
        }
    }
    return {width, height, data};
};

const canvasOf = (width: number, height: number): {canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D} => {
    const canvas = Object.assign(document.createElement('canvas'), {width, height});
    return {canvas, ctx: canvas.getContext('2d', {willReadFrequently: true}) as CanvasRenderingContext2D};
};
/** 看得见的镂空才算，几个半透明的边角不算。 */
const hasHoles = (image: CanvasImageSource): boolean => {
    const {ctx} = canvasOf(128, 128);
    ctx.drawImage(image, 0, 0, 128, 128);
    const {data} = ctx.getImageData(0, 0, 128, 128);
    let clear = 0;
    for (let i = 3; i < data.length; i += 4) {
        clear += data[i] < 100 ? 1 : 0;
    }
    return clear > 80;
};
const pngOf = (canvas: HTMLCanvasElement): Promise<Uint8Array | null> => new Promise(resolve => canvas.toBlob(blob => void (blob ? blob.arrayBuffer().then(bytes => resolve(new Uint8Array(bytes))) : resolve(null)), 'image/png'));

export const loadImage = async (bytes: Uint8Array, name: string): Promise<Loaded | null> => {
    const format = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpg' : null;
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart])).catch(() => null);
    if (bitmap) {
        const holes = format !== 'jpg' && hasHoles(bitmap);
        if (format) {
            bitmap.close();
            return {name, bytes, format, holes};
        }
        const {canvas, ctx} = canvasOf(bitmap.width, bitmap.height);
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const png = await pngOf(canvas);
        return png && {name, bytes: png, format: 'png', holes};
    }
    const tga = /\.tga$/i.test(name) ? readTga(bytes) : null;
    if (!tga) {
        return null;
    }
    const {canvas, ctx} = canvasOf(tga.width, tga.height);
    ctx.putImageData(new ImageData(tga.data as unknown as ImageDataArray, tga.width, tga.height), 0, 0);
    const png = await pngOf(canvas);
    return png && {name, bytes: png, format: 'png', holes: hasHoles(canvas)};
};
