import { useEffect, useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';

import {
  userCreate,
  userDrop,
  userGrant,
  userGrants,
  userPrivileges,
  userRevoke,
  userSetPassword,
  usersList,
} from '../lib/api';
import type { UserRow } from '../lib/types';
import { useApp } from '../store/app';
import { confirmDialog, promptDialog, toast } from '../lib/ui';
import { Icon } from './Icon';

export function UserDialog() {
  const open = useApp((s) => s.usersOpen);
  const setOpen = useApp((s) => s.setUsersOpen);
  const session = useApp((s) => s.session);
  const databases = useApp((s) => s.databases);

  const [users, setUsers] = useState<UserRow[]>([]);
  const [sel, setSel] = useState<UserRow | null>(null);
  const [grants, setGrants] = useState<string[]>([]);
  const [privs, setPrivs] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 新建用户
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newHost, setNewHost] = useState('%');
  const [newPw, setNewPw] = useState('');
  const [newSuper, setNewSuper] = useState(false);

  // 授权
  const [grantScope, setGrantScope] = useState('*.*');
  const [grantPrivs, setGrantPrivs] = useState<string[]>(['SELECT']);
  const [withGrant, setWithGrant] = useState(false);

  const isMysql = session?.kind === 'mysql' || session?.kind === 'mariadb';
  const isPg = session?.kind === 'postgres' || session?.kind === 'gauss';
  const isSqlServer = session?.kind === 'sqlserver';
  const isOracle = session?.kind === 'oracle' || session?.kind === 'dm';
  const isSnowflake = session?.kind === 'snowflake';
  const supported = session?.kind !== 'sqlite';
  const oracleSchema =
    session?.kind === 'oracle' ? 'SCOTT' : session?.database?.trim() || 'SYSDBA';

  const load = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      setUsers(await usersList(session.session_id));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSel(null);
    setGrants([]);
    setCreating(false);
    const db = session?.database?.trim();
    setGrantScope(
      isMysql
        ? '*.*'
        : isPg
          ? `DATABASE ${db || 'postgres'}`
          : isSqlServer
            ? 'SERVER'
            : isSnowflake
              ? `DATABASE ${db || 'DB'}`
              : isOracle
                ? `${oracleSchema}.EMP`
                : '*.*',
    );
    void load();
    void userPrivileges().then(setPrivs).catch(() => setPrivs([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const loadGrants = async (u: UserRow) => {
    if (!session) return;
    setSel(u);
    setGrants([]);
    try {
      setGrants(await userGrants(session.session_id, u.name, u.host));
    } catch (e) {
      setGrants([`-- 读取失败：${String(e)}`]);
    }
  };

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return users.filter(
      (u) => !f || u.name.toLowerCase().includes(f) || u.host.toLowerCase().includes(f),
    );
  }, [users, filter]);

  const dialogRef = useDialogKeys(() => setOpen(false), busy);
  if (!open || !session) return null;

  const doCreate = async () => {
    if (!newName.trim()) return toast('请填写用户名');
    if (!newPw) return toast('请填写密码');
    setBusy(true);
    try {
      await userCreate(session.session_id, {
        name: newName.trim(),
        host: newHost.trim() || '%',
        password: newPw,
        superuser: newSuper,
        canLogin: true,
      });
      toast(`已创建用户 ${newName}`);
      setCreating(false);
      setNewName('');
      setNewPw('');
      setNewSuper(false);
      await load();
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doDrop = async (u: UserRow) => {
    const ok = await confirmDialog({
      title: '删除用户',
      message: `确定删除 ${u.name}${u.host ? `@${u.host}` : ''}？此操作不可恢复。`,
      danger: true,
      okText: '删除',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await userDrop(session.session_id, u.name, u.host);
      toast('已删除');
      if (sel?.name === u.name && sel?.host === u.host) setSel(null);
      await load();
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doPassword = async (u: UserRow) => {
    const pw = await promptDialog({
      title: '设置新密码',
      message: `为 ${u.name}${u.host ? `@${u.host}` : ''} 设置新密码`,
      placeholder: '新密码',
      okText: '更新',
    });
    if (!pw) return;
    setBusy(true);
    try {
      await userSetPassword(session.session_id, u.name, u.host, pw);
      toast('密码已更新');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doGrant = async () => {
    if (!sel) return;
    if (!grantPrivs.length) return toast('请选择权限');
    setBusy(true);
    try {
      await userGrant(session.session_id, {
        name: sel.name,
        host: sel.host,
        privileges: grantPrivs,
        scope: grantScope,
        withGrant: withGrant,
      });
      toast('已授权');
      await loadGrants(sel);
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doRevoke = async () => {
    if (!sel) return;
    if (!grantPrivs.length) return toast('请选择权限');
    setBusy(true);
    try {
      await userRevoke(session.session_id, {
        name: sel.name,
        host: sel.host,
        privileges: grantPrivs,
        scope: grantScope,
        withGrant: false,
      });
      toast('已回收');
      await loadGrants(sel);
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };


  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && setOpen(false)}>
      <div className="dialog users-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            用户与权限
            <span className="viewer-type">{session.kind}</span>
          </span>
          <button className="icon-btn" onClick={() => !busy && setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        {!supported ? (
          <div className="dialog-body">
            <div className="empty-hint">
              SQLite 是嵌入式数据库，没有用户与权限概念。
            </div>
          </div>
        ) : (
          <>
            <div className="monitor-toolbar">
              <button onClick={() => void load()} disabled={busy}>
                <Icon name="refresh" size={12} /> 刷新
              </button>
              <button onClick={() => setCreating((v) => !v)} disabled={busy}>
                <Icon name="plus" size={12} /> 新建用户
              </button>
              <div className="spacer" />
              <input
                className="monitor-filter"
                placeholder="过滤用户…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>

            {error && <div className="error-bar">{error}</div>}

            {creating && (
              <div className="user-create">
                <div className="user-create-row">
                  <label>
                    用户名
                    <input
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="app_user"
                    />
                  </label>
                  {isMysql && (
                    <label>
                      来源主机
                      <input
                        value={newHost}
                        onChange={(e) => setNewHost(e.target.value)}
                        placeholder="%"
                      />
                    </label>
                  )}
                  <label>
                    密码
                    <input
                      type="password"
                      value={newPw}
                      onChange={(e) => setNewPw(e.target.value)}
                    />
                  </label>
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={newSuper}
                      onChange={(e) => setNewSuper(e.target.checked)}
                    />
                    超级用户
                  </label>
                  <button className="primary" onClick={doCreate} disabled={busy}>
                    创建
                  </button>
                </div>
              </div>
            )}

            <div className="users-split">
              <div className="users-list">
                {shown.length === 0 && (
                  <div className="empty-hint">{busy ? '读取中…' : '没有用户'}</div>
                )}
                {shown.map((u) => (
                  <div
                    key={`${u.name}@${u.host}`}
                    className={`user-row ${sel?.name === u.name && sel?.host === u.host ? 'sel' : ''}`}
                    onClick={() => void loadGrants(u)}
                  >
                    <span className="user-name">{u.name}</span>
                    {u.host && <span className="user-host">@{u.host}</span>}
                    {u.is_super && <span className="user-tag super">SUPER</span>}
                    {!u.can_login && <span className="user-tag">NOLOGIN</span>}
                  </div>
                ))}
              </div>

              <div className="users-detail">
                {!sel ? (
                  <div className="empty-hint">选择左侧用户查看权限</div>
                ) : (
                  <>
                    <div className="users-detail-head">
                      <span className="user-name">
                        {sel.name}
                        {sel.host && <span className="user-host">@{sel.host}</span>}
                      </span>
                      <span className="spacer" />
                      <button onClick={() => void doPassword(sel)} disabled={busy}>
                        改密码
                      </button>
                      <button className="danger-btn" onClick={() => void doDrop(sel)} disabled={busy}>
                        删除
                      </button>
                    </div>

                    <div className="sub-h">当前权限</div>
                    <div className="grants-box">
                      {grants.length === 0 && <div className="muted">（无）</div>}
                      {grants.map((g, i) => (
                        <div key={i} className="grant-line">
                          {g}
                        </div>
                      ))}
                    </div>

                    <div className="sub-h">授权 / 回收</div>
                    <div className="grant-form">
                      <div className="grant-form-row">
                        <label>
                          作用域
                          <input
                            value={grantScope}
                            onChange={(e) => setGrantScope(e.target.value)}
                            placeholder={
                              isMysql
                                ? '*.* 或 `db`.* 或 `db`.`tbl`'
                                : isPg
                                  ? 'DATABASE db 或 TABLE schema.table'
                                  : isSqlServer
                                    ? 'SERVER / DATABASE db / SCHEMA dbo / dbo.Table'
                                    : isSnowflake
                                      ? 'DATABASE DB / SCHEMA DB.PUBLIC / TABLE DB.PUBLIC.T'
                                      : isOracle
                                        ? 'SCOTT.EMP'
                                        : '*.*'
                            }
                            list="grant-scopes"
                          />
                          <datalist id="grant-scopes">
                            {isMysql && <option value="*.*" />}
                            {isPg && <option value={`DATABASE ${session.database || 'postgres'}`} />}
                            {isPg && <option value="TABLE public.users" />}
                            {isSqlServer && <option value="SERVER" />}
                            {isSqlServer && <option value="DATABASE master" />}
                            {isSqlServer && <option value="SCHEMA dbo" />}
                            {isSnowflake && <option value={`DATABASE ${session.database || 'DB'}`} />}
                            {isSnowflake && <option value="SCHEMA DB.PUBLIC" />}
                            {isOracle && <option value={`${oracleSchema}.EMP`} />}
                            {isOracle && <option value={`${oracleSchema}.DEPT`} />}
                            {databases.map((d) => (
                              <option key={d} value={isMysql ? `\`${d}\`.*` : d} />
                            ))}
                          </datalist>
                        </label>
                        <label className="checkbox-inline">
                          <input
                            type="checkbox"
                            checked={withGrant}
                            onChange={(e) => setWithGrant(e.target.checked)}
                          />
                          可转授权
                        </label>
                      </div>
                      <div className="priv-grid">
                        {privs.map((p) => (
                          <label key={p} className="priv-item">
                            <input
                              type="checkbox"
                              checked={grantPrivs.includes(p)}
                              onChange={(e) => {
                                setGrantPrivs((prev) =>
                                  e.target.checked
                                    ? [...prev, p]
                                    : prev.filter((x) => x !== p),
                                );
                              }}
                            />
                            {p}
                          </label>
                        ))}
                      </div>
                      <div className="grant-actions">
                        <button className="primary" onClick={doGrant} disabled={busy}>
                          授权
                        </button>
                        <button onClick={doRevoke} disabled={busy}>
                          回收
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        )}

        <div className="dialog-footer">
          <span className="hint">{supported ? `${shown.length} / ${users.length} 个用户` : ''}</span>
          <span className="spacer" />
          <button onClick={() => setOpen(false)}>关闭</button>
        </div>
      </div>
    </div>
  );
}
