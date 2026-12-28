import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isRetryableFailure } from '../../src/shared/conversation-result';
import type { ChosenProject } from './composer-state';
import type { OpenSources } from './reading-view';
import { fitsPanel, Surface, usePanel } from './Surface';
import { passageFiles, readableExcerpt, savedIndex, type PassageFile, type SavedAnswer, type SavedExcerpt } from './passage-sources';

const labels = { answered: 'Réponse', partial: 'Réponse partielle', clarification: 'Demande de précision', refused: 'Refus', failed: 'Échec du traitement' };
const fileCount = (n: number) => `${n} fichier${n === 1 ? '' : 's'} source${n === 1 ? '' : 's'}`;

function Excerpt({ source }: { source: SavedExcerpt }) {
  return <section className="saved-excerpt">
    {source.sectionTitle !== null && <h4>{source.sectionTitle}</h4>}
    <blockquote>{readableExcerpt(source.excerpt)}</blockquote>
    <dl className="meta">{Object.entries({ Fichier: source.sourcePath, Révision: source.sourceRevision, Emplacement: source.location,
      Document: source.documentId, Fragment: source.sourceChunkId, Empreinte: source.contentHash }).map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value ?? 'Non disponible'}</dd></div>)}</dl>
  </section>;
}

function FileRow({ file, sole, selected, initiallyOpen }: { file: PassageFile; sole: boolean; selected: boolean; initiallyOpen: boolean }) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const id = useId();
  const sections = [...new Set(file.excerpts.map(excerpt => excerpt.sectionTitle).filter(title => title !== null))];
  return <section className="file-row" data-selected={selected || undefined} data-file={file.key} data-expanded={expanded || undefined}>
    <h3>{sole ? file.title : <button data-control={`file:${file.key}`} aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>{file.title}</button>}</h3>
    {!sole && !expanded && sections.length > 0 && <p>{sections.join(' · ')}</p>}
    <div id={id} hidden={!sole && !expanded}>{file.excerpts.map(source => <Excerpt key={source.sourceExcerptId} source={source} />)}</div>
  </section>;
}

const sourceControl = (blockId: string, fileKey: string | null) => `sources:${JSON.stringify([blockId, fileKey])}`;
type Selection = { activation: number; blockId: string; fileKey: string | null; trigger: HTMLButtonElement; restored?: OpenSources; keepFocus?: HTMLElement | null };
function SourceViewer({ files, selected, panel, id, close }: {
  files: PassageFile[]; selected: Selection; panel: boolean; id: string; close: (dialog: HTMLDialogElement) => void;
}) {
  const { restored } = selected;
  return <Surface id={id} panel={panel} close={close} heading="Sources du passage" name="sources" listLabel="Fichiers cités" sources={selected.blockId}
    initial={restored && { top: restored.top, focus: selected.keepFocus ?? null }}>
    {files.map(file => <FileRow key={file.key} file={file} sole={files.length === 1} selected={file.key === selected.fileKey}
      initiallyOpen={restored ? restored.expanded.includes(file.key) : file.key === selected.fileKey} />)}
  </Surface>;
}

