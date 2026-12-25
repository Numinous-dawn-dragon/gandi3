/** 同一操作的几种写法只合并积木栏入口，原积木的 opcode、参数和编译规则不变。 */
export const variantFor = t => (opcode, label, text, slots) => ({
    opcode, label: t(label), text: t(text), ...(slots && {slots})
});

/**
 * 随事件带来的读数按需逐个展开。椭圆上写的就是线程取值的键，顺序也是 DSL 回调的形参顺序。
 * 起始 0 个，老脚本不加参数也能执行。不要开启 rename，否则改名就会读不到值。
 */
export const eventOutputs = (names, tooltip) => ({
    tooltip,
    expandable: {
        slot: [{name: 'PARAM', type: 'ccw_hat_parameter', defaultValue: names}],
        min: 0, start: 0, max: names.length, between: ' '
    }
});
