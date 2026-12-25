import fs from 'node:fs';
import path from 'node:path';
import {decodeImageOutput} from './image-output.mjs';
import {writeViewer} from './filmstrip.mjs';

const fail = message => { throw Object.assign(new Error(message), {code: 'E_CAPTURE'}); };

// The editor only receives sampling options. All paths and filenames stay local.
export const recordingOptions = (args, {record, from, every}) => {
    if (args.capture !== undefined) fail('Select a destination with --record DIR and set --from / --every as flags.');
    if (record === undefined) {
        if (from !== undefined || every !== undefined) fail('--from and --every require --record DIR');
        return args;
    }
    if (args.runner === 'host-stage') fail('Recording runs in the background, omit --runner host-stage.');
    if (!record || fs.existsSync(record)) fail('Choose a new directory for --record. Existing files are never overwritten.');
    const range = {from: Number(from ?? 1), every: Number(every ?? 1)};
    if (Object.values(range).some(n => !Number.isInteger(n) || n < 1 || n > 3600) || range.from > (args.frames ?? 60)) {
        fail('Choose --from between 1 and the frame count, and --every between 1 and 3600.');
    }
    if (Math.floor(((args.frames ?? 60) - range.from) / range.every) >= 600) fail('At most 600 screenshots. Increase --every.');
    return {...args, capture: range};
};

export const saveRecording = (result, dir) => {
    if (!dir) return result;
    const {capture, ...report} = result;
    if (!capture) fail('This runner did not return frames. Update the editor or rebuild the local CLI runtime.');
    const {fps, width, height, every, frames} = capture;
    if (![fps, width, height, every].every(v => Number.isFinite(v) && v > 0) || !Number.isInteger(every) ||
        !Array.isArray(frames) || frames.length > 600) fail('Invalid capture metadata.');
    if (!frames.length) fail('The run stopped before --from. Choose an earlier starting frame.');
    const root = path.resolve(dir);
    const manifest = {version: 1, fps, width, height, every, frames: []};
    // No path from the runtime is ever used to create a file, even with a malformed response.
    const images = frames.map((entry, i) => {
        const {frame, state, inputs, warnings, skinsReady, image} = entry;
        if (!Number.isSafeInteger(frame) || frame < 1 || frame > 3600 || frame !== frames[0].frame + i * every) {
            fail('Invalid capture sequence.');
        }
        const file = 'frames/' + String(frame).padStart(6, '0') + '.png';
        const {bytes} = decodeImageOutput({image}, file);
        if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR') fail('Invalid frame header.');
        manifest.frames.push({frame, file, state, inputs, warnings, skinsReady});
        return bytes;
    });
    fs.mkdirSync(path.dirname(root), {recursive: true});
    fs.mkdirSync(root, {mode: 0o700});
    fs.mkdirSync(path.join(root, 'frames'));
    for (const [i, file] of manifest.frames.entries()) {
        fs.writeFileSync(path.join(root, file.file), images[i], {flag: 'wx'});
    }
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest), {flag: 'wx'});
    const index = writeViewer(root, manifest);
    const incomplete = manifest.frames.filter(f => f.skinsReady === false).map(f => f.frame);
    const warnings = manifest.frames.filter(f => f.warnings?.length).map(f => f.frame);
    const shaderErrors = manifest.frames.filter(f => f.warnings?.some(w => w.kind === 'shader')).map(f => f.frame);
    return {...report, recording: {index, frames: frames.length, fps, every, first: frames[0].frame,
        last: frames.at(-1).frame, incomplete, warnings, shaderErrors}};
};
