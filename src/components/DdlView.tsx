import { useApp, type Tab } from '../store/app';
import { copyText } from '../lib/clipboard';

export function DdlView({ tab }: { tab: Tab }) {
  const openQueryTab = useApp((s) => s.openQueryTab);
  return (
    <div className="view">
      <div className="toolbar">
        <button onClick={() => openQueryTab(tab.ddl ?? '', `编辑 · ${tab.table}`)}>
          在编辑器中打开
        </button>
        <button onClick={() => void copyText(tab.ddl ?? '')}>复制</button>
        <div className="spacer" />
        <span className="hint">
          {tab.db}.{tab.table}
        </span>
      </div>
      <pre className="ddl-view">{tab.ddl}</pre>
    </div>
  );
}
