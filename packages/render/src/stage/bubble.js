import {wrapText} from './wrap';

/** 尺寸都是舞台单位。气泡多大会影响作品里的摆放和碰到边缘的判断，不要随手改。 */
const TEXT = {font: '14px Helvetica, sans-serif', widest: 170, narrowest: 50, line: 16, baseline: 12.6, margin: 10};
const BORDER = 4; // 描边有一半压在底色下面
const CORNER = 16;
const TAIL = 12;
/** 尾巴在底边上占多宽。 */
const ROOT = 16;

/**
 * 气泡的几种样式（「将对话框样式设为 [ ]」）。corner 是圆角半径，半圆的写 Infinity；border 是 null 就不描边。
 * 颜色都能被「将对话框 [背景/文字/边框] 颜色设为」单独换掉。
 */
const LOOKS = {
    default: {corner: CORNER, fill: 'white', border: 'rgba(0, 0, 0, 0.15)', ink: '#575E75'},
    rounded: {corner: Infinity, fill: 'white', border: 'rgba(0, 0, 0, 0.15)', ink: '#575E75'},
    square: {corner: 0, fill: 'white', border: 'rgba(0, 0, 0, 0.15)', ink: '#575E75'},
    borderless: {corner: CORNER, fill: 'white', border: null, ink: '#575E75'},
    dark: {corner: CORNER, fill: '#2b2f3a', border: 'rgba(255, 255, 255, 0.2)', ink: '#ffffff'}
};

let ruler = null;
const widths = new Map();
/** 量过的记着：作品常常每一帧都说同样的话。 */
const widthOf = text => {
    let width = widths.get(text);
    if (width === undefined) {
        if (!ruler) {
            ruler = new OffscreenCanvas(1, 1).getContext('2d');
            ruler.font = TEXT.font;
        }
        width = ruler.measureText(text).width;
        if (widths.size > 4000) widths.clear();
        widths.set(text, width);
    }
    return width;
};

/** 说话的尾巴：从 (x, y) 往下伸出一个朝右的尖，再收回到左边。 */
const speechTail = (path, x, y) => {
    path.quadraticCurveTo(x + 0.4, y + 6, x + 3.6, y + 9);
    path.quadraticCurveTo(x + 5.8, y + TAIL, x + 1.8, y + TAIL);
    path.quadraticCurveTo(x - 9.6, y + TAIL - 1, x - ROOT, y);
};
/** 思考的尾巴：底边上鼓出一个小包，两个越来越小的泡泡另外画。 */
const thoughtTail = (path, x, y) => path.arc(x - ROOT, y, 4, 0, Math.PI);
const thoughtDots = (path, x, y) => {
    for (const [dx, dy, r] of [[-9, 7.2, 2.3], [-2, 9.6, 1.6]]) {
        path.moveTo(x + dx + r, y + dy);
        path.arc(x + dx, y + dy, r, 0, Math.PI * 2);
    }
};

/** 尾巴朝右的气泡外形，从左上角顺时针一圈。 */
const outline = (width, height, corner, thinking) => {
    const path = new Path2D();
    // 底边至少留出尾巴那么宽的一段平的，又高又窄的气泡尾巴才接得上
    const r = Math.min(corner, (width - ROOT) / 2, height / 2);
    // 直角的气泡没有圆角可以挂，尾巴照样往里收，不从角上长出来
    const root = width - Math.max(r, CORNER);
    path.arc(r, r, r, Math.PI, Math.PI * 1.5);
    path.arc(width - r, r, r, Math.PI * 1.5, Math.PI * 2);
    path.arc(width - r, height - r, r, 0, Math.PI / 2);
    path.lineTo(root, height);
    (thinking ? thoughtTail : speechTail)(path, root, height);
    path.arc(r, height - r, r, Math.PI / 2, Math.PI);
    path.closePath();
    if (thinking) thoughtDots(path, root, height);
    return path;
};

/** 说话和思考的气泡：排文字，画到自己的画布上。 */
export class Bubble {
    constructor () {
        this.canvas = new OffscreenCanvas(1, 1);
        this.said = null;
        this.style = {preset: 'default', fill: null, text: null, stroke: null};
        this.lines = [''];
        this.width = 0;
        this.height = 0;
    }

    /** @returns {boolean} 真的变了。 */
    set (type, text, pointsLeft) {
        const said = {thinking: type !== 'say', text: String(text), left: Boolean(pointsLeft)};
        if (this.said && Object.keys(said).every(key => said[key] === this.said[key])) return false;
        if (!this.said || this.said.text !== said.text) {
            this.lines = wrapText(said.text, TEXT.widest, widthOf);
            this.width = this.lines.reduce((most, line) => Math.max(most, widthOf(line)), TEXT.narrowest) + TEXT.margin * 2;
            this.height = this.lines.length * TEXT.line + TEXT.margin * 2;
        }
        this.said = said;
        return true;
    }

    /** @returns {boolean} 样式真的变了。 */
    restyle (style) {
        const {preset, fill, text, stroke} = style || {};
        const next = {preset: LOOKS[preset] ? preset : 'default', fill: fill || null, text: text || null, stroke: stroke || null};
        if (Object.keys(next).every(key => next[key] === this.style[key])) return false;
        this.style = next;
        return true;
    }

    get size () {
        return [this.width + BORDER, this.height + BORDER + TAIL];
    }

    /** 一个舞台单位画成 scale 个像素。 */
    draw (scale) {
        const {canvas, style, width, height, lines} = this;
        const {thinking, left} = this.said || {thinking: false, left: false};
        const look = LOOKS[style.preset];
        [canvas.width, canvas.height] = this.size.map(n => Math.ceil(n * scale));
        const context = canvas.getContext('2d');
        const edge = BORDER / 2 * scale;

        // 尾巴朝左就是左右翻过来
        if (left) context.setTransform(-scale, 0, 0, scale, width * scale + edge, edge);
        else context.setTransform(scale, 0, 0, scale, edge, edge);
        const shape = outline(width, height, look.corner, thinking);
        const border = style.stroke || look.border;
        if (border) {
            context.strokeStyle = border;
            context.lineWidth = BORDER;
            context.stroke(shape);
        }
        context.fillStyle = style.fill || look.fill;
        context.fill(shape);

        context.setTransform(scale, 0, 0, scale, edge, edge);
        context.fillStyle = style.text || look.ink;
        context.font = TEXT.font;
        lines.forEach((line, i) => context.fillText(line, TEXT.margin, TEXT.margin + TEXT.baseline + i * TEXT.line));
        return canvas;
    }
}
