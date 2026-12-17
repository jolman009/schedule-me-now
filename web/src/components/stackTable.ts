import { useLayoutEffect, useRef } from 'react';

/**
 * Phones (600px and under): a table with class "stack" shows each row as a card, with each
 * cell labelled by its column heading (see styles.css). This copies the headings onto the
 * cells as data-label after every render, so new rows (e.g. "Load more") get them too.
 * A column whose heading is screen-reader-only (like Actions) gets no visible label, and
 * empty cells (blank or "—") are marked data-empty so the cards can leave them out.
 */
export function useStackLabels<T extends HTMLTableElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table) return;
    const labels = Array.from(table.querySelectorAll('thead th')).map((th) =>
      th.querySelector('.sr-only') ? '' : (th.textContent ?? '').trim(),
    );
    table.querySelectorAll('tbody tr').forEach((tr) => {
      Array.from(tr.children).forEach((td, i) => {
        const label = labels[i] ?? '';
        if (td.getAttribute('data-label') !== label) td.setAttribute('data-label', label);
        const empty = i > 0 && ['', '—'].includes((td.textContent ?? '').trim()) && !td.querySelector('button, a, input');
        if (empty !== td.hasAttribute('data-empty')) td.toggleAttribute('data-empty', empty);
      });
    });
  });
  return ref;
}
