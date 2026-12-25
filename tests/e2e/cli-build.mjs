// Exercise the public CLI in a fresh directory. No running editor, pairing, or access to the user's project.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {testTemp} from './temp.mjs';

const temp = testTemp();
process.once('exit', temp.cleanup);
const out = process.env.GANDI_E2E_OUT || temp.work;
fs.mkdirSync(out, {recursive: true});
const base = fs.mkdtempSync(path.join(out, 'gandi-cli-build-'));
const dir = path.join(base, '源文件');
const cli = fileURLToPath(new URL('../../packages/cli/bin/gandi.mjs', import.meta.url));
const command = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], {encoding: 'utf8',
    timeout: 240000, env: {...temp.env, GANDI_CLI_HOME: path.join(base, 'empty-home')}}));
const source = (name, contents) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, contents);
};

command('init', dir);
source('gandi.json', JSON.stringify({settings: {framerate: 60, stageWidth: 640, stageHeight: 360},
    extensions: ['gandiShader', 'gandiUI', 'gandiPhysics', 'gandiLighting', 'gandiParticles']}));
const hud = '主场景/Hero/造型/Panel.ui.json';
source(hud, JSON.stringify({width: 640, height: 360, children: [
    {type: 'button', name: 'Launch', x: 25, y: 20, width: 100, height: 32, text: 'GO', fill: '#12165a'}
]}));
assert.equal(command('ui', 'check', path.join(dir, hud)).ok, true);
source('代码/Glow.glsl', 'uniform float p_power;\nvec4 shade(Surface s) {return vec4(p_power,0.,0.,1.);}');
source('主场景/Hero/main.js', `const power=sprite.variable("Power",0);
when.flagclicked(()=>{
    gandiUI.mountCostume("Panel","hud");
    gandiShader.attach("_myself_","Glow.glsl","Glow");
    gandiShader.bindParameter("Glow","power","auto",power);
    while(true){if(sensing.keypressed("v")){power=1;}}
});`);
const file = path.join(base, 'output.sb3');
const shot = path.join(base, 'output.png');
const film = path.join(base, 'record');
const run = (...args) => command('build', dir, '--output', file, '--force', '--preview', shot, ...args, '--json', JSON.stringify({
    frames: 15, inputs: [{frame: 6, key: 'v', down: true}], read: {sprites: ['Hero'], engine: true}
}));
const result = run('--record', film, '--from', '2', '--every', '3');
const manifest = JSON.parse(fs.readFileSync(path.join(film, 'manifest.json')));
assert.deepEqual(manifest.frames.map(f => f.frame), [2, 5, 8, 11, 14]);
assert.equal(manifest.frames[2].inputs[0].key, 'v');
assert.equal(manifest.frames[1].state.sprites.Hero.engine.gandiShader.effects[0].values.power, 0);
assert.equal(manifest.frames[2].state.sprites.Hero.engine.gandiShader.effects[0].values.power, 1);
assert.ok(fs.existsSync(result.simulation.recording.index));
assert.equal(fs.readFileSync(path.join(film, manifest.frames[0].file)).readUInt32BE(16), 640);
assert.equal(command('refs', dir, 'Glow.glsl').impact.includes('主场景/Hero/main.js'), true);
assert.equal(result.settings.width, 640);
assert.equal(result.missingAssets, 0);
assert.equal(result.simulation.compileErrors, 0);
assert.deepEqual(result.simulation.runtimeErrors, []);
const effect = result.simulation.state.sprites.Hero.engine.gandiShader.effects[0];
assert.equal(effect.name, 'Glow');
assert.deepEqual(effect.bindings, ['power']);
assert.equal(effect.values.power, 1);
assert.equal(fs.readFileSync(shot).readUInt32BE(16), 640);
assert.ok(!fs.existsSync(path.join(dir, '.gandi')));
// First-frame read + timed control, projected artwork and a live uniform must agree on each sampled frame.
source('主场景/stage/场景设置/物理世界.json', JSON.stringify({gravityY: -600, clock: 'frame', interpolate: false, boundary: 'none'}));
source('主场景/Body/sprite.json', JSON.stringify({name: 'Body', x: 0, y: 0, visible: false}));
source('主场景/Body/造型/Box.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12"/></svg>');
source('主场景/Body/装配/@角色/物理.json', JSON.stringify({on: true, type: 'dynamic', whenHidden: 'keep'}));
source('主场景/Body/装配/@角色/碰撞体.json', JSON.stringify([{on: true, source: 'box', width: 12, height: 12}]));
source('主场景/Hero/main.js', `when.flagclicked(()=>{
    motion.follow("Body",5,0,"position","detach");
    gandiPhysics.driveVelocity("straight",300,0,0.1,"Body");
    gandiShader.attach("_myself_","Glow.glsl","Glow");
    gandiShader.bindParameter("Glow","power","auto",gandiPhysics.myValue("x","Body"));
});`);
const replay = path.join(base, 'physics');
const motion = command('build', dir, '--output', file, '--force', '--record', replay, '--frames', '12', '--strict-exit');
assert.deepEqual(motion.simulation.extensionWarnings ?? [], []);
const steps = JSON.parse(fs.readFileSync(path.join(replay, 'manifest.json'))).frames;
assert.ok(steps[0].state.sprites.Body.engine.gandiPhysics.body.driveRemaining > 0);
assert.ok(steps.at(-1).state.sprites.Body.y < 0);
for (const {state: {sprites: {Hero, Body}}} of steps) {
    assert.ok(Math.abs(Hero.x - Body.x - 5) < 0.01);
    assert.ok(Math.abs(Hero.engine.gandiShader.effects[0].values.power - Body.x) < 0.01);
}
source('代码/Glow.glsl', 'vec4 shade(Surface s) {return vec4(unknownValue);}');
const broken = run();
assert.ok(broken.simulation.extensionWarnings.some(e => e.kind === 'shader' && e.sprite === 'Hero'));
console.log('CLI build, live uniforms, preview and bad shader diagnostics OK', process.env.GANDI_E2E_OUT ? base : '');
