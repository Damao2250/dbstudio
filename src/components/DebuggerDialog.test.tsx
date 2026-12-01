import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  debugPgStart,
  debugPgStep,
  debugPgStop,
  debugRoutines,
  debugRun,
  debugScript,
  driverCapabilities,
} from '../lib/api';
import { useApp } from '../store/app';
import { DebuggerDialog } from './DebuggerDialog';

vi.mock('../lib/api', () => ({
  debugRoutines: vi.fn(),
  debugRun: vi.fn(),
  debugPgStart: vi.fn(),
  debugPgStep: vi.fn(),
  debugPgStop: vi.fn(),
  debugScript: vi.fn(),
  driverCapabilities: vi.fn(),
}));

const routines = vi.mocked(debugRoutines);
const pgStart = vi.mocked(debugPgStart);
const pgStep = vi.mocked(debugPgStep);
const pgStop = vi.mocked(debugPgStop);
const caps = vi.mocked(driverCapabilities);

const routine = {
  name: 'calc',
  schema: 'public',
  kind: 'function',
  params: [{ name: 'n', type_name: 'integer' }],
  returns: 'integer',
  body: 'BEGIN RETURN n + 1; END;',
  comment: '',
};

beforeEach(() => {
  routines.mockReset().mockResolvedValue([routine]);
  pgStart.mockReset().mockResolvedValue({
    debug_id: 'pgdbg-1',
    available: true,
    session_id: 7,
    function_oid: '42',
    frames: [{ level: 0, target: 'calc', func: '42', line: 2, args: 'n=1' }],
    variables: [
      { name: 'n', class: 'A', value: '1', type_name: 'integer', is_const: false },
    ],
    source: 'BEGIN RETURN n + 1; END;',
    finished: false,
    aborted: false,
    error: '',
  });
  pgStep.mockReset().mockResolvedValue({
    debug_id: 'pgdbg-1',
    available: true,
    session_id: 7,
    function_oid: '42',
    frames: [{ level: 0, target: 'calc', func: '42', line: 3, args: 'n=1' }],
    variables: [
      { name: 'n', class: 'A', value: '2', type_name: 'integer', is_const: false },
    ],
    source: 'BEGIN RETURN n + 1; END;',
    finished: false,
    aborted: false,
    error: '',
  });
  pgStop.mockReset().mockResolvedValue();
  caps.mockReset().mockResolvedValue({
    debug: 'serverbreakpoint',
    cancel: 'cooperative',
    streaming: true,
    transactions: true,
  });
  vi.mocked(debugRun).mockReset();
  vi.mocked(debugScript).mockReset();
  useApp.setState({
    session: {
      session_id: 's1',
      kind: 'postgres',
      version: 'PostgreSQL 16',
      database: 'shop',
    },
  });
});

afterEach(cleanup);

describe('DebuggerDialog', () => {
  it('PostgreSQL 显示服务端调试按钮并展示栈 / 变量', async () => {
    const { container } = render(<DebuggerDialog db="shop" onClose={() => {}} />);
    await waitFor(() => expect(routines).toHaveBeenCalledWith('s1', 'shop'));

    fireEvent.click(container.querySelector('.dbg-item') as HTMLElement);
    const btn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('服务端调试'),
    ) as HTMLButtonElement;
    expect(btn).toBeTruthy();
    fireEvent.click(btn);

    await waitFor(() => expect(pgStart).toHaveBeenCalledWith('s1', 'shop', routine, ['']));
    await waitFor(() => expect(container.textContent).toContain('调用栈'));
    expect(container.textContent).toContain('calc');
    expect(container.textContent).toContain('n=1');

    const step = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('单步进入'),
    ) as HTMLButtonElement;
    fireEvent.click(step);
    await waitFor(() => expect(pgStep).toHaveBeenCalledWith('pgdbg-1', 'into'));
    await waitFor(() => expect(container.textContent).toContain('ninteger2'));

    const stop = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('停止'),
    ) as HTMLButtonElement;
    fireEvent.click(stop);
    await waitFor(() => expect(pgStop).toHaveBeenCalledWith('pgdbg-1'));
  });

  it('MySQL 显示模拟调试，不显示服务端调试', async () => {
    caps.mockResolvedValue({
      debug: 'simulated',
      cancel: 'serverkill',
      streaming: true,
      transactions: true,
    });
    useApp.setState({
      session: {
        session_id: 's1',
        kind: 'mysql',
        version: 'MySQL 8',
        database: 'shop',
      },
    });
    const { container } = render(<DebuggerDialog db="shop" onClose={() => {}} />);
    await waitFor(() => expect(routines).toHaveBeenCalled());
    fireEvent.click(container.querySelector('.dbg-item') as HTMLElement);
    await waitFor(() => expect(container.textContent).toContain('模拟调试'));
    expect(container.textContent).not.toContain('服务端调试');
  });

  it('非 PostgreSQL 不显示服务端调试按钮', async () => {
    caps.mockResolvedValue({
      debug: 'simulated',
      cancel: 'serverkill',
      streaming: true,
      transactions: true,
    });
    useApp.setState({
      session: {
        session_id: 's1',
        kind: 'mysql',
        version: 'MySQL 8',
        database: 'shop',
      },
    });
    const { container } = render(<DebuggerDialog db="shop" onClose={() => {}} />);
    await waitFor(() => expect(routines).toHaveBeenCalled());
    fireEvent.click(container.querySelector('.dbg-item') as HTMLElement);
    expect(container.textContent).not.toContain('服务端调试');
  });
});
