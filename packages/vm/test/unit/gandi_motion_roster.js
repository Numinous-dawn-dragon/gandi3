// 批量移动的名册（compiler/motion-batch.js 的 resume）：一批克隆体没变过时整批算，不逐条检查。
// 同一串随机操作在两个 runtime 上各做一遍，一个批量、一个逐条执行，每一步之后坐标、方向、变量必须逐位相同。
const {test} = require('tap');
const Runtime = require('../../src/engine/runtime');
const Sprite = require('../../src/sprites/sprite');
const Variable = require('../../src/engine/variable');

const makeRandom = seed => {
    let s = seed;
    return () => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return (s >>> 0) / 4294967296;
    };
};

const COUNT = 400;
const variableField = id => ({VARIABLE: {name: 'VARIABLE', id, value: id}});
const input = (name, block) => ({[name]: {name, block, shadow: block}});

/** 重复执行 { x 增加 vx；y 增加 vy；如果 x > 200 vx = 0 - vx；移动 0.5 步 } */
const blocks = steps => [
    {id: 'hat', opcode: 'control_start_as_clone', topLevel: true, parent: null, next: 'loop', inputs: {}, fields: {}},
    {id: 'loop', opcode: 'control_forever', parent: 'hat', next: null, inputs: {SUBSTACK: {name: 'SUBSTACK', block: 'dx', shadow: null}}, fields: {}},
    {id: 'dx', opcode: 'motion_changexby', parent: 'loop', next: 'dy', inputs: input('DX', 'vx1'), fields: {}},
    {id: 'vx1', opcode: 'data_variable', parent: 'dx', next: null, inputs: {}, fields: variableField('vx')},
    {id: 'dy', opcode: 'motion_changeyby', parent: 'dx', next: 'if', inputs: input('DY', 'vy1'), fields: {}},
    {id: 'vy1', opcode: 'data_variable', parent: 'dy', next: null, inputs: {}, fields: variableField('vy')},
    {id: 'if', opcode: 'control_if', parent: 'dy', next: steps ? 'step' : null, inputs: {
        CONDITION: {name: 'CONDITION', block: 'gt', shadow: null}, SUBSTACK: {name: 'SUBSTACK', block: 'flip', shadow: null}
    }, fields: {}},
    {id: 'gt', opcode: 'operator_gt', parent: 'if', next: null, inputs: {...input('OPERAND1', 'px'), ...input('OPERAND2', 'n200')}, fields: {}},
    {id: 'px', opcode: 'motion_xposition', parent: 'gt', next: null, inputs: {}, fields: {}},
    {id: 'n200', opcode: 'math_number', shadow: true, parent: 'gt', next: null, inputs: {}, fields: {NUM: {name: 'NUM', value: '200'}}},
    {id: 'flip', opcode: 'data_setvariableto', parent: 'if', next: null, inputs: input('VALUE', 'neg'), fields: variableField('vx')},
    {id: 'neg', opcode: 'operator_subtract', parent: 'flip', next: null, inputs: {...input('NUM1', 'n0'), ...input('NUM2', 'vx2')}, fields: {}},
    {id: 'n0', opcode: 'math_number', shadow: true, parent: 'neg', next: null, inputs: {}, fields: {NUM: {name: 'NUM', value: '0'}}},
    {id: 'vx2', opcode: 'data_variable', parent: 'neg', next: null, inputs: {}, fields: variableField('vx')},
    ...(steps ? [
        {id: 'step', opcode: 'motion_movesteps', parent: 'if', next: null, inputs: input('STEPS', 'half'), fields: {}},
        {id: 'half', opcode: 'math_number', shadow: true, parent: 'step', next: null, inputs: {}, fields: {NUM: {name: 'NUM', value: '0.5'}}}
    ] : [])
];

const make = (numericBackend, steps) => {
    const rt = new Runtime();
    rt.setCompilerOptions({enabled: true, numericBackend});
    rt.setRuntimeOptions({fencing: false, maxClones: Infinity});
    const stageSprite = new Sprite(null, rt);
    const stage = stageSprite.createClone();
    stage.isStage = true;
    rt.addTarget(stage);
    const sprite = new Sprite(null, rt);
    blocks(steps).forEach(block => sprite.blocks.createBlock({shadow: false, ...block}));
    const original = sprite.createClone();
    rt.addTarget(original);
    for (const id of ['vx', 'vy']) {
        original.variables[id] = new Variable(id, id, Variable.SCALAR_TYPE, false);
        original.variables[id].value = 1;
    }
    const spawn = (x, y, vx, vy, direction) => {
        const clone = original.makeClone();
        clone.x = x;
        clone.y = y;
        clone.direction = direction;
        clone.variables.vx.value = vx;
        clone.variables.vy.value = vy;
        rt.addTarget(clone);
    };
    return {rt, original, spawn, clones: () => rt.targets.filter(t => !t.isOriginal)};
};

