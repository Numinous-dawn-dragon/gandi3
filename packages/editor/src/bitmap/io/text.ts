import {TextSpec} from '../model/doc';
import {Surface} from '../model/surface';

const fontOf = (spec: TextSpec): string =>
    `${spec.italic ? 'italic ' : ''}${spec.bold ? 'bold ' : ''}${spec.size}px ${spec.font}`;

/** 拆成一个个字；带肤色的表情、带声调的字母是好几个码位，不能拆开。 */
const lettersOf = (row: string): string[] => {
    const {Segmenter} = Intl as unknown as {Segmenter?: new () => {segment (text: string): Iterable<{segment: string}>}};
    return Segmenter ? Array.from(new Segmenter().segment(row), s => s.segment) : [...row];
};

/** 一个字一个字转着放到圆弧上；下面几行是同心的弧。 */
const bend = (ctx: CanvasRenderingContext2D, spec: TextSpec, rows: readonly string[], line: number, drop: number): void => {
    const widest = Math.max(...rows.map(row => ctx.measureText(row).width));
    if (!(widest > 0)) {
        return;
    }
    // 往下弯时是负的，后面的式子两边通用。
    const radius = widest / ((spec.curve ?? 0) / 100 * Math.PI);
    const middle = {left: spec.x + (widest / 2), center: spec.x, right: spec.x - (widest / 2)}[spec.align];
    const centre = spec.y + drop + radius;
    ctx.textAlign = 'center';
    rows.forEach((row, i) => {
        const own = radius - (i * line);
        const r = Math.sign(radius) * Math.max(spec.size / 2, own * Math.sign(radius));
        const letters = lettersOf(row);
        const all = ctx.measureText(row).width;
        let before = '';
        for (const letter of letters) {
            const from = ctx.measureText(before).width;
            before += letter;
            const turn = (((from + ctx.measureText(before).width) / 2) - (all / 2)) / r;
            ctx.save();
            ctx.translate(middle + (r * Math.sin(turn)), centre - (r * Math.cos(turn)));
            ctx.rotate(turn);
            ctx.fillText(letter, 0, 0);
            ctx.restore();
        }
    });
};

/** 把文字画成一层像素。x、y 是第一行的起点（按对齐方式是左、中、右）和行顶。 */
export const renderText = (spec: TextSpec, width: number, height: number): Surface => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return new Surface(width, height);
    }
    ctx.font = fontOf(spec);
    ctx.fillStyle = spec.colour;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = spec.align;
    if ('letterSpacing' in ctx) {
        ctx.letterSpacing = `${spec.letterSpacing}px`;
    }
    const line = spec.size * spec.lineHeight;
    const drop = ((line - spec.size) / 2) + (spec.size * 0.86);
    const rows = spec.text.split('\n');
    if (spec.curve) {
        bend(ctx, spec, rows, line, drop);
    } else {
        rows.forEach((row, i) => ctx.fillText(row, spec.x, spec.y + (i * line) + drop));
    }
    const {data} = ctx.getImageData(0, 0, width, height);
    if (spec.crisp) {
        for (let p = 3; p < data.length; p += 4) {
            data[p] = data[p] >= 110 ? 255 : 0;
        }
    }
    return Surface.from(data, width, height);
};
