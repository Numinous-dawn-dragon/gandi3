const 夜 = stage.variable("夜", 0);
const 目标 = stage.variable("目标", 0);

/** 空格在白天和夜晚之间切换。窗户和路灯的贴图设了「天黑才亮」，天暗下来自己会亮 */
when.keypressed("space", () => {
    目标 = 1 - 目标;
});

when.flagclicked(() => {
    夜 = 0;
    目标 = 0;
    while (true) {
        夜 += (目标 - 夜) * 0.05;
        gandiLighting.setScreen("ambientIntensity", 72 - 夜 * 42);
        gandiLighting.setScreen("sunIntensity", 118 - 夜 * 92);
        gandiLighting.setScreen("bloom", 40 + 夜 * 40);
        gandiLighting.setScreenColor("sun", Math.round(255 - 夜 * 135) * 65536 + Math.round(233 - 夜 * 80) * 256 + Math.round(196 + 夜 * 59));
    }
});
