type MayBeUndefined<V> = unknown extends V ? false : undefined extends V ? true : false;

type Defined<T> = { [K in keyof T as MayBeUndefined<T[K]> extends true ? never : K]: T[K] } & {
  [K in keyof T as MayBeUndefined<T[K]> extends true ? K : never]?: Exclude<T[K], undefined>;
};

/** The fields that have a value. A database row leaves the others out. */
export function defined<T extends object>(fields: T): Defined<T> {
  // Object.fromEntries forgets which field has which type.
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Defined<T>;
}
