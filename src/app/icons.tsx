/**
 * Line pictograms in one consistent style: 24×24 grid, 1.75 stroke, round caps and joins, currentColor.
 * Small filled accents only where a point or a fixed ground is meant.
 */
const P = {
  // the five steps
  model: 'M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Zm-8 4.5 8 4.5 8-4.5M12 12v9',
  material: 'M12 4 20 8l-8 4-8-4 8-4ZM4 12l8 4 8-4M4 16l8 4 8-4',
  supports: 'M5 3v18M5 6 2.5 8.5M5 11 2.5 13.5M5 16l-2.5 2.5M5 9.5h11a3 3 0 0 1 3 3v0a3 3 0 0 1-3 3H5',
  loads: 'M12 3v9m-4-4 4 4 4-4M4 16h16M4 16v4h16v-4',
  zones: 'M3 3h8v8H3zM13 13h8v8h-8zM14 3l6 6M20 3l-6 6M5.5 7l1.5 1.5L9 5.5',
  goal: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm0 4a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z',
  shape: 'M4 20c0-6 3-7 6-7s4-3 4-6 2-4 4-4M4 20h16M14 7c3 1 5 4 5 7v6M8 20c0-2 1-3 3-3',
  run: 'M4 17a8 8 0 0 1 16 0M12 17l4-5M6.3 11.3l1.4 1.4M12 9v2M17.7 11.3l-1.4 1.4',
  // supports
  fixed: 'M4 19h16M6 19l-2 2.5M10 19l-2 2.5M14 19l-2 2.5M18 19l-2 2.5M8 19V9h8v10',
  slide: 'M12 5l6 8H6l6-8ZM8.5 16.5a1.5 1.5 0 1 0 0 .01M15.5 16.5a1.5 1.5 0 1 0 0 .01M4 20h16',
  pin: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  // load shapes
  face: 'M12 2v7m-3-3 3 3 3-3M3 13h18l-2 6H5l-2-6Z',
  point: 'M12 2v10m-3-3 3 3 3-3M4 19h16',
  circle: 'M12 2v8m-3-3 3 3 3-3M5 16.5c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3Z',
  // printing
  printer: 'M9 3h6v4l-3 3-3-3V3ZM6 14h12M8 11.5h8M3 18h18v3H3v-3Z',
  bedUp: 'M12 4v10m-4-6 4-4 4 4M3 19h18',
  bedSideX: 'M4 12h11m-4-4 4 4-4 4M19 4v16',
  bedSideY: 'M6 16l9-9m-6 0h6v6M3 20h18',
  pick: 'M6 3l12 8-5.2 1.2L16 19l-2.3 1-3.2-6.7L6 17V3Z',
  // selection tools
  brush: 'M14.5 4.5l5 5L11 18l-5-5 8.5-8.5ZM6 13c-2 0-3 1.5-3 3.5 0 1-.5 2-1 2.5 2.5.5 6 0 6.5-2.5L6 13Z',
  lasso: 'M12 4c5 0 9 2.2 9 5s-4 5-9 5-9-2.2-9-5 4-5 9-5ZM7 13c-1.5 1-2 2.5-1 3.8s3.3 1.2 3.3-.3-2.3-1.5-2.3.3c0 1.7 1 3.2 2 4.2',
  eraser: 'M8 20h12M5.5 15.5 14 7l5 5-7.5 7.5H9.5L5.5 15.5ZM9.5 11.5l5 5',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  // misc
  link: 'M9.5 14.5l5-5M8 11l-2 2a3.5 3.5 0 0 0 5 5l2-2M16 13l2-2a3.5 3.5 0 0 0-5-5l-2 2',
  save: 'M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4Zm3 0v5h7V4M8 20v-6h8v6',
  camera: 'M4 8h3.5L9 5.5h6L16.5 8H20v11H4V8Zm8 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  warn: 'M12 4 21 20H3L12 4Zm0 6v4.5m0 2.5v.01',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6 6 18',
  reset: 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5',
  probe: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  download: 'M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 20h14',
  back: 'M15 5l-7 7 7 7',
  forward: 'M9 5l7 7-7 7',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  layers: 'M12 4 20 8l-8 4-8-4 8-4ZM4 12l8 4 8-4',
  chevron: 'M9 6l6 6-6 6',
  // two arrows swapping sides across a dashed plane
  flip: 'M12 3v2M12 9v2M12 13v2M12 19v2M8 8 4 12l4 4M4 12h5M16 8l4 4-4 4M20 12h-5',
  range: 'M4 12h16M7 8v8M17 8v8',
  doc: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
} as const;

export type IconName = keyof typeof P;
export const ICON_NAMES = Object.keys(P) as IconName[];

export function Icon(props: { name: IconName; size?: number; class?: string; title?: string }) {
  const { name, size = 18, class: cls, title } = props;
  return (
    <svg
      class={`icon-svg ${cls ?? ''}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      stroke-width={1.75}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      <path d={P[name]} />
      {name === 'point' && <circle cx="12" cy="15.5" r="1.6" fill="currentColor" stroke="none" />}
    </svg>
  );
}

/** Step badge: pictogram in a tinted rounded square. */
export function StepIcon(props: { name: IconName; n: number }) {
  return (
    <span class="step" title={String(props.n)}>
      <Icon name={props.name} size={18} />
    </span>
  );
}
