/* global KeyboardEvent */
/**
 * Tests for UrlTable — sortable virtualized URL list.
 *
 * Mocks useVirtualization so we get all rows in test (real hook needs
 * a real scroll context).
 */

const mockVirtualization = jest.fn( ( _ref, _row, total ) => ( {
	startIndex: 0,
	endIndex: total,
	paddingTop: 0,
	paddingBottom: 0,
	offsetTop: 0,
	totalHeight: total * 40,
} ) );

jest.mock( '@newspack-nodes/shared/hooks/useVirtualization', () => ( {
	__esModule: true,
	default: ( ...args ) => mockVirtualization( ...args ),
} ) );

// @longform Each expanded page's shapes read `eln/urls` by `--page`; the double
// answers what `shapesView()` seeded for that page and records each read.
const mockShapeModels = {};
const mockShapeAsks = [];
jest.mock( '@newspack-nodes/shared/sources', () => ( {
	...jest.requireActual( '@newspack-nodes/shared/sources' ),
	useSource: ( name, params ) => {
		mockShapeAsks.push( params );
		return (
			mockShapeModels[ params.page ] ?? {
				model: null,
				error: null,
				loading: true,
				stale: false,
			}
		);
	},
} ) );

import * as React from 'react';
import { Core, isStringList } from '@newspack-nodes/runtime';
import { isText } from '../hooks/usePageSlot';
import { PageStateProvider } from '@newspack-nodes/shared/composition/page/pageState';
import '../sources';
import { useFilter } from '../blocks/pageQuestions';
import { useUrlTableQuestion } from '../blocks/url-table';
import UrlTable from '../UrlTable';
import { subjectOfRow } from '../detailSubject';
import { renderComponent, act } from '../../test-helpers/renderHook';
import { slotsEndingAt } from '../../test-helpers/chartWire';

/**
 * A one-shape page row on `kea.example`, as the `urls` command lists it.
 *
 * @param {Object} row      Its hash, its path and its measures.
 * @param {string} row.hash The one URL's hash.
 * @param {string} row.path The page under its server.
 * @return {Object} The page row.
 */
const asPage = ( { hash, path, ...measures } ) => ( {
	page_hash: `p${ hash }`,
	page: `kea.example${ path }`,
	server: 'kea.example',
	shapes: 1,
	hash,
	url: `https://kea.example${ path }`,
	...measures,
} );

const URLS = [
	{
		hash: 'h1',
		path: '/foo',
		count: 100,
		count_2xx: 80,
		count_4xx: 20,
		avg_ms: 50,
		min_ms: 10,
		max_ms: 100,
		avg_peak_mb: 4,
	},
	{
		hash: 'h2',
		path: '/bar',
		count: 50,
		count_2xx: 50,
		avg_ms: 100,
		min_ms: 20,
		max_ms: 200,
		avg_peak_mb: 2,
	},
	{
		hash: 'h3',
		path: '/baz',
		count: 200,
		count_2xx: 100, // 100 unclassified — orphan, counts as "error"
		avg_ms: 75,
		min_ms: 10,
		max_ms: 300,
		avg_peak_mb: 8,
	},
].map( asPage );

// The table writes its filters into the bar; a test never inherits another's.
beforeEach( () => {
	window.history.replaceState( null, '', '/wp-admin/admin.php?page=perf' );
	mockShapeAsks.length = 0;
	for ( const page of Object.keys( mockShapeModels ) ) {
		delete mockShapeModels[ page ];
	}
} );

/**
 * The table as its block lays it out, on the page's state: a `server`,
 * `chips` or `bucket` prop is the filter the bar wrote, and `onParamsChange`
 * hears each question the table asks, as `{ search, sort, order, offset,
 * includeWorkers, bucket }`.
 *
 * @param {Object} props The table's props, and the filters.
 * @return {import('react').ReactElement} The table.
 */
function OnPage( props ) {
	return (
		<PageStateProvider>
			<Questioned { ...props } />
		</PageStateProvider>
	);
}

/**
 * @param {Object}   props                  `OnPage`'s props.
 * @param {string}   [props.server]         The server filter the bar holds.
 * @param {string[]} [props.chips]          Its chips.
 * @param {string}   [props.bucket]         Its bucket selection.
 * @param {Function} [props.onParamsChange] Hears each question asked.
 * @return {import('react').ReactElement} The table.
 */
function Questioned( {
	server = '',
	chips = NO_CHIPS,
	bucket = '',
	onParamsChange,
	...props
} ) {
	const [ question, onQuestion ] = useUrlTableQuestion();
	const filters = {
		server: [ server, ...useFilter( 'server', isText ) ],
		chips: [ chips, ...useFilter( 'chips', isStringList ) ],
		buckets: [ bucket, ...useFilter( 'buckets', isText ) ],
	};
	// A filter prop writes when it moves, and on mount where the bar differs.
	const written = React.useRef( {} );
	React.useEffect( () => {
		for ( const [ key, [ wanted, held, set ] ] of Object.entries(
			filters
		) ) {
			const spelled = JSON.stringify( wanted );
			const moved = Object.hasOwn( written.current, key )
				? written.current[ key ] !== spelled
				: spelled !== JSON.stringify( held );
			written.current[ key ] = spelled;
			if ( moved ) {
				set( wanted );
			}
		}
	} );
	React.useEffect( () => {
		onParamsChange?.( {
			search: question.q,
			sort: question.sort,
			order: question.order,
			offset: ( question.paged - 1 ) * 100,
			includeWorkers: question.workers,
			bucket: question.buckets,
		} );
	}, [ question, onParamsChange ] );
	return (
		<UrlTable
			question={ question }
			onQuestion={ onQuestion }
			onBucketChange={ filters.buckets[ 2 ] }
			{ ...props }
		/>
	);
}

/** No chips, one array, so a prop left unset writes nothing. */
const NO_CHIPS = [];

function mount( overrides = {} ) {
	const props = {
		urls: URLS,
		selectedSubject: null,
		onSelect: jest.fn(),
		onParamsChange: jest.fn(),
		totalRows: 3,
		...overrides,
	};
	return {
		props,
		...renderComponent( React.createElement( OnPage, props ) ),
	};
}

/**
 * The first button whose text passes `test`.
 *
 * @param {Element}                   container The mounted table.
 * @param {(text: string) => boolean} test      Matches the button's text.
 * @return {?HTMLButtonElement} The button, or undefined.
 */
const button = ( container, test ) =>
	Array.from( container.querySelectorAll( 'button' ) ).find( ( b ) =>
		test( b.textContent )
	);

/**
 * Type `text` into the search box as React hears it: a native value set, then
 * an input event.
 *
 * @param {Element} container The mounted table.
 * @param {string}  text      What the box should hold.
 */
const type = ( container, text ) => {
	const input = container.querySelector( 'input[type="search"]' );
	const setter = Object.getOwnPropertyDescriptor(
		window.HTMLInputElement.prototype,
		'value'
	).set;
	// The box asks once typing pauses, which the test waits out.
	jest.useFakeTimers();
	act( () => {
		setter.call( input, text );
		input.dispatchEvent( new Event( 'input', { bubbles: true } ) );
	} );
	act( () => jest.advanceTimersByTime( 300 ) );
	jest.useRealTimers();
};

