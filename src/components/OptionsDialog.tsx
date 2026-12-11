import { useState } from 'react';
import { openPath } from '@tauri-apps/plugin-opener';
import { logDir } from '../lib/api';
import { toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';
import { useApp } from '../store/app';
import { OBJECT_GROUPS } from '../lib/objectGroups';
import {
  DEFAULT_SETTINGS,
  SETTING_LIMITS,
  normalizeSettings,
  type Settings,
} from '../lib/settings';

type Section =
  | 'general'
  | 'objects'
  | 'editor'
  | 'grid'
  | 'appearance'
  | 'tabs'
  | 'completion'
  | 'records'
  | 'connectivity'
  | 'environment'
  | 'advanced'
  | 'files';

const SECTIONS: { id: Section; label: string; icon: string }[] = [
  { id: 'general', label: '常规', icon: 'settings' },
  { id: 'objects', label: '对象树', icon: 'folder' },
  { id: 'editor', label: '编辑器', icon: 'terminal' },
  { id: 'grid', label: '数据网格', icon: 'grid' },
  { id: 'appearance', label: '外观', icon: 'chart' },
  { id: 'tabs', label: '标签页', icon: 'table' },
  { id: 'completion', label: '代码补全', icon: 'terminal' },
  { id: 'records', label: '记录', icon: 'grid' },
  { id: 'connectivity', label: '连接性', icon: 'server' },
  { id: 'environment', label: '环境', icon: 'database' },
  { id: 'advanced', label: '高级', icon: 'settings' },
  { id: 'files', label: '文件位置', icon: 'folder' },
];

/** 数值输入：受控 + 范围收敛，非法输入不写回 store */
function NumberField({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="opt-row">
      <span className="opt-label">
        {label}
        {hint && <span className="opt-hint">{hint}</span>}
      </span>
      <input
        type="number"
        className="opt-number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
      />
    </label>
  );
}

function CheckField({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="opt-row opt-check">
      <span className="opt-label">
        {label}
        {hint && <span className="opt-hint">{hint}</span>}
      </span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/**
 * 工具 → 选项（对齐 Navicat 17 第 22 章）。
 *
 * 交互约定：
 * - 左侧分类树 + 右侧面板，和 Navicat 一致
 * - 「应用」立即生效但不关闭，「确定」生效并关闭，「取消」丢弃本次改动
 * - 所有改动在提交前都走 normalizeSettings，非法值不会进 store
 */
export function OptionsDialog({ onClose }: { onClose: () => void }) {
  const settings = useApp((s) => s.settings);
  const setSettings = useApp((s) => s.setSettings);
  const ref = useDialogKeys(onClose);
  const [section, setSection] = useState<Section>('general');
  const [draft, setDraft] = useState<Settings>(settings);

  const patch = (p: Partial<Settings>) => setDraft((d) => normalizeSettings({ ...d, ...p }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);

  const apply = () => {
    setSettings(draft);
    setDraft(normalizeSettings(draft));
  };
  const ok = () => {
    setSettings(draft);
    onClose();
  };
  const reset = () => setDraft({ ...DEFAULT_SETTINGS, focusMode: draft.focusMode });

  return (
    <div className="dialog-overlay" onMouseDown={onClose}>
      <div className="dialog options-modal" ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>选项</span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="options-body">
          <div className="options-nav">
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                className={`options-nav-item ${section === s.id ? 'active' : ''}`}
                onClick={() => setSection(s.id)}
              >
                <Icon name={s.icon} size={13} />
                {s.label}
              </button>
            ))}
          </div>

          <div className="options-pane">
            {section === 'general' && (
              <>
                <div className="opt-group-title">启动与关闭</div>
                <CheckField
                  label="关闭窗口前确认"
                  hint="有未保存的查询时先询问"
                  checked={draft.confirmCloseTab}
                  onChange={(v) => patch({ confirmCloseTab: v })}
                />
                <CheckField
                  label="状态栏显示耗时"
                  hint="每次查询 / 翻页后显示毫秒数"
                  checked={draft.showElapsed}
                  onChange={(v) => patch({ showElapsed: v })}
                />
                <div className="opt-group-title">数据浏览</div>
                <NumberField
                  label="默认每页行数"
                  hint="新打开的数据标签生效"
                  value={draft.pageSize}
                  min={SETTING_LIMITS.pageSize.min}
                  max={SETTING_LIMITS.pageSize.max}
                  step={50}
                  onChange={(v) => patch({ pageSize: v })}
                />
              </>
            )}

            {section === 'objects' && (
              <>
                <div className="opt-group-title">默认显示的对象类型</div>
                <div className="opt-note">
                  连接后对象树默认只显示勾选的类型；一个都不选 = 全部。
                </div>
                <div className="opt-chips" role="group" aria-label="默认显示的对象类型">
                  <button
                    className={draft.objectFilter.length === 0 ? 'active' : ''}
                    onClick={() => patch({ objectFilter: [] })}
                  >
                    全部
                  </button>
                  {OBJECT_GROUPS.map((g) => (
                    <button
                      key={g.kind}
                      className={draft.objectFilter.includes(g.kind) ? 'active' : ''}
                      onClick={() =>
                        patch({
                          objectFilter: draft.objectFilter.includes(g.kind)
                            ? draft.objectFilter.filter((k) => k !== g.kind)
                            : [...draft.objectFilter, g.kind],
                        })
                      }
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {section === 'editor' && (
              <>
                <div className="opt-group-title">SQL 编辑器</div>
                <NumberField
                  label="字号"
                  hint="单位 px，10–24"
                  value={draft.editorFontSize}
                  min={SETTING_LIMITS.editorFontSize.min}
                  max={SETTING_LIMITS.editorFontSize.max}
                  onChange={(v) => patch({ editorFontSize: v })}
                />
                <div className="opt-note">
                  网格字号可在数据页用 <kbd>Ctrl</kbd>+<kbd>滚轮</kbd> 单独缩放，按标签记忆。
                </div>
              </>
            )}

            {section === 'grid' && (
              <>
                <div className="opt-group-title">结果网格</div>
                <NumberField
                  label="行高"
                  hint="单位 px，18–40"
                  value={draft.gridRowHeight}
                  min={SETTING_LIMITS.gridRowHeight.min}
                  max={SETTING_LIMITS.gridRowHeight.max}
                  onChange={(v) => patch({ gridRowHeight: v })}
                />
                <div className="opt-note">
                  行高同时决定虚拟滚动的步长，改完立即对所有标签生效。
                </div>
              </>
            )}

            {section === 'tabs' && (
              <>
                <div className="opt-group-title">标签页</div>
                <CheckField
                  label="显示关闭按钮"
                  hint="关闭后仍可用中键 / Ctrl+W 关闭"
                  checked={draft.tabCloseButton}
                  onChange={(v) => patch({ tabCloseButton: v })}
                />
                <CheckField
                  label="双击标签关闭"
                  hint="双击标签标题立即关闭，不弹确认"
                  checked={draft.tabDoubleClickClose}
                  onChange={(v) => patch({ tabDoubleClickClose: v })}
                />
                <div className="opt-group-title">自动恢复</div>
                <NumberField
                  label="自动保存间隔"
                  hint="秒；0 = 关闭。保存打开的查询标签到本地"
                  value={draft.autoSaveSeconds}
                  min={SETTING_LIMITS.autoSaveSeconds.min}
                  max={SETTING_LIMITS.autoSaveSeconds.max}
                  step={10}
                  onChange={(v) => patch({ autoSaveSeconds: v })}
                />
                <CheckField
                  label="启动时恢复标签"
                  hint="恢复上次自动保存的查询标签"
                  checked={draft.restoreTabs}
                  onChange={(v) => patch({ restoreTabs: v })}
                />
              </>
            )}

            {section === 'completion' && (
              <>
                <div className="opt-group-title">SQL 编辑器</div>
                <CheckField
                  label="自动补全"
                  hint="输入时提示表名、列名和关键字"
                  checked={draft.autoComplete}
                  onChange={(v) => patch({ autoComplete: v })}
                />
                <div className="opt-note">
                  补全数据来自当前库的元数据快照；关闭后仍可用 <kbd>Ctrl</kbd>+<kbd>Space</kbd>
                  手动触发。
                </div>
              </>
            )}

            {section === 'records' && (
              <>
                <div className="opt-group-title">数据编辑</div>
                <CheckField
                  label="删除行前确认"
                  hint="避免误删；关闭后删除立即执行"
                  checked={draft.confirmDelete}
                  onChange={(v) => patch({ confirmDelete: v })}
                />
                <div className="opt-note">
                  没有主键的表始终拒绝删除，避免生成无法定位行的 DELETE。
                </div>
              </>
            )}

            {section === 'connectivity' && (
              <>
                <div className="opt-group-title">连接</div>
                <NumberField
                  label="默认连接超时"
                  hint="秒；新建连接时使用，可在连接对话框单独覆盖"
                  value={draft.defaultConnectTimeout}
                  min={SETTING_LIMITS.defaultConnectTimeout.min}
                  max={SETTING_LIMITS.defaultConnectTimeout.max}
                  onChange={(v) => patch({ defaultConnectTimeout: v })}
                />
                <div className="opt-note">
                  SSH / 代理隧道会在这个超时之外额外等待握手，慢网络建议调到 30 秒以上。
                </div>
              </>
            )}

            {section === 'environment' && (
              <>
                <div className="opt-group-title">环境标识</div>
                <label className="opt-row">
                  <span className="opt-label">
                    当前环境
                    <span className="opt-hint">显示在状态栏，提醒当前操作的是哪套环境</span>
                  </span>
                  <select
                    className="opt-select"
                    value={draft.environment}
                    onChange={(e) =>
                      patch({
                        environment: e.target.value as Settings['environment'],
                      })
                    }
                  >
                    <option value="none">不显示</option>
                    <option value="development">开发</option>
                    <option value="staging">预发布</option>
                    <option value="production">生产</option>
                  </select>
                </label>
                <div className="opt-note">
                  生产环境建议配合连接颜色使用，避免在错误的库上执行 DDL。
                </div>
              </>
            )}

            {section === 'advanced' && (
              <>
                <div className="opt-group-title">诊断</div>
                <CheckField
                  label="输出调试日志"
                  hint="在追踪日志里记录更详细的前端事件"
                  checked={draft.debugLog}
                  onChange={(v) => patch({ debugLog: v })}
                />
                <div className="opt-note">
                  调试日志只写入本地文件，不会上传。排查完建议关闭，避免日志膨胀。
                </div>
              </>
            )}

            {section === 'files' && (
              <>
                <div className="opt-group-title">日志与数据</div>
                <div className="opt-note">
                  日志按天滚动，位于应用数据目录。追踪日志可以查看最近的运行记录。
                </div>
                <div className="opt-row">
                  <span className="opt-label">
                    日志目录
                    <span className="opt-hint">包含 dbstudio.log.* 文件</span>
                  </span>
                  <button
                    onClick={() =>
                      void logDir()
                        .then((p) => openPath(p))
                        .catch((e) => toast(String(e), 'error'))
                    }
                  >
                    打开目录
                  </button>
                </div>
                <div className="opt-row">
                  <span className="opt-label">
                    追踪日志
                    <span className="opt-hint">查看最近 2000 行日志</span>
                  </span>
                  <button onClick={() => useApp.getState().setLogOpen(true)}>查看日志</button>
                </div>
              </>
            )}

            {section === 'appearance' && (
              <>
                <div className="opt-group-title">界面</div>
                <label className="opt-row">
                  <span className="opt-label">
                    密度
                    <span className="opt-hint">紧凑模式压缩行高与内边距</span>
                  </span>
                  <select
                    className="opt-select"
                    value={draft.density}
                    onChange={(e) =>
                      patch({ density: e.target.value === 'compact' ? 'compact' : 'normal' })
                    }
                  >
                    <option value="normal">标准</option>
                    <option value="compact">紧凑</option>
                  </select>
                </label>
                <CheckField
                  label="专注模式"
                  hint="隐藏侧栏 / 信息窗格 / 标签栏 / 状态栏（F11）"
                  checked={draft.focusMode}
                  onChange={(v) => patch({ focusMode: v })}
                />
                <div className="opt-note">
                  深色 / 浅色主题在「查看」菜单里切换，这里不重复放。
                </div>
              </>
            )}
          </div>
        </div>

        <div className="dialog-footer">
          <button onClick={reset}>恢复默认值</button>
          <div style={{ flex: 1 }} />
          <button onClick={onClose}>取消</button>
          <button disabled={!dirty} onClick={apply}>
            应用
          </button>
          <button className="primary" onClick={ok}>
            确定
          </button>
        </div>
      </div>
    </div>
  );
}
