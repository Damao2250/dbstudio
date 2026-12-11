import { useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { dbSearch } from '../lib/api';
import type { SearchHit, SearchResult } from '../lib/types';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { Icon } from './Icon';

/**
 * 库内查找（对齐 Navicat 的 Find in Database）。
 *
 * 三种搜索范围可组合：对象名 / 数据 / DDL。
 * 结果按类型分组，点击直接跳到对应对象。
 */
export function FindInDbDialog({ db, onClose }: { db: string; onClose: () => void }) {
  const session = useApp((s) => s.session);
  const databases = useApp((s) => s.databases);
  const openDataTab = useApp((s) => s.openDataTab);
  const openDdlTab = useApp((s) => s.openDdlTab);
  const openObjectDdlTab = useApp((s) => s.openObjectDdlTab);

  const [target, setTarget] = useState(db || databases[0] || '');
  const [keyword, setKeyword] = useState('');
  const [inNames, setInNames] = useState(true);
  const [inData, setInData] = useState(false);
  const [inDdl, setInDdl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [filter, setFilter] = useState<string>('all');

  const dialogRef = useDialogKeys(onClose, busy);

  const run = async () => {
    if (!session) return;
    if (!keyword.trim()) return toast('请输入关键字');
    if (!target) return toast('请选择数据库');
    setBusy(true);
    setResult(null);
    try {
      const r = await dbSearch(session.session_id, target, {
        keyword: keyword.trim(),
        inNames,
        inData,
        inDdl,
        limit: 500,
        perTableLimit: 20,
      });
      setResult(r);
      if (r.hits.length === 0) toast('没有找到匹配项');
      else toast(`找到 ${r.hits.length} 条${r.truncated ? '（已截断）' : ''}`);
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const KIND_LABEL: Record<string, string> = {
    object: '表',
    view: '视图',
    column: '列',
    data: '数据',
    ddl: '定义',
    function: '函数',
    procedure: '存储过程',
    trigger: '触发器',
    event: '事件',
    sequence: '序列',
    index: '索引',
  };

  const kinds = result
    ? [...new Set(result.hits.map((h) => h.kind))]
    : [];
  const shown: SearchHit[] = result
    ? filter === 'all'
      ? result.hits
      : result.hits.filter((h) => h.kind === filter)
    : [];

  const jump = (h: SearchHit) => {
    if (h.kind === 'data' || h.kind === 'object') {
      void openDataTab(h.db, h.table);
    } else if (h.kind === 'ddl' || h.kind === 'view') {
      void openDdlTab(h.db, h.table);
    } else if (h.kind === 'column') {
      void openDataTab(h.db, h.table);
    } else {
      void openObjectDdlTab(h.db, h.table, h.kind);
    }
    onClose();
  };

  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && onClose()}>
      <div className="dialog dialog--lg find-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            在数据库中查找
            <span className="viewer-type">{target || '—'}</span>
          </span>
          <button className="icon-btn" onClick={() => !busy && onClose()}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-body find-body">
          <div className="find-bar">
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="find-db"
            >
              {databases.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <input
              className="find-input"
              placeholder="要查找的内容…"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void run();
              }}
              autoFocus
            />
            <button className="primary" onClick={() => void run()} disabled={busy}>
              {busy ? '查找中…' : '查找'}
            </button>
          </div>

          <div className="find-scope">
            <label>
              <input
                type="checkbox"
                checked={inNames}
                onChange={(e) => setInNames(e.target.checked)}
              />
              对象名（表 / 视图 / 列 / 函数…）
            </label>
            <label>
              <input
                type="checkbox"
                checked={inData}
                onChange={(e) => setInData(e.target.checked)}
              />
              数据（文本列，每表最多 20 行）
            </label>
            <label>
              <input
                type="checkbox"
                checked={inDdl}
                onChange={(e) => setInDdl(e.target.checked)}
              />
              定义（DDL）
            </label>
          </div>

          {result && (
            <>
              <div className="find-summary">
                共 <b>{result.hits.length}</b> 条
                {result.truncated && <span className="warn">（已达上限，结果被截断）</span>}
                {result.skipped.length > 0 && (
                  <span className="muted"> · {result.skipped.length} 个对象被跳过</span>
                )}
              </div>

              {kinds.length > 1 && (
                <div className="find-kinds">
                  <button
                    className={filter === 'all' ? 'active' : ''}
                    onClick={() => setFilter('all')}
                  >
                    全部 {result.hits.length}
                  </button>
                  {kinds.map((k) => (
                    <button
                      key={k}
                      className={filter === k ? 'active' : ''}
                      onClick={() => setFilter(k)}
                    >
                      {KIND_LABEL[k] ?? k} {result.hits.filter((h) => h.kind === k).length}
                    </button>
                  ))}
                </div>
              )}

              <div className="find-list">
                {shown.length === 0 && <div className="empty-hint">没有匹配项</div>}
                {shown.map((h, i) => (
                  <div
                    key={`${h.kind}-${h.db}-${h.table}-${h.column ?? ''}-${i}`}
                    className="find-row"
                    onClick={() => jump(h)}
                    title="点击打开"
                  >
                    <span className={`find-kind k-${h.kind}`}>
                      {KIND_LABEL[h.kind] ?? h.kind}
                    </span>
                    <span className="find-path">
                      {h.db}.{h.table}
                      {h.column && <span className="find-col">.{h.column}</span>}
                    </span>
                    <span className="find-snippet">{h.snippet}</span>
                  </div>
                ))}
              </div>

              {result.skipped.length > 0 && (
                <details className="find-skipped">
                  <summary>跳过的对象（{result.skipped.length}）</summary>
                  {result.skipped.map((s, i) => (
                    <div key={i}>{s}</div>
                  ))}
                </details>
              )}
            </>
          )}

          {!result && !busy && (
            <div className="empty-hint">
              输入关键字后按 Enter 或点「查找」。勾选「数据」会逐表扫描文本列，大库会比较慢。
            </div>
          )}
        </div>

        <div className="dialog-footer">
          <span className="hint">结果点击可直接打开对应对象</span>
          <span className="spacer" />
          <button onClick={onClose} disabled={busy}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
