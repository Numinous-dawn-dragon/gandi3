import {engine} from '@/vm/engine';

type Ease = (key: string, t: number) => number;
type Field = {name?: string; sourceBlock_?: {type: string}; getOptions?: () => [string, string][]};

const ns = 'http://www.w3.org/2000/svg';
const chart = (doc: Document, ease: Ease, key: string) => {
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 66 26');
    svg.setAttribute('width', '66');
    svg.setAttribute('height', '26');
    svg.setAttribute('aria-hidden', 'true');
    svg.dataset.easing = key;
    svg.style.cssText = 'vertical-align:middle;margin-inline-end:10px;pointer-events:none';
    const values = Array.from({length: 61}, (_, i) => ease(key, i / 60));
    const bottom = Math.min(0, ...values);
    const height = Math.max(1.08, ...values) - bottom;
    const yAt = (v: number) => 23 - 20 * (v - bottom) / height;
    const samples = values.map((v, i) => [3 + i, yAt(v)]);
    const guide = doc.createElementNS(ns, 'path');
    guide.setAttribute('d', 'M3 ' + yAt(1) + 'H63 M3 ' + yAt(0) + 'H63');
    guide.setAttribute('opacity', '0.28');
    guide.setAttribute('stroke', 'currentColor');
    guide.setAttribute('stroke-dasharray', '2 2');
    const line = doc.createElementNS(ns, 'polyline');
    line.setAttribute('points', samples.map(p => p.join(',')).join(' '));
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('fill', 'none');
    const dot = doc.createElementNS(ns, 'circle');
    dot.setAttribute('r', '2.5');
    dot.setAttribute('fill', 'currentColor');
    dot.setAttribute('transform', 'translate(63 ' + yAt(1) + ')');
    svg.append(guide, line, dot);
    let running: Animation | undefined;
    return {svg, play: () => {
        if (doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        running?.cancel();
        running = dot.animate?.(samples.map(([x, y]) => ({transform: 'translate(' + x + 'px,' + y + 'px)'})), 800);
    }};
};

// Decorate the transient menu only. Closure still owns selection, keyboard focus, filtering and history.
export const installEasingMenu = (blockly: any) => {
    const popup = blockly.DropDownDiv;
    if (!popup?.show) return;
    const show = popup.show;
    let watch: MutationObserver | undefined;
    popup.show = function (this: unknown, field: Field, ...args: unknown[]) {
        watch?.disconnect();
        watch = undefined;
        if ((field?.name === 'EASE' || field?.name === 'easing') &&
            field.sourceBlock_?.type?.startsWith('gandiUI_') && field.getOptions) {
            const schema = (engine.vm.runtime as any).gameUI?.schema;
            const root: HTMLElement | null = popup.getContentDiv()?.querySelector('.blocklyDropdownMenu');
            const choices = field.getOptions();
            if (schema && root && choices.length && choices.every(([, key]) =>
                Object.prototype.hasOwnProperty.call(schema.options.easing, key))) {
                const labels = new Map(choices);
                const charts = new WeakMap<HTMLElement, ReturnType<typeof chart>>();
                const decorate = () => {
                    for (const row of root.querySelectorAll<HTMLElement>('.goog-menuitem')) {
                        if (charts.has(row)) continue;
                        const content = row.querySelector('.goog-menuitem-content') || row;
                        const key = labels.get(content.textContent?.trim() || '');
                        if (!key) continue;
                        const sample = chart(row.ownerDocument, schema.ease, key);
                        charts.set(row, sample);
                        content.prepend(sample.svg);
                    }
                };
                decorate();
                watch = new MutationObserver(records => {
                    for (const record of records) {
                        const row = record.target as HTMLElement;
                        if (record.type === 'childList' && row === root) decorate();
                        else if (record.type === 'attributes' && row.matches('.goog-menuitem-highlight,.goog-menuitem-hover')) {
                            charts.get(row)?.play();
                        }
                    }
                });
                watch.observe(root, {childList: true, subtree: true, attributes: true, attributeFilter: ['class']});
                const observer = watch;
                const hide = args[4];
                args[4] = () => {
                    observer.disconnect();
                    if (watch === observer) watch = undefined;
                    if (typeof hide === 'function') hide();
                };
            }
        }
        return show.call(this, field, ...args);
    };
};
