/* eslint-env jest */
/**
 * The Performance page's server, as the fake command wire answers it: one
 * `overview`, one `urls` and the two `query` charts, each seeded with values
 * no fallback holds, so a derived total reads non-zero and every chart draws
 * points. `replyFor()` answers a command by its name and, for `query`, by the
 * source its first token names.
 */

import { VALUE } from '@newspack-nodes/runtime';
import { seriesWire } from './chartWire';
import { CATEGORY_MEASURES, SERIES_MEASURES } from '../overview/constants';

/** The page's clock: two minutes past the newest charted bucket. */
export const NOW_MS = Date.UTC( 2026, 8, 29, 14, 42 );

/** The two servers the overview names. */
export const SERVERS = [ 'kea-7911.example', 'tui-7912.example' ];

/**
 * A leaderboard as `leaderboard()` sends it: its categories, each with the
 * fields every category carries, and any other field it names.
 *
 * @param {Object|Array} categories Each category by name, `[]` for none.
 * @param {Object}       fields     Any other field it names.
 * @return {Object} The leaderboard.
 */
export const leaderboard = ( categories, fields = {} ) => ( {
	count: 0,
	total_time: null,
	avg_ms: null,
	...fields,
	categories: Array.isArray( categories )
		? categories
		: Object.fromEntries(
				Object.entries( categories ).map( ( [ name, category ] ) => [
					name,
					{
						time: null,
						count: null,
						samples: 0,
						entries: [],
						...category,
					},
				] )
		  ),
} );

/**
 * A URL's stats as `subject_stats()` sends them: nothing measured, each field
 * overridable.
 *
 * @param {Object} fields The fields it names.
 * @return {Object} The stats.
 */
export const urlStats = ( fields = {} ) => ( {
	hash: 'a17e',
	url: '',
	count: 0,
	avg_ms: null,
	min_ms: null,
	max_ms: null,
	p50_ms: null,
	p95_ms: null,
	p99_ms: null,
	avg_peak_mb: null,
	max_peak_mb: 0,
	last_updated: 0,
	errors: 0,
	error_rate: null,
	requests_per_second: 0,
	...fields,
} );

/**
 * A listed request as `url_requests()` sends it, each field overridable.
 *
 * @param {Object} fields The fields it names.
 * @return {Object} The request row.
 */
export const listedRequest = ( fields ) => ( {
	rid: '',
	timestamp: 0,
	duration_ms: null,
	finished_at: 0,
	status_code: null,
	peak_mb: 0,
	method: 'GET',
	error_status: '-',
	...fields,
} );

/** What `overview` answers: its servers, leaderboard and owners. */
export const OVERVIEW = {
	as_of: NOW_MS / 1000,
	totals: null,
	slots: [],
	servers: SERVERS,
	available: true,
	leaderboard: leaderboard(
		{
			db: { time: 95.1, count: 3, samples: 41 },
			hooks: { time: 40.5, count: 7, samples: 41 },
		},
		{ total_time: 135.6, count: 41, avg_ms: 317 }
	),
	owners: [
		{
			owner: 'plugin:heron-7913',
			ms_per_request: 187.5,
			share: 0.424,
			calls_per_request: 41,
		},
		{
			owner: 'theme:kea-7914',
			ms_per_request: 12.3,
			share: 0.028,
			calls_per_request: 3,
		},
	],
};

/** A listed row's measures where a fixture names none: nothing measured. */
const UNMEASURED = {
	count: 0,
	timed_count: 0,
	count_2xx: 0,
	count_3xx: 0,
	count_4xx: 0,
	count_5xx: 0,
	errors: 0,
	sum_ms: 0,
	min_ms: null,
	max_ms: null,
	sum_peak_mb: 0,
	max_peak_mb: null,
	worker: false,
	avg_ms: null,
	avg_peak_mb: null,
};

/**
 * One page row of one shape, as `urls` lists it.
 *
 * @param {{hash: string, path: string, server?: string} & Object<string, *>} row Its hash, its path under its server, its server, the first named unless given, and its measures.
 * @return {Object} The row.
 */
const page = ( { hash, path, server = SERVERS[ 0 ], ...measures } ) => ( {
	...UNMEASURED,
	page_hash: `${ hash }0`,
	page: `${ server }${ path }`,
	server,
	shapes: 1,
	hash,
	url: `https://${ server }${ path }`,
	last_updated: NOW_MS / 1000 - 75,
	...measures,
} );

