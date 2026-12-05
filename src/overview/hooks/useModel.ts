/**
 * A source's model at the shape its reader takes. `useSource()` answers each
 * model untyped, so a reader names the shape it reads, and a model of another
 * shape reads as none, with that shape's refusal as its error.
 */

import { useMemo } from '@wordpress/element';
import { useSource } from '@newspack-nodes/shared/sources';

/** A model's shape: its guard, and the error a model failing it reads as. */
export interface ModelShape< M > {
	fits: ( model: unknown ) => model is M;
	refusal: () => string;
}

/** Each shape's verdict on each model, judged once however many read it. */
const VERDICTS = new WeakMap<
	ModelShape< unknown >,
	WeakMap< object, boolean >
>();

/**
 * Whether a model fits a shape, from the verdict already reached on it. A
 * model that is not an object cannot key a verdict, and is judged afresh.
 *
 * @param shape The shape.
 * @param model The model.
 * @return Whether it fits.
 */
const fitsShape = < M >(
	shape: ModelShape< M >,
	model: unknown
): model is M => {
	if ( null === model || 'object' !== typeof model ) {
		return shape.fits( model );
	}
	let verdicts = VERDICTS.get( shape );
	if ( ! verdicts ) {
		verdicts = new WeakMap();
		VERDICTS.set( shape, verdicts );
	}
	const held = verdicts.get( model );
	if ( undefined !== held ) {
		return held;
	}
	const verdict = shape.fits( model );
	verdicts.set( model, verdict );
	return verdict;
};

/**
 * Read a source at its shape.
 *
 * @param name   The source.
 * @param params Its params.
 * @param shape  The shape its model takes.
 * @return The model, null until it answers or where it fails the shape, and
 *         the read's status.
 */
export function useModel< M >(
	name: string,
	params: object,
	shape: ModelShape< M >
): { model: M | null; loading: boolean; error: string | null } {
	const { model, loading, error } = useSource( name, params );
	return useMemo( () => {
		if ( null === model || undefined === model ) {
			return { model: null, loading, error };
		}
		return fitsShape( shape, model )
			? { model, loading, error }
			: { model: null, loading, error: shape.refusal() };
	}, [ model, loading, error, shape ] );
}
