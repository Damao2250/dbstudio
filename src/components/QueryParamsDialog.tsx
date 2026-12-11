import { useEffect, useMemo, useState } from 'react';
import { useUi } from '../lib/ui';
import type { ParamType, QueryParamValue } from '../lib/ui';
import { Icon } from './Icon';

const TYPES: { value: ParamType; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'text', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'null', label: 'NULL' },
];

/**
 * 查询参数填写框（Navicat 第 8 章「查询 → 参数」）。
 *
 * 由 `queryParamsDialog()` 驱动，渲染在 DialogHost 里。
 */
export function QueryParamsDialog() {
  const req = useUi((s) => s.queryParamsReq);
  const resolve = useUi((s) => s.resolveQueryParams);

  /** name → 当前输入 */
  const [values, setValues] = useState<Record<string, string>>({});
  const [types, setTypes] = useState<Record<string, ParamType>>({});

  // 每次打开重置：默认全部「自动」、空值
  useEffect(() => {
    if (!req) return;
    const v: Record<string, string> = {};
    const t: Record<string, ParamType> = {};
    for (const p of req.params) {
      v[p.name] = '';
      t[p.name] = 'auto';
    }
    setValues(v);
    setTypes(t);
  }, [req]);

  const rows = useMemo(() => req?.params ?? [], [req]);

  if (!req) return null;

  const setOne = (name: string, value: string) =>
    setValues((prev) => ({ ...prev, [name]: value }));
  const setType = (name: string, type: ParamType) =>
    setTypes((prev) => ({ ...prev, [name]: type }));

  const confirm = () => {
    const out: QueryParamValue[] = rows.map((p) => ({
      name: p.name,
      value: values[p.name] ?? '',
      type: types[p.name] ?? 'auto',
    }));
    resolve(out);
  };

  return (
    <div className="dialog-overlay" onClick={() => resolve(null)}>
      <div
        className="dialog confirm-modal param-modal"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            resolve(null);
          }
        }}
      >
        <h3>填写查询参数</h3>
        <div className="confirm-message">
          这条 SQL 里有 {rows.length} 个参数。值会按方言转义后替换进语句。
        </div>

        <div className="param-grid">
          <div className="param-head">
            <span>参数</span>
            <span>值</span>
            <span>类型</span>
          </div>
          {rows.map((p, i) => (
            <div className="param-row" key={p.name}>
              <span className="param-name" title={`字节位置 ${p.pos}`}>
                :{p.name}
              </span>
              <input
                autoFocus={i === 0}
                value={values[p.name] ?? ''}
                disabled={types[p.name] === 'null'}
                placeholder={types[p.name] === 'null' ? '（NULL）' : '输入值'}
                onChange={(e) => setOne(p.name, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.stopPropagation();
                    confirm();
                  }
                }}
              />
              <select
                value={types[p.name] ?? 'auto'}
                onChange={(e) => setType(p.name, e.target.value as ParamType)}
              >
                {TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>

        <div className="dialog-footer">
          <div style={{ flex: 1 }} />
          <button onClick={() => resolve(null)}>取消</button>
          <button className="primary" onClick={confirm}>
            <Icon name="play" size={12} /> 执行
          </button>
        </div>
      </div>
    </div>
  );
}
