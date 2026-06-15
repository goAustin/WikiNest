/* Minimal stroke icons. 1.7 stroke, currentColor. */
import React from "react";

type IconProps = React.SVGProps<SVGSVGElement> & { size?: number };

interface SProps extends IconProps {
  d?: string;
  vb?: number;
  children?: React.ReactNode;
}

const S = ({ d, size = 16, fill, vb = 24, children, ...p }: SProps) => (
  <svg
    width={size}
    height={size}
    viewBox={`0 0 ${vb} ${vb}`}
    fill={fill || "none"}
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...p}
  >
    {children || <path d={d} />}
  </svg>
);

export type Icon = (p?: IconProps) => React.ReactElement;

export const Ic: Record<string, Icon> = {
  search: (p) => <S size={14} {...p}><circle cx="11" cy="11" r="7" /><path d="M21 21l-3.5-3.5" /></S>,
  book: (p) => <S {...p}><path d="M4 5.5A2 2 0 016 4h6v15H6a2 2 0 00-2 1.5z" /><path d="M20 5.5A2 2 0 0018 4h-6v15h6a2 2 0 012 1.5z" /></S>,
  concept: (p) => <S {...p}><circle cx="12" cy="12" r="3.2" /><path d="M12 4.5v2M12 17.5v2M4.5 12h2M17.5 12h2M6.8 6.8l1.4 1.4M15.8 15.8l1.4 1.4M17.2 6.8l-1.4 1.4M8.2 15.8l-1.4 1.4" /></S>,
  entity: (p) => <S {...p}><circle cx="12" cy="8.5" r="3.3" /><path d="M5.5 19.5a6.5 6.5 0 0113 0" /></S>,
  home: (p) => <S {...p}><path d="M4 11l8-6.5 8 6.5" /><path d="M6 9.5V19h12V9.5" /></S>,
  file: (p) => <S {...p}><path d="M6 3h7l5 5v13H6z" /><path d="M13 3v5h5" /></S>,
  spark: (p) => <S {...p}><path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z" /><path d="M18 4l.6 1.8L20.5 6.5l-1.9.6L18 9l-.6-1.9L15.5 6.5l1.9-.6z" /></S>,
  send: (p) => <S {...p}><path d="M5 12h13M12 5l7 7-7 7" /></S>,
  arrowUp: (p) => <S {...p}><path d="M12 19V6M6 12l6-6 6 6" /></S>,
  plus: (p) => <S {...p}><path d="M12 5v14M5 12h14" /></S>,
  clock: (p) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 1.8" /></S>,
  undo: (p) => <S {...p}><path d="M4 9h9a5 5 0 010 10H8" /><path d="M4 9l4-4M4 9l4 4" /></S>,
  x: (p) => <S {...p}><path d="M6 6l12 12M18 6L6 18" /></S>,
  alert: (p) => <S {...p}><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.5v.01" /></S>,
  check: (p) => <S {...p}><path d="M5 12.5l4.5 4.5L19 7" /></S>,
  arrow: (p) => <S {...p}><path d="M5 12h14M13 6l6 6-6 6" /></S>,
  upload: (p) => <S size={26} {...p}><path d="M12 16V6M8 10l4-4 4 4" /><path d="M5 16v2a2 2 0 002 2h10a2 2 0 002-2v-2" /></S>,
  download: (p) => <S {...p}><path d="M12 4v10M8 10l4 4 4-4" /><path d="M5 19h14" /></S>,
  link: (p) => <S {...p}><path d="M9 15l6-6" /><path d="M11 7l1-1a3.5 3.5 0 015 5l-1 1" /><path d="M13 17l-1 1a3.5 3.5 0 01-5-5l1-1" /></S>,
  chevR: (p) => <S size={13} {...p}><path d="M9 6l6 6-6 6" /></S>,
  quote: (p) => <S {...p}><path d="M7 8h4v4a4 4 0 01-4 4M14 8h4v4a4 4 0 01-4 4" /></S>,
  pencil: (p) => <S {...p}><path d="M4 20h4l10-10-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></S>,
  layers: (p) => <S {...p}><path d="M12 4l8 4-8 4-8-4z" /><path d="M4 12l8 4 8-4" /><path d="M4 16l8 4 8-4" /></S>,
  bookmark: (p) => <S {...p}><path d="M7 4h10a1 1 0 011 1v15l-6-4-6 4V5a1 1 0 011-1z" /></S>,
  pin: (p) => <S {...p}><path d="M12 21s6-5.3 6-10a6 6 0 10-12 0c0 4.7 6 10 6 10z" /><circle cx="12" cy="11" r="2.2" /></S>,
  route: (p) => <S {...p}><circle cx="6" cy="6" r="2.3" /><circle cx="18" cy="18" r="2.3" /><path d="M8 6h6a3 3 0 010 6H9a3 3 0 000 6h7" /></S>,
  grip: (p) => <S vb={16} {...p}><circle cx="6" cy="4" r="1.1" fill="currentColor" stroke="none" /><circle cx="10" cy="4" r="1.1" fill="currentColor" stroke="none" /><circle cx="6" cy="8" r="1.1" fill="currentColor" stroke="none" /><circle cx="10" cy="8" r="1.1" fill="currentColor" stroke="none" /><circle cx="6" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="10" cy="12" r="1.1" fill="currentColor" stroke="none" /></S>,
  globe: (p) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M3.7 9h16.6M3.7 15h16.6" /><path d="M12 3.5v17" /><path d="M7.5 4.8c-1.6 4.4-1.6 10 0 14.4M16.5 4.8c1.6 4.4 1.6 10 0 14.4" /></S>,
};
