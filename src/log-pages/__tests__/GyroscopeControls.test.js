/**
 * The Gyroscope's cadence: page state's `refresh` read as milliseconds, and
 * a picked cadence taken only as a number of seconds.
 */

const mockState = {};
const mockWrites = [];
const mockPicker = {};

jest.mock( '../sources', () => ( {
	...jest.requireActual( '../sources' ),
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

beforeEach( () => {
	mockState.refresh = 5000;
	mockWrites.length = 0;
	delete mockPicker.props;
} );

test( 'shows the cadence page state holds, in seconds', () => {
	const { unmount } = renderComponent( createElement( CadencePicker ) );
	expect( mockPicker.props.value ).toBe( 5 );
	unmount();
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
