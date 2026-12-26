const {clamp} = require('./schema');

const context = (width, height, options) => {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height).getContext('2d', options);
    if (typeof document === 'undefined' || !document.createElement) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext('2d', options);
};

// 同一张造型的所有克隆体只读取一次透明度，指针移动时不向 GPU 取像素。
const samples = new WeakMap();
const alphaAt = (src, x, y) => {
    if (!src || x < 0 || x >= 1 || y < 0 || y >= 1) return 0;
    if (!samples.has(src)) {
        const w = clamp(src.naturalWidth || src.width, 1, 1024);
        const h = clamp(src.naturalHeight || src.height, 1, 1024);
        const ctx = context(w, h);
        if (!ctx) return 255;
        try {
            ctx.drawImage(src, 0, 0, w, h);
            const rgba = ctx.getImageData(0, 0, w, h).data;
            const alpha = new Uint8Array(w * h);
            for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
            samples.set(src, {w, h, alpha});
        } catch (e) {
            samples.set(src, null);
        }
    }
    const s = samples.get(src);
    return s ? s.alpha[Math.floor(y * s.h) * s.w + Math.floor(x * s.w)] : 0;
};

const cuts = (size, lo, hi) => {
    const scale = Math.min(1, size / (lo + hi || 1));
    return [0, lo * scale, size - hi * scale, size];
};

// Mirror image fitting, including the independently tiled middle strips of nine-slice skins.
const imageAlpha = ({p, w, h, image}, x, y) => {
    const sw = image && (image.naturalWidth || image.width);
    const sh = image && (image.naturalHeight || image.height);
    if (!sw || !sh || !w || !h) return 0;
    const fit = p.imageFit;
    const side = v => v >= 0 ? v : p.slice;
    const l = side(p.sliceLeft);
    const r = side(p.sliceRight);
    const t = side(p.sliceTop);
    const b = side(p.sliceBottom);
    if (!(l || r || t || b)) {
        if (fit === 'tile') return alphaAt(image, (x % sw) / sw, (y % sh) / sh);
        if (fit === 'stretch') return alphaAt(image, x / w, y / h);
        const ratio = fit === 'cover' ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh);
        return alphaAt(image, (x - w / 2) / (sw * ratio) + 0.5, (y - h / 2) / (sh * ratio) + 0.5);
    }
    const axis = (point, src, dst, low, high) => {
        const s = cuts(src, low, high);
        const d = cuts(dst, s[1], src - s[2]);
        const i = point < d[1] ? 0 : point < d[2] ? 1 : 2;
        const from = s[i + 1] - s[i];
        const to = d[i + 1] - d[i];
        if (from <= 0 || to <= 0) return null;
        const tile = fit === 'tile' && i === 1;
        return {count: tile ? Math.ceil(to / from) : 1, flat: (s[i] + (point - d[i]) * from / to) / src,
            tiled: (s[i] + (tile ? (point - d[i]) % from : (point - d[i]) * from / to)) / src};
    };
    const u = axis(x, sw, w, l, r);
    const v = axis(y, sh, h, t, b);
    if (!u || !v) return 0;
    return u.count * v.count > 4096 ? alphaAt(image, u.flat, v.flat) : alphaAt(image, u.tiled, v.tiled);
};

const test = (n, x, y) => {
    const {w, h, p, pose} = n;
    if (!(x >= 0 && y >= 0 && x < w && y < h)) return false;
    if (p.maskMode !== 'none') {
        const alpha = alphaAt(n.mask, x / w, y / h);
        if (!n.mask || (p.maskMode === 'alpha' ? !alpha : alpha === 255)) return false;
    }
    const t = clamp(p.fillPercent * (pose?.fillPercent ?? 100) / 10000, 0, 1);
    switch (p.fillMode) {
    case 'right': return x < w * t;
    case 'left': return x >= w * (1 - t);
    case 'down': return y < h * t;
    case 'up': return y >= h * (1 - t);
    case 'center': return Math.abs(x - w / 2) < w * t / 2;
    case 'radial': return (Math.atan2(x - w / 2, h / 2 - y) / (2 * Math.PI) + 1) % 1 < t;
    default: return true;
    }
};

const clipFill = (ctx, {p, w, h, pose}) => {
    const t = clamp(p.fillPercent * (pose?.fillPercent ?? 100) / 10000, 0, 1);
    ctx.beginPath();
    switch (p.fillMode) {
    case 'right': ctx.rect(0, 0, w * t, h); break;
    case 'left': ctx.rect(w * (1 - t), 0, w * t, h); break;
    case 'down': ctx.rect(0, 0, w, h * t); break;
    case 'up': ctx.rect(0, h * (1 - t), w, h * t); break;
    case 'center': ctx.rect(w * (1 - t) / 2, 0, w * t, h); break;
    case 'radial':
        ctx.rect(0, 0, w, h);
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(w / 2, h / 2);
        ctx.arc(w / 2, h / 2, Math.hypot(w, h) / 2, -Math.PI / 2, (2 * t - 0.5) * Math.PI);
        ctx.closePath();
        break;
    }
    ctx.clip();
};

