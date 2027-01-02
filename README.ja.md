<div align="center">
  <img src="docs/images/asd3d.svg" width="104" alt="asd3d の絞りと立方体">
  <h1>asd3d</h1>
  <p><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <strong>日本語</strong></p>
  <p><strong>セットは一度組むだけ。キャンペーン全体を TypeScript で撮影。</strong></p>
  <p>Apple シリコン搭載 Mac で Lumi、Cycles、Annabelle を使って 3D 静止画やアニメーションを制作できるオープンソースの TypeScript CLI です。</p>
  <p><a href="#はじめてのレンダリング">クイックスタート</a> · <a href="#ショットリスト">Eclipse 制作例</a> · <a href="#ai-エージェント">AI エージェント</a> · <a href="docs/project.md">プロジェクトガイド（英語）</a> · <a href="#よくある質問">よくある質問</a> · <a href="docs/workflow.md">作業ガイド</a></p>
</div>

[![Eclipse。青い波状の金属と金の糸、火花が黒い球体を取り巻く](docs/images/eclipse.jpg)](examples/Eclipse.asd3d)

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/polar"><img src="docs/images/polar.jpg" width="63%" alt="Polar。シアンと紫の光で照らし直したセットを上から撮影"></a>
  <a href="examples/Eclipse.asd3d/shots/detail"><img src="docs/images/detail.jpg" width="35.44%" alt="球体の細かな質感と光る輪郭を捉えたマクロショット"></a>
  <br>
  <sub><strong>ECLIPSE</strong> · <a href="examples/Eclipse.asd3d/shots/poster">オリジナル</a> &nbsp; / &nbsp; <a href="examples/Eclipse.asd3d/shots/polar">Polar</a> &nbsp; / &nbsp; <a href="examples/Eclipse.asd3d/shots/detail">マクロ</a> · asd3d と Cycles で CPU レンダリング</sub>
</p>

