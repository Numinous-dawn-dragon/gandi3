const 画法 = stage.variable("画法", 1);

/** 按 1 – 4 或空格换画法；背景和小船各有四张同名的造型，都能在造型编辑器里接着画。 */
define("换画法 %n", (n) => {
    画法 = n;
    if (n == 1) { looks.switchbackdropto("1 厚涂"); }
    if (n == 2) { looks.switchbackdropto("2 水彩"); }
    if (n == 3) { looks.switchbackdropto("3 漫画"); }
    if (n == 4) { looks.switchbackdropto("4 像素"); }
});

when.flagclicked(() => {
    call["换画法 %n"](1);
});

when.keypressed("space", () => {
    call["换画法 %n"](画法 % 4 + 1);
});

when.keypressed("1", () => {
    call["换画法 %n"](1);
});

when.keypressed("2", () => {
    call["换画法 %n"](2);
});

when.keypressed("3", () => {
    call["换画法 %n"](3);
});

when.keypressed("4", () => {
    call["换画法 %n"](4);
});
