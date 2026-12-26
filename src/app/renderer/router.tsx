import type { JobKind, ProjectCard } from '../api';

export type Route =
  | { name: 'home' }
  | { name: 'record' }
  | { name: 'job'; root: string; kind?: JobKind }
  | { name: 'review'; root: string; tab: 'heard' | 'script' }
  | { name: 'export'; root: string }
  | { name: 'models'; firstRun?: boolean };

/** Where opening a project leads, decided only from what is on disk plus whether a job is running right now. */
export function routeForProject(card: ProjectCard): Route {
  if (card.job) return { name: 'job', root: card.root, kind: card.job.kind };
  switch (card.status) {
    case 'transcript-review':
      return { name: 'review', root: card.root, tab: 'heard' };
    case 'script-review':
      return { name: 'review', root: card.root, tab: 'script' };
    case 'ready':
    case 'approved': // approved but no clip yet: the export screen offers "Make the clip"
      return { name: 'export', root: card.root };
    default:
      return { name: 'home' };
  }
}

/** Which of Record / Process / Review / Export a screen belongs to. */
export function stepFor(route: Route): 1 | 2 | 3 | 4 {
  switch (route.name) {
    case 'job':
      return route.kind === 'make' || route.kind === 'rerender' ? 4 : 2;
    case 'review':
      return 3;
    case 'export':
      return 4;
    default:
      return 1;
  }
}
