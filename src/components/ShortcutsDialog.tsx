import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: '文件与标签',
    items: [
      ['Ctrl + T / Ctrl + Q', '新建查询'],
      ['Ctrl + Shift + T', '重开最近关闭的标签'],
      ['Ctrl + W', '关闭当前标签'],
      ['Ctrl + Shift + W', '关闭全部标签'],
      ['Ctrl + Tab / Ctrl + Shift + Tab', '切换到下 / 上一个标签'],
      ['Ctrl + 1 … 9', '跳到第 N 个标签'],
      ['中键点击标签', '关闭该标签'],
      ['拖动标签', '调整顺序'],
      ['双击标签栏空白', '新建查询'],
      ['Ctrl + N', '新建连接'],
    ],
  },
  {
    title: '查询编辑',
    items: [
      ['Ctrl + Enter', '执行（有选区时只执行选区）'],
      ['Ctrl + F', '查找 / 替换'],
      ['Ctrl + Shift + F', '格式化 SQL（查询标签）'],
      ['Ctrl + Shift + F', '库内查找（非查询标签）'],
      ['Ctrl + Shift + S', '打开代码段'],
      ['Ctrl + I', 'AI 助手'],
      ['Ctrl + Z / Ctrl + Y', '撤销 / 重做'],
      ['Tab / Shift + Tab', '缩进 / 反缩进'],
    ],
  },
  {
    title: '数据网格',
    items: [
      ['方向键', '移动当前单元格'],
      ['Shift + 方向键', '扩展选区'],
      ['Ctrl + C', '复制选区（无选区时复制整行）'],
      ['Ctrl + A', '全选'],
      ['Enter / F2', '编辑当前单元格'],
      ['Delete', '删除当前行'],
      ['Home / End', '跳到行首 / 行尾'],
      ['PageUp / PageDown', '翻页'],
      ['Ctrl + 滚轮', '缩放网格字号'],
      ['Ctrl + 0', '重置缩放'],
      ['双击单元格', '打开查看器（只读时）'],
      ['右键列头', '显示 / 隐藏列'],
      ['拖动列头边界', '调整列宽；双击自适应'],
    ],
  },
  {
    title: '通用',
    items: [
      ['F5 / Ctrl + R', '刷新（数据页刷新数据 / 查询页重跑）'],
      ['F8', '信息窗格开关'],
      ['F11', '专注模式（隐藏侧栏 / 标签栏 / 状态栏）'],
      ['Ctrl + ,', '工具 → 选项'],
      ['Esc', '关闭对话框'],
      ['Alt + F / V / T / H', '打开菜单'],
      ['Tab / Shift + Tab', '对话框内循环焦点'],
    ],
  },
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useDialogKeys(onClose);
  return (
    <div className="dialog-overlay" onMouseDown={onClose}>
      <div className="dialog shortcuts-modal" ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>键盘快捷键</span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="dialog-body shortcuts-body">
          {GROUPS.map((g) => (
            <div key={g.title} className="sc-group">
              <div className="sc-title">{g.title}</div>
              {g.items.map(([k, d]) => (
                <div key={`${k}-${d}`} className="sc-row">
                  <kbd>{k}</kbd>
                  <span>{d}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="dialog-footer">
          <span className="spacer" />
          <button className="primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
