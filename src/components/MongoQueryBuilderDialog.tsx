import { useEffect, useState } from 'react';

import { api } from '../lib/api';
import { toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { useApp } from '../store/app';
import { Icon } from './Icon';

type Mode = 'find' | 'aggregate' | 'count';

interface Stage {
  id: number;
  json: string;
}

const STAGE_TEMPLATES: { label: string; json: string }[] = [
  { label: '$match', json: '{\n  "$match": {}\n}' },
  { label: '$project', json: '{\n  "$project": {}\n}' },
  {
    label: '$group',
    json: '{\n  "$group": {\n    "_id": "$field",\n    "count": { "$sum": 1 }\n  }\n}',
  },
  { label: '$sort', json: '{\n  "$sort": { "field": 1 }\n}' },
  { label: '$limit', json: '{\n  "$limit": 100\n}' },
  { label: '$skip', json: '{\n  "$skip": 0\n}' },
  { label: '$unwind', json: '{\n  "$unwind": "$field"\n}' },
  {
    label: '$lookup',
    json: '{\n  "$lookup": {\n    "from": "other",\n    "localField": "id",\n    "foreignField": "_id",\n    "as": "joined"\n  }\n}',
  },
];

let stageSeq = 0;

function parseObject(text: string, label: string): Record<string, unknown> {
  const t = text.trim();
  if (!t) return {};
  let value: unknown;
  try {
    value = JSON.parse(t);
  } catch (e) {
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`${label} JSON 无效：${e}`);
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

/**
 * MongoDB 可视化查询 / 聚合构建器（Navicat 第 8 / 13 章）。
 *
 * 生成的是 MongoDB 原生数据库命令（`{ find: ... }` / `{ aggregate: ... }`），
 * 因为后端 Mongo 驱动已经支持 `{...}` 形式的 runCommand，且能正确处理
 * filter / projection / sort / limit / skip / pipeline。
 */
export function MongoQueryBuilderDialog() {
  const open = useApp((s) => s.mongoQbOpen);
  const setOpen = useApp((s) => s.setMongoQbOpen);
  const session = useApp((s) => s.session);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const openQueryTab = useApp((s) => s.openQueryTab);

  const [db, setDb] = useState('');
  const [dbs, setDbs] = useState<string[]>([]);
  const [collections, setCollections] = useState<string[]>([]);
  const [coll, setColl] = useState('');
  const [mode, setMode] = useState<Mode>('find');

  const [filter, setFilter] = useState('{}');
  const [projection, setProjection] = useState('');
  const [sort, setSort] = useState('');
  const [limit, setLimit] = useState(100);
  const [skip, setSkip] = useState(0);
  const [stages, setStages] = useState<Stage[]>([]);
  const [error, setError] = useState('');

  const ref = useDialogKeys(() => setOpen(false), false);

  useEffect(() => {
    if (!open || !session) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    setDb(tab?.db ?? session.database ?? '');
    setColl('');
    setMode('find');
    setFilter('{}');
    setProjection('');
    setSort('');
    setLimit(100);
    setSkip(0);
    setStages([]);
    setError('');
    void api
      .metaDatabases(session.session_id)
      .then(setDbs)
      .catch(() => setDbs([]));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || !session || !db) return;
    setColl('');
    void api
      .metaTables(session.session_id, db)
      .then((ts) => setCollections(ts.map((t) => t.name)))
      .catch(() => setCollections([]));
  }, [open, session, db]);

  if (!open || !session) return null;

  const buildQuery = (): string => {
    if (!coll) throw new Error('请选择集合');
    if (mode === 'find') {
      const cmd: Record<string, unknown> = { find: coll };
      const f = parseObject(filter, '过滤条件');
      if (Object.keys(f).length > 0) cmd.filter = f;
      const p = parseObject(projection, '投影');
      if (Object.keys(p).length > 0) cmd.projection = p;
      const s = parseObject(sort, '排序');
      if (Object.keys(s).length > 0) cmd.sort = s;
      if (limit > 0) cmd.limit = limit;
      if (skip > 0) cmd.skip = skip;
      return JSON.stringify(cmd, null, 2);
    }
    if (mode === 'count') {
      return JSON.stringify(
        {
          count: coll,
          query: parseObject(filter, '过滤条件'),
        },
        null,
        2,
      );
    }
    const pipeline = stages.map((s, i) => parseObject(s.json, `阶段 ${i + 1}`));
    return JSON.stringify(
      {
        aggregate: coll,
        pipeline,
        cursor: { batchSize: 1000 },
      },
      null,
      2,
    );
  };

  let preview = '';
  let previewError = '';
  try {
    preview = buildQuery();
  } catch (e) {
    previewError = String(e);
  }

  const apply = () => {
    try {
      const q = buildQuery();
      openQueryTab(q, `MongoDB 构建器 · ${coll}`);
      setOpen(false);
    } catch (e) {
      setError(String(e));
      toast(String(e), 'error');
    }
  };

  const addStage = (json: string) => {
    setStages((prev) => [...prev, { id: ++stageSeq, json }]);
  };

  const moveStage = (index: number, delta: number) => {
    setStages((prev) => {
      const next = prev.slice();
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  return (
    <div className="dlg-mask" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="dlg dlg-wide mongo-qb" ref={ref} role="dialog" aria-label="MongoDB 查询构建器">
        <div className="dlg-hd">
          <span>
            <Icon name="database" /> MongoDB 查询构建器
          </span>
          <button className="icon-btn" onClick={() => setOpen(false)} title="关闭 (Esc)">
            <Icon name="close" />
          </button>
        </div>

        <div className="dlg-bd mongo-qb-bd">
          {session.kind !== 'mongodb' ? (
            <div className="empty-hint">当前连接不是 MongoDB。</div>
          ) : (
            <>
              <div className="mongo-qb-toolbar">
                <label>
                  数据库
                  <select value={db} onChange={(e) => setDb(e.target.value)}>
                    <option value="">— 选择 —</option>
                    {dbs.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  集合
                  <select value={coll} onChange={(e) => setColl(e.target.value)}>
                    <option value="">— 选择 —</option>
                    {collections.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="mongo-qb-tabs">
                  {(
                    [
                      ['find', 'Find'],
                      ['aggregate', 'Aggregate'],
                      ['count', 'Count'],
                    ] as [Mode, string][]
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      className={mode === m ? 'active' : ''}
                      onClick={() => setMode(m)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {mode === 'find' && (
                <div className="mongo-qb-grid">
                  <label className="mongo-qb-field">
                    <span>Filter</span>
                    <textarea
                      className="mongo-qb-json"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      spellCheck={false}
                    />
                  </label>
                  <label className="mongo-qb-field">
                    <span>Projection</span>
                    <textarea
                      className="mongo-qb-json"
                      value={projection}
                      onChange={(e) => setProjection(e.target.value)}
                      placeholder="{ &quot;name&quot;: 1, &quot;_id&quot;: 0 }"
                      spellCheck={false}
                    />
                  </label>
                  <label className="mongo-qb-field">
                    <span>Sort</span>
                    <textarea
                      className="mongo-qb-json"
                      value={sort}
                      onChange={(e) => setSort(e.target.value)}
                      placeholder="{ &quot;createdAt&quot;: -1 }"
                      spellCheck={false}
                    />
                  </label>
                  <div className="mongo-qb-nums">
                    <label>
                      Limit
                      <input
                        type="number"
                        min={0}
                        value={limit}
                        onChange={(e) => setLimit(Math.max(0, Number(e.target.value) || 0))}
                      />
                    </label>
                    <label>
                      Skip
                      <input
                        type="number"
                        min={0}
                        value={skip}
                        onChange={(e) => setSkip(Math.max(0, Number(e.target.value) || 0))}
                      />
                    </label>
                  </div>
                </div>
              )}

              {mode === 'count' && (
                <div className="mongo-qb-grid">
                  <label className="mongo-qb-field">
                    <span>Filter</span>
                    <textarea
                      className="mongo-qb-json"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      spellCheck={false}
                    />
                  </label>
                </div>
              )}

              {mode === 'aggregate' && (
                <div className="mongo-qb-agg">
                  <div className="mongo-qb-stage-add">
                    <span className="dim">添加阶段：</span>
                    {STAGE_TEMPLATES.map((t) => (
                      <button key={t.label} className="btn" onClick={() => addStage(t.json)}>
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <div className="mongo-qb-stages">
                    {stages.length === 0 && (
                      <div className="empty-hint">还没有阶段，点上面的按钮添加。</div>
                    )}
                    {stages.map((s, i) => (
                      <div className="mongo-qb-stage" key={s.id}>
                        <div className="mongo-qb-stage-hd">
                          <span>阶段 {i + 1}</span>
                          <div className="grow" />
                          <button
                            className="icon-btn"
                            title="上移"
                            disabled={i === 0}
                            onClick={() => moveStage(i, -1)}
                          >
                            ↑
                          </button>
                          <button
                            className="icon-btn"
                            title="下移"
                            disabled={i === stages.length - 1}
                            onClick={() => moveStage(i, 1)}
                          >
                            ↓
                          </button>
                          <button
                            className="icon-btn"
                            title="删除阶段"
                            onClick={() =>
                              setStages((prev) => prev.filter((_, idx) => idx !== i))
                            }
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </div>
                        <textarea
                          className="mongo-qb-json"
                          value={s.json}
                          onChange={(e) =>
                            setStages((prev) =>
                              prev.map((x, idx) =>
                                idx === i ? { ...x, json: e.target.value } : x,
                              ),
                            )
                          }
                          spellCheck={false}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="mongo-qb-preview">
                <div className="mongo-qb-preview-hd">生成的命令</div>
                {previewError ? (
                  <div className="error-bar">{previewError}</div>
                ) : (
                  <pre>{preview}</pre>
                )}
              </div>
              {error && <div className="error-bar">{error}</div>}
            </>
          )}
        </div>

        <div className="dlg-ft">
          <span className="dim">生成 MongoDB 原生命令，可直接在查询编辑器执行。</span>
          <div className="grow" />
          <button className="btn" onClick={() => setOpen(false)}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={apply}
            disabled={session.kind !== 'mongodb' || !coll}
          >
            在查询编辑器打开
          </button>
        </div>
      </div>
    </div>
  );
}
