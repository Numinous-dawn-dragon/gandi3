import {Box, SurfaceEdit, TILE, unionBox} from './surface';
import {Brush, Dab} from './brush';
import {Ink, stampDabs} from './stroke';
import {RGB} from './colour';

/**
 * 涂抹：笔尖带着一小块颜料走，每个印章和底下的画面互相混一点。
 *
 * 给了 paint 就是混色笔刷：每一步再补一点当前颜色，画着画着混进底下的颜色。
 * 和画笔共用笔刷库，笔尖形状、间距、压感都照用。颜料按预乘存，透明的地方不会带出黑边。
 */
export class Smudge {
    private readonly edit: SurfaceEdit;
    private readonly brush: Brush;
    /** 0–1：越大拖得越远。 */
    private readonly strength: number;
    private readonly selection: Uint8Array | null;
    private readonly keepAlpha: boolean;
    private readonly paint: {colour: RGB; load: number} | null;
    private readonly tip: Ink;
    private readonly side: number;
    private carry: Float32Array | null = null;

    constructor (
        edit: SurfaceEdit, brush: Brush, size: number,
        options: {strength: number; selection: Uint8Array | null; keepAlpha: boolean; paint?: {colour: RGB; load: number}}
    ) {
        this.edit = edit;
        // 混多少由强度管；笔刷自己的浓度再乘一遍，软笔刷几乎拖不动。
        this.brush = {...brush, flow: 1};
        this.strength = Math.min(0.99, Math.max(0, options.strength));
        this.selection = options.selection;
        this.keepAlpha = options.keepAlpha;
        this.paint = options.paint ?? null;
        this.tip = new Ink(edit.surface);
        this.side = (Math.ceil(Math.max(1, size) * 0.75) * 2) + 3;
    }

    add (dabs: readonly Dab[]): Box | null {
        let changed: Box | null = null;
        for (const dab of dabs) {
            const box = this.dab(dab);
            changed = unionBox(changed, box);
        }
        return changed;
    }

    private dab (dab: Dab): Box | null {
        const {edit: {surface}, side, strength, selection} = this;
        const half = (side - 1) / 2;
        const box = {x: Math.floor(dab.x) - half, y: Math.floor(dab.y) - half, width: side, height: side};
        const pixels = surface.read(box);
        const {paint} = this;
        // 混色笔刷从落笔前的画面蘸颜色。印章叠得密，看现在的画面蘸到的全是自己刚画的。
        const ground = paint ? this.edit.readOriginal(box) : pixels;
        const load = paint ? [...paint.colour, 1] : null;
        let carry = this.carry;
        // 涂抹的第一下只是蘸颜料；混色笔刷笔上本来就有颜料，直接画。
        const first = !carry && !load;
        if (!carry) {
            carry = new Float32Array(side * side * 4);
            if (load) {
                for (let i = 0; i < carry.length; i++) {
                    carry[i] = load[i % 4];
                }
            }
            this.carry = carry;
        }
        if (!first) {
            stampDabs(this.tip, this.brush, [{...dab, flow: 1}]);
        }
        const inked = this.tip.dirty;
        this.tip.dirty = null;
        for (let y = 0, i = 0; y < side; y++) {
            for (let x = 0; x < side; x++, i++) {
                const p = i * 4;
                const alpha = pixels[p + 3] / 255;
                const under = [pixels[p] * alpha, pixels[p + 1] * alpha, pixels[p + 2] * alpha, alpha];
                if (first) {
                    carry.set(under, p);
                    continue;
                }
                const px = box.x + x;
                const py = box.y + y;
                if (inked && px >= inked.x && py >= inked.y && px < inked.x + inked.width && py < inked.y + inked.height) {
                    const tile = this.tip.tile((Math.floor(py / TILE) * surface.columns) + Math.floor(px / TILE));
                    const at = ((py % TILE) * TILE) + (px % TILE);
                    let k = tile[at] * strength;
                    tile[at] = 0;
                    if (selection) {
                        k *= selection[(py * surface.width) + px] / 255;
                    }
                    if (k > 0) {
                        const a = alpha + ((carry[p + 3] - alpha) * k);
                        if (a > 0 && !(this.keepAlpha && alpha === 0)) {
                            for (let c = 0; c < 3; c++) {
                                pixels[p + c] = (under[c] + ((carry[p + c] - under[c]) * k)) / a;
                            }
                        }
                        if (!this.keepAlpha) {
                            pixels[p + 3] = a * 255;
                        }
                    }
                }
                const depth = ground[p + 3] / 255;
                for (let c = 0; c < 4; c++) {
                    // pixels 这时已经写过了，涂抹要用写之前的 under。
                    const from = !paint ? under[c] : c === 3 ? depth : ground[p + c] * depth;
                    carry[p + c] = from + ((carry[p + c] - from) * strength);
                    if (load && paint) {
                        // 底下是空的就没有颜色可混，补满。
                        carry[p + c] += (load[c] - carry[p + c]) * (1 - (depth * (1 - paint.load)));
                    }
                }
            }
        }
        if (first || !inked) {
            return null;
        }
        this.edit.write(box, pixels);
        return box;
    }
}
