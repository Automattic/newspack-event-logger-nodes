/* global globalThis, KeyboardEvent */
/**
 * The URL window's blocks, laid out as the window's default layout reads,
 * over their components; heavy children mocked at the module boundary. The
 * data seam is the source: `mockSources` answers each window source, as
 * the window's `dump_url` and its two `query` charts. The state seam is page
 * state: `mockState` holds each key a block reads, and `mockSetters` the
 * setter each key's writes land in, so a test hands a block the window's
 * question and reads the edits it makes. We exercise:
 *   - sortable column headers write the list's order
 *   - no "Errors Only" toggle; the chart's chips narrow the header and list
 *   - clicking a request row opens it through the page the window stands on
 *   - aggregate flame / breakdown / category time series sections
 *     mount when their data is present, each chart drawn from its source
 *   - the chart's selects and chips write their page state
 */

// Mock useVirtualization: no modal ancestor in tests → real hook crashes.
jest.mock( '@newspack-nodes/shared/hooks/useVirtualization', () => ( {
	__esModule: true,
	default: ( _ref, _row, total ) => ( {
		startIndex: 0,
		endIndex: total,
		paddingTop: 0,
		paddingBottom: 0,
		offsetTop: 0,
		totalHeight: total * 40,
	} ),
} ) );

jest.mock( '../../FlameGraph', () => ( {
	__esModule: true,
	default: ( props ) => {
		global.__urlDetailFlameProps = props;
		return 'FLAME_GRAPH';
	},
} ) );
jest.mock( '../../ResponseTimeChart', () => ( {
	__esModule: true,
	default: () => 'RESPONSE_TIME_CHART',
} ) );
// The chart is mocked; its `breakdownState` resolver is NOT — the panel and
// the chart read the same one.
jest.mock( '../../AggregateTimeChart', () => ( {
	...jest.requireActual( '../../AggregateTimeChart' ),
	__esModule: true,
	default: ( props ) => {
		const {
			dims,
			series,
			slots,
			onSlotClick,
			onSlotRange,
			selectedBuckets,
		} = props;
		globalThis.__aggregateStorageKey = props.storageKey;
		globalThis.__aggregateSlots = slots;
		globalThis.__aggregateSlotClick = onSlotClick;
		globalThis.__aggregateSlotRange = onSlotRange;
		globalThis.__aggregateSelected = selectedBuckets;
		return `AGGREGATE[dims=${ dims.join( '+' ) },series=${
			series ? 'set' : 'none'
		}] keys:${ ( series?.names ?? [] ).join( ',' ) } slots:${
			slots?.[ 0 ] ?? 'none'
		} `;
	},
} ) );
jest.mock( '../../CategoryTimeChart', () => ( {
	__esModule: true,
	default: ( props ) => {
		const { data, slots, onSlotClick, onSlotRange, selectedBuckets } =
			props;
		globalThis.__categoryStorageKey = props.storageKey;
		globalThis.__categorySlots = slots;
		globalThis.__categoryData = data;
		globalThis.__categorySlotClick = onSlotClick;
		globalThis.__categorySlotRange = onSlotRange;
		globalThis.__categorySelected = selectedBuckets;
		return `CATEGORY slots:${ slots?.[ 0 ] ?? 'none' }`;
	},
} ) );

/** Each window source's state, by source name. */
let mockSources = {};
/** Every source read, oldest first: `{ name, params }`. */
const mockReads = [];
/** Each page-state key's value, by key. */
let mockState = {};
/** Each page-state key's setter, by key. */
let mockSetters = {};

jest.mock( '@newspack-nodes/shared/sources', () => ( {
	...jest.requireActual( '@newspack-nodes/shared/sources' ),
	// As the substrate reads: a model the reader's guard refuses reads as none.
	useSource: ( name, params, guard ) => {
		mockReads.push( { name, params } );
		const read = mockSources[ name ] ?? {
			model: null,
			loading: true,
			error: null,
			stale: false,
		};
		return null === read.model || guard( read.model )
			? read
			: {
					...read,
					model: null,
					error: jest
						.requireActual( '@newspack-nodes/runtime/guards' )
						.misshapen( name ),
			  };
	},
} ) );

jest.mock( '@newspack-nodes/shared/composition/page/pageState', () => {
	const usePageState = ( key ) => [
		mockState[ key ],
		( value ) => mockSetters[ key ]?.( value ),
	];
	return {
		...jest.requireActual(
			'@newspack-nodes/shared/composition/page/pageState'
		),
		definePageState: () => ( { usePageState } ),
		usePageStateValue: ( key ) => usePageState( key )[ 0 ],
	};
} );

import * as React from 'react';
import {
	ComposedLayout,
	ComposedPage,
	providedViews,
} from '@newspack-nodes/shared/composition/page';
import { sourceDeclaration } from '@newspack-nodes/shared/sources';
import { paramKeys } from '@newspack-nodes/shared/sources/registry';
import { BLOCK_VIEWS } from '../../sources';
import { SERIES_MEASURES } from '../../constants';
import {
	renderComponent,
	renderHook,
	act,
} from '../../../test-helpers/renderHook';
import { useUrlChart, useUrlDetail } from '../windowQuestions';
import {
	compileLocal,
	compileShared,
	resolved,
	winning,
} from '../../../test-helpers/cascade';
import { rowsWire } from '../../../test-helpers/chartWire';
import {
	leaderboard,
	listedRequest,
	urlStats,
} from '../../../test-helpers/performanceWire';
import * as chartSlots from '../../chartSlots';
import PERFORMANCE_LAYOUTS from '../../../../tests/fixtures/performance-layout.json';

const NO_DETAIL_CHART = { breakdown: 'status_class', thenBy: '', chips: [] };

/** The URL window's default layout. */
const URL_WINDOW = {
	context: 'newspack-event-logger-nodes/url-detail',
	source: 'default',
	blocks: PERFORMANCE_LAYOUTS[ 'newspack-event-logger-nodes/url-detail' ],
	saved_ts: null,
	actor: null,
};

/**
 * A view slice holding a `query` answer, as `useNodeField` hands one over.
 *
 * @param {?Object} data   The answer, or null before one.
 * @param {Object}  [more] Status fields, as `loading` or `error`.
 * @return {Object} The slice.
 */
const sliceOf = ( data, more = {} ) => ( {
	data,
	loading: false,
	error: null,
	...more,
} );

/**
 * The URL chart's answer by status class, over the given selection.
 *
 * @param {Array[]} rows   Its rows: `[ bucket, class, ...SERIES_MEASURES ]`.
 * @param {string}  bucket The selection it echoes.
 * @return {Object} The answer.
 */
const classAnswer = ( rows, bucket = '2026-09-29-12-40..2026-09-29-14-40' ) =>
	rowsWire( [ 'bucket', 'status_class', ...SERIES_MEASURES ], rows, {
		filters: { filter: {}, bucket, search: '' },
	} );

/**
 * The modal's chart answer over twelve slots, 13:05 to 14:00 UTC on 4
 * October, the window a selection here is judged against.
 */
const TWELVE_SLOTS = sliceOf(
	classAnswer( [], '2026-10-04-13-05..2026-10-04-14-05' )
);