/** The rows `urls` lists. */
export const URL_ROWS = [
	page( {
		hash: 'a17e',
		path: '/piwakawaka-7915/',
		count: 137,
		count_2xx: 120,
		count_4xx: 17,
		avg_ms: 212,
		min_ms: 31,
		max_ms: 904,
		avg_peak_mb: 6.5,
	} ),
	page( {
		hash: 'b28f',
		path: '/ruru-7916/',
		server: SERVERS[ 1 ],
		count: 1,
		count_2xx: 1,
		avg_ms: 88,
		min_ms: 88,
		max_ms: 88,
		avg_peak_mb: 3.5,
	} ),
];

/** What `urls` answers: the rows and the set's own totals. */
export const URLS = {
	as_of: NOW_MS / 1000,
	data: URL_ROWS,
	rows: 2,
	totals: {
		urls: 2,
		pages: 2,
		requests: 138,
		errors: 17,
		avg_ms: 211.4,
		error_rate: 0.1232,
		p50_ms: 140,
		p95_ms: 700,
		p99_ms: 880,
		requests_per_second: 0.46,
		avg_peak_mb: 6.4,
	},
	slowest: [ URL_ROWS[ 0 ] ],
	filters: {
		bucket: '',
		filter: [],
		search: '',
		server: '',
		page: '',
		include_workers: false,
	},
	limit: 100,
	offset: 0,
	available: true,
};

/** The aggregate chart's series, by server. */
export const CHART = seriesWire( 'server', SERIES_MEASURES, {
	'2026-09-29-14-30': {
		[ SERVERS[ 0 ] ]: [ 61, 12200, 390, 61 ],
		[ SERVERS[ 1 ] ]: [ 9, 790, 31, 9 ],
	},
	'2026-09-29-14-35': {
		[ SERVERS[ 0 ] ]: [ 76, 16800, 480, 76 ],
		[ SERVERS[ 1 ] ]: [ 4, 360, 14, 4 ],
	},
} );

/** The category chart's series. */
export const CATEGORIES = {
	...seriesWire( 'category', CATEGORY_MEASURES, {
		'2026-09-29-14-30': { db: [ 2900, 61 ], hooks: [ 1240, 300 ] },
		'2026-09-29-14-35': { db: [ 3300, 76 ], hooks: [ 1520, 380 ] },
	} ),
	source: 'timings',
	table: 'timings',
};

/**
 * The value of a `--name=` token among a command's arguments.
 *
 * @param {string[]} args The arguments.
 * @param {string}   name The option.
 * @return {?string} Its value; null when absent.
 */
export const option = ( args, name ) => {
	const token = ( args ?? [] ).find( ( one ) =>
		one.startsWith( `--${ name }=` )
	);
	return token ? token.slice( name.length + 3 ) : null;
};

/**
 * Every `--filter=` value among a command's arguments.
 *
 * @param {string[]} args The arguments.
 * @return {string[]} The filters.
 */
export const filtersIn = ( args ) =>
	( args ?? [] )
		.filter( ( one ) => one.startsWith( '--filter=' ) )
		.map( ( one ) => one.slice( 9 ) );

/**
 * The seeded answer to one command, by its name and, for `query`, its
 * source; undefined for a command this server does not answer.
 *
 * @param {Array} m A posted command Message.
 * @return {*} The answer.
 */
export function replyFor( m ) {
	const { name, arguments: args = [] } = m[ VALUE ] ?? {};
	if ( 'query' === name ) {
		return 'timings' === args[ 0 ] ? CATEGORIES : CHART;
	}
	return { overview: OVERVIEW, urls: URLS }[ name ];
}

/**
 * The commands a wire carried, as `{ name, args }`.
 *
 * @param {{batches: Array<Array<Array>>}} wire The fake wire.
 * @param {string}                         name The command.
 * @return {Array<string[]>} Each one's arguments, oldest first.
 */
export const sentOn = ( wire, name ) =>
	wire.batches
		.flat()
		.filter( ( m ) => name === m[ VALUE ]?.name )
		.map( ( m ) => m[ VALUE ].arguments ?? [] );

/** The request the URL window lists and the request window opens. */
export const RID = 'rid-kokako-7921';

