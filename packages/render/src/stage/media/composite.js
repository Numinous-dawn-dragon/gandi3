import {serializeSvgToString} from 'scratch-svg-renderer';
import log from '../../util/log';
import {FramePlayer, VideoPlayer, openGif} from './players';

/** 合成画布里一个舞台单位画几个像素（和高清位图一样是 2）。 */
const COMPOSITE_SCALE = 2;

/** 合成画布的长边上限：再大的造型按比例少画一些像素。 */
const COMPOSITE_MAX = 2048;

/** 画不出东西的容器：里面的元素不算造型上的图形，切片时原样留着。 */
const NOT_PAINTED = new Set([
    'defs', 'clipPath', 'mask', 'pattern', 'marker', 'symbol', 'linearGradient', 'radialGradient',
    'filter', 'style', 'metadata', 'title', 'desc'
]);

/** 真正落笔的元素（不含只是把别人包起来的 g）。 */
const PAINTED = new Set([
    'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'image', 'use', 'foreignObject'
]);

const frameCanvases = new WeakMap();

/**
 * 画布的 drawImage 不收 ImageData（老浏览器那条路解出来的帧）：给它垫一张画布，一帧只垫一次。
 * @param {*} image 一帧画面。
 * @returns {*} 能交给 drawImage 的东西。
 */
const drawable = image => {
    if (typeof ImageData !== 'function' || !(image instanceof ImageData)) return image;
    let canvas = frameCanvases.get(image);
    if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext('2d').putImageData(image, 0, 0);
        frameCanvases.set(image, canvas);
    }
    return canvas;
};

/**
 * 元素（连同它自己的 transform）到 SVG 根坐标的矩阵，[a, b, c, d, e, f]。
 * 一项一项乘 transform.baseVal，不用 getCTM：文档没挂进页面，那个量不出来。
 * @param {Element} element 元素。
 * @param {Element} root SVG 根。
 * @returns {Array<number>} 矩阵。
 */
const matrixToRoot = (element, root) => {
    let m = [1, 0, 0, 1, 0, 0];
    for (let node = element; node && node !== root; node = node.parentNode) {
        const list = node.transform && node.transform.baseVal;
        if (!list) continue;
        for (let i = list.numberOfItems - 1; i >= 0; i--) {
            const t = list.getItem(i).matrix;
            m = [
                (t.a * m[0]) + (t.c * m[1]),
                (t.b * m[0]) + (t.d * m[1]),
                (t.a * m[2]) + (t.c * m[3]),
                (t.b * m[2]) + (t.d * m[3]),
                (t.a * m[4]) + (t.c * m[5]) + t.e,
                (t.b * m[4]) + (t.d * m[5]) + t.f
            ];
        }
    }
    return m;
};

/**
 * 元素和它各级祖先写的不透明度乘起来。
 * @param {Element} element 元素。
 * @param {Element} root SVG 根。
 * @returns {number} 0–1。
 */
const opacityToRoot = (element, root) => {
    let opacity = 1;
    for (let node = element; node && node !== root.parentNode; node = node.parentNode) {
        if (!node.getAttribute) break;
        const inline = /(?:^|;)\s*opacity\s*:\s*([^;]+)/i.exec(node.getAttribute('style') || '');
        const value = inline ? inline[1] : node.getAttribute('opacity');
        const number = parseFloat(value);
        if (isFinite(number)) opacity *= Math.max(0, Math.min(1, /%\s*$/.test(value) ? number / 100 : number));
    }
    return opacity;
};

/**
 * data URI 里的字节。
 * @param {?string} uri data URI（base64）。
 * @returns {?{mime: string, bytes: Uint8Array}} 读不出来是 null。
 */
const bytesOfDataURI = uri => {
    const comma = uri ? uri.indexOf(',') : -1;
    if (comma < 0 || uri.slice(0, 5) !== 'data:' || uri.slice(comma - 7, comma) !== ';base64') return null;
    let text;
    try {
        text = atob(uri.slice(comma + 1));
    } catch (e) {
        return null;
    }
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return {mime: uri.slice(5, comma - 7), bytes};
};

/**
 * 一张矢量造型里嵌着动图 / 视频：静止的图形和几段各自在放的媒体，每帧合到一张画布上。
 *
 * 图形按绘制顺序被媒体切成几片（第 i 片是画在第 i 段媒体之前、上一段之后的那些），各栅格化
 * 一次留着；媒体换一帧，就把「片 0、媒体 0、片 1、媒体 1 …… 最后一片」依次画一遍。
 * 媒体按它在造型里的位置、缩放、旋转、不透明度画；套在它外面的滤镜、蒙版、混合模式不作用到它上面。
 */