// 蒙版和局部材质共用按深度复用的离屏图，父层变换、裁剪与透明度仅应用一次。
const composite = (ui, ctx, n, layer, frame, draw) => {
    const masked = n.p.maskMode !== 'none';
    if ((masked && !n.mask) || !n.w || !n.h) return;
    const [a, b, c, d, e, f] = n.matrix;
    const k = a * d - b * c;
    if (!k) return;
    const m = ctx.getTransform();
    const width = Math.max(1, Math.min(2048, Math.round(n.w * Math.hypot(m.a, m.b))));
    const height = Math.max(1, Math.min(2048, Math.round(n.h * Math.hypot(m.c, m.d))));
    const level = frame?.level || 0;
    const renderer = ui.host.runtime.renderer;
    let backdrop = !frame?.hitTest && !ui.preview && renderer?.addUIBackdrop &&
        n.materials?.some(m => m.enabled && m.source?.behind);
    // If an ancestor has a texture mask, fall back to ordinary compositing. A world pass cannot sample its alpha.
    if (backdrop) for (let parent = n.parent; parent && parent !== ui.root; parent = parent.parent) {
        if (parent.p.maskMode !== 'none') backdrop = false;
    }
    if (!ui.buffers) ui.buffers = [];
    let tmp = ui.buffers[level];
    if (!tmp) tmp = ui.buffers[level] = context(width, height);
    if (!tmp) return;
    if (tmp.canvas.width !== width) tmp.canvas.width = width;
    if (tmp.canvas.height !== height) tmp.canvas.height = height;
    tmp.clearRect(0, 0, width, height);
    const inverse = [d / k, -b / k, -c / k, a / k, (c * f - d * e) / k, (b * e - a * f) / k];
    const render = (skinOnly, omitSkin) => {
        draw(ui, tmp, n, width / n.w, height / n.h, layer, {inverse, masked: n, level: level + 1,
            subtree: !skinOnly && (!frame || frame.subtree), skinOnly, omitSkin, hitTest: frame?.hitTest});
    };
    const mask = () => {
        tmp.save();
        tmp.globalCompositeOperation = n.p.maskMode === 'inverse' ? 'destination-out' : 'destination-in';
        tmp.drawImage(n.mask, 0, 0, width, height);
        tmp.restore();
    };
    let omitSkin = false;
    if (backdrop) {
        tmp.save();
        tmp.globalAlpha = ctx.globalAlpha;
        for (let parent = n.parent; parent && parent !== ui.root; parent = parent.parent) {
            if (!parent.p.clip && parent.p.fillMode === 'none') continue;
            tmp.setTransform(width / n.w, 0, 0, height / n.h, 0, 0);
            tmp.transform(...inverse);
            tmp.transform(...parent.matrix);
            if (parent.p.fillMode !== 'none') clipFill(tmp, parent);
            if (parent.p.clip) {
                tmp.beginPath();
                if (tmp.roundRect) tmp.roundRect(0, 0, parent.w, parent.h, parent.p.radius);
                else tmp.rect(0, 0, parent.w, parent.h);
                tmp.clip();
            }
        }
        render(true, false);
        tmp.restore();
        if (masked) mask();
        const vw = ui.view?.width || ui.width;
        const vh = ui.view?.height || ui.height;
        const uv = [a * n.w / vw, b * n.w / vh, c * n.h / vw, d * n.h / vh,
            (e - (ui.view?.x || 0)) / vw, (f - (ui.view?.y || 0)) / vh];
        omitSkin = renderer.addUIBackdrop(tmp.canvas, n.materials, uv) === true;
        tmp.clearRect(0, 0, width, height);
    }
    render(false, omitSkin);
    if (!frame?.hitTest && !omitSkin && n.p.hit === 'alpha' && !n.image && n.p.kind === 'button' && n.p.appearance === 'auto') {
        const tint = ui.pressed(n) ? n.p.pressedColor : (ui.hover === n || n.highlight) && n.p.hoverColor;
        if (tint) {
            tmp.save();
            tmp.globalCompositeOperation = 'source-atop';
            tmp.fillStyle = 'transparent';
            tmp.fillStyle = tint;
            tmp.fillRect(0, 0, width, height);
            tmp.restore();
        }
    }
    const filter = !frame?.hitTest && !omitSkin && n.materials?.length && renderer?.applyUIMaterials?.(tmp.canvas, n.materials);
    if (masked) {
        // 先完成采样再做最终裁切，颜色溢出也不能污染蒙版外的像素。
        if (filter && filter !== tmp.canvas) {
            tmp.clearRect(0, 0, width, height);
            tmp.drawImage(filter, 0, 0, width, height);
        }
        mask();
    }
    ctx.imageSmoothingEnabled = !n.p.pixelated;
    ctx.drawImage(!masked && filter || tmp.canvas, 0, 0, n.w, n.h);
};

// Tint a button made of its children. The copy is as large as the canvas and uses the same transform,
// so nothing is resampled and whatever sticks out of the button stays visible.
const overlay = (ui, ctx, n, sx, sy, layer, frame, draw, color) => {
    const {width, height} = ctx.canvas;
    const level = frame?.level || 0;
    if (!ui.buffers) ui.buffers = [];
    const tmp = ui.buffers[level] || (ui.buffers[level] = context(width, height));
    if (!tmp) return;
    if (tmp.canvas.width !== width) tmp.canvas.width = width;
    if (tmp.canvas.height !== height) tmp.canvas.height = height;
    tmp.setTransform(1, 0, 0, 1, 0, 0);
    tmp.clearRect(0, 0, width, height);
    draw(ui, tmp, n, sx, sy, layer, {inverse: frame?.inverse || [1, 0, 0, 1, -(ui.view?.x || 0), -(ui.view?.y || 0)],
        masked: n, level: level + 1, subtree: !frame || frame.subtree});
    const m = ctx.getTransform();
    tmp.save();
    tmp.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
    tmp.globalCompositeOperation = 'source-atop';
    tmp.fillStyle = 'transparent';
    tmp.fillStyle = color;
    tmp.fillRect(0, 0, n.w, n.h);
    tmp.restore();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(tmp.canvas, 0, 0);
    ctx.restore();
};

module.exports = {context, test, clipFill, composite, overlay, alphaAt, imageAlpha, cuts};
