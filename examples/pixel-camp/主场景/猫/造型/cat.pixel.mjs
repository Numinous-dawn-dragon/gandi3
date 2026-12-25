// 一只猫的四个动作。每一帧都调同一个 cat()，只换姿势，所以怎么动都是同一只猫。
export default art => {
    art.setup({
        width: 48, height: 40, scale: 2, centre: [22, 37],
        palette: {
            k: '#221a2e', d: '#7a3b2e', o: '#c8662c', O: '#f0923a', y: '#ffc46b', // 毛
            w: '#fff1d6', W: '#d9b8a0', // 肚皮
            g: '#7be08a', p: '#e86a7c', t: '#2f7f8f', T: '#5fc3c0'
        },
        ramps: ['kdoOy', 'dWw', 'ktT']
    });

    /** legs：四条腿各自的 [前后, 抬起]；tail：尾巴尖的 [x, y]；head：头相对身体的偏移。 */
    const cat = (f, {y = 0, stretch = 0, head = [0, 0], tail = [-7, -9], legs = [[0, 0], [0, 0], [0, 0], [0, 0]], blink = false, mouth = false}) => {
        const [back, front] = [15 - stretch, 28 + stretch];
        const body = 24 + y;
        const leg = (layer, x, [dx, lift], tone) => layer
            .limb(x, body + 3, x + dx * 0.4, body + 7 - lift * 0.4, 5, 4, tone)
            .limb(x + dx * 0.4, body + 7 - lift * 0.4, x + dx, 35 - lift, 4, 3, tone)
            .rect(x + dx - 1, 35 - lift, 4, 2, 'w');

        const far = f.layer('远侧的腿');
        leg(far, back + 3, legs[0], 'o');
        leg(far, front + 1, legs[1], 'o');
        const tailLayer = f.layer('尾巴');
        const root = [back - 2, body - 2];
        tailLayer.path([root, [root[0] + tail[0] * 0.6, root[1] + 1], [root[0] + tail[0], root[1] + tail[1] * 0.5], [root[0] + tail[0] * 0.8, root[1] + tail[1]]],
            'O', {width: 4, smooth: true}).shade();
        tailLayer.inside(l => l.circle(root[0] + tail[0] * 0.8, root[1] + tail[1], 2, 'w'));

        const torso = f.layer('身体');
        torso.oval(back - 5, body - 6, front - back + 11, 13, 'O').shade({depth: 2});
        torso.inside(l => l.oval(back, body + 3, front - back + 4, 6, 'w')
            .rect(back + 1, body - 6, 2, 4, 'o').rect(back + 6, body - 6, 2, 5, 'o').rect(back + 11, body - 6, 2, 4, 'o'));
        leg(torso, back - 1, legs[2], 'O');
        leg(torso, front - 2, legs[3], 'O');

        const [hx, hy] = [front + 5 + head[0], body - 9 + head[1]];
        const face = f.layer('头');
        face.polygon([[hx - 6, hy - 3], [hx - 6, hy - 11], [hx, hy - 6]], 'O').polygon([[hx + 1, hy - 6], [hx + 6, hy - 11], [hx + 7, hy - 3]], 'O');
        face.set(hx - 5, hy - 8, 'p').set(hx - 5, hy - 7, 'p').set(hx + 5, hy - 8, 'p').set(hx + 5, hy - 7, 'p');
        face.oval(hx - 8, hy - 7, 17, 14, 'O').shade();
        face.inside(l => l.oval(hx - 3, hy, 12, 8, 'w').rect(hx - 1, hy - 8, 2, 4, 'o').rect(hx + 3, hy - 8, 1, 3, 'o'));
        if (blink) face.rect(hx - 3, hy, 3, 1, 'k').rect(hx + 4, hy, 3, 1, 'k');
        else face.rect(hx - 2, hy - 2, 2, 4, 'k').rect(hx + 5, hy - 2, 2, 4, 'k').set(hx - 2, hy - 2, 'w').set(hx + 5, hy - 2, 'w');
        face.rect(hx + 2, hy + 2, 2, 1, 'p');
        if (mouth) face.rect(hx + 1, hy + 4, 4, 2, 'p');
        const scarf = f.layer('围巾');
        scarf.rect(front - 1, body - 5, 9, 3, 'T').rect(front - 2, body - 3, 3, 5, 'T').shade();

        for (const layer of [far, tailLayer, torso, scarf, face]) layer.outline('k');
    };

    art.clip('站', {frames: 8, fps: 8}, (f, i) => cat(f, {
        y: f.wave(0.7) > 0 ? 1 : 0, tail: [-7 + f.wave(2), -10], head: [0, f.wave(0.7, 0.9) > 0 ? 1 : 0], blink: i === 5
    }));

    // 跑：前后腿错开四分之一圈，身体最低的时候正好收拢。
    art.clip('跑', {frames: 8, fps: 16}, f => {
        const swing = phase => [f.wave(6, phase), Math.max(0, f.wave(4, phase + 0.25))];
        cat(f, {
            y: Math.round(f.wave(1.6, 0.1)), stretch: Math.round(f.wave(1.5, 0.25)), tail: [-10, -4 + f.wave(3, 0.4)], head: [0, f.wave(1, 0.3)],
            legs: [swing(0.1), swing(0.6), swing(0), swing(0.5)]
        });
    });

    // 跳：蹲下、蹬直、腾空，停在最后一帧，落地由脚本切回去。
    art.clip('跳', {frames: 4, fps: 14, loop: 'hold'}, (f, i) => {
        if (i === 0) cat(f, {y: 4, tail: [-9, -3], head: [0, 2]});
        else if (i === 1) cat(f, {y: 1, stretch: 2, tail: [-8, 4], legs: [[-6, 0], [4, 4], [-6, 0], [4, 5]], head: [1, -1]});
        else cat(f, {y: -1, stretch: 2, tail: [-9, i === 2 ? 5 : 2], legs: [[-6, 4], [6, 6], [-7, 3], [6, 7]], head: [1, -1], mouth: i === 3});
    });

    // 打滚：同一张侧身的图转一圈。
    art.clip('打滚', {frames: 8, fps: 14}, (f, i) => {
        const ball = f.layer('团');
        ball.circle(22, 26, 11, 'O').shade({depth: 2}).inside(l => l.oval(17, 26, 14, 12, 'w').rect(14, 15, 3, 7, 'o').rect(20, 14, 3, 6, 'o').rect(26, 15, 3, 5, 'o'));
        ball.inside(l => l.path([[11, 26], [13, 33], [20, 37], [28, 35]], 'y', {width: 4, smooth: true}).rect(26, 24, 7, 3, 'T'));
        ball.polygon([[28, 17], [34, 12], [34, 21]], 'O').rect(28, 22, 3, 1, 'k').rotate(i * 45, [22, 26]).outline('k');
    });
};
