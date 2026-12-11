import { useEffect, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';

import { pluginDelete, pluginList, pluginQuery, pluginSave, pluginTest } from '../lib/api';
import type { PluginDef, PluginResult } from '../lib/types';
import { useApp } from '../store/app';
import { confirmDialog, toast } from '../lib/ui';
import { Icon } from './Icon';
import { ResultGrid } from './ResultGrid';

const BLANK: PluginDef = {
  id: '',
  name: '',
  command: '',
  test_command: '',
  output: 'json',
  timeout_secs: 30,
  csv_header: true,
};

const PRESETS: { label: string; def: Partial<PluginDef> }[] = [
  {
    label: 'ClickHouse',
    def: {
      name: 'ClickHouse',
      command: 'clickhouse-client --query {sql} --format JSON',
      test_command: 'clickhouse-client --query "SELECT version()"',
      output: 'json',
    },
  },
  {
    label: 'DuckDB',
    def: {
      name: 'DuckDB',
      command: 'duckdb -json -c {sql}',
      test_command: 'duckdb --version',
      output: 'json',
    },
  },
  {
    label: 'SQLite CLI',
    def: {
      name: 'SQLite CLI',
      command: 'sqlite3 -header -csv my.db {sql}',
      test_command: 'sqlite3 --version',
      output: 'csv',
    },
  },
  {
    label: 'Redis',
    def: {
      name: 'Redis',
      command: 'redis-cli --json {sql}',
      test_command: 'redis-cli --version',
      output: 'json',
    },
  },
];

export function PluginDialog() {
  const open = useApp((s) => s.pluginOpen);
  const setOpen = useApp((s) => s.setPluginOpen);

  const [list, setList] = useState<PluginDef[]>([]);
  const [sel, setSel] = useState<PluginDef | null>(null);
  const [editing, setEditing] = useState<PluginDef | null>(null);
  const [sql, setSql] = useState('SELECT 1');
  const [result, setResult] = useState<PluginResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const reload = () => {
    void pluginList()
      .then((l) => {
        setList(l);
        setSel((cur) => l.find((p) => p.id === cur?.id) ?? l[0] ?? null);
      })
      .catch(() => setList([]));
  };

  useEffect(() => {
    if (open) {
      reload();
      setResult(null);
      setLogs([]);
      setEditing(null);
    }
  }, [open]);


  const dialogRef = useDialogKeys(() => setOpen(false), busy);
  if (!open) return null;

  const save = async () => {
    if (!editing) return;
    if (!editing.name.trim()) return toast('请填写名称');
    if (!editing.command.trim()) return toast('请填写命令');
    setBusy(true);
    try {
      const saved = await pluginSave({
        ...editing,
        test_command: editing.test_command?.trim() ? editing.test_command : null,
      });
      setEditing(null);
      reload();
      setSel(saved);
      toast('已保存');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: PluginDef) => {
    const ok = await confirmDialog({
      title: '删除插件',
      message: `确定删除「${p.name}」？`,
      danger: true,
      okText: '删除',
    });
    if (!ok) return;
    await pluginDelete(p.id);
    if (sel?.id === p.id) setSel(null);
    reload();
  };

  const doTest = async (p: PluginDef) => {
    setBusy(true);
    setLogs([]);
    try {
      const s = await pluginTest(p.id);
      setLogs([`✓ ${s || '（无输出）'}`]);
    } catch (e) {
      setLogs([`✗ ${String(e)}`]);
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!sel) return;
    if (!sql.trim()) return toast('请输入 SQL');
    setBusy(true);
    setResult(null);
    setLogs([]);
    try {
      const r = await pluginQuery(sel.id, sql);
      setResult(r);
      if (r.stderr) setLogs([`stderr: ${r.stderr}`]);
      toast(`${r.rows.length} 行 / ${r.elapsed_ms} ms`);
    } catch (e) {
      setLogs([`✗ ${String(e)}`]);
    } finally {
      setBusy(false);
    }
  };


  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && setOpen(false)}>
      <div className="dialog plugin-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            插件 · 自定义数据源
            <span className="viewer-type">外部命令</span>
          </span>
          <button className="icon-btn" onClick={() => !busy && setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="plugin-split">
          <div className="plugin-side">
            <div className="plugin-side-head">
              <span>插件</span>
              <button
                className="icon-btn"
                title="新建插件"
                onClick={() => setEditing({ ...BLANK })}
              >
                <Icon name="plus" size={12} />
              </button>
            </div>
            <div className="plugin-list">
              {list.length === 0 && <div className="muted">还没有插件</div>}
              {list.map((p) => (
                <div
                  key={p.id}
                  className={`plugin-item ${sel?.id === p.id ? 'sel' : ''}`}
                  onClick={() => {
                    setSel(p);
                    setResult(null);
                    setLogs([]);
                  }}
                >
                  <span className="plugin-name">{p.name}</span>
                  <span className="plugin-fmt">{p.output}</span>
                  <button
                    className="icon-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditing({ ...p });
                    }}
                  >
                    <Icon name="design" size={10} />
                  </button>
                  <button
                    className="icon-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(p);
                    }}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="plugin-main">
            {editing ? (
              <div className="plugin-form">
                <div className="form-row">
                  <label>名称</label>
                  <input
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    placeholder="ClickHouse"
                  />
                </div>
                <div className="form-row">
                  <label>命令</label>
                  <input
                    value={editing.command}
                    onChange={(e) => setEditing({ ...editing, command: e.target.value })}
                    placeholder="clickhouse-client --query {sql}"
                    className="mono"
                  />
                </div>
                <div className="form-row">
                  <label>探测</label>
                  <input
                    value={editing.test_command ?? ''}
                    onChange={(e) => setEditing({ ...editing, test_command: e.target.value })}
                    placeholder="clickhouse-client --query 'SELECT version()'（可选）"
                    className="mono"
                  />
                </div>
                <div className="form-row">
                  <label>输出</label>
                  <div className="check-row">
                    <label>
                      <input
                        type="radio"
                        checked={editing.output === 'json'}
                        onChange={() => setEditing({ ...editing, output: 'json' })}
                      />
                      JSON
                    </label>
                    <label>
                      <input
                        type="radio"
                        checked={editing.output === 'csv'}
                        onChange={() => setEditing({ ...editing, output: 'csv' })}
                      />
                      CSV
                    </label>
                    {editing.output === 'csv' && (
                      <label>
                        <input
                          type="checkbox"
                          checked={editing.csv_header}
                          onChange={(e) =>
                            setEditing({ ...editing, csv_header: e.target.checked })
                          }
                        />
                        首行是表头
                      </label>
                    )}
                    <span className="inline-sep" />
                    <span className="inline-label">超时</span>
                    <input
                      type="number"
                      min={1}
                      value={editing.timeout_secs}
                      onChange={(e) =>
                        setEditing({ ...editing, timeout_secs: Number(e.target.value) || 30 })
                      }
                      className="mini-num"
                    />
                    <span className="inline-label">秒</span>
                  </div>
                </div>
                <div className="plugin-hint">
                  命令里的 <code>{'{sql}'}</code> 会被替换成实际 SQL；没有占位符时 SQL
                  走 stdin。命令不经过 shell，引号内空格安全。
                </div>
                <div className="plugin-presets">
                  <span className="inline-label">模板：</span>
                  {PRESETS.map((p) => (
                    <button
                      key={p.label}
                      onClick={() => setEditing({ ...editing, ...p.def })}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="dialog-footer">
                  <span className="spacer" />
                  <button onClick={() => setEditing(null)} disabled={busy}>
                    取消
                  </button>
                  <button className="primary" onClick={save} disabled={busy}>
                    保存
                  </button>
                </div>
              </div>
            ) : !sel ? (
              <div className="empty-hint">左侧选择或新建一个插件</div>
            ) : (
              <>
                <div className="plugin-cmd">
                  <code>{sel.command}</code>
                  <button onClick={() => void doTest(sel)} disabled={busy}>
                    测试
                  </button>
                </div>

                <textarea
                  className="plugin-sql"
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  spellCheck={false}
                  placeholder="SELECT * FROM ..."
                />

                <div className="plugin-actions">
                  <button className="primary" onClick={run} disabled={busy}>
                    {busy ? '执行中…' : '执行'}
                  </button>
                  <span className="hint">结果只读，可复制</span>
                </div>

                {logs.length > 0 && (
                  <div className="backup-log">
                    {logs.map((l, i) => (
                      <div key={i} className={l.startsWith('✗') ? 'err' : 'ok'}>
                        {l}
                      </div>
                    ))}
                  </div>
                )}

                {result && (
                  <div className="plugin-result">
                    <div className="plugin-result-head">
                      {result.rows.length} 行 · {result.columns.length} 列 ·{' '}
                      {result.elapsed_ms} ms
                    </div>
                    <div className="plugin-grid">
                      <ResultGrid
                        columns={result.columns}
                        rows={result.rows}
                        version={0}
                        quote={(s) => `"${s}"`}
                      />
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="dialog-footer">
          <span className="hint">
            用外部 CLI 接入任意数据库：ClickHouse / DuckDB / Redis / MongoDB …
          </span>
          <span className="spacer" />
          <button onClick={() => setOpen(false)}>关闭</button>
        </div>
      </div>
    </div>
  );
}
