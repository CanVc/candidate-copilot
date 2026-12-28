import { useLayoutEffect, useRef } from 'react';
import { Surface } from './Surface';
import type { ChosenProject, ProjectCatalog } from './composer-state';

// The projects of the current public catalog. One press changes one project at
// once; the surface stays open, and neither the draft nor any question changes.
export function ProjectLibrary({ id, panel, catalog, failed, selected, toggle, reload, close }: {
  id: string; panel: boolean; catalog: ProjectCatalog | null; failed: boolean; selected: readonly ChosenProject[];
  toggle: (project: ChosenProject) => void; reload: () => void; close: (dialog: HTMLDialogElement) => void;
}) {
  const content = useRef<HTMLDivElement>(null), reloading = useRef(false);
  useLayoutEffect(() => {
    // « Charger à nouveau » left with the failure: focus moves to the list.
    if (!catalog || !reloading.current) return;
    reloading.current = false;
    if (document.activeElement === document.body) content.current?.closest<HTMLElement>('[role="region"]')?.focus({ preventScroll: true });
  }, [catalog]);
  return <Surface id={id} panel={panel} close={close} heading="Ressources" name="projects" listLabel="Projets proposés">
    <div ref={content}>
      <p>{catalog && !catalog.projects.length ? 'Aucun projet n’est proposé pour le moment. Vos questions portent sur tous les documents publics.' :
        'Choisissez un ou plusieurs projets : vos prochaines questions porteront uniquement sur leurs documents. Sans projet choisi, elles portent sur tous les documents publics.'}</p>
      <p className="meta" aria-live="polite">{catalog ? '' : failed ? 'La liste des projets n’a pas pu être chargée.' : 'Chargement des projets…'}</p>
      {!catalog && failed && <button type="button" data-control="reload-projects" onClick={() => { reloading.current = true; reload(); }}>Charger à nouveau</button>}
      {catalog && catalog.projects.length > 0 && <ul className="project-list">{catalog.projects.map(({ resourceId, name, description }) => {
        const chosen = selected.some(project => project.resourceId === resourceId);
        return <li key={resourceId}><div><h3>{name}</h3><p>{description}</p></div>
          <button type="button" className="project-toggle" data-control={`project:${resourceId}`} aria-pressed={chosen} aria-label={`Choisir ${name}`}
            onClick={() => toggle({ resourceId, name })}><span aria-hidden="true">{chosen ? '✓' : '+'}</span></button></li>;
      })}</ul>}
    </div>
  </Surface>;
}
