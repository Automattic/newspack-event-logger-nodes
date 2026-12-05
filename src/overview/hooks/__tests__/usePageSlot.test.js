/**
 * Page state read at its kind: a value of the kind passes through with a
 * setter of that kind, and a value or an update of another kind throws.
 */

const mockState = {};
const mockSet = jest.fn();

jest.mock( '@newspack-nodes/shared/composition/page/pageState', () => ( {
	usePageState: ( key ) => [ mockState[ key ], mockSet ],
} ) );

import { renderHook } from '../../../test-helpers/renderHook';
import { isText, usePageSlot } from '../usePageSlot';

beforeEach( () => {
	mockSet.mockClear();
} );

test( 'passes a value of its kind, and an update of it through the setter', () => {
	mockState.server = 'kea-7947.example';
	const { result } = renderHook( () => usePageSlot( 'server', isText ) );
	expect( result.current[ 0 ] ).toBe( 'kea-7947.example' );
	result.current[ 1 ]( ( held ) => `${ held }:8080` );
	const update = mockSet.mock.calls[ 0 ][ 0 ];
	expect( update( 'kea-7948.example' ) ).toBe( 'kea-7948.example:8080' );
} );

test( 'throws on a value of another kind', () => {
	mockState.server = 7949;
	const quiet = jest.spyOn( console, 'error' ).mockImplementation( () => {} );
	try {
		expect( () =>
			renderHook( () => usePageSlot( 'server', isText ) )
		).toThrow( "usePageSlot: page state 'server' holds another kind" );
	} finally {
		quiet.mockRestore();
	}
} );

test( 'throws on an update over a value of another kind', () => {
	mockState.server = 'kea-7950.example';
	const { result } = renderHook( () => usePageSlot( 'server', isText ) );
	result.current[ 1 ]( ( held ) => held );
	const update = mockSet.mock.calls[ 0 ][ 0 ];
	expect( () => update( 7950 ) ).toThrow(
		"usePageSlot: page state 'server' holds another kind"
	);
} );