export class CompositePlayer {
    /**
     * @param {object} plan 怎么合。
     * @param {number} plan.width 画布宽（像素）。
     * @param {number} plan.height 画布高（像素）。
     * @param {Array<number>} plan.view 画布像素 = 造型坐标经过这个矩阵 [a, b, c, d, e, f]。
     * @param {Array<Promise<?HTMLImageElement>>} plan.slabs 各片图形；空的那片是 null。比媒体多一片。
     * @param {Array<object>} plan.layers 各段媒体：{open: () => Promise<player>, matrix, x, y, width, height, opacity}。
     */
    constructor (plan) {
        this.canvas = document.createElement('canvas');
        this.canvas.width = plan.width;
        this.canvas.height = plan.height;
        this.ctx = this.canvas.getContext('2d');
        this.view = plan.view;
        this.slabs = plan.slabs.map(() => null);
        this.layers = plan.layers.map(layer => Object.assign({player: null}, layer));
        this.playing = true;
        this.closed = false;
        this.dirty = false;
        this.composed = false;
        /**
         * 还有几片图形没画出来。没齐之前不合成：先合出一张「只有媒体、没有图形」的画面再补上，
         * 舞台上就是闪一下 —— 画板里每改一笔都会换一次内容，那就是一直在闪。
         */
        this.waiting = plan.slabs.length;
        plan.slabs.forEach((loading, index) => {
            loading.then(image => {
                this.waiting--;
                if (this.closed) return;
                this.slabs[index] = image;
                this.dirty = true;
            }, err => {
                this.waiting--;
                this.dirty = true;
                log.warn('MediaSkin: a slice of the costume could not be drawn', err);
            });
        });
        this.layers.forEach(layer => {
            layer.open().then(player => {
                if (this.closed) {
                    player.close();
                    return;
                }
                layer.player = player;
                this.dirty = true;
            }, err => log.warn('MediaSkin: embedded media cannot be played', err));
        });
    }

    image () {
        return this.composed ? this.canvas : null;
    }

    /** 每段媒体都从头放（点绿旗时）。 */
    restart () {
        for (const layer of this.layers) {
            if (layer.player && layer.player.restart) layer.player.restart();
        }
    }

    tick (now) {
        let changed = this.dirty;
        for (const layer of this.layers) {
            if (!layer.player) continue;
            layer.player.playing = this.playing;
            if (layer.player.tick(now)) changed = true;
        }
        if (!changed) return false;
        if (this.waiting > 0) {
            // 媒体已经往前走了一帧，等图形齐了那一次一起画
            this.dirty = true;
            return false;
        }
        this.dirty = false;
        this._compose();
        return true;
    }

    _compose () {
        const ctx = this.ctx;
        const v = this.view;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        for (let i = 0; i < this.slabs.length; i++) {
            const slab = this.slabs[i];
            if (slab) {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.globalAlpha = 1;
                ctx.drawImage(slab, 0, 0, this.canvas.width, this.canvas.height);
            }
            const layer = this.layers[i];
            const frame = layer && layer.player && layer.player.image();
            if (!frame) continue;
            const m = layer.matrix;
            // 画布 = view × 元素到根的矩阵
            ctx.setTransform(
                (v[0] * m[0]) + (v[2] * m[1]),
                (v[1] * m[0]) + (v[3] * m[1]),
                (v[0] * m[2]) + (v[2] * m[3]),
                (v[1] * m[2]) + (v[3] * m[3]),
                (v[0] * m[4]) + (v[2] * m[5]) + v[4],
                (v[1] * m[4]) + (v[3] * m[5]) + v[5]
            );
            ctx.globalAlpha = layer.opacity;
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(drawable(frame), layer.x, layer.y, layer.width, layer.height);
        }
        this.composed = true;
    }

    suspend () {
        for (const layer of this.layers) {
            if (layer.player) layer.player.suspend();
        }
    }

    /**
     * 把正在放的各段媒体交出去（按它们的来源记），自己不再管它们。
     * 造型在画板里边改边推上舞台，每推一次都是一份新的 SVG；同一段媒体应该接着放，
     * 而不是每挪一下鼠标就从头解一遍、视频跳回第一帧。
     * @returns {Map<string, object>} 来源 → 播放器。
     */
    release () {
        const players = new Map();
        for (const layer of this.layers) {
            if (layer.player && layer.key && !players.has(layer.key)) {
                players.set(layer.key, layer.player);
                layer.player = null;
            }
        }
        return players;
    }

    close () {
        this.closed = true;
        for (const layer of this.layers) {
            if (layer.player) layer.player.close();
            layer.player = null;
        }
    }
}

/**
 * 把一份 SVG 画成一张固定大小的画布（合成时一遍遍往上贴的就是它，不能每次都让浏览器重排一遍矢量）。
 * @param {SVGSVGElement} svg SVG 根。
 * @param {number} width 像素宽。
 * @param {number} height 像素高。
 * @returns {Promise<HTMLCanvasElement>} 画好的画布。
 */