const baseUrlDetail = {
	stats: urlStats( { avg_ms: 100 } ),
	requests: [],
	requests_capped: false,
	aggregate_flame: null,
	flame_cut: false,
	aggregate_profiles: null,
	aggregate_owners: [],
};

const REQUESTS = [
	listedRequest( {
		rid: 'r1',
		timestamp: 1748960000,
		method: 'GET',
		duration_ms: 100,
		peak_mb: 4,
		status_code: 200,
	} ),
	listedRequest( {
		rid: 'r2',
		timestamp: 1748960001,
		method: 'POST',
		duration_ms: 250,
		peak_mb: 8,
		status_code: 500,
		error_status: 'F',
	} ),
	listedRequest( {
		rid: 'r3',
		timestamp: 1748960002,
		method: 'GET',
		duration_ms: 50,
		peak_mb: 2,
		status_code: 200,
	} ),
];

beforeEach( () => {
	globalThis.__aggregateStorageKey = undefined;
	globalThis.__categoryStorageKey = undefined;
	globalThis.__categoryData = undefined;
} );

/**
 * A source's state holding a slice's answer, as a poll publishes one.
 *
 * @param {Object} slice `{ data, loading, error }`.
 * @return {Object} The source state.
 */
const stateOf = ( slice ) => ( {
	model: { data: slice.data },
	loading: !! slice.loading,
	error: slice.error ?? null,
	stale: false,
} );

/**
 * Hand the window's blocks the question and answers `props` name, in the
 * shape the window view once took them.
 *
 * @param {Object} props The window's question, answers and callbacks.
 */
function seed( props ) {
	mockSources = {
		'eln/url-detail': stateOf( {
			data: { ...props.urlDetail, requests: props.sortedRequests },
			loading: props.listing,
			error: props.listError,
		} ),
		'eln/url-chart': stateOf( props.chartSlice ),
		'eln/url-categories': stateOf( props.categoriesSlice ),
	};
	mockState = {
		url: 'url' === props.subject.field ? props.subject.hash : '',
		page_hash: 'page' === props.subject.field ? props.subject.hash : '',
		server: '',
		url_buckets: props.filters.bucket,
		url_chips: props.chart.chips,
		url_breakdown: props.chart.breakdown,
		url_then: props.chart.thenBy,
		url_metric: props.metric,
	};
	mockSetters = {
		url_buckets: props.onBucketChange,
		url_breakdown: props.onBreakdownChange,
		url_then: props.onThenByChange,
		url_chips: props.onChipsChange,
		url_metric: props.onMetricChange,
	};
}

/**
 * The window's layout under the page it stands on.
 *
 * @param {Object} props The window's question, answers and callbacks.
 * @return {import('react').ReactElement} The layout.
 */
const windowOf = ( props ) => {
	seed( props );
	return (
		<div className="event-logger-sections">
			<ComposedLayout
				layout={ URL_WINDOW }
				views={ BLOCK_VIEWS }
				page={ {
					group: 'url',
					canTune: false,
					onRestored: () => {},
					selectRequest: props.onSelectRequest,
					revealRef: { current: null },
					requestSort: props.requestSort,
					sortRequests: props.onRequestSort,
					windowAsks: true,
				} }
			/>
		</div>
	);
};

function mount( overrides = {} ) {
	const props = {
		urlDetail: baseUrlDetail,
		sortedRequests: REQUESTS,
		requestSort: { field: 'timestamp', dir: 'desc' },
		onRequestSort: jest.fn(),
		onSelectRequest: jest.fn(),
		subject: { field: 'url', hash: 'deadbeef' },
		filters: { bucket: '' },
		onBucketChange: jest.fn(),
		chartSlice: sliceOf( null ),
		categoriesSlice: sliceOf( null ),
		chart: NO_DETAIL_CHART,
		onBreakdownChange: jest.fn(),
		onThenByChange: jest.fn(),
		onChipsChange: jest.fn(),
		metric: 'volume',
		onMetricChange: jest.fn(),
		...overrides,
	};
	const mounted = renderComponent( windowOf( props ) );
	return {
		props,
		...mounted,
		rerender: ( next ) => mounted.rerender( windowOf( next ) ),
	};
}

// Drive a SelectControl the way React hears it: the native value setter,
// then a bubbling change the root listener picks up.
function selectOption( select, value ) {
	const { set } = Object.getOwnPropertyDescriptor(
		window.HTMLSelectElement.prototype,
		'value'
	);
	act( () => {
		set.call( select, value );
		select.dispatchEvent( new Event( 'change', { bubbles: true } ) );
	} );
}

// The Metric and Breakdown labels, in order, of whatever panel is mounted.
const dropdownLabels = ( container ) =>
	Array.from( container.querySelectorAll( 'label' ) ).map(
		( label ) => label.textContent
	);

