// 曲线、速度和预览共用同一套解析解。所有时间用秒，velocity 是原属性单位/秒。
const number = (v, fallback, low, high) => Math.max(low, Math.min(high, Number.isFinite(+v) ? +v : fallback));
const rate = p => number(p.frequency, 3, 0.25, 20);
const decay = p => number(p.damping, 7, 0, 40);
const kick = p => number(p.spring, 1.7, 0, 12);

const bounceOffset = t => t < 1 / 2.75 ? 0 : t < 2 / 2.75 ? 1.5 / 2.75 :
    t < 2.5 / 2.75 ? 2.25 / 2.75 : 2.625 / 2.75;

const ease = (mode, t, params = {}) => {
    if (!(t > 0)) return 0;
    if (t >= 1) return 1;
    switch (mode) {
    case 'in': return t * t * t;
    case 'out': return 1 - Math.pow(1 - t, 3);
    case 'glide': return 1 - Math.pow(1 - t, 3) * (1 + 3 * t);
    case 'smooth': return t * t * (3 - 2 * t);
    case 'back': {
        const s = kick(params);
        return 1 + Math.pow(t - 1, 2) * ((s + 1) * (t - 1) + s);
    }
    case 'elastic': return 1 - Math.exp(-decay(params) * t) *
        Math.cos(t * 2 * Math.PI * rate(params)) * (1 - t * t);
    case 'bounce': return 7.5625 * Math.pow(t - bounceOffset(t), 2) +
        (t < 1 / 2.75 ? 0 : t < 2 / 2.75 ? 0.75 : t < 2.5 / 2.75 ? 0.9375 : 0.984375);
    case 'spring': return spring(params, t, 0, 1, 0, 1, {}).value;
    default: return t;
    }
};

const slope = (mode, t, p) => {
    switch (mode) {
    case 'in': return 3 * t * t;
    case 'out': return 3 * (1 - t) * (1 - t);
    case 'smooth': return 6 * t * (1 - t);
    case 'back': return (t - 1) * (3 * (kick(p) + 1) * (t - 1) + 2 * kick(p));
    case 'elastic': {
        const w = 2 * Math.PI * rate(p);
        const a = decay(p);
        return Math.exp(-a * t) * ((a * (1 - t * t) + 2 * t) * Math.cos(w * t) +
            w * (1 - t * t) * Math.sin(w * t));
    }
    case 'bounce': return 15.125 * (t - bounceOffset(t));
    default: return 1;
    }
};

// 解 x'' + 2a x' + w² x = 0。频率以半周期计，保留老作品 elastic 以整周期计的含义。
const spring = (p, t, from, to, v, duration, out) => {
    const w = Math.PI * rate(p);
    const a = 0.8 * decay(p);
    const d = w * w - a * a;
    const x = from - to;
    const b = v + a * x;
    let offset;
    let speed;
    if (d > 1e-8) {
        const k = Math.sqrt(d);
        const c = Math.cos(t * k);
        const s = Math.sin(t * k);
        const e = Math.exp(-a * t);
        offset = e * (x * c + b * s / k);
        speed = e * (b * c - x * k * s) - a * offset;
    } else if (d < -1e-8) {
        const k = Math.sqrt(-d);
        const r = k - a;
        const q = -k - a;
        const weight = (v - q * x) / (2 * k);
        const slow = weight * Math.exp(r * t);
        const fast = (x - weight) * Math.exp(q * t);
        offset = slow + fast;
        speed = r * slow + q * fast;
    } else {
        const e = Math.exp(-a * t);
        offset = e * (x + b * t);
        speed = e * b - a * offset;
    }
    // 末段用 C¹ 窗函数收尾，零阻尼或极慢的弹簧也能准时完成等待，不会在最后一帧跳变。
    if (t > 0.8) {
        const u = (t - 0.8) * 5;
        const weight = 1 - u * u * (3 - 2 * u);
        speed = speed * weight - offset * 30 * u * (1 - u);
        offset *= weight;
    }
    out.value = t === 0 ? from : to + offset;
    out.velocity = (t === 0 ? v : speed) / duration;
    return out;
};

const glide = (t, from, to, v, duration, out) => {
    const delta = to - from;
    const ratio = delta ? v / delta : 0;
    const u = 1 - t;
    if (ratio > 4) {
        // 速度过大时提前刹车。普通 Hermite 若直接带入该初速度会越过终点。
        const k = ratio - 4;
        const q = 1 / (1 + k * t);
        out.value = t === 0 ? from : to - delta * u * u * u * u * q;
        out.velocity = delta * u * u * u * q * (4 + k * u * q) / duration;
    } else {
        const k = Math.max(0, -ratio);
        const q = 1 / (1 + k * t);
        out.value = from + delta * ease('glide', t, null) + v * t * u * u * u * q;
        out.velocity = u * u * (12 * delta * t + v * q * (u * q - 3 * t)) / duration;
    }
    return out;
};

const sample = (spec, elapsed, out) => {
    const {from, to, duration, easing} = spec;
    out.done = elapsed >= duration - 1e-10;
    if (out.done || elapsed < 0) {
        out.value = out.done ? to : from;
        out.velocity = 0;
        return out;
    }
    const t = elapsed / duration;
    const v = (spec.velocity || 0) * duration;
    if (easing === 'spring') return spring(spec, t, from, to, v, duration, out);
    if (easing === 'glide') return glide(t, from, to, v, duration, out);
    const distance = to - from;
    let offset = distance * ease(easing, t, spec);
    let speed = distance * slope(easing, t, spec);
    if (spec.velocity !== undefined && t < 0.35) {
        // 仅打断时叠加一段短 Hermite 切线，之后回归原曲线；首播的值和节奏完全不变。
        const correction = v - distance * slope(easing, 0, spec);
        const u = t / 0.35;
        offset += correction * t * (1 - u) * (1 - u);
        speed += correction * (1 - u) * (1 - 3 * u);
    }
    out.value = from + offset;
    out.velocity = speed / duration;
    return out;
};

const sampleMotion = (spec, elapsed) => sample(spec, elapsed, {});
module.exports = {ease, sampleMotion, sample};
