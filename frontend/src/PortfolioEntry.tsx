import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CREATION_UNCERTAINTY_NOTICE, type CreatedConversation } from '../../src/shared/conversation';
import { countQuestionCharacters, DEFAULT_ADMISSION_LIMITS, type CatalogIdentity } from '../../src/shared/conversation-admission';
import { canSend, claim, completedTurns, settleRecovery, editDraft, emptyComposer, inputProblem, resolveRejected, settle, type ComposerState, type Attempt, type ReceivedTurn, type TranscriptRow } from './composer-state';
import { abandonmentDeadline, finalObservation, finalReadDeadline, revalidateAbandonment, verificationDeadline, verificationNow, verifyAttempt, createEntry, endOpening, initialScope, readAdmission, receiveOpening, submitAttempt, type ComparisonEvidence } from './entry-transport';

import { AnswerTurn } from './AnswerTurn';

const suggestions = [
  'Comment les emplacements des objets étaient-ils vérifiés dans les réserves du musée fictif ?',
  'Quelles étapes du suivi des prêts le prototype fictif permettait-il de distinguer ?',
];
const notices = {
  checking: 'Vérification des conditions d’envoi…',
  ready: 'Conversation ouverte.',
  sending: 'Envoi de la question. En attente de confirmation du service local…',
  recorded: 'Le service local a enregistré un résultat simulé pour cette question.',
  failed: 'Le service local a enregistré un échec de traitement pour cette question.',
  unknown: 'Résultat inconnu : le service a peut-être enregistré la question. Aucun renvoi automatique.',
  stale: 'Le catalogue a changé. L’envoi dans le périmètre choisi est bloqué.',
  scope: 'Les documents publics ne sont pas disponibles dans ce périmètre. Aucun autre périmètre ne sera utilisé.',
  processor: 'Le traitement local n’est pas disponible. Aucun modèle ne prend le relais.',
  access: 'Cette conversation n’est pas accessible.',
  identityUnavailable: 'Impossible de créer l’identifiant de la question. Aucun envoi ; le brouillon est conservé.',
  unverified: 'Impossible de vérifier que cette conversation peut recevoir une nouvelle question. Le prochain envoi est bloqué.',
  busy: 'Une autre question est en cours dans cette conversation. Aucun nouvel envoi.',
  limit: 'La limite de questions de cette conversation est atteinte. Les échanges enregistrés restent consultables.',
};
function mayVerify(state: ComposerState) {
  return state.unknown && (!state.recovery || state.recovery.kind === 'unavailable' || state.recovery.kind === 'trackingEnded' || state.recovery.kind === 'postUnconfirmed' || state.recovery.kind === 'interruptedResumable');
}
function suppressRepeatedEnter(event: KeyboardEvent<HTMLButtonElement>) {
  // The same held key can reach either button after focus follows the question.
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}
function waiting(state: ComposerState) {
  return !!state.pending && (!state.unknown || state.recovery?.kind === 'posting' || state.recovery?.kind === 'active');
}
const interruption = 'La question a été enregistrée, mais son traitement a été interrompu.';
function isInterrupted(kind: NonNullable<ComposerState['recovery']>['kind'] | undefined): kind is 'interrupted' | 'interruptedResumable' {
  return kind === 'interrupted' || kind === 'interruptedResumable';
}
function availabilityText(reason: ComposerState['authority']) {
  const when = reason.kind === 'processor' && reason.resumeAt ? ` Reprise indiquée à partir du ${new Date(reason.resumeAt).toLocaleString('fr-FR', { timeZone: 'UTC' })} UTC.` : '';
  return notices[reason.kind] + when;
}
function statusText(state: ComposerState) {
  if (state.authority.kind === 'access') return state.unknown ? `${notices.access} ${notices.unknown}` : notices.access;
  if (state.recovery?.kind === 'denied') {
    const { reason } = state.recovery;
    return reason.kind === 'invalid' ? 'Le service a refusé cette question.' : reason.kind === 'conflict' ? 'Cet identifiant appartient à une autre demande.' :
      reason.kind === 'inProgress' ? 'Le service a refusé la reprise : la question était déjà en traitement.' :
      reason.kind === 'processor' ? `Le service a refusé de traiter cette tentative. ${availabilityText(reason)}` : notices[reason.kind];
  }
  const kind = state.recovery?.kind;
  if (isInterrupted(kind)) return interruption + (state.authority.kind === 'limit' ? ` ${notices.limit}` : '');
  if (state.pending && kind) return {
    verifying: 'Vérification du résultat en lecture seule…', unavailable: 'Impossible de vérifier le résultat.',
    active: 'Traitement de la question en cours. En attente du résultat…', trackingEnded: 'Fin du suivi. Dernière information : traitement en cours. Résultat non confirmé.', blocked: availabilityText(state.authority),
    absent: 'La question ne figure pas dans la conversation.', stale: 'La question ne figure pas dans la conversation et son catalogue a changé.', posting: notices.sending,
    confirming: 'Vérification de la place du résultat dans la conversation…',
    postUnconfirmed: state.recovery?.kind === 'postUnconfirmed' && state.recovery.direct ?
      'La place du résultat dans la conversation n’est pas confirmée. Aucun renvoi automatique.' :
      'Le résultat de l’envoi effectué après votre demande n’est pas confirmé. Aucun renvoi automatique.',
  }[kind];
  if (state.pending) return state.unknown ? notices.unknown : notices.sending;
  const { notice, authority: reason } = state;
  if (reason.kind === 'identityUnavailable') return notices.identityUnavailable;
  const turn = notice?.kind === 'recorded' ? state.turns.find(t => t.result.requestId === notice.requestId) : undefined;
  const recorded = state.lastRejection ? 'La question n’a pas été admise.' :
    notice?.kind === 'abandoned' ? 'Envoi abandonné. Aucune nouvelle question envoyée.' :
    turn ? notices[turn.result.status === 'failed' ? 'failed' : 'recorded'] : '';
  const restored = state.lastRejection?.restoredAtRevision === state.revision ? 'Son texte a été restauré dans le champ.' : '';
  const guidance = reason.kind !== 'ready' ? availabilityText(reason) : recorded ? '' :
    state.observed?.length || state.turns.length ? notices.ready : `${notices.ready} Aucune question envoyée.`;
  return [recorded, restored, guidance].filter(Boolean).join(' ');
}
type Screen = 'landing' | 'creating' | 'uncertain' | 'limited' | 'rejected' | 'interrupted' | 'conversation';
const marker = '#conversation-locale'; // Non-identifying reload marker, never an access credential.
const max = DEFAULT_ADMISSION_LIMITS.maxQuestionCharacters;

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

