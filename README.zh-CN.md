<div align="center">
  <img src="docs/images/asd3d.svg" width="104" alt="asd3d 光圈与立方体">
  <h1>asd3d</h1>
  <p><a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.ja.md">日本語</a></p>
  <p><strong>一次搭景，用 TypeScript 拍完整套广告。</strong></p>
  <p>适用于 Apple 芯片 Mac 的开源 TypeScript 命令行工具，使用 Lumi、Cycles 和 Annabelle 渲染 3D 静帧与动画。</p>
  <p><a href="#首次渲染">快速上手</a> · <a href="#镜头清单">走进 Eclipse</a> · <a href="#ai-智能体">AI 智能体</a> · <a href="docs/project.md">项目指南（英文）</a> · <a href="#常见问题">常见问题</a> · <a href="docs/workflow.md">工作流程</a></p>
</div>

[![Eclipse，蓝色波纹金属、金丝与火花绕着深色球体旋转](docs/images/eclipse.jpg)](examples/Eclipse.asd3d)

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/polar"><img src="docs/images/polar.jpg" width="63%" alt="Polar，从上方俯拍，以青紫色重新布光"></a>
  <a href="examples/Eclipse.asd3d/shots/detail"><img src="docs/images/detail.jpg" width="35.44%" alt="微距特写，呈现球体表面的纹理与炽亮的边缘"></a>
  <br>
  <sub><strong>ECLIPSE</strong> · <a href="examples/Eclipse.asd3d/shots/poster">原版</a> &nbsp; / &nbsp; <a href="examples/Eclipse.asd3d/shots/polar">Polar</a> &nbsp; / &nbsp; <a href="examples/Eclipse.asd3d/shots/detail">微距</a> · 使用 asd3d 与 Cycles 在 CPU 上渲染</sub>
</p>

