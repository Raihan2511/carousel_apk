// The preview's post icons that the app's set (src/ui/icons.tsx) has no use
// for elsewhere: generic like / comment / bookmark shapes, and the "several
// slides" mark on a grid tile, drawn the same way (24×24 grid, 2 px strokes
// in `currentColor`). Decorative only.

import type { ReactNode } from "react";

const PATHS = {
  heart: (
    <path d="M12 20s-7-4.4-9.2-8.7C1.3 8.4 3 5 6.3 5c2 0 3.7 1.2 5.7 3.4C14 6.2 15.7 5 17.7 5 21 5 22.7 8.4 21.2 11.3 19 15.6 12 20 12 20z" />
  ),
  comment: <path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.5L3 21l2-5.3A8.4 8.4 0 1 1 21 11.5z" />,
  bookmark: <path d="m19 21-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />,
  carousel: <path d="M8 3h11a2 2 0 0 1 2 2v11M5 7h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" />,
} satisfies Record<string, ReactNode>;

export type PostIconName = keyof typeof PATHS;

export function PostIcon({ name, size = 24 }: { name: PostIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
