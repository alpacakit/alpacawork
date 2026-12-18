/**
 * The global check a project check follows, when that is a different check from the row's own number. A global check
 * carries a global reference to itself; that one does not follow another.
 */
export function followingGlobal(project: string | null, id: string, global?: { check: string }): string | undefined {
  return project !== null && global && global.check !== id ? global.check : undefined;
}