**asd3d 是一款面向 Apple 芯片 Mac 的 3D 摄影与动画命令行工具。** 给场景中的物体命名，为每个镜头写下需要改变的部分，用 [Lumi](docs/project.md#lumi-previews) 预览构图和动作，再交给 Cycles 或 Annabelle 渲染。TypeScript 由 Bun 执行，原生渲染器无需 Python 运行环境。

模型、灯光、运镜和分镜清单都放在同一个 `.asd3d` 文件夹里。你可以把整个文件夹交给同事，在 Git 里审阅布光调整，也可以让 AI 智能体只为其中一个镜头试试不同的焦段。

## 首次渲染

在搭载 **Apple 芯片的 Mac** 上使用 Homebrew 安装。软件包内含命令行工具、Bun 和渲染器，Homebrew 会同时安装 FFmpeg。

```sh
brew install dante-teo/tap/asd3d
asd3d doctor
```

> [!IMPORTANT]
> **只运行你信任的项目代码。** 查看项目结构、查询数据格式和验证项目都不会执行项目中的 TypeScript。预览、镜头检查、性能分析、基准测试、烘焙和渲染会以你的权限运行代码。每个镜头都在独立的 Bun 进程中执行。

### 渲染封面

在本仓库的根目录运行以下命令。如果你选择[从源码构建](#从源码构建)，请用 `./asd3d` 调用命令行工具。

```sh
asd3d validate examples/Eclipse.asd3d
asd3d render examples/Eclipse.asd3d --shot poster
open examples/Eclipse.renders/poster.png
```

加上 `--scale 25 --samples 2` 可以快速测试灯光。用 `--all` 替换 `--shot poster`，就能渲染整套广告的六个镜头。

<details>
<summary><strong>从零创建项目</strong></summary>

```sh
asd3d init Film.asd3d
asd3d validate Film.asd3d
asd3d render Film.asd3d --shot poster --scale 25 --samples 2
open Film.renders/poster.png
```

你会看到一枚瓷环立在珊瑚色的地面上。预览图的宽高各为原来的四分之一，每像素采样两次。项目原有的画质设置保持不变。

打开 `Film.asd3d/shots/turn/animate.ts`，下面就是这段动画的全部代码。

```ts
import { shot, smooth } from "../../asd3d.ts"

export default shot(({ t }) => ({
  ring: { rotate: [90, 0, 180 * smooth(t)] },
}))
```

随着 `t` 从 0 变到 1，瓷环平滑地起转、减速，最终转过 180°。把 `180` 改成 `360` 就能转一整圈。先检查一帧，再导出无声 MP4。

```sh
asd3d render Film.asd3d --shot turn --frame 12 --scale 25 --samples 2
asd3d render Film.asd3d --shot turn
open Film.renders/turn.mp4
```

</details>

## Afterglow · 智能烘焙

[![上排为 Annabelle，下排为 Cycles。左侧不烘焙，右侧复用烘焙贴图](docs/images/afterglow-grid.webp)](docs/images/afterglow-grid.mp4)

[观看四画面对比视频 (MP4)](docs/images/afterglow-grid.mp4) · 画面中的渲染时间不含 51.6 秒的烘焙时间

Cycles 只需为 44 片花瓣烘焙一次光照。Annabelle 通过 Metal 逐帧渲染振翅的蝴蝶、飘动的花粉和水波，保留金边和露珠上随视角变化的反光。

**完整导出 192 帧** · M1 Max · Metal · 1280 × 720 · 每像素 12 次采样

| 引擎 | 不烘焙 | 复用烘焙贴图 | 含首次烘焙 |
| --- | ---: | ---: | ---: |
| Annabelle | 136.6 s | 70.0 s | 121.6 s |
| Cycles | 518.3 s | 465.1 s | 516.7 s |

复用光照贴图后，Annabelle 导出耗时减少 48.7%，Cycles 减少 10.3%。首次烘焙耗时 51.6 秒，花瓣的阴影更深。两款引擎的图像差异均超过示例设定的 0.05 阈值。每组运行一次。

[Afterglow.asd3d](examples/Afterglow.asd3d) · [单独观看成片 · 1280 × 720 · 24 fps](docs/images/afterglow.mp4) · [对比速度和画质](docs/afterglow.md)

```sh
asd3d bake examples/Afterglow.asd3d --scene pond --smart --device metal --size 2048 --samples 32
asd3d render examples/Afterglow.asd3d --shot flight --engine annabelle --device metal --baked
```

## 镜头清单

**一个项目，两套布景，六个镜头。** [Eclipse](examples/Eclipse.asd3d) 把抽象片头与黑金配色的旁轴相机广告放在同一个项目里。上图环绕深色球体的[十二条金属飘带](examples/Eclipse.asd3d/assets/ribbons/build.ts)，在下图中成了相机的背景。

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/campaign"><img src="docs/images/campaign.jpg" width="49%" alt="黑金配色的 Field 35 悬浮于金属飘带之间"></a>
  <a href="examples/Eclipse.asd3d/shots/optic"><img src="docs/images/optic.jpg" width="49%" alt="黄铜镜筒与蓝色镜片特写"></a><br>
  <sub><a href="examples/Eclipse.asd3d/scenes/studio/setup.ts">Studio 布景</a> · 同一套模型与灯光，两个机位</sub>
</p>

| 共享资产 | 场景 | 镜头 |
| --- | --- | --- |
| [金属飘带](examples/Eclipse.asd3d/assets/ribbons/build.ts) | [Corona](examples/Eclipse.asd3d/scenes/corona/setup.ts) 加入带有纹理的球体、发光圆环和 3,800 颗火花 | [Poster](examples/Eclipse.asd3d/shots/poster) · [Polar](examples/Eclipse.asd3d/shots/polar) · [Detail](examples/Eclipse.asd3d/shots/detail) · [Orbit](examples/Eclipse.asd3d/shots/orbit) |
| 金属飘带 + [Field 35](examples/Eclipse.asd3d/assets/rangefinder/build.ts) | [Studio](examples/Eclipse.asd3d/scenes/studio/setup.ts) 将飘带放大后置于产品背后，并加入条形灯 | [Campaign](examples/Eclipse.asd3d/shots/campaign) · [Optic](examples/Eclipse.asd3d/shots/optic) |

[Studio 的场景清单](examples/Eclipse.asd3d/scenes/studio/scene.json) 在 `uses` 中列出了两项资产的 ID。这样，场景只需一行代码就能把飘带放在相机背后。

```ts
vortex: { group: use("asset:ribbons"), at: [0, 2, 0], scale: 1.65 },
```

位置和缩放只对 Studio 生效。Corona 仍按原始尺寸使用飘带。在 Studio 中，[Campaign](examples/Eclipse.asd3d/shots/campaign/shot.json) 沿用默认视角，[Optic](examples/Eclipse.asd3d/shots/optic/setup.ts) 只调整拍摄相机的参数。

### 客户提出修改意见，该改哪里？

| 导演的意见 | 修改位置 | 受影响的镜头 |
| --- | --- | --- |
| “所有金丝再细一点。” | [飘带资产中的金丝半径](examples/Eclipse.asd3d/assets/ribbons/build.ts) | 全部六个镜头 |
| “把机身改成哑光。” | [Field 35 材质](examples/Eclipse.asd3d/assets/rangefinder/build.ts) | Campaign 和 Optic |
| “试试冰蓝色版本。” | [Polar 的灯光、光环与火花](examples/Eclipse.asd3d/shots/polar/setup.ts) | Polar |
| “再靠近些，突出表面细节。” | [微距机位与对焦](examples/Eclipse.asd3d/shots/detail/setup.ts) | Detail |
| “运镜再慢一点。” | [环绕轨迹](examples/Eclipse.asd3d/shots/orbit/move.ts) | Orbit |

修改共享资产前，先确认影响范围。第一条命令会列出两套布景和全部六个镜头，第二条只列出产品布景和对应的两个镜头。

```sh
asd3d inspect examples/Eclipse.asd3d --ref asset:ribbons
asd3d inspect examples/Eclipse.asd3d --ref asset:rangefinder
```

### 设计运镜

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/orbit/move.ts"><img src="docs/images/orbit.webp" width="504" alt="镜头绕球体移动，层层金丝逐渐显现"></a><br>
  <sub>Orbit · 每秒 24 帧，共 48 帧 · 预览正反向循环播放</sub>
</p>

下面是这段运镜的完整代码。拍摄相机从 −18° 环绕至 +18°，同时升高 0.4 米。目标点、视场角和对焦设置均沿用场景默认值。

```ts
import { orbit, shot, smooth } from "../../asd3d.ts";

export default shot(({ t }) => ({
  lens: { camera: orbit(-18 + 36 * smooth(t), 8, 0.4 * t) },
}));
```

### 再拍一版

```sh
asd3d inspect examples/Eclipse.asd3d --ref scene:corona
asd3d add examples/Eclipse.asd3d shot alternate --from orbit
```

第一条命令列出使用这套布景的镜头，第二条创建新的镜头文件夹。在 `shots/alternate/move.ts` 中把 `36 * smooth(t)` 改成 `24 * smooth(t)`。时长仍为两秒，运镜终点变为 +6°。在同一张预览图上并排查看开头、中间和结尾三帧。

```sh
asd3d validate examples/Eclipse.asd3d
asd3d preview examples/Eclipse.asd3d --shot alternate --frames 1,24,48 --sizes 480x270
```

原版的时长与运镜轨迹保持不变。两版仍共用同一套布景。以后要改飘带的表面质感，只需修改一次资产，再重新渲染受影响的镜头。

## AI 智能体

编程智能体可以先阅读 [asd3d 工作流程](docs/workflow.md)，了解如何编辑项目。也可以通过 [llms.txt](llms.txt) 快速查找 API、示例和构建指南。

给智能体布置镜头任务时，明确哪些地方可以改，以及如何验收。

> 为 Eclipse 的 orbit 镜头另做一版，命名为 `slow-rise`。保持角度和时长不变，把相机上升的距离减半。不要改动共享布景和原有镜头。验证项目后，先给我看第 1、24、48 帧，再渲染整段视频。

每个新项目都自带 [AGENTS.md](runtime/AGENTS.md)、编辑器配置和带类型定义的本地 API。智能体可以先进行三次有针对性的查询。

```sh
asd3d inspect examples/Eclipse.asd3d --ref shot:orbit --json
asd3d skills --search orbit
asd3d schema shot
```

- **把 token 用在当前镜头上。** 在当前版本中，第一条命令返回的 JSON 只有 443 字节，包含脚本路径、时间参数、渲染设置和依赖关系。智能体只需打开[五行运镜代码](examples/Eclipse.asd3d/shots/orbit/move.ts)，无需把模型和灯光代码都放进上下文。
- **让修改一目了然。** 在副本里把 `0.4 * t` 改为 `0.2 * t`。只看这一行差异，就知道运镜改了什么。
- **用结果验收。** 用 `validate` 验证项目结构，用 `review --json` 检查几何关系和运动，再用 `preview` 查看实际画面。正式渲染前，导演可以通过三帧预览图快速判断运镜效果。

运行 `asd3d skills` 查看离线主题索引。用 `asd3d skills shots` 学习如何制作镜头变体，用 `asd3d skills review` 了解如何检查机位与构图。

### 渲染前，智能体能检查什么？

[Beacon 的巡逻镜头](examples/Beacon.asd3d/shots/patrol/shot.json) 展示了如何把“脸要一直留在画面里”这样的要求转化为可测量的条件。它还检查指南针在画面中的宽度是否至少占画幅的 4%，以及提灯与底座之间是否留有足够的间距。

```sh
asd3d review examples/Beacon.asd3d --shot patrol --subframes 2 --json
```

这条命令会检查 48 帧及相邻帧之间的 47 个中点。检查失败或采样不足时，退出码为 2。灯光和构图请通过[预览](docs/project.md#preview-and-delivery)判断。

## 从预览到交付

用 `asd3d init Film.asd3d` 创建项目后，源文件保存在 `Film.asd3d` 中，渲染结果保存在 `Film.renders/` 中。用 `--out DIRECTORY` 指定其他输出目录。再次渲染会覆盖同名成品。

| 目标 | 命令 |
| --- | --- |
| 检查横屏和竖屏构图 | `asd3d preview Film.asd3d --shot turn --frames 1,24,48 --sizes 480x270,270x480` |
| 在[共享预览](docs/project.md#share-an-interactive-session)中拖动时间轴并检查物体 | `asd3d preview Film.asd3d --shot turn --interactive --frame 12 --json` |
| 从标准错误流读取[渲染进度和预计剩余时间](docs/project.md#cli-results-and-errors) | `asd3d render Film.asd3d --shot turn --progress --json` |
| [对比已有的光照烘焙与实时光照](docs/workflow.md#decide-whether-to-use-a-lighting-bake)的速度和画质 | `asd3d benchmark Film.asd3d --shot turn --compare-baked --threshold 0.01 --json` |
| 导出 16 位静帧 | `asd3d render Film.asd3d --shot poster --depth 16` |
| 导出带序号的 PNG 序列供后期合成 | `asd3d render Film.asd3d --shot turn --sequence --depth 16` |
| 导出无声 8 位 H.264 视频和完整性报告 | `asd3d render Film.asd3d --shot turn --manifest` |
| 根据报告核验交付的视频 | `asd3d verify Film.renders/turn.mp4.json` |
| 查看哪些缓存帧可以清理 | `asd3d prune Film.asd3d --dry-run` |

用一条命令渲染整段视频，兼容的帧就能复用场景。渲染中断后，保持原有参数不变，追加 `--resume` 重新运行。请为所有帧预留足够的磁盘空间。清理缓存会删除不再使用的帧，包括断点续渲所需的数据和通过 `--keep-frames` 保留的帧。

[渲染与对比](docs/project.md#preview-and-delivery) · [帧间复用](docs/project.md#animation-and-frame-reuse) · [续渲限制](docs/project.md#resuming-video) · [清理缓存](docs/project.md#clearing-cached-frames)

## 常见问题

### 可以不用 Python，直接用 TypeScript 调用 Blender 渲染吗？

可以。asd3d 使用 Bun 运行 TypeScript，并驱动自带的原生 Blender 构建版本。Homebrew 软件包已包含两者。在 `.asd3d` 项目中编写场景时，可以[导入 GLB、OBJ 等资产](docs/project.md#assets-and-shared-scripts)。项目不支持直接将 `.blend` 文件用作场景。

### 必须使用 GPU 或 AI 服务吗？

在搭载 Apple 芯片的 Mac 上，Lumi 和 Cycles 支持 CPU 和 Metal，Annabelle 需要 Metal。预览时加上 `--engine lumi`，想让 GPU 留给其他任务时加上 `--device cpu`。运行 `asd3d doctor --json` 可检查本机配置。工具安装完成且资产存储在本地后，渲染和文档查询都能离线完成，无需 AI 账号或 API 密钥。

### 如何导出透明背景的产品图或用于后期制作的视频素材？

在[世界环境节点](docs/project.md#node-reference)上设置 `transparent: true`，再渲染 PNG，即可得到透明背景。使用 `--sequence --depth 16` 可生成带序号的 PNG 序列，供后期合成。默认视频格式为无声 8 位 H.264 MP4。

## 更多技巧

- [Studio](examples/Studio.asd3d) 在一组产品照片中共用产品模型和灯光。修改共享资产前，先[查看依赖关系](docs/project.md#how-references-work)。
- [Gallery](examples/Gallery.asd3d) 用 Cycles [烘焙布景灯光](docs/project.md#bake-with-cycles-shoot-with-annabelle)，再在多个 Annabelle 镜头中复用。Cycles 支持 CPU 和 Metal，Annabelle 需要 Metal。
- [Fluids](examples/Fluids.asd3d) 用 TypeScript 驱动 [Mantaflow](docs/project.md#physics-and-volumes)，模拟火焰、烟雾和水流。

## 从源码构建

在搭载 Apple 芯片的 Mac 上安装带有新版 macOS SDK 的 Xcode，以及 Bun、CMake、Ninja、Git 和 Git LFS。导出视频需要启用 libx264 的 FFmpeg，渲染测试还需要 ffprobe。指定版本的 Blender 构建步骤见[引擎配置指南](engine/README.md)。

```sh
bun install --frozen-lockfile
bun run engine sync
bun run engine build
./asd3d doctor
./asd3d render examples/Eclipse.asd3d --shot poster
```

<details>
<summary><strong>构建命令行工具并运行检查</strong></summary>

```sh
bun run build
export PATH="$PWD/dist:$PATH"
asd3d doctor
bun run check
bun run test
bun run test:render
bun run test:live
bun run test:metal
```

源码启动器、打包版本和独立可执行文件共用带版本号的 `dist/native/` 目录。分发时请将 `native/` 放在命令行工具旁边。设置 `ASD3D_FFMPEG` 可指定 FFmpeg 可执行文件。如果还通过 Homebrew 安装了另一个版本，可用 `"$(brew --prefix asd3d)/bin/asd3d" doctor` 单独检查该版本。

运行 `bun run finder` 可注册可选的 macOS 访达辅助工具。双击项目包即可定位清单文件，不会执行代码。要编辑项目，请选择“显示包内容”。

</details>

## 许可证

asd3d 是自由软件，采用 [GNU 通用公共许可证第 3 版或更高版本](LICENSE) 发布，不提供任何担保。第三方依赖与资产仍遵循各自的许可证。
