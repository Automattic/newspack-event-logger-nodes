/**
 * The Performance page's source declarations at their boundary with the
 * substrate: the params a source is read with and the answer it is handed
 * arrive untyped, and each is taken only in the shape this page builds or
 * the `performance` CI sends.
 */

import { shaped } from '@newspack-nodes/runtime/guards';
import { sourceDeclaration } from '@newspack-nodes/shared/sources';
import { isChartModel, isOverviewModel, isUrlDetailModel } from '../sources';
import { isPageListModel } from '../questions';

/**
 * @param {string} name A source.
 * @return {Function} Whether params are ones its declaration takes.
 */
const takes = ( name ) => shaped( sourceDeclaration( name ).params );

/** The URL table's question at its third page. */
const TABLE = {
	server: 'kea-7934',
	chips: [],
	buckets: '',
	sort: 'p95',
	order: 'asc',
	q: '',
	workers: false,
	paged: 3,
};

describe( 'a source’s params', () => {
	it( 'are refused in a shape this page never builds', () => {
		expect( takes( 'eln/overview' )( { server: 7934 } ) ).toBe( false );
		expect( takes( 'eln/urls' )( TABLE ) ).toBe( true );
		expect( takes( 'eln/urls' )( { ...TABLE, workers: 'yes' } ) ).toBe(
			false
		);
		expect( takes( 'eln/urls' )( { ...TABLE, paged: 0 } ) ).toBe( false );
	} );

	it( 'take a page’s shapes question, which names its page and no table page', () => {
		const shapes = {
			...TABLE,
			paged: undefined,
			page: 'f00d7962',
			offset: 50,
		};
		expect( takes( 'eln/urls' )( shapes ) ).toBe( false );
		expect( takes( 'eln/url-shapes' )( shapes ) ).toBe( true );
		const args = sourceDeclaration( 'eln/url-shapes' ).args( {
			server: 'kea-7962',
			chips: [ 'status=503' ],
			buckets: '',
			sort: 'count',
			order: 'desc',
			q: '',
			workers: false,
			page: 'f00d7962',
			offset: 50,
		} );
		expect( args ).toEqual(
			expect.arrayContaining( [ '--page=f00d7962', '--offset=50' ] )
		);
	} );
} );

/** A listed row's measures, as `measured()` sends them. */
const MEASURES = {
	count: 7965,
	timed_count: 7964,
	count_2xx: 7960,
	count_3xx: 2,
	count_4xx: 2,
	count_5xx: 1,
	errors: 1,
	sum_ms: 79650.5,
	min_ms: 7.5,
	max_ms: 796.5,
	sum_peak_mb: 7965.5,
	max_peak_mb: 79.5,
	worker: false,
	last_updated: 1796399965,
	avg_ms: 10.25,
	avg_peak_mb: null,
};

/** A page of several shapes, as `page_rows()` lists it. */
const PAGE_ROW = {
	page_hash: 'f00d7965',
	page: 'kea-7965.example/feed/',
	server: 'kea-7965.example',
	shapes: 3,
	hash: null,
	url: 'https://kea-7965.example/feed/',
	...MEASURES,
};

/** One of a page's shapes, as `url_rows()` lists it. */
const URL_ROW = {
	hash: 'beef7966',
	url: 'https://kea-7965.example/feed/?paged=2',
	...MEASURES,
};

/** A `url_reply()` answer, every field its producer sends. */
const URLS_ANSWER = {
	as_of: 1796400000,
	data: [ PAGE_ROW ],
	rows: 1,
	totals: null,
	slowest: [],
	filters: {
		server: 'kea-7965',
		page: '',
		search: '',
		filter: [],
		include_workers: false,
		bucket: '',
	},
	limit: 100,
	offset: 0,
	available: true,
};

