// Pigma's own labels. Do not run any code from third-party localization packages.
(() => {
  if (window !== window.top) return;
  const isFigma = location.origin === 'https://www.figma.com';
  const isLocal = ['http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost'].includes(location.origin);
  if (!isFigma && !isLocal) return;

  // Keep Ligma internal hook words untouched: "Free" (ai_actions.rs) and "Pencil" (lasso.rs)
  const labels = new Map(Object.entries({
    // Navigation, sidebar & tabs
    File: '文件', Agents: '智能助手', Assets: '资源', Tools: '工具', Variables: '变量',
    Layers: '图层', Pages: '页面', Design: '设计', Prototype: '原型', Inspect: '检查',
    'Dev Mode': '开发模式', Share: '分享', Export: '导出', Present: '演示', Preview: '预览',
    'Quick actions': '快速操作', 'Quick actions...': '快速操作…', 'Quick actions…': '快速操作…',
    'Actions...': '操作…', 'Actions…': '操作…',

    // Properties panel (right sidebar)
    Properties: '属性', Position: '位置', Alignment: '对齐', Layout: '布局', Dimensions: '尺寸',
    'Auto layout': '自动布局', Resizing: '尺寸调整', Constraints: '约束', Appearance: '外观',
    Fill: '填充', Stroke: '描边', Effects: '效果', Typography: '排版', 'Corner radius': '圆角半径',
    Width: '宽度', Height: '高度', Opacity: '不透明度', Rotation: '旋转',
    Color: '颜色', 'Selection colors': '所选颜色', 'Blend mode': '混合模式',
    'Pass through': '穿透', Normal: '正常',
    Darken: '变暗', Multiply: '正片叠底', 'Plus darker': '更暗', 'Linear burn': '线性加深', 'Color burn': '颜色加深', 'Darker color': '深色',
    Lighten: '变亮', Screen: '滤色', 'Plus lighter': '更亮', 'Linear dodge': '线性减淡', 'Color dodge': '颜色减淡', 'Lighter color': '浅色',
    Overlay: '叠加', 'Soft light': '柔光', 'Hard light': '强光',
    Difference: '差值', Exclusion: '排除',
    Hue: '色相', Saturation: '饱和度', Luminosity: '明度',
    'Clip content': '裁剪内容', Flow: '流向', Gap: '间距', Padding: '内边距',
    Horizontal: '水平', Vertical: '垂直', Wrap: '换行', Grid: '网格',
    Hug: '适应内容', 'Hug contents': '适应内容', Fixed: '固定', 'Fill container': '填充容器',
    Solid: '纯色', Gradient: '渐变', Linear: '线性渐变', Radial: '径向渐变', Angular: '角度渐变', Diamond: '菱形渐变',
    Pattern: '图案', Noise: '噪点', Texture: '纹理', Mesh: '网格渐变',
    Image: '图片', Video: '视频', Inside: '内部', Center: '居中', Outside: '外部',
    'On this page': '当前页面', 'Document colors': '文档颜色', 'Used in this file': '本文件使用',
    'Show/hide': '显示/隐藏', Eyedropper: '吸管', 'Pick color': '拾取颜色', 'Color picker': '拾色器',
    'Create style': '创建样式', 'Create variable': '创建变量', 'Detach style': '分离样式', 'Detach variable': '分离变量',
    'Edit style': '编辑样式', 'Local styles': '本地样式', 'Local variables': '本地变量',
    'Styles and variables': '样式和变量', 'Check color contrast': '检查色彩对比度', 'Color contrast': '色彩对比度',
    'Flip gradient': '翻转渐变', 'Rotate gradient': '旋转渐变', Stops: '色标',
    'Upload from computer': '从电脑上传', 'Choose image': '选择图片', 'Replace image': '替换图片',
    Fit: '适应', Tile: '平铺', Mono: '单色', Duo: '双色', Multi: '多色',
    'Noise size': '噪点大小', Density: '密度', 'Clip to shape': '裁剪至形状',
    'Individual strokes': '独立描边', 'Drop shadow': '投影', 'Inner shadow': '内阴影',
    'Layer blur': '图层模糊', 'Background blur': '背景模糊', 'Layout grid': '布局网格',
    Weight: '字重', Size: '字号', 'Line height': '行高', 'Letter spacing': '字间距',
    'Paragraph spacing': '段间距', Left: '左对齐', Right: '右对齐', Top: '顶对齐', Bottom: '底对齐',
    Scale: '缩放', 'Left and right': '左右固定', 'Top and bottom': '上下固定',
    Suffix: '后缀', Page: '页面', Background: '背景', Styles: '样式',
    'Click + to replace mixed content': '点击 + 以替换混合内容',
    'Return to instance': '返回实例',

    // Tools & node types
    Move: '移动', Frame: '框架', Group: '编组', Component: '组件', Instance: '实例',
    Rectangle: '矩形', Ellipse: '椭圆', Line: '直线', Arrow: '箭头', Polygon: '多边形', Star: '星形',
    Pen: '钢笔', Text: '文字', Hand: '抓手', Comment: '评论', Section: '分区', Slice: '切片',
    Boolean: '布尔运算',

    // Image fill mode & adjustment sliders (adjustments.rs & color_adjustments.js match both EN/ZH)
    Custom: '自定义', Exposure: '曝光', Contrast: '对比度', Temperature: '色温', Tint: '色调',
    Highlights: '高光', Shadows: '阴影',
    // Image action bar (Figma + Ligma)
    Crop: '裁剪', 'Crop image': '裁剪图片',
    'Copy adjustments': '复制调整', 'Paste adjustments': '粘贴调整',
    'Select object': '选择对象', 'Select objects': '选择对象',
    'Remove background': '移除背景', 'Remove backgrounds': '移除背景',
    Vectorize: '矢量化', Heal: '修复', 'Spot healing': '局部修复', Upscale: '放大增强',
    'Place 3D model': '放置 3D 模型', 'Place 3D models': '放置 3D 模型',

    // Top menus & context menus (canvas, layer, page)
    Edit: '编辑', View: '视图', Object: '对象', Vector: '矢量', Arrange: '排列',
    Preferences: '偏好设置', Help: '帮助', Plugins: '插件', Widgets: '小组件',
    Cut: '剪切', Copy: '复制', Paste: '粘贴', 'Paste here': '粘贴到此处',
    'Paste to replace': '粘贴以替换', 'Paste over selection': '粘贴到所选内容上方',
    'Copy/Paste as': '复制/粘贴为', 'Copy properties': '复制属性', 'Paste properties': '粘贴属性',
    'Copy link': '复制链接', 'Copy as PNG': '复制为 PNG', 'Copy as SVG': '复制为 SVG',
    'Copy as CSS': '复制为 CSS', 'Copy as text': '复制为文本',
    Duplicate: '创建副本', Delete: '删除', Rename: '重命名', Undo: '撤销', Redo: '重做',
    'Select all': '全选', 'Select layer': '选择图层',
    'Show/Hide UI': '显示/隐藏界面', 'Show/Hide comments': '显示/隐藏评论',
    'Show/Hide rulers': '显示/隐藏标尺', 'Show/Hide layout grids': '显示/隐藏布局网格',
    'Show/Hide slices': '显示/隐藏切片', 'Cursor chat': '光标聊天',
    'Build this with code': '用代码构建', 'Add motion': '添加动效', 'Move to page': '移动到页面',
    'Bring to front': '置于顶层', 'Bring forward': '上移一层',
    'Send backward': '下移一层', 'Send to back': '置于底层',
    'Group selection': '编组所选内容', Ungroup: '取消编组',
    'Frame selection': '用框架包裹所选内容', 'Remove frame': '移除框架',
    Flatten: '拼合', 'Outline stroke': '轮廓化描边', 'Use as mask': '用作蒙版',
    Union: '并集', 'Union selection': '联合所选内容',
    Subtract: '减去顶层', 'Subtract selection': '减去顶层所选内容',
    Intersect: '交集', 'Intersect selection': '相交所选内容',
    Exclude: '排除重叠', 'Exclude selection': '排除重叠所选内容',
    'Set as thumbnail': '设为缩略图',
    'Add auto layout': '添加自动布局', 'Remove auto layout': '移除自动布局',
    'Create component': '创建组件', 'Create multiple components': '创建多个组件',
    'Create component set': '创建组件集', 'Detach instance': '分离实例',
    'Change variant': '切换变体', 'Reset instance': '重置实例',
    'Main component': '主组件', 'Restore main component': '恢复主组件',
    'Push changes to main component': '将更改推送至主组件',
    'Edit object': '编辑对象', 'Edit objects': '编辑对象',
    'Wrap in new section': '用新分区包裹',
    'Reset all changes': '重置所有更改', 'Go to main component': '前往主组件',
    'Show/Hide': '显示/隐藏', 'Lock/Unlock': '锁定/解锁',
    'Flip horizontal': '水平翻转', 'Flip vertical': '垂直翻转', 'Rotate 90°': '旋转 90°',
    'Copy link to page': '复制页面链接', 'Rename page': '重命名页面',
    'Duplicate page': '创建页面副本', 'Move up': '上移', 'Move down': '下移',
    'Delete page': '删除页面', 'Add new page': '新建页面',
    // File title dropdown menu
    'Show version history': '查看历史版本', Library: '组件库', Libraries: '组件库',
    'Export...': '导出…', 'Export…': '导出…',
    'Copy current page to Figma Slides...': '将当前页面复制到 Figma Slides…',
    'Copy current page to Figma Slides…': '将当前页面复制到 Figma Slides…',
    'Add to sidebar': '添加到侧边栏', 'Remove from sidebar': '从侧边栏移除',
    'Create branch...': '创建分支…', 'Create branch…': '创建分支…',
    'File color profile': '文件色彩配置文件', 'Color profile': '色彩配置文件',
    'Move file...': '移动文件…', 'Move file…': '移动文件…',
    'Move to trash': '移到回收站', 'Save local copy...': '保存本地副本…',
    'Save to version history...': '保存到历史版本…', 'Publish library...': '发布组件库…',
    'Export frames to PDF...': '将框架导出为 PDF…', 'Place image...': '置入图片…',

    // Share, export, rename & insert dialogs
    'Invite people': '邀请成员', 'Export settings': '导出设置', 'Add export setting': '添加导出设置',
    'Share this file': '分享此文件', 'Link access': '链接访问权限',
    'Anyone with the link': '获得链接的任何人', 'Only invited people': '仅受邀人员',
    'Can view': '可查看', 'Can edit': '可编辑', Invite: '邀请', Close: '关闭',
    Cancel: '取消', Done: '完成', Apply: '应用', Save: '保存',
    'Replace with': '替换为', 'Rename to': '重命名为', 'Match (optional)': '匹配内容（可选）',
    'Current match': '当前匹配', 'Current name': '当前名称',
    'Number ↑': '编号 ↑', 'Number ↓': '编号 ↓',
    'Start ascending from': '递增起始值', 'Start descending from': '递减起始值',
    'Learn more': '了解更多',
    'All libraries': '全部组件库', 'Swap instance': '替换实例', Insert: '插入',

    // Native Agents panel
    'New chat': '新建对话', Shared: '共享', "What's next?": '接下来想做什么？',
    'Tidy and polish': '整理和润色', 'Generate designs': '生成设计', 'Build with code': '用代码构建',
    'Create plugins and shaders': '创建插件和着色器', 'Try using skills': '试用技能', New: '新功能',
    'Attach a Figma file as a reference': '附加 Figma 文件作为参考',

    // Pigma shell, Home & Settings
    Settings: '设置', General: '常规', Home: '主页', All: '全部', Recents: '最近使用',
    Starred: '已加星标', 'Suggested projects': '推荐项目', 'Shared with you': '与我共享',
    Drafts: '草稿', Trash: '回收站', Search: '搜索', Community: '社区',
    'Saved from Community': '社区收藏', 'Add account': '添加账号', 'Change theme': '切换主题',
    'System theme': '跟随系统', 'Log out': '退出登录', 'Sign out': '退出登录',
    "Figma's file browser": 'Figma 文件浏览器',
    'No starred files': '暂无星标文件', 'No drafts': '暂无草稿',
    'Press S on a file, or click the star on its preview, to keep it here': '选中文件按 S，或点击预览上的星标，即可固定到这里',
    'Files you make outside a project stay here until you move them': '未归入项目的文件会保留在这里，直到你移动它们',
    'New design file': '新建设计文件', 'New FigJam': '新建 FigJam',
    Open: '打开', 'Open in new tab': '在新标签页中打开', 'Move to Trash': '移到回收站',
    Restore: '恢复', Star: '加星标', Unstar: '取消星标',
    // Home account settings modal (Account / Community / Notifications / Security)
    Account: '账号', Security: '安全', 'Change photo': '更换头像',
    Name: '名称', 'Change name': '修改名称', Email: '邮箱', 'Change email': '修改邮箱',
    Role: '角色', Other: '其他', 'Not set': '未设置', 'Change role': '修改角色',
    'Change language': '修改语言', Theme: '主题',
    "Figma's own pages, files and emails. Home stays in English": '用于 Figma 官网页面、文件与邮件通知',
    'Delete account': '删除账号',
    'Your files, drafts and Community profile go with it. Figma asks you to confirm in its own settings': '你的文件、草稿和社区主页将一并删除，需在 Figma 设置中确认',
    'Delete in Figma': '前往 Figma 删除', 'Manage in Figma': '前往 Figma 管理',
    'Set up in Figma': '前往 Figma 设置', 'Not verified yet': '尚未验证',
    'Send link again': '重新发送验证链接', 'What kind of work do you do?': '你从事哪类工作？',
    'Your role': '你的职业角色', 'Try again': '重试',
    'Community profile': '社区主页', Profile: '主页', 'None yet': '暂无',
    'Go to Community': '前往社区', 'Display name': '显示名称',
    "Your account's name, from Account": '与账号名称保持一致',
    'Unique handle': '唯一用户名', 'Change handle': '修改用户名',
    'Public profile': '公开主页', 'View profile': '查看主页', Connections: '关联账号',
    'Profile connections': '主页关联', 'Delete public profile': '删除公开主页',
    'Your published resources are removed from Community': '已发布的社区资源将被移除',
    'Send notifications by email': '通过邮件接收通知',
    "You'll still get emails about your account and billing": '账号与账单相关邮件仍会发送',
    Inbox: '收件箱', 'Open the inbox': '打开收件箱',
    'The bell at the top of the sidebar has every comment, mention, invite and request as it arrives': '侧边栏顶部的铃铛图标会实时显示评论、提及、邀请与申请',
    'Sign in': '登录安全', Password: '密码', 'Current password': '当前密码',
    'New password': '新密码', 'At least 8 characters': '至少 8 个字符',
    'Forgot your password?': '忘记密码？', 'Change password': '修改密码',
    'Two-factor authentication': '双重验证', On: '已开启', Off: '未开启',
    "Where you're signed in": '已登录设备', 'Sign out everywhere else': '退出其他所有设备',
    "Sign out of any session you don't recognize": '如果发现陌生登录设备，请立即退出',
    'This device': '当前设备', 'Unknown device': '未知设备', Now: '当前在线',
    'Personal access tokens': '个人访问令牌', 'Generate new token': '生成新令牌',
    'Generate token': '生成令牌', 'Token name': '令牌名称', "What it's for": '用途说明',
    Expires: '有效期', 'Never expires': '永不过期', 'No tokens': '暂无令牌', Revoke: '撤销',
    "Copy your new token now. Figma won't show it again": '请立即复制新令牌，关闭后将不再显示',
    'Connected apps': '已连接应用', 'No apps': '暂无已连接应用', 'Revoke access': '撤销访问权限',
    "These apps can reach your Figma files for you. Remove any you don't expect": '这些应用可以访问你的 Figma 文件，请移除不再需要的应用',
    'New tab': '新建标签页', 'Close tab': '关闭标签页', 'App Icon': '应用图标',
    'Tabs & Memory': '标签页与内存', Editor: '编辑器', Toolbar: '工具栏', Images: '图片',
    'What’s New': '新功能', "What's New": '新功能', About: '关于',
    'Color scheme': '配色方案', 'Interface scale': '界面缩放', 'Interface font': '界面字体',
    'Dark mode': '深色模式', 'App icon': '应用图标', 'Open on': '启动时打开', 'Opens on': '启动时打开',
    'Use system': '跟随系统', System: '系统', Light: '浅色', Dark: '深色', Language: '语言',
    'Loading…': '正在加载…', 'Loading your files': '正在加载文件',
    'Search settings': '搜索设置', 'Search settings…': '搜索设置…',
    'Search files, projects and actions': '搜索文件、项目和操作',
    'Show all': '显示全部', 'Show more': '显示更多',
    'Check for updates': '检查更新', 'Check for Updates': '检查更新', 'Copy version': '复制版本号',
    'Import plugin': '导入插件', 'Import…': '导入…', 'No plugins yet': '暂无插件',
    'Enable Discord Rich Presence': '启用 Discord 活动状态',
    'Paste a link': '粘贴链接', 'Open in Figma': '在 Figma 中打开',
    'Recently closed tabs': '最近关闭的标签页', 'Reopen closed tab': '重新打开已关闭的标签页',
    'Pin tab': '固定标签页', 'Unpin tab': '取消固定标签页', Reload: '重新加载',
    Font: '字体', Palette: '配色', Notifications: '通知', Interface: '界面', Themes: '主题',
    'Current icon': '当前图标', Tabs: '标签页', Memory: '内存', Code: '代码',
    'Image bar': '图片工具栏', Adjustments: '图像调整', '3D models': '3D 模型',
    'AI actions': 'AI 功能', Models: '模型', 'Left sidebar': '左侧栏', 'Actions menu': '操作菜单',
    'Development plugins': '开发插件', Updates: '更新', Smaller: '缩小', Larger: '放大',
    'Use the classic home page': '使用经典主页', 'Search in new tabs': '在新标签页中搜索',
    'Show Figma notifications': '显示 Figma 通知', 'Show after updates': '更新后显示新功能',
    'Reopen tabs from last time': '恢复上次打开的标签页', 'Preview tabs on hover': '悬停预览标签页',
    'Show last image while a tab reloads': '重新加载时显示上一张预览',
    'Use system title bar': '使用系统标题栏', 'Hide files by default': '默认隐藏文件',
    'Split view': '分屏视图', 'Share panels and toolbar': '共用面板和工具栏',
    'Put hidden tabs to sleep': '让隐藏的标签页进入休眠', 'After being hidden for': '隐藏多久后休眠',
    'Hidden tabs kept loaded': '保持加载的隐藏标签页', 'Limit hidden tabs kept loaded': '限制保持加载的隐藏标签页',
    'Game mode': '游戏模式', 'Show layer previews': '显示图层预览', 'Color frames': '为框架着色',
    'Tint rows': '为图层行着色', 'Icons only': '仅显示图标', 'Modes to switch between': '可切换的模式',
    'Lasso fill': '套索填充',
    'Copy as code without Dev Mode': '无需开发模式即可复制代码',
    'Copy and paste adjustments': '复制和粘贴图像调整',
    'Hide in free projects': '在免费项目中隐藏',
    'Show in the image bar': '在图片工具栏中显示', 'After Crop': '在裁剪工具之后',
    'Background model': '抠图模型', 'Object model': '对象识别模型',
    'Use BiRefNet instead of Vision': '使用 BiRefNet 而不是 Vision',
    'Photo upscale model': '照片放大模型', 'Illustration upscale model': '插画放大模型',
    'Fast upscale model': '快速放大模型', 'Import plugin from manifest': '从清单导入插件',
    'Show plugins': '显示插件', 'Show widgets': '显示小组件', 'Open on Plugins & widgets': '默认打开插件和小组件',
    'Show what you’re working on': '显示正在处理的内容', "Show what you're working on": '显示正在处理的内容',
    'Show where you are': '显示所在位置', 'Show file name': '显示文件名', 'Show selected tool': '显示当前工具',
    'Invites to files': '文件邀请', 'Ask me about join requests': '提示加入请求', 'Report a problem': '报告问题',
    'A new tab starts as search over the current tab, and opens what you pick': '在当前标签页上方搜索，选中结果后在新标签中打开',
    'Shows how a tab last looked': '显示标签页最近的画面',
    "Frees a hidden tab's memory. It reloads when selected.": '释放隐藏标签页的内存，选中后重新加载',
    'Past the limit, the oldest sleeps first': '超过上限时，最早隐藏的标签页先休眠',
    'The bar above a selected image shows names on hover': '选中图片后，悬停工具栏按钮时显示名称',
  }));

  const figmaProtected = [
    'script', 'style', 'noscript', 'svg', 'canvas', 'input', 'textarea', 'select', 'pre', 'code',
    '[contenteditable]', '[role="log"]', '[role="treeitem"]',
    '[data-testid="layer-row"]', '[data-testid="tree-grid-row-content"]',
    '[data-testid="chat-thread-row"]', '[data-testid*="message"]',
    '[data-testid*="file-name"]', '[data-testid*="node-name"]',
    '[data-testid*="object-row"]', '[data-testid*="page-row"]',
    '[class*="object_row--"]', '[class*="pages_panel--pageRow"]', '[class*="pages_panel--pageName"]',
    '[class*="filename_view--title"]', '[class*="font_picker"]',
    '[data-no-translate]', '[translate="no"]',
  ].join(',');

  const homeProtected = [
    'script', 'style', 'noscript', 'svg', 'canvas', 'input', 'textarea', 'select', 'pre', 'code',
    '[contenteditable]', '[data-no-translate]', '[translate="no"]',
    '[data-file-key]', '[data-project-id]', '.title', '.name', '.ptile-name',
    '.acct-name', '.acct-email', '.mem', '.team-name', '.row-name',
  ].join(',');

  const patterns = [
    [/^Rename ([\d,]+) layers?$/, (_, count) => `重命名 ${count} 个图层`],
    [/^([\d,]+) selected$/, (_, count) => `已选 ${count} 项`],
  ];

  const placeholderSelector = 'input[placeholder], textarea[placeholder], [contenteditable][data-placeholder]';

  function translateLabel(key) {
    const normalized = key.replace(/\u00a0/g, ' ');
    const exact = labels.get(normalized);
    if (exact) return exact;
    for (const [pattern, format] of patterns) {
      const match = pattern.exec(normalized);
      if (match) return format(...match);
    }
    return null;
  }

  function translateElementPlaceholders(el) {
    for (const attr of ['placeholder', 'data-placeholder']) {
      const cur = el.getAttribute(attr);
      if (!cur) continue;
      const key = cur.trim();
      const value = key && translateLabel(key);
      if (value && value !== key) el.setAttribute(attr, cur.replace(key, value));
    }
  }

  function translateTextNode(node, protectedSelector) {
    const parent = node.parentElement;
    if (!parent || parent.closest(protectedSelector)) return;
    const raw = node.data;
    const key = raw.trim();
    if (!key) return;
    const value = translateLabel(key);
    if (value && value !== key) {
      node.data = raw.replace(key, value);
    }
  }

  function walkRoot(root, protectedSelector, translateAttrs = false) {
    if (!root || !root.isConnected) return;
    if (root.nodeType === Node.TEXT_NODE) {
      translateTextNode(root, protectedSelector);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    if (root.matches(placeholderSelector)) translateElementPlaceholders(root);
    if (root.closest(protectedSelector)) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return node.matches(protectedSelector)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let current;
    while ((current = walker.nextNode())) {
      const raw = current.data;
      const key = raw.trim();
      if (!key) continue;
      const value = translateLabel(key);
      if (value && value !== key) {
        current.data = raw.replace(key, value);
      }
    }

    for (const el of root.querySelectorAll(placeholderSelector)) {
      translateElementPlaceholders(el);
    }
    if (translateAttrs) {
      const candidates = root.matches('[title]') ? [root, ...root.querySelectorAll('[title]')] : root.querySelectorAll('[title]');
      for (const el of candidates) {
        if (el.closest(protectedSelector)) continue;
        const raw = el.title;
        const key = raw.trim();
        const value = key && translateLabel(key);
        if (value && value !== key) el.title = raw.replace(key, value);
      }
    }
  }

  const dirty = new Set();
  let fullPass = true;
  let pending = false;

  const flush = () => {
    pending = false;
    const isHome = document.body?.dataset.pigmaShell === 'home';
    const localPage = isLocal || isHome;
    const designPage = isFigma && !isHome && /^\/(design|file)\//.test(location.pathname);
    if (!localPage && !designPage) {
      dirty.clear();
      return;
    }
    if (localPage) document.documentElement.lang = 'zh-CN';
    const selector = localPage ? homeProtected : figmaProtected;
    const translateAttrs = localPage;
    if (fullPass) {
      fullPass = false;
      dirty.clear();
      if (document.body) walkRoot(document.body, selector, translateAttrs);
      return;
    }
    const batch = [...dirty];
    dirty.clear();
    for (const node of batch) {
      walkRoot(node, selector, translateAttrs);
    }
  };

  const schedule = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(flush);
  };

  new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'characterData' || r.type === 'attributes') {
        dirty.add(r.target);
      } else {
        if (r.target === document || r.target === document.documentElement) {
          fullPass = true;
        }
        for (const added of r.addedNodes) {
          if (added.nodeType === Node.ELEMENT_NODE || added.nodeType === Node.TEXT_NODE) {
            dirty.add(added);
          }
        }
      }
    }
    if (fullPass || dirty.size > 0) schedule();
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['placeholder', 'data-placeholder'],
  });

  schedule();
})();
