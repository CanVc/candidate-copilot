import { useEffect, useLayoutEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CREATION_UNCERTAINTY_NOTICE, type CreatedConversation } from '../../src/shared/conversation';
import { countQuestionCharacters, DEFAULT_ADMISSION_LIMITS, type CatalogIdentity } from '../../src/shared/conversation-admission';
import { canSend, canVerify, capturedQuestion, claim, claimRecovery, claimRetry, clearAccess, editDraft, emptyComposer, inputProblem, isRetry, mergeRead, isUnavailable, observationEnded, questionProjects,
  removeProject, resolveRejected, restoredComposer, selectionProblem, toggleProject, withCatalog, resumedComposer, retryBlock, settle, waiting, type Attempt, type Authority, type ComposerState, type ReceivedTurn, type Refused, type Rejection, type TranscriptRow } from './composer-state';
import { createEntry, currentCatalog, endOpening, observationIntervalMs, observationWindowMs, readConversation, readProjects, receiveOpening, submitAttempt } from './entry-transport';

import { arrive, clearCapsule, disownCapsule, markDeparture, saveCapsule, stillCurrent } from './session-capsule';
import { atEnd, captureView, revealAnswer, restoreCaret, restoreFocus, restoreReading } from './reading-position';
import type { ReadingView } from './reading-view';
import { AnswerTurn, QuestionProjects } from './AnswerTurn';
import { ProjectLibrary } from './ProjectLibrary';
import { usePanel } from './Surface';

const suggestions = [
  'Comment les emplacements des objets étaient-ils vérifiés dans les réserves du musée fictif ?',
  'Quelles étapes du suivi des prêts le prototype fictif permettait-il de distinguer ?',
];
const notices = {
  checking: 'Vérification des conditions d’envoi…',
  ready: 'Conversation ouverte.',
  sending: 'Envoi de la question. En attente de confirmation du service local…',
  waiting: 'Traitement de la question en cours. En attente du résultat…',
  recorded: 'Le service local a enregistré un résultat simulé pour cette question.',
  failed: 'Le service local a enregistré un échec de traitement pour cette question.',
  unknown: 'Résultat inconnu : le service a peut-être enregistré la question. Aucun renvoi automatique.',
  stale: 'Le catalogue a changé. « Vérifier à nouveau » charge le catalogue actuel, sans rien envoyer.',
  scope: 'Les documents publics ne sont pas disponibles dans ce périmètre. Aucun autre périmètre ne sera utilisé.',
  processor: 'Le traitement local n’est pas disponible. Aucun modèle ne prend le relais.',
  access: 'Cette conversation n’est plus accessible. Vous pouvez en démarrer une nouvelle.',
  identityUnavailable: 'Impossible de créer l’identifiant de la question. Aucun envoi ; le brouillon est conservé.',
  unverified: 'Impossible de vérifier que cette conversation peut recevoir une nouvelle question. Le prochain envoi est bloqué.',
  restoring: 'Reprise de cette conversation après le rechargement…',
  projects: 'Un projet choisi n’est plus proposé. Vérifiez à nouveau, puis retirez-le ou remplacez-le.',
  busy: 'Une autre question est en cours dans cette conversation. Aucun nouvel envoi.',
  limit: 'La limite de questions de cette conversation est atteinte. Les échanges enregistrés restent consultables.',
};
const interruption = 'La question a été enregistrée, mais son traitement a été interrompu.';
function suppressRepeatedEnter(event: KeyboardEvent<HTMLButtonElement>) {
  // The same held key can reach either button after focus follows the question.
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}
function availabilityText(reason: Authority) {
  const when = reason.kind === 'processor' && reason.resumeAt ? ` Reprise indiquée à partir du ${new Date(reason.resumeAt).toLocaleString('fr-FR', { timeZone: 'UTC' })} UTC.` : '';
  return notices[reason.kind] + when;
}
function reasonText(reason: Rejection) {
  if (reason.kind === 'invalid') return 'Le service a refusé cette question en raison de sa longueur.';
  if (reason.kind === 'invalidRetry') return 'Ce réessai n’est pas disponible.';
  return availabilityText(reason);
}
// A refusal under a recorded failure concerns its retry; under an interrupted question, its recovery.
function refusalText(state: ComposerState, requestId: string, reason: Rejection) {
  const origin = state.rows.find(row => row.requestId === requestId)?.status === 'completed';
  // Its own frozen scope, which says nothing about the documents of the next questions.
  const text = reason.kind === 'scope' ? 'Les documents ou projets de cette question ne sont plus disponibles.' : reasonText(reason);
  return `${origin ? 'Le réessai n’a pas été envoyé.' : 'La reprise n’a pas été acceptée.'} ${text}`;
}
function statusText(state: ComposerState) {
  const { pending, phase, notice } = state;
  if (state.authority.kind === 'access') return notice?.kind === 'lostUnknown' ? `${notices.access} ${notices.unknown}` : notices.access;
  if (state.unread) return [state.authority.kind === 'checking' ? notices.restoring : notices.unverified, pending ? notices.unknown : ''].filter(Boolean).join(' ');
  if (pending) {
    const refused = notice?.kind === 'refused' && notice.requestId === pending.body.requestId ? `${refusalText(state, notice.requestId, notice.reason)} ` : '';
    return refused + notices[phase === 'sending' ? 'sending' : phase === 'waiting' ? 'waiting' : 'unknown'];
  }
  const reason = state.authority;
  if (reason.kind === 'identityUnavailable') return notices.identityUnavailable;
  const turn = notice?.kind === 'recorded' ? state.rows.find(row => row.requestId === notice.requestId)?.result : undefined;
  const priorRejection = state.lastRejection && !notice;
  const recorded = notice?.kind === 'refused' ? refusalText(state, notice.requestId, notice.reason) :
    turn ? notices[turn.status === 'failed' ? 'failed' : 'recorded'] :
    state.rows.at(-1)?.status === 'interrupted' ? interruption : priorRejection ? 'La question n’a pas été admise.' : '';
  const restored = priorRejection && state.lastRejection?.restoredAtRevision === state.revision ? 'Son texte a été restauré dans le champ.' : '';
  const guidance = reason.kind !== 'ready' ? availabilityText(reason) : recorded ? '' :
    state.rows.length ? notices.ready : `${notices.ready} Aucune question envoyée.`;
  return [recorded, restored, guidance].filter(Boolean).join(' ');
}
type Screen = 'landing' | 'creating' | 'uncertain' | 'limited' | 'rejected' | 'interrupted' | 'conversation';
const marker = '#conversation-locale'; // Non-identifying reload marker, never an access credential.
const max = DEFAULT_ADMISSION_LIMITS.maxQuestionCharacters;