describe( 'UrlTable', () => {
	it( 'measures its window against the element the dashboard scrolls', () => {
		const { unmount } = mount();
		expect( mockVirtualization.mock.calls.at( -1 )[ 3 ] ).toBe(
			'.newspack-nodes-page-content'
		);
		unmount();
	} );

	it( 'names the pager count as the pages the filters left', () => {
		// Every row is one page, so the pager counts the rows it lists.
		const { container, unmount } = mount( { totalRows: 502 } );

		const info = container.querySelector(
			'.event-logger-table__pagination-info'
		);
		expect( info.textContent ).toBe( '1\u2013100 of 502 pages' );
		unmount();
	} );

	it( 'falls back to a page that exists when the set shrinks', () => {
		// Narrowing the server filter can leave the table on an offset past the
		// end of the new set: the body renders empty AND, below the one-page
		// threshold, the pager disappears and leaves no control to get back.
		// The page follows the set down.
		const onParamsChange = jest.fn();
		const props = {
			urls: URLS,
			selectedSubject: null,
			onSelect: jest.fn(),
			onParamsChange,
			totalRows: 800,
		};
		const { container, rerender, unmount } = renderComponent(
			React.createElement( OnPage, props )
		);
		const next = button( container, ( t ) => t.includes( 'Next' ) );
		act( () => {
			next.click();
		} );
		onParamsChange.mockClear();

		rerender( React.createElement( OnPage, { ...props, totalRows: 30 } ) );

		expect(
			onParamsChange.mock.calls.some( ( c ) => 0 === c[ 0 ].offset )
		).toBe( true );
		unmount();
	} );

	it( 'asks for worker traffic only when the toggle is on', () => {
		// Workers are out of every site-wide aggregate, so the table hides them
		// by default and the header it feeds agrees. The toggle opts IN.
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( { onParamsChange } );
		const toggle = button( container, ( t ) => t.includes( 'Workers' ) );
		expect( toggle ).toBeTruthy();
		expect(
			onParamsChange.mock.calls.every( ( c ) => ! c[ 0 ].includeWorkers )
		).toBe( true );

		act( () => {
			toggle.click();
		} );

		expect(
			onParamsChange.mock.calls.some(
				( c ) => true === c[ 0 ].includeWorkers
			)
		).toBe( true );
		unmount();
	} );

	it( 'shows a grouped shape as the path its requests asked for', () => {
		const { container, unmount } = mount( {
			urls: [
				{
					...asPage( { hash: 'c0ffee72', path: '/author/sociales' } ),
					url: 'https://kea.example/author/sociales?/page/2/',
				},
			],
		} );
		expect( container.textContent ).toContain(
			'https://kea.example/author/sociales/page/2/'
		);
		expect( container.textContent ).not.toContain( 'sociales?/' );
		unmount();
	} );

	it( 'renders no overflow row', () => {
		// Every row is one page the server counted exactly; a one-shape page
		// flagged as an aggregate is still its URL, opened and asked about.
		const onSelect = jest.fn();
		const { container, unmount } = mount( {
			urls: [
				{ ...URLS[ 0 ] },
				asPage( {
					hash: 'c0ffee71',
					path: '/huia/',
					aggregate: true,
					count: 900,
					avg_ms: 12,
				} ),
			],
			onSelect,
		} );

		expect( container.querySelector( '.is-aggregate' ) ).toBeNull();
		expect( container.textContent ).not.toContain(
			'beyond the per-shard cap'
		);
		const rows = container.querySelectorAll( '.event-logger-table__row' );
		const last = rows[ rows.length - 1 ];
		expect( last.getAttribute( 'role' ) ).toBe( 'button' );
		expect( last.getAttribute( 'data-ask' ) ).toBe( 'url:c0ffee71' );
		expect( last.textContent ).toContain( 'kea.example/huia/' );
		last.dispatchEvent(
			new window.MouseEvent( 'click', { bubbles: true } )
		);
		expect( onSelect ).toHaveBeenCalledWith(
			expect.objectContaining( { hash: 'c0ffee71' } )
		);
		unmount();
	} );

	it( 'renders each page row', () => {
		const { container, unmount } = mount();
		expect( container.textContent ).toContain( '/foo' );
		expect( container.textContent ).toContain( '/bar' );
		expect( container.textContent ).toContain( '/baz' );
		for ( const header of container.querySelectorAll(
			'.event-logger-table__header-btn'
		) ) {
			expect(
				header.classList.contains(
					'newspack-nodes-sortable-header-button'
				)
			).toBe( true );
			expect(
				header.classList.contains( 'newspack-nodes-table__cell' )
			).toBe( true );
			expect( header.classList.contains( 'button' ) ).toBe( false );
			expect( header.classList.contains( 'button-small' ) ).toBe( false );
		}
		unmount();
	} );

	it( 'keeps the toolbar outside the canonical bordered list surface', () => {
		const { container, unmount } = mount();
		const root = container.querySelector( '.event-logger-table--urls' );
		const toolbar = root.querySelector( '.event-logger-url-search' );
		const header = root.querySelector( '.newspack-nodes-table__header' );
		const list = root.querySelector( '.event-logger-table__list' );

		expect( root.classList.contains( 'newspack-nodes-table' ) ).toBe(
			false
		);
		expect( toolbar.closest( '.newspack-nodes-table' ) ).toBeNull();
		expect( list.classList.contains( 'newspack-nodes-table' ) ).toBe(
			true
		);
		expect( list.previousElementSibling ).toBe( header );
		unmount();
	} );

	it( 'keeps every header column and its row cell on the same field', () => {
		// Header and row are two renderings of ONE column list. While they
		// were spelled out twice, inserting a column in one and not the other
		// silently shifted every cell after it under the wrong heading — the
		// numbers still rendered, just against the wrong label.
		const { container, unmount } = mount();
		const fieldsOf = ( selector ) =>
			[ ...container.querySelector( selector ).children ].map(
				( cell ) => cell.dataset.field
			);

		expect( fieldsOf( '.event-logger-table__header' ) ).toEqual( [
			'count',
			'url',
			'count_2xx',
			'count_3xx',
			'count_4xx',
			'count_5xx',
			'avg_ms',
			'min_ms',
			'max_ms',
			'avg_peak_mb',
			'last_updated',
		] );
		expect( fieldsOf( '.event-logger-table__row' ) ).toEqual(
			fieldsOf( '.event-logger-table__header' )
		);
		unmount();
	} );

	it( 'binds every HTTP status column to the shared CSS data contract', () => {
		const { container, unmount } = mount();
		const headerCells = [
			...container.querySelectorAll(
				'.event-logger-table__header .event-logger-table__cell--status'
			),
		];
		const firstRowCells = [
			...container
				.querySelector( '.event-logger-table__row' )
				.querySelectorAll( '.event-logger-table__cell--status' ),
		];

		for ( const cells of [ headerCells, firstRowCells ] ) {
			expect( cells.map( ( cell ) => cell.dataset.status ) ).toEqual( [
				'218',
				'307',
				'418',
				'599',
			] );
			for ( const cell of cells ) {
				expect( cell.classList.contains( 'entry-status' ) ).toBe(
					true
				);
				expect( cell.style.color ).toBe( '' );
			}
		}
		unmount();
	} );

	it( 'renders the server page in the order it arrived', () => {
		// The server sorts and cuts the page; re-sorting here re-ordered a page
		// that had already been cut under a different comparator.
		const { container, unmount } = mount();
		const rows = Array.from(
			container.querySelectorAll( '.event-logger-table__row' )
		);
		expect( rows[ 0 ].textContent ).toContain( '/foo' );
		expect( rows[ 1 ].textContent ).toContain( '/bar' );
		expect( rows[ 2 ].textContent ).toContain( '/baz' );
		unmount();
	} );

	it( 'asks the server for asc when the active sort header is clicked', () => {
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( { onParamsChange } );
		const reqsHeader = button( container, ( t ) => t.includes( 'Reqs' ) );
		act( () => {
			reqsHeader.click();
		} );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { sort: 'count', order: 'asc' } )
		);
		unmount();
	} );

	it( 'asks the server to sort by URL when the URL header is clicked', () => {
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( { onParamsChange } );
		const urlHeader = button( container, ( t ) => /^URL/.test( t ) );
		act( () => {
			urlHeader.click();
		} );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { sort: 'url' } )
		);
		unmount();
	} );

	it( 'sends the search term to the server instead of filtering locally', () => {
		// Filtering the STALE page by the NEW term emptied the table between
		// keystroke and reply, showing "No URLs match" for data that does.
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( { onParamsChange } );
		type( container, 'baz' );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { search: 'baz' } )
		);
		const rows = Array.from(
			container.querySelectorAll( '.event-logger-table__row' )
		);
		expect( rows.length ).toBe( 3 );
		unmount();
	} );

	it( "the search's reset button empties it, asks for every URL and returns to page 1", () => {
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( {
			onParamsChange,
			totalRows: 800,
		} );
		type( container, 'kea' );
		act( () => button( container, ( t ) => t.includes( 'Next' ) ).click() );
		act( () => button( container, ( t ) => t.includes( 'Next' ) ).click() );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { search: 'kea', offset: 200 } )
		);

		act( () =>
			container
				.querySelector( '.components-search-control button' )
				.click()
		);

		expect( container.querySelector( 'input[type="search"]' ).value ).toBe(
			''
		);
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { search: '', offset: 0 } )
		);
		expect(
			new URLSearchParams( window.location.search ).get( 'q' )
		).toBeNull();
		expect( container.textContent ).toContain( 'Page 1 of' );
		unmount();
	} );

	it( 'shows the search empty state when the server returns no rows', () => {
		const { container, unmount } = mount( { urls: [], totalRows: 0 } );
		type( container, 'nope' );
		expect( container.textContent ).toContain( 'No URLs match' );
		unmount();
	} );

	it( 'offers no Errors Only toggle: a Status Class chip on the chart narrows the table', () => {
		const { container, unmount } = mount();
		const labels = Array.from( container.querySelectorAll( 'button' ) ).map(
			( b ) => b.textContent
		);
		expect( labels ).not.toContain( 'Errors Only' );
		expect( labels ).not.toContain( 'Showing Errors' );
		expect( labels ).toContain( 'Include Workers' );
		unmount();
	} );

	it( 'fires onSelect when a row is clicked', () => {
		const onSelect = jest.fn();
		const { container, unmount } = mount( { onSelect } );
		const row = Array.from(
			container.querySelectorAll( '.event-logger-table__row' )
		).find( ( r ) => r.textContent.includes( '/foo' ) );
		act( () => {
			row.click();
		} );
		expect( onSelect ).toHaveBeenCalledWith(
			expect.objectContaining( { hash: 'h1' } )
		);
		unmount();
	} );

	it( 'fires onSelect when a row is keyboard-activated', () => {
		const onSelect = jest.fn();
		const { container, unmount } = mount( { onSelect } );
		const row = Array.from(
			container.querySelectorAll( '.event-logger-table__row' )
		).find( ( r ) => r.textContent.includes( '/bar' ) );
		act( () => {
			row.dispatchEvent(
				new KeyboardEvent( 'keydown', {
					key: 'Enter',
					bubbles: true,
				} )
			);
		} );
		expect( onSelect ).toHaveBeenCalledWith(
			expect.objectContaining( { hash: 'h2' } )
		);
		unmount();
	} );

	it( 'shows keyboard selection with the canonical selected-row state', () => {
		function KeyboardSelectionHarness() {
			const [ selectedSubject, setSelectedSubject ] =
				React.useState( null );
			return React.createElement( OnPage, {
				urls: URLS,
				selectedSubject,
				onSelect: ( row ) => setSelectedSubject( subjectOfRow( row ) ),
				onParamsChange: jest.fn(),
				totalRows: 3,
			} );
		}

		const { container, unmount } = renderComponent(
			React.createElement( KeyboardSelectionHarness )
		);
		const row = Array.from(
			container.querySelectorAll( '.event-logger-table__row' )
		).find( ( candidate ) => candidate.textContent.includes( '/bar' ) );

		expect( row.classList.contains( 'is-selected' ) ).toBe( false );
		act( () => {
			row.dispatchEvent(
				new KeyboardEvent( 'keydown', {
					key: ' ',
					bubbles: true,
				} )
			);
		} );
		expect( row.classList.contains( 'is-selected' ) ).toBe( true );
		expect( row.classList.contains( 'selected' ) ).toBe( false );
		unmount();
	} );

	// @longform UrlRow is memoized so one row's change repaints that row
	// alone: a row reads its bar field each time it renders, so the count of
	// those reads on a row the selection never touched is its render count.
	it( 'a selection change re-renders only the rows it selects or leaves', () => {
		let barReads = 0;
		const untouched = { ...URLS[ 2 ] };
		const avgMs = untouched.avg_ms;
		Object.defineProperty( untouched, 'avg_ms', {
			enumerable: true,
			get: () => {
				barReads++;
				return avgMs;
			},
		} );
		const urls = [ URLS[ 0 ], URLS[ 1 ], untouched ];
		const onParamsChange = jest.fn();
		// Stable, as the dashboard's own `useCallback` handler is.
		function SelectionHarness() {
			const [ selectedSubject, setSelectedSubject ] =
				React.useState( null );
			const onSelect = React.useCallback(
				( row ) => setSelectedSubject( subjectOfRow( row ) ),
				[]
			);
			return React.createElement( OnPage, {
				urls,
				selectedSubject,
				onSelect,
				onParamsChange,
				totalRows: 3,
			} );
		}

		const { container, unmount } = renderComponent(
			React.createElement( SelectionHarness )
		);
		const rowOf = ( path ) =>
			Array.from(
				container.querySelectorAll( '.event-logger-table__row' )
			).find( ( candidate ) => candidate.textContent.includes( path ) );
		const settled = barReads;

		act( () => rowOf( '/foo' ).click() );
		act( () => rowOf( '/bar' ).click() );

		expect( rowOf( '/bar' ).classList.contains( 'is-selected' ) ).toBe(
			true
		);
		expect( rowOf( '/foo' ).classList.contains( 'is-selected' ) ).toBe(
			false
		);
		expect( barReads ).toBe( settled );
		unmount();
	} );

	it( 'reports params via onParamsChange on mount', () => {
		const onParamsChange = jest.fn();
		const { unmount } = mount( { onParamsChange } );
		expect( onParamsChange ).toHaveBeenCalledWith( {
			search: '',
			sort: 'count',
			order: 'desc',
			offset: 0,
			includeWorkers: false,
			bucket: '',
		} );
		unmount();
	} );

	it( 'asks for the bucket the dashboard narrowed it to', () => {
		const onParamsChange = jest.fn();
		const { props, rerender, unmount } = mount( {
			onParamsChange,
			bucket: '2026-10-04-13-35',
		} );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { bucket: '2026-10-04-13-35' } )
		);
		rerender(
			React.createElement( OnPage, {
				...props,
				bucket: '2026-10-04-13-40',
			} )
		);
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { bucket: '2026-10-04-13-40' } )
		);
		unmount();
	} );

	it( 'returns to page 1 when the bucket changes, asking nothing at the old offset', () => {
		const onParamsChange = jest.fn();
		const { props, container, rerender, unmount } = mount( {
			onParamsChange,
			totalRows: 800,
			bucket: '2026-10-04-13-35',
		} );
		act( () => button( container, ( t ) => t.includes( 'Next' ) ).click() );
		act( () => button( container, ( t ) => t.includes( 'Next' ) ).click() );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { offset: 200 } )
		);
		onParamsChange.mockClear();

		rerender(
			React.createElement( OnPage, {
				...props,
				bucket: '2026-10-04-13-40',
			} )
		);

		expect(
			onParamsChange.mock.calls.map( ( [ p ] ) => p.offset )
		).toEqual( [ 0 ] );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { bucket: '2026-10-04-13-40' } )
		);
		expect( container.textContent ).toContain( 'Page 1 of 8' );
		unmount();
	} );

	const click = ( label ) => ( container ) =>
		act( () => button( container, ( t ) => label === t ).click() );
	it.each( [
		[
			'Include Workers',
			click( 'Include Workers' ),
			{ includeWorkers: true },
		],
		[
			'a search',
			( container ) => type( container, 'kea' ),
			{ search: 'kea' },
		],
		[
			'a sort',
			( container ) =>
				act( () =>
					button( container, ( t ) => /^Max/.test( t ) ).click()
				),
			{ sort: 'max_ms' },
		],
		[
			'a server',
			( _container, update ) => update( { server: 'edge-04' } ),
			{},
		],
		[
			'a chip',
			( _container, update ) => update( { chips: [ 'country=Niue' ] } ),
			{},
		],
	] )(
		'%s from page 3 asks once, at offset 0, and stays on page 1',
		( _name, change, expected ) => {
			const onParamsChange = jest.fn();
			const { props, container, rerender, unmount } = mount( {
				onParamsChange,
				totalRows: 800,
			} );
			let current = props;
			const update = ( next ) => {
				current = { ...current, ...next };
				rerender( React.createElement( OnPage, current ) );
			};
			act( () =>
				button( container, ( t ) => t.includes( 'Next' ) ).click()
			);
			act( () =>
				button( container, ( t ) => t.includes( 'Next' ) ).click()
			);
			expect( onParamsChange ).toHaveBeenLastCalledWith(
				expect.objectContaining( { offset: 200 } )
			);
			onParamsChange.mockClear();

			change( container, update );

			expect( onParamsChange.mock.calls ).toEqual( [
				[ expect.objectContaining( { offset: 0, ...expected } ) ],
			] );

			// The narrowed reply's total keeps page 1, not its last page.
			update( { totalRows: 250 } );
			expect( onParamsChange ).toHaveBeenCalledTimes( 1 );
			expect( container.textContent ).toContain( 'Page 1 of 3' );
			unmount();
		}
	);

	it( 'holds the selection in a Time field beside the search box', () => {
		const onBucketChange = jest.fn();
		const { container, unmount } = mount( {
			bucket: '2026-10-04-13-30..2026-10-04-13-40,2026-10-04-14-00',
			slots: slotsEndingAt( '2026-10-04-14-00', 7 ),
			onBucketChange,
		} );
		const field = container.querySelector( '.event-logger-tag-container' );
		expect(
			field.previousElementSibling.querySelector( 'input' ).placeholder
		).toBe( 'Search by whole URL word…' );
		expect(
			Array.from(
				field.querySelectorAll( '.event-logger-tag-text' )
			).map( ( token ) => token.textContent )
		).toEqual( [ '6:30–6:40 AM', '7:00–7:05 AM' ] );
		expect( field.querySelectorAll( 'datalist option' ) ).toHaveLength( 7 );

		act( () =>
			field.querySelector( 'button[title="Remove 7:00–7:05 AM"]' ).click()
		);
		expect( onBucketChange ).toHaveBeenCalledWith(
			'2026-10-04-13-30..2026-10-04-13-40'
		);
		unmount();
	} );

	it( 'keeps the token that clears a bucket the server refused', () => {
		const onBucketChange = jest.fn();
		const { container, unmount } = mount( {
			urls: [],
			totalRows: 0,
			bucket: '2026-10-04-13-37',
			onBucketChange,
			error: 'bucket must be one of the charted five-minute keys, Y-m-d-H-i in UTC',
		} );
		expect( container.textContent ).toContain(
			'Could not load URLs: bucket must be one of the charted'
		);
		const chip = container.querySelector( '.newspack-nodes-badge' );
		expect( chip.textContent ).toContain( '2026-10-04-13-37' );
		act( () => chip.querySelector( 'button' ).click() );
		expect( onBucketChange ).toHaveBeenCalledWith( '' );
		unmount();
	} );

	it( 'shows total count summary when total <= URLS_PER_PAGE (100)', () => {
		const { container, unmount } = mount( { totalRows: 3 } );
		expect( container.textContent ).toContain( '3 pages' );
		expect( container.textContent ).not.toContain( 'Prev' );
		unmount();
	} );

	it( 'says the page failed, not that it is empty, when the command refused', () => {
		const { container, unmount } = mount( {
			urls: [],
			totalRows: 0,
			error: 'filter kakapo is not a field=value pair',
		} );
		expect( container.textContent ).toContain(
			'Could not load URLs: filter kakapo is not a field=value pair'
		);
		expect( container.textContent ).not.toContain( 'No URLs to display' );
		unmount();
	} );

	it( 'says it is asking, not that it is empty, while the first page is owed', () => {
		const { container, unmount } = mount( {
			urls: [],
			totalRows: 0,
			loading: true,
		} );
		expect( container.textContent ).toContain( 'Loading URLs…' );
		expect( container.textContent ).not.toContain( 'No URLs to display' );
		unmount();
	} );

	it( 'shows the unfiltered empty state when there are no URLs', () => {
		const { container, unmount } = mount( {
			urls: [],
			totalRows: 0,
		} );
		expect( container.textContent ).toContain( 'No URLs to display' );
		expect(
			container.querySelector( '.event-logger-table__pagination-info' )
				.textContent
		).toBe( '' );
		unmount();
	} );

	it( 'shows prev/next pagination when totalRows > URLS_PER_PAGE', () => {
		const { container, unmount } = mount( { totalRows: 250 } );
		expect( container.textContent ).toContain( 'Prev' );
		expect( container.textContent ).toContain( 'Next' );
		expect( container.textContent ).toContain( 'Page 1 of 3' );
		unmount();
	} );

	it( 'renders the pagination controls as stock compact buttons', () => {
		const { container, unmount } = mount( { totalRows: 250 } );
		const btns = container.querySelectorAll(
			'.event-logger-table__pagination-btn'
		);
		expect( btns.length ).toBe( 2 );
		btns.forEach( ( btn ) => {
			expect( btn.classList.contains( 'button' ) ).toBe( true );
			expect( btn.classList.contains( 'button-small' ) ).toBe( true );
		} );
		unmount();
	} );

	it( 'advances to page 2 when Next is clicked', () => {
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( {
			totalRows: 250,
			onParamsChange,
		} );
		const next = button( container, ( t ) => t.includes( 'Next' ) );
		act( () => {
			next.click();
		} );
		expect(
			onParamsChange.mock.calls.some(
				( call ) => call[ 0 ].offset === 100
			)
		).toBe( true );
		unmount();
	} );

	it( 'returns to page 1 when Prev is clicked from page 2', () => {
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( {
			totalRows: 250,
			onParamsChange,
		} );
		const next = button( container, ( t ) => t.includes( 'Next' ) );
		act( () => {
			next.click();
		} );
		const prev = button( container, ( t ) => t.includes( 'Prev' ) );
		act( () => {
			prev.click();
		} );
		expect(
			onParamsChange.mock.calls.some( ( call ) => call[ 0 ].offset === 0 )
		).toBe( true );
		unmount();
	} );

	it( '/ keyboard focuses the search input', () => {
		const { container, unmount } = mount();
		const input = container.querySelector( 'input[type="search"]' );
		const focusSpy = jest.spyOn( input, 'focus' );
		act( () => {
			document.dispatchEvent(
				new KeyboardEvent( 'keydown', { key: '/', bubbles: true } )
			);
		} );
		expect( focusSpy ).toHaveBeenCalled();
		focusSpy.mockRestore();
		unmount();
	} );

	it( '/ keyboard shortcut does not steal focus from active text inputs', () => {
		const { container, unmount } = mount();
		const searchInput = container.querySelector( 'input[type="search"]' );
		const focusSpy = jest.spyOn( searchInput, 'focus' );
		const otherInput = document.createElement( 'input' );
		document.body.appendChild( otherInput );
		act( () => {
			const event = new KeyboardEvent( 'keydown', {
				key: '/',
				bubbles: true,
			} );
			Object.defineProperty( event, 'target', { value: otherInput } );
			document.dispatchEvent( event );
		} );
		expect( focusSpy ).not.toHaveBeenCalled();
		otherInput.remove();
		focusSpy.mockRestore();
		unmount();
	} );

	it( '/ keyboard shortcut does not steal focus from a select', () => {
		const { container, unmount } = mount();
		const searchInput = container.querySelector( 'input[type="search"]' );
		const focusSpy = jest.spyOn( searchInput, 'focus' );
		const select = document.createElement( 'select' );
		document.body.appendChild( select );
		act( () => {
			const event = new KeyboardEvent( 'keydown', {
				key: '/',
				bubbles: true,
			} );
			Object.defineProperty( event, 'target', { value: select } );
			document.dispatchEvent( event );
		} );
		expect( focusSpy ).not.toHaveBeenCalled();
		select.remove();
		focusSpy.mockRestore();
		unmount();
	} );

	it.each( [ 'avg', 'cumulative' ] )(
		'draws no %s bar for a URL without a timed request, and scales the rest without it',
		( metric ) => {
			const untimed = Array.from( { length: 20 }, ( _, i ) =>
				asPage( {
					hash: `u${ i }`,
					path: `/moa-${ i }`,
					count: 7,
					count_2xx: 0,
					avg_ms: null,
					min_ms: null,
					max_ms: null,
					avg_peak_mb: 3,
				} )
			);
			const { container, unmount } = mount( {
				urls: [
					...untimed,
					{ ...URLS[ 0 ], page: 'kea.example/tui-9913' },
				],
				totalRows: 21,
				metric,
			} );
			const cells = Array.from(
				container.querySelectorAll(
					'.event-logger-table__list [data-field="url"]'
				)
			);
			const bars = cells.map( ( cell ) =>
				cell.style.getPropertyValue( '--bar-pct' )
			);

			expect( bars.slice( 0, 20 ) ).toEqual( Array( 20 ).fill( '' ) );
			expect( bars[ 20 ] ).toBe( '100%' );
			expect(
				cells.map( ( cell ) =>
					cell.classList.contains( 'event-logger-table__cell--bar' )
				)
			).toEqual( [ ...Array( 20 ).fill( false ), true ] );
			expect( cells[ 20 ].style.background ).toBe( '' );
			unmount();
		}
	);

	it( 'renders a dash for the Avg, Min and Max of a URL without a timed request', () => {
		const { container, unmount } = mount( {
			urls: [
				{ ...URLS[ 0 ], avg_ms: null, min_ms: null, max_ms: null },
			],
			totalRows: 1,
		} );
		const cells = [ 'avg_ms', 'min_ms', 'max_ms' ].map(
			( field ) =>
				container.querySelector(
					`.event-logger-table__list [data-field="${ field }"]`
				).textContent
		);

		expect( cells ).toEqual( [ '-', '-', '-' ] );
		unmount();
	} );

	it( 'switches the bar to peak_mb when metric=memory', () => {
		// metric=memory drives UrlRow's peak_mb bar branch.
		const { container, unmount } = mount( { metric: 'memory' } );
		expect( container.textContent ).toContain( '/foo' );
		unmount();
	} );

	it( 'flips active sort to asc when the active header is clicked then back to desc on second click', () => {
		const { container, unmount } = mount();
		const reqsHeader = button( container, ( t ) => t.includes( 'Reqs' ) );
		act( () => {
			reqsHeader.click();
		} );
		// Header now ▲ (asc).
		expect( reqsHeader.textContent.includes( '▲' ) ).toBe( true );
		act( () => {
			reqsHeader.click();
		} );
		expect( reqsHeader.textContent.includes( '▼' ) ).toBe( true );
		unmount();
	} );

	it( 'sorts by last seen when its header is clicked', () => {
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( { onParamsChange } );
		const header = container.querySelector(
			'.event-logger-table__header [data-field="last_updated"]'
		);
		expect( header.textContent ).toContain( 'Last seen' );
		expect( header.tagName ).toBe( 'BUTTON' );
		act( () => {
			header.click();
		} );
		const last =
			onParamsChange.mock.calls[
				onParamsChange.mock.calls.length - 1
			][ 0 ];
		expect( last.sort ).toBe( 'last_updated' );
		expect( last.order ).toBe( 'desc' );
		unmount();
	} );

	describe( 'last seen', () => {
		afterEach( () => jest.useRealTimers() );

		it( 'ages each URL against the browser clock, in whole seconds', () => {
			jest.useFakeTimers();
			jest.setSystemTime( new Date( 1758500000400 ) );
			const { container, unmount } = mount( {
				urls: [ { ...URLS[ 0 ], last_updated: 1758499699.75 } ],
				totalRows: 1,
			} );
			const cell = container.querySelector(
				'.event-logger-table__list [data-field="last_updated"]'
			);
			expect( cell.textContent ).toBe( '5m' );
			unmount();
		} );

		it( 'reads a completion the browser clock has not reached as just now', () => {
			jest.useFakeTimers();
			jest.setSystemTime( new Date( 1758500000000 ) );
			const { container, unmount } = mount( {
				urls: [ { ...URLS[ 0 ], last_updated: 1758500004.5 } ],
				totalRows: 1,
			} );
			const cell = container.querySelector(
				'.event-logger-table__list [data-field="last_updated"]'
			);
			expect( cell.textContent ).toBe( '0s' );
			unmount();
		} );

		it( 'renders "-" for a row with no last_updated', () => {
			const { container, unmount } = mount( {
				urls: [ URLS[ 0 ] ],
				totalRows: 1,
			} );
			const cell = container.querySelector(
				'.event-logger-table__list [data-field="last_updated"]'
			);
			expect( cell.textContent ).toBe( '-' );
			unmount();
		} );
	} );

	it( 'says nothing of ranking: every mean is request-weighted', () => {
		const { container, unmount } = mount( { ranked: true } );
		expect(
			container.querySelector( '.event-logger-table__ranked-note' )
		).toBeNull();
		expect( container.textContent ).not.toContain( 'bucket averages' );
		unmount();
	} );

	it( 'names the search as a whole-word match', () => {
		// The server reads a token index: the term is split on every
		// non-alphanumeric run and each token must be a whole word of the
		// path. A "Search URLs" box invites a substring, which never matches.
		const { container, unmount } = mount();
		expect(
			container.querySelector( 'input' ).getAttribute( 'placeholder' )
		).toBe( 'Search by whole URL word\u2026' );
		unmount();
	} );
} );

