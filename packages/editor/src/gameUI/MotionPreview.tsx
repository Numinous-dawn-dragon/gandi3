import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {LuArrowLeftRight, LuPause, LuPlay, LuRepeat2} from 'react-icons/lu';
import {t} from '@/i18n';
import {axes, axisTitle, numeric, own, seconds, type Axis, type MotionSpec, type Timing} from './MotionTuning';

type Recordings = Record<string, MotionSpec>;
type Preview = {ui: any; node: any};
type Track = Timing & {from: number; to: number; velocity?: number};
type Profiles = Partial<Record<Axis, Track>>;
type Props = {
    tree: Preview; state: string; label: string; states: Recordings; axis: Axis | null; schema: any; raw: string;
};
type Playback = {
    reverse: () => void; pause: () => void; seek: (ratio: number) => void; loop: () => void;
};
const still = {ratio: 1, playing: false, back: false, loop: false};
const timeOf = (s: MotionSpec, axis: Axis) => ({...s, ...s.axes?.[axis]});
const tracksOf = (ui: Preview) => {
    const result: Profiles = {};
    for (const key of axes) {
        const track = ui.node?.motion?.tracks?.get(key);
        if (track?.spec) result[key] = {...track.spec};
    }
    return result;
};

// Scrub from the exact start of this leg, including any velocity inherited from the previous one.
// The preview never integrates its own spring and never touches a running game.
export const MotionPreview = ({tree, state, label, states, axis, schema, raw}: Props) => {
    const canvas = useRef<HTMLCanvasElement>(null);
    const player = useRef<Playback | null>(null);
    const [status, publish] = useState(still);
    const [profiles, setProfiles] = useState<Profiles>({});
    const active = states[state];
    const resting = states.normal;
    const used = axes.filter(key => own(active, key) || !!resting && own(resting, key));
    const focus = axis || used.find(key => own(active, key) && !active.axes?.[key]) || used[0] || 'scale';
    const duration = (spec: MotionSpec) => Math.max(0, ...used.map(key => seconds(timeOf(spec, key))));
    const outward = duration(active);
    const inward = resting ? duration(resting) : outward;
    const last = useRef(raw);

    useLayoutEffect(() => {
        const ctx = canvas.current?.getContext('2d');
        const {ui, node} = tree;
        if (!ctx || !node) return;
        let playing = false;
        let loop = false;
        let back = false;
        let elapsed = outward;
        let frame = 0;
        let repaint = 0;
        let auto = 0;
        let previous = 0;
        let retries = 0;
        let restore: (() => void) | undefined;
        const capture = () => {
            restore = ui.captureMotion?.(node);
            setProfiles(tracksOf(tree));
        };
        const span = () => back ? inward : outward;
        const time = () => span() > 0 ? Math.min(1, elapsed / span()) : 1;
        const send = () => publish({ratio: time(), playing, back, loop});
        const draw = (step: number, continuous = true) => {
            ui.paintMotion(ctx, node, back ? 'normal' : state, step * 1000, continuous);
            clearTimeout(repaint);
            if (ui.waitingForImage && retries++ < 64) repaint = window.setTimeout(() => draw(0), 65);
        };
        const reset = (to: number) => {
            back = false;
            elapsed = to;
            if (state !== 'normal') ui.paintMotion(ctx, node, 'normal', inward * 1000, false);
            draw(0, state !== 'normal');
            capture();
            draw(to);
        };
        const flip = () => {
            if (state === 'normal') {
                reset(0);
                return;
            }
            back = !back;
            elapsed = 0;
            draw(0);
            capture();
        };
        const stop = () => {
            cancelAnimationFrame(frame);
            clearTimeout(auto);
            playing = false;
        };
        const tick = (now: number) => {
            const dt = Math.min(Math.max(0, (now - previous) / 1000), Math.max(0, span() - elapsed));
            previous = now;
            elapsed += dt;
            draw(dt);
            if (elapsed >= span()) {
                if (loop && outward + inward > 0) flip();
                else playing = false;
            }
            send();
            if (playing) frame = requestAnimationFrame(tick);
        };
        const play = () => {
            stop();
            previous = performance.now();
            playing = true;
            send();
            frame = requestAnimationFrame(tick);
        };
        const restart = () => { reset(0); play(); };
        player.current = {
            reverse () { flip(); play(); },
            pause () {
                if (playing) { stop(); send(); }
                else if (time() === 1) restart();
                else play();
            },
            seek (ratio) {
                stop();
                loop = false;
                if (restore) {
                    restore();
                    elapsed = span() * ratio;
                    draw(elapsed);
                } else reset(outward * ratio);
                send();
            },
            loop () {
                loop = !loop;
                if (loop && !playing) restart();
                else send();
            }
        };
        reset(outward);
        send();
        // Wait for an adjustment gesture to settle before replaying, rather than restarting on every slider pixel.
        if (last.current !== raw && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            auto = window.setTimeout(restart, 180);
        }
        last.current = raw;
        return () => {
            player.current = null;
            stop();
            clearTimeout(repaint);
        };
    }, [tree, outward, inward, raw, state]);

    const {ratio, playing, back, loop} = status;
    const total = back ? inward : outward;
    const target = back && resting ? resting : active;
    const pose = back ? t('普通') : label;
    const flipTitle = state === 'normal' ? t('重新播放') : t('切换目标，保留当前速度');
    return <>
        <div className="gm-preview">
            <button className="gm-stage" type="button" title={flipTitle} aria-label={flipTitle}
                onClick={() => player.current?.reverse()}>
                <canvas ref={canvas} width={480} height={198} aria-label={t('状态预览')}/>
                <span className="gm-target">{pose}</span>
            </button>
            <div className="gui-motion-seek">
                <button type="button" title={playing ? t('暂停') : t('播放动效')} aria-label={playing ? t('暂停') : t('播放动效')}
                    onClick={() => player.current?.pause()}>{playing ? <LuPause/> : <LuPlay/>}</button>
                <button type="button" title={flipTitle} aria-label={flipTitle} disabled={state === 'normal'}
                    onClick={() => player.current?.reverse()}><LuArrowLeftRight/></button>
                <button type="button" title={t('往返播放')} aria-label={t('往返播放')} aria-pressed={loop}
                    onClick={() => player.current?.loop()}><LuRepeat2/></button>
                <output>{(ratio * total).toFixed(2)}<small> / {total.toFixed(2)}s</small></output>
            </div>
        </div>
        <CurveGraph {...{target, focus, total, ratio, schema, profiles}} seek={x => player.current?.seek(x)}/>
    </>;
};

