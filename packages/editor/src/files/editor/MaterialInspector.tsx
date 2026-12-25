import React, {useEffect, useRef, useState} from 'react';
import type {editor as Monaco} from 'monaco-editor';
import {t} from '@/i18n';
import {canEdit} from '@/collab/session';
import {engine} from '@/vm/engine';
import {flushSession, type FileSession, type SaveState} from '../fileSession';
import {inspectMaterial, type MaterialField, type MaterialPanel} from './material';
import './material.css';

/** 只有 GLSL 才订阅。仅打开已有材质时自动展示面板，手写入口的过程中不跳离源码。 */
export const useMaterial = (session: FileSession | null) => {
    const [panel, setPanel] = useState<MaterialPanel | null>(null);
    const [visual, setVisual] = useState(false);
    useEffect(() => {
        const model = session?.model;
        if (!model) {
            setPanel(null);
            setVisual(false);
            return;
        }
        const inspect = () => model.getValueLength() > 8192 ? null : inspectMaterial(model.getValue());
        const initial = inspect();
        setPanel(initial);
        setVisual(Boolean(initial?.material && !initial.overlay && initial.fields.length));
        const watch = model.onDidChangeContent(() => {
            const next = inspect();
            setPanel(next);
            if (!next) setVisual(false);
        });
        return () => watch.dispose();
    }, [session]);
    return {panel, visual: Boolean(panel && session && visual), setVisual};
};

const components = (value: string) => value.split(/[\s,，]+/).map(Number);
const clamp = (value: number) => Math.min(1, Math.max(0, value));

// 只对内置的直连模板给出材质球示意，手写函数不猜测含义，也不在编辑器执行用户代码。
const Swatch: React.FC<{fields: MaterialField[]}> = ({fields}) => {
    const [light, move] = useState([-0.52, -0.6]);
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const ctx = canvas.current?.getContext('2d');
        if (!ctx) return;
        const size = ctx.canvas.width;
        const image = ctx.createImageData(size, size);
        const [rough, specular, metal, mask] = fields.map(field => clamp(Number(field.value)));
        const glow = fields[4].value.slice(1).match(/../g)!.map(x => parseInt(x, 16));
        const [dx, dy, dz] = components(fields[5].value);
        const [lx, ly] = light;
        const length = Math.hypot(lx, ly, .85);
        const color = [76, 149, 202];
        for (let j = 0; j < size; j++) {
            const y = 2 * j / size - 1;
            for (let i = 0; i < size; i++) {
                const x = 2 * i / size - 1;
                const z2 = 1 - x * x - y * y;
                if (z2 < 0) continue;
                const z = Math.sqrt(z2);
                const nx = x * dz + dx;
                const ny = y * dz - dy;
                const nz = z * dz;
                const n = Math.hypot(nx, ny, nz) || 1;
                const diffuse = clamp((nx * lx + ny * ly + nz * .85) / n / length);
                const highlight = clamp((nx * lx + ny * ly + nz * (.85 + length)) / n / Math.hypot(lx, ly, .85 + length));
                const peak = Math.pow(highlight, 2 + 110 * (1 - rough) ** 3) * (1.8 - rough) * specular;
                const k = 4 * (j * size + i);
                for (let c = 0; c < 3; c++) {
                    const base = color[c];
                    const lit = base * (.18 + .86 * diffuse) * (1 - .65 * metal) + peak * (255 + metal * (base - 255)) +
                        (1 - z) ** 3 * (23 + metal * base);
                    image.data[k + c] = base * (1 - mask) + lit * mask + glow[c];
                }
                image.data[k + 3] = 255;
            }
        }
        ctx.putImageData(image, 0, 0);
    }, [fields, light]);
    return <div className="gm-swatch">
        <canvas width="180" height="180" ref={canvas} onPointerMove={e => {
            const box = e.currentTarget.getBoundingClientRect();
            move([2 * (e.clientX - box.left) / box.width - 1, 2 * (e.clientY - box.top) / box.height - 1]);
        }} />
        <span>{t('材质球示意 · 移动指针试光')}</span>
    </div>;
};

// 复用舞台的输出帧，不另跑作品。停在后台的标签不持有视频流。
const StagePreview: React.FC = () => {
    const video = useRef<HTMLVideoElement>(null);
    const [snapshot, setSnapshot] = useState<string | null>(null);
    useEffect(() => {
        const el = video.current!;
        let preview: ReturnType<typeof engine.previewStage> = null;
        let timer: number | undefined;
        let visible = false;
        const stop = () => {
            window.clearTimeout(timer);
            preview?.release();
            preview = null;
            el.srcObject = null;
        };
        const fallback = () => {
            window.clearTimeout(timer);
            for (const track of preview?.stream?.getTracks() ?? []) track.stop();
            el.srcObject = null;
            if (visible) setSnapshot(engine.captureCover() ?? '');
        };
        const observer = new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            if (!visible) return stop();
            if (preview) return;
            setSnapshot(null);
            try {
                const next = engine.previewStage();
                preview = next;
                if (!next?.stream) return fallback();
                el.srcObject = next.stream;
                void el.play().catch(() => {if (preview === next) fallback();});
                timer = window.setTimeout(() => {
                    if (el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) fallback();
                }, 2000);
            } catch {
                fallback();
            }
        });
        observer.observe(el.parentElement!);
        return () => {
            visible = false;
            observer.disconnect();
            stop();
        };
    }, []);
    return <div className="gm-stage">
        <video muted playsInline ref={video} hidden={snapshot !== null} aria-label={t('舞台预览')} />
        {snapshot && <img src={snapshot} alt={t('舞台快照')} />}
        {snapshot !== null && <button onClick={() => setSnapshot(engine.captureCover() ?? '')}>
            {snapshot ? t('刷新舞台快照') : t('舞台尚未就绪')}
        </button>}
    </div>;
};

