/**
 * Argument types of `store.createSelector` (cloudlands-fe#5685: a reason string
 * passed where a selector expected a boolean compiled cleanly). `lint:test-types`
 * compiles this file, and an `@ts-expect-error` that stops failing is error TS2578.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';

import { store } from './configured-store';
import type { AppSelector, StoreState } from './types';

type ArgsOf<S> = S extends { select: (state: never, ...args: infer ARGS) => unknown }
  ? ARGS
  : never;

const state = {} as StoreState;
const LARGE = { size: 3 };

/** Holds a call that must not compile; it is never run. */
function rejected(call: () => unknown): void {
  void call;
}

describe('store.createSelector argument types', () => {
  it('types a parameter with a default by that default', () => {
    const selectLabel = store.createSelector((_state, id?: string, flag = false) =>
      flag ? id : 'off',
    );

    expectTypeOf<ArgsOf<typeof selectLabel>>().toEqualTypeOf<[id?: string, flag?: boolean]>();
    // @ts-expect-error a string is not the boolean the default declares
    rejected(() => selectLabel.select(state, 'x', 'not-a-boolean'));
    // @ts-expect-error the readable form takes the same arguments
    rejected(() => selectLabel('x', 'not-a-boolean'));
    // @ts-expect-error an annotation that disagrees with the default does not hide it
    const mistyped: AppSelector<string | undefined, [id?: string, flag?: string]> = selectLabel;
    void mistyped;

    expect(selectLabel.select(state, 'x')).toBe('off');
    expect(selectLabel.select(state, 'x', true)).toBe('x');
  });

  it('keeps a default wider than its literal when the parameter is annotated', () => {
    const selectMode = store.createSelector(
      (_state, mode: 'compact' | 'full' = 'compact', limit = 10) => `${mode}:${limit}`,
    );

    expectTypeOf<ArgsOf<typeof selectMode>>().toEqualTypeOf<
      [mode?: 'compact' | 'full', limit?: number]
    >();
    expect(selectMode.select(state)).toBe('compact:10');
    expect(selectMode.select(state, 'full', 2)).toBe('full:2');
  });

  it('rejects every argument for a parameter with no annotation and no default', () => {
    const selectEcho = store.createSelector((_state, id) => id);

    expectTypeOf<ArgsOf<typeof selectEcho>>().toEqualTypeOf<[id: never]>();
    // @ts-expect-error the parameter needs a type before a caller can pass a value
    rejected(() => selectEcho.select(state, 'x'));
  });

  it('needs an annotation on a destructured parameter, also with a default', () => {
    // @ts-expect-error a destructured parameter does not take its default's type
    rejected(() => store.createSelector((_state, { size } = { size: 1 }) => size));
    const selectSize = store.createSelector(
      (_state, { size }: { size: number } = { size: 1 }) => size,
    );

    expectTypeOf<ArgsOf<typeof selectSize>>().toEqualTypeOf<[options?: { size: number }]>();
    expect(selectSize.select(state)).toBe(1);
    expect(selectSize.select(state, LARGE)).toBe(3);
  });

  it('keeps annotated, optional and rest parameters as written', () => {
    const selectNone = store.createSelector((current) => current);
    const selectOne = store.createSelector((_state, id: string) => id.length);
    const selectRest = store.createSelector(
      (_state, first: number, ...rest: string[]) => first + rest.length,
    );

    expectTypeOf<ArgsOf<typeof selectNone>>().toEqualTypeOf<[]>();
    expectTypeOf<ArgsOf<typeof selectOne>>().toEqualTypeOf<[id: string]>();
    expectTypeOf<ArgsOf<typeof selectRest>>().toEqualTypeOf<[first: number, ...rest: string[]]>();
    // @ts-expect-error a required argument stays required
    rejected(() => selectOne.select(state));
    expect(selectNone.select(state)).toBe(state);
    expect(selectRest.select(state, 1, 'a', 'b')).toBe(3);
  });

  it('takes the arguments from explicit type arguments', () => {
    const selectLabel = store.createSelector<[id: string, flag?: boolean], string>(
      (_state, id, flag = false) => (flag ? id : 'off'),
    );

    expectTypeOf<ArgsOf<typeof selectLabel>>().toEqualTypeOf<[id: string, flag?: boolean]>();
    // @ts-expect-error the declared argument is a boolean
    rejected(() => selectLabel.select(state, 'x', 'not-a-boolean'));
    expect(selectLabel.select(state, 'x')).toBe('off');
  });

  it('types the result from an AppSelector annotation', () => {
    const selectKind: AppSelector<{ kind: 'a' | 'b' }, [flip?: boolean]> = store.createSelector(
      (_state, flip = false) => ({ kind: flip ? 'b' : 'a' }),
    );

    expect(selectKind.select(state, true)).toEqual({ kind: 'b' });
  });
});
