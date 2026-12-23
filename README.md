# Pigma

> **声明 / Attribution**：本项目基于开源项目 **[Ligma](https://github.com/trelakor/ligma)**（`v0.48.0`，提交 `06b9bd77`，[MIT License](LICENSE)）修改而来。感谢原作者 [trelakor](https://github.com/trelakor) 打造了轻量且强大的 Figma 桌面客户端；本仓库保留上游完整的 Git 历史、MIT 许可证与第三方声明（[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。

**Pigma** 是一个面向个人设计工作流定制的 Figma 桌面客户端（Windows / Tauri + WebView2），在保留 [Ligma](https://github.com/trelakor/ligma) 原生多标签、主题配色、低内存管理、本地开发插件与本机 AI 图像能力（移除背景 / 选择对象 / 矢量化 / 局部修复 / 放大增强）的基础上，增加了内嵌 Pi 智能助手、固定简体中文界面与图片工具栏增强。

## 相对上游 Ligma 的主要修改

### 1. 内嵌 Pi 智能助手侧栏（左侧栏 `π`）
- **原生贴合侧栏与交互**：在 Figma 编辑器左侧导航栏新增独立 `π` 入口（与 Figma 原生 Agents 面板分离、互不干扰），跟随浅色／深色主题自适应。
- **会话历史与项目工作区**：使用隔离的会话目录，关闭重启后自动恢复最近会话；顶栏支持会话内联重命名、历史会话切换与项目文件夹工作区切换；输入框支持 `/` 斜杠指令模糊补全（含项目技能、全局技能与 `/compact`、`/name`、`/new`、`/clear` 内置指令）。
- **模型、推理档位与订阅额度**：底部紧凑图标化状态栏显示当前模型、推理档位、上下文占用环形进度与订阅额度窗口（含详情弹层）。
- **4K 生成图原件与高速写回**：聊天卡片展示高清原图预览并支持 100% 原图灯箱查看、`Ctrl+C`（`CF_HDROP` 文件剪贴板秒贴）与原生 Shell 拖拽入画布，避免大图粘贴卡顿。
- **原生 Figwright 画布读写**：内嵌 Pi 可直接通过宿主通道对可编辑 Design 文件读取页面目录与执行受控创建／修改，无需单独安装插件。

### 2. 固定简体中文界面
- 通过轻量增量文本映射（`dist/pigma-zh.js`）与本地外壳汉化，覆盖 Pigma 窗口外壳、主页、设置页与 Figma Design 常用导航、属性栏、右键菜单、图片工具栏与原生 Agents 入口。
- 严格跳过文件名、图层名、页面名、聊天内容、输入框与 Ligma 内部钩子词，不破坏用户内容与上游功能。

### 3. 图片工具栏整合自用图片工具
- 在全部可编辑 Design 文件（不限 Free 项目）的图片工具栏末尾追加「工具箱」按钮，展开 7 项带图标横向工具条；多选纯图片且 Figma 隐藏原生栏时，在底栏上方自动弹出兜底条。
- **5 项原生零弹窗工具**（非破坏性输出到原图右侧 `+40px`，保留原图与选区，支持单活跃任务锁与切页保护）：
  - **白底抠图**：泛洪保洞去白底并自动裁边。
  - **特效抠图**：UnMult 自动／黑底／白底去底与裁边（会话内记住参数）。
  - **图标拆分**：支持透明底与均匀白底合图拆散图，并提供视觉对齐／等比撑满／技能裁切统一尺寸副本；非白底不透明合图提示先使用工具栏「移除背景」。
  - **反相**：保留 Alpha 与原尺寸的颜色反相。
  - **描边**：可调线宽、颜色与不透明度的外描边（会话内记住参数）。
- **2 项同级内置插件入口**（内置产物位于 `src-tauri/bundled-image-tools/`，若已导入同 ID 本地开发插件则优先运行本地版）：
  - **镂空**：单选图片一键直达 `720×720` 点选去镂空大图编辑器。
  - **九宫格**：一键启动 Power-Slice 九宫格插件（兼容 Pigma 无 `pluginId` 控制台宿主与官方 Figma 双端数据读写）。

## 从源码构建（Windows）

环境依赖：[Rust](https://rustup.rs)（stable）、[Node.js](https://nodejs.org/)、Visual Studio C++ 生成工具（MSVC）以及 [ONNX Runtime](https://github.com/pykeio/ort) 静态库（同上游 Ligma 要求，见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)）。

```powershell
npm install
npm run dev    # 开发调试运行
npm run build  # 构建 Release 安装包
```

> 若需替换内置图片工具产物，可在构建前设置环境变量 `PIGMA_IMAGE_TOOLS_DIR` 指向包含 `matting-core.js`、`image-matting-code.js`、`image-matting-ui.html`、`nine-slice-code.js`、`nine-slice-ui.html` 的目录，或直接放入 `src-tauri/gen/pigma-image-tools/`；未指定时默认使用仓库内随附的 `src-tauri/bundled-image-tools/`。

## 致谢与许可证

- 上游项目：**[Ligma](https://github.com/trelakor/ligma)** by [trelakor](https://github.com/trelakor)（MIT License）。
- 本项目继续采用 **[MIT License](LICENSE)** 开源发布，与 Figma 或 Discord 无关联。
- 第三方开源组件声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
