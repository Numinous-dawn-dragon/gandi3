// 火苗不是一张张画的：往上飘的噪声减去离火心的距离，剩下多少就是哪一级颜色。
export default art => {
    art.setup({
        width: 32, height: 44, scale: 2, centre: [16, 41],
        palette: {k: '#221a2e', b: '#5b3326', B: '#8a5236', r: '#8e2436', R: '#d8452f', o: '#f58b2e', y: '#ffd15c', w: '#fff6cf'},
        ramps: ['kbB', 'krRoyw']
    });
    art.clip('烧', {frames: 12, fps: 12}, f => {
        const fire = f.layer('火');
        const rise = f.t * 48; // 一圈正好飘过一个噪声周期，首尾接得上
        fire.each((x, y) => {
            const up = (36 - y) / 32;
            if (up < -0.05) return undefined;
            const wide = 11 * (1 - up * 0.75) + f.wave(1, up);
            const heat = 1.25 - Math.abs(x - 15.5 - f.wave(2.5 * up, -up)) / wide - up * 0.95 +
                (art.noise(x, y + rise, {size: 8, seed: 5, wrap: [64, 48]}) - 0.5) * 1.1;
            return heat < 0.28 ? undefined : ['r', 'R', 'o', 'y', 'w'][Math.min(4, Math.floor((heat - 0.28) / 0.2))];
        });
        const sparks = f.layer('火星');
        for (let i = 0; i < 5; i++) {
            const life = (f.t + i / 5) % 1;
            sparks.set(16 + Math.sin(i * 2.4 + life * 5) * (4 + life * 8), 26 - life * 25, life < 0.6 ? 'y' : 'R');
        }
        const logs = f.layer('木柴');
        logs.limb(6, 40, 25, 35, 5, 5, 'B').limb(26, 40, 7, 35, 5, 5, 'B').shade().outline('k');
        logs.inside(l => l.each((x, y, c) => (c && c !== '#221a2e' && y < 38 && art.noise(x, y, {size: 3, seed: 2}) + f.wave(0.08, x / 9) > 0.62 ? 'R' : undefined)));
    });
};
