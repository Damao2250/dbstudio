/**
 * 对象树分组定义。
 *
 * 侧边栏的「类型筛选」和「选项 → 对象树 → 默认显示的类型」共用这一份，
 * 避免两处各写一份导致新增对象类型时漏改。
 */

export interface ObjectGroup {
  kind: string;
  label: string;
  icon: string;
}

/** 顺序即展示顺序 */
export const OBJECT_GROUPS: ObjectGroup[] = [
  { kind: 'table', label: '表', icon: 'table' },
  { kind: 'view', label: '视图', icon: 'eye' },
  { kind: 'function', label: '函数', icon: 'function' },
  { kind: 'procedure', label: '存储过程', icon: 'procedure' },
  { kind: 'trigger', label: '触发器', icon: 'trigger' },
  { kind: 'event', label: '事件', icon: 'event' },
  { kind: 'sequence', label: '序列', icon: 'key' },
  { kind: 'package', label: '包', icon: 'procedure' },
  { kind: 'type', label: '类型', icon: 'design' },
  { kind: 'tablespace', label: '表空间', icon: 'database' },
  { kind: 'extension', label: '扩展', icon: 'grid' },
  { kind: 'recyclebin', label: '回收站', icon: 'trash' },
  { kind: 'index', label: '索引', icon: 'grid' },
];

export const OBJECT_KINDS: string[] = OBJECT_GROUPS.map((g) => g.kind);
