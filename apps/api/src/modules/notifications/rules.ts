import type { Permission } from '@alphakolect/contracts';

// The closed table of what an event becomes (P12 plan §4.2, §19): for each event name and version, the notices and the
// permission whose holders get each. The database picks the people, inside the event's own business; this names none.
// No producer on main writes an event yet, so the table is empty: each producing slice adds its rows with its event type.

export type Rule = Readonly<{
  /** Stable within the event: a person gets one notice per event and rule. */
  id: string;
  permission: Permission;
  title: (payload: Record<string, unknown>) => string;
  body: (payload: Record<string, unknown>) => string;
  /** The branch the event is about, when it is about one: members limited to another branch are not told. */
  branchId?: (payload: Record<string, unknown>) => string | undefined;
}>;

/** Keyed `<event name>.v<version>`. */
export type Rules = Readonly<Record<string, readonly Rule[]>>;

export const RULES: Rules = {};
