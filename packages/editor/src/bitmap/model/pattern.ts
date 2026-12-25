import {RGB} from './colour';
import {Piece} from './transform';
import {tm} from '@/i18n/core';

/**
 * 图案：一小块图向四周重复。选中图案后，画笔、油漆桶、圈填、形状画出来的都是它。
 *
 * 内置的几种按当前颜色和背景色现算，换颜色就跟着变。
 */
export interface Pattern {
    id: string;
    name: string;
    piece: Piece;
}

type Cell = (x: number, y: number) => 0 | 1 | -1;

/** 1 是前景色，0 是背景色，-1 是透明。 */
const FORMULAS: {id: string; name: string; size: [number, number]; at: Cell}[] = [
    {id: 'checker', name: tm('棋盘'), size: [2, 2], at: (x, y) => ((x + y) & 1 ? 1 : -1)},
    {id: 'dots', name: tm('圆点'), size: [8, 8], at: (x, y) => (Math.hypot(x - 1.5, y - 1.5) < 2 || Math.hypot(x - 5.5, y - 5.5) < 2 ? 1 : -1)},
    {id: 'stripe', name: tm('斜条'), size: [6, 6], at: (x, y) => ((x + y) % 6 < 3 ? 1 : -1)},
    {id: 'line', name: tm('横线'), size: [1, 4], at: (_, y) => (y === 0 ? 1 : -1)},
    {id: 'grid', name: tm('网格'), size: [8, 8], at: (x, y) => (x === 0 || y === 0 ? 1 : -1)},
    {id: 'hatch', name: tm('交叉线'), size: [6, 6], at: (x, y) => ((x + y) % 6 === 0 || (x - y + 6) % 6 === 0 ? 1 : -1)},
    {id: 'brick', name: tm('砖墙'), size: [16, 8], at: (x, y) => (y % 4 === 3 || x === (y < 4 ? 7 : 15) ? 0 : 1)},
    {id: 'scale', name: tm('鱼鳞'), size: [12, 12], at: (x, y) => {
        const ring = (cx: number, cy: number): number => Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const row = y < 6 ? [ring(0, 0), ring(12, 0), ring(6, -6)] : [ring(6, 6), ring(0, 0), ring(12, 0)];
        const near = row.find(d => d <= 6.5);
        return near !== undefined && near > 5.2 ? 1 : 0;
    }}
];

export const patternsOf = (colour: RGB, back: RGB): Pattern[] => FORMULAS.map(({id, name, size: [width, height], at}) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const v = at(i % width, Math.floor(i / width));
        if (v >= 0) {
            data.set([...(v ? colour : back), 255], i * 4);
        }
    }
    return {id, name, piece: {width, height, data}};
});

/** 整数倍放大，边缘保持清楚。 */
export const enlarged = ({width, height, data}: Piece, k: number): Piece => {
    if (k <= 1) {
        return {width, height, data};
    }
    const out = new Uint32Array(width * height * k * k);
    const from = new Uint32Array(data.slice().buffer);
    for (let y = 0, i = 0; y < height * k; y++) {
        for (let x = 0; x < width * k; x++, i++) {
            out[i] = from[(Math.floor(y / k) * width) + Math.floor(x / k)];
        }
    }
    return {width: width * k, height: height * k, data: new Uint8ClampedArray(out.buffer)};
};
