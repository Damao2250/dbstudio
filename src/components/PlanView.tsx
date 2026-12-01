import { useApp, type Tab } from '../store/app';
import { Icon } from './Icon';

export function PlanView({ tab }: { tab: Tab }) {
  const patchTab = useApp((s) => s.patchTab);
  const openQueryTab = useApp((s) => s.openQueryTab);
  const plan = tab.plan;

  if (!plan) {
    return <div className="grid-empty">{tab.status || '解析中…'}</div>;
  }

  const maxCost = Math.max(1, ...plan.rows.map((r) => r.cost ?? 0));

  return (
    <div className="view">
      <div className="toolbar">
        <span className="hint plan-sql" title={tab.sql}>
          {tab.sql}
        </span>
        <div className="spacer" />
        {plan.analyzed && <span className="chip alter">EXPLAIN ANALYZE（已实际执行）</span>}
        <button onClick={() => openQueryTab(tab.sql, '查询 · 计划')}>
          <Icon name="terminal" size={16} /><span className="tb-label">在编辑器中打开</span>
        </button>
      </div>

      {tab.error && (
        <div className="error-bar" onClick={() => patchTab(tab.id, { error: null })}>
          {tab.error}
        </div>
      )}

      {plan.warnings.length > 0 && (
        <div className="plan-warnings">
          {plan.warnings.map((w, i) => (
            <div key={i} className="plan-warn">
              ⚠ {w}
            </div>
          ))}
        </div>
      )}

      <div className="plan-scroll">
        <div className="plan-head">
          <span className="plan-col-label">节点</span>
          <span className="plan-col-detail">详情</span>
          <span className="plan-col-cost">成本</span>
          <span className="plan-col-rows">行数</span>
        </div>
        {plan.rows.map((r, i) => (
          <div key={i} className={`plan-row ${r.warn ? 'has-warn' : ''}`}>
            <span className="plan-col-label" style={{ paddingLeft: 8 + r.depth * 18 }}>
              {r.depth > 0 && <span className="plan-branch">└</span>}
              <span className="plan-label">{r.label}</span>
            </span>
            <span className="plan-col-detail" title={r.detail}>
              {r.detail}
            </span>
            <span className="plan-col-cost">
              {r.cost != null ? (
                <>
                  <span className="cost-bar">
                    <span
                      className="cost-fill"
                      style={{ width: `${Math.min(100, (r.cost / maxCost) * 100)}%` }}
                    />
                  </span>
                  <span className="cost-num">{r.cost.toFixed(2)}</span>
                </>
              ) : (
                ''
              )}
            </span>
            <span className="plan-col-rows">{r.rows ?? ''}</span>
          </div>
        ))}
      </div>

      <details className="plan-raw">
        <summary>原始输出</summary>
        <pre>{plan.raw}</pre>
      </details>
    </div>
  );
}
