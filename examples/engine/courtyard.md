# Courtyard · 小院

A small yard seen through a tilted camera. The well, cottage, mushroom house, boat, lamps, crates and barrels are 3D
costumes: simple shapes pulled up, hollowed out and covered with ordinary costumes as textures. The trees, bushes and
flowers are ordinary flat costumes, for comparison.

![Courtyard](courtyard.png)

## Play

| Key | What it does |
|:--|:--|
| Arrow keys or WASD | Walk |
| `Space` | Switch between day and night |
| `Q` `E` | Turn the camera to see the sides and backs |
| `1` | Switch between the flat and the tilted view |

## Look inside

Open the costumes of 院子 in the costume editor. 3D costumes carry a small cube in the corner of their thumbnail.

| Costume | What to look at |
|:--|:--|
| 水井 | A cylinder hollowed out from the top, one post with a mirrored copy, tiles with relief |
| 石屋 | One picture of a wall on a box, and a glow map that lights the windows only in the dark |
| 小船 | An outline drawn point by point, then hollowed out |
| 蘑菇屋 | Vector costumes on a cylinder and on a sphere that is cut flat |
| 路灯 | Four small shapes with a light attached in the rig editor |

Try editing 正墙: the cottage changes with it.

## Change the source

Each 3D costume is a short text file, such as
[`水井.solid.json`](../courtyard/主场景/院子/造型/水井.solid.json). `gandi guide solid` explains the format.

```sh
node packages/cli/bin/gandi.mjs build examples/courtyard --output examples/engine/courtyard.sb3 --force
```
