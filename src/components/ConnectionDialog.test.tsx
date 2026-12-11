import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * ConnectionDialog：四页签（常规 / SSL / SSH / 高级）+ 测试连接 + 保存。
 */

const { openFile, connectionTest, connectionSave } = vi.hoisted(() => ({
  openFile: vi.fn(),
  connectionTest: vi.fn(),
  connectionSave: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...a: unknown[]) => openFile(...a),
  save: () => Promise.resolve(null),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    api: new Proxy(
      {},
      {
        get: (_t, k) => {
          if (k === 'connectionTest') return connectionTest;
          if (k === 'connectionSave') return connectionSave;
          if (k === 'connectionsList') return () => Promise.resolve([]);
          return () => Promise.resolve(null);
        },
      },
    ),
  };
});

import { ConnectionDialog } from './ConnectionDialog';
import { useApp } from '../store/app';
import { CONN_COLORS } from '../lib/colors';
import type { ConnectionInput } from '../lib/types';

const EXISTING: ConnectionInput = {
  id: 'c1',
  name: '生产库',
  kind: 'mysql',
  host: '10.0.0.5',
  port: 3306,
  username: 'app',
  password: '',
  database: 'shop',
  ssl: false,
  ssl_mode: 'disable',
  ssl_ca: '',
  ssl_cert: '',
  ssl_key: '',
  charset: '',
  connect_timeout_secs: 10,
  color: null,
  group_name: '生产',
  file: '',
  ssh: null,
  proxy: null,
};

const tabBtn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('.conn-tab')].find((b) => b.textContent?.startsWith(label)) as HTMLElement;

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLElement;

beforeEach(() => {
  openFile.mockReset().mockResolvedValue('/tmp/ca.pem');
  connectionTest.mockReset().mockResolvedValue('8.0.45');
  connectionSave.mockReset().mockResolvedValue({ id: 'c1' });
  useApp.setState({
    connections: [
      {
        id: 'c1',
        name: '生产库',
        kind: 'mysql',
        host: 'h',
        port: 3306,
        username: 'u',
        database: 'd',
        ssl: false,
        ssl_mode: 'disable',
        ssl_ca: null,
        ssl_cert: null,
        ssl_key: null,
        charset: null,
        connect_timeout_secs: null,
        color: null,
        group_name: '生产',
        file: null,
        ssh: null,
        proxy: null,
        created_at: 0,
      },
    ],
  });
});

afterEach(cleanup);

describe('常规页签', () => {
  it('新建时标题为「新建连接」', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    expect(container.querySelector('h3')?.textContent).toBe('新建连接');
  });

  it('编辑时标题为「编辑连接」并回填', () => {
    const { container } = render(
      createElement(ConnectionDialog, { initial: EXISTING, onClose: vi.fn() }),
    );
    expect(container.querySelector('h3')?.textContent).toBe('编辑连接');
    const name = container.querySelector('input') as HTMLInputElement;
    expect(name.value).toBe('生产库');
  });

  it('渲染十一种数据库类型', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    const opts = [...container.querySelectorAll('select option')].map((o) => o.textContent);
    expect(opts).toEqual([
      'MySQL',
      'MariaDB',
      'PostgreSQL',
      'SQLite',
      'SQL Server',
      'Redis',
      'MongoDB',
      'GaussDB',
      'Oracle',
      'Snowflake',
      '达梦 DM',
    ]);
  });

  it('切到 GaussDB 端口变 5432', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'gauss' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('5432');
  });

  it('切到达梦端口变 5236', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'dm' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('5236');
  });

  it('切到 Snowflake 端口变 443', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'snowflake' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('443');
  });

  it('切到 Oracle 端口变 1521', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'oracle' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('1521');
  });

  it('切到 MongoDB 端口变 27017', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'mongodb' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('27017');
  });

  it('切到 Redis 端口变 6379', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'redis' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('6379');
  });

  it('切到 SQL Server 端口变 1433', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'sqlserver' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('1433');
  });

  it('切到 PostgreSQL 端口变 5432', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'postgres' } });
    const port = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'number',
    ) as HTMLInputElement;
    expect(port.value).toBe('5432');
  });

  it('切到 SQLite 显示文件路径输入', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'sqlite' } });
    expect(container.textContent).toContain('数据库文件路径');
    expect(container.textContent).not.toContain('主机');
  });

  it('SQLite 浏览按钮填路径', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'sqlite' } });
    fireEvent.click(btn(container, '浏览'));
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('input')].some(
          (i) => (i as HTMLInputElement).value === '/tmp/ca.pem',
        ),
      ).toBe(true),
    );
  });

  it('颜色选择：点色块写入', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    const swatches = container.querySelectorAll('.color-swatch');
    fireEvent.click(swatches[1]);
    expect(swatches[1].className).toContain('sel');
  });

  it('颜色选择：点「无颜色」清除', () => {
    const { container } = render(
      createElement(ConnectionDialog, {
        initial: { ...EXISTING, color: CONN_COLORS[0] },
        onClose: vi.fn(),
      }),
    );
    fireEvent.click(container.querySelector('.color-swatch.none')!);
    expect(container.querySelector('.color-swatch.none')!.className).toContain('sel');
  });

  it('分组 datalist 含已有分组', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    const opts = [...container.querySelectorAll('#conn-groups option')].map(
      (o) => (o as HTMLOptionElement).value,
    );
    expect(opts).toContain('生产');
  });

  it('名称为空时保存按钮禁用', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    expect(btn(container, '保存').hasAttribute('disabled')).toBe(true);
  });
});

