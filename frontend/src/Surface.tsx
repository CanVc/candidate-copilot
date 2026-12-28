import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

// The one surface of sources and projects: a panel in the free right margin when
// there is room, otherwise a modal bottom sheet. Neither ever moves the conversation.
export function fitsPanel(column: HTMLElement) {
  const spare = document.body.getBoundingClientRect().right - column.getBoundingClientRect().right;
  // 19rem viewer, 1rem clearance at either edge.
  return spare >= 21 * parseFloat(getComputedStyle(document.documentElement).fontSize);
}
export function usePanel(column: RefObject<HTMLElement | null>, active = true) {
  const [panel, setPanel] = useState(false);
  useLayoutEffect(() => {
    const node = column.current;
    if (!active || !node) return;
    const measure = () => setPanel(fitsPanel(node));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node); observer.observe(document.body);
    return () => observer.disconnect();
  }, [active]);
  return panel;
}
export function Surface({ id, panel, heading, name, listLabel, close, initial, sources, children }: {
  id: string; panel: boolean; heading: string; name: string; listLabel: string; close: (dialog: HTMLDialogElement) => void;
  initial?: { top: number; focus: HTMLElement | null } | undefined; sources?: string; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const reading = useRef(initial ?? null);
  useLayoutEffect(() => {
    const node = dialog.current!, scroller = list.current!;
    if (panel) node.show(); else node.showModal();
    if (reading.current) {
      scroller.scrollTop = reading.current.top;
      reading.current.focus?.focus({ preventScroll: true });
    } else {
      const row = scroller.querySelector('[data-selected]');
      if (row) scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }
    return () => {
      const focus = document.activeElement;
      reading.current = { top: scroller.scrollTop, focus: focus instanceof HTMLElement && focus !== document.body ? focus : null }; // Also outside, for instance in the draft.
      node.close();
    };
  }, [panel]);
  useEffect(() => {
    if (!panel) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && dialog.current?.open) { event.preventDefault(); close(dialog.current); }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [panel, close]);
  return <dialog id={id} ref={dialog} data-sources={sources} className={`source-viewer ${panel ? 'margin-panel' : 'modal-sheet'}`}
    aria-labelledby={`${id}-heading`} onCancel={event => { event.preventDefault(); close(event.currentTarget); }}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); close(event.currentTarget); }
      if (!panel && event.key === 'Tab') {
        const buttons = event.currentTarget.querySelectorAll<HTMLElement>('button,[tabindex="0"]');
        const first = buttons[0]!, last = buttons[buttons.length - 1]!;
        if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
      }
    }}>
    <div className="viewer-head"><h2 id={`${id}-heading`}>{heading}</h2>
      <button type="button" data-control={`close-${name}`} onClick={() => close(dialog.current!)}>Fermer</button></div>
    <div ref={list} className="viewer-files" data-control={name === 'sources' ? 'source-files' : `${name}-list`} tabIndex={0} role="region" aria-label={listLabel}>{children}</div>
  </dialog>;
}
