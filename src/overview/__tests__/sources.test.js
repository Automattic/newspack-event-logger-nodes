/**
 * The Performance page's source declarations at their boundary with the
 * substrate: the params a source is read with and the answer it is handed
 * arrive untyped, and each is taken only in the shape this page builds or
 * the `performance` CI sends.
 */

import { sourceDeclaration } from '@newspack-nodes/shared/sources';
import {
	CHART_MODEL,
	OVERVIEW_MODEL,
	URL_DETAIL_MODEL,
	URLS_MODEL,
} from '../sources';

describe( 'a source’s params', () => {
	it( 'are refused in a shape this page never builds', () => {
		expect( () =>
			sourceDeclaration( 'eln/overview' ).args( { server: 7934 } )
		).toThrow( 'overview: source params malformed' );
		expect( () =>
			sourceDeclaration( 'eln/urls' ).args( {
				server: '',
				chips: [],
				buckets: '',
				sort: 'count',
				order: 'desc',
				q: '',
				workers: 'yes',
				paged: 1,
			} )
		).toThrow( 'overview: source params malformed' );
	} );

	it( 'take a page’s shapes question, which names its page and no table page', () => {
		const args = sourceDeclaration( 'eln/urls' ).args( {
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

/** A `url_reply()` answer, every field its producer sends. */
const URLS_ANSWER = {
	as_of: 1796400000,
	data: [ { page_hash: 'f00d7965', server: 'kea-7965', count: 7965 } ],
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
		const { transform } = sourceDeclaration( 'eln/urls' );
		const { limit, ...reply } = URLS_ANSWER;
		expect( limit ).toBe( 100 );
		expect( transform( URLS_ANSWER ) ).toEqual( { data: reply } );
		expect( URLS_MODEL.fits( transform( URLS_ANSWER ) ) ).toBe( true );
	} );

	it( 'is refused in a shape `url_reply()` never sends', () => {
		const { transform } = sourceDeclaration( 'eln/urls' );
		expect(
			URLS_MODEL.fits( transform( { ...URLS_ANSWER, data: 'kea-7935' } ) )
		).toBe( false );
		expect( URLS_MODEL.refusal() ).toBe(
			'urls answered in a shape this page does not read.'
		);
	} );
} );

describe( 'a source’s model shape', () => {
	it( 'takes a chart model with a query answer, or none, and refuses another', () => {
		expect( CHART_MODEL.fits( { data: null } ) ).toBe( true );
		expect(
			CHART_MODEL.fits( {
				data: {
					columns: [ 'bucket', 'kea_7937' ],
					rows: [ [ '2026-12-04-10-35', 7937 ] ],
					filters: { filter: [], bucket: '', search: '' },
				},
			} )
		).toBe( true );
		expect(
			CHART_MODEL.fits( { data: { columns: 'kea-7937', rows: [] } } )
		).toBe( false );
		expect( CHART_MODEL.refusal() ).toBe(
			'query answered in a shape this page does not read.'
		);
	} );

	it( 'takes an overview answer and refuses one without its servers', () => {
		const overview = {
			totals: null,
			slots: [ '2026-12-04-10-35' ],
			servers: [ 'kea-7938.example' ],
			leaderboard: { count: 0, categories: [] },
			owners: [],
			available: true,
		};
		expect( OVERVIEW_MODEL.fits( { data: overview } ) ).toBe( true );
		expect(
			OVERVIEW_MODEL.fits( { data: { ...overview, servers: 7938 } } )
		).toBe( false );
		expect( OVERVIEW_MODEL.refusal() ).toBe(
			'overview answered in a shape this page does not read.'
		);
	} );

	it( 'takes a dump_url answer and refuses one without its request list', () => {
		const detail = {
			stats: { hash: 'beef7939' },
			requests: [ { rid: 'kea-7939' } ],
			requests_capped: false,
			aggregate_flame: null,
			flame_cut: true,
			aggregate_profiles: null,
			aggregate_owners: [],
		};
		expect( URL_DETAIL_MODEL.fits( { data: detail } ) ).toBe( true );
		expect(
			URL_DETAIL_MODEL.fits( {
				data: { ...detail, requests: 'kea-7939' },
			} )
		).toBe( false );
		expect( URL_DETAIL_MODEL.refusal() ).toBe(
			'dump_url answered a record this page does not read.'
		);
	} );

	it( 'refuses a urls model whose counts are not numbers', () => {
		expect(
			URLS_MODEL.fits( { data: { ...URLS_ANSWER, rows: '7940' } } )
		).toBe( false );
	} );
} );