describe('SSL 页签', () => {
  it('默认禁用模式不显示证书输入', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSL'));
    expect(container.textContent).toContain('SSL 模式');
    expect(container.textContent).not.toContain('CA 证书');
  });

  it('五种模式都有语义说明', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSL'));
    const sel = container.querySelector('.conn-pane select') as HTMLSelectElement;
    const labels = [...sel.options].map((o) => o.textContent);
    expect(labels).toEqual([
      '禁用',
      '优先（prefer）',
      '要求（require）',
      '校验 CA（verify-ca）',
      '完全校验（verify-full）',
    ]);
  });

  it('切到 require 显示证书输入', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSL'));
    fireEvent.change(container.querySelector('.conn-pane select')!, {
      target: { value: 'require' },
    });
    expect(container.textContent).toContain('CA 证书');
    expect(container.textContent).toContain('客户端证书');
    expect(container.textContent).toContain('客户端私钥');
  });

  it('verify-full 且无 CA 时显示黄色告警', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSL'));
    fireEvent.change(container.querySelector('.conn-pane select')!, {
      target: { value: 'verify-full' },
    });
    expect(container.querySelector('.hint.warn')?.textContent).toContain('完全校验');
  });

  it('填了 CA 后告警消失', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSL'));
    fireEvent.change(container.querySelector('.conn-pane select')!, {
      target: { value: 'verify-ca' },
    });
    const caInput = [...container.querySelectorAll('.conn-pane input')][0];
    fireEvent.change(caInput, { target: { value: '/etc/ca.pem' } });
    expect(container.querySelector('.hint.warn')).toBeNull();
  });

  it('SSL 启用时页签有圆点', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSL'));
    fireEvent.change(container.querySelector('.conn-pane select')!, {
      target: { value: 'require' },
    });
    expect(tabBtn(container, 'SSL').querySelector('.tab-dot')).toBeTruthy();
  });

  it('CA 浏览按钮填路径', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSL'));
    fireEvent.change(container.querySelector('.conn-pane select')!, {
      target: { value: 'require' },
    });
    fireEvent.click(btn(container, '浏览'));
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.conn-pane input')].some(
          (i) => (i as HTMLInputElement).value === '/tmp/ca.pem',
        ),
      ).toBe(true),
    );
  });

  it('SQLite 类型下 SSL 页签提示无需 SSL', () => {
    const { container } = render(
      createElement(ConnectionDialog, {
        initial: { ...EXISTING, kind: 'sqlite', file: '/tmp/a.db' },
        onClose: vi.fn(),
      }),
    );
    fireEvent.click(tabBtn(container, 'SSL'));
    expect(container.textContent).toContain('无需 SSL');
  });

  it('老连接 ssl=true 自动换算成 require', () => {
    const { container } = render(
      createElement(ConnectionDialog, {
        initial: { ...EXISTING, ssl: true, ssl_mode: '' },
        onClose: vi.fn(),
      }),
    );
    fireEvent.click(tabBtn(container, 'SSL'));
    const sel = container.querySelector('.conn-pane select') as HTMLSelectElement;
    expect(sel.value).toBe('require');
  });
});

