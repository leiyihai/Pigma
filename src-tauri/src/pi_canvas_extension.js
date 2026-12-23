import { Type } from 'typebox';

const step = Type.Object({
  kind: Type.Union(['frame', 'section', 'rectangle', 'text', 'update'].map(kind => Type.Literal(kind))),
  ref: Type.Optional(Type.String({ description: 'Name a created container for later steps in this call.' })),
  parentRef: Type.Optional(Type.String()),
  parentId: Type.Optional(Type.String({ description: 'Existing container in the authorized page. Omit for top level.' })),
  nodeId: Type.Optional(Type.String({ description: 'Existing layer ID for update.' })),
  name: Type.Optional(Type.String()),
  x: Type.Optional(Type.Number()), y: Type.Optional(Type.Number()),
  width: Type.Optional(Type.Number()), height: Type.Optional(Type.Number()),
  fill: Type.Optional(Type.String({ description: 'Solid #RRGGBB fill.' })),
  text: Type.Optional(Type.String()),
  fontSize: Type.Optional(Type.Number()),
  cornerRadius: Type.Optional(Type.Number()),
}, { additionalProperties: false });

// The embedded host alone handles this tagged request; normal terminal dialogs still cancel
export default function (pi) {
  pi.registerTool({
    name: 'figwright_canvas',
    label: 'Figwright 画布',
    description: 'Ligma 原生 Figwright：inspect 核对本轮文件、页面与写入授权；read 读取绑定页的结构；apply 批量创建框架、分区、矩形、文字，或更新该页已有节点。不能切文件或改投页面。',
    promptSnippet: '用原生 Figwright 读取并按用户授权编辑 Ligma 画布。',
    promptGuidelines: [
      '在内嵌 Pi 面板处理 Figma 任务时，使用 figwright_canvas；不要启动 Figma 插件或通过 shell 调用其他桥接。',
      '先 inspect 核对目标和授权；没有 writeTarget 就不写。apply 后用 read 核对本次修改。',
      '遇到拒绝或未知写入结果时，不重试、不调用替代工具；告诉用户原因，以及 confirmed 中已确认的改动。',
    ],
    parameters: Type.Object({
      operation: Type.Union([Type.Literal('inspect'), Type.Literal('read'), Type.Literal('apply')]),
      operations: Type.Optional(Type.Array(step, { minItems: 1, maxItems: 32 })),
    }, { additionalProperties: false }),
    executionMode: 'sequential',
    async execute(_id, params, signal, _onUpdate, ctx) {
      const value = await ctx.ui.input('myfigma:canvas:1', JSON.stringify(params), { signal });
      return {
        content: [{ type: 'text', text: value ?? '{"ok":false,"error":"原生 Figwright 请求已取消。"}' }],
        details: {},
      };
    },
  });
  pi.registerTool({
    name: 'publish_generated_image',
    label: '交付生成图原件',
    description: '交付本轮生成、已落盘且位于项目工作区的 PNG/JPEG/WebP/GIF 原图。Pigma 只保存局部预览与原件引用。不要交付输入参考图、旧素材或 URL。',
    promptSnippet: '为本轮已写入项目的生成图登记原件，供用户按原分辨率浏览、复制或保存。',
    promptGuidelines: [
      '每张本轮最终生成的图片落盘后，用 publish_generated_image 交付原件；不要再为同一张图单独输出缩略图或只贴 Markdown 路径。',
    ],
    parameters: Type.Object({ path: Type.String({ description: '本轮原图片文件的项目相对路径。' }) }, { additionalProperties: false }),
    executionMode: 'sequential',
    async execute(_id, params, signal, _onUpdate, ctx) {
      const payload = await ctx.ui.input('pigma:image:1', params.path, { signal });
      const result = JSON.parse(payload ?? '{"ok":false,"error":"原件登记已取消。"}');
      const text = result.ok ? `原图已交付：${result.width} × ${result.height}。请勿重复发送缩略图。` : result.error;
      return {
        content: [{ type: 'text', text }],
        details: result.ok ? { pigmaOriginal: result.token } : {},
      };
    },
  });
}
