import type { ReadingView } from './reading-view';

// The page names its parts with data-turn, data-block, data-control and data-file.
const all = (root: ParentNode, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
const turnOf = (node: Element) => node.closest<HTMLElement>('[data-turn]')?.dataset.turn ?? null;
export function captureView(pane: HTMLElement, field: HTMLTextAreaElement, row: HTMLElement | null): ReadingView {
  const start = pane.getBoundingClientRect().top;
  // The first passage or question still visible at the top of the reading pane.
  const node = all(pane, '[data-turn], [data-block]').find(part => {
    const box = part.getBoundingClientRect();
    return box.bottom > start && (part.dataset.block !== undefined || !part.querySelector('[data-block]') || box.top >= start);
  });
  const turn = node && turnOf(node), active = document.activeElement, control = active?.closest<HTMLElement>('[data-control]');
  const dialog = pane.querySelector<HTMLElement>('dialog[open][data-sources]'), owner = dialog && turnOf(dialog);
  return {
    guide: pane.querySelector<HTMLDetailsElement>('details.guide')?.open ?? true,
    top: Math.max(0, pane.scrollTop), // Negative while an elastic scroll bounces.
    anchor: node && turn ? { turn, block: node.dataset.block ?? null, offset: node.getBoundingClientRect().top - start } : null,
    caret: { start: field.selectionStart, end: field.selectionEnd, top: Math.max(0, field.scrollTop) },
    projects: Math.max(0, row?.scrollLeft ?? 0),
    focus: control ? { control: control.dataset.control!, turn: turnOf(control) } : null,
    sources: dialog && owner ? { turn: owner, block: dialog.dataset.sources!, file: dialog.querySelector<HTMLElement>('[data-selected]')?.dataset.file ?? null,
      expanded: all(dialog, '[data-file][data-expanded]').map(row => row.dataset.file!), top: dialog.querySelector('.viewer-files')?.scrollTop ?? 0 } : null,
  };
}
export function restoreCaret(field: HTMLTextAreaElement, { caret, focus }: ReadingView) {
  field.setSelectionRange(caret.start, caret.end); field.scrollTop = caret.top;
  if (focus?.control === 'question') field.focus({ preventScroll: true });
}
// Once the transcript is laid out. A missing passage falls back to its question,
// a missing question leaves the pane where it is: never a jump to the end.
export function restoreReading(pane: HTMLElement, { anchor, top }: ReadingView) {
  if (!anchor) { pane.scrollTop = top; return; }
  const turn = all(pane, '[data-turn]').find(part => part.dataset.turn === anchor.turn);
  const block = anchor.block !== null && turn ? all(turn, '[data-block]').find(part => part.dataset.block === anchor.block) : undefined;
  const target = block ?? turn;
  if (!target) return;
  const offset = anchor.block !== null && !block ? 0 : anchor.offset;
  pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - offset;
}
// Focus returns to the control the visitor was using, unless they moved it meanwhile.
export function restoreFocus(pane: HTMLElement, focus: ReadingView['focus']) {
  if (!focus) return;
  const dialog = pane.querySelector('dialog[open]'), active = document.activeElement;
  if (active !== document.body && !dialog?.contains(active)) return;
  const turn = focus.turn === null ? undefined : all(pane, '[data-turn]').find(part => part.dataset.turn === focus.turn);
  if (focus.turn !== null && !turn) return; // Never the same control of another question.
  const visible = (part: HTMLElement) => part.getClientRects().length > 0;
  const target = all(turn ?? document.body, '[data-control]').find(part => part.dataset.control === focus.control && visible(part));
  (target ?? (dialog ? null : turn))?.focus({ preventScroll: true });
}
// Following the conversation: nothing, or almost nothing, is left to read below.
export const atEnd = (pane: HTMLElement) => pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 32;
// A new answer is read from its question, or from its own start when the question fills the pane.
export function revealAnswer(pane: HTMLElement, requestId: string) {
  const turn = all(pane, '[data-turn]').find(part => part.dataset.turn === requestId), answer = turn?.querySelector('.saved-answer');
  if (!turn || !answer) return;
  const start = answer.getBoundingClientRect().top - turn.getBoundingClientRect().top;
  const target = start > pane.clientHeight / 2 ? answer : turn;
  pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top;
}
