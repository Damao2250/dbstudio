import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { CellValue } from './types';

/**
 * api.ts 是前后端唯一的通道，必须逐行验证：
 *  - 命令名拼错 → 运行时才炸
 *  - 参数名拼错 → serde 静默忽略（踩过）
 *  - 默认值没生效 → 分页/行数上限不对
 *  - Channel 没接上 → 流式结果收不到
 */

const calls: { cmd: string; args: unknown }[] = [];
let impl: (cmd: string, args: unknown) => unknown = () => null;

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return Promise.resolve(impl(cmd, args));
  },
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));

import * as apiMod from './api';

const { api } = apiMod;
// 顶层导出（不在 api 对象里）
const {
  backupStart,
  restoreStart,
  backupCancel,
  taskList,
  taskSave,
  taskDelete,
  taskRunNow,
  formatSql,
  importSheets,
  importPreview,
  importRun,
  serverProcesses,
  serverKill,
  serverStatus,
  serverVariables,
  dataDictionary,
  saveTextFile,
  dictionaryExport,
  usersList,
  userGrants,
  userCreate,
  userDrop,
  userSetPassword,
  userGrant,
  userRevoke,
  userPrivileges,
  dataSyncKeyCandidates,
  dataSyncPlan,
  dataSyncApply,
  pluginList,
  pluginSave,
  pluginDelete,
  pluginTest,
  pluginQuery,
} = apiMod;

beforeEach(() => {
  calls.length = 0;
  impl = () => null;
});

/** 取最后一次调用的参数对象 */
const lastArgs = () => calls[calls.length - 1].args as Record<string, unknown>;

describe('连接相关', () => {
  it('connectionsList', async () => {
    await api.connectionsList();
    expect(calls[0]).toEqual({ cmd: 'connections_list', args: undefined });
  });

  it('connectionSave 把输入包在 input 字段里', async () => {
    const input = { name: 'x', kind: 'mysql' } as never;
    await api.connectionSave(input);
    expect(calls[0].cmd).toBe('connection_save');
    expect(lastArgs()).toEqual({ input });
  });

  it('connectionDelete 传 id', async () => {
    await api.connectionDelete('c1');
    expect(calls[0]).toEqual({ cmd: 'connection_delete', args: { id: 'c1' } });
  });

  it('connectionTest 传 input', async () => {
    const input = { name: 'x' } as never;
    await api.connectionTest(input);
    expect(lastArgs()).toEqual({ input });
  });
});

describe('会话', () => {
  it('sessionOpen 传 connectionId（camelCase）', async () => {
    await api.sessionOpen('c1');
    expect(calls[0]).toEqual({ cmd: 'session_open', args: { connectionId: 'c1' } });
  });

  it('sessionClose 传 sessionId', async () => {
    await api.sessionClose('s1');
    expect(calls[0]).toEqual({ cmd: 'session_close', args: { sessionId: 's1' } });
  });
});

describe('查询', () => {
  it('queryExecute 默认 pageSize=500 / maxRows=200000', async () => {
    await api.queryExecute({ sessionId: 's1', sql: 'SELECT 1', onEvent: () => {} });
    expect(calls[0].cmd).toBe('query_execute');
    const a = lastArgs();
    expect(a.pageSize).toBe(500);
    expect(a.maxRows).toBe(200_000);
    expect(a.sessionId).toBe('s1');
    expect(a.sql).toBe('SELECT 1');
  });

  it('queryExecute 尊重显式传入的 pageSize / maxRows', async () => {
    await api.queryExecute({
      sessionId: 's1',
      sql: 'x',
      pageSize: 10,
      maxRows: 20,
      onEvent: () => {},
    });
    const a = lastArgs();
    expect(a.pageSize).toBe(10);
    expect(a.maxRows).toBe(20);
  });

  it('queryExecute 把 Channel 挂到 onEvent 上', async () => {
    const events: unknown[] = [];
    await api.queryExecute({ sessionId: 's1', sql: 'x', onEvent: (e) => events.push(e) });
    const ch = lastArgs().onEvent as { onmessage: ((e: unknown) => void) | null };
    expect(ch).toBeTruthy();
    expect(typeof ch.onmessage).toBe('function');
    ch.onmessage?.({ event: 'started' });
    expect(events).toEqual([{ event: 'started' }]);
  });

  it('queryCancel 传 sessionId + queryId', async () => {
    await api.queryCancel('s1', 'q1');
    expect(calls[0]).toEqual({
      cmd: 'query_cancel',
      args: { sessionId: 's1', queryId: 'q1' },
    });
  });

  it('sqlExec 传 sessionId + sql', async () => {
    await api.sqlExec('s1', 'UPDATE t SET a=1');
    expect(lastArgs()).toEqual({ sessionId: 's1', sql: 'UPDATE t SET a=1' });
  });
});

