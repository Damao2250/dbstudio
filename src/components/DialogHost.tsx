import { useEffect, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { useUi } from '../lib/ui';
import { appInfo } from '../lib/api';
import { QueryParamsDialog } from './QueryParamsDialog';

/** 全局对话框宿主：确认框 + 文本输入框 + Toast + 关于 */
export function DialogHost() {
  const confirmReq = useUi((s) => s.confirmReq);
  const resolveConfirm = useUi((s) => s.resolveConfirm);
  const promptReq = useUi((s) => s.promptReq);
  const resolvePrompt = useUi((s) => s.resolvePrompt);
  const toasts = useUi((s) => s.toasts);
  const dismissToast = useUi((s) => s.dismissToast);
  const aboutOpen = useUi((s) => s.aboutOpen);
  const setAboutOpen = useUi((s) => s.setAboutOpen);
  const [version, setVersion] = useState('0.3.0');
  /** 后端编译时间：用来判断当前跑的是不是旧二进制 */
  const [buildTime, setBuildTime] = useState('');
  const [author, setAuthor] = useState('Damao');
  /** 文本输入框的当前值（每次打开重置） */
  const [promptValue, setPromptValue] = useState('');
  const promptInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!promptReq) return;
    setPromptValue(promptReq.value ?? '');
    // 等一帧再聚焦，否则 autoFocus 会被 modal 挂载覆盖
    const t = setTimeout(() => promptInputRef.current?.select(), 0);
    return () => clearTimeout(t);
  }, [promptReq]);

  useEffect(() => {
    void getVersion()
      .then(setVersion)
      .catch(() => {});
    void appInfo()
      .then((i) => {
        if (i?.author) setAuthor(i.author);
        if (!i?.build_time) return;
        const d = new Date(i.build_time * 1000);
        const p = (n: number) => String(n).padStart(2, '0');
        setBuildTime(
          `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`,
        );
      })
      .catch(() => {});
  }, []);

  // Esc 关闭确认框
  useEffect(() => {
    if (!confirmReq) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') resolveConfirm(false);
      if (e.key === 'Enter') resolveConfirm(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmReq, resolveConfirm]);

  return (
    <>
      {confirmReq && (
        <div className="dialog-overlay" onClick={() => resolveConfirm(false)}>
          <div className="dialog confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h3>{confirmReq.title}</h3>
            <div className="confirm-message">{confirmReq.message}</div>
            <div className="dialog-footer">
              <div style={{ flex: 1 }} />
              <button onClick={() => resolveConfirm(false)}>
                {confirmReq.cancelText ?? '取消'}
              </button>
              <button
                className={confirmReq.danger ? 'danger' : 'primary'}
                autoFocus
                onClick={() => resolveConfirm(true)}
              >
                {confirmReq.okText ?? '确定'}
              </button>
            </div>
          </div>
        </div>
      )}

      {promptReq && (
        <div className="dialog-overlay" onClick={() => resolvePrompt(null)}>
          <div className="dialog confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h3>{promptReq.title}</h3>
            {promptReq.message && <div className="confirm-message">{promptReq.message}</div>}
            <input
              ref={promptInputRef}
              className="prompt-input"
              value={promptValue}
              placeholder={promptReq.placeholder}
              onChange={(e) => setPromptValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  resolvePrompt(null);
                }
                if (e.key === 'Enter') {
                  e.stopPropagation();
                  resolvePrompt(promptValue);
                }
              }}
            />
            <div className="dialog-footer">
              <div style={{ flex: 1 }} />
              <button onClick={() => resolvePrompt(null)}>
                {promptReq.cancelText ?? '取消'}
              </button>
              <button className="primary" onClick={() => resolvePrompt(promptValue)}>
                {promptReq.okText ?? '确定'}
              </button>
            </div>
          </div>
        </div>
      )}

      {aboutOpen && (
        <div className="dialog-overlay" onClick={() => setAboutOpen(false)}>
          <div className="dialog confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h3>关于 DB Studio</h3>
            <div className="about-body">
              <div className="about-name">DB Studio {version}</div>
              <div className="about-author">作者 {author}</div>
              <div className="about-desc">开源多数据源数据库客户端</div>
              <div className="about-meta">Tauri 2 · Rust · React 19</div>
              <div className="about-meta">
                支持 MySQL / MariaDB / PostgreSQL / SQLite / SQL Server / Redis /
                MongoDB / GaussDB / Oracle / Snowflake / 达梦 DM
              </div>
              {buildTime && (
                <div className="about-meta" title="后端编译时间。若命令报 not found，先确认这个时间是不是最新的">
                  后端构建于 {buildTime}
                </div>
              )}
              <div className="about-license">MIT License</div>
            </div>
            <div className="dialog-footer">
              <div style={{ flex: 1 }} />
              <button className="primary" onClick={() => setAboutOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      <QueryParamsDialog />

      <div className="toast-stack">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast ${t.kind}`}
            onClick={() => dismissToast(t.id)}
            title="点击关闭"
          >
            {t.msg}
          </div>
        ))}
      </div>
    </>
  );
}
