# 浏览器验收

单元测试测不到的东西（积木区真的画出来了、拖动、舞台像素、跨面板交互）在这里用真浏览器验。
每个脚本连一台正在跑的编辑器开发服务器，自己开一个浏览器，跑完打印 `ok` / `FAIL`，有失败时退出码非 0。

```sh
pnpm install
pnpm dev                        # 另开一个终端，编辑器在 http://127.0.0.1:5173/
node tests/e2e/smoke.mjs        # 起得来、装得上作品、能跑、能存
node tests/e2e/temp-check.mjs   # 独立验证浏览器临时目录回收，不需要启动编辑器
node tests/e2e/scene-view.mjs   # 场景画面（画中画）
node tests/e2e/shader.mjs       # WebGL 片元、局部取样、叠加、错误与还原
node tests/e2e/shader-fx.mjs    # 先构建 FX，验证表面受光、双点轨迹及材质联动
node tests/e2e/shader-tiles.mjs # 瓦片着色、顶点变形、动画翻转与多莉对象
node tests/e2e/shader-live.mjs  # 按效果选参数、变量和表达式跟随、向量编辑与重开
node tests/e2e/shader-authoring.mjs # 新建材质、源码与面板互改、撤销、共享值与局部覆盖
node tests/e2e/shader-completion.mjs # 新建空白 GLSL、入口片段与字段补全、参数预览与保存
node tests/e2e/shader-occlusion.mjs # 角色遮挡采样与叠加绘制
node tests/e2e/shader-contacts.mjs # 标签克隆的精灵重叠、物理接触与着色器实时联动
node tests/e2e/shader-textures.mjs # 纹理来源、实机采样、替换与释放
node tests/e2e/ui-motion-panel.mjs # 在造型里做按钮，逐项调动效并打断预览
node tests/e2e/lantern-isle.mjs # 灯屿来信，测试真实鼠标操作和 CLI 文件读取
node tests/e2e/world-combat.mjs # 斜俯视高度、战斗、声音、场景时间、着色器、镜头和地图破坏
node tests/e2e/fx-targets.mjs   # 先构建 FX，用多莉 Pro 数据结构验证物理事件跨扩展控制光和粒子
node tests/e2e/fx-actors.mjs    # 先构建 FX，验证可选作用对象、范围快照、代码导入和重开
node tests/e2e/block-variants.mjs  # 先构建 FX，验证下拉变形、可选参数、复制撤销与保存重开
node tests/e2e/parameter-rows.mjs  # 先构建 FX，验证积木栏短名称与菜单、拖出后的布局、折叠、删行撤销、保存重开与两种执行模式
node tests/e2e/dropdown.mjs     # 先构建积木库和 FX，验证粒子位置下拉的显示、输入、撤销、重开与鼠标拖放
node tests/e2e/willow-creek.mjs # 晴溪手记，默认使用编译模式
```

| 环境变量 | 作用 |
|:--|:--|
| `GANDI_URL` | 编辑器地址，默认 `http://127.0.0.1:5173/` |
| `CHROME` | 浏览器可执行文件。不给就找本机的 Chrome / Edge / Chromium |
| `GANDI_E2E_OUT` | 截图和结果放哪，默认 `tests/e2e/out/`（不进 git） |
| `GANDI_E2E_TMP` | 测试浏览器资料与临时文件的位置，默认是仓库所在目录下的 `_tmp/gandi-e2e/`，与仓库平级的目录是 `_tmp`。协作探针还可用 `PROBE_TMP` 覆盖 |
| `HEADFUL=1` | 有界面地跑。毛玻璃、过渡、性能这类无头模式下不准的东西要这样看 |
| `COMPILED=0` | 用解释模式运行晴溪手记，建议与默认编译模式各跑一次，分开设置截图目录 |
| `CLEAR=1` | 先清浏览器缓存。改了 `packages/vm` / `packages/render` 后开发服务器会重新预打包，不清的话浏览器跑的还是旧文件 |

每次启动浏览器都会分配独立目录。浏览器退出或初始化失败时会回收，强制结束测试后，下一次在同一路径运行测试会检查遗留目录。只处理带有归属标记且测试进程和浏览器都已退出的目录。测试不改变系统临时目录，不清理旧版写入系统临时目录的资料。新测试请使用 `lib.mjs` 的 `launch` 或 `launchBrowser`，在 `finally` 里等待 `browser.close()`。

