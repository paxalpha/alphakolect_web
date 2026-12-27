/** How a member is shown: the name someone gave them, or their email while there is none. */
export const personName = (person: { displayName?: string | null; email: string }) =>
  person.displayName || person.email;
