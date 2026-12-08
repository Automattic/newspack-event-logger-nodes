/**
 * The Overview blocks' page-state reads: a chart asks with what page state
 * holds.
 */

const mockState = {};

jest.mock( '@newspack-nodes/shared/composition/page/pageState', () => {
	const usePageState = ( key ) => [ mockState[ key ], () => {} ];
	return {
		...jest.requireActual(
			'@newspack-nodes/shared/composition/page/pageState'
		),
		definePageState: () => ( { usePageState } ),
		usePageStateValue: ( key ) => usePageState( key )[ 0 ],
	};
} );
jest.mock( '@newspack-nodes/shared/sources', () => ( {
	...jest.requireActual( '@newspack-nodes/shared/sources' ),
	useSource: () => ( { model: null, loading: true, error: null } ),
} ) );

import { renderHook } from '../../../test-helpers/renderHook';
import { useChartQuestion } from '../pageQuestions';

beforeEach( () => {
	Object.assign( mockState, {
		server: 'kea-7970.example',
		chips: [ 'status_class=5' ],
		buckets: '',
		breakdown: 'status_class',
		then: '',
	} );
} );

test( 'asks with the chips page state holds', () => {
	const { result } = renderHook( () => useChartQuestion() );
	expect( result.current.params.chips ).toEqual( [ 'status_class=5' ] );
} );
