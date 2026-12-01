import { describe, expect, it } from 'vitest';
import { buildConnectionUri, isConnectionUri, parseConnectionUri } from './uri';

const base = {
  name: '本地 MySQL',
  kind: 'mysql' as const,
  host: '127.0.0.1',
  port: 3306,
  username: 'root',
  database: 'shop',
  ssl_mode: 'disable',
  charset: null,
  file: null,
  group_name: null,
};

describe('buildConnectionUri', () => {
  it('生成 dbstudio://connect 前缀', () => {
    expect(buildConnectionUri(base).startsWith('dbstudio://connect?')).toBe(true);
  });

  it('中文连接名被正确编码', () => {
    const uri = buildConnectionUri(base);
    expect(uri).toContain('name=%E6%9C%AC%E5%9C%B0+MySQL');
  });

  it('不包含密码字段（URI 会被贴进聊天工具）', () => {
    const uri = buildConnectionUri({ ...base, password: 'hunter2' } as never);
    expect(uri).not.toContain('hunter2');
    expect(uri).not.toContain('password');
  });

  it('ssl_mode=disable 时不写 ssl 参数', () => {
    expect(buildConnectionUri(base)).not.toContain('ssl=');
  });

  it('ssl_mode 非 disable 时写入', () => {
    expect(buildConnectionUri({ ...base, ssl_mode: 'verify-full' })).toContain('ssl=verify-full');
  });

  it('SQLite 只写文件路径，不写主机端口', () => {
    const uri = buildConnectionUri({
      ...base,
      kind: 'sqlite',
      host: '',
      port: 0,
      file: '/data/app.db',
    });
    expect(uri).toContain('file=%2Fdata%2Fapp.db');
    expect(uri).not.toContain('host=');
    expect(uri).not.toContain('port=');
  });
});

describe('parseConnectionUri', () => {
  it('与 build 往返一致', () => {
    const parsed = parseConnectionUri(buildConnectionUri(base))!;
    expect(parsed.kind).toBe('mysql');
    expect(parsed.name).toBe('本地 MySQL');
    expect(parsed.host).toBe('127.0.0.1');
    expect(parsed.port).toBe(3306);
    expect(parsed.username).toBe('root');
    expect(parsed.database).toBe('shop');
    expect(parsed.ssl_mode).toBe('disable');
  });

  it('密码永远为空（不从 URI 读）', () => {
    const parsed = parseConnectionUri(
      'dbstudio://connect?kind=mysql&host=h&user=root&password=secret',
    )!;
    expect(parsed.password).toBe('');
  });

  it('缺主机时返回 null', () => {
    expect(parseConnectionUri('dbstudio://connect?kind=mysql&user=root')).toBeNull();
  });

  it('SQLite 缺文件路径时返回 null', () => {
    expect(parseConnectionUri('dbstudio://connect?kind=sqlite')).toBeNull();
  });

  it('达梦默认端口 5236', () => {
    const parsed = parseConnectionUri('dbstudio://connect?kind=dm&host=h&db=SYSDBA')!;
    expect(parsed.kind).toBe('dm');
    expect(parsed.port).toBe(5236);
  });

  it('Snowflake 默认端口 443', () => {
    const parsed = parseConnectionUri('dbstudio://connect?kind=snowflake&host=xy12345&db=DB')!;
    expect(parsed.kind).toBe('snowflake');
    expect(parsed.port).toBe(443);
  });

  it('Oracle 默认端口 1521', () => {
    const parsed = parseConnectionUri('dbstudio://connect?kind=oracle&host=h&db=ORCL')!;
    expect(parsed.kind).toBe('oracle');
    expect(parsed.port).toBe(1521);
    expect(parsed.database).toBe('ORCL');
  });

  it('未知 kind 返回 null', () => {
    expect(parseConnectionUri('dbstudio://connect?kind=db2&host=h')).toBeNull();
  });

  it('不是本应用的 URI 返回 null', () => {
    expect(parseConnectionUri('https://example.com')).toBeNull();
    expect(parseConnectionUri('')).toBeNull();
    expect(parseConnectionUri('navicat://connect?host=h')).toBeNull();
  });

  it('端口非法时回落到该类型默认端口', () => {
    expect(parseConnectionUri('dbstudio://connect?kind=postgres&host=h&port=abc')!.port).toBe(5432);
    expect(parseConnectionUri('dbstudio://connect?kind=mysql&host=h&port=99999')!.port).toBe(3306);
    expect(parseConnectionUri('dbstudio://connect?kind=mysql&host=h&port=-1')!.port).toBe(3306);
  });

  it('非法 ssl 值退回 disable', () => {
    const p = parseConnectionUri('dbstudio://connect?kind=mysql&host=h&ssl=whatever')!;
    expect(p.ssl_mode).toBe('disable');
    expect(p.ssl).toBe(false);
  });

  it('ssl 非 disable 时同步 ssl 布尔值', () => {
    const p = parseConnectionUri('dbstudio://connect?kind=mysql&host=h&ssl=require')!;
    expect(p.ssl_mode).toBe('require');
    expect(p.ssl).toBe(true);
  });

  it('大小写不敏感的前缀', () => {
    expect(parseConnectionUri('DBSTUDIO://connect?kind=mysql&host=h')).not.toBeNull();
  });

  it('SQLite 往返', () => {
    const p = parseConnectionUri(
      buildConnectionUri({ ...base, kind: 'sqlite', host: '', port: 0, file: '/a/b.db' }),
    )!;
    expect(p.kind).toBe('sqlite');
    expect(p.file).toBe('/a/b.db');
  });
});

describe('isConnectionUri', () => {
  it('只认 dbstudio://connect', () => {
    expect(isConnectionUri('dbstudio://connect?kind=mysql')).toBe(true);
    expect(isConnectionUri('  dbstudio://connect?kind=mysql  ')).toBe(true);
    expect(isConnectionUri('dbstudio://other')).toBe(false);
    expect(isConnectionUri('mysql://root@h/db')).toBe(false);
  });
});
