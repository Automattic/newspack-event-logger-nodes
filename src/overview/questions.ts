/**
 * The questions the Performance page's sources ask the `performance` CI, each
 * a pure function from a source's params to its command tokens: the
 * overview, a URL-table page or an expanded page's shapes, a chart's series,
 * a category chart's totals, the URL window's `dump_url` and a request's
 * `dump_request`; and the `urls` command's answer, which its two sources and
 * the URL table both read, each listing by the guard of the rows it holds.
 */

import { formatCommandArgs } from '@newspack-nodes/runtime';
import {
	arrayOf,
	isBoolean,
	isNumber,
	isString,
	nullable,
	shaped,
} from '@newspack-nodes/runtime/guards';
import type { Fields, Guard } from '@newspack-nodes/runtime/guards';
import { chartDims, chipParts, filterTokens } from './chartSlots';
import { subjectArgs } from './detailSubject';
import type { SubjectKey } from './detailSubject';
import {
	CATEGORY_MEASURES,
	CHART_TOP,
	SERIES_MEASURES,
	SHAPES_PER_ASK,
	isStrings,
} from './constants';

/** The rows one `urls` ask for the table lists: `UrlTable`'s page size. */
export const URLS_PER_ASK = 100;

/** Where a question asks: a server, and the URL window's subject if any. */
interface ScopeParams {
	/** Server scope; '' means every server. */
	server: string;
	/** The URL window's `{ field, hash }`. */
	subject?: SubjectKey | null;
}

/** The `urls` command's question, less where in the list it reads. */
export type UrlsQuestion = {
	/** Server scope; '' means every server. */
	server: string;
	/** The chart's chips, each `field=value`. */
	chips: string[];
	/** The bucket selection's spelling; '' for none. */
	buckets: string;
	/** Sort field. */
	sort: string;
	/** Sort direction. */
	order: string;
	/** Whole-word URL search; '' for none. */
	q: string;
	/** Whether worker traffic counts. */
	workers: boolean;
};

/** The table's question: the `urls` question at a 1-based table page. */
export type UrlsParams = UrlsQuestion & {
	paged: number;
	/** Absent, or undefined: a table page names no expanded page. */
	page?: undefined;
};

/** An expanded page's question: the page by hash, from its first shape. */
interface ShapesParams extends UrlsQuestion {
	page: string;
	offset: number;
}

/**
 * The `--filter=` values a chart asks under: its scope's, unless a chip names
 * the same field, then its chips'. A chip on `worker`, negated or not,
 * therefore replaces the Overview's `worker=0` rather than widening it.
 *
 * @param scope Field => the values the scope asks.
 * @param chips The chips, each `field=value` or `field!=value`.
 * @return Each filter as `field=value`.
 */
const filtersOf = (
	scope: Record< string, string[] >,
	chips: string[]
): string[] => {
	const chipped = new Set( chips.map( ( chip ) => chipParts( chip ).field ) );
	return [
		...Object.entries( scope )
			.filter( ( [ field ] ) => ! chipped.has( field ) )
			.flatMap( ( [ field, values ] ) =>
				values.map( ( value ) => `${ field }=${ value }` )
			),
		...chips,
	];
};

/**
 * A chart's `query` tokens: its source, the bucket axis and its dimensions
 * as the group, each filter and measure as its own token, and the top
 * `CHART_TOP` tuples by `topBy`.
 *
 * @param source   `requests` or `timings`.
 * @param dims     The non-time fields it groups by.
 * @param filters  Each filter as `field=value`.
 * @param measures What each row measures.
 * @param topBy    The measure the tuples rank by.
 * @return The command token array.
 */
const queryArgs = (
	source: string,
	dims: string[],
	filters: string[],
	measures: string[],
	topBy: string
): string[] => [
	...formatCommandArgs( [ source, 'bucket', ...dims ], {
		top: CHART_TOP,
		top_by: topBy,
	} ),
	...filterTokens( filters ),
	...measures.map( ( measure ) => `--measure=${ measure }` ),
];

/**
 * The scope a chart asks under. A site chart asks no worker request, a
 * subject's chart its URL or page with worker traffic counted as `dump_url`
 * counts it, and either the server's alone under a server filter.
 *
 * @param params The source's params.
 * @return Field => values.
 */
const scopeOf = ( {
	server,
	subject = null,
}: ScopeParams ): Record< string, string[] > => ( {
	...( subject
		? { [ subject.field ]: [ subject.hash ] }
		: { worker: [ '0' ] } ),
	...( server ? { server: [ server ] } : {} ),
} );

