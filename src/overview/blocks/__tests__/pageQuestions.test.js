/**
 * The Overview blocks' page-state reads, each at the kind its declaration
 * gives the key: a value of another kind throws.
 */

const mockState = {};

jest.mock( '@newspack-nodes/shared/composition/page/pageState', () => ( {
	...jest.requireActual(
		'@newspack-nodes/shared/composition/page/pageState'
	),
	usePageState: ( key ) => [ mockState[ key ], () => {} ],
} ) );
jest.mock( '@newspack-nodes/shared/sources', () => ( {
	...jest.requireActual( '@newspack-nodes/shared/sources' ),
	useSource: () => ( { model: null, loading: true, error: null } ),
} ) );

import { createElement } from '@wordpress/element';
import { renderComponent, renderHook } from '../../../test-helpers/renderHook';
import { useChartQuestion, useSite } from '../pageQuestions';
import CategoryChart from '../category-chart';

/** React logs the error a render throws; these renders throw on purpose. */
let quiet;

beforeEach( () => {
	Object.assign( mockState, {
		server: 'kea-7970.example',
		chips: [ 'status_class=5' ],
		buckets: '',
		breakdown: 'status_class',
		then: '',
	} );
	quiet = jest.spyOn( console, 'error' ).mockImplementation( () => {} );
} );

afterEach( () => {
	quiet.mockRestore();
} );

test( 'asks with the chips page state holds', () => {
	const { result } = renderHook( () => useChartQuestion() );
	expect( result.current.params.chips ).toEqual( [ 'status_class=5' ] );
} );

test( 'throws on chips of another kind', () => {
	mockState.chips = 'status_class=5';
	expect( () => renderHook( () => useChartQuestion() ) ).toThrow(
		"usePageSlot: page state 'chips' holds another kind"
	);
} );

test( 'the site throws on a server of another kind', () => {
	mockState.server = 8013;
	expect( () => renderHook( () => useSite() ) ).toThrow(
		"usePageSlot: page state 'server' holds another kind"
	);
} );

test( 'the category chart throws on a server of another kind', () => {
	mockState.server = [ 'kea-8013.example' ];
	expect( () =>
		renderComponent( createElement( CategoryChart.View ) )
	).toThrow( "usePageSlot: page state 'server' holds another kind" );
} );
