# Copyright and third-party notices

Gandi 3 as a whole is released under the [MIT License](LICENSE), © 2026 kukemc and the Gandi 3 contributors.

Several directories are derived from other open-source projects and **remain under their original licenses**.
If you copy or redistribute code from those directories, follow the license that applies to them, listed below.
Files keep that license even if they are later moved to another directory.

## Directories under other licenses

| Directory | Derived from | License |
|:--|:--|:--|
| [`packages/vm`](packages/vm) | [scratch-vm](https://github.com/scratchfoundation/scratch-vm) © Massachusetts Institute of Technology, via [TurboWarp](https://github.com/TurboWarp/scratch-vm) and [Gandi-IDE](https://github.com/Gandi-IDE/scratch-vm) | [MPL-2.0](packages/vm/LICENSE) |
| [`packages/vm/src/third-party/scratch-parser`](packages/vm/src/third-party/scratch-parser) | [scratch-parser](https://github.com/scratchfoundation/scratch-parser) © Massachusetts Institute of Technology | [BSD-3-Clause](packages/vm/src/third-party/scratch-parser/LICENSE) |
| [`packages/blocks`](packages/blocks) | [scratch-blocks](https://github.com/scratchfoundation/scratch-blocks) / [Blockly](https://github.com/google/blockly) © Google LLC and Massachusetts Institute of Technology | [Apache-2.0](packages/blocks/LICENSE) |

MPL-2.0 is a file-level copyleft. Changes to files in `packages/vm` must stay under MPL-2.0, while the rest of the
project, which only uses the runtime, can stay under MIT.

## The rendering engine

[`packages/render`](packages/render) is an in-house engine written for Gandi 3 and released under the MIT License. It
reproduces the look of Scratch's effects and speech bubbles for compatibility, and uses the npm package
[scratch-svg-renderer](https://github.com/scratchfoundation/scratch-svg-renderer) (BSD-3-Clause, © Massachusetts
Institute of Technology) to normalize SVG costumes.

Until December 2026 this directory held a fork of
[scratch-render](https://github.com/scratchfoundation/scratch-render) © Massachusetts Institute of Technology, via
[Gandi-IDE](https://github.com/Gandi-IDE/scratch-render). Those revisions remain in the Git history under BSD-3-Clause.

The upstream repositories for scratch-render and scratch-paint have since been relicensed to AGPL-3.0. **Don't copy
code from them into this project**, or the affected files would become AGPL.

## Ported code

| Code | Where | License |
|:--|:--|:--|
| HSJ reader, ported from [HSJ Converter](https://github.com/Yi-Fan-miau/change-.hsj-to-.psd-or-.ora-tools) © 2026 Yi-Fan-miau | `packages/editor/src/bitmap/io/formats/hsj.ts` | [Apache-2.0](packages/editor/LICENSES/hsj-converter.txt) |
| SAI and SAI2 readers, based on [libsai](https://github.com/Wunkolo/libsai) © 2017-2023 Wunkolo, [sumi](https://github.com/congyuemao/sumi) © 2026 Congyue Mao, [GrazySAI](https://github.com/grazyping/GrazySAI) © 2026 grazyping and [sai2-parser](https://github.com/mishiki/sai2-parser) © 2026 mishiki | `packages/editor/src/bitmap/io/formats/sai1.ts`, `sai2.ts`, `saiLine.ts` | [MIT](packages/editor/LICENSES/sai.txt) |
| Procreate reader, based on the format notes in [procreate-format](https://github.com/topsd/procreate-format) | `packages/editor/src/bitmap/io/formats/procreate.ts` | Notes under CC BY 4.0 |

## Bundled assets

| Asset | Where | License |
|:--|:--|:--|
| Costume editor fonts: Open Sans, Lato, Montserrat, Poppins, Playfair Display, JetBrains Mono, Press Start 2P, Silkscreen, Noto Sans SC | `packages/editor/src/paint2/fonts` | SIL Open Font License 1.1 ([details](packages/editor/src/paint2/fonts/LICENSE.txt)) |
| File icons, a subset of Material Icon Theme | `packages/editor/src/files/icons` | MIT ([details](packages/editor/LICENSES/material-icon-theme.txt)) |
| Lossless percussion SoundFont, extracted from MuseScore General | `packages/editor/public/soundfonts/percussion-hq.sf2` | MIT |
| Scratch stage fonts | npm package `scratch-render-fonts` | OFL 1.1 and others, as listed in that package |

The costume editor's subject and object recognition loads the following files at runtime. They are not part of this
repository; `packages/editor/scripts/fetch-models.mjs` downloads them for self-hosting.

| File | Source | License |
|:--|:--|:--|
| Subject model | [birefnet-lite-512](https://huggingface.co/studioludens/birefnet-lite-512) © 2026 Studio Ludens V.O.F., converted from [BiRefNet](https://github.com/ZhengPeng7/BiRefNet) © 2024 ZhengPeng | MIT |
| Object model | [slimsam-77-uniform](https://huggingface.co/Xenova/slimsam-77-uniform), converted from [SlimSAM](https://github.com/czg1225/SlimSAM) | Apache-2.0 |
| Runtime | [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) © Microsoft Corporation | MIT |

SoundFonts that the editor offers for download (FluidR3 Mono GM, MuseScore General, TimGM6mb) are fetched from
public CDNs at runtime and are not part of this repository.

## Trademarks

"Scratch", the Scratch logo and the Scratch Cat are trademarks of the Scratch Foundation / MIT
(see [`packages/vm/TRADEMARK`](packages/vm/TRADEMARK)). Gandi 3 is not affiliated with or endorsed by the Scratch
Foundation.

The MIT License applies to the source code only and **does not grant any trademark or branding rights**. The **"Gandi"**
name, the Gandi logo, and related visual brand assets are the copyright and trademark property of
**[CCW (共创世界)](https://www.ccw.site)** and **[Cocrea](https://www.cocrea.world)**. Gandi 3 is an independent
open-source project supported and sponsored by CCW / Cocrea; derivatives and third-party commercial distributions may
not use the Gandi name or logo, or imply official endorsement, without prior written permission.

Characters and art used in the example projects under `examples/` were made for this project.
