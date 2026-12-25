import {add, cross, dot, mix, sub, unit} from './vector.js';

/** 从一个形体里挖掉另一个：空间二分树，和 csg.js 一个办法。多边形要是凸的，格式见 geometry.js。 */

const EPSILON = 1e-4;
const FRONT = 1;
const BACK = 2;

const areaOf = v => {
    let n = [0, 0, 0];
    for (let i = 1; i < v.length - 1; i++) n = add(n, cross(sub(v[i].p, v[0].p), sub(v[i + 1].p, v[0].p)));
    return Math.hypot(...n) / 2;
};
const turned = n => [-n[0], -n[1], -n[2]];
const flipped = poly => ({...poly, v: poly.v.map(x => ({...x, n: turned(x.n)})).reverse(), n: turned(poly.n), w: -poly.w});

class Tree {
    constructor (polys = []) {
        this.n = null; // 这一层的切面
        this.w = 0;
        this.front = null;
        this.back = null;
        this.polys = [];
        this.build(polys);
    }

    /** 按切面分开：正好在切面上的（朝向一样 / 相反）、前面的、后面的。跨着的切成两块。 */
    split (poly, same, opposite, front, back) {
        let all = 0;
        const sides = poly.v.map(({p}) => {
            const t = dot(this.n, p) - this.w;
            const side = t < -EPSILON ? BACK : t > EPSILON ? FRONT : 0;
            all |= side;
            return side;
        });
        if (all === 0) (dot(this.n, poly.n) > 0 ? same : opposite).push(poly);
        else if (all === FRONT) front.push(poly);
        else if (all === BACK) back.push(poly);
        else {
            const [f, b] = [[], []];
            poly.v.forEach((x, i) => {
                const j = (i + 1) % poly.v.length;
                const y = poly.v[j];
                if (sides[i] !== BACK) f.push(x);
                if (sides[i] !== FRONT) b.push(x);
                if ((sides[i] | sides[j]) !== (FRONT | BACK)) return;
                const t = (this.w - dot(this.n, x.p)) / dot(this.n, sub(y.p, x.p));
                const middle = {p: mix(x.p, y.p, t), n: unit(mix(x.n, y.n, t)), u: x.u + (y.u - x.u) * t, v: x.v + (y.v - x.v) * t};
                f.push(middle);
                b.push(middle);
            });
            if (f.length > 2) front.push({...poly, v: f});
            if (b.length > 2) back.push({...poly, v: b});
        }
    }

    build (polys) {
        if (polys.length === 0) return;
        if (!this.n) [this.n, this.w] = [polys[0].n, polys[0].w];
        const [front, back] = [[], []];
        for (const poly of polys) this.split(poly, this.polys, this.polys, front, back);
        if (front.length > 0) this.front ? this.front.build(front) : (this.front = new Tree(front));
        if (back.length > 0) this.back ? this.back.build(back) : (this.back = new Tree(back));
    }

    /** 里外对调。 */
    invert () {
        this.polys = this.polys.map(flipped);
        if (this.n) [this.n, this.w] = [turned(this.n), -this.w];
        if (this.front) this.front.invert();
        if (this.back) this.back.invert();
        [this.front, this.back] = [this.back, this.front];
    }

    _outside (poly) {
        if (!this.n) return [poly];
        const [front, back] = [[], []];
        this.split(poly, front, back, front, back);
        return (this.front ? front.flatMap(x => this.front._outside(x)) : front).concat(this.back ? back.flatMap(x => this.back._outside(x)) : []);
    }

    /** 只留在外面的部分。没被切掉东西的保持完整，不留碎片。 */
    clip (polys) {
        return polys.flatMap(poly => {
            const pieces = this._outside(poly);
            return pieces.length > 1 && pieces.reduce((sum, {v}) => sum + areaOf(v), 0) > areaOf(poly.v) * (1 - 1e-6) ? [poly] : pieces;
        });
    }

    clipTo (other) {
        this.polys = other.clip(this.polys);
        if (this.front) this.front.clipTo(other);
        if (this.back) this.back.clipTo(other);
    }

    all () {
        return [...this.polys, ...(this.front ? this.front.all() : []), ...(this.back ? this.back.all() : [])];
    }
}

/** from 里挖掉 what。挖出来的壁带着 what 的面名。 */
export const subtract = (from, what) => {
    const [a, b] = [new Tree(from), new Tree(what)];
    a.invert();
    a.clipTo(b);
    b.clipTo(a);
    b.invert();
    b.clipTo(a);
    b.invert();
    a.build(b.all());
    a.invert();
    return a.all();
};