describe( 'the address bar', () => {
	const param = ( name ) =>
		new URLSearchParams( window.location.search ).get( name );
	const linkTo = ( query ) =>
		window.history.replaceState(
			null,
			'',
			`/wp-admin/admin.php?page=perf&${ query }`
		);

	it( 'opens on the sort, search and toggle a link names, and reads no ?errors=', () => {
		linkTo( 'sort=avg_ms&order=asc&q=wp-cron&errors=1&workers=1' );
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( { onParamsChange } );

		expect( onParamsChange ).toHaveBeenCalledWith( {
			search: 'wp-cron',
			sort: 'avg_ms',
			order: 'asc',
			offset: 0,
			includeWorkers: true,
			bucket: '',
		} );
		expect( container.querySelector( 'input' ).value ).toBe( 'wp-cron' );
		expect( button( container, ( t ) => t.startsWith( 'Avg' ) ) ).toBe(
			button( container, ( t ) => t.endsWith( '▲' ) )
		);
		expect(
			button( container, ( t ) => 'Showing Errors' === t )
		).toBeFalsy();
		expect(
			button( container, ( t ) => 'Showing Workers' === t )
		).toBeTruthy();
		unmount();
	} );

	it( 'ignores a sort the table cannot ask for and an unknown order', () => {
		// count_2xx is a real field, but a status share, not a sort key.
		linkTo( 'sort=count_2xx&order=sideways' );
		const onParamsChange = jest.fn();
		const { unmount } = mount( { onParamsChange } );

		expect( onParamsChange ).toHaveBeenCalledWith(
			expect.objectContaining( {
				sort: 'count',
				order: 'desc',
			} )
		);
		expect( param( 'sort' ) ).toBeNull();
		expect( param( 'order' ) ).toBeNull();
		unmount();
	} );

	it( 'writes each change into the bar without a history entry', () => {
		const pushSpy = jest.spyOn( window.history, 'pushState' );
		linkTo( 'url=abc&request=r1' );
		const { container, unmount } = mount();

		act( () => button( container, ( t ) => /^Max/.test( t ) ).click() );
		expect( param( 'sort' ) ).toBe( 'max_ms' );
		expect( param( 'order' ) ).toBeNull();

		act( () => button( container, ( t ) => /^Max/.test( t ) ).click() );
		expect( param( 'order' ) ).toBe( 'asc' );

		type( container, 'feed' );
		expect( param( 'q' ) ).toBe( 'feed' );

		act( () =>
			button( container, ( t ) => 'Include Workers' === t ).click()
		);
		expect( param( 'workers' ) ).toBe( '1' );

		expect( param( 'url' ) ).toBe( 'abc' );
		expect( param( 'request' ) ).toBe( 'r1' );
		expect( pushSpy ).not.toHaveBeenCalled();
		pushSpy.mockRestore();
		unmount();
	} );

	it( 'drops each param as it returns to the default', () => {
		linkTo( 'sort=min_ms&order=asc&q=feed&workers=1' );
		const { container, unmount } = mount();

		act( () => button( container, ( t ) => /^Reqs/.test( t ) ).click() );
		type( container, '' );
		act( () =>
			button( container, ( t ) => 'Showing Workers' === t ).click()
		);

		expect( window.location.search ).toBe( '?page=perf' );
		unmount();
	} );

	it( 'writes the page as ?paged=, since ?page= is the admin screen', () => {
		const { container, unmount } = mount( { totalRows: 800 } );
		act( () => button( container, ( t ) => t.includes( 'Next' ) ).click() );
		act( () => button( container, ( t ) => t.includes( 'Next' ) ).click() );

		expect( param( 'paged' ) ).toBe( '3' );
		expect( param( 'page' ) ).toBe( 'perf' );

		act( () => button( container, ( t ) => /^Reqs/.test( t ) ).click() );
		expect( window.location.search ).toBe( '?page=perf&order=asc' );
		unmount();
	} );

	it( 'opens on the page a link names', () => {
		linkTo( 'paged=4' );
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( {
			onParamsChange,
			totalRows: 800,
		} );

		expect( onParamsChange ).toHaveBeenCalledWith(
			expect.objectContaining( { offset: 300 } )
		);
		expect( container.textContent ).toContain( 'Page 4 of 8' );
		unmount();
	} );

	it( 'opens a link naming a page, its filters and a bucket on that page', () => {
		linkTo(
			'paged=4&q=feed&sort=max_ms&order=asc&workers=1&bucket=2026-10-04-13-35'
		);
		const onParamsChange = jest.fn();
		const { unmount } = mount( {
			onParamsChange,
			totalRows: 800,
			bucket: '2026-10-04-13-35',
		} );

		expect(
			onParamsChange.mock.calls.every( ( c ) => 300 === c[ 0 ].offset )
		).toBe( true );
		expect( param( 'paged' ) ).toBe( '4' );
		unmount();
	} );

	it( 'holds a linked page until the first reply counts the rows', () => {
		// Before any reply the total is unmeasured, not zero: clamping to it
		// would throw the linked page away before the server could answer it.
		linkTo( 'paged=4' );
		const onParamsChange = jest.fn();
		const props = {
			urls: [],
			selectedSubject: null,
			onSelect: jest.fn(),
			onParamsChange,
			totalRows: null,
		};
		const { container, rerender, unmount } = renderComponent(
			React.createElement( OnPage, props )
		);
		expect( param( 'paged' ) ).toBe( '4' );
		expect(
			onParamsChange.mock.calls.every( ( c ) => 300 === c[ 0 ].offset )
		).toBe( true );

		rerender(
			React.createElement( OnPage, {
				...props,
				urls: URLS,
				totalRows: 800,
			} )
		);
		expect( container.textContent ).toContain( 'Page 4 of 8' );
		unmount();
	} );

	it.each( [ '-2', '1e21' ] )(
		'ignores a page that is not a safe positive whole number (%s)',
		( raw ) => {
			linkTo( `paged=${ raw }` );
			const onParamsChange = jest.fn();
			const { unmount } = mount( { onParamsChange, totalRows: 800 } );

			expect( onParamsChange ).toHaveBeenCalledWith(
				expect.objectContaining( { offset: 0 } )
			);
			expect( param( 'paged' ) ).toBeNull();
			unmount();
		}
	);

	it( 'stops the pager at the last offset the urls command serves', () => {
		// The command clamps --offset to 10000, so a later page repeats page 101.
		linkTo( 'paged=300' );
		const onParamsChange = jest.fn();
		const { container, unmount } = mount( {
			onParamsChange,
			totalRows: 63900,
		} );

		expect( container.textContent ).toContain( 'Page 101 of 101' );
		expect( onParamsChange ).toHaveBeenLastCalledWith(
			expect.objectContaining( { offset: 10000 } )
		);
		expect( param( 'paged' ) ).toBe( '101' );
		unmount();
	} );

	it( 'moves the bar down with a page the set no longer reaches', () => {
		linkTo( 'paged=7' );
		const { unmount } = mount( { totalRows: 250 } );

		expect( param( 'paged' ) ).toBe( '3' );
		unmount();
	} );
} );

