import { useCallback, useEffect, useState } from 'react';
import { openPath } from '@tauri-apps/plugin-opener';
import { useDialogKeys } from '../lib/useDialogKeys';
import { logDir, logFile, readTextFile } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { toast } from '../lib/ui';
import { useApp } from '../store/app';
import { Icon } from './Icon';

/** 追踪日志查看器（对齐 Navicat 17 第 24 章） */
export function LogViewerDialog() {
  const open = useApp((s) => s.logOpen);
  const setOpen = useApp((s) => s.setLogOpen);
  const [path, setPath] = useState('');
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const p = await logFile();
      setPath(p);
      const raw = await readTextFile(p);
      // 只显示最后 2000 行，避免日志很大时把界面卡住
      const lines = raw.split(/\r?\n/);
      setText(lines.slice(-2000).join('\n'));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const dialogRef = useDialogKeys(() => setOpen(false), false);
  if (!open) return null;

  const openFolder = async () => {
    try {
      await openPath(await logDir());
    } catch (e) {
      toast(String(e), 'error');
    }
  };

  return (
    <div className="dialog-overlay" onMouseDown={() => setOpen(false)}>
      <div className="dialog log-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            追踪日志
            <span className="viewer-type">最后 2000 行</span>
          </span>
          <button className="icon-btn" onClick={() => setOpen(false)} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-body">
          <div className="log-toolbar">
            <span className="log-path" title={path}>
              {path || '日志文件未初始化'}
            </span>
            <div className="spacer" />
            <button onClick={() => void load()} disabled={loading} title="刷新">
              <Icon name="refresh" size={12} /> 刷新
            </button>
            <button onClick={() => void openFolder()} title="打开日志目录">
              <Icon name="folder" size={12} /> 打开目录
            </button>
            <button
              onClick={() =>
                void copyText(text).then((ok) =>
                  toast(ok ? '日志已复制' : '复制失败', ok ? 'success' : 'error'),
                )
              }
              disabled={!text}
              title="复制日志"
            >
              <Icon name="copy" size={12} /> 复制
            </button>
          </div>
          {error && <div className="error-bar">{error}</div>}
          <pre className="log-view">{loading ? '读取中…' : text || '暂无日志'}</pre>
        </div>

        <div className="dialog-footer">
          <span className="hint">日志按天滚动，位于应用数据目录。</span>
          <div style={{ flex: 1 }} />
          <button onClick={() => setOpen(false)}>关闭</button>
        </div>
      </div>
    </div>
  );
}
