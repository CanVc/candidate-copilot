import { exact, object } from './entry-transport';

// Where the visitor was reading and editing, as references only: turn, block and
// file identifiers, positions, and the name of the focused control. Never a text.
export type OpenSources = { turn: string; block: string; file: string | null; expanded: string[]; top: number };
export type ReadingView = {
  guide: boolean;
  top: number;
  anchor: { turn: string; block: string | null; offset: number } | null;
  caret: { start: number; end: number; top: number };
  focus: { control: string; turn: string | null } | null;
  sources: OpenSources | null;
  projects: number; // How far the row of chosen projects was scrolled.
};
const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const optional = (value: unknown): value is string | null => value === null || text(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const position = (value: unknown): value is number => finite(value) && value >= 0;
export function isReadingView(value: unknown): value is ReadingView {
  if (!object(value) || !exact(value, ['guide', 'top', 'anchor', 'caret', 'focus', 'sources', 'projects'])) return false;
  const { guide, top, anchor, caret, focus, sources, projects } = value;
  return typeof guide === 'boolean' && position(top) && position(projects) &&
    (anchor === null || (object(anchor) && exact(anchor, ['turn', 'block', 'offset']) && text(anchor.turn) && optional(anchor.block) && finite(anchor.offset))) &&
    object(caret) && exact(caret, ['start', 'end', 'top']) && position(caret.start) && position(caret.end) && position(caret.top) &&
    (focus === null || (object(focus) && exact(focus, ['control', 'turn']) && text(focus.control) && optional(focus.turn))) &&
    (sources === null || (object(sources) && exact(sources, ['turn', 'block', 'file', 'expanded', 'top']) && text(sources.turn) && text(sources.block) &&
      optional(sources.file) && Array.isArray(sources.expanded) && sources.expanded.every(text) && position(sources.top)));
}
