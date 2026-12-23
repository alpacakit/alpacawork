import { Problem, PROBLEM_CODE } from '@alpacawork/core';

type Node = { kind: string; lifecycle: string; parent: string | null };

export function analysisProject(project: string | undefined, ownProject: string | null) {
  if (ownProject !== null && project !== undefined && project !== ownProject)
    throw new Problem(PROBLEM_CODE.forbidden, 'A Run reads only its own project');
  return ownProject ?? project ?? null;
}

export function matchingProject(nodeOf: (id: string) => Node | undefined, project: string | null, ownProject: string | null) {
  const selected = project ? nodeOf(project) : undefined;
  if (project && (selected?.kind !== 'project' || selected.lifecycle === 'deleted'))
    throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', undefined, { reason: { kind: 'project_does_not_exist' } });
  return (id: string) => {
    if (ownProject !== null) return id === ownProject;
    for (let node = nodeOf(id); node?.kind === 'project'; node = nodeOf(node.parent ?? '')) {
      if (node.lifecycle === 'deleted') return false;
      if (id === project) return true;
      id = node.parent ?? '';
    }
    return project === null;
  };
}
