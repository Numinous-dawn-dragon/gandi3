// 夜里的营地：天空抖动渐变、星星、山、松林、草地。每层各画各的，编辑器里能单独改。
export default art => {
    art.setup({width: 160, height: 90, scale: 4, centre: [80, 45], palette: {
        a: '#120f26', b: '#1d1b42', c: '#2f2d66', d: '#574a8c', e: '#96628f', f: '#d98a7d', // 天
        m: '#26264f', M: '#38376b', n: '#0f1c2b', N: '#16303a', g: '#1b4038', G: '#2f6146', h: '#5a8a4e', s: '#fff6d8'
    }, ramps: ['abcdef', 'mM', 'nNgGh']});
    art.picture('营地', {crop: false}, f => {
        const r = art.random(8);
        const sky = f.layer('天空').gradient('abcdef', {to: [0, 66], dither: 1});
        const stars = f.layer('星星');
        for (let i = 0; i < 46; i++) stars.set(r() * 160, r() * r() * 48, r() < 0.3 ? 's' : 'd');
        stars.circle(128, 16, 8, 's').circle(131, 14, 7, null);

        const ridge = (layer, base, high, size, seed, colour) => layer.each((x, y) =>
            (y > base - art.noise(x, 0, {size, seed, octaves: 3}) * high ? colour : undefined));
        ridge(f.layer('远山'), 62, 34, 40, 3, 'M').shade({from: [1, -1], dark: 0});
        ridge(f.layer('近山'), 68, 24, 24, 11, 'm');

        const pine = (layer, x, base, high, tone) => {
            for (let i = 0; i < 4; i++) {
                const top = base - high + i * high * 0.2;
                const wide = (i + 1.6) * high * 0.085;
                layer.polygon([[x, top], [x + wide, top + high * 0.34], [x - wide, top + high * 0.34]], tone);
            }
            layer.rect(x, base - 3, 1, 4, 'n');
        };
        const back = f.layer('远处的松林');
        for (let x = -2; x < 164; x += 5 + r() * 4) pine(back, x, 70 + r() * 2, 15 + r() * 9, 'N');
        const near = f.layer('近处的松树');
        for (const [x, h] of [[8, 46], [24, 36], [147, 50], [133, 34]]) pine(near, x, 76, h, 'n');
        near.shade({from: [1, -1], dark: 0});

        const ground = f.layer('草地');
        ground.rect(0, 70, 160, 20, 'g').inside(l => l.texture('NgG', {size: 8, seed: 6, dither: 1}));
        ground.each((x, y, c) => {
            const lit = 1 - Math.hypot((x - 80) / 44, (y - 77) / 11);
            return c && lit > 0 && art.noise(x, y, {size: 3, seed: 4}) < lit + 0.25 ? art.step(c, 1) : undefined;
        });
        for (let i = 0; i < 70; i++) { const [x, y] = [r() * 160, 71 + r() * 18]; ground.rect(x, y - 1, 1, 2, r() < 0.4 ? 'h' : 'G'); }
    });
};
