/**
 * A Performance block reads the page it stands on through the guard for its
 * kind: the page body's subjects, or a window's opener, sort and reveal ref.
 * A page value missing what its kind provides throws.
 */

let mockPage = {};

jest.mock( '@newspack-nodes/shared/composition/page', () => ( {
	// As the substrate reads: a page its guard refuses throws.
	usePage: ( guard ) => {
		if ( ! guard( mockPage ) ) {
			throw new Error( 'usePage(): the page is not one its guard reads' );
		}
		return mockPage;
	},
} ) );

import { renderHook } from '../../test-helpers/renderHook';
import { usePerformancePage, useWindowPage } from '../performancePageData';

const BODY = {
	group: 'performance',
	openSubject: () => {},
	selectedSubject: { field: 'url', hash: 'k7961', url: '/kea-7961' },
	busySubject: null,
};

const WINDOW = {
	group: 'url',
	selectRequest: () => {},
	sortRequests: () => {},
	requestSort: { field: 'duration_ms', dir: 'asc' },
	revealRef: { current: null },
	windowAsks: false,
};

/**
 * Render a reader, its throw held off the console.
 *
 * @param {Function} read The hook.
 * @return {Function} What renders it.
 */
const quietly = ( read ) => () => {
	const quiet = jest.spyOn( console, 'error' ).mockImplementation( () => {} );
	try {
		renderHook( read );
	} finally {
		quiet.mockRestore();
	}
};

test( 'the page body reads its subjects off the page it stands on', () => {
	mockPage = BODY;
	const { result } = renderHook( usePerformancePage );
	expect( result.current.selectedSubject.hash ).toBe( 'k7961' );
} );

test( 'a window reads its opener, sort and reveal ref off its page', () => {
	mockPage = WINDOW;
	const { result } = renderHook( useWindowPage );
	expect( result.current.requestSort.field ).toBe( 'duration_ms' );
} );

test( 'the page body throws under a page that names no subjects', () => {
	mockPage = WINDOW;
	expect( quietly( usePerformancePage ) ).toThrow(
		'usePage(): the page is not one its guard reads'
	);
} );

test( 'a window throws under a page missing its reveal ref', () => {
	mockPage = { ...WINDOW, revealRef: undefined };
	expect( quietly( useWindowPage ) ).toThrow(
		'usePage(): the page is not one its guard reads'
	);
} );
