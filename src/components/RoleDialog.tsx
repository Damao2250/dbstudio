import { useEffect, useState } from 'react';
import { roleCreate, roleDrop, roleGrant, roleList, roleRevoke, usersList } from '../lib/api';
import type { RoleRow, UserRow } from '../lib/types';
import { confirmDialog, toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';

interface Props {
  sessionId: string;
  onClose: () => void;
}

export function RoleDialog({ sessionId, onClose }: Props) {
  const ref = useDialogKeys(onClose);

  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');
  const [grantTo, setGrantTo] = useState('');

  async function reload() {
    setBusy(true);
    setErr('');
    try {
      const [rs, us] = await Promise.all([
        roleList(sessionId),
        usersList(sessionId).catch(() => [] as UserRow[]),
      ]);
      setRoles(rs);
      setUsers(us);
      if (sel && !rs.some((r) => r.name === sel)) setSel(null);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const current = roles.find((r) => r.name === sel) ?? null;

  async function doCreate() {
    const name = newName.trim();
    if (!name) return;
    try {
      await roleCreate(sessionId, { name });
      setNewName('');
      toast(`已创建角色 ${name}`, 'success');
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  }

  async function doDrop(r: RoleRow) {
    const ok = await confirmDialog({
      title: '删除角色',
      message: `确定删除角色 ${r.name}？已授予的成员会失去该角色的权限。`,
      danger: true,
      okText: '删除',
    });
    if (!ok) return;
    try {
      await roleDrop(sessionId, r.name);
      toast(`已删除 ${r.name}`, 'success');
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  }

  async function doGrant() {
    if (!current || !grantTo) return;
    try {
      await roleGrant(sessionId, current.name, grantTo);
      toast(`已把 ${current.name} 授予 ${grantTo}`, 'success');
      setGrantTo('');
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  }

  async function doRevoke(member: string) {
    if (!current) return;
    try {
      await roleRevoke(sessionId, current.name, member);
      toast(`已回收 ${member} 的 ${current.name}`, 'success');
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  }

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide" ref={ref} role="dialog" aria-label="角色管理">
        <div className="dialog-header">
          <span>
            <Icon name="users" /> 角色管理
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="x" />
          </button>
        </div>

        <div className="dialog-body role-bd">
          {busy && <div className="dim">加载中…</div>}
          {err && <div className="dialog-msg">{err}</div>}

          <div className="role-layout">
            <div className="role-list">
              <div className="role-list-hd">
                角色（{roles.length}）
              </div>
              <div className="role-list-scroll">
                {roles.length === 0 && !busy && (
                  <div className="dim role-empty">
                    没有角色。MySQL 需 8.0+，SQLite 不支持角色。
                  </div>
                )}
                {roles.map((r) => (
                  <div
                    key={r.name}
                    className={`role-item ${sel === r.name ? 'active' : ''}`}
                    onClick={() => setSel(r.name)}
                  >
                    <Icon name="users" />
                    <span className="role-name">{r.name}</span>
                    <span className="dim">{r.members.length}</span>
                    <button
                      className="icon-btn danger"
                      title="删除角色"
                      onClick={(e) => {
                        e.stopPropagation();
                        void doDrop(r);
                      }}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="role-new">
                <input
                  placeholder="新角色名"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void doCreate()}
                />
                <button className="btn" onClick={doCreate} disabled={!newName.trim()}>
                  创建
                </button>
              </div>
            </div>

            <div className="role-detail">
              {!current && <div className="dim role-empty">选择左侧角色查看成员</div>}
              {current && (
                <>
                  <div className="role-detail-hd">{current.name}</div>
                  <div className="role-members">
                    <div className="role-members-hd">成员（{current.members.length}）</div>
                    {current.members.length === 0 && (
                      <div className="dim">还没有成员</div>
                    )}
                    {current.members.map((m) => (
                      <div className="role-member" key={m}>
                        <Icon name="user" />
                        <span>{m}</span>
                        <div className="grow" />
                        <button className="btn tiny" onClick={() => void doRevoke(m)}>
                          回收
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="role-grant">
                    <select value={grantTo} onChange={(e) => setGrantTo(e.target.value)}>
                      <option value="">选择用户…</option>
                      {users
                        .filter((u) => !current.members.includes(u.name))
                        .map((u) => (
                          <option key={`${u.name}@${u.host}`} value={u.name}>
                            {u.name}
                            {u.host ? `@${u.host}` : ''}
                          </option>
                        ))}
                    </select>
                    <button className="btn primary" onClick={doGrant} disabled={!grantTo}>
                      授予
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="dialog-footer">
          <span className="dim">角色把一组权限打包，授予用户后统一管理</span>
          <div className="grow" />
          <button className="btn primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
