import { METHODS, SUBSCRIPTIONS, type Api } from '../../src/app/api';

type DeepPartial<T> = { [K in keyof T]?: T[K] extends (...a: never[]) => unknown ? T[K] : DeepPartial<T[K]> };

/** An Api whose methods all reject with `not faked: <name>` unless overridden, so a forgotten call fails loudly. */
export function fakeApi(overrides: DeepPartial<Api> = {}): Api {
  const api: Record<string, Record<string, unknown>> = {};
  for (const path of METHODS) {
    const [group, method] = path.split('.');
    api[group] ??= {};
    api[group][method] =
      path in SUBSCRIPTIONS ? () => () => {} : () => Promise.reject(new Error(`not faked: ${path}`));
  }
  for (const [group, methods] of Object.entries(overrides)) Object.assign(api[group], methods);
  return api as unknown as Api;
}