describe( 'the URL window blocks', () => {
	it( 'offers a page window a chip on its URLs, and a URL window none on its own', () => {
		const chart = { ...NO_DETAIL_CHART, chips: [ 'url=fade0bee6604' ] };
		const page = mount( {
			subject: { field: 'page', hash: 'bead5a1e6604' },
			chart,
		} );
		expect( page.container.textContent ).toContain(
			'URL Hash = fade0bee6604'
		);
		page.unmount();

		const url = mount( {
			subject: { field: 'url', hash: 'cafe0123beef' },
			chart,
		} );
		expect( url.container.textContent ).not.toContain( 'URL Hash' );
		url.unmount();
	} );

	it( 'offers no server breakdown, since a URL already names its host', () => {
		// The server is the URL's host, and the hash is over the whole URL,
		// so one URL split by server is one line: the axis repeats the scope.
		const { container, unmount } = mount();
		const [ , breakdown ] = container.querySelectorAll( 'select' );
		const values = Array.from( breakdown.options ).map( ( o ) => o.value );
		expect( values ).not.toContain( 'server' );
		expect( values ).toContain( 'status_class' );
		unmount();
	} );

	it( 'says the aggregate flame ran out of time when its rebuild was cut', () => {
		const cut = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_flame: null,
				flame_cut: true,
			},
		} );
		expect( cut.container.textContent ).toContain(
			'The flame lookup ran out of time, so the trace is not shown here; one may still have been recorded.'
		);
		cut.unmount();
		const whole = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_flame: null,
				flame_cut: false,
			},
		} );
		expect( whole.container.textContent ).not.toContain(
			'ran out of time'
		);
		whole.unmount();
	} );

	it( 'renders the recent-requests heading with the full count', () => {
		const { container, unmount } = mount();
		expect( container.textContent ).toContain( 'Recent Requests (3)' );
		unmount();
	} );

	it( 'counts nothing in the heading while the list is asked afresh', () => {
		const { container, unmount } = mount( { listing: true } );
		expect( container.querySelector( 'h3' ).textContent ).toBe(
			'Recent Requests'
		);
		unmount();
	} );

	it( 'rules the Recent Requests row 8px under its text, the heading keeping no margin inside it', () => {
		const { container, unmount } = mount();
		// The page root the shared roles scope under.
		container.classList.add( 'newspack-nodes-ui' );
		const sheets = [
			compileShared( 'styles/_components.scss' ),
			compileLocal( 'overview/styles/charts.scss' ),
		];
		const heading = container.querySelector(
			'.event-logger-heading-row.newspack-nodes-section-heading > h3'
		);
		expect( heading.textContent ).toContain( 'Recent Requests' );
		expect( heading.getAttribute( 'style' ) ).toBeNull();
		expect( heading.parentElement.getAttribute( 'style' ) ).toBeNull();
		expect( winning( heading, 'margin-bottom', sheets ) ).toBe( '0' );
		expect(
			winning( heading.parentElement, 'padding-block-end', sheets )
		).toBe( '8px' );
		unmount();
	} );

	it( 'keeps Recent Requests controls outside the canonical bordered list surface', () => {
		const { container, unmount } = mount();
		const root = container.querySelector( '.event-logger-table--requests' );
		const toolbar = root.querySelector( 'h3' ).parentElement;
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

	it( 'the header has exactly as many cells as the grid has columns', () => {
		// A 7th child wrapped onto an implicit 8px-gapped grid row and
		// inflated the header height (the --requests template is 6 tracks).
		const { container, unmount } = mount();
		const header = container.querySelector( '.event-logger-table__header' );
		expect( header.children.length ).toBe( 6 );
		for ( const sortButton of header.querySelectorAll(
			'.event-logger-table__header-btn'
		) ) {
			expect(
				sortButton.classList.contains(
					'newspack-nodes-sortable-header-button'
				)
			).toBe( true );
			expect(
				sortButton.classList.contains( 'newspack-nodes-table__cell' )
			).toBe( true );
			expect( sortButton.classList.contains( 'button' ) ).toBe( false );
			expect( sortButton.classList.contains( 'button-small' ) ).toBe(
				false
			);
		}
		unmount();
	} );

	it( 'renders REQUEST_ID, method, status, duration, memory cells', () => {
		const { container, unmount } = mount();
		const text = container.textContent;
		expect( text ).toContain( 'r1' );
		expect( text ).toContain( 'r2' );
		expect( text ).toContain( 'r3' );
		expect( text ).toContain( 'GET' );
		expect( text ).toContain( 'POST' );
		expect( text ).toContain( '4MB' );
		unmount();
	} );

	it( 'binds every request status kind to the shared CSS contract', async () => {
		const { container, unmount } = mount( {
			sortedRequests: [
				listedRequest( {
					rid: 'success-218',
					timestamp: 1748960101,
					status_code: 218,
				} ),
				listedRequest( {
					rid: 'redirect-307',
					timestamp: 1748960102,
					status_code: 307,
				} ),
				listedRequest( {
					rid: 'client-418',
					timestamp: 1748960103,
					status_code: 418,
				} ),
				listedRequest( {
					rid: 'server-599',
					timestamp: 1748960104,
					status_code: 599,
				} ),
				listedRequest( {
					rid: 'timeout',
					timestamp: 1748960105,
					error_status: 'T',
				} ),
				listedRequest( {
					rid: 'fatal',
					timestamp: 1748960106,
					error_status: 'F',
				} ),
			],
		} );
		await act( async () => {} );
		const statuses = Object.fromEntries(
			[ ...container.querySelectorAll( '.event-logger-table__row' ) ].map(
				( row ) => {
					const cell = row.querySelector(
						'.event-logger-table__cell--status'
					);
					return [
						row.querySelector( 'code' ).textContent,
						{
							className: cell.className,
							color: cell.style.color,
							status: cell.dataset.status,
						},
					];
				}
			)
		);

		for ( const [ rid, status ] of [
			[ 'success-218', '218' ],
			[ 'redirect-307', '307' ],
			[ 'client-418', '418' ],
			[ 'server-599', '599' ],
		] ) {
			expect( statuses[ rid ].status ).toBe( status );
			expect( statuses[ rid ].className ).toContain( 'entry-status' );
			expect( statuses[ rid ].className ).not.toContain(
				'newspack-nodes-status'
			);
			expect( statuses[ rid ].color ).toBe( '' );
		}
		expect( statuses.timeout ).toEqual( {
			className:
				'event-logger-table__cell newspack-nodes-table__cell event-logger-table__cell--status entry-status newspack-nodes-status is-warning',
			color: '',
			status: undefined,
		} );
		expect( statuses.fatal ).toEqual( {
			className:
				'event-logger-table__cell newspack-nodes-table__cell event-logger-table__cell--status entry-status newspack-nodes-status is-error',
			color: '',
			status: undefined,
		} );
		unmount();
	} );

	it( 'offers no Errors Only toggle', () => {
		const { container, unmount } = mount();
		const labels = Array.from(
			container.querySelectorAll( 'button' ),
			( b ) => b.textContent
		);
		expect( labels ).not.toContain( 'Errors Only' );
		expect( labels ).not.toContain( 'Showing Errors' );
		unmount();
	} );

	it( 'shows an unmeasured duration as a dash and bars it nothing', () => {
		// A timeout's duration is the builder's eviction wait (decision 24).
		const { container, unmount } = mount( {
			sortedRequests: [
				listedRequest( {
					rid: 'tout-864',
					timestamp: 1748960301,
					duration_ms: null,
					peak_mb: 37,
					status_code: 0,
					error_status: 'T',
				} ),
				listedRequest( {
					rid: 'fatal-2417',
					timestamp: 1748960302,
					duration_ms: 2417,
					peak_mb: 91,
					status_code: 500,
					error_status: 'F',
				} ),
			],
		} );
		const row = ( rid ) =>
			[
				...container.querySelectorAll( '.event-logger-table__row' ),
			].find( ( r ) => r.querySelector( 'code' ).textContent === rid );
		const cells = ( rid ) =>
			row( rid ).querySelectorAll( '.event-logger-table__cell' );

		expect( cells( 'tout-864' )[ 4 ].textContent ).toBe( '—' );
		expect(
			cells( 'tout-864' )[ 2 ].style.getPropertyValue( '--bar-pct' )
		).toBe( '0%' );
		expect( cells( 'fatal-2417' )[ 4 ].textContent ).toBe( '2417ms' );
		expect(
			cells( 'fatal-2417' )[ 2 ].style.getPropertyValue( '--bar-pct' )
		).toBe( '100%' );
		expect( cells( 'fatal-2417' )[ 2 ].classList ).toContain(
			'event-logger-table__cell--bar'
		);
		expect( cells( 'fatal-2417' )[ 2 ].style.background ).toBe( '' );
		unmount();
	} );

	it( 'notes under chips that they narrow the chart, the header and the list, and nothing else', () => {
		const note = 'describe every request to this URL';
		const chipped = mount( {
			chart: { ...NO_DETAIL_CHART, chips: [ 'status_class=5' ] },
		} );
		const banner = chipped.container.querySelector( '[role="status"]' );
		expect( banner.textContent ).toContain(
			'The filters narrow the chart beneath them, the header and the list'
		);
		expect( banner.textContent ).toContain( note );
		expect( chipped.container.textContent ).not.toContain(
			'errors listed'
		);
		chipped.unmount();

		const all = mount();
		expect( all.container.textContent ).not.toContain( note );
		all.unmount();
	} );

	it( 'replaces its selection on a plain chart click, and toggles on an additive one', () => {
		const onBucketChange = jest.fn();
		const { unmount } = mount( {
			chartSlice: TWELVE_SLOTS,
			filters: { bucket: '2026-10-04-13-35' },
			onBucketChange,
		} );
		globalThis.__aggregateSlotClick( '2026-10-04-13-50', {
			additive: false,
		} );
		globalThis.__categorySlotClick( '2026-10-04-13-40', {
			additive: true,
		} );
		globalThis.__categorySlotClick( '2026-10-04-13-35', {
			additive: true,
		} );
		// Each click hands an updater, applied here to the selection held.
		expect(
			onBucketChange.mock.calls.map( ( [ update ] ) =>
				update( '2026-10-04-13-35' )
			)
		).toEqual( [
			'2026-10-04-13-50',
			'2026-10-04-13-35..2026-10-04-13-45',
			'',
		] );
		unmount();
	} );

	it( 'replaces its selection on a plain chart drag, and adds the span on an additive one', () => {
		const onBucketChange = jest.fn();
		const { unmount } = mount( {
			chartSlice: TWELVE_SLOTS,
			filters: { bucket: '2026-10-04-13-35' },
			onBucketChange,
		} );
		globalThis.__aggregateSlotRange(
			[ '2026-10-04-13-45', '2026-10-04-13-50', '2026-10-04-13-55' ],
			{ additive: false }
		);
		globalThis.__categorySlotRange(
			[ '2026-10-04-13-45', '2026-10-04-13-50', '2026-10-04-13-55' ],
			{ additive: true }
		);
		expect(
			onBucketChange.mock.calls.map( ( [ update ] ) =>
				update( '2026-10-04-13-35' )
			)
		).toEqual( [
			'2026-10-04-13-45..2026-10-04-14-00',
			'2026-10-04-13-35,2026-10-04-13-45..2026-10-04-14-00',
		] );
		unmount();
	} );

	it( 'names its two charts by the url-detail placement keys', () => {
		const { unmount } = mount();
		expect( globalThis.__aggregateStorageKey ).toBe(
			'event-logger-url-detail-chart-aggregate'
		);
		expect( globalThis.__categoryStorageKey ).toBe(
			'event-logger-url-detail-chart-category'
		);
		unmount();
	} );

	it( "shades the modal's own selection on both charts", () => {
		const { unmount } = mount( {
			chartSlice: TWELVE_SLOTS,
			filters: {
				bucket: '2026-10-04-13-30..2026-10-04-13-40',
			},
		} );
		expect( globalThis.__aggregateSelected ).toEqual( [
			'2026-10-04-13-30',
			'2026-10-04-13-35',
		] );
		expect( globalThis.__categorySelected ).toEqual(
			globalThis.__aggregateSelected
		);
		unmount();
	} );

	it( 'holds its selection in a Time field after the heading', () => {
		const onBucketChange = jest.fn();
		const { container, unmount } = mount( {
			chartSlice: sliceOf(
				classAnswer( [], '2026-10-04-13-05..2026-10-04-14-05' )
			),
			filters: {
				bucket: '2026-10-04-13-30,2026-10-04-13-40',
			},
			onBucketChange,
		} );
		const field = container.querySelector(
			'.event-logger-table--requests .event-logger-tag-container'
		);
		expect(
			Array.from(
				field.parentElement.children,
				( child ) => child.tagName
			)
		).toEqual( [ 'H3', 'DIV' ] );
		expect( field.previousElementSibling.tagName ).toBe( 'H3' );
		expect( field.querySelectorAll( 'datalist option' ) ).toHaveLength(
			12
		);
		act( () =>
			field.querySelector( 'button[title="Remove 6:30–6:35 AM"]' ).click()
		);
		expect(
			onBucketChange.mock.calls.map( ( [ value ] ) => value )
		).toEqual( [ '2026-10-04-13-40' ] );
		unmount();
	} );

	it( "judges its selection against the twelve slots its chart's answer read", () => {
		const thirteen = '2026-10-04-13-05..2026-10-04-14-10';
		const { container, unmount } = mount( {
			chartSlice: TWELVE_SLOTS,
			filters: { bucket: thirteen },
		} );

		expect( globalThis.__aggregateSelected ).toEqual( [] );
		expect(
			container.querySelector( '[role="status"]' ).textContent
		).toContain( thirteen );
		unmount();
	} );

	it.each( [
		[ 'before its chart answers', sliceOf( null ) ],
		[
			'when its chart errors',
			sliceOf( null, { error: 'kea timed out' } ),
		],
	] )(
		'labels and shades its selection without a limit %s',
		( _, chartSlice ) => {
			const spelling = '2026-10-04-13-35..2026-10-04-13-50';
			const { container, unmount } = mount( {
				chartSlice,
				filters: { bucket: spelling },
			} );

			const banner = container.querySelector( '[role="status"]' );
			expect( banner.textContent ).toContain( '6:35–6:50 AM' );
			expect( banner.textContent ).not.toContain( spelling );
			expect( globalThis.__aggregateSelected ).toEqual( [
				'2026-10-04-13-35',
				'2026-10-04-13-40',
				'2026-10-04-13-45',
			] );
			unmount();
		}
	);

	it( 'notes under a bucket that the charts and profile cover every request', () => {
		const note = 'describe every request to this URL';
		const bucketed = mount( {
			chartSlice: TWELVE_SLOTS,
			filters: { bucket: '2026-10-04-13-35' },
		} );
		const banner = bucketed.container.querySelector( '[role="status"]' );
		expect( banner.textContent ).toContain( note );
		expect( banner.textContent ).toContain( '6:35–6:40 AM' );
		expect( banner.textContent ).not.toContain( 'flame' );
		bucketed.unmount();

		const both = mount( {
			chartSlice: TWELVE_SLOTS,
			filters: { bucket: '2026-10-04-13-35' },
			chart: { ...NO_DETAIL_CHART, chips: [ 'country=Kiribati' ] },
		} );
		const bothBanner = both.container.querySelector( '[role="status"]' );
		expect( bothBanner.textContent ).toContain( 'The filters narrow' );
		expect( bothBanner.textContent ).toContain( '6:35–6:40 AM' );
		both.unmount();
	} );

	it( 'labels an incomplete (I) request', async () => {
		const { container, unmount } = mount( {
			sortedRequests: [
				listedRequest( {
					rid: 'gap-9714',
					timestamp: 1748960777,
					method: 'GET',
					duration_ms: 77,
					peak_mb: 3,
					status_code: 200,
					error_status: 'I',
				} ),
			],
		} );
		await act( async () => {} );
		const cell = container.querySelector(
			'.event-logger-table__cell--status'
		);
		expect( cell.className ).toContain(
			'newspack-nodes-status is-warning'
		);
		expect( cell.textContent ).toBe( 'I' );
		expect(
			cell.querySelector( 'span' ).getAttribute( 'title' )
		).toContain( 'Incomplete' );
		unmount();
	} );

	it( 'hands the page the column a sortable heading names', () => {
		const onRequestSort = jest.fn();
		const { container, unmount } = mount( { onRequestSort } );
		act( () =>
			Array.from( container.querySelectorAll( 'button' ) )
				.find( ( b ) => b.textContent.includes( 'Duration' ) )
				.click()
		);
		expect( onRequestSort ).toHaveBeenCalledWith( 'duration_ms' );
		unmount();
	} );

	it.each( [
		[ 'desc', [ 'slow', 'quick', 'tout', 'abort' ] ],
		[ 'asc', [ 'quick', 'slow', 'tout', 'abort' ] ],
	] )(
		'sorts an unmeasured duration last by %s duration, never as the fastest or the slowest',
		( dir, order ) => {
			const { container, unmount } = mount( {
				requestSort: { field: 'duration_ms', dir },
				sortedRequests: [
					listedRequest( {
						rid: 'tout',
						timestamp: 3,
						duration_ms: null,
						error_status: 'T',
					} ),
					listedRequest( {
						rid: 'slow',
						timestamp: 1,
						duration_ms: 300,
					} ),
					listedRequest( {
						rid: 'abort',
						timestamp: 4,
						duration_ms: null,
						error_status: 'A',
					} ),
					listedRequest( {
						rid: 'quick',
						timestamp: 2,
						duration_ms: 100,
					} ),
				],
			} );
			expect(
				Array.from(
					container.querySelectorAll(
						'.event-logger-table__row code'
					),
					( code ) => code.textContent
				)
			).toEqual( order );
			unmount();
		}
	);

	it( 'fires onSelectRequest when a row is clicked', () => {
		const onSelectRequest = jest.fn();
		const { container, unmount } = mount( { onSelectRequest } );
		const r1Row = Array.from(
			container.querySelectorAll( '.event-logger-table__row' )
		).find( ( r ) => r.textContent.includes( 'r1' ) );
		act( () => {
			r1Row.click();
		} );
		// The rid alone names the request; its row names the rest.
		expect( onSelectRequest ).toHaveBeenCalledWith( 'r1' );
		unmount();
	} );

	it( 'reads each window source with exactly the page state it declares', () => {
		mockReads.length = 0;
		const { unmount } = mount();
		const named = [ ...new Set( mockReads.map( ( read ) => read.name ) ) ];
		expect( named.sort() ).toEqual( [
			'eln/url-categories',
			'eln/url-chart',
			'eln/url-detail',
		] );
		for ( const { name, params } of mockReads ) {
			expect( Object.keys( params ).sort() ).toEqual(
				paramKeys( sourceDeclaration( name ) ).sort()
			);
		}
		unmount();
	} );

	it.each( [
		'url-narrowing',
		'url-chart',
		'url-category-chart',
		'url-requests',
	] )( 'reads the request chart once a render in the %s block', ( name ) => {
		const props = {
			urlDetail: baseUrlDetail,
			sortedRequests: REQUESTS,
			requestSort: { field: 'timestamp', dir: 'desc' },
			subject: { field: 'url', hash: 'deadbeef' },
			filters: { bucket: '2026-10-04-13-35' },
			chartSlice: TWELVE_SLOTS,
			categoriesSlice: sliceOf( null ),
			chart: NO_DETAIL_CHART,
			metric: 'volume',
		};
		seed( props );
		const { View } =
			providedViews( BLOCK_VIEWS )[
				`newspack-event-logger-nodes/${ name }`
			];
		mockReads.length = 0;
		const { unmount } = renderComponent(
			<ComposedPage.Provider
				value={ {
					group: 'url',
					canTune: false,
					onRestored: () => {},
					selectRequest: () => {},
					requestSort: props.requestSort,
					sortRequests: () => {},
					revealRef: { current: null },
					windowAsks: true,
				} }
			>
				<View attributes={ {} } editing={ false } />
			</ComposedPage.Provider>
		);
		expect(
			mockReads.filter( ( read ) => 'eln/url-chart' === read.name )
		).toHaveLength( 1 );
		unmount();
	} );

	it( 'opens no request from a row while its layout is edited', () => {
		const onSelectRequest = jest.fn();
		seed( {
			urlDetail: baseUrlDetail,
			sortedRequests: REQUESTS,
			requestSort: { field: 'timestamp', dir: 'desc' },
			subject: { field: 'url', hash: 'deadbeef' },
			filters: { bucket: '' },
			chartSlice: sliceOf( null ),
			categoriesSlice: sliceOf( null ),
			chart: NO_DETAIL_CHART,
			metric: 'volume',
		} );
		const { View } =
			providedViews( BLOCK_VIEWS )[
				'newspack-event-logger-nodes/url-requests'
			];
		const { container, unmount } = renderComponent(
			<ComposedPage.Provider
				value={ {
					group: 'url',
					canTune: false,
					onRestored: () => {},
					selectRequest: onSelectRequest,
					requestSort: { field: 'timestamp', dir: 'desc' },
					sortRequests: () => {},
					revealRef: { current: null },
					windowAsks: true,
				} }
			>
				<View attributes={ {} } editing />
			</ComposedPage.Provider>
		);
		act( () =>
			container.querySelector( '.event-logger-table__row' ).click()
		);
		expect( onSelectRequest ).not.toHaveBeenCalled();
		unmount();
	} );

	it( 'fires onSelectRequest from keyboard activation on a request row', () => {
		const onSelectRequest = jest.fn();
		const { container, unmount } = mount( { onSelectRequest } );
		const r1Row = Array.from(
			container.querySelectorAll( '.event-logger-table__row' )
		).find( ( r ) => r.textContent.includes( 'r1' ) );
		act( () => {
			r1Row.dispatchEvent(
				new KeyboardEvent( 'keydown', {
					key: 'Enter',
					bubbles: true,
				} )
			);
		} );
		// The rid alone names the request; its row names the rest.
		expect( onSelectRequest ).toHaveBeenCalledWith( 'r1' );
		unmount();
	} );

	it( 'renders timed-out request status rows', () => {
		const { container, unmount } = mount( {
			sortedRequests: [
				listedRequest( {
					rid: 'r-timeout',
					timestamp: 1748960003,
					duration_ms: null,
					peak_mb: 0,
					error_status: 'T',
				} ),
			],
		} );
		expect( container.textContent ).toContain( 'r-timeout' );
		expect( container.textContent ).toContain( 'T' );
		unmount();
	} );

	it( 'never charts a series carried by the dump_url payload', () => {
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				stats: urlStats( { time_series: { a: 1 } } ),
			},
		} );
		expect( container.textContent ).toContain( 'series=none' );
		unmount();
	} );

	it( 'charts the answer its owner asked by its dimensions', () => {
		const { container, unmount } = mount( {
			chartSlice: sliceOf(
				classAnswer( [ [ '2026-09-29-14-35', 5, 7, 70, 3, 7 ] ] )
			),
		} );
		expect( container.textContent ).toContain(
			'AGGREGATE[dims=status_class,series=set] keys:5xx'
		);
		unmount();
	} );

	it( 'draws each chart on the buckets its own answer read', () => {
		const { container, unmount } = mount( {
			chartSlice: sliceOf(
				classAnswer( [], '2026-09-29-14-30..2026-09-29-14-45' )
			),
			categoriesSlice: sliceOf(
				classAnswer( [], '2026-09-29-14-25..2026-09-29-14-40' )
			),
		} );
		expect( container.textContent ).toContain( 'slots:2026-09-29-14-40 ' );
		expect( container.textContent ).toContain(
			'CATEGORY slots:2026-09-29-14-35'
		);
		unmount();
	} );

	it( 'draws no series under dimensions its answer was not asked by', () => {
		// The answer in hand breaks down by status class; the dropdown reads JA4.
		const { container, unmount } = mount( {
			chart: { breakdown: 'ja4', thenBy: '', chips: [] },
			chartSlice: sliceOf(
				classAnswer( [ [ '2026-09-29-14-35', 5, 7, 70, 3, 7 ] ] )
			),
		} );
		expect( container.textContent ).toContain(
			'AGGREGATE[dims=ja4,series=none]'
		);
		expect( container.textContent ).toContain( 'Loading…' );
		unmount();
	} );

	it( "keeps each chart's slots across a re-render with the same answers", () => {
		const { props, rerender, unmount } = mount( {
			chartSlice: sliceOf( classAnswer( [] ) ),
			categoriesSlice: sliceOf(
				classAnswer( [], '2026-09-29-13-05..2026-09-29-13-20' )
			),
		} );
		const [ aggregate, category ] = [
			globalThis.__aggregateSlots,
			globalThis.__categorySlots,
		];

		rerender( { ...props, listing: true } );

		expect( globalThis.__aggregateSlots ).toBe( aggregate );
		expect( globalThis.__categorySlots ).toBe( category );
		unmount();
	} );

	it( 'charts Method alone after Then by Method, then Breakdown Method', () => {
		const answer = rowsWire(
			[ 'bucket', 'method', ...SERIES_MEASURES ],
			[ [ '2026-09-29-14-35', 'PURGE', 3, 30, 1, 3 ] ]
		);
		const { container, unmount } = mount( {
			chart: { breakdown: 'method', thenBy: 'method', chips: [] },
			chartSlice: sliceOf( answer ),
		} );
		expect( container.textContent ).toContain(
			'AGGREGATE[dims=method,series=set] keys:PURGE'
		);
		unmount();
	} );

	it( 'hands its owner each edit of the chart question', () => {
		const edits = [];
		const edit = ( name ) => ( value ) => edits.push( [ name, value ] );
		const { container, unmount } = mount( {
			chart: {
				breakdown: 'status_class',
				thenBy: '',
				chips: [ 'method=PUT' ],
			},
			onBreakdownChange: edit( 'breakdown' ),
			onThenByChange: edit( 'thenBy' ),
			onChipsChange: edit( 'chips' ),
		} );
		const [ , breakdown, thenBy ] = container.querySelectorAll( 'select' );
		selectOption( breakdown, 'ja4' );
		selectOption( thenBy, 'country' );
		act( () => {
			container
				.querySelector( 'button[title="Remove Method = PUT"]' )
				.click();
		} );
		expect( edits ).toEqual( [
			[ 'breakdown', 'ja4' ],
			[ 'thenBy', 'country' ],
			[ 'chips', [] ],
		] );
		unmount();
	} );

	it( 'clears the Then by in the event the Breakdown takes its value', () => {
		const onBreakdownChange = jest.fn();
		const onThenByChange = jest.fn();
		const { container, unmount } = mount( {
			chart: { breakdown: 'status_class', thenBy: 'ja4', chips: [] },
			onBreakdownChange,
			onThenByChange,
		} );
		const [ , breakdown ] = container.querySelectorAll( 'select' );
		selectOption( breakdown, 'ja4' );
		expect( onBreakdownChange ).toHaveBeenCalledWith( 'ja4' );
		expect( onThenByChange ).toHaveBeenCalledWith( '' );
		unmount();
	} );

	it( 'derives each chart answer’s buckets once, however many blocks and mounts read them', () => {
		const answerSlots = jest.spyOn( chartSlots, 'answerSlots' );
		// Fresh answers, so an earlier test cannot have derived their buckets.
		const chartSlice = sliceOf(
			classAnswer( [], '2026-10-04-13-05..2026-10-04-14-05' )
		);
		const categoriesSlice = sliceOf(
			classAnswer( [], '2026-10-04-12-05..2026-10-04-13-05' )
		);
		mount( { chartSlice, categoriesSlice } ).unmount();
		const again = mount( { chartSlice, categoriesSlice } );
		for ( const answer of [ chartSlice.data, categoriesSlice.data ] ) {
			expect(
				answerSlots.mock.calls.filter( ( [ one ] ) => one === answer )
			).toHaveLength( 1 );
		}
		answerSlots.mockRestore();
		again.unmount();
	} );

	it( 'draws the metric its owner holds, and hands it a Metric edit', () => {
		const onMetricChange = jest.fn();
		const { container, unmount } = mount( {
			metric: 'memory',
			onMetricChange,
			sortedRequests: [
				listedRequest( {
					rid: 'lean-37',
					timestamp: 1,
					duration_ms: 900,
					peak_mb: 37,
				} ),
				listedRequest( {
					rid: 'heavy-74',
					timestamp: 2,
					duration_ms: 100,
					peak_mb: 74,
				} ),
			],
		} );
		const [ metric ] = container.querySelectorAll( 'select' );
		const bar = ( rid ) =>
			[ ...container.querySelectorAll( '.event-logger-table__row' ) ]
				.find( ( r ) => r.querySelector( 'code' ).textContent === rid )
				.querySelectorAll( '.event-logger-table__cell' )[ 2 ]
				.style.getPropertyValue( '--bar-pct' );

		expect( metric.value ).toBe( 'memory' );
		// Peak memory bars the row: 37 of 74 MB, where duration bars it full.
		expect( bar( 'lean-37' ) ).toBe( '50%' );

		selectOption( metric, 'avg' );
		expect(
			onMetricChange.mock.calls.map( ( [ value ] ) => value )
		).toEqual( [ 'avg' ] );
		unmount();
	} );

	it( 'offers no URL chip, since the modal is one URL, and no Server chip, since the select owns it', () => {
		const { container, unmount } = mount();
		const box = container.querySelector( 'input[aria-label="Filter"]' );
		const list = container.querySelector(
			`datalist[id="${ box.getAttribute( 'list' ) }"]`
		);
		const offered = Array.from(
			list.querySelectorAll( 'option' ),
			( option ) => option.value
		);
		expect( offered ).toContain( 'ja4=' );
		expect( offered ).toContain( 'status_class=' );
		expect( offered ).not.toContain( 'url=' );
		expect( offered ).not.toContain( 'server=' );
		unmount();
	} );

	it( 'keeps its charts, flame and profile on a bucket flip, marking the list alone', async () => {
		const urlDetail = {
			...baseUrlDetail,
			requests: REQUESTS,
			aggregate_flame: {
				name: 'aggregate',
				value: 12,
				children: [ { name: 'heron', value: 12, children: [] } ],
			},
			aggregate_profiles: leaderboard(
				{ hooks: { time: 13, count: 6 } },
				{ count: 37, total_time: 13 }
			),
		};
		const { props, container, rerender, unmount } = mount( {
			urlDetail,
			chartSlice: sliceOf( classAnswer( [] ) ),
			categoriesSlice: sliceOf( classAnswer( [] ) ),
		} );
		await act( async () => {} );
		/**
		 * The whole-URL elements, each the deepest one holding its text.
		 *
		 * @return {Element[]} Charts, flame container and profile caption.
		 */
		const wholeUrl = () => [
			...[ 'AGGREGATE[', 'CATEGORY', 'RESPONSE_TIME_CHART' ].map(
				( text ) =>
					Array.from( container.querySelectorAll( '*' ) )
						.filter( ( el ) => el.textContent.includes( text ) )
						.at( -1 )
			),
			container.querySelector( '.event-logger-flame-container' ),
			Array.from( container.querySelectorAll( '*' ) )
				.filter( ( el ) =>
					el.textContent.includes( 'Average breakdown across 37' )
				)
				.at( -1 ),
		];
		const before = wholeUrl();
		expect( before.every( Boolean ) ).toBe( true );
		const rows = () =>
			Array.from(
				container.querySelectorAll( '[data-ask^="request:"]' ),
				( row ) => row.getAttribute( 'data-ask' )
			);
		expect( rows() ).toHaveLength( 3 );

		rerender( {
			...props,
			filters: { bucket: '2026-10-04-13-35' },
			listing: true,
		} );
		await act( async () => {} );

		expect( wholeUrl() ).toEqual( before );
		wholeUrl().forEach( ( el, i ) => expect( el ).toBe( before[ i ] ) );
		expect( rows() ).toEqual( [] );
		expect(
			container.querySelector( '.event-logger-table__empty' ).textContent
		).toBe( 'Loading requests…' );

		const fatal = REQUESTS[ 1 ];
		rerender( {
			...props,
			sortedRequests: [ fatal ],
			filters: { bucket: '2026-10-04-13-35' },
			listing: false,
		} );
		await act( async () => {} );

		wholeUrl().forEach( ( el, i ) => expect( el ).toBe( before[ i ] ) );
		expect( rows() ).toEqual( [ 'request:r2' ] );
		unmount();
	} );

	it( 'says over the list why its last ask was refused', () => {
		const { container, unmount } = mount( {
			listError: 'bucket 2026-10-04-09-07 must be a five-minute key',
		} );
		const line = container.querySelector(
			'.event-logger-table--requests .newspack-nodes-status.is-error'
		);
		expect( line.textContent ).toBe(
			'Could not list requests: bucket 2026-10-04-09-07 must be a five-minute key'
		);
		unmount();
	} );

	it( 'hands the flame graph the breakdown order, so the two share CRT greens', async () => {
		global.__urlDetailFlameProps = null;
		const { unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_flame: {
					name: 'aggregate',
					value: 12,
					children: [ { name: 'kea-7064', value: 12, children: [] } ],
				},
				aggregate_profiles: leaderboard(
					{
						'kea-7064': { time: 3, count: 1 },
						'kea-7065': { time: 9, count: 1 },
					},
					{ count: 2, total_time: 12 }
				),
			},
		} );
		await act( async () => {} );
		expect( global.__urlDetailFlameProps.order ).toEqual( [
			'kea-7065',
			'kea-7064',
		] );
		unmount();
	} );

	it( 'hands the flame graph one order per breakdown, however often it re-renders', async () => {
		const urlDetail = {
			...baseUrlDetail,
			aggregate_flame: {
				name: 'aggregate',
				value: 12,
				children: [ { name: 'kea-7074', value: 12, children: [] } ],
			},
			aggregate_profiles: leaderboard(
				{ 'kea-7074': { time: 3, count: 1 } },
				{ count: 1, total_time: 3 }
			),
		};
		const view = mount( { urlDetail } );
		await act( async () => {} );
		const first = global.__urlDetailFlameProps.order;

		act( () =>
			view.rerender( { ...view.props, onSelectRequest: jest.fn() } )
		);

		expect( global.__urlDetailFlameProps.order ).toBe( first );
		view.unmount();
	} );

	it( 'mounts FlameGraph when aggregate_flame has children', async () => {
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_flame: {
					name: 'aggregate',
					value: 12,
					children: [ { name: 'x', value: 12, children: [] } ],
				},
			},
		} );
		// FlameGraph is lazy; flush its import in act so it doesn't warn.
		await act( async () => {} );
		expect( container.textContent ).toContain( 'Aggregate Flame Graph' );
		unmount();
	} );

	it( 'mounts RequestProfile when aggregate_profiles.categories is present', () => {
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_profiles: leaderboard(
					{ hooks: { time: 10, count: 4 } },
					{ count: 100, total_time: 10 }
				),
			},
		} );
		expect( container.textContent ).toContain( 'Total Profiled' );
		expect( container.textContent ).toContain(
			'Average breakdown across 100 requests'
		);
		unmount();
	} );

	it( 'shows the Time Breakdown before Time By Owner, as every view does', () => {
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_profiles: leaderboard(
					{ 'kea-7401': { time: 12, count: 3 } },
					{ count: 40, total_time: 12 }
				),
				aggregate_owners: [
					{
						owner: 'kea-7401',
						ms_per_request: 12,
						share: 1,
						calls_per_request: 0.75,
					},
				],
			},
		} );
		const headings = [ ...container.querySelectorAll( 'h3' ) ].map(
			( heading ) => heading.textContent
		);
		expect( headings.indexOf( 'Time Breakdown' ) ).toBeGreaterThan( -1 );
		expect( headings.indexOf( 'Time By Owner' ) ).toBeGreaterThan(
			headings.indexOf( 'Time Breakdown' )
		);
		unmount();
	} );

	it( 'captions no breakdown over 0 requests above a listed request', () => {
		// A PHP empty array arrives as `[]`, which is truthy.
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				requests: REQUESTS.slice( 0, 1 ),
				aggregate_profiles: leaderboard( [], {
					count: 0,
					total_time: null,
				} ),
			},
			sortedRequests: REQUESTS.slice( 0, 1 ),
		} );
		expect( container.textContent ).not.toContain( 'Average breakdown' );
		expect( container.textContent ).not.toContain( 'Total Profiled' );
		unmount();
	} );

	it( 'does not divide the averaged breakdown by a wall clock when the URL has no timed request', () => {
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				stats: urlStats( { avg_ms: null } ),
				aggregate_profiles: leaderboard(
					{ hooks: { time: 10, count: 4 } },
					{ count: 7, total_time: 10 }
				),
			},
		} );
		const footer = container.querySelector( 'tfoot tr' );

		expect( footer.querySelectorAll( 'td' )[ 2 ].textContent ).toBe( '—' );
		expect( container.textContent ).not.toContain( '0.0%' );
		unmount();
	} );

	it( 'hands the category answer to CategoryTimeChart', () => {
		const answer = classAnswer( [] );
		const { unmount } = mount( { categoriesSlice: sliceOf( answer ) } );
		expect( globalThis.__categoryData ).toBe( answer );
		unmount();
	} );

	it( 'shows "No requests" when sortedRequests is empty', () => {
		const { container, unmount } = mount( { sortedRequests: [] } );
		expect( container.textContent ).toContain( 'No requests to display' );
		unmount();
	} );

	it( 'keeps its dropdowns and says so when the breakdown is refused', () => {
		const { container, unmount } = mount( {
			chartSlice: sliceOf( null, {
				error: 'unknown requests field plumage',
			} ),
		} );
		expect( container.textContent ).toContain(
			'unknown requests field plumage'
		);
		expect( dropdownLabels( container ) ).toEqual( [
			'Metric',
			'Breakdown',
			'Then by',
		] );
		unmount();
	} );

	it( 'keeps its dropdowns when the dimension has no rows to chart', () => {
		const onBreakdownChange = jest.fn();
		const { container, unmount } = mount( {
			chartSlice: sliceOf( classAnswer( [] ) ),
			onBreakdownChange,
		} );
		expect( container.textContent ).toContain(
			'No Status Class data in this window.'
		);
		const [ , breakdown ] = container.querySelectorAll( 'select' );
		selectOption( breakdown, 'ja4' );
		expect( onBreakdownChange.mock.calls[ 0 ][ 0 ] ).toBe( 'ja4' );
		unmount();
	} );

	it( 'stacks its sections on one gap, none carrying a margin of its own', () => {
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_owners: [
					{
						owner: 'kea-7302',
						ms_per_request: 21.5,
						share: 0.5,
						calls_per_request: 1.5,
					},
				],
			},
		} );
		const stack = container.querySelector(
			'.event-logger-sections > .newspack-nodes-composed-layout'
		);
		expect( stack ).not.toBeNull();
		const owner = [ ...stack.children ].find( ( child ) =>
			child.textContent.includes( 'Time By Owner' )
		);
		expect( owner ).toBeDefined();
		for ( const child of stack.children ) {
			expect( child.style.marginTop ).toBe( '' );
			expect( child.style.marginBottom ).toBe( '' );
		}
		// The layout's own box gives way, so its blocks stack on the window's gap.
		const sheets = [
			compileShared( 'styles/_components.scss' ),
			compileLocal( 'overview/styles/base.scss' ),
		];
		container.classList.add( 'newspack-nodes-ui' );
		expect( resolved( stack, sheets ).display ).toBe( 'contents' );
		expect( resolved( stack.parentElement, sheets ).gap ).toBe( '32px' );
		unmount();
	} );

	it( 'mounts the owner table per request from aggregate_owners', () => {
		const { container, unmount } = mount( {
			urlDetail: {
				...baseUrlDetail,
				aggregate_owners: [
					{
						owner: 'theme:rail',
						ms_per_request: 33.5,
						share: 0.61,
						calls_per_request: 2.25,
					},
				],
			},
		} );
		expect( container.textContent ).toContain( 'Time By Owner' );
		expect( container.textContent ).toContain( 'theme:rail' );
		expect( container.textContent ).toContain( 'per request' );
		expect( container.textContent ).toContain( '33.5ms' );
		expect( container.textContent ).toContain( '61.0%' );
		expect( container.textContent ).toContain( 'Count' );
		const row = [ ...container.querySelectorAll( 'tbody tr' ) ].find(
			( tr ) => tr.textContent.startsWith( 'theme:rail' )
		);
		// A whole count, as the Time Breakdown rounds its averages.
		expect( [ ...row.querySelectorAll( 'td' ) ].pop().textContent ).toBe(
			'2'
		);
		unmount();
	} );

	it( 'mounts no owner table over an empty aggregate_owners', () => {
		const { container, unmount } = mount( {
			urlDetail: { ...baseUrlDetail, aggregate_owners: [] },
		} );
		expect( container.textContent ).not.toContain( 'Time By Owner' );
		unmount();
	} );
} );