type GraphProps = {
    target: MotionSpec; focus: Axis; total: number; ratio: number; schema: any; profiles: Profiles;
    seek: (ratio: number) => void;
};
const CurveGraph = ({target, focus, total, ratio, schema, profiles, seek}: GraphProps) => {
    const plot = useMemo(() => {
        const time = timeOf(target, focus);
        const profile = profiles[focus];
        const timing = profile || time;
        const wait = numeric(timing.delay, 0, 0, 60);
        const duration = numeric(timing.duration, .16, 0, 60);
        const params = {...schema.defaults, ...timing};
        const values = Array.from({length: 121}, (_, i) => {
            const s = total * i / 120 - wait;
            if (s < 0) return 0;
            if (s >= duration) return 1;
            if (profile && Math.abs(profile.to - profile.from) > .00001 && schema.sampleMotion) {
                return (schema.sampleMotion(profile, s).value - profile.from) / (profile.to - profile.from);
            }
            return schema.ease(timing.easing || 'out', s / duration, params);
        });
        const lo = Math.min(...values, 0);
        const hi = Math.max(...values, 1.07);
        const y = (v: number) => 53 - (v - lo) / (hi - lo) * 45;
        const points = values.map((v, i) => [6 + 188 * i / 120, y(v)]);
        return {points, path: points.map(p => p.join(',')).join(' '), top: y(1), bottom: y(0)};
    }, [target, focus, total, schema, profiles]);
    const [x, y] = plot.points[Math.round(ratio * 120)];
    return <div className="gm-curve" title={axisTitle(focus) + ' · ' + t('拖动预览进度')}>
        <svg viewBox="0 0 200 60" aria-hidden="true">
            <path d={'M6 ' + plot.top + 'H194 M6 ' + plot.bottom + 'H194'} stroke="currentColor" opacity=".3" strokeDasharray="3 3"/>
            <path d="M53 5V54 M100 5V54 M147 5V54" stroke="currentColor" opacity=".11"/>
            <polygon points={'6,53 ' + plot.path + ' 194,53'} fill="var(--g-accent)" opacity=".1"/>
            <polyline fill="none" stroke="var(--g-accent)" strokeWidth="2" strokeLinejoin="round" points={plot.path}/>
            <path d={'M' + x + ' 5V55'} stroke="currentColor" opacity=".65"/>
            <circle cx={x} cy={y} r="3.5" stroke="var(--g-panel)" strokeWidth="1.2" fill="var(--g-accent)"/>
        </svg>
        <input aria-label={t('预览进度')} type="range" min={0} max={100} step={.1} value={ratio * 100}
            onChange={e => seek(e.target.valueAsNumber / 100)}/>
    </div>;
};
