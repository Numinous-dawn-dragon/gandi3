import {engine} from '@/vm/engine';

/** 能当贴图用的造型：图、在舞台上多大。 */
export interface Picture {
    /** 造型 id。 */
    id: string;
    name: string;
    /** 图的内容变了就不一样。 */
    stamp: string;
    canvas: HTMLCanvasElement;
    /** 舞台单位。 */
    width: number;
    height: number;
    /** 像素画，放大了保持硬边。 */
    crisp: boolean;
    /** 不透明的像素占几成。 */
    cover: number;
    url: string;
}

/** 造型记录是 VM 的活对象，没有类型。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Costume = any;

const known = new Map<string, Promise<Omit<Picture, 'id' | 'name'> | null>>();
const KEEP = 200;

const load = (url: string): Promise<HTMLImageElement> => new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('image'));
    image.src = url;
});

/** 颜色不多的位图当像素画，和渲染器的判断一致就行，差一点只影响编辑器里的预览。 */
const CRISP_COLOURS = 200;

const read = async (costume: Costume): Promise<Omit<Picture, 'id' | 'name'> | null> => {
    const url = costume.asset?.encodeDataURI?.();
    if (!url) {
        return null;
    }
    const image = await load(url);
    const vector = costume.dataFormat === 'svg';
    // 矢量图多画细一点，镜头推近了也清楚
    const sharp = vector ? Math.min(6, 1400 / Math.max(image.width, image.height, 1)) : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * sharp));
    canvas.height = Math.max(1, Math.round(image.height * sharp));
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return null;
    }
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const colours = new Set<number>();
    let solid = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 200) {
            solid++;
        }
        if (colours.size < CRISP_COLOURS) {
            colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        }
    }
    const resolution = vector ? 1 : costume.bitmapResolution || 1;
    // 舞台按皮肤的大小铺贴图，这里要用同一个数
    const size = typeof costume.skinId === 'number' ? engine.vm.runtime.renderer?.getSkinSize?.(costume.skinId) : null;
    return {
        stamp: costume.assetId, canvas, width: size?.[0] || image.width / resolution, height: size?.[1] || image.height / resolution,
        crisp: !vector && colours.size < CRISP_COLOURS, cover: solid / (data.length / 4), url
    };
};

/** 一个角色里能当贴图的造型。立体造型自己的那张图是自动画出来的，不算。 */
export const picturesOf = async (costumes: Costume[]): Promise<Map<string, Picture>> => {
    const usable = costumes.filter(costume => !costume.solid && costume.assetId);
    const all = await Promise.all(usable.map(async costume => {
        const key = String(costume.assetId);
        let reading = known.get(key);
        if (!reading) {
            reading = read(costume).catch(() => null);
            known.set(key, reading);
            if (known.size > KEEP) {
                known.delete(known.keys().next().value as string);
            }
        }
        const picture = await reading;
        if (!picture) {
            // 图还没装好的下次再读
            known.delete(key);
            return null;
        }
        return {...picture, id: String(costume.id), name: String(costume.name)};
    }));
    return new Map(all.filter((picture): picture is Picture => picture !== null).map(picture => [picture.id, picture]));
};
