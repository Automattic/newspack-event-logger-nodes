/**
 * Page state at the kind its declaration in `sources.ts` gives it.
 * `usePageState()` answers each key untyped, so a reader names the kind it
 * reads, and a value of another kind throws, in the read or in an update.
 */

import { useCallback } from '@wordpress/element';
import { usePageState } from '@newspack-nodes/shared/composition/page/pageState';
import type { PageSlot } from '../sources';

/** The kinds the page's declarations hold. */
type Held = string | number | boolean | string[];

/**
 * @param value A page-state value.
 * @return Whether it is text.
 */
export const isText = ( value: unknown ): value is string =>
	'string' === typeof value;

/**
 * @param value A page-state value.
 * @return Whether it is a number.
 */
export const isCount = ( value: unknown ): value is number =>
	'number' === typeof value;

/**
 * @param value A page-state value.
 * @return Whether it is a switch.
 */
export const isFlag = ( value: unknown ): value is boolean =>
	'boolean' === typeof value;

/**
 * A key's value at its kind.
 *
 * @param key   The key.
 * @param fits  Its kind's guard.
 * @param value Its value.
 * @return The value.
 */
const heldAt = < T extends Held >(
	key: string,
	fits: ( value: unknown ) => value is T,
	value: unknown
): T => {
	if ( ! fits( value ) ) {
		throw new Error(
			`usePageSlot: page state '${ key }' holds another kind`
		);
	}
	return value;
};

/**
 * @param next A setter's argument.
 * @return Whether it is an update of the value held.
 */
const isUpdate = < T extends Held >(
	next: T | ( ( held: T ) => T )
): next is ( held: T ) => T => 'function' === typeof next;

/**
 * Read a page-state key at its kind, with a setter that takes a value of
 * that kind or an update of the value held.
 *
 * @param key     The key.
 * @param fits    Its kind's guard.
 * @param options `writes`, as `usePageState()` takes it.
 * @return The value and its setter.
 */
export function usePageSlot< T extends Held >(
	key: string,
	fits: ( value: unknown ) => value is T,
	options: { writes?: boolean } = {}
): PageSlot< T > {
	const [ value, set ] = usePageState( key, options );
	const write = useCallback(
		( next: T | ( ( held: T ) => T ) ) =>
			set(
				isUpdate( next )
					? ( held: unknown ) => next( heldAt( key, fits, held ) )
					: next
			),
		[ key, fits, set ]
	);
	return [ heldAt( key, fits, value ), write ];
}
