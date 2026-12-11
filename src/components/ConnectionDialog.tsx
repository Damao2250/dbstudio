import { useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { open } from '@tauri-apps/plugin-dialog';
import { useApp } from '../store/app';
import type { ConnectionInput, DbKind, ProxyInput, SshInput } from '../lib/types';
import { api } from '../lib/api';
import { Icon } from './Icon';
import { CONN_COLORS } from '../lib/colors';

const EMPTY: ConnectionInput = {
  name: '',
  kind: 'mysql',
  host: '127.0.0.1',
  port: 3306,
  username: 'root',
  password: '',
  database: '',
  ssl: false,
  ssl_mode: 'disable',
  ssl_ca: '',
  ssl_cert: '',
  ssl_key: '',
  charset: '',
  connect_timeout_secs: 10,
  color: null,
  group_name: '',
  file: '',
  ssh: null,
  legacy_syntax: false,
};

const EMPTY_SSH: SshInput = {
  host: '',
  port: 22,
  username: '',
  auth_type: 'password',
  password: '',
  key_path: '',
  passphrase: '',
};

/** SSL 模式（对齐 PostgreSQL sslmode 语义，Navicat 也是这套） */
const SSL_MODES: { value: string; label: string; desc: string }[] = [
  { value: 'disable', label: '禁用', desc: '不加密，明文传输。仅建议本机或可信内网使用。' },
  {
    value: 'prefer',
    label: '优先（prefer）',
    desc: '服务器支持则加密，不支持则回落明文。不校验证书。',
  },
  {
    value: 'require',
    label: '要求（require）',
    desc: '强制加密传输，但不校验服务器证书是否可信。可防窃听，不防中间人。',
  },
  {
    value: 'verify-ca',
    label: '校验 CA（verify-ca）',
    desc: '加密并校验服务器证书由受信任的 CA 签发，不校验主机名。',
  },
  {
    value: 'verify-full',
    label: '完全校验（verify-full）',
    desc: '加密 + 校验 CA + 校验主机名，最安全。需要证书 CN/SAN 与主机名一致。',
  },
];

type TabKey = 'general' | 'ssl' | 'ssh' | 'advanced';

export function ConnectionDialog({
  initial,
  onClose,
}: {
  initial?: ConnectionInput | null;
  onClose: () => void;
}) {
  const [form, setForm] = useState<ConnectionInput>(() => ({
    ...EMPTY,
    ...(initial ?? {}),
    // 老连接只有 ssl 布尔值：换算成模式
    ssl_mode: initial?.ssl_mode || (initial?.ssl ? 'require' : 'disable'),
    connect_timeout_secs:
      initial?.connect_timeout_secs ?? useApp.getState().settings.defaultConnectTimeout,
  }));
  const [ssh, setSsh] = useState<SshInput | null>(initial?.ssh ?? null);
  const [proxy, setProxy] = useState<ProxyInput | null>(
    initial?.proxy
      ? { ...initial.proxy, password: '' }
      : null,
  );
  const [tab, setTab] = useState<TabKey>('general');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const loadConnections = useApp((s) => s.loadConnections);
  const allConns = useApp((s) => s.connections);
  const groups = [...new Set(allConns.map((c) => (c.group_name ?? '').trim()).filter(Boolean))];

  const upd = (patch: Partial<ConnectionInput>) => setForm({ ...form, ...patch });
  const updSsh = (patch: Partial<SshInput>) => setSsh({ ...(ssh ?? EMPTY_SSH), ...patch });

  const isFile = form.kind === 'sqlite';
  const noTunnel = form.kind === 'sqlite' || form.kind === 'snowflake';
  const mode = form.ssl_mode || 'disable';
  const sslOn = mode !== 'disable';

  const payload = (): ConnectionInput => ({
    ...form,
    // 布尔值保持与后端老字段一致
    ssl: sslOn,
    ssh: !noTunnel && ssh && ssh.host.trim() ? ssh : null,
    proxy: !noTunnel && proxy && proxy.host.trim() ? proxy : null,
  });

  const tunnelConflict =
    !noTunnel && !!ssh?.host.trim() && !!proxy?.host.trim();

  /** 保存前的基础校验：非 SQLite 必须有主机，端口必须合法 */
  const validate = (requireName: boolean): string | null => {
    if (requireName && !form.name.trim()) return '请填写连接名称';
    if (isFile) {
      if (!form.file?.trim()) return '请选择 SQLite 数据库文件';
      return null;
    }
    if (!form.host.trim()) return '请填写主机地址';
    if (!form.port || form.port < 1 || form.port > 65535) return '端口必须在 1-65535 之间';
    return null;
  };

  const test = async () => {
    if (tunnelConflict) {
      setMsg('❌ SSH 隧道和代理不能同时启用，请只保留一个');
      return;
    }
    const err = validate(false);
    if (err) {
      setMsg(`❌ ${err}`);
      return;
    }
    setBusy(true);
    setMsg(!noTunnel && ssh?.host ? '通过 SSH 隧道测试中…' : '测试中…');
    try {
      const v = await api.connectionTest(payload());
      setMsg(`✅ 连接成功：${v}`);
    } catch (e) {
      setMsg(`❌ ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (tunnelConflict) {
      setMsg('❌ SSH 隧道和代理不能同时启用，请只保留一个');
      return;
    }
    const err = validate(true);
    if (err) {
      setMsg(`❌ ${err}`);
      return;
    }
    setBusy(true);
    try {
      await api.connectionSave(payload());
      await loadConnections();
      onClose();
    } catch (e) {
      setMsg(`❌ ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const pickFile = async (
    title: string,
    apply: (p: string) => void,
    filters?: { name: string; extensions: string[] }[],
  ) => {
    try {
      const p = await open({ title, multiple: false, directory: false, filters });
      if (typeof p === 'string') apply(p);
    } catch (e) {
      setMsg(String(e));
    }
  };

  const dialogRef = useDialogKeys(onClose, busy);

  const TABS: { key: TabKey; label: string; dot?: boolean }[] = [
    { key: 'general', label: '常规' },
    { key: 'ssl', label: 'SSL', dot: sslOn },
    { key: 'ssh', label: 'SSH 隧道', dot: !!ssh?.host },
    { key: 'advanced', label: '高级' },
  ];

  return (
    // 点击遮罩不关闭：连接信息（主机 / 密码 / SSH 隧道…）填一半误点一下就全丢了，
    // 只允许「取消」按钮或 Esc 关闭。
    <div className="dialog-overlay">
      <div
        className="dialog wide-conn"
        ref={dialogRef}
        onKeyDown={(e) => {
          // Enter 提交（下拉框/多行输入除外）
          if (e.key !== 'Enter' || busy || !form.name) return;
          const t = e.target as HTMLElement;
          if (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
          e.preventDefault();
          void save();
        }}
      >
        <h3>{form.id ? '编辑连接' : '新建连接'}</h3>

        <div className="conn-tabs">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`conn-tab ${tab === t.key ? 'active' : ''}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
              {t.dot && <span className="tab-dot" />}
            </button>
          ))}
        </div>

        {/* ------------------------------------------------ 常规 */}
        {tab === 'general' && (
          <div className="conn-pane">
            <fieldset className="group-box">
              <legend>常规</legend>
            <div className="form-grid">
              <label>
                连接名
                <input
                  value={form.name}
                  onChange={(e) => upd({ name: e.target.value })}
                  placeholder="本地 MySQL"
                  autoFocus
                />
              </label>

              <label>
                类型
                <select
                  value={form.kind}
                  onChange={(e) => {
                    const kind = e.target.value as DbKind;
                    if (kind === 'snowflake' || kind === 'sqlite') {
                      setSsh(null);
                      setProxy(null);
                    }
                    upd({
                      kind,
                      port:
                        kind === 'postgres' || kind === 'gauss'
                          ? 5432
                          : kind === 'sqlite'
                            ? 0
                            : kind === 'sqlserver'
                              ? 1433
                              : kind === 'redis'
                                ? 6379
                                : kind === 'mongodb'
                                  ? 27017
                                  : kind === 'oracle'
                                    ? 1521
                                    : kind === 'snowflake'
                                      ? 443
                                      : kind === 'dm'
                                        ? 5236
                                        : 3306,
                    });
                  }}
                >
                  <option value="mysql">MySQL</option>
                  <option value="mariadb">MariaDB</option>
                  <option value="postgres">PostgreSQL</option>
                  <option value="sqlite">SQLite</option>
                  <option value="sqlserver">SQL Server</option>
                  <option value="redis">Redis</option>
                  <option value="mongodb">MongoDB</option>
                  <option value="gauss">GaussDB</option>
                  <option value="oracle">Oracle</option>
                  <option value="snowflake">Snowflake</option>
                  <option value="dm">达梦 DM</option>
                </select>
              </label>
            </div>
            </fieldset>

            <fieldset className="group-box">
              <legend>{isFile ? '数据库文件' : '服务器'}</legend>
            {isFile ? (
              <label>
                数据库文件路径
                <div className="row">
                  <input
                    value={form.file ?? ''}
                    onChange={(e) => upd({ file: e.target.value })}
                    placeholder="/path/to/test.db"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void pickFile('选择 SQLite 数据库', (p) => upd({ file: p }), [
                        { name: 'SQLite', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] },
                        { name: '全部文件', extensions: ['*'] },
                      ])
                    }
                  >
                    浏览
                  </button>
                </div>
              </label>
            ) : (
              <>
                <div className="form-grid">
                  <label style={{ flex: 3 }}>
                    主机
                    <input
                      value={form.host}
                      onChange={(e) => upd({ host: e.target.value })}
                      placeholder={
                        form.kind === 'snowflake'
                        ? '账户标识，如 xy12345.us-east-1'
                        : form.kind === 'dm'
                          ? '主机名或 IP'
                          : ''
                      }
                    />
                  </label>
                  <label style={{ flex: 1 }}>
                    端口
                    <input
                      type="number"
                      value={form.port ?? 3306}
                      onChange={(e) => upd({ port: Number(e.target.value) })}
                    />
                  </label>
                </div>

                <div className="form-grid">
                  <label style={{ flex: 1 }}>
                    用户名
                    <input
                      value={form.username}
                      onChange={(e) => upd({ username: e.target.value })}
                    />
                  </label>
                  <label style={{ flex: 1 }}>
                    密码
                    <input
                      type="password"
                      value={form.password ?? ''}
                      onChange={(e) => upd({ password: e.target.value })}
                      placeholder={form.id ? '留空则保持不变' : ''}
                    />
                  </label>
                </div>

                <label>
                  {form.kind === 'oracle'
                    ? '服务名（可选，默认 ORCL）'
                    : form.kind === 'snowflake'
                      ? '数据库（可选）'
                      : form.kind === 'dm'
                        ? '模式（可选，默认登录用户）'
                        : '默认数据库（可选）'}
                  <input
                    value={form.database ?? ''}
                    onChange={(e) => upd({ database: e.target.value })}
                    placeholder={
                      form.kind === 'oracle' ? 'ORCL / FREEPDB1' : '留空则连接后手动选择'
                    }
                  />
                </label>
              </>
            )}
            </fieldset>

            <fieldset className="group-box">
              <legend>显示</legend>
            <div className="form-grid">
              <label>
                分组
                <input
                  value={form.group_name ?? ''}
                  onChange={(e) => upd({ group_name: e.target.value })}
                  placeholder="留空表示不分组"
                  list="conn-groups"
                />
                <datalist id="conn-groups">
                  {groups.map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
              </label>

              <label>
                颜色
                <div className="color-row">
                  <button
                    type="button"
                    className={`color-swatch none ${!form.color ? 'sel' : ''}`}
                    title="无颜色"
                    onClick={() => upd({ color: null })}
                  >
                    <Icon name="close" size={9} />
                  </button>
                  {CONN_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`color-swatch ${form.color === c ? 'sel' : ''}`}
                      style={{ background: c }}
                      title={c}
                      onClick={() => upd({ color: c })}
                    />
                  ))}
                </div>
              </label>
            </div>
            </fieldset>
          </div>
        )}

        {/* ------------------------------------------------ SSL */}
        {tab === 'ssl' && (
          <div className="conn-pane">
            {isFile ? (
              <div className="hint">SQLite 是本地文件，不涉及网络传输，无需 SSL。</div>
            ) : (
              <>
                <label>
                  SSL 模式
                  <select
                    value={mode}
                    onChange={(e) => upd({ ssl_mode: e.target.value, ssl: e.target.value !== 'disable' })}
                  >
                    {SSL_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="hint ssl-desc">
                  {SSL_MODES.find((m) => m.value === mode)?.desc}
                </div>

                {sslOn && (
                  <>
                    <label>
                      CA 证书（可选）
                      <div className="row">
                        <input
                          value={form.ssl_ca ?? ''}
                          onChange={(e) => upd({ ssl_ca: e.target.value })}
                          placeholder="留空则使用系统内置根证书"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            void pickFile('选择 CA 证书', (p) => upd({ ssl_ca: p }), [
                              { name: '证书', extensions: ['pem', 'crt', 'cer'] },
                              { name: '全部文件', extensions: ['*'] },
                            ])
                          }
                        >
                          浏览
                        </button>
                      </div>
                    </label>

                    <div className="form-grid">
                      <label>
                        客户端证书（可选）
                        <div className="row">
                          <input
                            value={form.ssl_cert ?? ''}
                            onChange={(e) => upd({ ssl_cert: e.target.value })}
                            placeholder="双向 TLS 时填写"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void pickFile('选择客户端证书', (p) => upd({ ssl_cert: p }), [
                                { name: '证书', extensions: ['pem', 'crt', 'cer'] },
                                { name: '全部文件', extensions: ['*'] },
                              ])
                            }
                          >
                            浏览
                          </button>
                        </div>
                      </label>
                      <label>
                        客户端私钥（可选）
                        <div className="row">
                          <input
                            value={form.ssl_key ?? ''}
                            onChange={(e) => upd({ ssl_key: e.target.value })}
                            placeholder="与客户端证书配对"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void pickFile('选择客户端私钥', (p) => upd({ ssl_key: p }), [
                                { name: '私钥', extensions: ['pem', 'key'] },
                                { name: '全部文件', extensions: ['*'] },
                              ])
                            }
                          >
                            浏览
                          </button>
                        </div>
                      </label>
                    </div>

                    {(mode === 'verify-ca' || mode === 'verify-full') && !form.ssl_ca && (
                      <div className="hint warn">
                        {mode === 'verify-full' ? '完全校验' : '校验 CA'} 模式下建议指定 CA
                        证书；留空将使用系统内置根证书，自签证书会校验失败。
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* ------------------------------------------------ SSH */}
        {tab === 'ssh' && (
          <div className="conn-pane">
            {form.kind === 'snowflake' && (
              <div className="opt-note">
                Snowflake 通过 HTTPS API 连接，SSH 隧道暂不适用；如需代理，请在系统层配置 HTTPS 代理。
              </div>
            )}
            {form.kind === 'sqlite' && (
              <div className="opt-note">SQLite 是本地文件数据库，不需要 SSH 隧道。</div>
            )}
            <label className="checkbox-inline ssh-toggle">
              <input
                type="checkbox"
                checked={!!ssh}
                disabled={noTunnel}
                onChange={(e) => setSsh(e.target.checked ? { ...EMPTY_SSH } : null)}
              />
              <Icon name="terminal" size={12} />
              通过 SSH 隧道连接
            </label>

            {ssh ? (
              <div className="ssh-body">
                <div className="form-grid">
                  <label style={{ flex: 3 }}>
                    SSH 主机
                    <input
                      value={ssh.host}
                      onChange={(e) => updSsh({ host: e.target.value })}
                      placeholder="jump.example.com"
                    />
                  </label>
                  <label style={{ flex: 1 }}>
                    端口
                    <input
                      type="number"
                      value={ssh.port}
                      onChange={(e) => updSsh({ port: Number(e.target.value) })}
                    />
                  </label>
                </div>

                <div className="form-grid">
                  <label style={{ flex: 1 }}>
                    SSH 用户名
                    <input
                      value={ssh.username}
                      onChange={(e) => updSsh({ username: e.target.value })}
                      placeholder="root"
                    />
                  </label>
                  <label style={{ flex: 1 }}>
                    认证方式
                    <select
                      value={ssh.auth_type}
                      onChange={(e) =>
                        updSsh({ auth_type: e.target.value as 'password' | 'key' })
                      }
                    >
                      <option value="password">密码</option>
                      <option value="key">私钥</option>
                    </select>
                  </label>
                </div>

                {ssh.auth_type === 'password' ? (
                  <label>
                    SSH 密码
                    <input
                      type="password"
                      value={ssh.password ?? ''}
                      onChange={(e) => updSsh({ password: e.target.value })}
                      placeholder={initial?.ssh?.has_secret ? '留空则保持不变' : ''}
                    />
                  </label>
                ) : (
                  <>
                    <label>
                      私钥文件
                      <div className="row">
                        <input
                          value={ssh.key_path ?? ''}
                          onChange={(e) => updSsh({ key_path: e.target.value })}
                          placeholder="~/.ssh/id_ed25519"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            void pickFile('选择 SSH 私钥', (p) => updSsh({ key_path: p }))
                          }
                        >
                          浏览
                        </button>
                      </div>
                    </label>
                    <label>
                      私钥口令（可选）
                      <input
                        type="password"
                        value={ssh.passphrase ?? ''}
                        onChange={(e) => updSsh({ passphrase: e.target.value })}
                        placeholder={initial?.ssh?.has_secret ? '留空则保持不变' : ''}
                      />
                    </label>
                  </>
                )}

                <div className="hint ssh-hint">
                  隧道建立后，数据库连接会走 127.0.0.1 的本地端口转发，无需数据库暴露公网。
                </div>
              </div>
            ) : (
              <div className="hint">
                启用后可通过跳板机访问内网数据库。SSH 密码/私钥口令存放在系统密钥库，不落明文。
              </div>
            )}
          </div>
        )}

        {/* ------------------------------------------------ 高级 */}
        {tab === 'advanced' && (
          <div className="conn-pane">
            {!isFile && (
              <label>
                连接字符集
                <input
                  value={form.charset ?? ''}
                  onChange={(e) => upd({ charset: e.target.value })}
                  placeholder="留空使用服务器默认（如 utf8mb4）"
                />
                <span className="hint">
                  MySQL/MariaDB 会以 <code>SET NAMES</code> 生效；PostgreSQL 由服务端决定。
                </span>
              </label>
            )}

            {form.kind === 'redis' && (
              <div className="opt-note">
                Redis 哨兵：主机填 <code>sentinel://h1:26379,h2:26379/master</code>，
                驱动会自动发现主节点；用户名 / 密码同时用于哨兵和主节点。
              </div>
            )}

            <label>
              连接超时（秒）
              <input
                type="number"
                min={1}
                max={600}
                value={form.connect_timeout_secs ?? 10}
                onChange={(e) => upd({ connect_timeout_secs: Number(e.target.value) })}
              />
              <span className="hint">建立连接的最长等待时间，超时后报错而不是一直转圈。</span>
            </label>

            {(form.kind === 'mysql' ||
              form.kind === 'mariadb' ||
              form.kind === 'postgres') && (
              <fieldset className="group-box">
                <legend>SQL 兼容性</legend>
                <label className="ssh-toggle">
                  <input
                    type="checkbox"
                    checked={!!form.legacy_syntax}
                    onChange={(e) => upd({ legacy_syntax: e.target.checked })}
                  />
                  使用旧版语法
                </label>
                <div className="hint">
                  MySQL 5.7：用 <code>CHANGE COLUMN</code> 代替 <code>RENAME COLUMN</code>；
                  PostgreSQL 9.x：用 <code>SERIAL / BIGSERIAL</code> 代替{' '}
                  <code>GENERATED ... AS IDENTITY</code>。
                </div>
              </fieldset>
            )}

            {!isFile && (
            <fieldset className="group-box">
              <legend>代理（SOCKS5 / HTTP CONNECT）</legend>
              <label className="ssh-toggle">
                <input
                  type="checkbox"
                  checked={!!proxy}
                  disabled={noTunnel}
                  onChange={(e) =>
                    setProxy(
                      e.target.checked
                        ? { kind: 'socks5', host: '', port: 1080, username: '', password: '' }
                        : null,
                    )
                  }
                />
                通过代理连接
              </label>
              {form.kind === 'snowflake' && (
                <div className="opt-note">
                  Snowflake 使用 HTTPS API，暂不支持 SOCKS5 / HTTP CONNECT 本地端口转发。
                </div>
              )}
              {form.kind === 'sqlite' && (
                <div className="opt-note">SQLite 是本地文件数据库，不需要代理。</div>
              )}
              {proxy && (
                <div className="ssh-body">
                  <div className="form-grid">
                    <label>
                      类型
                      <select
                        value={proxy.kind}
                        onChange={(e) => setProxy({ ...proxy, kind: e.target.value })}
                      >
                        <option value="socks5">SOCKS5</option>
                        <option value="http">HTTP CONNECT</option>
                      </select>
                    </label>
                    <label style={{ flex: 3 }}>
                      代理主机
                      <input
                        value={proxy.host}
                        onChange={(e) => setProxy({ ...proxy, host: e.target.value })}
                        placeholder="127.0.0.1"
                      />
                    </label>
                    <label style={{ flex: 1 }}>
                      端口
                      <input
                        type="number"
                        value={proxy.port}
                        onChange={(e) => setProxy({ ...proxy, port: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <div className="form-grid">
                    <label>
                      用户名（可选）
                      <input
                        value={proxy.username ?? ''}
                        onChange={(e) => setProxy({ ...proxy, username: e.target.value })}
                      />
                    </label>
                    <label>
                      密码（可选）
                      <input
                        type="password"
                        value={proxy.password ?? ''}
                        onChange={(e) => setProxy({ ...proxy, password: e.target.value })}
                        placeholder={form.id ? '留空则保持不变' : ''}
                      />
                    </label>
                  </div>
                  <div className="hint">
                    走本地端口转发：驱动连 <code>127.0.0.1</code> 的临时端口，由代理转发到目标库。
                    与 SSH 隧道互斥，只能启用一个。
                  </div>
                </div>
              )}
            </fieldset>
            )}

            <div className="hint">
              提示：SSL 证书与 SSH 密钥路径只保存路径，不复制文件内容；换机器后需要重新指定。
            </div>
          </div>
        )}

        {msg && <div className="dialog-msg">{msg}</div>}

        <div className="dialog-footer">
          <button onClick={test} disabled={busy}>
            <Icon name="check" /> 测试连接
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="primary" onClick={save} disabled={busy || !form.name}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