const rasterizeSvg = (svg, width, height) => {
    let text;
    try {
        // 带上文字用到的字体，和矢量皮肤一样
        text = serializeSvgToString(svg, true);
    } catch (err) {
        text = new XMLSerializer().serializeToString(svg);
    }
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([text], {type: 'image/svg+xml'}));
        const image = new Image();
        image.onload = () => {
            URL.revokeObjectURL(url);
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            canvas.getContext('2d').drawImage(image, 0, 0, width, height);
            resolve(canvas);
        };
        image.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('costume slice failed to load'));
        };
        image.src = url;
    });
};
/**
 * 打开一张嵌着动图 / 视频的矢量造型。
 * @param {string} svgText SVG 原文。
 * @param {?function} fallback 宿主给的 GIF 解码器。
 * @param {?Map<string, object>} kept 上一份内容里还在放的媒体；用掉的会从里面拿走。
 * @returns {{x: number, y: number, width: number, height: number, player: CompositePlayer}} 造型坐标里的范围和播放器。
 */
export const openSvgMedia = (svgText, fallback, kept) => {
    let root = null;
    try {
        root = new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
    } catch (err) {
        root = null;
    }
    if (!root || root.localName !== 'svg') {
        throw new Error('costume is not an SVG');
    }
    const box = root.viewBox && root.viewBox.baseVal;
    let x = 0;
    let y = 0;
    let width = parseFloat(root.getAttribute('width')) || 0;
    let height = parseFloat(root.getAttribute('height')) || 0;
    if (box && box.width > 0 && box.height > 0) {
        x = box.x;
        y = box.y;
        width = box.width;
        height = box.height;
    }
    if (!(width > 0) || !(height > 0)) {
        throw new Error('costume has no size');
    }
    const scale = Math.min(COMPOSITE_SCALE, COMPOSITE_MAX / Math.max(width, height));
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(height * scale));

    // 落笔的元素，按绘制顺序
    const painted = [];
    const collect = node => {
        for (const child of Array.from(node.children)) {
            if (NOT_PAINTED.has(child.localName)) continue;
            if (PAINTED.has(child.localName)) {
                painted.push(child);
            } else {
                collect(child);
            }
        }
    };
    collect(root);

    const XLINK = 'http://www.w3.org/1999/xlink';
    const number = (element, name) => parseFloat(element.getAttribute(name)) || 0;
    const mediaAt = [];
    const layers = [];
    painted.forEach((element, index) => {
        element.setAttribute('data-g3-paint', String(index));
        if (element.localName !== 'image' || !element.hasAttribute('data-p2-media')) return;
        const format = element.getAttribute('data-p2-media').toLowerCase();
        const href = element.getAttribute('href') || element.getAttributeNS(XLINK, 'href');
        const key = element.getAttribute('data-p2-media-src') || href;
        const playing = kept && kept.get(key);
        const data = playing ? null : bytesOfDataURI(key);
        // 字节读不出来的就当一张普通的静态图，留在它那一片里
        if (!playing && !data) return;
        if (playing) kept.delete(key);
        mediaAt.push(index);
        const bytes = data && data.bytes;
        layers.push({
            key,
            matrix: matrixToRoot(element, root),
            x: number(element, 'x'),
            y: number(element, 'y'),
            width: number(element, 'width'),
            height: number(element, 'height'),
            opacity: opacityToRoot(element, root),
            // eslint-disable-next-line no-nested-ternary
            open: playing ? () => Promise.resolve(playing) : format === 'gif' ?
                () => openGif(bytes, fallback).then(frames => new FramePlayer(frames)) :
                () => new Promise((resolve, reject) => {
                    const player = new VideoPlayer(
                        bytes, format === 'webm' ? 'video/webm' : 'video/mp4', () => resolve(player), reject);
                })
        });
        // 那几十兆的字节不该跟着每一片再序列化一遍
        element.removeAttribute('data-p2-media-src');
        element.removeAttribute('href');
        element.removeAttributeNS(XLINK, 'href');
    });

    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    if (!root.hasAttribute('viewBox')) root.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
    const slabs = [];
    for (let slab = 0; slab <= mediaAt.length; slab++) {
        const after = slab === 0 ? -1 : mediaAt[slab - 1];
        const before = slab === mediaAt.length ? painted.length : mediaAt[slab];
        if (before - after <= 1) {
            slabs.push(Promise.resolve(null));
            continue;
        }
        const clone = root.cloneNode(true);
        for (const element of Array.from(clone.querySelectorAll('[data-g3-paint]'))) {
            const index = Number(element.getAttribute('data-g3-paint'));
            element.removeAttribute('data-g3-paint');
            // 只是不画，结构、变换、裁剪都留着：这一片里剩下的图形才会落在原来的位置上
            if (index <= after || index >= before) element.setAttribute('visibility', 'hidden');
        }
        slabs.push(rasterizeSvg(clone, pixelWidth, pixelHeight));
    }

    const player = new CompositePlayer({
        width: pixelWidth,
        height: pixelHeight,
        view: [pixelWidth / width, 0, 0, pixelHeight / height, -x * pixelWidth / width, -y * pixelHeight / height],
        slabs,
        layers
    });
    return {x, y, width, height, player};
};
