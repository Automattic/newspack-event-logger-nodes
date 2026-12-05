/**
 * A source's model read at its shape: a model that fits passes through, one
 * that does not is dropped and the shape's refusal becomes the error, and
 * each shape judges one model once however many readers share it.
 */

const mockSource = { model: null, loading: false, error: null };

jest.mock( '@newspack-nodes/shared/sources', () => ( {
	useSource: () => mockSource,
} ) );

import { renderHook } from '../../../test-helpers/renderHook';
import { useModel } from '../useModel';

/**
 * A shape taking a model whose `kea` is 7968, counting each judgement.
 *
 * @return {Object} The shape.
 */
const countingShape = () => ( {
	fits: jest.fn( ( model ) => 7968 === model.kea ),
	refusal: () => 'kea-7968 answered in a shape this page does not read.',
} );

test( 'passes a model that fits, and refuses one that does not', () => {
	const shape = countingShape();
	mockSource.model = { kea: 7968 };
	expect(
		renderHook( () => useModel( 'kea/7968', {}, shape ) ).result.current
			.model
	).toBe( mockSource.model );

	mockSource.model = { kea: 7969 };
	const { result } = renderHook( () => useModel( 'kea/7968', {}, shape ) );
	expect( result.current.model ).toBeNull();
	expect( result.current.error ).toBe(
		'kea-7968 answered in a shape this page does not read.'
	);
} );

test( 'judges one model once for every reader of it', () => {
	const shape = countingShape();
	mockSource.model = { kea: 7968 };
	renderHook( () => useModel( 'kea/7968', {}, shape ) );
	renderHook( () => useModel( 'kea/7968', { server: 'weka-7968' }, shape ) );
	expect( shape.fits ).toHaveBeenCalledTimes( 1 );
} );
