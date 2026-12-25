import {collectPhysicsDebug, DEBUG_LIMITS, drawPhysicsDebug} from './debug-data.js';

export class DebugStage {
    constructor(debug) {
        this.debug = debug;
        this.controller = debug.controller;
        this.frames = 0;
        this.last = [];
        this.error = '';
    }
    sync() {
        const enabled = this.debug.stageWorlds().length > 0,
            r = this.controller.runtime.renderer;
        if (!enabled) {
            this.detach();
            return;
        }
        if (this.after || typeof document === 'undefined' || !r) return;
        this.renderer = r;
        this.canvas = document.createElement('canvas');
        this.ctx = this.canvas.getContext('2d');
        const off = r.beforeDraw(() => this.draw());
        this.after = () => {
            off();
            r.setTopCanvas(null);
        };
    }
    draw() {
        const r = this.renderer;
        if (!this.debug.stageWorlds().length) return;
        try {
            const [fullWidth, fullHeight] = [r.canvas.width, r.canvas.height],
                scale = Math.min(1, 2048 / Math.max(fullWidth, fullHeight)),
                width = Math.max(1, Math.round(fullWidth * scale)),
                height = Math.max(1, Math.round(fullHeight * scale));
            if (this.canvas.width !== width || this.canvas.height !== height) {
                this.canvas.width = width;
                this.canvas.height = height;
            }
            const ctx = this.ctx;
            ctx.clearRect(0, 0, width, height);
            const size = r.getNativeSize(),
                projection = r._projection,
                ratio = Math.max(0.5, width / size[0]);
            let markers = 0,
                visits = 0;
            this.last = [];
            for (const w of this.debug.stageWorlds()) {
                const options = this.debug.options(w),
                    data = collectPhysicsDebug(w, options, {
                        markers: DEBUG_LIMITS.markers - markers,
                        visits: DEBUG_LIMITS.visits - visits
                    });
                markers += data.markers;
                visits += data.visits;
                this.last.push(data);
                const screen =
                    w.config.space === 'screen'
                        ? (x, y) => [(0.5 + x / size[0]) * width, (0.5 - y / size[1]) * height]
                        : (x, y) => [
                              ((1 + projection[0] * x + projection[4] * y + projection[12]) * width) / 2,
                              ((1 - projection[1] * x - projection[5] * y - projection[13]) * height) / 2
                          ];
                drawPhysicsDebug(ctx, data, options, screen, ratio);
                if (data.limited) break;
            }
            if (scale < 1) {
                ctx.fillStyle = '#ffd186';
                ctx.font = `${11 * ratio}px sans-serif`;
                ctx.fillText('舞台调试分辨率上限 2048 像素', 12 * ratio, height - 12 * ratio);
            }
            r.setTopCanvas(this.canvas);
            this.frames++;
            this.error = '';
        } catch (error) {
            this.error = error.message;
            this.controller.error(error);
            this.detach();
        }
    }
    detach() {
        this.after?.();
        this.after = null;
        if (this.canvas) this.canvas.width = this.canvas.height = 0;
        this.canvas = this.ctx = null;
        this.last = [];
    }
    dispose() {
        this.detach();
    }
}
