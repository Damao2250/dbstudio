/**
 * 连接 URI 共享（对齐 Navicat 17 第 21 章「通过 URI 共享」）。
 *
 * 格式：
 * ```
 * dbstudio://connect?kind=mysql&host=127.0.0.1&port=3306&user=root&db=app&name=本地
 * ```
 *
 * 约定：
 * - **永不包含密码**。URI 会被贴进聊天工具 / 工单，密码必须留在系统密钥库。
 * - 解析失败一律返回 `null`，不抛异常（URI 来自外部，不可信）。
 * - 只接受白名单字段，未知参数忽略。
 */

import type { ConnectionInput, DbKind } from './types';

const SCHEME = 'dbstudio://connect';

const KINDS: DbKind[] = [
  'mysql',
  'mariadb',
  'postgres',
  'sqlite',
  'sqlserver',
  'redis',
  'mongodb',
  'gauss',
  'oracle',
  'snowflake',
  'dm',
];

export interface UriSource {
  name: string;
  kind: DbKind;
  host: string;
  port: number;
  username: string;
  database: string | null;
  ssl_mode: string;
  charset: string | null;
  file: string | null;
  group_name: string | null;
}

/** 把连接配置编码成可分享的 URI（不含密码） */
export function buildConnectionUri(c: UriSource): string {
  const p = new URLSearchParams();
  p.set('kind', c.kind);
  if (c.name) p.set('name', c.name);
  if (c.kind === 'sqlite') {
    if (c.file) p.set('file', c.file);
  } else {
    if (c.host) p.set('host', c.host);
    if (c.port) p.set('port', String(c.port));
    if (c.username) p.set('user', c.username);
    if (c.database) p.set('db', c.database);
  }
  if (c.ssl_mode && c.ssl_mode !== 'disable') p.set('ssl', c.ssl_mode);
  if (c.charset) p.set('charset', c.charset);
  if (c.group_name) p.set('group', c.group_name);
  return `${SCHEME}?${p.toString()}`;
}

/** 是否是本应用能识别的连接 URI */
export function isConnectionUri(s: string): boolean {
  return s.trim().toLowerCase().startsWith(SCHEME);
}

const DEFAULT_PORT: Record<DbKind, number> = {
  mysql: 3306,
  mariadb: 3306,
  postgres: 5432,
  sqlite: 0,
  sqlserver: 1433,
  redis: 6379,
  mongodb: 27017,
  gauss: 5432,
  oracle: 1521,
  snowflake: 443,
  dm: 5236,
};

/**
 * 解析连接 URI 成对话框初始值。
 * 非法 / 缺关键字段时返回 null，由调用方提示用户。
 */
export function parseConnectionUri(uri: string): ConnectionInput | null {
  const raw = uri.trim();
  if (!isConnectionUri(raw)) return null;

  let p: URLSearchParams;
  try {
    p = new URL(raw).searchParams;
  } catch {
    // 有些客户端会把 URI 里的 ? 编码掉，退化成手工切分
    const q = raw.indexOf('?');
    if (q < 0) return null;
    p = new URLSearchParams(raw.slice(q + 1));
  }

  const kindRaw = (p.get('kind') ?? 'mysql').toLowerCase();
  const kind = (KINDS as string[]).includes(kindRaw) ? (kindRaw as DbKind) : null;
  if (!kind) return null;

  const file = p.get('file') ?? '';
  const host = p.get('host') ?? '';
  // SQLite 必须有文件路径，其他必须有主机
  if (kind === 'sqlite' ? !file : !host) return null;

  const portRaw = Number(p.get('port'));
  const port =
    Number.isFinite(portRaw) && portRaw > 0 && portRaw < 65536
      ? Math.round(portRaw)
      : DEFAULT_PORT[kind];

  const ssl = p.get('ssl') ?? '';
  const sslMode = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(ssl)
    ? ssl
    : 'disable';

  return {
    name: p.get('name') ?? '',
    kind,
    host,
    port,
    username: p.get('user') ?? '',
    // 密码永远不从 URI 里读
    password: '',
    database: p.get('db') ?? '',
    ssl: sslMode !== 'disable',
    ssl_mode: sslMode,
    ssl_ca: '',
    ssl_cert: '',
    ssl_key: '',
    charset: p.get('charset') ?? '',
    connect_timeout_secs: 10,
    color: null,
    group_name: p.get('group') ?? '',
    file,
    ssh: null,
  };
}
