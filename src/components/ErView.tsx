import { useApp, type Tab } from '../store/app';

const NODE_W = 220;
const HEAD_H = 30;
const ROW_H = 20;
const PAD_BOTTOM = 8;

/** 节点总高度：表头 + 每列一行 */
const nodeHeight = (cols?: { name: string; type: string; pk: boolean }[]) =>
  HEAD_H + (cols?.length ?? 0) * ROW_H + PAD_BOTTOM;

export function ErView({ tab }: { tab: Tab }) {
  const openDataTab = useApp((s) => s.openDataTab);
  const nodes = tab.er?.nodes ?? [];
  const edges = tab.er?.edges ?? [];

  if (!nodes.length) {
    return <div className="grid-empty">{tab.status || '没有可展示的表'}</div>;
  }

  const pos = new Map(nodes.map((n) => [n.name, n]));
  const width = Math.max(...nodes.map((n) => n.x + NODE_W)) + 60;
  const height =
    Math.max(...nodes.map((n) => n.y + nodeHeight(n.columns))) + 60;

  return (
    <div className="view">
      <div className="toolbar">
        <span className="hint">
          {nodes.length} 张表 · {edges.length} 条外键关系（双击表打开数据）
        </span>
      </div>
      <div className="er-scroll">
        <svg width={width} height={height} className="er-svg">
          <defs>
            <marker
              id="arrow"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#4c8dff" />
            </marker>
          </defs>
          {edges.map((e, i) => {
            const a = pos.get(e.from);
            const b = pos.get(e.to);
            if (!a || !b) return null;
            const x1 = a.x + NODE_W / 2;
            const y1 = a.y + nodeHeight(a.columns);
            const x2 = b.x + NODE_W / 2;
            const y2 = b.y;
            const my = (y1 + y2) / 2;
            return (
              <path
                key={i}
                d={`M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`}
                stroke="#4c8dff"
                strokeOpacity={0.55}
                fill="none"
                markerEnd="url(#arrow)"
              >
                <title>{`${e.from} → ${e.to}${e.label ? ` (${e.label})` : ''}`}</title>
              </path>
            );
          })}
          {nodes.map((n) => {
            const h = nodeHeight(n.columns);
            return (
              <g
                key={n.name}
                transform={`translate(${n.x},${n.y})`}
                className="er-node"
                onDoubleClick={() => tab.db && openDataTab(tab.db, n.name)}
              >
                <title>{`${n.name}（双击打开数据）`}</title>
                <rect width={NODE_W} height={h} rx={6} className="er-node-bg" />
                {/* 表头 */}
                <rect width={NODE_W} height={HEAD_H} rx={6} className="er-node-head" />
                <rect y={HEAD_H - 6} width={NODE_W} height={6} className="er-node-head" />
                <text x={10} y={19} className="er-node-title">
                  {n.name.length > 24 ? `${n.name.slice(0, 24)}…` : n.name}
                </text>
                {/* 列 */}
                {(n.columns ?? []).map((c, ci) => {
                  const y = HEAD_H + ci * ROW_H;
                  return (
                    <g key={c.name}>
                      {ci > 0 && (
                        <line
                          x1={0}
                          x2={NODE_W}
                          y1={y}
                          y2={y}
                          className="er-col-sep"
                        />
                      )}
                      {c.pk && (
                        <text x={8} y={y + 14} className="er-pk">
                          🔑
                        </text>
                      )}
                      <text
                        x={c.pk ? 26 : 10}
                        y={y + 14}
                        className={`er-col-name${c.pk ? ' pk' : ''}`}
                      >
                        {(c.name ?? '').length > 16 ? `${c.name.slice(0, 16)}…` : c.name}
                      </text>
                      <text x={NODE_W - 8} y={y + 14} textAnchor="end" className="er-col-type">
                        {(c.type ?? '').length > 14 ? `${c.type.slice(0, 14)}…` : c.type}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
