import { useApp, type Tab } from '../store/app';

const NODE_W = 190;
const NODE_H = 46;

export function ErView({ tab }: { tab: Tab }) {
  const openDataTab = useApp((s) => s.openDataTab);
  const nodes = tab.er?.nodes ?? [];
  const edges = tab.er?.edges ?? [];

  if (!nodes.length) {
    return <div className="grid-empty">{tab.status || '没有可展示的表'}</div>;
  }

  const pos = new Map(nodes.map((n) => [n.name, n]));
  const width = Math.max(...nodes.map((n) => n.x + NODE_W)) + 60;
  const height = Math.max(...nodes.map((n) => n.y + NODE_H)) + 60;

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
            const y1 = a.y + NODE_H;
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
              />
            );
          })}
          {nodes.map((n) => (
            <g
              key={n.name}
              transform={`translate(${n.x},${n.y})`}
              className="er-node"
              onDoubleClick={() => tab.db && openDataTab(tab.db, n.name)}
            >
              <rect width={NODE_W} height={NODE_H} rx={6} />
              <text x={12} y={28} className="er-label">
                {n.name.length > 22 ? `${n.name.slice(0, 22)}…` : n.name}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