describe('SSH 页签', () => {
  it('默认不启用', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    expect(container.textContent).toContain('启用后可通过跳板机');
    expect(container.querySelector('.ssh-body')).toBeNull();
  });

  it('勾选后显示表单', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    expect(container.querySelector('.ssh-body')).toBeTruthy();
  });

  it('取消勾选后隐藏表单', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    const cb = container.querySelector('.ssh-toggle input')!;
    fireEvent.click(cb);
    fireEvent.click(cb);
    expect(container.querySelector('.ssh-body')).toBeNull();
  });

  it('密码模式显示密码框', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    expect(container.textContent).toContain('SSH 密码');
  });

  it('切到私钥模式显示私钥路径', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    const sel = container.querySelector('.ssh-body select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'key' } });
    expect(container.textContent).toContain('私钥文件');
    expect(container.textContent).toContain('私钥口令');
  });

  it('启用后页签有圆点', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    fireEvent.change(container.querySelector('.ssh-body input')!, {
      target: { value: 'jump.example.com' },
    });
    expect(tabBtn(container, 'SSH 隧道').querySelector('.tab-dot')).toBeTruthy();
  });

  it('已有 SSH 配置时回填', () => {
    const { container } = render(
      createElement(ConnectionDialog, {
        initial: {
          ...EXISTING,
          ssh: {
            host: 'jump',
            port: 2222,
            username: 'ops',
            auth_type: 'key',
            password: '',
            key_path: '~/.ssh/id_ed25519',
            passphrase: '',
            has_secret: true,
          },
        },
        onClose: vi.fn(),
      }),
    );
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    const host = container.querySelector('.ssh-body input') as HTMLInputElement;
    expect(host.value).toBe('jump');
  });
});

describe('高级页签', () => {
  it('显示字符集和超时', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, '高级'));
    expect(container.textContent).toContain('连接字符集');
    expect(container.textContent).toContain('连接超时');
  });

  it('SQLite 不显示字符集', () => {
    const { container } = render(
      createElement(ConnectionDialog, {
        initial: { ...EXISTING, kind: 'sqlite', file: '/tmp/a.db' },
        onClose: vi.fn(),
      }),
    );
    fireEvent.click(tabBtn(container, '高级'));
    expect(container.textContent).not.toContain('连接字符集');
    expect(container.textContent).toContain('连接超时');
  });
});