describe('元数据', () => {
  it('metaDatabases', async () => {
    await api.metaDatabases('s1');
    expect(calls[0]).toEqual({ cmd: 'meta_databases', args: { sessionId: 's1' } });
  });

  it('metaTables', async () => {
    await api.metaTables('s1', 'db');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db' });
  });

  it('columnDistinctValues 带 limit', async () => {
    await api.columnDistinctValues('s1', 'db', 't', 'col', 50);
    expect(calls[0].cmd).toBe('column_distinct_values');
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      table: 't',
      column: 'col',
      limit: 50,
    });
  });

  it('columnDistinctValues 不传 limit 时是 undefined（后端用默认值）', async () => {
    await api.columnDistinctValues('s1', 'db', 't', 'col');
    expect(lastArgs().limit).toBeUndefined();
  });

  it('metaColumns / metaIndexes', async () => {
    await api.metaColumns('s1', 'db', 't');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', table: 't' });
    await api.metaIndexes('s1', 'db', 't');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', table: 't' });
  });

  it('metaForeignKeys 只到库级', async () => {
    await api.metaForeignKeys('s1', 'db');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db' });
  });

  it('objectDrop / metaObjectDdl 传 kind', async () => {
    await api.objectDrop('s1', 'db', 'v1', 'view');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', name: 'v1', kind: 'view' });
    await api.metaObjectDdl('s1', 'db', 'v1', 'view');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', name: 'v1', kind: 'view' });
  });

  it('metaDdl / metaPrimaryKey', async () => {
    await api.metaDdl('s1', 'db', 't');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', table: 't' });
    await api.metaPrimaryKey('s1', 'db', 't');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', table: 't' });
  });
});

describe('数据分页', () => {
  it('dataPage 默认 limit=200 / offset=0', async () => {
    await api.dataPage({ sessionId: 's1', database: 'db', table: 't' });
    const a = lastArgs();
    expect(a.limit).toBe(200);
    expect(a.offset).toBe(0);
    expect(a.orderBy).toBeNull();
    expect(a.filter).toBeNull();
  });

  it('dataPage 透传 orderBy / filter', async () => {
    await api.dataPage({
      sessionId: 's1',
      database: 'db',
      table: 't',
      limit: 50,
      offset: 100,
      orderBy: '`a` ASC',
      filter: 'a > 1',
    });
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      table: 't',
      limit: 50,
      offset: 100,
      orderBy: '`a` ASC',
      filter: 'a > 1',
      withTotal: true,
    });
  });

  it('dataPage 的 offset=0 不会被 ?? 吞掉', async () => {
    await api.dataPage({ sessionId: 's1', database: 'db', table: 't', offset: 0 });
    expect(lastArgs().offset).toBe(0);
  });
});

describe('行编辑', () => {
  it('rowInsert', async () => {
    await api.rowInsert('s1', 'db', 't', [['a', { t: 'Int', v: 1 }]]);
    expect(calls[0].cmd).toBe('row_insert');
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      table: 't',
      values: [['a', { t: 'Int', v: 1 }]],
    });
  });

  it('rowUpdate 传 changes + pk', async () => {
    const original: [string, CellValue][] = [['a', { t: 'Int', v: 1 }]];
    await api.rowUpdate('s1', 'db', 't', [['a', { t: 'Int', v: 2 }]], [['id', { t: 'Int', v: 1 }]], original);
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      table: 't',
      set: [['a', { t: 'Int', v: 2 }]],
      original,
      pk: [['id', { t: 'Int', v: 1 }]],
    });
  });

  it('rowDelete 传 pk', async () => {
    await api.rowDelete('s1', 'db', 't', [['id', { t: 'Int', v: 1 }]]);
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      table: 't',
      pk: [['id', { t: 'Int', v: 1 }]],
    });
  });
});

describe('表结构', () => {
  it('tablePreviewCreate 传 spec', async () => {
    const spec = { name: 't', columns: [] } as never;
    await api.tablePreviewCreate('s1', 'db', spec);
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', spec });
  });

  it('tablePreviewAlter 传 spec + original', async () => {
    const spec = { name: 't', columns: [] } as never;
    const original = { name: 't', columns: [] } as never;
    await api.tablePreviewAlter('s1', 'db', 't', spec, original);
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      table: 't',
      desired: spec,
      original,
    });
  });

  it('tableDrop / tableTruncate', async () => {
    await api.tableDrop('s1', 'db', 't');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', table: 't' });
    await api.tableTruncate('s1', 'db', 't');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', table: 't' });
  });
});