describe( 'the `urls` answer', () => {
	it( 'is its model less `limit`, which this page’s own args set', () => {
		const { transform, model } = sourceDeclaration( 'eln/urls' );
		const { limit, ...reply } = URLS_ANSWER;
		expect( limit ).toBe( 100 );
		expect( transform( URLS_ANSWER ) ).toEqual( { data: reply } );
		expect( model( transform( URLS_ANSWER ) ) ).toBe( true );
	} );

	it( 'takes URL rows only under `eln/url-shapes`, page rows only under `eln/urls`', () => {
		const reads = ( name, rows ) => {
			const { transform, model } = sourceDeclaration( name );
			return model(
				transform( { ...URLS_ANSWER, data: rows, slowest: rows } )
			);
		};
		expect( reads( 'eln/urls', [ PAGE_ROW ] ) ).toBe( true );
		expect( reads( 'eln/urls', [ URL_ROW ] ) ).toBe( false );
		expect( reads( 'eln/url-shapes', [ URL_ROW ] ) ).toBe( true );
		expect( reads( 'eln/url-shapes', [ PAGE_ROW ] ) ).toBe( false );
	} );

	it( 'refuses a row whose measure is not a number', () => {
		const { transform, model } = sourceDeclaration( 'eln/urls' );
		const row = { ...PAGE_ROW, count_5xx: '7967' };
		expect( model( transform( { ...URLS_ANSWER, data: [ row ] } ) ) ).toBe(
			false
		);
	} );

	it( 'is refused by its declared model in a shape `url_reply()` never sends', () => {
		for ( const name of [ 'eln/urls', 'eln/url-shapes' ] ) {
			const { transform, model } = sourceDeclaration( name );
			expect(
				model( transform( { ...URLS_ANSWER, data: 'kea-7935' } ) )
			).toBe( false );
		}
	} );
} );

/** A `dump_url` answer: `subject_stats()`, `url_requests()` and the rest. */
const DETAIL = {
	stats: {
		hash: 'beef7939',
		url: 'https://kea-7939.example/feed/',
		count: 7939,
		avg_ms: 79.5,
		min_ms: 7.5,
		max_ms: 793.5,
		p50_ms: 39.5,
		p95_ms: null,
		p99_ms: null,
		avg_peak_mb: 9.5,
		max_peak_mb: 79.5,
		last_updated: 1796399939.5,
		errors: 2,
		error_rate: 0.25,
		requests_per_second: 0.75,
	},
	requests: [
		{
			rid: 'kea-7939',
			timestamp: 1796399900,
			duration_ms: null,
			finished_at: 1796399939.5,
			status_code: 503,
			peak_mb: 9.5,
			method: 'GET',
			error_status: '-',
		},
	],
	requests_capped: false,
	aggregate_flame: null,
	flame_cut: true,
	aggregate_profiles: null,
	aggregate_owners: [],
};

/** A `leaderboard()` board: one category, one entry `[ ms, calls, samples ]`. */
const LEADERBOARD = {
	count: 7941,
	total_time: 79.25,
	avg_ms: 81.5,
	categories: {
		db: {
			time: 12.5,
			count: 3.25,
			samples: 7941,
			entries: { 'SELECT kea_7941': [ 4.5, 1.25, 7940 ] },
		},
		hooks: { time: null, count: null, samples: 0, entries: [] },
	},
};