/**
 * A request chart's question: its dimensions' series by request count.
 *
 * @param params The source's params.
 * @return The command token array.
 */
export const chartArgs = (
	params: ScopeParams & {
		/** Its first dimension. */
		breakdown: string;
		/** Its second; '' for none. */
		then: string;
		/** Its chips. */
		chips: string[];
	}
): string[] =>
	queryArgs(
		'requests',
		chartDims( { breakdown: params.breakdown, thenBy: params.then } ),
		filtersOf( scopeOf( params ), params.chips ),
		SERIES_MEASURES,
		'count'
	);

/**
 * A category chart's question: each category's own total row by bucket —
 * the row whose `entry` is empty — the dearest first.
 *
 * @param params The source's params: its `server` and `subject`.
 * @return The command token array.
 */
export const categoryArgs = ( params: ScopeParams ): string[] =>
	queryArgs(
		'timings',
		[ 'category' ],
		filtersOf( { ...scopeOf( params ), entry: [ '' ] }, [] ),
		CATEGORY_MEASURES,
		'ms'
	);

/**
 * The `overview` args: the server the totals and the leaderboard scope to.
 *
 * @param params The source's params.
 * @return The command token array.
 */
export const overviewArgs = ( {
	server,
}: Omit< ScopeParams, 'subject' > ): string[] =>
	formatCommandArgs( [], server ? { server } : {} );

/**
 * The `urls` args. One command answers for the table and for the headline
 * totals the stats read from it, so the scope reaches both or the two
 * contradict each other. A table page asks `URLS_PER_ASK` rows from its
 * `paged`; an expanded page's shapes name the page by `--page` and ask
 * `SHAPES_PER_ASK` from the `offset` its window stands at.
 *
 * `include_workers` widens a set the command excludes by default, because a
 * long-running job would otherwise dominate every average on the page;
 * `bucket` narrows to a selection of five-minute buckets by its spelling;
 * the chips narrow it too, one `--filter=` each, so the table and its
 * totals describe the traffic the chart draws.
 *
 * @param params The source's params.
 * @return The command token array.
 */
export function urlsArgs( params: UrlsParams | ShapesParams ): string[] {
	const shapes = undefined !== params.page;
	const offset = shapes ? params.offset : ( params.paged - 1 ) * URLS_PER_ASK;
	const options: Record< string, string | number > = {};
	if ( shapes ) {
		options.page = params.page;
	}
	options.sort = params.sort;
	options.order = params.order;
	options.limit = shapes ? SHAPES_PER_ASK : URLS_PER_ASK;
	if ( offset ) {
		options.offset = offset;
	}
	if ( params.q ) {
		options.search = params.q;
	}
	if ( params.server ) {
		options.server = params.server;
	}
	if ( params.workers ) {
		options.include_workers = '1';
	}
	if ( params.buckets ) {
		options.bucket = params.buckets;
	}
	return [
		...formatCommandArgs( [], options ),
		...filterTokens( params.chips ),
	];
}

/**
 * A listed row's measures, `measured()`: each mean and extreme null where
 * nothing was measured.
 */
export interface UrlMeasures {
	count: number;
	timed_count: number;
	count_2xx: number;
	count_3xx: number;
	count_4xx: number;
	count_5xx: number;
	errors: number;
	sum_ms: number;
	min_ms: number | null;
	max_ms: number | null;
	sum_peak_mb: number;
	max_peak_mb: number | null;
	worker: boolean;
	last_updated: number;
	avg_ms: number | null;
	avg_peak_mb: number | null;
}

/**
 * A page row, `page_rows()`: `hash` names its one URL, null where it folds
 * several.
 */
export type PageRow = {
	page_hash: string;
	page: string;
	server: string;
	shapes: number;
	hash: string | null;
	url: string;
} & UrlMeasures;

/** A URL row of one page's listing, `url_rows()`. */
export type UrlRow = { hash: string; url: string } & UrlMeasures;

/**
 * The `urls` command's answer, `url_reply()`, less `limit`, which this
 * page's own args set: its rows, the set's totals, null where the stats did
 * not open, and the set as applied.
 */
export interface UrlsAnswer< Row extends UrlMeasures = PageRow > {
	as_of: number;
	data: Row[];
	rows: number;
	totals: {
		urls: number;
		pages: number;
		requests: number;
		avg_ms: number | null;
		avg_peak_mb: number | null;
		requests_per_second: number;
		errors: number;
	} | null;
	slowest: Row[];
	filters: {
		server: string;
		page: string;
		search: string;
		filter: string[];
		include_workers: boolean;
		bucket: string;
	};
	offset: number;
	available: boolean;
}

