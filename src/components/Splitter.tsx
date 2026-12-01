/**
 * 可拖拽分隔条。
 * - vertical=true：左右拖动，改变宽度
 * - vertical=false：上下拖动，改变高度
 *
 * 直接在 mousedown 时挂载 document 级监听（不依赖 useEffect 时序），
 * 拖动过程中禁用文本选择，松开即卸载。
 */
export function Splitter({
  value,
  min,
  max,
  onChange,
  vertical,
  flip,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  vertical?: boolean;
  /** 分隔条在面板右侧时置 true：向左拖才是增大宽度 */
  flip?: boolean;
}) {
  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const startPos = vertical ? e.clientX : e.clientY;
    const startVal = value;

    const move = (ev: MouseEvent) => {
      const raw = (vertical ? ev.clientX : ev.clientY) - startPos;
      const delta = flip ? -raw : raw;
      const next = Math.min(max, Math.max(min, startVal + delta));
      onChange(next);
    };
    const up = () => {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseup', up, true);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.addEventListener('mousemove', move, true);
    document.addEventListener('mouseup', up, true);
    document.body.style.cursor = vertical ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
  };

  return (
    <div
      className={`splitter ${vertical ? 'v' : 'h'}`}
      onMouseDown={onMouseDown}
      title={vertical ? '拖动调整宽度' : '拖动调整高度'}
    />
  );
}
