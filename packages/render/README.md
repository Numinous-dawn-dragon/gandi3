# Gandi 3 渲染引擎

自研的渲染引擎，负责舞台的渲染、碰撞查询和光照。优先使用 WebGPU，设备不支持时改用 WebGL 2。

## 结构

依赖只能从上往下，内核不认识造型和图层，也不碰图形接口。

| 目录 | 内容 |
|:--|:--|
| `src/stage/` | 给 VM 和编辑器用的接口：角色、造型、图层、瓦片地图、光照、多画面 |
| `src/core/` | 内核：角色表、绘制次序、图集、镜头、剔除、碰撞查询、灯光数据、着色器翻译 |
| `src/backend/webgpu/`、`src/backend/webgl2/` | 两套后端，画面要一致 |

- 一个角色是 `core/Table.js` 里的一行，显卡直接读这张表。造型放进共用图集，同一图层的角色一次画完。
- 碰撞、点选和碰到颜色在 CPU 上计算，不从显卡读画面。
- 画笔层是一本账：`core/Ink.js` 按先后记下每一笔，显卡每帧只补画新添的（`stage/skins/PenSkin.js` 管画在哪几张图上），
  「碰到颜色」由 `core/Paper.js` 照着同一本账在 CPU 上算。换清晰度、挪镜头、显卡断开都是照账重画。
- 作者写的 GLSL 由 `core/glsl.js` 翻成 WGSL。
- 镜头倾斜时走另一条路：`core/Staging.js` 排好这一帧，两个后端的 `Diorama.js` 带深度绘制，着色器只有 `backend/space.glsl.js` 一份。
- 改了一套后端的着色器，要同步改另一套。WebGL 2 的 `paint()` 里不要用 `discard`。

## 兼容

- `src/stage/legacy/` 把社区扩展直接读写的旧内部名字翻译成新结构。新代码不要用里面的东西。
  `gl.js` 是给扩展用的 gl 替身，`program.js` 把扩展自带的整段片元程序改写成引擎的效果，`quake.js` 和 `spriteEffects.js`
  对应「雷神」和「角色特效」。
- 地址后面加 `?backend=webgpu` 或 `?backend=webgl2` 可以指定后端。

## 测试

单测在 `test/unit/`，在 `packages/vm` 里运行：

```sh
npx tap --no-coverage ../render/test/unit/*.js
```

## 许可证

MIT，见 `LICENSE`。特效和说话气泡的样子与 Scratch 保持一致，代码是自己写的。SVG 造型的规整用 npm 包 `scratch-svg-renderer`（BSD-3-Clause）。

不要从 scratch-render 复制代码进来：它的上游已改为 AGPL-3.0。
