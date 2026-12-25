# Pixel Camp · 像素营地

A cat by a campfire. All of the pixel art is drawn by code: three small scripts make 41 layered costumes and five
animation clips with `gandi pixel draw`. The sign is one hand-written SVG file.

![Pixel Camp](pixel-camp.png)

## Play

- `←` `→` run
- `Space` jump
- `↓` roll

## Look inside

Open a costume of 猫 in the costume editor, then:

| Try | Where |
|:--|:--|
| Play one clip | Pick 站, 跑, 跳 or 打滚 above the frames, then press Play |
| See the frames before and after | Turn on Onion skin. Its settings show up to five frames each way, in two colors |
| Hold a frame longer | Pick a clip and change the beats of the current frame |
| Edit one layer | Every frame keeps its layers: head, scarf, body, tail, far legs |

## Change the art

| Script | What it draws |
|:--|:--|
| [`cat.pixel.mjs`](../pixel-camp/主场景/猫/造型/cat.pixel.mjs) | One `cat()` function posed four ways |
| [`fire.pixel.mjs`](../pixel-camp/主场景/篝火/造型/fire.pixel.mjs) | Flames from rising noise, seamless after 12 frames |
| [`camp.pixel.mjs`](../pixel-camp/主场景/stage/造型/camp.pixel.mjs) | The night sky, hills, pines and grass |

Change a color in a palette or a number in a pose, then run:

```sh
node packages/cli/bin/gandi.mjs pixel draw examples/pixel-camp/主场景/猫/造型/cat.pixel.mjs --preview cat.png
node packages/cli/bin/gandi.mjs build examples/pixel-camp --output examples/engine/pixel-camp.sb3 --force
```

`gandi guide pixel` lists everything a script can draw.