interface Props {
    session: FileSession;
    editor: Monaco.IStandaloneCodeEditor;
    panel: MaterialPanel;
    readOnly: boolean;
    save: SaveState;
}

const Numeric: React.FC<{value: number; label: string; apply: (value: number) => void}> = ({value, label, apply}) => {
    const [draft, setDraft] = useState<string | null>(null);
    const original = useRef(value);
    return <input type="number" aria-label={label} step="any" value={draft ?? value}
        onFocus={() => {original.current = value;}}
        onChange={e => setDraft(e.currentTarget.value)}
        onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setDraft(null);
        }}
        onBlur={e => {
            const n = e.currentTarget.valueAsNumber;
            if (draft !== null && original.current === value && Number.isFinite(n) && Math.abs(n) <= 1e20) apply(n);
            setDraft(null);
        }} />;
};

const MaterialInspector: React.FC<Props> = ({session, editor, panel, readOnly, save}) => {
    const {model} = session;
    const [showStage, setShowStage] = useState(!panel.sample);
    const writable = () => !readOnly && canEdit('edit.code') && editor.getModel() === model;
    const modify = (field: MaterialField, text: string, continuous = false) => {
        if (!writable() || text === field.value || model.getValueInRange(field.range) !== field.value) return;
        if (!continuous) editor.pushUndoStop();
        editor.executeEdits('material', [{range: field.range, text}]);
        if (!continuous) editor.pushUndoStop();
    };
    // 拖动同一个滑块时将连续更改合成一次撤销。
    const group = {
        onPointerDown: () => editor.pushUndoStop(),
        onPointerUp: () => editor.pushUndoStop(),
        onBlur: () => editor.pushUndoStop()
    };
    return <div className="gm-inspector" onKeyDown={e => {
        if (!(e.ctrlKey || e.metaKey) || !writable()) return;
        const key = e.key.toLowerCase();
        if (key !== 'z' && key !== 'y' && key !== 's') return;
        if (e.target instanceof HTMLInputElement && e.target.type === 'number') {
            if (key !== 's') return;
            e.target.blur();
        }
        e.preventDefault();
        e.stopPropagation();
        if (key === 's') flushSession(session.id);
        else editor.trigger('material', key === 'y' || e.shiftKey ? 'redo' : 'undo', null);
    }}>
        <div className="gm-sheet">
            <header>
                <strong>{panel.material ? t('材质初值') : t('着色器初值')}</strong>
                <button disabled={readOnly} onClick={() => editor.trigger('material', 'undo', null)}>{t('撤销')}</button>
                <button disabled={readOnly} onClick={() => editor.trigger('material', 'redo', null)}>{t('重做')}</button>
                <button className="gm-save" disabled={readOnly || save === 'saved'} onClick={() => flushSession(session.id)}>
                    {readOnly ? t('只读') : save === 'saved' ? t('已保存') : t('保存')}
                </button>
            </header>
            <div className="gm-preview">
                {panel.sample && !showStage ? <Swatch fields={panel.fields} /> : <StagePreview />}
                {panel.sample && <button className="gm-switch" onClick={() => setShowStage(v => !v)}>
                    {showStage ? t('材质球') : t('舞台预览')}
                </button>}
            </div>
            <fieldset disabled={readOnly}>
                {panel.fields.map(field => {
                    const {key, label, value, kind} = field;
                    return <div className="gm-field" data-property={key} key={field.range.startLineNumber + key}>
                        <span title={label + ' · p_' + key}>{label}</span>
                        {kind === 'number' && <>
                            {Number(value) >= 0 && Number(value) <= 1 ?
                                <input type="range" step="0.01" min="0" max="1" value={value} aria-label={label}
                                    {...group} onChange={e => modify(field, e.target.value, true)} /> : null}
                            <Numeric label={label} value={Number(value)} apply={n => modify(field, String(n))} />
                        </>}
                        {kind === 'color' && <>
                            <code>{value}</code>
                            <input type="color" value={value} aria-label={label} {...group}
                                onChange={e => modify(field, e.target.value, true)} />
                        </>}
                        {kind === 'switch' && <input type="checkbox" checked={/^(?:1|true)$/i.test(value)} aria-label={label}
                            onChange={e => modify(field, String(e.target.checked))} />}
                        {kind === 'vector' && components(value).map((v, i, parts) =>
                            <Numeric key={i} label={label + ' ' + 'XYZW'[i]} value={v}
                                apply={n => modify(field, parts.map((p, j) => i === j ? n : p).join(','))} />)}
                    </div>;
                })}
            </fieldset>
            {!panel.fields.length && <p>{t('在源码里给每个参数独立一行，写上名称和初值。')}</p>}
            <p>{panel.overlay ? t('用「给…加上…」积木把文件加到角色上，让角色走到前景物体后方查看遮挡效果。') :
                panel.material ? t('从扩展库添加「着色器」，用「给…加上…」积木将此文件应用到角色或地图。开启舞台光照并添加光源后，才能看到反光。') :
                    t('用着色器积木将此文件应用到作品中，再观察舞台上的变化。')}</p>
        </div>
    </div>;
};

export default MaterialInspector;
