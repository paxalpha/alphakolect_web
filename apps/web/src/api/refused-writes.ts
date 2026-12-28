// A change the server refused as not allowed. Said here once, so that the page can go on saying it when the form that
// asked is gone because the permission went with it.

export type Refusal = {
  /** An earlier attempt at the same thing ended without an answer, so nothing can be said about whether it was made. */
  unsure: boolean;
};

type Listener = (refusal: Refusal) => void;

const listeners = new Set<Listener>();

export function onRefusedWrite(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function refusedWrite(refusal: Refusal): void {
  for (const listener of listeners) listener(refusal);
}
