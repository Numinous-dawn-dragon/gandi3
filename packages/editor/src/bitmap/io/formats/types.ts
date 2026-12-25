import {BitmapDoc} from '../../model/doc';
import {ClipPlan} from '@/animation/importers';

/**
 * 别的绘画软件的文件 ↔ 位图文档。
 *
 * 每种格式一个文件，只导出 read / write；认格式、按需加载在 index.ts。读写都不碰 DOM、不碰 VM，
 * 所以能在 Node 里测，也能放进 worker。
 */

export interface Drawing {
    /** 一帧一份，尺寸都一样；不是动画就一份。图层第一个在最上面，和 BitmapDoc 一致。 */
    frames: BitmapDoc[];
    /** 每帧停留多少毫秒；不是动画时是空的。 */
    durations: number[];
    clips: ClipPlan[];
    /**
     * 没能原样带过来的东西，给人看的一句一条，已经过 t()，不重复。
     * 只写看得出差别的：「3 个文字图层转成了像素」。
     */
    lost: string[];
}

export interface Saved {
    bytes: Uint8Array;
    lost: string[];
}

export type Read = (bytes: Uint8Array) => Promise<Drawing>;
export type Write = (drawing: Omit<Drawing, 'lost'>) => Promise<Saved>;

/** 读得进来的最大边长；更大的在读完之后由调用方缩小。 */
export const MAX_READ_SIDE = 16384;
