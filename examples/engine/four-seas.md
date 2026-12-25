# Four Seas · 四幅海

The same seaside in four styles: impasto, watercolor, manga and pixel art. Everything was painted with the bitmap
editor's own brushes, filters and layers.

![Four Seas](four-seas.png)

## Play

- `1` – `4` pick a style, `Space` goes to the next one
- `←` `→` sail the boat

## Look inside

Open the backdrops of the Stage or the costumes of the boat in the costume editor. The layers are all there:

| Backdrop | Try |
|:--|:--|
| 1 厚涂 | Hide the adjustment layer 调色, or change the shadow under the lighthouse |
| 2 水彩 | Turn off Multiply on the washes to see each layer of paint |
| 3 漫画 | The two halftone layers are gradients and strokes run through the Halftone filter |
| 4 像素 | A 160 × 120 canvas with the Endesga 32 palette. Lock the palette, then edit one color |

## Rebuild

The block source is in [`../four-seas/source`](../four-seas/source). To repaint the art, start the editor and run
`python ../four-seas/paint.py`, then:

```sh
node packages/cli/bin/gandi.mjs build examples/four-seas/source --output examples/engine/four-seas.sb3 --force
```