/** A `urls` source's model: its answer, or null for none. */
export interface UrlsModel< Row extends UrlMeasures = PageRow > {
	data: UrlsAnswer< Row > | null;
}

/** The measures every listed row carries, each of its kind. */
const MEASURES: Fields< UrlMeasures > = {
	count: isNumber,
	timed_count: isNumber,
	count_2xx: isNumber,
	count_3xx: isNumber,
	count_4xx: isNumber,
	count_5xx: isNumber,
	errors: isNumber,
	sum_ms: isNumber,
	min_ms: nullable( isNumber ),
	max_ms: nullable( isNumber ),
	sum_peak_mb: isNumber,
	max_peak_mb: nullable( isNumber ),
	worker: isBoolean,
	last_updated: isNumber,
	avg_ms: nullable( isNumber ),
	avg_peak_mb: nullable( isNumber ),
};

/** A listing's totals, whatever rows it holds. */
const isTotals = shaped< NonNullable< UrlsAnswer[ 'totals' ] > >( {
	urls: isNumber,
	pages: isNumber,
	requests: isNumber,
	avg_ms: nullable( isNumber ),
	avg_peak_mb: nullable( isNumber ),
	requests_per_second: isNumber,
	errors: isNumber,
} );

/** The set a listing applied. */
const isFilters = shaped< UrlsAnswer[ 'filters' ] >( {
	server: isString,
	page: isString,
	search: isString,
	filter: isStrings,
	include_workers: isBoolean,
	bucket: isString,
} );

/**
 * @param isRow The guard of each row the listing holds.
 * @return The guard of a `urls` source's model listing those rows.
 */
const urlsModel = < Row extends UrlMeasures >(
	isRow: Guard< Row >
): Guard< UrlsModel< Row > > =>
	shaped< UrlsModel< Row > >( {
		data: nullable(
			shaped< UrlsAnswer< Row > >( {
				as_of: isNumber,
				data: arrayOf( isRow ),
				rows: isNumber,
				totals: nullable( isTotals ),
				slowest: arrayOf( isRow ),
				filters: isFilters,
				offset: isNumber,
				available: isBoolean,
			} )
		),
	} );

/** `eln/urls`'s model: the pages, which the table asks without `--page`. */
export const isPageListModel = urlsModel(
	shaped< PageRow >( {
		page_hash: isString,
		page: isString,
		server: isString,
		shapes: isNumber,
		hash: nullable( isString ),
		url: isString,
		...MEASURES,
	} )
);

/** `eln/url-shapes`'s model: one page's URLs, asked under `--page`. */
export const isShapeListModel = urlsModel(
	shaped< UrlRow >( { hash: isString, url: isString, ...MEASURES } )
);

/**
 * `dump_url` args for the open window: its subject, the server filter its row
 * was scoped by, and the window's own bucket selection and chips.
 *
 * @param params The source's params.
 * @return The command token array.
 */
export function detailArgs( {
	subject,
	server,
	buckets,
	chips,
}: {
	/** The window's `{ field, hash }`. */
	subject: SubjectKey;
	/** Server scope; '' means every server. */
	server: string;
	/** The window's bucket selection; '' for none. */
	buckets: string;
	/** The window chart's chips. */
	chips: string[];
} ): string[] {
	const options: Record< string, string > = {};
	if ( server ) {
		options.server = server;
	}
	if ( buckets ) {
		options.bucket = buckets;
	}
	return [ ...subjectArgs( subject, options ), ...filterTokens( chips ) ];
}

/**
 * Whether a URL or page hash may go out as a `dump_url` token. A selection
 * arrives from a deep link as readily as from a clicked row, so it is user
 * input, and one that fails here shows the window's error instead.
 *
 * @param h The candidate hash.
 * @return Whether it is a hex string.
 */
export const isValidHash = ( h: unknown ): h is string =>
	'string' === typeof h && /^[a-f0-9]+$/.test( h );

/**
 * Whether a request id may go out as a `dump_request` token, on the same
 * reasoning as `isValidHash`.
 *
 * @param r The candidate rid.
 * @return Whether it is alphanumeric with `_` and `-`.
 */
export const isValidRequestId = ( r: unknown ): r is string =>
	'string' === typeof r && /^[a-zA-Z0-9_-]+$/.test( r );
