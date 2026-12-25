/** gandi guide pixel, gandi guide svg. */
export const pixelGuide = `Draw pixel art and animations with code. A script draws; the CLI writes layered PNG costumes and the animation clips.
  1. Write  <scene>/<sprite>/造型/hero.pixel.mjs   (it stays in your folder; push and build send only the PNGs it makes)
  2. gandi pixel draw .../hero.pixel.mjs --preview hero.png     look at the picture: one row per clip, checkerboard = transparent
     --preview walk.gif --only walk   plays one clip.   --text   prints a character picture when you cannot open images
     Elsewhere than in 造型/: --preview alone shows without writing costumes; --output DIR writes them there.
  3. Fix, repeat. Then gandi push / gandi build. Costumes are redrawn only by step 2: push says when a script changed since.
In the editor the PNGs open as pixel art with your layers, palette and grid. Once a person has edited one, draw refuses to replace it
without --force; build on their version with art.open.

export default art => {
    art.setup({
        width: 24, height: 24, scale: 2,        // scale = stage units per pixel (0.5, 1, 1.5, 2 ...)
        centre: [12, 23],                       // rotation centre in pixels; default bottom middle
        palette: {k: '#1d1428', r: '#8c1f3f', R: '#d8394f', p: '#ff8a6b', s: '#c98a5e', S: '#f2c79a'},   // or 'pico8' 'sweetie16' 'endesga32' 'gameboy'
        ramps: ['krRp', 'ksS']                  // dark to light: what shade, outline and step walk along
    });
    art.clip('run', {frames: 6, fps: 12}, (f, i) => {      // costumes run1..run6 and the clip "run"
        const lift = Math.abs(f.wave(2));                  // f.t = 0..1 over the loop, f.wave(amount, phase) = sine, seamless
        const legs = f.layer('legs');                      // first layer = bottom
        legs.limb(12, 16, 12 + f.wave(5), 22, 3, 2, 's').limb(12, 16, 12 + f.wave(5, 0.5), 22, 3, 2, 'k');
        const body = f.layer('body');
        body.oval(8, 9 - lift, 8, 9, 'R').shade().outline('k');
    });
    art.picture('stand', f => { ... });                    // one costume
};

Frame f: layer(name, {opacity, blend, clip, visible}) f.t f.index f.count f.wave(amount, phase) f.hold(n) (n times as long).
  Every layer method also works on f itself (its last layer). clip: true draws only where the layer below has pixels.
  blend: normal multiply screen overlay darken lighten add dodge burn hard difference subtract
Layer methods chain. Whole pixels, no anti-aliasing, y down, fractions rounded. Colour = palette key, '#rrggbb[aa]', null erases.
  shapes     rect(x,y,w,h, fill, line)  oval(x,y,w,h, fill, line)  circle(cx,cy,r, fill, line)  polygon([[x,y]..], fill, line)
             limb(x0,y0,x1,y1, w0,w1, fill, line) tapered capsule: arms, legs, tails, trunks.  line = outline just inside the edge
  lines      line(x0,y0,x1,y1, colour, width)  path([[x,y]..], colour, {width, close, smooth: true for curves})  text(x,y,'HP 10',colour) 3x5
  pixels     set(x,y,c) get(x,y) has(x,y) erase(x,y,w,h) each((x,y,c) => colour|null|undefined)  fill(x,y,c) bucket  replace({R: 'b'})
             rows(x, y, \`..kk..
                        .kSSk.\`, {flip, legend}) character art; "." and space leave the pixel alone
  shading    shade({from: [-1,-1], depth: 1, light: 1, dark: 1}) lights the edges along the ramps   outline('k'|'auto', {inside, corners})
             gradient('krRp', {from, to, radial, dither})   texture('krR', {size, seed, octaves, dither})   speckle(c, amount, seed)
  limits     inside(l => l.rect(...)) only on what is already drawn   behind(l => ...) only on empty pixels   within(x,y,w,h, l => ...)
             inside(draw, otherLayer) uses another layer's pixels as the limit
  transform  move(dx,dy) flip('x') mirror('x') copies left to right  bend(y => dx, x => dy) sway, cloth  stretch(sx, sy, about) squash
             rotate(degrees, about) clean edges   draw(stampOrLayer, x, y, {flip})   bounds()
art: setup clip(name, {frames, fps, loop: loop|pingpong|once|hold}, draw) picture(name, [options], draw)
  tiles(name, {size: 16, columns: 8, count: 12, wrap}, (tile, i) => ...) a sheet for gandi guide tilemap: never cropped, wrap makes every
  shape and texture continue on the opposite edge, so the tile repeats without a seam.   stamp(w, h, l => ...) a drawing to reuse
  step(colour, n) shades(base, count) mix(a, b, t) noise(x, y, {size, seed, octaves, wrap}) random(seed)
  open('hero.png') an existing costume as a stamp; open(...).layers.hat one of its layers
  crop: false in options keeps empty borders (default: cut, the stage tests edges on the whole picture; the rotation centre stays right).

How to get good results
  - Silhouette first: it must read as one flat colour. Then 3 or 4 tones per material on one ramp, light from one side only.
  - Reuse functions: a hero(f, pose) function called by idle, run and jump keeps every frame the same character.
  - Few pixels move per frame. Drive positions with f.wave so the last frame meets the first; offset phases (arm 0, leg 0.5, hair 0.15).
  - Weight: body lowest when a foot lands; squash with stretch before a jump; hold the extremes with f.hold(2).
  - Look at the preview after every change. Check at real size too: --zoom 1.
Play a clip in scripts: gandiAnimation.play("run", "carry"); a clip that is already playing keeps going, so call it every frame.
Needs the gandiAnimation extension (gandi install gandiAnimation, or "extensions" in gandi.json).
Small fixes without a script: pull gives pixel art as .pixels.txt, one block of rows per layer (--- layer "hat"; opacity 0.5; clip).
gandi pixel info FILE.png lists size, layers and colours.`;