// A new visit starts at the entry, whatever address or copied storage it came with.
function openTab() {
  const arrival = arrive();
  if (typeof location !== 'undefined' && location.hash === marker && !arrival.reloaded && !readLimit()) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* The entry is shown anyway. */ }
  }
  return arrival;
}
function readLimit(): string {
  if (typeof location === 'undefined' || location.hash !== marker) return '';
  try {
    const value: unknown = history.state?.entryResume;
    return typeof value === 'string' && /^\d{4}-\d\d-\d\dT00:00:00\.000Z$/.test(value) &&
      new Date(value).toISOString() === value ? value : '';
  } catch { return ''; }
}
function TrustNotice() {
  return <p className="trust">Les échanges sont enregistrés localement et BC peut les relire. L’accès expire 90 jours après la création ; cela ne garantit pas l’effacement des échanges. Ici, le traitement, s’il est disponible, est simulé : aucun texte n’est envoyé à un fournisseur de modèles. Un fournisseur configuré recevrait la question et le contexte utile de la conversation.</p>;
}
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

export default function PortfolioEntry() {
  const [{ capsule: kept, reloaded }] = useState(openTab);
  const [resume, setResume] = useState(readLimit);
  const [screen, setScreen] = useState<Screen>(() => resume ? 'limited' : kept ? 'conversation' :
    reloaded && location.hash === marker ? 'interrupted' : 'landing');
  const [state, render] = useState(() => kept ? restoredComposer(kept) : emptyComposer());
  // False once this browser refused to keep the tab's state: a reload cannot continue.
  const [continuity, setContinuity] = useState(true);
  const current = useRef(state);
  // Initial value only: the visitor then opens and closes the guide directly.
  const [guideOpen] = useState(kept?.view?.guide ?? true);
  const [viewer, setViewer] = useState<string | null>(kept?.view?.sources?.turn ?? null);
  const [library, setLibrary] = useState<'open' | 'failed' | null>(null);
  const libraryId = useId();
  const libraryButton = useRef<HTMLButtonElement>(null);
  const tokenRow = useRef<HTMLUListElement>(null);
  // The view kept before a reload, until the transcript it refers to is displayed.
  const awaited = useRef<ReadingView | null>(kept?.view ?? null);
  const pane = useRef<HTMLDivElement>(null);
  const panel = usePanel(pane, library !== null);
  const lifecycle = useRef<AbortController | null>(null);
  const gate = useRef<'landing' | 'renew' | 'locked'>(screen === 'interrupted' ? 'renew' : 'landing');
  // scope: the catalog identity new direct questions are sent under; null until
  // read, and again whenever the server reports it changed or unavailable.
  const session = useRef<{ access: CreatedConversation; scope: CatalogIdentity | null } | null>(null);
  // The read in flight, per session: an earlier session's read never delays this one.
  const reading = useRef<{ access: CreatedConversation; run: Promise<void> } | null>(null);
  const observing = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const refusalCard = useRef<HTMLElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const verifyButton = useRef<HTMLButtonElement>(null);
  const verifyFocus = useRef(false);
  const returnLink = useRef<HTMLAnchorElement>(null);
  const focusBeforeDenial = useRef<Element | null>(null);
  const recoveryFocus = useRef<{ requestId: string; anchor: HTMLElement } | null>(null);
  function currentView(): ReadingView | null {
    if (!pane.current || !field.current) return awaited.current;
    const view = captureView(pane.current, field.current, tokenRow.current);
    return awaited.current ? { ...awaited.current, guide: view.guide, caret: view.caret, projects: view.projects } : view;
  }
  useLayoutEffect(() => { if (awaited.current && field.current) restoreCaret(field.current, awaited.current); if (awaited.current && tokenRow.current) tokenRow.current.scrollLeft = awaited.current.projects; }, []);
  useLayoutEffect(() => {
    const view = awaited.current;
    if (!view || state.unread || !pane.current) return;
    awaited.current = null;
    if (state.authority.kind === 'access') return;
    restoreReading(pane.current, view);
    // The sources reopen just after this layout.
    requestAnimationFrame(() => { if (pane.current) restoreFocus(pane.current, view.focus); });
  }, [state.unread]);
  // Whether the visitor was at the end of the conversation when they last scrolled: a draft that grows since does not change it.
  const following = useRef(false);
  const shown = useRef({ pending: state.pending?.body.requestId, rows: state.rows.length, unread: state.unread });
  useLayoutEffect(() => {
    const node = pane.current, before = shown.current, sent = state.pending?.body.requestId;
    shown.current = { pending: sent, rows: state.rows.length, unread: state.unread };
    if (!node || (sent === before.pending && state.rows.length === before.rows && state.unread === before.unread)) return;
    // Nothing moves for a visitor who scrolled up, who reads sources, or whose position a reload just restored.
    if (!state.unread && !before.unread && !node.querySelector('dialog[open]')) {
      const answered = before.pending !== sent && state.rows.some(row => row.requestId === before.pending && row.status === 'completed');
      if (answered && following.current) revealAnswer(node, before.pending!);
      // The first question has nothing above it to go on reading.
      else if (sent && sent !== before.pending && (following.current || !state.rows.length)) node.scrollTop = node.scrollHeight;
    }
    following.current = atEnd(node);
  }, [state]);
  useLayoutEffect(() => {
    const previous = focusBeforeDenial.current;
    if (previous && !previous.isConnected && document.activeElement === document.body) returnLink.current?.focus({ preventScroll: true });
    focusBeforeDenial.current = null;
  }, [state.authority.kind]);
  useLayoutEffect(() => {
    // After « Obtenir la réponse », hand focus from the question to what replaced the button.
    const focus = recoveryFocus.current;
    if (!focus || (state.pending?.body.requestId === focus.requestId && waiting(state))) return;
    recoveryFocus.current = null;
    // A question reported as not admitted leaves the transcript: focus returns to the draft.
    const removed = !focus.anchor.isConnected;
    if (document.activeElement !== (removed ? document.body : focus.anchor)) return;
    const target = removed ? field.current : state.notice?.kind === 'recorded' && state.notice.requestId === focus.requestId ?
      document.getElementById(`answer-${focus.requestId}`) : focus.anchor.querySelector<HTMLElement>('button.obtain');
    target?.focus({ preventScroll: true });
  }, [state]);
  useLayoutEffect(() => {
    // « Vérifier à nouveau » lifted the block and left: focus moves to the draft.
    if (!verifyFocus.current || verifyButton.current) return;
    verifyFocus.current = false;
    if (document.activeElement === document.body) field.current?.focus({ preventScroll: true });
  }, [state]);
  const heading = useRef<HTMLHeadingElement>(null);
  // Event handlers and transport callbacks share the same synchronous owner;
  // rendering may be batched, but the next action always sees the latest edit/claim.
  function update(next: ComposerState) {
    if (next.authority.kind === 'access') {
      focusBeforeDenial.current = document.activeElement;
      lifecycle.current?.abort(); session.current = null; setViewer(null); setLibrary(null); clearCapsule();
      next = clearAccess(next);
    }
    // Only when that block arrives: an edit made under it must not forget the identity a read has just renewed.
    if (next.authority !== current.current.authority && (next.authority.kind === 'stale' || next.authority.kind === 'scope' || next.authority.kind === 'projects') && session.current) session.current.scope = null;
    current.current = next; render(next);
    // Before anything else happens, in particular before the POST of a claimed question.
    if (session.current) setContinuity(saveCapsule({ access: session.current.access, ...next, view: currentView() }));
  }
  // The conversation of this tab, after a reload or a return to the live page.
  function reopen(access: CreatedConversation, next: ComposerState) {
    const controller = new AbortController(), owner: Session = { access: { ...access }, scope: null };
    lifecycle.current = controller; session.current = owner; gate.current = 'locked';
    update({ ...next }); // A new object: the session is a ref, and the field must be rendered editable.
    void refresh(owner, controller.signal);
  }
  useEffect(() => {
    const stop = () => { endOpening(lifecycle); session.current = null; };
    const back = (event: PageTransitionEvent) => {
      const owner = session.current;
      if (!event.persisted || !owner) return;
      setLibrary(null); // Its reading stopped with the page.
      if (stillCurrent(owner.access.conversationId)) { reopen(owner.access, resumedComposer(current.current)); return; }
      // A newer visit replaced this conversation in the tab: this page starts fresh too.
      stop(); disownCapsule(); gate.current = 'landing';
      try { history.replaceState(null, '', location.pathname + location.search); } catch { /* The entry is shown anyway. */ }
      update(emptyComposer()); setViewer(null); setScreen('landing');
    };
    const leave = () => {
      // An open conversation may come back: its requests stop, its state stays.
      if (session.current) {
        endOpening(lifecycle); saveCapsule({ access: session.current.access, ...current.current, view: currentView() }); markDeparture();
        return;
      }
      const wasOpen = lifecycle.current !== null;
      stop();
      if (wasOpen && !readLimit()) {
        gate.current = 'renew'; update(emptyComposer()); setViewer(null); setScreen('interrupted');
      }
    };
    if (kept) reopen(kept.access, current.current);
    window.addEventListener('pagehide', leave); window.addEventListener('pageshow', back);
    return () => { stop(); window.removeEventListener('pagehide', leave); window.removeEventListener('pageshow', back); };
  }, []);
  const continued = useRef(!!kept);
  useEffect(() => {
    // After a reload, focus goes back to where it was, not to the title.
    if (screen === 'conversation' && continued.current) return;
    continued.current = false;
    if (screen !== 'landing' && screen !== 'creating') heading.current?.focus();
  }, [screen]);

  type Session = NonNullable<typeof session.current>;
  const live = (owner: Session, signal: AbortSignal) => !signal.aborted && session.current === owner;
  // The only conversation read. Reads never overlap; each one is merged by mergeRead.
  // Without a current catalog identity, it is read first: « Envoyer » needs both.
  function refresh(owner: Session, signal: AbortSignal, refused?: Refused): Promise<void> {
    if (reading.current?.access === owner.access) return reading.current.run;
    const run = (async () => {
      const catalog = owner.scope ? null : await currentCatalog(signal);
      if (!live(owner, signal)) return;
      if (catalog && !('kind' in catalog)) owner.scope = catalog;
      const read = await readConversation(owner.access, signal);
      if (!live(owner, signal)) return;
      const state = current.current;
      if (read.kind !== 'view') { update({ ...state, authority: { kind: read.kind === 'access' ? 'access' : 'unverified' } }); return; }
      let next = mergeRead(state, read, refused);
      if (catalog && 'kind' in catalog && next.authority.kind === 'ready') next = { ...next, authority: catalog };
      if (refused && next.pending === refused.attempt && refusalCard.current?.contains(document.activeElement)) field.current?.focus({ preventScroll: true });
      update(next);
      // The projects in use follow the current identity, also when an earlier read stopped halfway. The conversation never waits for them.
      if (owner.scope && (next.selected.length || next.catalog)) void loadProjects(owner, signal, owner.scope);
    })().finally(() => { if (reading.current?.run === run) reading.current = null; });
    reading.current = { access: owner.access, run };
    // Whatever made the request in progress, it is observed until it settles.
    return run.then(() => {
      const { pending } = current.current;
      if (pending && live(owner, signal) && observedWaiting(pending)) void observe(owner, signal, pending);
    });
  }
  async function loadProjects(owner: Session, signal: AbortSignal, identity: CatalogIdentity): Promise<void> {
    if (current.current.catalog?.catalogHash === identity.catalogHash) return;
    const catalog = await readProjects(identity, signal);
    if (!live(owner, signal)) return;
    // The identity was renewed meanwhile: only its own list counts.
    if (owner.scope && owner.scope.catalogHash !== identity.catalogHash) return loadProjects(owner, signal, owner.scope);
    // A late failure never erases a list read meanwhile.
    if (current.current.catalog?.catalogHash !== identity.catalogHash) showProjects(catalog);
  }
  // Never an older list in place of one that cannot be read.
  function showProjects(catalog: ComposerState['catalog']) {
    update(withCatalog(current.current, catalog));
    if (!catalog) setLibrary(shown => shown && 'failed');
  }
  async function openLibrary() {
    const owner = session.current, signal = lifecycle.current?.signal;
    if (!owner || !signal || signal.aborted) return;
    setViewer(null); setLibrary('open');
    const found = owner.scope ?? await currentCatalog(signal), identity = owner.scope ?? found;
    if (!live(owner, signal)) return;
    if ('kind' in identity) showProjects(null); else await loadProjects(owner, signal, identity);
  }
  function closeLibrary(dialog: HTMLDialogElement) {
    // Escape pressed while writing closes the side panel without leaving the draft.
    const writing = document.activeElement === field.current;
    dialog.close(); setLibrary(null);
    if (!writing) libraryButton.current?.focus({ preventScroll: true });
  }
  function remove(resourceId: string, button: HTMLButtonElement) {
    const buttons = Array.from(tokenRow.current?.querySelectorAll('button') ?? []), index = buttons.indexOf(button);
    // The next token, else the previous one, else the draft.
    (buttons[index + 1] ?? buttons[index - 1] ?? field.current)?.focus();
    update(removeProject(current.current, resourceId));
  }
  const shownProjects = useRef(state.selected.length);
  useLayoutEffect(() => {
    // A project just added is shown at the end of its row; a removal leaves the row in place.
    const added = state.selected.length > shownProjects.current;
    shownProjects.current = state.selected.length;
    if (added && tokenRow.current) tokenRow.current.scrollLeft = tokenRow.current.scrollWidth;
  }, [state.selected.length]);
  const observedWaiting = (attempt: Attempt) => current.current.pending === attempt && current.current.phase === 'waiting';
  // While the server reports this request in progress, read at a bounded pace.
  async function observe(owner: Session, signal: AbortSignal, attempt: Attempt) {
    if (observing.current) return;
    observing.current = true;
    try {
      // No read starts after the window ends.
      const end = Date.now() + observationWindowMs;
      for (let left = observationWindowMs; left > 0; left = end - Date.now()) {
        await pause(Math.min(observationIntervalMs, left), signal);
        if (!live(owner, signal) || !observedWaiting(attempt)) return;
        if (Date.now() >= end) break;
        await refresh(owner, signal);
        if (!live(owner, signal) || !observedWaiting(attempt)) return;
        if (current.current.authority.kind === 'unverified') break; // A failed read ends the observation.
      }
      update(observationEnded(current.current));
    } finally { observing.current = false; }
  }
  // One POST for one claimed attempt, then the reads its outcome calls for.
  async function post(owner: Session, signal: AbortSignal, attempt: Attempt, action: 'submit' | 'obtain') {
    const outcome = await submitAttempt(owner.access, attempt, signal, action, current.current.rows);
    if (!live(owner, signal)) return;
    const before = current.current, settled = settle(before, attempt, outcome);
    if (settled === before) return;
    update(settled);
    if (settled.authority.kind === 'checking') {
      const refused = outcome.kind === 'rejected' && !isRetry(attempt) ? { attempt, previousRefusedLength: before.refusedLength } : undefined;
      await refresh(owner, signal, refused);
    }
    if (live(owner, signal) && observedWaiting(attempt)) await observe(owner, signal, attempt);
  }
  async function send() {
    const owner = session.current, signal = lifecycle.current?.signal;
    if (!owner?.scope || !signal || signal.aborted) return;
    const state = current.current, next = claim(state, owner.access.conversationId, owner.scope);
    if (next === state) return;
    if (document.activeElement === sendButton.current) field.current?.focus({ preventScroll: true });
    update(next);
    if (next.pending) await post(owner, signal, next.pending, 'submit');
  }
  async function retry(originRequestId: string) {
    const owner = session.current, signal = lifecycle.current?.signal;
    if (!owner || !signal || signal.aborted) return;
    if (reading.current?.access === owner.access) await reading.current.run; // A write never overlaps a read.
    if (!live(owner, signal)) return;
    const state = current.current, next = claimRetry(state, owner.access.conversationId, originRequestId);
    if (next === state) return;
    update(next);
    if (next.pending) await post(owner, signal, next.pending, 'submit');
  }
  async function obtain(requestId: string, button: HTMLButtonElement) {
    const owner = session.current, signal = lifecycle.current?.signal;
    if (!owner || !signal || signal.aborted) return;
    if (reading.current?.access === owner.access) await reading.current.run; // A write never overlaps a read.
    if (!live(owner, signal)) return;
    const state = current.current, next = claimRecovery(state, owner.access.conversationId, requestId);
    if (next === state || !next.pending) return;
    const anchor = button.closest<HTMLElement>('.turn-focus');
    if (anchor && document.activeElement === button) {
      recoveryFocus.current = { requestId, anchor };
      anchor.focus({ preventScroll: true });
    }
    update(next);
    await post(owner, signal, next.pending, 'obtain');
  }
  // A read, never a send: the server says whether the block has lifted.
  async function verifyAgain() {
    const owner = session.current, signal = lifecycle.current?.signal;
    if (!owner || !signal || signal.aborted || !canVerify(current.current) || reading.current?.access === owner.access) return;
    verifyFocus.current = document.activeElement === verifyButton.current;
    await refresh(owner, signal);
  }
  async function enter(suggestion?: string) {
    if (gate.current !== 'landing' && !(gate.current === 'renew' && suggestion === undefined)) return;
    gate.current = 'locked'; clearCapsule();
    try { history.replaceState(null, '', marker); }
    catch { setScreen('rejected'); return; }
    const controller = new AbortController();
    lifecycle.current = controller;
    const { signal } = controller;
    setScreen('creating');
    await receiveOpening(lifecycle, controller, createEntry(signal), async creation => {
      if (creation.kind === 'limited') {
        setResume(creation.resume); setScreen('limited');
        try { history.replaceState({ entryResume: creation.resume }, '', marker); } catch { /* Keep current confirmed receipt. */ }
        return;
      }
      if (creation.kind === 'rejected') { setScreen('rejected'); return; }
      if (creation.kind === 'uncertain') {
        gate.current = 'renew'; setScreen('uncertain'); return;
      }
      const owner: Session = { access: creation.access, scope: null };
      session.current = owner;
      update(emptyComposer(suggestion)); setScreen('conversation');
      await refresh(owner, signal);
      // The chosen suggestion is sent once, only if this first check allows it at once.
      if (suggestion !== undefined && live(owner, signal)) return send();
    });
  }

  // The opening check (first catalog and conversation read) keeps the draft read-only, as before any session.
  const opening = state.authority.kind === 'checking' && !session.current?.scope && !state.rows.length && !state.pending && !state.unread;
  const problem = session.current && !opening ? inputProblem(state, state.authority.kind === 'ready' && !state.pending) : null;
  const projectProblem = selectionProblem(state);
  const sendHint = state.pending ? (waiting(state) ? 'En attente •••' : 'Résultat inconnu') :
    state.authority.kind === 'ready' ? null : {
      checking: 'Vérification en cours', limit: 'Limite atteinte', scope: 'Documents indisponibles', stale: 'Catalogue modifié', projects: 'Projet indisponible',
      processor: 'Traitement indisponible', access: 'Accès indisponible', busy: 'Conversation occupée',
      unverified: 'Envoi non vérifié', identityUnavailable: 'Identifiant indisponible',
    }[state.authority.kind];
  function resolve(attempt: NonNullable<ComposerState['rejected']>['attempt'], action: 'restore' | 'discard') {
    update(resolveRejected(current.current, attempt, action));
    field.current?.focus();
  }
  const { pending, rows, rejected, notice } = state;
  const latest = rows.findLast(row => row.status === 'completed');
  const items: Array<{ requestId: string; question: string; row?: TranscriptRow }> = rows.map(row => ({ requestId: row.requestId, question: row.question, row }));
  if (pending && !rows.some(row => row.requestId === pending.body.requestId)) items.push({ requestId: pending.body.requestId, question: capturedQuestion(pending) });
  function retryReason(turn: ReceivedTurn) {
    const blocked = retryBlock(state, turn);
    if (blocked === 'pending') return 'Une autre question attend son résultat.';
    if (blocked === 'invalid') return 'Cette question dépasse la longueur autorisée pour le réessai.';
    return blocked ? availabilityText(state.authority) : undefined;
  }
  const verifiable = !!session.current && canVerify(state);
  const footer = <footer><a href="/?diagnostic" data-control="diagnostic">Diagnostic technique local</a></footer>;
  return <main className={screen === 'conversation' ? 'conversation' : 'landing'}>
    {screen === 'landing' || screen === 'creating' ? <>
      <p className="meta">Version locale de développement</p>
      <h1>Candidate Copilot, le portfolio interactif de BC</h1>
      <p>BC a conçu ce portfolio pour explorer un travail documenté en posant une question. Pour cet essai, les documents publics racontent une mission fictive dans un musée, et non le parcours réel de BC.</p>
      <TrustNotice />
      <section className="card" aria-labelledby="entry-heading">
        <h2 id="entry-heading">Par où souhaitez-vous commencer ?</h2>
        <p>Choisissez une question pour l’envoyer à l’ouverture de la conversation.</p>
        {suggestions.map(q => <button className="suggestion" key={q} disabled={screen === 'creating'} onClick={() => void enter(q)}>{q}</button>)}
        <button className="free" disabled={screen === 'creating'} onClick={() => void enter()}>Entrée libre — ouvrir sans envoyer de question</button>
      </section>
      {screen === 'creating' && <p role="status">Ouverture de la conversation…</p>}
    </> : screen === 'conversation' ? <>
      <div className="reading-pane" ref={pane} onScroll={event => { if (event.target === event.currentTarget) following.current = atEnd(event.currentTarget); }}>
        <header className="identity"><span className="badge" aria-hidden="true">BC</span><div>
          <h1 tabIndex={-1} ref={heading}>BC — nom non renseigné</h1>
          <p>Fonction non renseignée</p><p className="meta">Lieu non renseigné</p>
        </div></header>
        <details className="guide" open={guideOpen}><summary data-control="guide">Quelques repères</summary>
          <p>Vous pouvez préciser votre contexte ou interroger directement les documents fictifs. Ne partagez pas de mots de passe, de clés API, de journaux confidentiels ni de données personnelles sensibles. Le traitement, lorsqu’il est disponible, est simulé ici, sans fournisseur externe.</p>
        </details>
        <TrustNotice />
        {session.current && <p className="meta">Identifiant de cette conversation : <span className="conversation-id">{session.current.access.conversationId}</span>.{continuity && ' Cet onglet garde votre brouillon, une question non confirmée et l’accès à la conversation pour un rechargement ; une nouvelle visite repart à neuf.'}</p>}
        {items.map(({ question, requestId, row }) => {
          const mine = pending?.body.requestId === requestId, result = row?.status === 'completed' ? row.result : undefined;
          const obtainable = mine ? state.phase === 'unknown' && !state.unread : !pending && row?.status === 'interrupted';
          const refused = notice?.kind === 'refused' && notice.requestId === requestId ? notice.reason : undefined;
          const projects = questionProjects(mine ? pending : null, row);
          return <div key={requestId} className="turn-focus" data-turn={requestId} data-control="turn" tabIndex={-1}>
            {result ? <AnswerTurn question={question} result={result} projects={projects}
              headingId={`answer-${requestId}`} viewerAllowed={viewer === requestId} onOpenViewer={() => { setLibrary(null); setViewer(requestId); }}
              reopen={kept?.view?.sources?.turn === requestId && continued.current ? kept.view.sources : undefined}
              retry={{ activate: () => void retry(requestId), blocked: retryReason({ question, result }) }} /> :
            <article className="pending-turn" aria-label="Question envoyée, résultat non confirmé">
              <p className="sent-question">{question}</p>
              <QuestionProjects projects={projects} />
              {row?.status === 'interrupted' && !mine && <span>Traitement interrompu</span>}
              {mine && waiting(state) && <span aria-hidden="true" className="waiting"><span className="assistant-badge">Assistant</span> ••• </span>}
              {obtainable && <button type="button" className="obtain" data-control="obtain" aria-label="Obtenir la réponse"
                onKeyDown={suppressRepeatedEnter} onClick={event => void obtain(requestId, event.currentTarget)}>↻</button>}
            </article>}
            {refused && <p className="meta turn-notice">{refusalText(state, requestId, refused)}</p>}
          </div>;
        })}
        <section className="receipt" aria-label="État de la conversation" tabIndex={-1}>
          <p role="status" className={waiting(state) ? 'visually-hidden' : undefined}>{statusText(state)}</p>
          {!continuity && <p className="meta">Ce navigateur ne permet pas de garder cette conversation en cas de rechargement : recharger la page obligerait à en créer une nouvelle.</p>}
          {verifiable && <button ref={verifyButton} type="button" data-control="verify" onKeyDown={suppressRepeatedEnter} onClick={() => void verifyAgain()}>Vérifier à nouveau</button>}
        </section>
        {state.authority.kind === 'access' && <a ref={returnLink} href="/">Retour à l’entrée sans créer de conversation</a>}
        {rejected && <section ref={refusalCard} className="card rejected" aria-label="Question non admise"><h2>Question non admise</h2>
          <p>{rejected.attempt.body.question}</p>
          {rejected.reason.kind === 'invalid' && <p>Le service a refusé cette question en raison de sa longueur ({countQuestionCharacters(rejected.attempt.body.question)} caractères).</p>}
          <p>{state.text !== '' ? 'Votre brouillon est conservé. Pour restaurer cette question, videz d’abord le champ.' : 'Vous pouvez restaurer cette question dans le champ vide.'}</p>
          <button type="button" data-control="restore" disabled={state.text !== ''} onClick={() => resolve(rejected.attempt, 'restore')}>Restaurer la question</button>{' '}
          <button type="button" data-control="discard" onClick={() => resolve(rejected.attempt, 'discard')}>Écarter la question non admise</button>
        </section>}
        {footer}
      </div>
      <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label htmlFor="question">{!items.length ? 'Votre première question' : 'Votre prochaine question'}</label>
        {latest && <button type="button" className="read-latest" data-control="read-latest" onClick={() => document.getElementById(`answer-${latest.requestId}`)?.focus()}>Lire le dernier résultat</button>}
        {state.selected.length > 0 && <ul ref={tokenRow} className="token-row" aria-label="Projets choisis pour la prochaine question"
          // Browsers leave a half-hidden button as it is. Keyboard only: moving the row under a pointer would miss the press.
          onFocus={event => { if (event.target.matches(':focus-visible')) event.target.closest('li')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}>
          {state.selected.map(({ resourceId, name }) => <li key={resourceId} data-unavailable={isUnavailable(state, resourceId) || undefined}><span>{isUnavailable(state, resourceId) && 'Indisponible : '}{name}</span>
            <button type="button" data-control={`remove-project:${resourceId}`} aria-label={`Retirer ${name}`} onClick={event => remove(resourceId, event.currentTarget)}><span aria-hidden="true">−</span></button></li>)}
        </ul>}
        <textarea ref={field} id="question" data-control="question" value={state.text} required readOnly={!session.current || opening}
          aria-invalid={!!state.text && !!problem} aria-describedby={['count', problem && 'input-guidance', projectProblem && 'project-guidance'].filter(Boolean).join(' ')} rows={3}
          onChange={event => update(editDraft(current.current, event.currentTarget.value))} />
        <p id="project-guidance" aria-live="polite">{projectProblem}</p>
        {problem && <p id="input-guidance">{problem}</p>}
        <div><button ref={libraryButton} type="button" className="resources" data-control="resources" disabled={!session.current} aria-haspopup="dialog" aria-expanded={library !== null}
            aria-controls={library ? libraryId : undefined} onClick={() => void openLibrary()}>+ Ressources</button>
          <span className="meta" id="count">{countQuestionCharacters(state.text)} / {max} caractères{sendHint && <small className="send-hint">{sendHint}</small>}</span>
          <button ref={sendButton} data-control="send" disabled={!canSend(state)}>{rejected ? 'Écarter l’essai précédent et envoyer' : 'Envoyer'}</button></div>
      </form>
      {library && <ProjectLibrary id={libraryId} panel={panel} catalog={state.catalog} failed={library === 'failed'} selected={state.selected}
        toggle={project => update(toggleProject(current.current, project))} reload={() => void openLibrary()} close={closeLibrary} />}
    </> : <>
      <h1 ref={heading} tabIndex={-1}>{screen === 'limited' ? 'Limite de création atteinte' : 'Accès à la conversation'}</h1>
      {screen === 'limited' ? <><p>Reprise autorisée à partir du <time dateTime={resume}>{new Date(resume).toLocaleString('fr-FR', { timeZone: 'UTC' })} UTC</time>.</p><a href="/">Retour à l’entrée sans créer de conversation</a></> : screen === 'rejected' ? <><p>La conversation n’a pas été créée. Aucune question envoyée.</p><a href="/">Retour à l’entrée</a></> : <>
        <p>{screen === 'uncertain' ? CREATION_UNCERTAINTY_NOTICE : 'Cette page ne reprend pas un accès interrompu. La création a peut-être abouti. Aucun envoi ni aucune création ne sont relancés. Une nouvelle conversation peut consommer une autre autorisation.'}</p>
        <button onClick={() => void enter()}>Créer une nouvelle conversation vide</button>
      </>}
    </>}
    {screen !== 'conversation' && footer}
  </main>;
}
