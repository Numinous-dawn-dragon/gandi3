export interface DrawnLayer {
    name: string;
    pixels: Uint8ClampedArray;
    opacity?: number;
    blend?: string;
    clip?: boolean;
    visible?: boolean;
}
export interface Drawing {
    width: number;
    height: number;
    cell: number;
    centre: [number, number];
    palette?: string[];
    layers: DrawnLayer[];
}
export function flatten(layers: readonly DrawnLayer[], width: number, height: number): Uint8ClampedArray;
export function encodeDrawing(doc: Drawing, options?: {crop?: boolean; mark?: string}): Uint8Array;
export function decodeDrawing(png: Uint8Array): Drawing | null;