export const svgGuide = `Write a whole SVG file and it is a costume: <scene>/<sprite>/造型/ship.svg, then gandi push or gandi build. It stays editable in the vector editor.
  gandi svg check ship.svg [more.svg ...] [--preview look.png] [--zoom 4]   offline: errors with line numbers, size, centre, layers; draws it
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" width="120" height="80"
     data-rotation-center-x="60" data-rotation-center-y="80">
  <defs><linearGradient id="hull" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd27a"/><stop offset="1" stop-color="#c9682c"/></linearGradient></defs>
  <g id="sail"><path d="M60 6 L98 48 H60Z" fill="#fff4dc" stroke="#3a2230" stroke-width="3" stroke-linejoin="round"/></g>
  <g id="body"><path d="M12 52 H108 Q100 76 78 76 H40 Q20 76 12 52Z" fill="url(#hull)" stroke="#3a2230" stroke-width="3"/></g>
</svg>
- 1 unit = 1 stage unit: draw at the size it has in the game (viewBox = width/height). A character is about 40 to 90 high.
- Rotation centre: data-rotation-center-x/y in viewBox units; default the middle. Feet for walkers, hinge for doors, middle for props.
- Leave no empty border: touching and edge tests start from the picture. Leave room for strokes (half their width).
- Name groups with id: they are the layer names a person sees in the editor. One <g> per part that moves or gets recoloured.
- Several poses = several files with the same ids and the same part structure (walk1.svg, walk2.svg): the animation clip and the editor's
  tweening match parts by them. Keep the rotation centre on the same body point.
- Works everywhere: path rect circle ellipse line poly* text image(data:) use symbol, linear and radial gradients, opacity, transform, <style>,
  stroke caps, joins and dashes, mix-blend-mode. mask, filter, pattern and marker show on the stage but are lost if a person edits the costume.
- Refused: scripts, event attributes, foreignObject, external links and fonts, <animate>. 2 MiB at most.
- Shape language beats detail: 2 or 3 flat tones per part, one light direction, one stroke colour and width for a whole set.
- Generate repeated art with a small script that writes .svg files. For UI with states use .ui.json (gandi guide ui); for pixel art gandi guide pixel.`;