describe( 'the URL window profile', () => {
	const urlDetail = ( owners ) => ( {
		...baseUrlDetail,
		stats: urlStats( { avg_ms: 41 } ),
		aggregate_profiles: leaderboard(
			{ 'init hook': { time: 7.5, count: 2 } },
			{ count: 73, total_time: 10.25 }
		),
		aggregate_owners: owners,
	} );
	const OWNERS = [
		{
			owner: 'kea-7312',
			ms_per_request: 9.5,
			share: 0.2317,
			calls_per_request: 4,
		},
	];

	it( 'share one section, the owner table straight after the breakdown', () => {
		const { container, unmount } = mount( {
			urlDetail: urlDetail( OWNERS ),
		} );
		const stack = container.querySelector(
			'.newspack-nodes-composed-layout'
		);
		const section = [ ...stack.children ].find( ( child ) =>
			child.textContent.includes( 'Time Breakdown' )
		);
		expect( section.textContent ).toContain( 'Time By Owner' );
		unmount();
	} );

	it( "closes under the owner table with the breakdown's total and caption, once", () => {
		const { container, unmount } = mount( {
			urlDetail: urlDetail( OWNERS ),
		} );
		expect( container.querySelectorAll( 'tfoot tr' ) ).toHaveLength( 1 );
		const owners = [ ...container.querySelectorAll( 'table' ) ].find(
			( t ) => t.textContent.includes( 'kea-7312' )
		);
		expect( owners.querySelector( 'tfoot' ).textContent ).toBe(
			'Total Profiled10.3ms25.0%'
		);
		expect( container.textContent ).toContain(
			'Average breakdown across 73 requests'
		);
		expect( container.textContent ).not.toContain(
			'Self time by the code'
		);
		unmount();
	} );

	it( 'keeps the total and caption on the breakdown when the list names no owner', () => {
		const { container, unmount } = mount( { urlDetail: urlDetail( [] ) } );
		expect( container.querySelectorAll( 'tfoot tr' ) ).toHaveLength( 1 );
		expect( container.textContent ).toContain(
			'Average breakdown across 73 requests'
		);
		unmount();
	} );
} );

describe( 'a dump_url answer of another shape', () => {
	it( 'reads as no record, and names the defect as the error', () => {
		mockState = { url: 'beef7941', page_hash: '', server: '' };
		mockSources = {
			'eln/url-detail': {
				model: { data: { stats: 'kea-7941', requests: [] } },
				loading: false,
				error: null,
				stale: false,
			},
		};
		const { result } = renderHook( () => useUrlDetail() );
		expect( result.current.data ).toBeNull();
		expect( result.current.error ).toBe(
			'eln/url-detail answered in a shape the page cannot read'
		);
	} );
} );

describe( 'a query answer of another shape', () => {
	it( 'charts nothing, and names the defect as the error', () => {
		mockState = {
			url: 'beef7942',
			page_hash: '',
			server: '',
			url_breakdown: 'status_class',
			url_then: '',
			url_chips: [],
		};
		mockSources = {
			'eln/url-chart': {
				model: { data: { columns: 'kea-7942', rows: [] } },
				loading: false,
				error: null,
				stale: false,
			},
		};
		const { result } = renderHook( () => useUrlChart( true ) );
		expect( result.current.answer ).toBeNull();
		expect( result.current.error ).toBe(
			'eln/url-chart answered in a shape the page cannot read'
		);
	} );
} );
