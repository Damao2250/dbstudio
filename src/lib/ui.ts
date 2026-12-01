import { create } from 'zustand';

export type ToastKind = 'info' | 'success' | 'error';

export interface ConfirmOptions {
  title: string;
  message: string;
  danger?: boolean;
  okText?: string;
  cancelText?: string;
}

interface ConfirmRequest extends ConfirmOptions {
  resolve: (v: boolean) => void;
}

export interface PromptOptions {
  title: string;
  message?: string;
  /** 初始值 */
  value?: string;
  placeholder?: string;
  okText?: string;
  cancelText?: string;
}

interface PromptRequest extends PromptOptions {
  resolve: (v: string | null) => void;
}

/** 查询参数：后端扫出来的占位符 */
export interface QueryParamSpec {
  name: string;
  pos: number;
}

export type ParamType = 'auto' | 'text' | 'number' | 'null';

/** 用户填好的一条参数 */
export interface QueryParamValue {
  name: string;
  value: string;
  type: ParamType;
}

interface QueryParamsRequest {
  sql: string;
  params: QueryParamSpec[];
  resolve: (v: QueryParamValue[] | null) => void;
}

interface Toast {
  id: number;
  msg: string;
  kind: ToastKind;
}

interface UiStore {
  confirmReq: ConfirmRequest | null;
  promptReq: PromptRequest | null;
  queryParamsReq: QueryParamsRequest | null;
  toasts: Toast[];
  aboutOpen: boolean;
  ask: (opts: ConfirmOptions) => Promise<boolean>;
  askText: (opts: PromptOptions) => Promise<string | null>;
  askQueryParams: (sql: string, params: QueryParamSpec[]) => Promise<QueryParamValue[] | null>;
  resolveConfirm: (v: boolean) => void;
  resolvePrompt: (v: string | null) => void;
  resolveQueryParams: (v: QueryParamValue[] | null) => void;
  pushToast: (msg: string, kind: ToastKind) => void;
  dismissToast: (id: number) => void;
  setAboutOpen: (v: boolean) => void;
}

let toastSeq = 0;

export const useUi = create<UiStore>((set, get) => ({
  confirmReq: null,
  promptReq: null,
  queryParamsReq: null,
  toasts: [],
  aboutOpen: false,

  ask: (opts) =>
    new Promise<boolean>((resolve) => {
      set({ confirmReq: { ...opts, resolve } });
    }),

  askText: (opts) =>
    new Promise<string | null>((resolve) => {
      set({ promptReq: { ...opts, resolve } });
    }),

  resolveConfirm: (v) => {
    const req = get().confirmReq;
    set({ confirmReq: null });
    req?.resolve(v);
  },

  resolvePrompt: (v) => {
    const req = get().promptReq;
    set({ promptReq: null });
    req?.resolve(v);
  },

  askQueryParams: (sql, params) =>
    new Promise<QueryParamValue[] | null>((resolve) => {
      set({ queryParamsReq: { sql, params, resolve } });
    }),

  resolveQueryParams: (v) => {
    const req = get().queryParamsReq;
    set({ queryParamsReq: null });
    req?.resolve(v);
  },

  pushToast: (msg, kind) => {
    const id = ++toastSeq;
    set({ toasts: [...get().toasts, { id, msg, kind }] });
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 6000 : 3000);
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setAboutOpen: (v) => set({ aboutOpen: v }),
}));

/** 替代 window.confirm —— 三平台表现一致 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return useUi.getState().ask(opts);
}

/**
 * 替代 window.prompt —— 三平台表现一致。
 * 返回 null 表示用户取消；返回字符串（可能是空串）表示确认。
 */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return useUi.getState().askText(opts);
}

/**
 * 弹出查询参数填写框。
 * 返回 null 表示用户取消；返回数组表示确认（可能为空数组）。
 */
export function queryParamsDialog(
  sql: string,
  params: QueryParamSpec[],
): Promise<QueryParamValue[] | null> {
  return useUi.getState().askQueryParams(sql, params);
}

/** 替代 window.alert */
export function toast(msg: string, kind: ToastKind = 'info') {
  useUi.getState().pushToast(msg, kind);
}
