/**
 * The Gyroscope's cadence: page state's `refresh` read as milliseconds, a
 * value of another kind throwing, and a picked cadence taken only as a
 * number of seconds.
 */

const mockState = {};
const mockWrites = [];
const mockPicker = {};

jest.mock( '@newspack-nodes/shared/composition/page/pageState', () => ( {
	...jest.requireActual(
		'@newspack-nodes/shared/composition/page/pageState'
	),
	usePageState: ( key ) => [
		mockState[ key ],
		( next ) => mockWrites.push( [ key, next ] ),
	],
} ) );
jest.mock( '@newspack-nodes/shared/components/RefreshPicker', () => ( {
	__esModule: true,
	default: ( props ) => {
		mockPicker.props = props;
		return null;
	},
} ) );

import { createElement } from '@wordpress/element';
import { renderComponent } from '../../test-helpers/renderHook';
import { CadencePicker } from '../GyroscopeControls';

/** React logs the error a render throws; one test throws on purpose. */
let quiet;

beforeEach( () => {
	mockState.refresh = 5000;
	mockWrites.length = 0;
	delete mockPicker.props;
	quiet = jest.spyOn( console, 'error' ).mockImplementation( () => {} );
} );

afterEach( () => {
	quiet.mockRestore();
} );

test( 'shows the cadence page state holds, in seconds', () => {
	const { unmount } = renderComponent( createElement( CadencePicker ) );
	expect( mockPicker.props.value ).toBe( 5 );
	unmount();
} );

test( 'throws on a cadence of another kind', () => {
	mockState.refresh = '5000';
	expect( () => renderComponent( createElement( CadencePicker ) ) ).toThrow(
		"usePageSlot: page state 'refresh' holds another kind"
	);
} );

test( 'writes a picked cadence in milliseconds', () => {
	const { unmount } = renderComponent( createElement( CadencePicker ) );
	mockPicker.props.onChange( 0.5 );
	expect( mockWrites ).toEqual( [ [ 'refresh', 500 ] ] );
	unmount();
} );

test( 'refuses a picked cadence that is not a number', () => {
	const { unmount } = renderComponent( createElement( CadencePicker ) );
	expect( () => mockPicker.props.onChange( '10' ) ).toThrow(
		'GyroscopeControls: picked cadence is not a number'
	);
	expect( mockWrites ).toEqual( [] );
	unmount();
} );
