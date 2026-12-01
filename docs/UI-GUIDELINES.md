# DB Studio UI 规范

> 目标：**Navicat 17 的信息架构与操作密度 + 现代桌面视觉语言**。  
> 对标交互、布局、信息层级，不复制 Navicat 的图标、位图、专有文案。

## 1. 设计原则

1. **信息优先**：先保证对象树、数据网格、SQL 编辑器的信息密度，再谈装饰。
2. **桌面习惯**：右键菜单、双击打开、拖拽排序、键盘导航、焦点陷阱。
3. **三平台一致**：颜色、间距、图标、滚动条不因平台漂移；macOS 菜单/标题栏走原生。
4. **状态完整**：任何区域都要有 hover / active / focus / disabled / loading / empty / error。
5. **危险操作可逆**：删除、覆盖、同步、还原必须二次确认，优先“预览 SQL → 执行”。

## 2. Token

所有颜色、间距、圆角、阴影、字号必须走 `src/styles/tokens.css`。

### 尺寸

| Token | 值 | 用途 |
|---|---|---|
| `--ui-space-1..7` | 2 / 4 / 6 / 8 / 12 / 16 / 24 | 间距 |
| `--ui-radius-sm/md/lg` | 3 / 5 / 8 | 圆角 |
| `--ui-control-sm/md/lg` | 24 / 28 / 32 | 控件高度 |
| `--ui-row-compact/normal/comfortable` | 24 / 26 / 30 | 表格行高 |
| `--h-titlebar/menubar/tabbar/toolbar/statusbar` | 34 / 28 / 34 / 56 / 26 | 外壳高度 |

### 字体

| Token | 值 |
|---|---|
| `--ui-font-ui` | 12px |
| `--ui-font-ui-lg` | 13px |
| `--ui-font-mono` | 12px |
| `--ui-font-title` | 15px |
| `--ui-font-dialog-title` | 14px |

### 颜色

使用语义 token，禁止在组件里写死 hex/rgba：

```
--ui-bg-canvas / surface / elevated / sunken
--ui-border-subtle / default / strong
--ui-text-primary / secondary / tertiary / disabled / inverse
--ui-accent / accent-hover / accent-subtle / focus-ring
--ui-success / warning / danger / info
--ui-selection / row-odd / row-hover / row-selected
--ui-grid-line / head-top / head-bottom
```

### 图标

| 场景 | 尺寸 | 风格 |
|---|---|---|
| 菜单 | 13px | 单色 |
| 对象树 | 13–16px | 彩色类型图标 |
| 工具栏 | 18–20px | 单色 |
| 空状态 | 28–32px | 单色弱化 |

## 3. 布局

```
TitleBar：产品 / 面包屑 / 连接状态
MenuBar：文件 编辑 查看 收藏 工具 窗口 帮助
GlobalToolbar：连接 | 查询 | 对象 | 迁移 | 工具 | 视图
Body：
  Sidebar（连接 / 收藏 tab）
  Main（TabBar + 局部 Toolbar + 内容）
  InfoPane（信息 / DDL / 数据）
StatusBar：连接 / 库表 / 行数 / 耗时 / 编码 / 标签数
```

规则：

- 全局动作放 `GlobalToolbar`，页面动作放视图内 `.toolbar`。
- 侧栏宽度默认 272px，可拖拽 220–560px。
- 信息窗格默认 300px，可拖拽 240–560px。
- 专注模式隐藏标题栏、菜单、全局工具栏、侧栏、标签栏、状态栏。

## 4. 组件约定

### 按钮

- 默认高度 28px，圆角 5px。
- 主操作使用 `.primary`，危险操作使用 `.danger`。
- 工具栏按钮：图标在上、文字在下，高度 40px。
- 图标按钮必须有 `title` 或 `aria-label`。

### 输入框

- 高度 28px，背景 `--bg-3`，聚焦时 `box-shadow: 0 0 0 3px var(--ui-accent-subtle)`。
- 表单字段必须有 label；错误信息放在字段下方。

### 对话框

- 统一结构：`modal-head` / `modal-body` / `modal-foot`。
- 宽度：S 520 / M 760 / L 920。
- 最大高度 88vh，body 可滚动，footer 固定。
- Esc 关闭，Enter 确认，Tab 焦点陷阱。
- 危险操作按钮使用红色，并在文案中说明后果。

### 数据网格

- 表头 38px，两行：列名 + 类型。
- 行高默认 26px，可在选项里调整。
- 行号列 sticky；表头 sticky。
- 单元格状态：hover / selected / focused / editing / null / numeric / blob / json。
- 空状态：图标 + 标题 + 操作提示。

### 对象树

- 行高 26px，圆角 3px。
- 连接行：状态点 + 颜色条 + 类型徽标 + 名称 + 主机。
- 表节点：类型图标 + 名称 + 引擎 badge + 行数。
- 支持搜索、类型筛选 chips、全部展开/折叠、键盘导航、右键菜单。

## 5. 交互检查清单

- [ ] 所有可点击元素有 hover / active / focus-visible
- [ ] 所有对话框支持 Esc / Enter / Tab 焦点陷阱
- [ ] 对象树、网格、菜单、标签栏全键盘可达
- [ ] 危险操作有二次确认
- [ ] 加载中显示进度条或 skeleton
- [ ] 空数据有明确文案和下一步操作
- [ ] 错误信息可复制、可关闭
- [ ] 关闭窗口前有未保存 SQL 确认

## 6. 平台

| 平台 | 要求 |
|---|---|
| Windows | 高 DPI 边框清晰；WebView2 字体正常；自定义标题栏 |
| macOS | 原生菜单栏；标题栏红绿灯留白；overlay 滚动条 |
| Linux | 无原生 `confirm()` / `alert()`；剪贴板走插件；WebKitGTK 字体回退 |

## 7. 验收

- `npm run check` 全绿
- 浅色 / 深色主题都完整
- 1280 / 1440 / 1920 宽度下无横向溢出
- 10k 行网格 60fps
- 5k 节点对象树不卡顿
- 关键页面截图对比无意外 diff