// The projects a question was sent with. Not a citation, not editable, and nothing at all for a question about every document.
export function QuestionProjects({ projects }: { projects: readonly ChosenProject[] }) {
  return projects.length > 0 && <div className="question-projects"><span aria-hidden="true">{projects.length > 1 ? 'Projets' : 'Projet'} :</span>
    <ul aria-label="Projets de cette question">{projects.map(({ resourceId, name }) => <li key={resourceId}>{name}</li>)}</ul></div>;
}
export function AnswerTurn({ question, result, projects = [], headingId, viewerAllowed = true, onOpenViewer, retry, reopen }: {
  question: string; result: SavedAnswer; projects?: readonly ChosenProject[]; headingId?: string; viewerAllowed?: boolean; onOpenViewer?: () => void;
  retry?: { activate: () => void; blocked?: string | undefined };
  reopen?: OpenSources | undefined; // Sources that were open before a reload, read once when the answer appears.
}) {
  const column = useRef<HTMLElement>(null);
  const viewerId = useId();
  const questionId = useId(), retryLabel = useId(), retryReason = useId();
  const activation = useRef(0);
  const panel = usePanel(column);
  const [selected, setSelected] = useState<Selection | null>(null);
  function close(dialog: HTMLDialogElement) {
    if (!selected) return;
    const { trigger } = selected;
    // If a resize swapped the trigger presentation, use its visible passage-local equivalent.
    const focus = trigger.getClientRects().length ? trigger : Array.from(trigger.parentElement!.querySelectorAll('button')).find(b => b.getClientRects().length);
    // Escape pressed while writing closes the side panel without leaving the draft.
    const writing = document.activeElement instanceof HTMLTextAreaElement;
    dialog.close();
    setSelected(null); if (!writing) focus?.focus({ preventScroll: true });
  }
  const passages = useMemo(() => {
    const byId = savedIndex(result.sourceExcerpts);
    return result.blocks.map(block => ({ block, files: passageFiles(block, byId) }));
  }, [result]);
  useLayoutEffect(() => {
    const passage = reopen && passages.find(({ block }) => block.blockId === reopen.block);
    if (!passage?.files.length || (reopen!.file !== null && !passage.files.some(file => file.key === reopen!.file))) return;
    // Reopening never takes the focus the visitor already placed, for instance in the
    // draft: a side panel gives it back, a modal sheet would trap it and stays closed.
    const active = document.activeElement, keepFocus = active instanceof HTMLElement && active !== document.body ? active : null;
    if (keepFocus && !fitsPanel(column.current!)) return;
    // The control that opened them, or its equivalent at this width, receives focus on closing.
    const control = sourceControl(reopen!.block, reopen!.file);
    const trigger = Array.from(column.current!.querySelectorAll<HTMLButtonElement>('button[data-control]')).find(button => button.dataset.control === control);
    if (trigger) setSelected({ activation: ++activation.current, blockId: reopen!.block, fileKey: reopen!.file, trigger, restored: reopen!, keepFocus });
  }, []);
  const active = passages.find(({ block }) => block.blockId === selected?.blockId);
  return <article ref={column} className="answer-turn" aria-label="Échange enregistré">
    <p id={questionId} className="sent-question">{question}</p>
    {retry && isRetryableFailure(result) && <div className="turn-retry">
      <button type="button" data-control="retry" aria-labelledby={`${retryLabel} ${questionId}`} aria-disabled={!!retry.blocked}
        aria-describedby={retry.blocked ? retryReason : undefined}
        onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
        onClick={() => { if (!retry.blocked) retry.activate(); }}>
        <span className="visually-hidden" id={retryLabel}>Réessayer :</span><span aria-hidden="true">↻</span>
      </button>
      {retry.blocked && <p id={retryReason} className="meta">{retry.blocked}</p>}
    </div>}
    <section className="saved-answer"><h2 id={headingId} data-control="answer" tabIndex={-1}>{labels[result.status]}</h2>
      <QuestionProjects projects={projects} />
      {passages.map(({ block, files }) => {
        const showing = viewerAllowed && selected?.blockId === block.blockId;
        const props = (fileKey: string | null) => ({ 'data-control': sourceControl(block.blockId, fileKey), 'aria-haspopup': 'dialog' as const,
          'aria-controls': showing ? viewerId : undefined,
          onClick: (event: React.MouseEvent<HTMLButtonElement>) => { onOpenViewer?.(); setSelected({ activation: ++activation.current, blockId: block.blockId, fileKey, trigger: event.currentTarget }); } });
        return <div className="answer-passage" data-block={block.blockId} key={block.blockId}><p lang={result.language}>{block.text}</p>
          {files.length > 0 && <div className="citations">
            {files.map(file => <button className="file-token" key={file.key} {...props(file.key)}>{file.title}</button>)}
            <button className="file-count" aria-label={`${fileCount(files.length)} pour ce passage`} {...props(null)}>
              {files.slice(0, 3).map((file, i) => <span className="file-circle" key={file.key} aria-hidden="true">{i + 1}</span>)}
              {files.length > 3 && <span aria-hidden="true">+{files.length - 3}</span>}
            </button>
          </div>}
        </div>;
      })}
    </section>
    {viewerAllowed && selected && active && <SourceViewer key={selected.activation} files={active.files} selected={selected} panel={panel} id={viewerId} close={close} />}
  </article>;
}
