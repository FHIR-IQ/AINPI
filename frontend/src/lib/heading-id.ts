import type { ReactNode } from 'react';

/** Plain text of a rendered heading, inline code included. */
export function headingText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(headingText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return headingText((node.props as { children?: ReactNode }).children);
  }
  return '';
}

/** The anchor GitHub gives the same heading, so one link works in both places. */
export function headingId(node: ReactNode): string {
  return headingText(node)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}