/** What `dump_url` answers for the first row's URL. */
export const DUMP_URL = {
	stats: urlStats( {
		url: URL_ROWS[ 0 ].url,
		count: 3,
		requests_per_second: 0.07,
		errors: 1,
		error_rate: 0.3333,
		avg_ms: 212,
		p50_ms: 140,
		p95_ms: 700,
		p99_ms: 880,
		avg_peak_mb: 6.5,
	} ),
	requests_capped: false,
	flame_cut: false,
	requests: [
		listedRequest( {
			rid: RID,
			timestamp: NOW_MS / 1000 - 300,
			method: 'GET',
			status_code: 200,
			error_status: '-',
			duration_ms: 904,
			peak_mb: 7.5,
		} ),
		listedRequest( {
			rid: 'rid-hoiho-7922',
			timestamp: NOW_MS / 1000 - 200,
			method: 'POST',
			status_code: 500,
			error_status: 'F',
			duration_ms: 31,
			peak_mb: 5.5,
		} ),
	],
	aggregate_flame: {
		name: 'root',
		value: 212,
		children: [ { name: 'hooks', value: 140, children: [] } ],
	},
	aggregate_profiles: leaderboard(
		{
			db: { time: 95.1, count: 3, samples: 3 },
			hooks: { time: 40.5, count: 7, samples: 3 },
		},
		{ total_time: 135.6, count: 3 }
	),
	aggregate_owners: [
		{
			owner: 'plugin:heron-7923',
			ms_per_request: 187.5,
			share: 0.424,
			calls_per_request: 41,
		},
	],
};

/**
 * A `dump_url` answer: its stats, with the lists and lookups
 * `dump_url` always adds, none found, each overridable.
 *
 * @param {Object} stats  The stats it answers.
 * @param {Object} fields Any other field it names.
 * @return {Object} The answer.
 */
export const dumpedUrl = ( stats, fields = {} ) => ( {
	stats: urlStats( stats ),
	requests: [],
	requests_capped: false,
	aggregate_flame: null,
	flame_cut: false,
	aggregate_profiles: null,
	aggregate_owners: [],
	...fields,
} );

/**
 * A request record as `dump_request` answers it: the record, with the
 * fields `load_request()` and `Findings` always add, each overridable.
 *
 * @param {Object} record The stored record, and any added field it names.
 * @return {Object} The answer.
 */
export const dumpedRequest = ( record ) => ( {
	url_hash: 'a17e',
	flame_cut: false,
	findings: [],
	caveat: 'The logger times ONLY the hooks the rule names.',
	owners: [],
	...record,
} );

/** What `dump_request` answers for `RID`. */
export const DUMP_REQUEST = dumpedRequest( {
	request_url: '/piwakawaka-7915/?kea=7924',
	request_method: 'GET',
	timestamp: NOW_MS / 1000 - 300,
	duration_ms: 904,
	peak_mb: 7.5,
	status_code: 200,
	error_status: 'T',
	profiles: {
		db: { time: 95.1, count: 3 },
		hooks: { time: 40.5, count: 7 },
	},
	owners: [
		{
			owner: 'plugin:heron-7923',
			ms: 187.5,
			share: 0.424,
			calls: 41,
		},
	],
	findings: [],
	entries: [
		{ n: 1, k: 'process (start)', m: 'kea 7925', ts: NOW_MS / 1000 - 300 },
		{ n: 2, k: 'init (start)', ts: NOW_MS / 1000 - 299.9 },
		{ n: 3, k: 'init (complete)', ts: NOW_MS / 1000 - 299.5 },
		{
			n: 4,
			k: 'process (complete)',
			m: '(904ms)',
			ts: NOW_MS / 1000 - 299.1,
		},
	],
	flame_data: {
		name: 'root',
		value: 904,
		children: [ { name: 'init', value: 400, n: 2, children: [] } ],
	},
} );

/**
 * The seeded answer to a command the URL and request windows send, else
 * what `replyFor()` answers; the ruleset names no rule, so the window
 * offers one.
 *
 * @param {Array} m A posted command Message.
 * @return {*} The answer.
 */
export function windowReplyFor( m ) {
	const { name } = m[ VALUE ] ?? {};
	return (
		{
			dump_url: DUMP_URL,
			dump_request: DUMP_REQUEST,
			search_requests: { rid: RID, url_hash: 'a17e' },
			dump: { rules: [] },
		}[ name ] ?? replyFor( m )
	);
}