for (const steps of [false, true]) {
    test(`名册和逐条执行逐位相同${steps ? '（带「移动步数」）' : ''}`, t => {
        const random = makeRandom(20261223);
        const pair = [make('js', steps), make('off', steps)];
        const both = change => pair.forEach(change);
        const birth = () => {
            const at = [random() * 300 - 150, random() * 300 - 150, random() * 6 - 3, random() * 4 - 2, Math.floor(random() * 360) - 179];
            both(({spawn}) => spawn(...at));
        };
        for (let i = 0; i < COUNT; i++) birth();
        let resumed = 0;
        let scanned = 0;
        for (let frame = 0; frame < 1200; frame++) {
            const r = random();
            const at = Math.floor(random() * pair[0].clones().length);
            const value = random() * 10 - 5;
            // 一百帧里折腾二十帧，剩下的让它稳定下来，用得上名册
            if (frame % 100 < 20) {
                if (r < 0.2) both(({rt, clones}) => {
                    const [clone] = clones().slice(at);
                    clone.dispose();
                    rt.stopForTarget(clone);
                });
                else if (r < 0.35) birth();
                else if (r < 0.45) both(({clones}) => (clones()[at].dragging ? clones()[at].stopDrag() : clones()[at].startDrag()));
                else if (r < 0.55) both(({clones}) => clones()[at].setVisible(value > 0));
                else if (r < 0.7) both(({clones}) => clones()[at].setXY(value * 10, value));
                else if (r < 0.8) both(({clones}) => {
                    clones()[at].variables.vx.value = value;
                });
                else if (r < 0.9) both(({clones}) => clones()[at].setDirection(value * 30));
                else if (r < 0.95) both(({clones}) => {
                    clones()[at].x = value > 0 ? NaN : String(value);
                });
                else both(({rt, clones}) => {
                    const thread = rt.threads.find(th => th.target === clones()[at]);
                    if (thread) rt._stopThread(thread);
                });
            } else if (frame % 100 === 20) both(({clones}) => {
                // 折腾完收拾一下：不然不能批量的越积越多，把队伍切成零碎的小段
                for (const clone of clones()) {
                    clone.stopDrag();
                    if (!Number.isFinite(clone.x)) clone.setXY(0, 0);
                }
            });
            else if (r < 0.1) both(({clones}) => clones()[at].setXY(value * 10, value));
            else if (r < 0.15) both(({clones}) => clones()[at].setDirection(value * 30));
            both(({rt}) => {
                // 没有渲染器就没人请求重画，一步会轮到时间用完；这里要两边轮数一样，只轮一遍
                let passes = 0;
                rt.sequencer.timer.timeElapsed = () => (passes++ === 0 ? 0 : Infinity);
                rt._step();
            });
            const {rt} = pair[0];
            const entry = rt.threads[0] && (rt.threads[0].loopBody || rt.threads[0].generator);
            if (entry && entry.batch && !entry.batch.counted) {
                const {batch} = entry;
                batch.counted = true;
                const {resume} = batch;
                batch.resume = (...args) => {
                    const end = resume(...args);
                    if (end > args[1]) resumed++;
                    else scanned++;
                    return end;
                };
            }
            const [a, b] = pair.map(({clones}) => clones());
            const same = a.length === b.length && a.every((one, i) => {
                const two = b[i];
                return Object.is(one.x, two.x) && Object.is(one.y, two.y) && Object.is(one.direction, two.direction) &&
                    Object.is(one.variables.vx.value, two.variables.vx.value);
            });
            if (!same) {
                const i = a.findIndex((one, k) => !b[k] || !Object.is(one.x, b[k].x) || !Object.is(one.y, b[k].y));
                t.fail(`第 ${frame} 帧第 ${i} 个：${a[i] && [a[i].x, a[i].y]} / ${b[i] && [b[i].x, b[i].y]}`);
                break;
            }
        }
        t.ok(resumed > 300, `用上名册 ${resumed} 次，逐条检查 ${scanned} 次`);
        pair.forEach(({rt}) => rt.quit());
        t.end();
    });
}
