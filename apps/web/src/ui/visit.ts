/** A full page load: nothing a previous session put in memory survives a change of who is signed in. */
export function visit(path: `/${string}`): void {
  window.location.assign(path);
}