`cli-build.mjs` 默认同时清理临时构建结果。指定 `GANDI_E2E_OUT` 可以保留作品、截图和录制文件，浏览器缓存仍单独回收。

## 现有的

| 脚本 | 验什么 | 夹具 |
|:--|:--|:--|
| `smoke.mjs` | 编辑器启动、积木库、舞台、装入光照示例作品、绿旗、存成 sb3 再装回、没有未捕获错误 | `examples/engine/lighting-demo-indoor.sb3` |
| `scene-view.mjs` | 场景画面：显示、镜头、按造型裁切、两种输入模式、停止后还原 | `fixtures/two-scenes.sb3`（`fixtures/make-two-scenes.cjs` 生成） |
| `shader-tiles.mjs` | 同层按瓦片、标签、单格叠加，跨格大瓦片、动画帧、翻转、风吹、坐标、多莉 ID 与动态分组 | 运行时创建两套图块和一个克隆，读取 WebGL 像素 |
| `shader-live.mjs` | 同名效果的上下文菜单、向量编辑、纹理候选、变量与表达式逐帧跟随 | 本机导入 GLSL 和积木脚本，保存重开后分别解释及编译运行 |
| `shader-authoring.mjs` | 新建材质、初值编辑、源码互通、撤销重做、参数菜单与共享值 | 通过角色栏创建真实 GLSL 文件，保存重开并检查局部覆盖与恢复跟随 |
| `shader-completion.mjs` | GLSL 代码提示、入口插入、字段与函数补全、参数预览 | 通过键盘在 Monaco 编写 overlay 并检查保存内容和参数候选 |
| `shader-occlusion.mjs` | 逐像素前景透明度与对象、切行与多层地图、相机与光照、合批和索引回收 | 使用实际 WebGL 像素验证 |
| `shader-contacts.mjs` | 标签克隆进入、离开和换目标时的重叠与物理接触、接触点与法线、绘制编号与层序 | 解释和编译模式下验证物理读数、实际渲染颜色与停止清理 |
| `shader-textures.mjs` | 采样造型、项目图片和素材库纹理，切换来源和释放 | 本机绘制测试图，读取 WebGL 像素 |
| `fx-targets.mjs` | 多莉 Pro 的 ID、分组及物理事件跨扩展控制光和粒子 | 运行前构建 FX，测试自建多莉数据 |
| `fx-actors.mjs` | 作用对象的旧写法与可选末参、作用范围读数跨扩展传递、解释与编译两种执行模式、保存重开 | 运行前构建 FX，测试自建多莉数据 |
| `ui-motion-panel.mjs` | 新建界面按钮、按属性调节曲线和延迟、恢复共用弹簧、预览中途转向、往返拖动进度、旧曲线 | 空白作品，输出 `motion-shared.png` 与 `motion-axis.png` |
| `lantern-isle.mjs` | CLI 字体和界面造型、动作配置、右键、深度排序、岛岸和脚底碰撞、轮盘、数据模板滚动、改键、连续拖动与逐点连星、每日奖励和手动记录 | [灯屿来信](../../examples/engine/lantern-isle.md) |
| `willow-creek.mjs` | 八项扩展、GLSL、像素字体、植被动画、赏景、中文输入、农事、委托、昼夜、镜头、垂钓、灯会、订单、升级、两条航线、灯塔、小馆和存档重开。输出第五天的手记数据 `creek-day5.json` | [晴溪手记](../../examples/engine/willow-creek.md) |

## 还没搬进来的

这些验收脚本以前放在仓库外的临时目录，文档里点过名，但依赖本机才有的大作品或拼接了内部模块路径，
要改写后才能放进来：版本历史（`e2e/version-history`）、会动的造型（GIF / 视频）、动画编辑器、
输入设置页、瓦片地图协作、画板位图界面、积木凹槽形状、全屏崩溃复现、监视器性能。

## 写新的

- 用 `lib.mjs` 的 `launch` / `boot` / `loadSb3` / `checker`，别写死本机路径和端口。
- 夹具放 `fixtures/`，尽量小；能生成的放生成脚本，不放大二进制。
- 找东西别依赖界面文字（会翻译），用 `aria-label`、`data-*` 或 `window.__engine`。

## 已知的

`scene-view.mjs` 有 4 条断言在当前代码上不过（和搬家前的 main 一模一样，不是回归）：
后台运行的场景现在一启动就建好角色的 drawable、停止后离屏组保留，鼠标换算有小数误差。
这几条是写探针时的旧预期，要按现在的行为改断言，或者确认是不是该修代码。
