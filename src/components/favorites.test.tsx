import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 收藏夹 / 虚拟组（Navicat 第 21 章「收藏夹」+「虚拟组」）。
 * 后端 favorite_* 早已实现，这里覆盖新接入的前端 UI 与纯函数。
 */

const { favoriteList, favoriteSave, favoriteDelete } = vi.hoisted(() => {
  const f = () => vi.fn();
  return { favoriteList: f(), favoriteSave: f(), favoriteDelete: f() };
});

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    favoriteList,
    favoriteSave,
    favoriteDelete,
  };
});

import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import { FavoritesPane, groupFavorites, canOpen } from './FavoritesPane';
import { promptDialog } from '../lib/ui';
import type { Favorite } from '../lib/types';

const fav = (over: Partial<Favorite> = {}): Favorite => ({
  id: 'f1',
  group_name: '',
  name: '订单',
  kind: 'table',
  conn_id: 'c1',
  db: 'shop',
  table: 'orders',
  sql: '',
  created_at: 1,
  ...over,
});

beforeEach(() => {
  favoriteList.mockReset().mockResolvedValue([]);
  favoriteSave.mockReset().mockResolvedValue(fav());
  favoriteDelete.mockReset().mockResolvedValue(undefined);
  useApp.setState({ favorites: [], activeConnId: null });
  useUi.setState({ promptReq: null });
});

afterEach(cleanup);

// ---------------------------------------------------------------- 纯函数

describe('groupFavorites', () => {
  it('按虚拟组归并，未分组永远排最后', () => {
    const out = groupFavorites([
      fav({ id: 'a', name: 'B', group_name: '常用' }),
      fav({ id: 'b', name: 'A', group_name: '常用' }),
      fav({ id: 'c', name: 'Z', group_name: '' }),
      fav({ id: 'd', name: 'C', group_name: '归档' }),
    ]);
    expect(out.map((g) => g.group)).toEqual(['常用', '归档', '未分组']);
    // 组内按名称排序
    expect(out[0].items.map((x) => x.name)).toEqual(['A', 'B']);
  });

  it('组名只有空白时也算未分组', () => {
    const out = groupFavorites([fav({ group_name: '   ' })]);
    expect(out).toHaveLength(1);
    expect(out[0].group).toBe('未分组');
  });

  it('空列表返回空数组', () => {
    expect(groupFavorites([])).toEqual([]);
  });
});

describe('canOpen', () => {
  it('查询 / 代码段看 SQL', () => {
    expect(canOpen(fav({ kind: 'query', sql: 'select 1' }))).toBe(true);
    expect(canOpen(fav({ kind: 'query', sql: '   ' }))).toBe(false);
    expect(canOpen(fav({ kind: 'snippet', sql: '' }))).toBe(false);
  });

  it('表 / 视图看 table 字段', () => {
    expect(canOpen(fav({ kind: 'table', table: 'orders' }))).toBe(true);
    expect(canOpen(fav({ kind: 'table', table: '' }))).toBe(false);
  });

  it('库级收藏没有表名，不可打开', () => {
    expect(canOpen(fav({ kind: 'database', table: '' }))).toBe(false);
  });
});

// ---------------------------------------------------------------- promptDialog

describe('promptDialog', () => {
  it('确认返回输入值，取消返回 null', async () => {
    const p1 = promptDialog({ title: '改名', value: '旧名' });
    expect(useUi.getState().promptReq?.value).toBe('旧名');
    act(() => useUi.getState().resolvePrompt('新名'));
    await expect(p1).resolves.toBe('新名');

    const p2 = promptDialog({ title: '改名' });
    act(() => useUi.getState().resolvePrompt(null));
    await expect(p2).resolves.toBeNull();
  });

  it('允许返回空串（与取消区分）', async () => {
    const p = promptDialog({ title: '移动到组' });
    act(() => useUi.getState().resolvePrompt(''));
    await expect(p).resolves.toBe('');
  });
});

// ---------------------------------------------------------------- 组件

