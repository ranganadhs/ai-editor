import { useEffect, useState } from 'react';
import type { ProjectCard } from '../../api';
import { useApi } from '../apiContext';

/** The project's card (name, length, status) for screen headers; null until it loads or if it is gone. */
export function useProject(root: string): ProjectCard | null {
  const api = useApi();
  const [card, setCard] = useState<ProjectCard | null>(null);
  useEffect(() => {
    let alive = true;
    void api.projects.list().then((l) => alive && setCard(l.find((c) => c.root === root) ?? null), () => {});
    return () => {
      alive = false;
    };
  }, [api, root]);
  return card;
}
