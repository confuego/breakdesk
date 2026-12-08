/**
 * The outcome of something that can fail in an expected way, returned instead of thrown, so the caller has to
 * look at it: `if (!result.ok) { ...result.error... }`. TypeScript only allows `result.value` once `ok` is true.
 */
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