describe( 'column layout', () => {
	// The grid track list and the COLUMNS array are one fact: a track left
	// over slides each later column into its neighbour's width and strands
	// the last track past the last cell.
	it( 'lays out exactly one grid track per rendered column', () => {
		const { container, unmount } = mount();

		const header = container.querySelector( '.event-logger-table__header' );
		const tracks = ( header.style.gridTemplateColumns || '' )
			.split( /\s+(?![^(]*\))/ )
			.filter( Boolean );
		const cells = header.querySelectorAll( '[data-field]' ).length;
		expect( cells ).toBe( 11 );
		expect( tracks ).toHaveLength( cells );
		unmount();
	} );
} );

describe( 'pages and their shapes', () => {
	/** A page asked two ways on one server, which the table can expand. */
	const PIWAKAWAKA = {
		page_hash: 'b17e0a99c4d2',
		page: 'tui-3381.example/piwakawaka-3381/',
		server: 'tui-3381.example',
		shapes: 3,
		url: 'https://tui-3381.example/piwakawaka-3381/',
		hash: null,
		count: 61,
		count_2xx: 61,
		avg_ms: 41.5,
		min_ms: 12.5,
		max_ms: 90.5,
		avg_peak_mb: 3.5,
	};

	/** A page asked one way, whose row is that one URL. */
	const RURU = {
		page_hash: '5e1f0ab3c771',
		page: 'tui-3381.example/ruru-3381/',
		server: 'tui-3381.example',
		shapes: 1,
		url: 'https://tui-3381.example/Ruru-3381/?kaka=?',
		hash: 'd4a1e00c3381',
		count: 29,
		count_2xx: 29,
		avg_ms: 22.5,
		min_ms: 9.5,
		max_ms: 40.5,
		avg_peak_mb: 2.5,
	};

	const PIWAKAWAKA_KEY = 'b17e0a99c4d2:tui-3381.example';
	const PIWAKAWAKA_VIEW = 'shapes:b17e0a99c4d2:tui-3381.example:view';

	/** The two shapes the page's slice answered, busiest first. */
	const SHAPES = [
		{
			hash: 'a1c0ffee2001',
			url: 'https://tui-3381.example/Piwakawaka-3381/?kowhai=?',
			count: 40,
			count_2xx: 40,
			avg_ms: 30.5,
			min_ms: 12.5,
			max_ms: 60.5,
			avg_peak_mb: 3.5,
		},
		{
			hash: 'a1c0ffee2002',
			url: 'https://tui-3381.example/piwakawaka-3381/?rata=?',
			count: 21,
			count_2xx: 21,
			avg_ms: 62.5,
			min_ms: 20.5,
			max_ms: 90.5,
			avg_peak_mb: 3.5,
		},
	];

	beforeEach( () => Core.reset() );

	/**
	 * Stand up the view a page's slice publishes into, as the graph names it.
	 *
	 * @param {string} name  The view's node name.
	 * @param {Object} model What the view holds.
	 * @return {Object} The view node.
	 */
	const shapesView = ( name, model ) => {
		const page = name.split( ':' )[ 1 ];
		mockShapeModels[ page ] = {
			model:
				'error' in model
					? null
					: {
							data: {
								offset: 0,
								slowest: [],
								totals: null,
								filters: {},
								...model,
							},
					  },
			error: model.error ?? null,
			loading: false,
			stale: false,
		};
		return mockShapeModels[ page ];
	};

	const rowsOf = ( container ) =>
		Array.from( container.querySelectorAll( '.event-logger-table__row' ) );

	const click = ( element ) =>
		act( () => {
			element.dispatchEvent(
				new window.MouseEvent( 'click', { bubbles: true } )
			);
		} );

	const keyDown = ( element, key ) =>
		act( () => {
			element.dispatchEvent(
				new KeyboardEvent( 'keydown', { key, bubbles: true } )
			);
		} );

	it( 'renders a one-shape page as a leaf that opens its URL', () => {
		const onSelect = jest.fn();
		const onToggleExpand = jest.fn();
		const { container, unmount } = mount( {
			urls: [ RURU ],
			totalRows: 1,
			onSelect,
			onToggleExpand,
		} );

		const [ row ] = rowsOf( container );
		expect( row.textContent ).toContain(
			'https://tui-3381.example/Ruru-3381/?kaka=?'
		);
		expect( row.getAttribute( 'data-ask' ) ).toBe( 'url:d4a1e00c3381' );
		expect( row.getAttribute( 'aria-expanded' ) ).toBeNull();
		expect( row.querySelector( '.newspack-nodes-disclosure' ) ).toBeNull();
		keyDown( row, 'ArrowRight' );
		click( row );

		expect( onSelect ).toHaveBeenCalledTimes( 1 );
		expect( onSelect.mock.calls[ 0 ][ 0 ].hash ).toBe( 'd4a1e00c3381' );
		expect( onToggleExpand ).not.toHaveBeenCalled();
		unmount();
	} );

	it( 'names a page by its url, its server shown in a narrowed table too', () => {
		const { container, unmount } = mount( {
			urls: [ RURU, PIWAKAWAKA ],
			totalRows: 2,
			server: 'tui-3381.example',
		} );

		const names = rowsOf( container ).map(
			( row ) =>
				row.querySelector( '[data-field="url"] code' ).textContent
		);
		expect( names ).toEqual( [
			'https://tui-3381.example/Ruru-3381/?kaka=?',
			'https://tui-3381.example/piwakawaka-3381/',
		] );
		unmount();
	} );

	it( 'opens the page window of a page of several shapes from its row', () => {
		const onSelect = jest.fn();
		const onToggleExpand = jest.fn();
		const { container, unmount } = mount( {
			urls: [ PIWAKAWAKA ],
			totalRows: 1,
			onSelect,
			onToggleExpand,
		} );

		const [ row ] = rowsOf( container );
		expect( row.getAttribute( 'data-ask' ) ).toBe( 'page:b17e0a99c4d2' );
		click( row );
		keyDown( row, 'Enter' );
		keyDown( row, ' ' );

		expect( onSelect.mock.calls ).toEqual( [
			[ PIWAKAWAKA ],
			[ PIWAKAWAKA ],
			[ PIWAKAWAKA ],
		] );
		expect( onToggleExpand ).not.toHaveBeenCalled();
		unmount();
	} );

	it( 'expands a page from a caret click, the caret not a control of its own', () => {
		const onSelect = jest.fn();
		const onToggleExpand = jest.fn();
		const { container, unmount } = mount( {
			urls: [ PIWAKAWAKA ],
			totalRows: 1,
			onSelect,
			onToggleExpand,
		} );

		const [ row ] = rowsOf( container );
		const caret = row.querySelector( '.newspack-nodes-disclosure' );
		expect( caret.getAttribute( 'role' ) ).toBeNull();
		expect( caret.getAttribute( 'tabindex' ) ).toBeNull();
		expect( caret.getAttribute( 'aria-hidden' ) ).toBe( 'true' );
		expect( row.querySelectorAll( '[role], [tabindex]' ) ).toHaveLength(
			0
		);
		click( caret );
		click( caret.querySelector( '.event-logger-table__caret-glyph' ) );

		expect( onToggleExpand.mock.calls ).toEqual( [
			[ PIWAKAWAKA_KEY ],
			[ PIWAKAWAKA_KEY ],
		] );
		expect( onSelect ).not.toHaveBeenCalled();
		unmount();
	} );

	it( 'expands a page row on ArrowRight and shuts it on ArrowLeft, as a tree row', () => {
		const onSelect = jest.fn();
		const onToggleExpand = jest.fn();
		const props = {
			urls: [ PIWAKAWAKA ],
			totalRows: 1,
			onSelect,
			onToggleExpand,
			onParamsChange: jest.fn(),
		};
		const { container, rerender, unmount } = mount( props );

		const [ shut ] = rowsOf( container );
		expect( shut.getAttribute( 'aria-expanded' ) ).toBe( 'false' );
		keyDown( shut, 'ArrowLeft' );
		expect( onToggleExpand ).not.toHaveBeenCalled();
		keyDown( shut, 'ArrowRight' );
		expect( onToggleExpand.mock.calls ).toEqual( [ [ PIWAKAWAKA_KEY ] ] );

		rerender(
			React.createElement( OnPage, {
				...props,
				expanded: [ PIWAKAWAKA_KEY ],
			} )
		);
		const [ open ] = rowsOf( container );
		expect( open.getAttribute( 'aria-expanded' ) ).toBe( 'true' );
		keyDown( open, 'ArrowRight' );
		expect( onToggleExpand ).toHaveBeenCalledTimes( 1 );
		keyDown( open, 'ArrowLeft' );
		expect( onToggleExpand ).toHaveBeenCalledTimes( 2 );
		expect( onSelect ).not.toHaveBeenCalled();

		keyDown( open, 'Enter' );
		expect( onSelect.mock.calls ).toEqual( [ [ PIWAKAWAKA ] ] );
		expect( onToggleExpand ).toHaveBeenCalledTimes( 2 );
		unmount();
	} );

	it( 'marks a page row selected by its page window, never a URL of its hash', () => {
		const { container, rerender, unmount } = mount( {
			urls: [ PIWAKAWAKA ],
			totalRows: 1,
			selectedSubject: { field: 'page', hash: 'b17e0a99c4d2' },
		} );
		expect( container.querySelectorAll( '.is-selected' ) ).toHaveLength(
			1
		);

		rerender(
			React.createElement( OnPage, {
				urls: [ PIWAKAWAKA ],
				selectedSubject: { field: 'url', hash: 'b17e0a99c4d2' },
				onSelect: jest.fn(),
				onParamsChange: jest.fn(),
				totalRows: 1,
			} )
		);
		expect( container.querySelectorAll( '.is-selected' ) ).toHaveLength(
			0
		);
		unmount();
	} );

	it( 'expands a page into its shapes', () => {
		shapesView( PIWAKAWAKA_VIEW, { data: SHAPES, rows: 2 } );
		const onSelect = jest.fn();
		const { container, unmount } = mount( {
			urls: [ PIWAKAWAKA, RURU ],
			totalRows: 2,
			expanded: [ PIWAKAWAKA_KEY ],
			onSelect,
		} );

		const rows = rowsOf( container );
		// The page, its three slots (one unanswered), then the next page.
		expect( rows ).toHaveLength( 5 );
		expect( rows[ 0 ].getAttribute( 'aria-expanded' ) ).toBe( 'true' );
		expect( rows[ 1 ].classList.contains( 'is-shape' ) ).toBe( true );
		expect( rows[ 1 ].textContent ).toContain( SHAPES[ 0 ].url );
		expect( rows[ 1 ].getAttribute( 'data-ask' ) ).toBe(
			'url:a1c0ffee2001'
		);
		expect( rows[ 2 ].textContent ).toContain( SHAPES[ 1 ].url );
		expect( rows[ 3 ].classList.contains( 'is-shape' ) ).toBe( true );
		expect( rows[ 4 ].textContent ).toContain( 'Ruru-3381' );
		// Every row, a shape's included, keeps the table's one height.
		expect( mockVirtualization.mock.calls.at( -1 )[ 2 ] ).toBe( 5 );
		for ( const row of rows ) {
			expect( row.style.height ).toBe( '40px' );
		}
		click( rows[ 2 ] );

		expect( onSelect ).toHaveBeenCalledWith( SHAPES[ 1 ] );
		unmount();
	} );

	it( 'marks the open shape selected', () => {
		shapesView( PIWAKAWAKA_VIEW, { data: SHAPES, rows: 2 } );
		const { container, unmount } = mount( {
			urls: [ PIWAKAWAKA ],
			totalRows: 1,
			expanded: [ PIWAKAWAKA_KEY ],
			selectedSubject: { field: 'url', hash: 'a1c0ffee2002' },
		} );

		const selected = container.querySelectorAll( '.is-selected' );
		expect( selected ).toHaveLength( 1 );
		expect( selected[ 0 ].textContent ).toContain( SHAPES[ 1 ].url );
		unmount();
	} );

	it( 'says a page is asking for its shapes, and why it has none', () => {
		const { container, rerender, unmount } = mount( {
			urls: [ PIWAKAWAKA ],
			totalRows: 1,
			expanded: [ PIWAKAWAKA_KEY ],
		} );
		expect( rowsOf( container )[ 1 ].textContent ).toContain(
			'Loading URLs…'
		);

		shapesView( PIWAKAWAKA_VIEW, {
			error: 'filter page=b17e0a99c4d2 refused',
		} );
		rerender(
			React.createElement( OnPage, {
				urls: [ PIWAKAWAKA ],
				selectedSubject: null,
				onSelect: jest.fn(),
				onParamsChange: jest.fn(),
				totalRows: 1,
				expanded: [ PIWAKAWAKA_KEY ],
			} )
		);
		expect( rowsOf( container )[ 1 ].textContent ).toContain(
			'Could not load URLs: filter page=b17e0a99c4d2 refused'
		);
		unmount();
	} );

	it( 'says nothing under a page whose shapes answered none', () => {
		shapesView( PIWAKAWAKA_VIEW, { data: [], rows: 0 } );
		const { container, unmount } = mount( {
			urls: [ PIWAKAWAKA ],
			totalRows: 1,
			expanded: [ PIWAKAWAKA_KEY ],
		} );

		const slots = rowsOf( container ).slice( 1 );
		expect( slots ).toHaveLength( 3 );
		for ( const slot of slots ) {
			expect( slot.textContent ).toBe( '' );
		}
		unmount();
	} );

	/**
	 * `count` shape rows from `from`, each its own URL, as one window holds.
	 *
	 * @param {number} from  The first shape's position under its page.
	 * @param {number} count How many.
	 * @return {Object[]} The rows.
	 */
	const shapesFrom = ( from, count ) =>
		Array.from( { length: count }, ( _, i ) => ( {
			hash: `5a${ ( from + i ).toString( 16 ).padStart( 10, '0' ) }`,
			url: `https://tui-3381.example/piwakawaka-3381/?k${ from + i }=?`,
			count: 2,
		} ) );

	/**
	 * Show the virtualizer's window over `[ start, start + size )`.
	 *
	 * @param {number} start First row shown.
	 * @param {number} size  How many rows show.
	 */
	const scrollTo = ( start, size ) =>
		mockVirtualization.mockImplementation( ( _ref, _row, total ) => ( {
			startIndex: start,
			endIndex: Math.min( start + size, total ),
			paddingTop: 0,
			paddingBottom: 0,
			offsetTop: 0,
			totalHeight: total * 40,
		} ) );

	afterEach( () => scrollTo( 0, Infinity ) );

	it( 'renders every shape of a page of more than 100, with no note', () => {
		shapesView( PIWAKAWAKA_VIEW, {
			data: shapesFrom( 0, 137 ),
			rows: 137,
			offset: 0,
		} );
		const { container, unmount } = mount( {
			urls: [ { ...PIWAKAWAKA, shapes: 137 } ],
			totalRows: 1,
			expanded: [ PIWAKAWAKA_KEY ],
		} );

		const rows = rowsOf( container );
		expect( rows ).toHaveLength( 1 + 137 );
		expect( rows.at( -1 ).textContent ).toContain(
			'piwakawaka-3381/?k136=?'
		);
		expect( container.querySelector( '.is-note' ) ).toBeNull();
		unmount();
	} );

	it( 'loads the next window of a page of more shapes than one ask returns', () => {
		shapesView( PIWAKAWAKA_VIEW, {
			data: shapesFrom( 1500, 900 ),
			rows: 2400,
			offset: 1500,
		} );
		const onParamsChange = jest.fn();
		const props = {
			urls: [ { ...PIWAKAWAKA, shapes: 2400 } ],
			selectedSubject: null,
			onSelect: jest.fn(),
			onParamsChange,
			totalRows: 1,
			expanded: [ PIWAKAWAKA_KEY ],
		};
		scrollTo( 0, 30 );
		const { container, rerender, unmount } = renderComponent(
			React.createElement( OnPage, props )
		);
		expect( mockShapeAsks.at( -1 ) ).toMatchObject( {
			page: PIWAKAWAKA.page_hash,
			server: PIWAKAWAKA.server,
			offset: 0,
		} );

		// Row 1 is the page; its shape 1700 is row 1701.
		scrollTo( 1701, 30 );
		act( () => rerender( React.createElement( OnPage, props ) ) );

		expect( mockShapeAsks.at( -1 ) ).toMatchObject( {
			page: PIWAKAWAKA.page_hash,
			offset: 1500,
		} );
		const [ first ] = rowsOf( container );
		expect( first.textContent ).toContain( 'piwakawaka-3381/?k1700=?' );
		expect( mockVirtualization.mock.lastCall[ 2 ] ).toBe( 1 + 2400 );
		unmount();
	} );

	it( 'says how many shapes lie past the last window the server serves', () => {
		scrollTo( 1 + 11000 - 3, 10 );
		const { container, unmount } = mount( {
			urls: [ { ...PIWAKAWAKA, shapes: 11237 } ],
			totalRows: 1,
			expanded: [ PIWAKAWAKA_KEY ],
		} );

		expect( mockVirtualization.mock.lastCall[ 2 ] ).toBe( 1 + 11000 + 1 );
		expect( rowsOf( container ).at( -1 ).textContent ).toBe(
			'237 more URLs, past the first 11,000 the server lists'
		);
		unmount();
	} );

	it( "says a scrolled page's shapes failed in the first slot it shows", () => {
		shapesView( PIWAKAWAKA_VIEW, {
			loading: false,
			error: 'filter page=c4d2b17e0a99 refused',
		} );
		scrollTo( 1 + 50, 10 );
		const { container, unmount } = mount( {
			urls: [ { ...PIWAKAWAKA, shapes: 2400 } ],
			totalRows: 1,
			expanded: [ PIWAKAWAKA_KEY ],
		} );

		expect( rowsOf( container )[ 0 ].textContent ).toBe(
			'Could not load URLs: filter page=c4d2b17e0a99 refused'
		);
		unmount();
	} );

	it( 'leaves a one-shape page and an unexpanded page shut', () => {
		const { container, unmount } = mount( {
			urls: [ RURU, PIWAKAWAKA ],
			totalRows: 2,
			expanded: [ '5e1f0ab3c771:tui-3381.example' ],
		} );

		expect( rowsOf( container ) ).toHaveLength( 2 );
		unmount();
	} );

	it( 'marks busy the one row a click is waiting on, at its fixed height', () => {
		shapesView( PIWAKAWAKA_VIEW, { data: SHAPES, rows: 2 } );
		const { container, rerender, unmount } = mount( {
			urls: [ RURU, PIWAKAWAKA ],
			totalRows: 2,
			expanded: [ PIWAKAWAKA_KEY ],
			busy: { field: 'url', hash: 'd4a1e00c3381' },
		} );

		let busy = container.querySelectorAll( '[aria-busy="true"]' );
		expect( busy ).toHaveLength( 1 );
		expect( busy[ 0 ].textContent ).toContain( 'Ruru-3381' );
		expect( busy[ 0 ].querySelector( '.components-spinner' ) ).toBeTruthy();
		expect( busy[ 0 ].style.height ).toBe( '40px' );

		rerender(
			React.createElement( OnPage, {
				urls: [ RURU, PIWAKAWAKA ],
				selectedSubject: null,
				onSelect: jest.fn(),
				onParamsChange: jest.fn(),
				totalRows: 2,
				expanded: [ PIWAKAWAKA_KEY ],
				busy: { field: 'url', hash: 'a1c0ffee2002' },
			} )
		);
		busy = container.querySelectorAll( '[aria-busy="true"]' );
		expect( busy ).toHaveLength( 1 );
		expect( busy[ 0 ].textContent ).toContain( SHAPES[ 1 ].url );
		expect(
			container.querySelectorAll( '.components-spinner' )
		).toHaveLength( 1 );
		unmount();
	} );

	it( 'counts pages, the rows it lists', () => {
		const { container, unmount } = mount( {
			urls: [ PIWAKAWAKA, RURU ],
			totalRows: 2,
		} );

		expect(
			container.querySelector( '.event-logger-table__pagination-info' )
				.textContent
		).toBe( '2 pages' );
		unmount();
	} );
} );
