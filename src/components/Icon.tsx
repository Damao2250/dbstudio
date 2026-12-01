/** 统一 SVG 图标集（16x16，currentColor 描边），替代 emoji 让工具栏更像桌面软件 */

const STROKE: Record<string, string> = {
  refresh: 'M13.5 8a5.5 5.5 0 1 1-1.7-4M13.5 2.2v3.2h-3.2',
  plus: 'M8 3.2v9.6M3.2 8h9.6',
  minus: 'M3.2 8h9.6',
  download: 'M8 2.2v8M4.6 7.2 8 10.6l3.4-3.4M2.8 13.2h10.4',
  upload: 'M8 10.6V2.6M4.6 6 8 2.6 11.4 6M2.8 13.2h10.4',
  filter: 'M2.2 3.2h11.6l-4.6 5.2v4.6l-2.4 1.2V8.4z',
  'chevron-left': 'M10 3.2 5.2 8 10 12.8',
  'chevron-right': 'M6 3.2 10.8 8 6 12.8',
  'chevron-down': 'M3.2 6 8 10.8 12.8 6',
  first: 'M4 3.2v9.6M12 3.2 7 8l5 4.8',
  last: 'M12 3.2v9.6M4 3.2 9 8l-5 4.8',
  table: 'M2.4 3.4h11.2v9.2H2.4zM2.4 6.6h11.2M6.4 6.6v6',
  database:
    'M8 2.2c2.9 0 4.8.9 4.8 1.9S10.9 6 8 6 3.2 5.1 3.2 4.1 5.1 2.2 8 2.2zM3.2 4.1v7.8c0 1 1.9 1.9 4.8 1.9s4.8-.9 4.8-1.9V4.1',
  key: 'M9.6 6.4a2.6 2.6 0 1 1-2.5-2.6M7.2 8.8 2.6 13.4M4.6 11.4l1.4 1.4',
  eye: 'M1.6 8S4.2 4.2 8 4.2 14.4 8 14.4 8 11.8 11.8 8 11.8 1.6 8 1.6 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z',
  terminal: 'M2.4 3.4h11.2v9.2H2.4zM5 6.8l2 1.6-2 1.6M9 10.4h2.6',
  er: 'M2 3.6h4.2v2.8H2zM9.8 9.6H14v2.8H9.8zM6.2 5h2.2a1.4 1.4 0 0 1 1.4 1.4v3.2',
  clock: 'M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2zM8 4.8v3.4l2.4 1.4',
  settings:
    'M8 6.1a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8zM8 1.9v1.5M8 12.6v1.5M2.7 8H1.2M14.8 8h-1.5M4.3 4.3 3.2 3.2M12.8 12.8l-1.1-1.1M11.7 4.3l1.1-1.1M3.2 12.8l1.1-1.1',
  focus: 'M2.4 6V2.4H6M10 2.4h3.6V6M13.6 10v3.6H10M6 13.6H2.4V10',
  close: 'M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6',
  copy: 'M5.6 5.6h6.8v6.8H5.6zM3.6 10.4V3.6h6.8',
  trash: 'M2.8 4.4h10.4M6 4.4V2.8h4v1.6M4.4 4.4l.6 8.4h6l.6-8.4',
  design: 'M11.4 2.4l2.2 2.2-7.8 7.8-3 1 1-3z',
  search: 'M7.2 2.6a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2zM10.6 10.6l2.8 2.8',
  check: 'M3.2 8.4 6.4 11.6 12.8 5.2',
  warning: 'M8 2.6 14.2 13H1.8zM8 6.4v3.2M8 11.2v.6',
  sparkles:
    'M6 2.4l1 2.4 2.4 1-2.4 1-1 2.4-1-2.4-2.4-1 2.4-1zM11.6 8l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z',
  shield: 'M8 2.2 13.4 4v4.2c0 3-2.3 5.2-5.4 6.2-3.1-1-5.4-3.2-5.4-6.2V4z',
  users:
    'M6 7.4a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM1.8 13.4c0-2.3 1.9-3.8 4.2-3.8s4.2 1.5 4.2 3.8M11 3.4a2 2 0 0 1 0 3.9M12.2 9.8c1.3.4 2.2 1.5 2.2 3.2',
  user: 'M8 7.6a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8zM3.4 13.6c0-2.5 2-4.2 4.6-4.2s4.6 1.7 4.6 4.2',
  grid: 'M2.4 2.4h4.6v4.6H2.4zM9 2.4h4.6v4.6H9zM2.4 9h4.6v4.6H2.4zM9 9h4.6v4.6H9z',
  sort: 'M8 3v10M5 6.2 8 3l3 3.2',
  align: 'M2.4 3.4h11.2M2.4 6.6h8M2.4 9.8h11.2M2.4 13h5.6',
  chart: 'M2.4 13.4V2.6M2.4 13.4h11.2M5.2 11V7.4M8 11V4.6M10.8 11V8.6',
  expand: 'M2.6 6V2.6H6M10 2.6h3.4V6M13.4 10v3.4H10M6 13.4H2.6V10M5.4 8h5.2',
  collapse: 'M6 2.6V6H2.6M13.4 6H10V2.6M10 13.4V10h3.4M2.6 10H6v3.4M5.4 8h5.2',
  columns: 'M2.4 3.4h11.2v9.2H2.4zM6.2 3.4v9.2M9.8 3.4v9.2',
  eyeOff:
    'M2 2l12 12M6.3 6.4A2.2 2.2 0 0 0 8 10.2c.6 0 1.2-.2 1.6-.6M1.6 8S4.2 4.2 8 4.2c.9 0 1.7.2 2.4.5M13 5.6c.9.8 1.4 1.6 1.4 1.6S11.8 11.8 8 11.8c-.5 0-1-.1-1.4-.2',
  server: 'M2.4 2.6h11.2v4H2.4zM2.4 9.4h11.2v4H2.4zM4.6 4.6h.8M4.6 11.4h.8',
  folder: 'M1.8 4.2h4.4l1.4 1.8h6.6v7H1.8z',
  file: 'M4 2.2h5l3.4 3.4v8.2H4zM9 2.2v3.4h3.4',
  save: 'M2.6 2.6h8.2l2.6 2.6v8.2H2.6zM5 2.6v4h5v-4M5 13.4v-4h6v4',
  import: 'M8 2.2v8M4.6 6.6 8 10l3.4-3.4M2.8 13.2h10.4',
  link: 'M6.4 9.6 9.6 6.4M6.8 4.4l1.2-1.2a2.6 2.6 0 0 1 3.6 3.6l-1.2 1.2M9.2 11.6l-1.2 1.2a2.6 2.6 0 0 1-3.6-3.6l1.2-1.2',
  function: 'M4.6 13.4c1.6 0 2.2-1 2.6-2.8l1.4-6.2c.4-1.8 1-2.6 2.4-2.6M5.6 6.2h5.2',
  procedure: 'M3 3.4h10v9.2H3zM6 6.4l2 1.6-2 1.6M9.4 10.2h1.8',
  trigger: 'M8 2.2v3.2M8 10.6v3.2M4.6 5.4h6.8v5.2H4.6z',
  event: 'M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2zM8 4.8v3.4l2.4 1.4',
  'step-into': 'M8 2.4v7.4M5.2 7.2 8 10l2.8-2.8M3 13.4h10',
  'step-over': 'M3 3.4h10M8 5.2v5.4M5.2 8 8 10.8 10.8 8M3 13.4h10',
};

const FILL: Record<string, string> = {
  play: 'M4.4 2.6 13 8l-8.6 5.4z',
  stop: 'M4.2 4.2h7.6v7.6H4.2z',
  dot: 'M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z',
};

export type IconName = keyof typeof STROKE | keyof typeof FILL;

export function Icon({
  name,
  size = 14,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const fill = FILL[name];
  const stroke = STROKE[name];
  return (
    <svg
      className={`icon ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill={fill ? 'currentColor' : 'none'}
      stroke={fill ? 'none' : 'currentColor'}
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={fill ?? stroke ?? ''} />
    </svg>
  );
}