describe('导出 / 导入', () => {
  it('exportQuery 传 sql + path + format + table', async () => {
    await api.exportQuery({
      sessionId: 's1',
      sql: 'SELECT 1',
      path: '/tmp/a.csv',
      format: 'csv',
      table: 't',
    });
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      sql: 'SELECT 1',
      path: '/tmp/a.csv',
      format: 'csv',
      table: 't',
    });
  });

  it('importPreview 传 5 个定位参数 + options', async () => {
    const options = { format: 'csv' } as never;
    await importPreview('s1', 'db', 't', '/tmp/a.csv', options);
    expect(calls[0].cmd).toBe('import_preview');
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      table: 't',
      path: '/tmp/a.csv',
      options,
    });
  });

  it('importSheets', async () => {
    await importSheets('/tmp/a.xlsx');
    expect(lastArgs()).toEqual({ path: '/tmp/a.xlsx' });
  });

  it('importRun 带 Channel', async () => {
    const spec = { format: 'csv' } as never;
    await importRun(spec, {} as never);
    expect(calls[0].cmd).toBe('import_run');
    expect(lastArgs().onEvent).toBeTruthy();
    expect(lastArgs().spec).toBe(spec);
  });
});

describe('传输 / 同步 / 备份', () => {
  it('transferPreview 默认 limit=20', async () => {
    await api.transferPreview('s1', 'SELECT 1');
    expect(lastArgs()).toEqual({ sessionId: 's1', sql: 'SELECT 1', limit: 20 });
  });

  it('transferStart 带 Channel', async () => {
    const spec = {} as never;
    await api.transferStart({ spec, transferId: 'task1', onEvent: () => {} });
    expect(lastArgs().transferId).toBe('task1');
    expect(lastArgs().onEvent).toBeTruthy();
    expect(lastArgs().spec).toBe(spec);
  });

  it('transferCancel 指定任务', async () => {
    await api.transferCancel('task1');
    expect(calls[0]).toEqual({ cmd: 'transfer_cancel', args: { transferId: 'task1' } });
  });

  it('schemaCompare 传对象参数，options 默认 null', async () => {
    await api.schemaCompare({
      sourceSession: 's1',
      sourceDb: 'db1',
      targetSession: 's2',
      targetDb: 'db2',
    });
    expect(lastArgs()).toEqual({
      sourceSession: 's1',
      sourceDb: 'db1',
      targetSession: 's2',
      targetDb: 'db2',
      options: null,
    });
  });

  it('schemaApply 传 targetSession + statements', async () => {
    await api.schemaApply('s1', ['CREATE TABLE t (id int)']);
    expect(lastArgs()).toEqual({
      targetSession: 's1',
      statements: ['CREATE TABLE t (id int)'],
    });
  });

  it('backupStart 带 Channel', async () => {
    const options = {} as never;
    await backupStart('s1', 'db', '/tmp/a.sql', options, () => {});
    expect(lastArgs().onEvent).toBeTruthy();
    expect(lastArgs().path).toBe('/tmp/a.sql');
  });

  it('restoreStart 带 Channel', async () => {
    const options = {} as never;
    await restoreStart('s1', '/tmp/a.sql', options, () => {});
    expect(lastArgs().onEvent).toBeTruthy();
  });

  it('backupCancel 无参', async () => {
    await backupCancel();
    expect(calls[0]).toEqual({ cmd: 'backup_cancel', args: undefined });
  });
});

describe('计划任务', () => {
  it('taskList 无参', async () => {
    await taskList();
    expect(calls[0]).toEqual({ cmd: 'task_list', args: undefined });
  });

  it('taskSave 传 task', async () => {
    const task = { name: 'x' } as never;
    await taskSave(task);
    expect(lastArgs()).toEqual({ task });
  });

  it('taskDelete / taskRunNow', async () => {
    await taskDelete('t1');
    expect(lastArgs()).toEqual({ id: 't1' });
    await taskRunNow('t1');
    expect(lastArgs()).toEqual({ id: 't1' });
  });
});

describe('服务器监控', () => {
  it('serverProcesses / serverStatus / serverVariables', async () => {
    await serverProcesses('s1');
    expect(lastArgs()).toEqual({ sessionId: 's1' });
    await serverStatus('s1');
    expect(lastArgs()).toEqual({ sessionId: 's1' });
    await serverVariables('s1');
    expect(lastArgs()).toEqual({ sessionId: 's1' });
  });

  it('serverKill 传 id', async () => {
    await serverKill('s1', '42');
    expect(lastArgs()).toEqual({ sessionId: 's1', id: '42' });
  });
});

