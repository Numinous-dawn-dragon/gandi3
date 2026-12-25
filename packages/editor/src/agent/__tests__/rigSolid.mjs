// 立体.json：按造型分层读写、非法内容整份拒绝。
// 跑法：node src/agent/__tests__/rigSolid.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result = await build({entryPoints: ['src/agent/solidRig.ts'], bundle: true, write: false, platform: 'node', format: 'esm'});
const {checkSolid, solidRow, solidValue} = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
const names = ['木箱', '地毯'], all = new Set([...names, '板']);
const box = {type: 'box', w: 28, d: 20, h: 19, faces: {front: '板', top: {costume: '板', fit: 'repeat', rect: [0, 0, 8, 8]}}};
const good = {'*': {stand: 'stand'}, 木箱: {stand: 'solid', shapes: [box]}, 地毯: {stand: 'lie'}};
assert.deepEqual(checkSolid(good, names, all), []);
const bad = (value, pattern) => assert.match(checkSolid(value, names, all).join('\n'), pattern);
assert.deepEqual(checkSolid({木箱: {stand: 'solid', shapes: [{type: 'box', name: '底座', faces: {front: {color: '#a06030'}}}, {type: 'slab', w: 20, h: 30, d: 4, lie: true, faces: {front: '板'}}, {type: 'lathe', w: 20, h: 30, faces: {side: '板'}}, {type: 'carve', round: 0.7, hollow: 0.5, both: false, faces: {top: '板', side: '板'}}]}}, names, all), []);
bad([], /holds/);
bad({木箱: {shapes: [{type: 'box', faces: {front: {color: 'red'}}}]}}, /#rrggbb/);
bad({没有: {stand: 'lie'}}, /no such costume/);
bad({木箱: {stand: 'solid'}}, /needs shapes/);
bad({木箱: {stand: 'fly'}}, /use auto, stand/);
bad({木箱: {shapes: [{type: 'ball'}]}}, /not one of/);
bad({木箱: {shapes: [{...box, r: 3}]}}, /unknown field for box/);
bad({木箱: {shapes: [{...box, faces: {front: '丢了'}}]}}, /no costume named/);
bad({木箱: {shapes: [{type: 'quad', points: [[0, 0, 0]], faces: {front: '板'}}]}}, /four/);
const cubes = {type: 'voxel', name: '井', w: 2, d: 1, h: 2, size: 1, palette: ['#a06030', '#3a6ea0'], cells: '2A.B'};
assert.deepEqual(checkSolid({木箱: {stand: 'solid', shapes: [cubes]}}, names, all), []);
bad({木箱: {shapes: [{...cubes, cells: '3A'}]}}, /cells/);
bad({木箱: {shapes: [{...cubes, palette: ['brown', '#ffffff']}]}}, /#rrggbb/);
const stored = new Map([[null, {stand: 'stand', v: 1}], ['木箱', {stand: 'solid', shapes: [box], v: 1}]]);
assert.deepEqual(solidValue(name => stored.get(name) ?? {}, names), {'*': {stand: 'stand'}, 木箱: {stand: 'solid', shapes: [box]}});
assert.equal(solidRow(good, null).stand, 'stand');
console.log('立体.json 测试通过');
