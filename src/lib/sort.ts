/** 单列排序方向 */
export type SortDir = 'ASC' | 'DESC';

/**
 * 解析后端返回的 `orderBy` SQL 片段成「列名 -> 方向」映射。
 *
 * 输入形如 `` `a` ASC, `b` DESC `` 或 `"a" ASC` 或 `a DESC`。
 *
 * 为什么不能直接用 `orderBy.includes(name)`：
 *  1. 子串匹配会让 `id` 命中 `order_id`；
 *  2. `/ASC/i.test(orderBy)` 是整串匹配，多列排序时所有列都会显示成升序。
 */
export function parseOrderBy(orderBy: string | undefined | null): Map<string, SortDir> {
  const m = new Map<string, SortDir>();
  if (!orderBy) return m;
  for (const part of orderBy.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const mm = t.match(/^(.+?)\s+(ASC|DESC)$/i);
    if (!mm) continue;
    const name = unquoteIdent(mm[1].trim());
    m.set(name, mm[2].toUpperCase() as SortDir);
  }
  return m;
}

/** 去掉标识符引号：`a` / "a" / [a] */
export function unquoteIdent(s: string): string {
  if (s.length < 2) return s;
  const first = s[0];
  const last = s[s.length - 1];
  if ((first === '`' && last === '`') || (first === '"' && last === '"')) {
    const q = first;
    return s.slice(1, -1).split(q + q).join(q);
  }
  if (first === '[' && last === ']') return s.slice(1, -1);
  return s;
}

/**
 * 在现有排序基础上应用一次点击。
 *
 * @param current  当前 orderBy 片段
 * @param column   被点击的列名（未加引号）
 * @param quote    标识符引用函数
 * @param additive true = Ctrl/Shift 点击，追加/切换多列
 */
export function toggleSort(
  current: string,
  column: string,
  quote: (name: string) => string,
  additive: boolean,
): string {
  const q = quote(column);
  const asc = `${q} ASC`;
  const desc = `${q} DESC`;
  const parts = current
    ? current.split(',').map((x) => x.trim()).filter(Boolean)
    : [];

  if (!additive) {
    // 单列：在升 / 降之间切换
    return parts.includes(asc) ? desc : asc;
  }

  // 多列：升 -> 降 -> 移除 -> 追加
  if (parts.includes(asc)) {
    return parts.map((x) => (x === asc ? desc : x)).join(', ');
  }
  if (parts.includes(desc)) {
    return parts.filter((x) => x !== desc).join(', ');
  }
  return [...parts, asc].join(', ');
}
