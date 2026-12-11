import { useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { api } from '../lib/api';
import { toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { useApp } from '../store/app';
import { Icon } from './Icon';

/**
 * MongoDB 导入 / 导出 / MongoDump / MongoRestore（Navicat 第 14 / 19 章）。
 *
 * - JSON 导入 / 导出：单个集合，JSON 数组或 JSON Lines。
 * - MongoDump / MongoRestore：整个数据库，BSON 归档。
 */
export function MongoTransferDialog() {
  const mode = useApp((s) => s.mongoTransferOpen);
  const setMode = useApp((s) => s.setMongoTransferOpen);
  const session = useApp((s) => s.session);
  const ref = useDialogKeys(() => setMode(null));
  const [db, setDb] = useState(session?.database ?? 'admin');
  const [collection, setCollection] = useState('');
  const [path, setPath] = useState('');
  const [drop, setDrop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!mode) return null;

  const isExport = mode === 'export';
  const isDump = mode === 'dump';
  const isRestore = mode === 'restore';
  const isWholeDb = isDump || isRestore;

  const pick = async () => {
    try {
      if (isExport || isDump) {
        const p = await save({
          title: isDump ? 'MongoDump 备份' : '导出 MongoDB 集合',
          defaultPath: isDump ? `${db || 'database'}.bson` : `${collection || 'collection'}.json`,
          filters: isDump
            ? [{ name: 'BSON 归档', extensions: ['bson'] }]
            : [{ name: 'JSON', extensions: ['json'] }],
        });
        if (p) setPath(p);
      } else {
        const p = await open({
          title: isRestore ? 'MongoRestore 还原' : '导入 MongoDB 集合',
          multiple: false,
          directory: false,
          filters: isRestore
            ? [{ name: 'BSON 归档', extensions: ['bson'] }]
            : [{ name: 'JSON', extensions: ['json', 'jsonl'] }],
        });
        if (typeof p === 'string') setPath(p);
      }
    } catch (e) {
      setError(String(e));
    }
  };

  const run = async () => {
    if (!session || !db.trim() || !path.trim()) return;
    if (!isWholeDb && !collection.trim()) return;
    setBusy(true);
    setError('');
    try {
      if (isDump) {
        const n = await api.mongoDump(session.session_id, db.trim(), path);
        toast(`MongoDump 完成，共 ${n} 个文档`, 'success');
      } else if (isRestore) {
        const n = await api.mongoRestore(session.session_id, db.trim(), path, drop);
        toast(`MongoRestore 完成，共 ${n} 个文档`, 'success');
      } else if (isExport) {
        const n = await api.mongoExport(session.session_id, db.trim(), collection.trim(), path);
        toast(`已导出 ${n} 个文档`, 'success');
      } else {
        const n = await api.mongoImport(session.session_id, db.trim(), collection.trim(), path);
        toast(`已导入 ${n} 个文档`, 'success');
      }
      setMode(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const title = isDump
    ? 'MongoDump 备份'
    : isRestore
      ? 'MongoRestore 还原'
      : `MongoDB ${isExport ? '导出' : '导入'}`;

  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && setMode(null)}>
      <div
        className="dialog mongo-transfer-modal"
        ref={ref}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <span>
            {title}
            <span className="viewer-type">{session?.kind ?? ''}</span>
          </span>
          <button className="icon-btn" onClick={() => !busy && setMode(null)} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-body">
          {error && <div className="error-bar">{error}</div>}
          <div className="form-grid">
            <label>
              数据库
              <input
                value={db}
                onChange={(e) => setDb(e.target.value)}
                placeholder="admin"
                autoFocus
              />
            </label>
            {!isWholeDb && (
              <label>
                集合
                <input
                  value={collection}
                  onChange={(e) => setCollection(e.target.value)}
                  placeholder="users"
                />
              </label>
            )}
          </div>
          <label className="mongo-file-row">
            {isWholeDb ? 'BSON 归档' : 'JSON 文件'}
            <div className="row">
              <input
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder={
                  isExport || isDump
                    ? '选择导出路径…'
                    : `选择要${isRestore ? '还原' : '导入'}的文件…`
                }
              />
              <button onClick={() => void pick()}>
                <Icon name="folder" size={12} /> 浏览
              </button>
            </div>
          </label>
          {isRestore && (
            <label className="row" style={{ gap: 6, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={drop}
                onChange={(e) => setDrop(e.target.checked)}
              />
              还原前删除同名集合
            </label>
          )}
          <div className="opt-note">
            {isDump
              ? '把整个数据库导出为 DB Studio BSON 归档（MongoDump 格式）。'
              : isRestore
                ? '从 DB Studio BSON 归档还原整个数据库；可选择先删除同名集合。'
                : isExport
                  ? '导出为 JSON 数组，每个文档一个对象。'
                  : '支持 JSON 数组，也支持 JSON Lines（一行一个文档）。'}
          </div>
        </div>

        <div className="dialog-footer">
          <span className="spacer" />
          <button onClick={() => setMode(null)} disabled={busy}>
            取消
          </button>
          <button
            className="primary"
            onClick={() => void run()}
            disabled={
              busy || !db.trim() || !path.trim() || (!isWholeDb && !collection.trim())
            }
          >
            {busy
              ? '处理中…'
              : isDump
                ? '备份'
                : isRestore
                  ? '还原'
                  : isExport
                    ? '导出'
                    : '导入'}
          </button>
        </div>
      </div>
    </div>
  );
}