**asd3d は、Apple シリコン搭載 Mac で 3D 写真やアニメーションを制作するコマンドラインツールです。** シーン内のオブジェクトに名前を付け、ショットごとに変更点を記述し、[Lumi](docs/project.md#lumi-previews) で構図や動きを確認してから、Cycles または Annabelle でレンダリングします。TypeScript は Bun が実行し、ネイティブレンダラーに Python 環境は不要です。

モデル、照明、カメラワーク、ショットリストをひとつの `.asd3d` フォルダに保存します。フォルダごと共同制作者に渡したり、照明の変更を Git で確認したり、特定のショットだけ別のレンズを試すよう AI エージェントに頼んだりできます。

## はじめてのレンダリング

**Apple シリコン搭載 Mac** で Homebrew を使ってインストールします。パッケージには CLI、Bun、レンダラーが含まれ、Homebrew が FFmpeg も一緒にインストールします。

```sh
brew install dante-teo/tap/asd3d
asd3d doctor
```

> [!IMPORTANT]
> **信頼できるプロジェクトのコードだけを実行してください。** 構成の確認、スキーマの参照、検証ではプロジェクトの TypeScript は実行されません。プレビュー、ショットのチェック、プロファイリング、ベンチマーク、ベイク、レンダリングでは、ユーザーの権限でコードが実行されます。ショットごとに新しい Bun プロセスが起動します。

### カバー画像をレンダリングする

リポジトリのルートで以下のコマンドを実行します。[ソースからビルド](#ソースからビルド)した場合は `./asd3d` を使ってください。

```sh
asd3d validate examples/Eclipse.asd3d
asd3d render examples/Eclipse.asd3d --shot poster
open examples/Eclipse.renders/poster.png
```

照明を手早く確認するには `--scale 25 --samples 2` を追加します。全 6 ショットをレンダリングするには、`--all` を `--shot poster` の代わりに指定します。

<details>
<summary><strong>新しいプロジェクトを作成する</strong></summary>

```sh
asd3d init Film.asd3d
asd3d validate Film.asd3d
asd3d render Film.asd3d --shot poster --scale 25 --samples 2
open Film.renders/poster.png
```

コーラル色の床に陶器のリングが立っています。プレビューでは幅と高さをそれぞれ 4 分の 1 にし、1 ピクセルあたり 2 サンプルで描画します。プロジェクトの画質設定は変わりません。

`Film.asd3d/shots/turn/animate.ts` を開いてみましょう。アニメーションのコードはこれで全部です。

```ts
import { shot, smooth } from "../../asd3d.ts"

export default shot(({ t }) => ({
  ring: { rotate: [90, 0, 180 * smooth(t)] },
}))
```

`t` が 0 から 1 に変化すると、リングはゆっくり動き始め、180° 回転して滑らかに止まります。`180` を `360` に変えると一回転します。まず 1 フレームを確認し、音声なしの MP4 を書き出します。

```sh
asd3d render Film.asd3d --shot turn --frame 12 --scale 25 --samples 2
asd3d render Film.asd3d --shot turn
open Film.renders/turn.mp4
```

</details>

## Afterglow · スマートベイク

[![上段は Annabelle、下段は Cycles。左はベイクなし、右はベイク再利用](docs/images/afterglow-grid.webp)](docs/images/afterglow-grid.mp4)

[4画面の比較動画 (MP4)](docs/images/afterglow-grid.mp4) · 表示時間はベイクの51.6秒を除く

Cycles で44枚の花びらの照明を一度だけベイクします。Annabelle は Metal で羽ばたきや花粉、水面の動きを描き、金の縁取りや露の反射をフレームごとに計算します。

**全192フレームの書き出し** · M1 Max · Metal · 1280 × 720 · 1ピクセルあたり12サンプル

| エンジン | ベイクなし | ベイク再利用 | 初回ベイク込み |
| --- | ---: | ---: | ---: |
| Annabelle | 136.6 s | 70.0 s | 121.6 s |
| Cycles | 518.3 s | 465.1 s | 516.7 s |

再利用で所要時間が Annabelle では48.7%、Cycles では10.3%短縮しました。初回ベイクに51.6秒かかり、花びらの影が濃くなります。両エンジンとも画像の差が作例の許容値 0.05 を超えました。各条件で1回計測しました。

[Afterglow.asd3d](examples/Afterglow.asd3d) · [作品単体 · 1280 × 720 · 24 fps](docs/images/afterglow.mp4) · [速度と画質の比較](docs/afterglow.md)

```sh
asd3d bake examples/Afterglow.asd3d --scene pond --smart --device metal --size 2048 --samples 32
asd3d render examples/Afterglow.asd3d --shot flight --engine annabelle --device metal --baked
```

## ショットリスト

**ひとつのプロジェクトに、2 つのセットと 6 つのショット。** [Eclipse](examples/Eclipse.asd3d) では、抽象的なオープニング映像と黒と金のレンジファインダーカメラの商品撮影を組み合わせました。上の画像で黒い球体を包む [12 本の金属リボン](examples/Eclipse.asd3d/assets/ribbons/build.ts)が、下の画像ではカメラの背景になります。

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/campaign"><img src="docs/images/campaign.jpg" width="49%" alt="金属リボンの中に浮かぶ黒と金の Field 35"></a>
  <a href="examples/Eclipse.asd3d/shots/optic"><img src="docs/images/optic.jpg" width="49%" alt="真鍮の鏡筒と青いレンズのクローズアップ"></a><br>
  <sub><a href="examples/Eclipse.asd3d/scenes/studio/setup.ts">Studio のセット</a> · 同じモデルと照明を 2 つのアングルから撮影</sub>
</p>

| 共有アセット | シーン | ショット |
| --- | --- | --- |
| [金属リボン](examples/Eclipse.asd3d/assets/ribbons/build.ts) | [Corona](examples/Eclipse.asd3d/scenes/corona/setup.ts) では表面に凹凸のある球体、光の輪、3,800 個の火花を追加 | [Poster](examples/Eclipse.asd3d/shots/poster) · [Polar](examples/Eclipse.asd3d/shots/polar) · [Detail](examples/Eclipse.asd3d/shots/detail) · [Orbit](examples/Eclipse.asd3d/shots/orbit) |
| 金属リボン + [Field 35](examples/Eclipse.asd3d/assets/rangefinder/build.ts) | [Studio](examples/Eclipse.asd3d/scenes/studio/setup.ts) ではリボンを拡大して商品の背後に配置し、ストリップライトを追加 | [Campaign](examples/Eclipse.asd3d/shots/campaign) · [Optic](examples/Eclipse.asd3d/shots/optic) |

[Studio のシーン定義](examples/Eclipse.asd3d/scenes/studio/scene.json)の `uses` には、両方のアセット ID が記載されています。これで、次の 1 行でカメラの背後にリボンを配置できます。

```ts
vortex: { group: use("asset:ribbons"), at: [0, 2, 0], scale: 1.65 },
```

位置と倍率の設定は Studio だけに適用され、Corona ではリボンが元の大きさのまま表示されます。Studio の [Campaign](examples/Eclipse.asd3d/shots/campaign/shot.json) は標準の構図を使い、[Optic](examples/Eclipse.asd3d/shots/optic/setup.ts) は撮影用カメラの設定だけを変更します。

### 修正依頼が届いたら、どこを変える？

| 監督からの指示 | 編集箇所 | 影響するショット |
| --- | --- | --- |
| 「金の糸を全体的に細く」 | [リボンアセット内の糸の半径](examples/Eclipse.asd3d/assets/ribbons/build.ts) | 全 6 ショット |
| 「カメラのボディをマット仕上げに」 | [Field 35 のマテリアル](examples/Eclipse.asd3d/assets/rangefinder/build.ts) | Campaign と Optic |
| 「アイスブルーの案も見たい」 | [Polar の照明、光の輪、火花](examples/Eclipse.asd3d/shots/polar/setup.ts) | Polar |
| 「もっと寄って表面を見せて」 | [マクロ撮影のカメラ位置とピント](examples/Eclipse.asd3d/shots/detail/setup.ts) | Detail |
| 「カメラの動きをもう少しゆっくり」 | [周回軌道](examples/Eclipse.asd3d/shots/orbit/move.ts) | Orbit |

共有アセットを編集する前に、影響範囲を確認しましょう。最初のコマンドは両セットと全 6 ショットを、次のコマンドは商品撮影用セットとその 2 ショットだけを表示します。

```sh
asd3d inspect examples/Eclipse.asd3d --ref asset:ribbons
asd3d inspect examples/Eclipse.asd3d --ref asset:rangefinder
```

### カメラワークを設計する

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/orbit/move.ts"><img src="docs/images/orbit.webp" width="504" alt="カメラが球体の周りを移動し、幾重にも重なる金の糸が見えてくる"></a><br>
  <sub>Orbit · 24 fps、全 48 フレーム · プレビューは往復ループ再生</sub>
</p>

カメラワークの全コードがこちらです。カメラは −18° から +18° まで回り込みながら、0.4 メートル上昇します。注視点、画角、ピントはシーンの設定を引き継ぎます。

```ts
import { orbit, shot, smooth } from "../../asd3d.ts";

export default shot(({ t }) => ({
  lens: { camera: orbit(-18 + 36 * smooth(t), 8, 0.4 * t) },
}));
```

### 別テイクを試す

```sh
asd3d inspect examples/Eclipse.asd3d --ref scene:corona
asd3d add examples/Eclipse.asd3d shot alternate --from orbit
```

最初のコマンドでこのセットを使うショットを確認し、次のコマンドで新しいショットフォルダを作成します。`shots/alternate/move.ts` で `36 * smooth(t)` を `24 * smooth(t)` に変更します。尺は 2 秒のまま、カメラの終点が +6° になります。最初、中間、最後のフレームをコンタクトシートに並べて比較しましょう。

```sh
asd3d validate examples/Eclipse.asd3d
asd3d preview examples/Eclipse.asd3d --shot alternate --frames 1,24,48 --sizes 480x270
```

元のテイクの尺と軌道は変わりません。両テイクは引き続き同じセットを使います。後からリボンの質感を変える場合も、アセットを一度編集し、影響するショットを再レンダリングするだけです。

## AI エージェント

コーディングエージェント向けに、編集手順を [asd3d 作業ガイド](docs/workflow.md)にまとめています。API、制作例、ビルド手順を探すには [llms.txt](llms.txt) の索引を利用できます。

ショットの作業を依頼するときは、変更してよい範囲と確認方法を明示します。

> Eclipse の orbit に `slow-rise` という別テイクを作ってください。角度と尺はそのままで、カメラの上昇距離を半分にしてください。共有セットと既存のショットは変更しないでください。プロジェクトを検証し、動画全体をレンダリングする前に、1、24、48 フレーム目を見せてください。

新しいプロジェクトには [AGENTS.md](runtime/AGENTS.md)、エディタ設定、型付きのローカル API が含まれます。エージェントは、まず次の 3 つのコマンドで必要な情報を絞り込めます。

```sh
asd3d inspect examples/Eclipse.asd3d --ref shot:orbit --json
asd3d skills --search orbit
asd3d schema shot
```

- **トークンを使う範囲を絞る。** 現在のバージョンでは、最初のコマンドが返す JSON は 443 バイトです。スクリプトのパス、時間設定、レンダリング設定、依存関係が含まれます。[5 行のカメラワーク](examples/Eclipse.asd3d/shots/orbit/move.ts)を開くだけで、モデルや照明のコードをコンテキストに読み込まずに作業できます。
- **変更を確認しやすくする。** コピーしたテイクで `0.4 * t` を `0.2 * t` に変えます。この 1 行の差分だけで、演出の変更内容が伝わります。
- **仕上がりを確認する。** `validate` でプロジェクト構成を、`review --json` で形状や動きを、`preview` で実際の映像を確認します。本番レンダリングの前に、監督は 3 コマのコンタクトシートでカメラワークを確認できます。

`asd3d skills` でオフラインのトピック一覧を表示します。別テイクの作成には `asd3d skills shots`、カメラと構図の確認には `asd3d skills review` が役立ちます。

### レンダリング前に何をチェックできる？

[Beacon の巡回ショット](examples/Beacon.asd3d/shots/patrol/shot.json)では、「顔がフレームから外れないように」という指示を測定可能な条件にしています。さらに、コンパスの幅が画面幅の 4% 以上あるか、ランタンと台座の間に十分な隙間があるかも確認します。

```sh
asd3d review examples/Beacon.asd3d --shot patrol --subframes 2 --json
```

48 フレームと、隣り合うフレームの中間 47 点をチェックします。条件を満たさない場合やサンプルが不足する場合の終了コードは 2 です。照明や構図は[プレビュー](docs/project.md#preview-and-delivery)で判断してください。

## プレビューから納品まで

`asd3d init Film.asd3d` で作成したプロジェクトでは、ソースは `Film.asd3d` に、レンダリング結果は `Film.renders/` に保存されます。別の出力先は `--out DIRECTORY` で指定できます。再レンダリングすると、同名の出力ファイルが上書きされます。

| 目的 | コマンド |
| --- | --- |
| 横長と縦長の構図を確認 | `asd3d preview Film.asd3d --shot turn --frames 1,24,48 --sizes 480x270,270x480` |
| [共有プレビュー](docs/project.md#share-an-interactive-session)でフレームを移動してオブジェクトを確認 | `asd3d preview Film.asd3d --shot turn --interactive --frame 12 --json` |
| 標準エラー出力で[レンダリングの進捗と残り時間](docs/project.md#cli-results-and-errors)を確認 | `asd3d render Film.asd3d --shot turn --progress --json` |
| [ベイク済みの照明とリアルタイム照明](docs/workflow.md#decide-whether-to-use-a-lighting-bake)の速度と画質を比較 | `asd3d benchmark Film.asd3d --shot turn --compare-baked --threshold 0.01 --json` |
| 16 ビットの静止画を書き出す | `asd3d render Film.asd3d --shot poster --depth 16` |
| 合成用に連番 PNG を書き出す | `asd3d render Film.asd3d --shot turn --sequence --depth 16` |
| 音声なしの 8 ビット H.264 動画と整合性レポートを書き出す | `asd3d render Film.asd3d --shot turn --manifest` |
| 納品動画をレポートと照合 | `asd3d verify Film.renders/turn.mp4.json` |
| 削除可能なキャッシュ済みフレームを確認 | `asd3d prune Film.asd3d --dry-run` |

動画全体を 1 回のコマンドでレンダリングすると、条件の合うフレーム間でシーンを再利用できます。中断した場合は、元のコマンドに `--resume` だけを追加して再実行します。全フレームを保存できる空き容量を確保してください。キャッシュの削除対象には、使用中でないフレームのほか、再開用データや `--keep-frames` で残したフレームも含まれます。

[レンダリングと比較](docs/project.md#preview-and-delivery) · [フレーム間の再利用](docs/project.md#animation-and-frame-reuse) · [再開時の制限](docs/project.md#resuming-video) · [キャッシュの削除](docs/project.md#clearing-cached-frames)

## よくある質問

### Python を使わずに TypeScript から Blender でレンダリングできますか？

はい。asd3d は Bun で TypeScript を実行し、専用のネイティブ版 Blender を操作します。どちらも Homebrew パッケージに含まれます。シーンは `.asd3d` プロジェクトで記述し、[GLB や OBJ などのアセットを読み込めます](docs/project.md#assets-and-shared-scripts)。`.blend` ファイルをそのままシーンとして使うことはできません。

### GPU や AI サービスは必要ですか？

Apple シリコン搭載 Mac では、Lumi と Cycles は CPU と Metal のどちらでも動作します。プレビューには `--engine lumi`、GPU を使わない場合は `--device cpu` を指定します。Annabelle には Metal が必要です。`asd3d doctor --json` で環境を確認できます。ツールをインストールし、アセットをローカルに用意すれば、レンダリングもドキュメントの検索もオフラインで行えます。AI サービスのアカウントや API キーは不要です。

### 背景が透明な商品画像や、動画編集用の素材を書き出せますか？

[ワールドノード](docs/project.md#node-reference)に `transparent: true` を設定して PNG をレンダリングすると、背景が透明になります。`--sequence --depth 16` で合成用の連番 PNG を出力できます。標準の動画形式は音声なしの 8 ビット H.264 MP4 です。

## その他の制作例

- [Studio](examples/Studio.asd3d) では商品モデルと照明を複数のカットで共有します。共有アセットを編集する前に[依存関係を確認](docs/project.md#how-references-work)しましょう。
- [Gallery](examples/Gallery.asd3d) では Cycles で[セットの照明をベイク](docs/project.md#bake-with-cycles-shoot-with-annabelle)し、複数の Annabelle ショットで再利用します。Cycles は CPU と Metal に対応し、Annabelle には Metal が必要です。
- [Fluids](examples/Fluids.asd3d) では TypeScript から [Mantaflow](docs/project.md#physics-and-volumes) を操作し、炎、煙、水の流れをシミュレーションします。

## ソースからビルド

Apple シリコン搭載 Mac に、最新の macOS SDK を含む Xcode、Bun、CMake、Ninja、Git、Git LFS をインストールします。動画の書き出しには libx264 対応の FFmpeg が、レンダリングテストにはさらに ffprobe が必要です。指定バージョンの Blender のビルド手順は[エンジンのセットアップ](engine/README.md)をご覧ください。

```sh
bun install --frozen-lockfile
bun run engine sync
bun run engine build
./asd3d doctor
./asd3d render examples/Eclipse.asd3d --shot poster
```

<details>
<summary><strong>CLI をビルドしてチェックを実行する</strong></summary>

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

ソース起動用ランチャー、バンドル版、スタンドアロン実行ファイルは、バージョン管理された `dist/native/` ディレクトリを共有します。配布時は `native/` を CLI と同じ階層に置いてください。`ASD3D_FFMPEG` で使用する FFmpeg を指定できます。Homebrew 版を別途インストールしている場合は、`"$(brew --prefix asd3d)/bin/asd3d" doctor` でそちらを確認できます。

`bun run finder` で macOS 用のオプションの Finder ヘルパーを登録できます。パッケージをダブルクリックすると、コードを実行せずにマニフェストが表示されます。編集するには「パッケージの内容を表示」を選びます。

</details>

## ライセンス

asd3d は [GNU General Public License バージョン 3 以降](LICENSE)で配布される自由ソフトウェアで、無保証です。サードパーティの依存ライブラリとアセットには、それぞれのライセンスが適用されます。