describe('用户权限', () => {
  it('usersList', async () => {
    await usersList('s1');
    expect(lastArgs()).toEqual({ sessionId: 's1' });
  });

  it('userGrants', async () => {
    await userGrants('s1', 'u', 'h');
    expect(lastArgs()).toEqual({ sessionId: 's1', name: 'u', host: 'h' });
  });

  it('userCreate / userDrop / userSetPassword', async () => {
    const spec = {} as never;
    await userCreate('s1', spec);
    expect(lastArgs()).toEqual({ sessionId: 's1', spec });
    await userDrop('s1', 'u', 'h');
    expect(lastArgs()).toEqual({ sessionId: 's1', name: 'u', host: 'h' });
    await userSetPassword('s1', 'u', 'h', 'p');
    expect(lastArgs()).toEqual({ sessionId: 's1', name: 'u', host: 'h', password: 'p' });
  });

  it('userGrant / userRevoke', async () => {
    const spec = {} as never;
    await userGrant('s1', spec);
    expect(lastArgs()).toEqual({ sessionId: 's1', spec });
    await userRevoke('s1', spec);
    expect(lastArgs()).toEqual({ sessionId: 's1', spec });
  });

  it('userPrivileges 无参', async () => {
    await userPrivileges();
    expect(calls[0]).toEqual({ cmd: 'user_privileges', args: undefined });
  });
});

describe('数据同步', () => {
  it('dataSyncPlan 传 args 对象', async () => {
    const args = { srcSessionId: 's1' } as never;
    await dataSyncPlan(args);
    expect(calls[0].cmd).toBe('data_sync_plan');
    expect(lastArgs()).toBe(args);
  });

  it('dataSyncApply 带 Channel', async () => {
    const args = { planId: 'p1' } as never;
    await dataSyncApply(args, {} as never);
    expect(lastArgs().onEvent).toBeTruthy();
  });

  it('dataSyncKeyCandidates', async () => {
    await dataSyncKeyCandidates('s1', 'db', 't');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', table: 't' });
  });
});

describe('插件', () => {
  it('pluginList / pluginDelete', async () => {
    await pluginList();
    expect(calls[0]).toEqual({ cmd: 'plugin_list', args: undefined });
    await pluginDelete('p1');
    expect(lastArgs()).toEqual({ id: 'p1' });
  });

  it('pluginSave 传 def', async () => {
    const def = {} as never;
    await pluginSave(def);
    expect(lastArgs()).toEqual({ def });
  });

  it('pluginTest / pluginQuery 传 id', async () => {
    await pluginTest('p1');
    expect(lastArgs()).toEqual({ id: 'p1' });
    await pluginQuery('p1', 'SELECT 1');
    expect(lastArgs()).toEqual({ id: 'p1', sql: 'SELECT 1' });
  });
});

describe('其他', () => {
  it('explainSql 默认 analyze=false', async () => {
    await api.explainSql('s1', 'SELECT 1');
    expect(lastArgs()).toEqual({ sessionId: 's1', sql: 'SELECT 1', analyze: false });
  });

  it('explainSql 显式 analyze', async () => {
    await api.explainSql('s1', 'SELECT 1', true);
    expect(lastArgs().analyze).toBe(true);
  });

  it('schemaSnapshot', async () => {
    await api.schemaSnapshot('s1', 'db');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db' });
  });

  it('dataDictionary', async () => {
    await dataDictionary('s1', 'db', 'html');
    expect(lastArgs()).toEqual({ sessionId: 's1', database: 'db', format: 'html' });
  });

  it('historyList 默认 200', async () => {
    await api.historyList();
    expect(lastArgs()).toEqual({ limit: 200 });
  });

  it('historyList 显式 limit', async () => {
    await api.historyList(50);
    expect(lastArgs()).toEqual({ limit: 50 });
  });
});

describe('顶层导出函数', () => {
  it('formatSql', async () => {
    impl = () => 'SELECT 1;';
    const out = await formatSql('select 1');
    expect(calls[0].cmd).toBe('format_sql');
    expect(lastArgs()).toEqual({ sql: 'select 1' });
    expect(out).toBe('SELECT 1;');
  });

  it('saveTextFile 传 path + text', async () => {
    impl = () => 7;
    const n = await saveTextFile('/tmp/a.sql', 'SELECT 1');
    expect(calls[0].cmd).toBe('save_text_file');
    expect(lastArgs()).toEqual({ path: '/tmp/a.sql', text: 'SELECT 1' });
    expect(n).toBe(7);
  });

  it('dictionaryExport 传 path + format', async () => {
    impl = () => 100;
    const n = await dictionaryExport('s1', 'db', 'markdown', '/tmp/a.md');
    expect(calls[0].cmd).toBe('dictionary_export');
    expect(lastArgs()).toEqual({
      sessionId: 's1',
      database: 'db',
      format: 'markdown',
      path: '/tmp/a.md',
    });
    expect(n).toBe(100);
  });
});
