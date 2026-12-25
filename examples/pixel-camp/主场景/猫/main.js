const 速度 = sprite.variable("速度", 0);
const 升 = sprite.variable("升", 0);
const 滚 = sprite.variable("滚", 0);

/** 左右键跑，空格跳，下方向键打滚。跑、站、跳、打滚都是 cat.pixel.mjs 里画的动画片段。 */
when.flagclicked(() => {
    motion.setrotationstyle("left-right");
    motion.pointindirection(90);
    motion.gotoxy(-130, -128);
    速度 = 0;
    升 = 0;
    滚 = 0;
    while (true) {
        if (sensing.keypressed("right arrow") && 滚 <= 0) {
            motion.pointindirection(90);
            速度 += 0.9;
        }
        if (sensing.keypressed("left arrow") && 滚 <= 0) {
            motion.pointindirection(-90);
            速度 -= 0.9;
        }
        if (sensing.keypressed("down arrow") && 滚 <= 0 && motion.yposition() <= -128) {
            滚 = 34;
        }
        if (滚 > 0) {
            滚 -= 1;
            if (motion.direction() > 0) { 速度 = 5; } else { 速度 = -5; }
        }
        if (sensing.keypressed("space") && motion.yposition() <= -128) {
            升 = 9.5;
        }
        速度 *= 0.82;
        motion.changexby(速度);
        if (motion.xposition() > 290) { motion.setx(290); }
        if (motion.xposition() < -290) { motion.setx(-290); }
        升 -= 0.5;
        motion.changeyby(升);
        if (motion.yposition() < -128) {
            motion.sety(-128);
            升 = 0;
        }
        /** 已经在播的片段不会从头来，所以每帧都可以放心地叫一次。 */
        if (motion.yposition() > -128) {
            gandiAnimation.play("跳", "carry");
        } else if (滚 > 0) {
            gandiAnimation.play("打滚", "carry");
        } else if (速度 > 0.6 || 速度 < -0.6) {
            gandiAnimation.play("跑", "carry");
        } else {
            gandiAnimation.play("站", "carry");
        }
    }
});