describe( 'a source’s model shape', () => {
	it( 'takes a chart model with a query answer, or none, and refuses another', () => {
		const query = {
			as_of: 1796400037,
			source: 'requests',
			table: 'requests_5m',
			columns: [ 'bucket', 'kea_7937' ],
			rows: [ [ '2026-12-04-10-35', 7937 ] ],
			groups: 7,
			available: true,
			filters: {
				filter: { server: [ 'kea-7937' ] },
				bucket: '',
				search: '',
			},
		};
		expect( isChartModel( { data: null } ) ).toBe( true );
		expect( isChartModel( { data: query } ) ).toBe( true );
		expect(
			isChartModel( { data: { ...query, columns: 'kea-7937' } } )
		).toBe( false );
		expect( isChartModel( { data: { ...query, groups: '7' } } ) ).toBe(
			false
		);
	} );

	it( 'takes an overview answer and refuses one without its servers', () => {
		const overview = {
			as_of: 1796400038,
			totals: {
				requests: 7938,
				timed: 7937,
				avg_ms: 79.5,
				avg_peak_mb: null,
				errors: 3,
				urls: 38,
			},
			slots: [ '2026-12-04-10-35' ],
			servers: [ 'kea-7938.example' ],
			leaderboard: LEADERBOARD,
			owners: [
				{
					owner: 'kea-7938',
					ms_per_request: 7.5,
					share: 0.25,
					calls_per_request: 3,
				},
			],
			available: true,
		};
		expect( isOverviewModel( { data: overview } ) ).toBe( true );
		expect(
			isOverviewModel( { data: { ...overview, servers: 7938 } } )
		).toBe( false );
		expect(
			isOverviewModel( { data: { ...overview, as_of: '7938' } } )
		).toBe( false );
		expect(
			isOverviewModel( {
				data: {
					...overview,
					totals: { ...overview.totals, requests: '7938' },
				},
			} )
		).toBe( false );
		expect(
			isOverviewModel( {
				data: { ...overview, owners: [ { owner: 'kea-7938' } ] },
			} )
		).toBe( false );
		const { categories, ...uncategorized } = LEADERBOARD;
		expect( Object.keys( categories ) ).toHaveLength( 2 );
		expect(
			isOverviewModel( {
				data: { ...overview, leaderboard: uncategorized },
			} )
		).toBe( false );
	} );

	it( 'reads a leaderboard with no category as PHP’s empty map', () => {
		const board = {
			count: 0,
			total_time: null,
			avg_ms: null,
			categories: [],
		};
		expect(
			isUrlDetailModel( {
				data: { ...DETAIL, aggregate_profiles: board },
			} )
		).toBe( true );
	} );

	it( 'refuses a leaderboard missing its categories, or an entry not three numbers', () => {
		const { categories, ...uncategorized } = LEADERBOARD;
		expect( Object.keys( categories ) ).toEqual( [ 'db', 'hooks' ] );
		expect(
			isUrlDetailModel( {
				data: { ...DETAIL, aggregate_profiles: uncategorized },
			} )
		).toBe( false );
		const twoNumbers = {
			...LEADERBOARD,
			categories: {
				db: { ...categories.db, entries: { kea: [ 4.5, 7942 ] } },
			},
		};
		expect(
			isUrlDetailModel( {
				data: { ...DETAIL, aggregate_profiles: twoNumbers },
			} )
		).toBe( false );
	} );

	it( 'takes a dump_url answer and refuses one without its request list', () => {
		expect( isUrlDetailModel( { data: DETAIL } ) ).toBe( true );
		expect(
			isUrlDetailModel( {
				data: { ...DETAIL, requests: 'kea-7939' },
			} )
		).toBe( false );
	} );

	it( 'takes a flame whose every node is one, and refuses a node of another kind at any depth', () => {
		const leaf = {
			name: 'kea-7944',
			value: 7.94,
			children: [],
			shapes: { 'SELECT kea': [ 2, 7.94 ] },
		};
		const root = {
			name: 'aggregate',
			value: 79.43,
			count: 7943,
			children: [
				{ name: 'kea-7943', value: 79.43, children: [ leaf ] },
			],
		};
		const withLeaf = ( node ) => ( {
			...root,
			children: [ { ...root.children[ 0 ], children: [ node ] } ],
		} );
		const flame = ( node ) =>
			isUrlDetailModel( { data: { ...DETAIL, aggregate_flame: node } } );
		expect( flame( root ) ).toBe( true );
		expect( flame( { ...root, children: 'twig' } ) ).toBe( false );
		expect( flame( { ...root, children: [ 'twig' ] } ) ).toBe( false );
		expect( flame( { value: 79.43 } ) ).toBe( false );
		expect(
			flame( withLeaf( { name: 'kea-7944', sum_value: 7.94 } ) )
		).toBe( false );
		expect(
			flame( withLeaf( { ...leaf, shapes: { 'SELECT kea': [ 2 ] } } ) )
		).toBe( false );
		expect( flame( withLeaf( { ...leaf, t: '7.94' } ) ) ).toBe( false );
	} );

	it( 'refuses a dump_url answer whose stats or requests are of another kind', () => {
		expect(
			isUrlDetailModel( {
				data: { ...DETAIL, stats: { ...DETAIL.stats, count: '7939' } },
			} )
		).toBe( false );
		expect(
			isUrlDetailModel( {
				data: {
					...DETAIL,
					requests: [ { ...DETAIL.requests[ 0 ], peak_mb: null } ],
				},
			} )
		).toBe( false );
	} );

	it( 'refuses a urls model whose counts are not numbers', () => {
		expect(
			isPageListModel( { data: { ...URLS_ANSWER, rows: '7940' } } )
		).toBe( false );
	} );
} );

describe( 'a headline figure', () => {
	it( 'reads its total, and none where the stats did not open', () => {
		const { urls } = sourceDeclaration( 'eln/urls' ).fields;
		const totals = { urls: 7971, requests: 7972, errors: 3 };
		expect( urls.value( { data: { ...URLS_ANSWER, totals } } ) ).toBe(
			7971
		);
		expect(
			urls.value( { data: { ...URLS_ANSWER, totals: null } } )
		).toBeNull();
		expect( urls.format( null ) ).toBe( '—' );
	} );
} );

describe( 'the page state', () => {
	it( 'declares its sort whichever of it and the URL table loads first', () => {
		jest.isolateModules( () => {
			expect( () => {
				require( '../UrlTable' );
				require( '../sources' );
			} ).not.toThrow();
		} );
	} );
} );
