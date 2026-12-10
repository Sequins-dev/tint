import { sortIndexed, type IndexedAccess } from "../indexed-sort.ts";
import {
  type SparseList,
  lengthList,
  hasList,
  readList,
  writeList,
  deleteList,
} from "../sparse-list.ts";
export function sortList<T>(
  list: SparseList<T | undefined>,
  compare: (a: T, b: T) => number,
): SparseList<T | undefined> {
  const access: IndexedAccess<T> = {
    length: () => lengthList<T | undefined>(list),
    has: (i) => hasList<T | undefined>(list, i),
    read: (i) => readList<T | undefined>(list, i),
    write: (i, v) => {
      writeList<T | undefined>(list, i, v);
    },
    remove: (i) => {
      deleteList<T | undefined>(list, i);
    },
  };
  sortIndexed<T>(access, compare);
  return list;
}
/** Default ECMAScript Array.prototype.sort() order for string lists.
 * Generic so specialization only instantiates `sortList<string>` on demand. */
export function sortStringListDefault<_>(
  list: SparseList<string | undefined>,
): SparseList<string | undefined> {
  return sortList<string>(list, (a: string, b: string): number =>
    a < b ? -1 : a > b ? 1 : 0,
  );
}
/** Default ECMAScript Array.prototype.sort() order for boolean lists ("false" < "true").
 * Generic so specialization only instantiates `sortList<boolean>` on demand. */
export function sortBooleanListDefault<_>(
  list: SparseList<boolean | undefined>,
): SparseList<boolean | undefined> {
  return sortList<boolean>(list, (a: boolean, b: boolean): number =>
    a === b ? 0 : a ? 1 : -1,
  );
}