export default function PortfolioEntry() {
  const [resume, setResume] = useState(readLimit);
  const [screen, setScreen] = useState<Screen>(() => resume ? 'limited' : typeof location !== 'undefined' && location.hash === marker ? 'interrupted' : 'landing');
  const [state, render] = useState(emptyComposer);
  const current = useRef(state);
  const [viewer, setViewer] = useState<string | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const gate = useRef<'landing' | 'renew' | 'locked'>(screen === 'interrupted' ? 'renew' : 'landing');
  const session = useRef<{ access: CreatedConversation; lastHealthCatalog: CatalogIdentity; catalogs: CatalogIdentity[] } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const refusalCard = useRef<HTMLElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const returnLink = useRef<HTMLAnchorElement>(null);
  const focusBeforeDenial = useRef<Element | null>(null);
  const recoveryFocus = useRef<{ attempt: Attempt; anchor: HTMLElement } | null>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const abandonButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const previous = focusBeforeDenial.current;
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      returnLink.current?.focus({ preventScroll: true });
    }
    focusBeforeDenial.current = null;
  }, [state.authority.kind]);
  useLayoutEffect(() => {
    const focus = recoveryFocus.current;
    if (!focus) return;
    const busy = state.pending === focus.attempt && (waiting(state) || state.recovery?.kind === 'verifying' || state.recovery?.kind === 'confirming');
    if (busy) return;
    recoveryFocus.current = null;
    // Only hand off focus if the visitor is still on this question's anchor.
    if (document.activeElement !== focus.anchor) return;
    const target = mayVerify(state) ? recoveryButton.current : state.recovery?.kind === 'stale' ? abandonButton.current :
      state.notice?.kind === 'recorded' ? document.getElementById(`answer-${state.notice.requestId}`) : null;
    target?.focus({ preventScroll: true });
  }, [state]);
  const heading = useRef<HTMLHeadingElement>(null);
  // Event handlers and transport callbacks share the same synchronous owner;
  // rendering may be batched, but the next action always sees the latest edit/claim.
  function update(next: ComposerState) {
    if (next.authority.kind === 'access') {
      focusBeforeDenial.current = document.activeElement;
      lifecycle.current?.abort(); session.current = null; setViewer(null);
      next = { ...emptyComposer(), authority: next.authority, unknown: next.unknown };
    }
    current.current = next; render(next);
  }
  useEffect(() => {
    const stop = () => { endOpening(lifecycle); session.current = null; };
    const leave = () => {
      const wasOpen = lifecycle.current !== null;
      stop();
      if (wasOpen && !readLimit()) {
        gate.current = 'renew'; update(emptyComposer()); setViewer(null); setScreen('interrupted');
      }
    };
    window.addEventListener('pagehide', leave);
    return () => { stop(); window.removeEventListener('pagehide', leave); };
  }, []);
  useEffect(() => {
    if (screen !== 'landing' && screen !== 'creating') heading.current?.focus();
  }, [screen]);

  function recordVerifiedTurn(attempt: Attempt, authority: ComposerState['authority'], rows: TranscriptRow[]) {
    const { recovery: _, comparisonRows: _evidence, ...live } = current.current;
    update({ ...live, authority, observed: rows, turns: completedTurns(rows),
      notice: { kind: 'recorded', requestId: attempt.body.requestId }, unknown: false, pending: null });
  }
  async function placeReceipt(owner: NonNullable<typeof session.current>, signal: AbortSignal, attempt: Attempt, direct = false) {
    const { recovery, turns, observed } = current.current;
    if (recovery?.kind !== 'confirming') return;
    const { receipt } = recovery;
    const view = await verifyAttempt(owner.access, attempt, turns, observed ?? [], signal, receipt, owner.catalogs);
    if (signal.aborted || session.current !== owner || current.current.pending !== attempt) return;
    if (view.kind === 'access') update({ ...current.current, authority: { kind: 'access' } });
    else if (view.kind === 'verified' && !view.recovery) recordVerifiedTurn(attempt, view.authority, view.rows);
    else update({ ...current.current, recovery: { kind: 'postUnconfirmed', receipt, ...(direct ? { direct: true as const } : {}) } });
  }
  async function send() {
    const owner = session.current, signal = lifecycle.current?.signal;
    if (!owner || !signal || signal.aborted) return;
    // Only a ready composer with no pending attempt may capture under this catalog.
    const state = current.current, next = claim(state, owner.access.conversationId, owner.lastHealthCatalog);
    if (next === state) return;
    if (document.activeElement === sendButton.current) field.current?.focus({ preventScroll: true });
    update(next);
    if (!next.pending) return;
    const attempt = next.pending;
    const result = await submitAttempt(owner.access, attempt, next.turns, signal, 'direct', next.observed, owner.catalogs);
    if (signal.aborted || session.current !== owner || current.current.pending !== attempt) return;
    const settled = settle(current.current, attempt, result);
    update(settled);
    // Use the usual post-receipt GET for both placement and admission authority.
    if (settled.recovery?.kind === 'confirming') return placeReceipt(owner, signal, attempt, true);
    if (!settled.pending && settled.authority.kind === 'checking') {
      const { authority, confirmedTurns, observed, refusalEvidence } = await readAdmission(owner.access, settled.turns, signal,
        { ...(result.kind === 'rejected' ? { refused: attempt } : {}), ...(settled.observed && { observed: settled.observed }), catalogs: owner.catalogs });
      if (signal.aborted || session.current !== owner || current.current.turns !== settled.turns) return;
      if (refusalEvidence) {
        // Only automatic restoration leaves the captured edit revision intact.
        const text = current.current.revision === attempt.revision ? '' : current.current.text;
        if (refusalCard.current?.contains(document.activeElement)) field.current?.focus({ preventScroll: true });
        update({ ...current.current, text, authority, pending: attempt, unknown: true, comparisonRows: refusalEvidence, rejected: null, lastRejection: null, refusedLength: state.refusedLength });
      } else update({ ...current.current, authority, ...(observed && { observed }), turns: confirmedTurns ?? settled.turns });
    }
  }
  async function manual(attempt: Attempt, action: 'verify' | 'abandon') {
    const owner = session.current, signal = lifecycle.current?.signal, before = current.current;
    if (!owner || !signal || signal.aborted || before.pending !== attempt || !before.unknown) return;
    const currentOwner = () => !signal.aborted && session.current === owner && current.current.pending === attempt;
    const abandon = action === 'abandon';
    if (abandon ? before.recovery?.kind !== 'stale' : !mayVerify(before)) return;
    const deadline = abandon ? abandonmentDeadline() : verificationDeadline();
    const button = abandon ? abandonButton.current : recoveryButton.current;
    const anchor = button?.closest<HTMLElement>('.turn-focus');
    if (anchor && document.activeElement === button) {
      recoveryFocus.current = { attempt, anchor };
      anchor.focus({ preventScroll: true });
    }
    const afterPost = before.recovery?.kind === 'postUnconfirmed' ? before.recovery : undefined;
    update({ ...before, recovery: { kind: 'verifying' } });
    const install = (view: Awaited<ReturnType<typeof verifyAttempt>>, phase: 'gesture' | 'final' | 'abandon',
      uncertain: ComposerState['recovery'] = { kind: 'unavailable' }) => {
      if (view.kind === 'verified') {
        const { authority, rows, recovery } = view;
        if (!recovery) return recordVerifiedTurn(attempt, authority, rows);
        const { recovery: _, comparisonRows: _evidence, ...live } = current.current;
        const abandoned = phase === 'abandon' && recovery.kind === 'absent';
        // Only the timed final read may release an idle interruption without a
        // recovery POST. Consent can release an absent original, never an admitted one.
        const release = abandoned || (phase === 'final' && recovery.kind === 'interrupted' && authority.kind === 'ready');
        // BC decision (2026-11-24): a confirmed interruption that would otherwise
        // leave the question with no way forward keeps ↻ as a new, separate
        // gesture: after consent, or after the final read at the cap. Neither
        // read authorizes a POST; only a later ↻ activation can recover.
        const resumable = recovery.kind === 'interrupted' && (phase === 'abandon' || (phase === 'final' && authority.kind === 'limit'));
        const installedRecovery: ComposerState['recovery'] | null = resumable ? { kind: 'interruptedResumable' } :
          (phase === 'final' || phase === 'abandon') && recovery?.kind === 'active' ? { kind: 'trackingEnded' } : recovery;
        if (abandoned && anchor && document.activeElement === anchor) field.current?.focus({ preventScroll: true });
        update({ ...live, authority, observed: rows, turns: completedTurns(rows),
          ...(abandoned && { notice: { kind: 'abandoned' } }),
          ...(!abandoned && installedRecovery && { recovery: installedRecovery }),
          ...(release && { unknown: false, pending: null }) });
      } else if (view.kind === 'access') update({ ...current.current, authority: { kind: 'access' } });
      else update({ ...current.current, ...(view.comparisonRows && { comparisonRows: view.comparisonRows }), recovery: uncertain });
    };
    const prefix = before.comparisonRows ?? before.observed ?? [];
    if (abandon) {
      const view = await revalidateAbandonment(owner.access, attempt, before.turns, prefix, signal, owner.catalogs, deadline);
      if (currentOwner()) install(verificationNow() < deadline ? view : { kind: 'unavailable' }, 'abandon');
      return; // Consent never enters either the write or the detached observation path.
    }
    // Keep timely attestations for this owner even when the gesture expires.
    // Only a usable verified view may promote one to the next Send's catalog.
    let comparisonRows: TranscriptRow[] | undefined;
    const rememberComparison = (evidence: ComparisonEvidence) => {
      if (!currentOwner()) return;
      if ('rows' in evidence) comparisonRows = evidence.rows;
      else if (!owner.catalogs.some(c => c.catalogHash === evidence.catalog.catalogHash)) owner.catalogs.push(evidence.catalog);
    };
    const expired = () => ({ kind: 'unavailable' as const, ...(comparisonRows && { comparisonRows }) });
    const view = await verifyAttempt(owner.access, attempt, before.turns, prefix, signal,
      afterPost?.receipt, owner.catalogs, deadline, rememberComparison);
    if (!currentOwner()) return;
    const observedAt = verificationNow();
    if (observedAt >= deadline) {
      install(expired(), 'gesture', afterPost);
      return;
    }
    if (view.kind === 'verified' && view.catalog) owner.lastHealthCatalog = view.catalog;
    install(view, 'gesture', afterPost);
    if (view.kind !== 'verified') return;
    if (view.recovery?.kind === 'active') {
      // The original bounded receiver has already settled unknown; it no longer owns a callback.
      const owns = () => currentOwner() && current.current.recovery?.kind === 'active';
      const cutoff = finalReadDeadline(deadline, observedAt);
      const final = await finalObservation(signal, owns, bounded =>
        verifyAttempt(owner.access, attempt, current.current.turns, view.rows, bounded, undefined, owner.catalogs, cutoff, rememberComparison), observedAt, cutoff);
      if (owns()) install(verificationNow() < cutoff ? final : expired(), 'final');
      return; // A final read never authorizes a POST, even on known interruption.
    }
    // Only the immediate phase can write. Confirmed stale absence is not 'absent';
    // an admitted interruption is recoverable with its unchanged envelope.
    if (!currentOwner() || (view.recovery?.kind !== 'interrupted' && view.recovery?.kind !== 'absent')) return;
    update({ ...current.current, recovery: { kind: 'posting' } });
    const outcome = await submitAttempt(owner.access, attempt, current.current.turns, signal,
      view.recovery.kind === 'interrupted' ? 'recover' : 'submit', view.rows, owner.catalogs);
    if (!currentOwner()) return;
    const settled = settleRecovery(current.current, attempt, outcome);
    update(settled);
    await placeReceipt(owner, signal, attempt);
  }
  async function enter(suggestion?: string) {
    if (gate.current !== 'landing' && !(gate.current === 'renew' && suggestion === undefined)) return;
    gate.current = 'locked';
    try { history.replaceState(null, '', marker); }
    catch { setScreen('rejected'); return; }
    const controller = new AbortController();
    lifecycle.current = controller;
    const { signal } = controller;
    setScreen('creating');
    await receiveOpening(lifecycle, controller, createEntry(signal), creation => {
      if (creation.kind === 'limited') {
        setResume(creation.resume); setScreen('limited');
        try { history.replaceState({ entryResume: creation.resume }, '', marker); } catch { /* Keep current confirmed receipt. */ }
        return;
      }
      if (creation.kind === 'rejected') { setScreen('rejected'); return; }
      if (creation.kind === 'uncertain') {
        gate.current = 'renew'; setScreen('uncertain'); return;
      }
      update(emptyComposer(suggestion)); setScreen('conversation');
      return receiveOpening(lifecycle, controller, initialScope(creation.access, signal), scope => {
        if ('kind' in scope) { update({ ...current.current, authority: scope }); return; }
        session.current = { access: creation.access, lastHealthCatalog: scope, catalogs: [scope] };
        update({ ...current.current, authority: { kind: 'ready' } });
        if (suggestion !== undefined) return send();
      });
    });
  }

  const problem = session.current ? inputProblem(state, state.authority.kind === 'ready' && !state.pending) : null;
  const sendHint = state.pending ? (waiting(state) ? 'En attente •••' : state.recovery?.kind === 'interruptedResumable' ? 'Traitement interrompu' :
    mayVerify(state) ? 'Résultat inconnu' : 'Envoi bloqué') :
    state.authority.kind === 'ready' ? null : {
      checking: 'Vérification en cours', limit: 'Limite atteinte', scope: 'Documents indisponibles', stale: 'Catalogue modifié',
      processor: 'Traitement indisponible', access: 'Accès indisponible', busy: 'Conversation occupée',
      unverified: 'Envoi non vérifié', identityUnavailable: 'Identifiant indisponible',
    }[state.authority.kind];
  function resolve(attempt: NonNullable<ComposerState['rejected']>['attempt'], action: 'restore' | 'discard') {
    update(resolveRejected(current.current, attempt, action));
    field.current?.focus();
  }
  const latest = state.turns.at(-1);
  const rejected = state.rejected;
  const pending = state.pending, observed = state.observed ?? [];
  const ids = new Set(observed.map(row => row.requestId));
  const transcript: { requestId: string; question: string; result?: ReceivedTurn['result']; status?: string }[] = [
    ...observed, ...state.turns.filter(t => !ids.has(t.result.requestId)).map(t => ({ ...t, requestId: t.result.requestId })),
  ];
  if (pending && !ids.has(pending.body.requestId)) transcript.push(pending.body);
  const footer = <footer><a href="/?diagnostic">Diagnostic technique local</a></footer>;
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
      <div className="reading-pane">
        <header className="identity"><span className="badge" aria-hidden="true">BC</span><div>
          <h1 tabIndex={-1} ref={heading}>BC — nom non renseigné</h1>
          <p>Fonction non renseignée</p><p className="meta">Lieu non renseigné</p>
        </div></header>
        <details className="guide" open><summary>Quelques repères</summary>
          <p>Vous pouvez préciser votre contexte ou interroger directement les documents fictifs. Ne partagez pas de mots de passe, de clés API, de journaux confidentiels ni de données personnelles sensibles. Le traitement, lorsqu’il est disponible, est simulé ici, sans fournisseur externe.</p>
        </details>
        <TrustNotice />
        {transcript.map(({ question, requestId, result, status }) => <div key={requestId} className="turn-focus" tabIndex={-1}>
          {result ? <AnswerTurn question={question} result={result}
            headingId={`answer-${requestId}`} viewerAllowed={viewer === requestId} onOpenViewer={() => setViewer(requestId)} /> :
          <article className="pending-turn" aria-label="Question envoyée, résultat non confirmé">
            <p className="sent-question">{question}</p>
            {status === 'interrupted' && (pending?.body.requestId !== requestId || isInterrupted(state.recovery?.kind) || state.recovery?.kind === 'blocked') && <span>Traitement interrompu</span>}
            {pending?.body.requestId === requestId && <>
              {waiting(state) && <span aria-hidden="true" className="waiting"><span className="assistant-badge">Assistant</span> ••• </span>}
              {mayVerify(state) && <button ref={recoveryButton} type="button" aria-label="Obtenir la réponse"
                onKeyDown={suppressRepeatedEnter} onClick={() => void manual(pending, 'verify')}>↻</button>}
              {state.recovery?.kind === 'stale' && <button ref={abandonButton} type="button"
                onKeyDown={suppressRepeatedEnter} onClick={() => void manual(pending, 'abandon')}>Confirmer l’abandon de cet envoi sans envoyer de question</button>}
            </>}
          </article>}
        </div>)}
        <section className="receipt" aria-label="État de la conversation"><p role="status" className={waiting(state) ? 'visually-hidden' : undefined}>{statusText(state)}</p></section>
        {state.authority.kind === 'access' && <a ref={returnLink} href="/">Retour à l’entrée sans créer de conversation</a>}
        {rejected && <section ref={refusalCard} className="card rejected" aria-label="Question non admise"><h2>Question non admise</h2>
          <p>{rejected.attempt.body.question}</p>
          {rejected.reason.kind === 'invalid' && <p>Le service a refusé cette question en raison de sa longueur ({countQuestionCharacters(rejected.attempt.body.question)} caractères).</p>}
          <p>{state.text !== '' ? 'Votre brouillon est conservé. Pour restaurer cette question, videz d’abord le champ.' : 'Vous pouvez restaurer cette question dans le champ vide.'}</p>
          <button type="button" disabled={state.text !== ''} onClick={() => resolve(rejected.attempt, 'restore')}>Restaurer la question</button>{' '}
          <button type="button" onClick={() => resolve(rejected.attempt, 'discard')}>Écarter la question non admise</button>
        </section>}
        {footer}
      </div>
      <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label htmlFor="question">{!transcript.length ? 'Votre première question' : 'Votre prochaine question'}</label>
        {latest && <button type="button" className="read-latest" onClick={() => document.getElementById(`answer-${latest.result.requestId}`)?.focus()}>Lire le dernier résultat</button>}
        <textarea ref={field} id="question" value={state.text} required readOnly={!session.current}
          aria-invalid={!!state.text && !!problem} aria-describedby={problem ? "count input-guidance" : "count"} rows={3}
          onChange={event => update(editDraft(current.current, event.currentTarget.value))} />
        {problem && <p id="input-guidance">{problem}</p>}
        <div><span className="meta" id="count">{countQuestionCharacters(state.text)} / {max} caractères{sendHint && <small className="send-hint">{sendHint}</small>}</span>
          <button ref={sendButton} disabled={!canSend(state)}>{rejected ? 'Écarter l’essai précédent et envoyer' : 'Envoyer'}</button></div>
      </form>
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
