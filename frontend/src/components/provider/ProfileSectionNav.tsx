'use client';

import { useEffect, useState } from 'react';

export type NavGroup = 'On the CMS record' | 'Context' | 'Change and corrections' | 'About this page';
export type NavSection = { id: string; label: string; group: NavGroup };

/** The order the groups are shown in. A group with no section is not shown. */
const GROUP_ORDER: NavGroup[] = ['On the CMS record', 'Context', 'Change and corrections', 'About this page'];

/**
 * Links to the sections of the page, grouped by source. Plain anchors, so they
 * work without JavaScript; the effect only marks the section in view.
 */
export default function ProfileSectionNav({
  sections,
  layout,
}: {
  sections: NavSection[];
  layout: 'column' | 'row';
}) {
  const [active, setActive] = useState<string | null>(null);
  const idsKey = sections.map((s) => s.id).join(',');

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.IntersectionObserver !== 'function') return;
    const ids = idsKey.split(',').filter(Boolean);
    const inView = new Set<string>();
    const observer = new window.IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as Element).id;
          if (e.isIntersecting) inView.add(id);
          else inView.delete(id);
        }
        // The first listed section in view wins, so the mark follows the page order.
        setActive(ids.find((id) => inView.has(id)) ?? null);
      },
      { rootMargin: '-80px 0px -60% 0px' },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [idsKey]);

  const groups = GROUP_ORDER.map((g) => ({ name: g, items: sections.filter((s) => s.group === g) })).filter(
    (g) => g.items.length > 0,
  );
  const column = layout === 'column';

  return (
    <nav aria-label="On this page" className={column ? 'text-sm' : 'mb-6 border border-gray-200 bg-white p-4 text-sm'}>
      <div className={column ? 'space-y-4' : 'flex items-baseline gap-x-8 overflow-x-auto whitespace-nowrap'}>
        {groups.map((g) => (
          <div key={g.name} className={column ? undefined : 'flex shrink-0 items-baseline gap-x-3'}>
            <p data-nav-group className={column ? 'eyebrow mb-1' : 'eyebrow'}>
              {g.name}
            </p>
            <ul className={column ? 'space-y-1' : 'flex gap-x-4'}>
              {g.items.map((s) => (
                <li key={s.id}>
                  <a
                    href={`#${s.id}`}
                    aria-current={active === s.id ? 'location' : undefined}
                    className={`underline-offset-2 hover:underline ${active === s.id ? 'font-semibold text-ink' : 'text-gray-700'}`}
                  >
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}