describe('FavoritesPane', () => {
  it('空收藏时显示引导文案', async () => {
    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(favoriteList).toHaveBeenCalled());
    expect(r.getByText(/加入收藏夹/)).toBeTruthy();
  });

  it('按虚拟组渲染，并显示组内数量', async () => {
    favoriteList.mockResolvedValue([
      fav({ id: 'a', name: '订单', group_name: '常用' }),
      fav({ id: 'b', name: '客户', group_name: '常用' }),
      fav({ id: 'c', name: '日志', group_name: '' }),
    ]);
    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('常用')).toBeTruthy());
    expect(r.getByText('未分组')).toBeTruthy();
    expect(r.getByText('订单')).toBeTruthy();
    expect(r.getByText('日志')).toBeTruthy();
    // 「常用」组有 2 项
    const counts = r.container.querySelectorAll('.tree-count');
    expect([...counts].map((n) => n.textContent)).toEqual(['2', '1']);
  });

  it('点击虚拟组可折叠 / 展开', async () => {
    favoriteList.mockResolvedValue([fav({ id: 'a', name: '订单', group_name: '常用' })]);
    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('订单')).toBeTruthy());
    fireEvent.click(r.getByText('常用'));
    expect(r.queryByText('订单')).toBeNull();
    fireEvent.click(r.getByText('常用'));
    expect(r.getByText('订单')).toBeTruthy();
  });

  it('点击收藏项打开数据标签', async () => {
    const openDataTab = vi.fn().mockResolvedValue(undefined);
    const connect = vi.fn().mockResolvedValue(undefined);
    useApp.setState({ activeConnId: 'c1', openDataTab, connect } as never);
    favoriteList.mockResolvedValue([fav({ id: 'a', name: '订单' })]);

    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('订单')).toBeTruthy());
    fireEvent.click(r.getByText('订单'));
    await waitFor(() => expect(openDataTab).toHaveBeenCalledWith('shop', 'orders'));
    // 同连接不该触发重连
    expect(connect).not.toHaveBeenCalled();
  });

  it('收藏项属于别的连接时先切连接', async () => {
    const openDataTab = vi.fn().mockResolvedValue(undefined);
    const connect = vi.fn().mockResolvedValue(undefined);
    useApp.setState({ activeConnId: 'other', openDataTab, connect } as never);
    favoriteList.mockResolvedValue([fav({ id: 'a', name: '订单', conn_id: 'c1' })]);

    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('订单')).toBeTruthy());
    fireEvent.click(r.getByText('订单'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('c1'));
    expect(openDataTab).toHaveBeenCalledWith('shop', 'orders');
  });

  it('查询类收藏打开查询标签而不是数据标签', async () => {
    const openQueryTab = vi.fn();
    const openDataTab = vi.fn().mockResolvedValue(undefined);
    useApp.setState({ activeConnId: 'c1', openQueryTab, openDataTab } as never);
    favoriteList.mockResolvedValue([
      fav({ id: 'q', name: '日报', kind: 'query', sql: 'select 1', table: '' }),
    ]);

    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('日报')).toBeTruthy());
    fireEvent.click(r.getByText('日报'));
    await waitFor(() => expect(openQueryTab).toHaveBeenCalledWith('select 1', '日报'));
    expect(openDataTab).not.toHaveBeenCalled();
  });

  it('右键菜单可移除收藏', async () => {
    favoriteList.mockResolvedValue([fav({ id: 'a', name: '订单' })]);
    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('订单')).toBeTruthy());

    fireEvent.contextMenu(r.getByText('订单'), { clientX: 10, clientY: 10 });
    fireEvent.click(r.getByText('从收藏夹移除'));
    await waitFor(() => expect(favoriteDelete).toHaveBeenCalledWith('a'));
  });

  it('重命名走 promptDialog，确认后保存新名字', async () => {
    favoriteList.mockResolvedValue([fav({ id: 'a', name: '订单' })]);
    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('订单')).toBeTruthy());

    fireEvent.contextMenu(r.getByText('订单'), { clientX: 10, clientY: 10 });
    fireEvent.click(r.getByText('重命名…'));
    // 对话框由 DialogHost 渲染，这里直接驱动 store
    await waitFor(() => expect(useUi.getState().promptReq?.value).toBe('订单'));
    act(() => useUi.getState().resolvePrompt('订单表'));

    await waitFor(() =>
      expect(favoriteSave).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a', name: '订单表', kind: 'table' }),
      ),
    );
  });

  it('重命名时名字没变则不写库', async () => {
    favoriteList.mockResolvedValue([fav({ id: 'a', name: '订单' })]);
    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('订单')).toBeTruthy());

    fireEvent.contextMenu(r.getByText('订单'), { clientX: 10, clientY: 10 });
    fireEvent.click(r.getByText('重命名…'));
    await waitFor(() => expect(useUi.getState().promptReq).toBeTruthy());
    act(() => useUi.getState().resolvePrompt('订单'));
    await new Promise((res) => setTimeout(res, 0));
    expect(favoriteSave).not.toHaveBeenCalled();
  });

  it('移动到虚拟组：留空即移回未分组', async () => {
    favoriteList.mockResolvedValue([fav({ id: 'a', name: '订单', group_name: '常用' })]);
    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('订单')).toBeTruthy());

    fireEvent.contextMenu(r.getByText('订单'), { clientX: 10, clientY: 10 });
    fireEvent.click(r.getByText('移动到虚拟组…'));
    await waitFor(() => expect(useUi.getState().promptReq?.value).toBe('常用'));
    act(() => useUi.getState().resolvePrompt(''));

    await waitFor(() =>
      expect(favoriteSave).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a', groupName: '' }),
      ),
    );
  });

  it('缺少打开信息的收藏点击后不发请求', async () => {
    const openDataTab = vi.fn().mockResolvedValue(undefined);
    useApp.setState({ activeConnId: 'c1', openDataTab } as never);
    favoriteList.mockResolvedValue([
      fav({ id: 'd', name: 'shop', kind: 'database', table: '' }),
    ]);

    const r = render(createElement(FavoritesPane));
    await waitFor(() => expect(r.getByText('shop')).toBeTruthy());
    fireEvent.click(r.getByText('shop'));
    await new Promise((res) => setTimeout(res, 0));
    expect(openDataTab).not.toHaveBeenCalled();
  });
});
