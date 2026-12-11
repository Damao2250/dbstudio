import { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import type { ExportFormat } from '../lib/types';
import { useDialogKeys } from '../lib/useDialogKeys';
import { useLastOptions } from '../lib/lastOptions';

const FORMATS: { value: ExportFormat; label: string; ext: string }[] = [
  { value: 'csv', label: 'CSV', ext: 'csv' },
  { value: 'json', label: 'JSON', ext: 'json' },
  { value: 'sql', label: 'SQL INSERT', ext: 'sql' },
  { value: 'markdown', label: 'Markdown', ext: 'md' },
];

export function ExportDialog({
  onClose,
  onExport,
}: {
  onClose: () => void;
  onExport: (path: string, format: ExportFormat) => void;
}) {
  // 格式记住上次选择（Navicat 习惯），路径不记（每次导出目标不同）
  const [opts, patchOpts] = useLastOptions('export', { format: 'csv' as ExportFormat });
  const format = opts.format;
  const setFormat = (f: ExportFormat) => patchOpts({ format: f });
  const [path, setPath] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const dialogRef = useDialogKeys(onClose);

  const pick = async () => {
    try {
      const ext = FORMATS.find((f) => f.value === format)?.ext ?? 'txt';
      const p = await save({
        title: '导出到文件',
        defaultPath: `export.${ext}`,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (p) setPath(p);
    } catch (e) {
      setErr(String(e));
    }
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog dialog--md"
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !path) return;
          const t = e.target as HTMLElement;
          if (t.tagName === 'SELECT') return;
          e.preventDefault();
          onExport(path, format);
        }}
      >
        <h3>导出结果</h3>
        <label>
          格式
          <select value={format} onChange={(e) => setFormat(e.target.value as ExportFormat)}>
            {FORMATS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          文件路径
          <div className="row">
            <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="点击右侧选择…" />
            <button onClick={pick}>浏览</button>
          </div>
        </label>
        {err && <div className="dialog-msg">{err}</div>}
        <div className="dialog-footer">
          <div style={{ flex: 1 }} />
          <button onClick={onClose}>取消</button>
          <button className="primary" disabled={!path} onClick={() => onExport(path, format)}>
            导出
          </button>
        </div>
      </div>
    </div>
  );
}
