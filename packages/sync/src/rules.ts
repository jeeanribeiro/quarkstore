// Shared by the client and both servers, so all of them agree on who reads a row.
export type Grants = Record<string, readonly (string | number)[]>
// The fields that decide who reads the rows of each table, and the values one user may read. The
// identity changes with any of them.
export type Access = { id?: string; rules: Record<string, readonly string[]>; grants: Grants }

// JavaScript reads several large numbers as the same one, and only one of them was granted.
const exact = (value: unknown) =>
  typeof value !== 'number' || Math.abs(value) <= Number.MAX_SAFE_INTEGER

// A field that holds a list shares the row with everyone who has one of its values.
export const visible = (value: any, fields?: readonly string[], grants: Grants = {}): boolean =>
  !fields ||
  (!!value &&
    fields.some((f) => [value[f]].flat().some((v) => !!grants[f] && exact(v) && grants[f].includes(v))))