describe('测试连接 / 保存', () => {
  it('测试成功显示版本', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(btn(container, '测试连接'));
    await waitFor(() => expect(container.querySelector('.dialog-msg')?.textContent).toContain('8.0.45'));
  });

  it('测试失败显示错误', async () => {
    connectionTest.mockRejectedValue(new Error('拒绝连接'));
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(btn(container, '测试连接'));
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('拒绝连接'),
    );
  });

  it('有 SSH 时提示走隧道', async () => {
    let resolveTest: (v: string) => void = () => {};
    connectionTest.mockReturnValue(new Promise<string>((r) => (resolveTest = r)));
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    fireEvent.change(container.querySelector('.ssh-body input')!, {
      target: { value: 'jump' },
    });
    fireEvent.click(btn(container, '测试连接'));
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('SSH 隧道'),
    );
    await act(async () => resolveTest('8.0'));
  });

  it('保存调用 connectionSave 并关闭', async () => {
    const onClose = vi.fn();
    const { container } = render(createElement(ConnectionDialog, { onClose }));
    fireEvent.change(container.querySelector('input')!, { target: { value: '新连接' } });
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].name).toBe('新连接');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('保存时 ssl 布尔值随模式同步', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    fireEvent.click(tabBtn(container, 'SSL'));
    fireEvent.change(container.querySelector('.conn-pane select')!, {
      target: { value: 'verify-full' },
    });
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].ssl).toBe(true);
    expect(connectionSave.mock.calls[0][0].ssl_mode).toBe('verify-full');
  });

  it('SSH 主机为空时不传 ssh', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].ssh).toBeNull();
  });

  it('保存失败显示错误且不关闭', async () => {
    connectionSave.mockRejectedValue(new Error('名称重复'));
    const onClose = vi.fn();
    const { container } = render(createElement(ConnectionDialog, { onClose }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '保存'));
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('名称重复'),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('回车保存', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    fireEvent.keyDown(container.querySelector('.dialog')!, { key: 'Enter' });
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
  });

  it('取消按钮关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(ConnectionDialog, { onClose }));
    fireEvent.click(btn(container, '取消'));
    expect(onClose).toHaveBeenCalled();
  });

  it('遮罩点击不关闭（避免误触丢失已填内容）', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(ConnectionDialog, { onClose }));
    fireEvent.click(container.querySelector('.dialog-overlay')!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Esc 关闭', () => {
    const onClose = vi.fn();
    render(createElement(ConnectionDialog, { onClose }));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('证书 / 私钥浏览按钮', () => {
  const sslReady = () => {
    const r = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(r.container, 'SSL'));
    fireEvent.change(r.container.querySelector('.conn-pane select')!, {
      target: { value: 'require' },
    });
    return r;
  };

  it('客户端证书浏览填路径', async () => {
    openFile.mockResolvedValue('/tmp/cert.pem');
    const { container } = sslReady();
    const btns = [...container.querySelectorAll('.conn-pane button')].filter(
      (b) => b.textContent === '浏览',
    );
    fireEvent.click(btns[1]);
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.conn-pane input')].some(
          (i) => (i as HTMLInputElement).value === '/tmp/cert.pem',
        ),
      ).toBe(true),
    );
  });

  it('客户端私钥浏览填路径', async () => {
    openFile.mockResolvedValue('/tmp/key.pem');
    const { container } = sslReady();
    const btns = [...container.querySelectorAll('.conn-pane button')].filter(
      (b) => b.textContent === '浏览',
    );
    fireEvent.click(btns[2]);
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.conn-pane input')].some(
          (i) => (i as HTMLInputElement).value === '/tmp/key.pem',
        ),
      ).toBe(true),
    );
  });

  it('SSH 私钥浏览填路径', async () => {
    openFile.mockResolvedValue('/tmp/id_ed25519');
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.click(tabBtn(container, 'SSH 隧道'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    fireEvent.change(container.querySelector('.ssh-body select')!, { target: { value: 'key' } });
    fireEvent.click(btn(container, '浏览'));
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.ssh-body input')].some(
          (i) => (i as HTMLInputElement).value === '/tmp/id_ed25519',
        ),
      ).toBe(true),
    );
  });

  it('浏览被取消时不改路径', async () => {
    openFile.mockResolvedValue(null);
    const { container } = sslReady();
    const btns = [...container.querySelectorAll('.conn-pane button')].filter(
      (b) => b.textContent === '浏览',
    );
    fireEvent.click(btns[0]);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    expect(
      [...container.querySelectorAll('.conn-pane input')].every(
        (i) => (i as HTMLInputElement).value === '',
      ),
    ).toBe(true);
  });

  it('浏览抛错时显示错误消息', async () => {
    openFile.mockRejectedValue(new Error('对话框不可用'));
    const { container } = sslReady();
    const btns = [...container.querySelectorAll('.conn-pane button')].filter(
      (b) => b.textContent === '浏览',
    );
    fireEvent.click(btns[0]);
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('对话框不可用'),
    );
  });
});

describe('高级页签输入', () => {
  it('字符集写入 payload', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    fireEvent.click(tabBtn(container, '高级'));
    fireEvent.change(container.querySelector('.conn-pane input')!, {
      target: { value: 'utf8mb4' },
    });
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].charset).toBe('utf8mb4');
  });

  it('连接超时写入 payload', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    fireEvent.click(tabBtn(container, '高级'));
    const num = container.querySelector('.conn-pane input[type="number"]') as HTMLInputElement;
    fireEvent.change(num, { target: { value: '30' } });
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].connect_timeout_secs).toBe(30);
  });

  it('分组和颜色写入 payload', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    const groupInput = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).placeholder === '留空表示不分组',
    )!;
    fireEvent.change(groupInput, { target: { value: '测试组' } });
    fireEvent.click(container.querySelectorAll('.color-swatch')[2]);
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].group_name).toBe('测试组');
    expect(connectionSave.mock.calls[0][0].color).toBeTruthy();
  });

  it('SQLite 保存带 file 不带 host', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'x' } });
    fireEvent.change(container.querySelector('select')!, { target: { value: 'sqlite' } });
    const fileInput = [...container.querySelectorAll('input')].find((i) =>
      (i as HTMLInputElement).placeholder?.includes('/path/to'),
    )!;
    fireEvent.change(fileInput, { target: { value: '/tmp/a.db' } });
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].file).toBe('/tmp/a.db');
    expect(connectionSave.mock.calls[0][0].kind).toBe('sqlite');
  });
});

