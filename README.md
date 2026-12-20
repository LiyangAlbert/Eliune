# Eliune

用浏览器放映 Beamer 生成的 PDF，也可以直接打开 PowerPoint 文件。观众看幻灯片，演讲者可以查看下一页、逐页讲稿和计时。

[打开 Eliune](https://liyangalbert.github.io/Eliune/) · [Windows 免安装版](https://liyangalbert.github.io/Eliune/Eliune-0.5.3-x64.exe) · [离线网页版](https://liyangalbert.github.io/Eliune/Eliune.html) · [示例讲稿](tests/orpheus.md)

## 开始使用

1. 拖入 PDF 或 PowerPoint 文件，可同时选择 Markdown 讲稿。点击右侧讲稿即可编辑。
2. 按 `R` 单屏排练。双屏放映时，先在 Windows 或 macOS 中开启扩展显示，再点击「放映」，将观众窗口移到投影屏并全屏。
3. 用方向键翻页，按 `Esc` 结束。要保留课件、笔迹和讲稿，在「导出」中选择「保存完整项目」。

课件和讲稿在本地处理。浏览器记录不会跨站点或设备同步，迁移时请使用 `.folio` 文件。「复制本页」直接复制本页讲稿，旁边的下拉菜单可以复制整份讲稿、页面图片或准备 AI 提示词。应用不会自动发送内容。

## 长文稿

普通 PDF 由 PDF.js 渲染。遇到复杂矢量图时，网页版会按需加载约 2.9 MB 的 PDFium 后台组件，离线版已内置。课件始终留在本机。若浏览器无法启用后台组件，程序会自动沿用 PDF.js。单页加载失败时，可以在原页重试。

## PowerPoint

打开 PPTX、PPT、PPSX 或 PPS 时，Eliune 会读取已有的演讲者备注。预览时按空格逐步播放动画，按 Shift + 空格回退，点击视频封面播放。放映时可以用方向键推进动画。

- 在「导出」中选择「导出含讲稿的 PPTX 副本」，可将修改后的讲稿按原始页序写入演讲者备注。仅支持可写入备注的 PPTX，备注以纯文本保存。
- 字体、动画和媒体效果可能与 PowerPoint 有差异。需要固定版式时，同时打开页码对应的 PDF 和 PowerPoint，使用 PDF 画面和原有备注。
- 部分大型 PPTX 会按需读取媒体。放映与导出期间请保留原文件，避免移动或覆盖。

## 逐页讲稿

在「导入讲稿」中粘贴文字或选择 Markdown、TXT 文件。也可以直接把文件拖进工作台。

- 带页码的标题（如 `## 第1页`、`【第二页】`、`Slide 03`）按 PDF 原始页码匹配。
- 没写页码时，用单独一行的 `---` 分页，也可以按同级标题、空行或编号列表拆分，再指定起始页。
- 一段文字可直接放入当前页。导入前可核对每一页，选择替换、追加或只填空白页。

Beamer 的逐步显示按实际 PDF 页面计数。时长按秒填写，可省略。

```markdown
## 第1页｜开场

<!-- duration: 30 -->

介绍今天要讨论的问题。

## 第2页｜方法

说明关键假设。
```

## 离线使用

从网页的「导出」菜单下载离线网页或 Windows 版。离线网页可直接在桌面浏览器打开。Windows x64 版未签名，优先使用本机 Edge 或 Chrome。

## 本地构建

使用 Node.js 22.13+、npm 和 Python 3。在仓库根目录的 Bash 终端中运行以下命令。

```sh
npm ci --prefix src --ignore-scripts
python3 src/build.py
for test in tests/*.cjs; do
  [ "$test" = tests/app.cjs ] || node "$test" || exit 1
done
node tests/app.cjs --brand=Eliune
node tests/app.cjs docs/Eliune.html --brand=Eliune
python3 -m http.server 8080 --bind 127.0.0.1 --directory docs
```

GitHub Pages 使用 `main` 分支的 `/docs` 目录。更新离线网页后，用 Zig 0.14.1 运行 `sh src/windows/build.sh` 重新生成 Windows 版。

应用使用 PDF.js、KaTeX、Marked、DOMPurify、Lucide、Web-PPT 和 fflate。第三方许可随网页和离线版提供。
