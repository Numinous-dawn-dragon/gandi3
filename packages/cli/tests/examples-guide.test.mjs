import test from 'node:test';
import assert from 'node:assert/strict';
import {guides} from '../lib/guides.mjs';
import {commandHelp} from '../lib/project-guides.mjs';
import {validateToolArgs} from '../lib/tool-contract.mjs';

test('motion layers guide uses real menu keys, multi-axis targets and velocity reporters', () => {
    const guide = guides['ui-motion'];
    assert.deepEqual(validateToolArgs('get_guide', {topic: 'ui-motion'}), {topic: 'ui-motion'});
    for (const op of ['animate', 'overlay', 'impulse', 'controlLayer', 'layerValue']) {
        assert.ok(guide.includes('gandiUI.' + op + '('), op);
    }
    for (const key of ['localVelocityX', 'localVelocityY', 'spring', 'inertia', 'glide', 'stop', 'resume', 'return', 'release']) {
        assert.ok(guide.includes('"' + key + '"'), key);
    }
    assert.match(guide, /\{dy: gandiUI\.event\("localVelocityY"\)\}/);
});

test('shader guide distinguishes tile tags, cell coordinates and Dolly Pro groups', () => {
    const guide = guides.shaders;
    assert.deepEqual(validateToolArgs('get_guide', {topic: 'shaders'}), {topic: 'shaders'});
    for (const token of ['attachTile', 'attachCell', '_tile_', '_tag_', '_dollyTag_', '_dollyID_', 'targetId',
        's.worldXY', 's.mapXY', 's.seed', 's.corner', 's.cell', 's.tile', 's.frame', 'vec2 deform(Surface s)']) {
        assert.ok(guide.includes(token), token);
    }
    assert.match(guide, /gandiParticles\.play\(gandiPhysics\.hitValue\("targetId"\)/);
    for (const token of ['gandiShader.bindParameter(', 'gandiShader.vector(', 'gandiShader.isBound(',
        'Material material(Surface s, Material m)', 'gandiShader.setShared(', '"roughness", "shared", ""',
        'vec4 overlay(Surface s)', 's.color.a * s.occlusion', 'sampleOcclusion(s.uv', '"veil.glsl", "reveal"',
        'gandiShader.actorValue("tag:wall", "objectID")', 'gandiTilemap.layerValue("Canopy", "objectID")',
        's.frontID', 's.frontLayer', 'sampleObject(s.uv)', 'sampleLayer(s.uv)', 'overlapObjectID', 'contactObjectID',
        'gandiScene.getParam("rain")', 'gandiLighting.isLightOn("Lamp")', 'gandiUI.exists("panel")',
        'gandiAnimation.combatValue("remaining")', 'gandiTilemap.tileAt("Terrain", 3, 4)',
        'sampler2D p_noise', 'texture(p_noise, s.uv)', 'costume:Noise', 'sprite:Cloud/Noise', 'library:ITEM_ID']) {
        assert.ok(guide.includes(token), token);
    }
});

test('physics guide distinguishes the optional actor input and the explicit radius selector', () => {
    const guide = guides.physics;
    assert.match(guide, /AS1/);
    assert.match(guide, /gandiPhysics\.setVel\(120, 0\)/);
    assert.match(guide, /gandiPhysics\.myValue\("vx", 0\)/);
    assert.match(guide, /gandiPhysics\.push\(0, 250, gandiPhysics\.inRadius\("tag:enemy", 20, 40, 150\)\)/);
    assert.match(guide, /gandiPhysics\.blast\("_all_", 0, 0, 120, 300\)/);
    assert.match(guide, /name:tag:enemy/);
    assert.doesNotMatch(guide, /take no object argument/);
});

test('examples guide is registered everywhere a topic is listed', () => {
    const guide = guides.examples;
    assert.ok(guide);
    assert.match(guides.start, /guide examples/);
    assert.match(guides.project, /guide examples/);
    assert.match(commandHelp.guide, /examples/);
    assert.deepEqual(validateToolArgs('get_guide', {topic: 'examples'}), {topic: 'examples'});
});

test('examples guide has the index, four examples, the check routine and the error code table', () => {
    const guide = guides.examples;
    for (const needle of [/1\. Index/, /2\. Complete examples/, /3\. After writing/, /4\. Error codes/,
        /Example 1, shoot-em-up/, /Example 2, backpack/, /Example 3, a multi-scene game/, /Example 4, sets and callbacks/,
        /E_UNKNOWN_VAR/, /E_AMBIGUOUS_VAR/, /E_SLOT_TYPE/, /E_DEGRADED_WRITE/, /E_MDT_MISSING/, /E_MDT_RECEIVER/, /E_UNKNOWN_SCENE/,
        /E_PARAM_SHADOWED/, /W_GANDI_ONLY/, /gandi arrange/, /test-check/]) assert.match(guide, needle);
    assert.doesNotMatch(guide, /\$\{|`|undefined|\[object Object\]/);
});