const proxyToggle = (c: HTMLElement) => {
  const box = [...c.querySelectorAll('fieldset.group-box')].find((f) =>
    f.textContent?.includes('代理'),
  )!;
  return box.querySelector('.ssh-toggle input') as HTMLInputElement;
};

describe('代理（SOCKS5 / HTTP CONNECT）', () => {
  it('默认不启用代理', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: () => {} }));
    fireEvent.click(tabBtn(container, '高级'));
    const toggle = proxyToggle(container);
    expect(toggle.checked).toBe(false);
    expect(container.querySelector('.ssh-body')).toBeNull();
  });

  it('勾选后展开代理表单，默认 SOCKS5:1080', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: () => {} }));
    fireEvent.click(tabBtn(container, '高级'));
    fireEvent.click(proxyToggle(container));
    const sel = container.querySelector('.conn-pane select') as HTMLSelectElement;
    expect(sel.value).toBe('socks5');
    const port = [...container.querySelectorAll('input[type="number"]')].find(
      (i) => (i as HTMLInputElement).value === '1080',
    );
    expect(port).toBeTruthy();
  });

  it('保存时把代理配置带上', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: () => {} }));
    fireEvent.change(container.querySelector('input')!, { target: { value: '代理库' } });
    fireEvent.click(tabBtn(container, '高级'));
    fireEvent.click(proxyToggle(container));

    const host = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).placeholder === '127.0.0.1',
    ) as HTMLInputElement;
    fireEvent.change(host, { target: { value: '10.0.0.1' } });

    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    const input = connectionSave.mock.calls[0][0];
    expect(input.proxy).toMatchObject({ kind: 'socks5', host: '10.0.0.1', port: 1080 });
  });

  it('保存旧版 SQL 兼容开关', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: () => {} }));
    fireEvent.change(container.querySelector('input')!, { target: { value: '兼容库' } });
    fireEvent.click(tabBtn(container, '高级'));
    const box = [...container.querySelectorAll('fieldset.group-box')].find((f) =>
      f.textContent?.includes('SQL 兼容性'),
    )!;
    fireEvent.click(box.querySelector('input[type="checkbox"]')!);
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].legacy_syntax).toBe(true);
  });

  it('代理主机留空时不提交 proxy', async () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: () => {} }));
    fireEvent.change(container.querySelector('input')!, { target: { value: '直连库' } });
    fireEvent.click(tabBtn(container, '高级'));
    fireEvent.click(container.querySelector('.ssh-toggle input')!);
    fireEvent.click(btn(container, '保存'));
    await waitFor(() => expect(connectionSave).toHaveBeenCalled());
    expect(connectionSave.mock.calls[0][0].proxy).toBeNull();
  });

  it('编辑已有代理的连接时预填且密码留空', () => {
    const { container } = render(
      createElement(ConnectionDialog, {
        onClose: () => {},
        initial: {
          id: 'c1',
          name: 'x',
          kind: 'mysql' as const,
          host: 'h',
          port: 3306,
          username: 'u',
          password: '',
          ssl: false,
          proxy: { kind: 'http', host: 'proxy.local', port: 8080, username: 'pu', password: '' },
        },
      }),
    );
    fireEvent.click(tabBtn(container, '高级'));
    const sel = container.querySelector('.conn-pane select') as HTMLSelectElement;
    expect(sel.value).toBe('http');
    const pwd = [...container.querySelectorAll('input[type="password"]')].find(
      (i) => (i as HTMLInputElement).value === '',
    );
    expect(pwd).toBeTruthy();
  });
});

describe('代理只对网络型数据库有意义', () => {
  it('SQLite 不显示代理分组（本地文件没有网络链路）', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: () => {} }));
    fireEvent.change(container.querySelector('select')!, { target: { value: 'sqlite' } });
    fireEvent.click(tabBtn(container, '高级'));
    const legends = [...container.querySelectorAll('.group-box legend')].map((l) => l.textContent);
    expect(legends.some((t) => t?.includes('代理'))).toBe(false);
  });

  it('MySQL 显示代理分组', () => {
    const { container } = render(createElement(ConnectionDialog, { onClose: () => {} }));
    fireEvent.click(tabBtn(container, '高级'));
    const legends = [...container.querySelectorAll('.group-box legend')].map((l) => l.textContent);
    expect(legends.some((t) => t?.includes('代理'))).toBe(true);
  });
});
