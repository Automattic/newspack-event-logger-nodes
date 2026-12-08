/**
 * The Performance page's page state, its sources and the blocks its layout
 * is composed of, for both the page bundle and its layout editor, which each
 * import this module, so each bundle declares what it reads.
 *
 * Page state is what several blocks read and some write, each key under the
 * query param it always had: the filters `server`, `chips` and `buckets`,
 * which narrow the charts, the URL table and the totals; the chart's
 * `metric`, `breakdown` and `then`; the URL table's `sort`, `order`, `q`,
 * `workers` and `paged`; the window's subject, `url` or `page_hash`, and its
 * `request`, each a Back entry; the URL window's own narrowing and chart,
 * `url_buckets`, `url_chips`, `url_metric`, `url_breakdown` and `url_then`,
 * each under its `url_` param; and the cadence every poll asks at,
 * `refresh`, which a first visit reads from the choice the browser kept.
 * The list's order, `?url_sort=` and `?url_order=`, is the page's own,
 * which it keeps off the bar while the window is shut.
 *
 * Five polls answer the page, in the `overview` group, at that cadence:
 * `eln/overview`, the site's servers, leaderboard and owners; `eln/urls`,
 * one page of the URL table, with the set's own totals, which the headline
 * stats show from the table's one fetch under a caption naming the stats
 * window the server localized; `eln/url-shapes`, one expanded page's shapes;
 * `eln/chart`, a chart's series by its dimensions; and `eln/categories`, the
 * category charts' totals. Three polls in the `url` group answer the URL
 * window at the same cadence: `eln/url-detail`, keyed by its subject and its
 * own narrowing, and its two charts, `eln/url-chart` and `eln/url-categories`;
 * each keeps nothing of another subject. A command answers the request
 * window, `eln/request-detail`, keyed by its request. Each window source
 * declares the page state it is read with, so any block on a window's layout
 * reads it as the window's own blocks do. A key naming nothing a command may
 * carry asks nothing. Every stats poll asks once however long
 * its answer takes, a chipped page answering in tens of seconds, and the
 * poll that retires the ask asks again.
 */

import { __, sprintf } from '@wordpress/i18n';
import { formatCommandArgs } from '@newspack-nodes/runtime';
import {
	anyValue,
	arrayOf,
	isBoolean,
	isNumber,
	isRecord,
	isString,
	nullable,
	oneOf,
	optional,
	recordOf,
	shaped,
} from '@newspack-nodes/runtime/guards';
import { definePageState } from '@newspack-nodes/shared/composition/page/pageState';
import { registerSource } from '@newspack-nodes/shared/sources';
import { readStorage } from '@newspack-nodes/shared/utils/storage';
import { formatGroupedCount } from '@newspack-nodes/shared/utils/formatters';
import { serverName } from '../log-table/urlIdentity';
import { chipRefusal, chipsOf } from './components/BreakdownControls';
import { linkedSubject } from './detailSubject';
import { thenUnder, windowSpan } from './chartSlots';
import { ADMITTED_VIEWS } from '../admittedBlocks';
import { composedPage } from '../composedPageData';
import {
	CHART_BREAKDOWN_OPTIONS,
	CHART_METRIC_OPTIONS,
	DASHBOARD_REFRESH_OPTIONS,
	DEFAULT_CHART_BREAKDOWN,
	DEFAULT_CHART_METRIC,
	FILTER_FIELD_OPTIONS,
	GROUPS,
	SCOPED_BREAKDOWN_OPTIONS,
	SORT_ORDERS,
	SUBJECT_CHIP_OPTIONS,
	isStrings,
	wholeMs,
} from './constants';
import {
	categoryArgs,
	chartArgs,
	detailArgs,
	isPageListModel,
	isShapeListModel,
	isValidRequestId,
	overviewArgs,
	urlsArgs,
} from './questions';
import type { UrlsAnswer, UrlsModel } from './questions';
import { isRequestDetail } from './requestDetail';
import breakdownBar from './blocks/breakdown-bar';
import aggregateChart from './blocks/aggregate-chart';
import categoryChart from './blocks/category-chart';
import profile from './blocks/profile';
import urlTable from './blocks/url-table';
import { URL_WINDOW_VIEWS } from './blocks/url-window';
import { REQUEST_WINDOW_VIEWS } from './blocks/request-window';
import { windowSubject } from './blocks/windowQuestions';
import type { WindowParams } from './blocks/windowQuestions';
import { getQueryParam } from '@newspack-nodes/shared/utils/queryParams';
import { SORT_FIELDS } from './UrlTable';
import type { CompositionViews } from '@newspack-nodes/shared/composition/CompositionView';
import type { FlameNode } from './FlameGraph';
import type { SubjectKey } from './detailSubject';
import type {
	PollSource,
	ValueField,
} from '@newspack-nodes/shared/sources/registry';

/** The server CI every command this page sends goes to. */
export const SERVER = 'performance';

/** The ruleset CI the window's "Log this URL" editor reads and writes. */
export const RULES_CI = 'rules';

/** The localStorage key the chosen cadence outlives the page under. */
export const REFRESH_KEY = 'event-logger-refresh-interval';

/** The cadence a first visit polls at. */
const DEFAULT_REFRESH_MS = '15000';

/** No filter chips: one array, so an unset chip list never re-asks. */
export const NO_CHIPS: string[] = [];

/** The URL table's question until someone moves a control. */
const URL_PARAMS = {
	sort: isString,
	order: isString,
	q: isString,
	workers: isBoolean,
};

/** The filters that narrow the charts, the URL table and the totals. */
const FILTERS = { server: isString, chips: isStrings, buckets: isString };

/**
 * @param options An option list.
 * @return Every value it offers.
 */
const valuesOf = ( options: Array< { value: string } > ): string[] =>
	options.map( ( option ) => option.value );

/** Every dimension the chart offers. */
const BREAKDOWNS = valuesOf( CHART_BREAKDOWN_OPTIONS );

/** Every dimension the URL window's chart offers: a URL names its host. */
const WINDOW_BREAKDOWNS = valuesOf( SCOPED_BREAKDOWN_OPTIONS );

/** Every metric a chart plots. */
const METRICS = valuesOf( CHART_METRIC_OPTIONS );

/** The URL window chart's first dimension until someone changes it. */
export const WINDOW_BREAKDOWN = 'status_class';

/**
 * A chart's Then by parse: none where it repeats the Breakdown the bar names
 * under `breakdownKey`, read over the dimensions it offers, else `fallback`,
 * so a link holding both reads it as none before any chart asks.
 *
 * @param values       The dimensions it offers.
 * @param fallback     Its Breakdown otherwise.
 * @param breakdownKey The param its Breakdown is linked under.
 * @return The parse.
 */
const thenParse =
	(
		values: string[],
		fallback: string,
		breakdownKey: string
	): ( ( raw: string ) => string ) =>
	( raw ) => {
		const linked = getQueryParam( breakdownKey ) ?? '';
		return thenUnder( values.includes( linked ) ? linked : fallback, raw );
	};

/**
 * Chips kept where `chipRefusal()` takes them under `options`, each once.
 *
 * @param raw     Every chip, each `field=value`.
 * @param options The fields a chip may name.
 * @return The chips kept, or `NO_CHIPS` for none.
 */
const keptChips = (
	raw: string[],
	options: Array< { label: string; value: string } >
): string[] => {
	const kept = chipsOf(
		raw.filter( ( chip ) => null === chipRefusal( chip, options ) )
	);
	return kept.length ? kept : NO_CHIPS;
};

/**
 * A URL table page: safe, or `1e21` reaches the wire as an exponent the
 * command refuses.
 *
 * @param value A value.
 * @return Whether it is a 1-based table page.
 */
const isPaged = ( value: unknown ): value is number =>
	Number.isSafeInteger( value ) && isNumber( value ) && value > 0;

export const { usePageState } = definePageState( {
	server: {
		default: '',
		is: isString,
		query: 'server',
		parse: serverName,
	},
	chips: {
		default: NO_CHIPS,
		is: isStrings,
		query: 'chip',
		parse: ( raw ) => keptChips( raw, FILTER_FIELD_OPTIONS ),
	},
	buckets: { default: '', is: isString, query: 'bucket' },
	metric: {
		default: DEFAULT_CHART_METRIC,
		is: oneOf( ...METRICS ),
		query: 'metric',
	},
	breakdown: {
		default: DEFAULT_CHART_BREAKDOWN,
		is: oneOf( ...BREAKDOWNS ),
		query: 'breakdown',
	},
	then: {
		default: '',
		is: oneOf( '', ...BREAKDOWNS ),
		query: 'then',
		parse: thenParse( BREAKDOWNS, DEFAULT_CHART_BREAKDOWN, 'breakdown' ),
	},
	sort: {
		default: 'count',
		is: oneOf( ...SORT_FIELDS ),
		query: 'sort',
	},
	order: { default: 'desc', is: oneOf( ...SORT_ORDERS ), query: 'order' },
	q: { default: '', is: isString, query: 'q' },
	workers: {
		default: false,
		is: isBoolean,
		query: 'workers',
		parse: ( raw ) => '1' === raw,
		format: () => '1',
	},
	paged: { default: 1, is: isPaged, query: 'paged', parse: Number },
	url: { default: '', is: isString, query: 'url', push: true },
	page_hash: { default: '', is: isString, query: 'page_hash', push: true },
	request: {
		default: '',
		is: isString,
		query: 'request',
		push: true,
		// Echoed into the bar and sent to the server, so only the id alphabet.
		parse: ( raw ) => ( isValidRequestId( raw ) ? raw : '' ),
	},
	url_buckets: { default: '', is: isString, query: 'url_bucket' },
	// Judged by the field a linked subject keys on; a write may land first.
	url_chips: {
		default: NO_CHIPS,
		is: isStrings,
		query: 'url_chip',
		parse: ( raw ) => {
			const subject = linkedSubject();
			return keptChips(
				raw,
				subject
					? SUBJECT_CHIP_OPTIONS[ subject.field ]
					: FILTER_FIELD_OPTIONS
			);
		},
	},
	url_metric: {
		default: DEFAULT_CHART_METRIC,
		is: oneOf( ...METRICS ),
		query: 'url_metric',
	},
	url_breakdown: {
		default: WINDOW_BREAKDOWN,
		is: oneOf( ...WINDOW_BREAKDOWNS ),
		query: 'url_breakdown',
	},
	url_then: {
		default: '',
		is: oneOf( '', ...WINDOW_BREAKDOWNS ),
		query: 'url_then',
		parse: thenParse(
			WINDOW_BREAKDOWNS,
			WINDOW_BREAKDOWN,
			'url_breakdown'
		),
	},
	refresh: {
		default:
			DASHBOARD_REFRESH_OPTIONS.find(
				( option ) => option.value === readStorage( REFRESH_KEY )
			)?.value ?? DEFAULT_REFRESH_MS,
		is: oneOf( ...valuesOf( DASHBOARD_REFRESH_OPTIONS ) ),
	},
} );

/** A key the page's state declares. */
type PageKey = Parameters< typeof usePageState >[ 0 ];

/** A key's value, as its guard reads it, and its setter. */
export type PageSlot< K extends PageKey > = ReturnType<
	typeof usePageState< K >
>;

/**
 * A rate in requests a second.
 *
 * @param n The rate.
 * @return It, to two places.
 */
const perSecond = ( n: number ): string => n.toFixed( 2 );

/**
 * A peak in megabytes.
 *
 * @param n The peak.
 * @return It, to one place, with its unit.
 */
const megabytes = ( n: number ): string => `${ n.toFixed( 1 ) }MB`;

/**
 * Peak memory shows only where the install samples it.
 *
 * @param n The peak.
 * @return Whether it was sampled.
 */
const sampled = ( n: number | null ): boolean => null !== n && n > 0;

/**
 * A poll's answer whole, in an envelope, because an answer that is null is
 * still an answer, which a block shows as empty rather than as loading. The
 * poll's model guard then reads it, and refuses one misshapen.
 *
 * @param answer The command's answer.
 * @return Its envelope.
 */
const answered = ( answer: unknown ) => ( { data: answer ?? null } );

/**
 * The `query` command's answer, `answer_query()`: each row positional in
 * `columns` order, its buckets spelled as keys, and the selection it read.
 *
 * PHP sends a `filter` naming no field as `[]`.
 */
export interface QueryAnswer {
	as_of: number;
	source: string;
	table: string;
	columns: string[];
	rows: Array< Array< unknown > >;
	groups: number | null;
	available: boolean;
	filters: {
		filter: Record< string, string[] > | [];
		bucket: string;
		search: string;
	};
}

/**
 * What `eln/chart`, `eln/categories`, `eln/url-chart` and
 * `eln/url-categories` show: their `query` answer, `answered`.
 */
export interface ChartModel {
	data: QueryAnswer | null;
}

/**
 * One category of a leaderboard, `leaderboard_of()`: its per-request means,
 * null without a profiled request, and each entry as `[ms, calls, samples]`.
 * PHP sends a category with no entry's `entries` as `[]`.
 */
interface LeaderboardCategory {
	time: number | null;
	count: number | null;
	samples: number;
	entries: Record< string, [ number, number, number ] > | [];
}

/**
 * A category leaderboard, `leaderboard()`: the requests profiled, their
 * means, and each category by name, `[]` from PHP with none.
 */
export interface Leaderboard {
	count: number;
	total_time: number | null;
	avg_ms: number | null;
	categories: Record< string, LeaderboardCategory > | [];
}

/** One owner's time per request, a row of `owner_board()`. */
export interface AverageOwnerRow {
	owner: string;
	ms_per_request: number;
	share: number;
	calls_per_request: number;
}

/** Each owner's time per request, `owner_board()`. */
type OwnerBoard = AverageOwnerRow[];

/**
 * The `overview` command's answer, `answer_overview()`; `totals` is null
 * where the stats did not open.
 */
export interface OverviewAnswer {
	as_of: number;
	totals: {
		requests: number;
		timed: number;
		avg_ms: number | null;
		avg_peak_mb: number | null;
		errors: number;
		urls: number;
	} | null;
	slots: string[];
	servers: string[];
	leaderboard: Leaderboard;
	owners: OwnerBoard;
	available: boolean;
}

/** What `eln/overview` shows: its answer, `answered`. */
export interface OverviewModel {
	data: OverviewAnswer | null;
}

/**
 * One of a subject's newest requests, `url_requests()`; `duration_ms` is
 * null where it was not measured.
 */
export interface UrlRequest {
	rid: string;
	timestamp: number;
	duration_ms: number | null;
	finished_at: number;
	status_code: number | null;
	peak_mb: number;
	method: string;
	error_status: string;
}

/**
 * The `dump_url` command's answer: the subject's stats, `subject_stats()`,
 * its newest requests, the flame rebuilt from them, null where the scan
 * ran out, and its profile, null with none profiled.
 */
export interface UrlDetail {
	stats: {
		hash: string;
		url: string;
		count: number;
		avg_ms: number | null;
		min_ms: number | null;
		max_ms: number | null;
		p50_ms: number | null;
		p95_ms: number | null;
		p99_ms: number | null;
		avg_peak_mb: number | null;
		max_peak_mb: number | null;
		last_updated: number | null;
		errors: number;
		error_rate: number | null;
		requests_per_second: number;
	};
	requests: UrlRequest[];
	requests_capped: boolean;
	aggregate_flame: FlameNode | null;
	flame_cut: boolean;
	aggregate_profiles: Leaderboard | null;
	aggregate_owners: OwnerBoard;
}

/** What `eln/url-detail` shows: its answer, `answered`. */
export type UrlDetailModel = {
	data: UrlDetail | null;
};

/** One owner's time per request, as `owner_board()` lists it. */
const isOwnerRow = shaped< AverageOwnerRow >( {
	owner: isString,
	ms_per_request: isNumber,
	share: isNumber,
	calls_per_request: isNumber,
} );

/** `answer_query()`'s answer: its rows positional, under `columns`. */
const isQueryAnswer = shaped< QueryAnswer >( {
	as_of: isNumber,
	source: isString,
	table: isString,
	columns: isStrings,
	rows: arrayOf( arrayOf( anyValue ) ),
	groups: nullable( isNumber ),
	available: isBoolean,
	filters: shaped< QueryAnswer[ 'filters' ] >( {
		filter: recordOf( isStrings ),
		bucket: isString,
		search: isString,
	} ),
} );

/**
 * A guard of a tuple of `length` numbers.
 *
 * @param length How many numbers the tuple holds.
 * @return Whether a value is that tuple.
 */
const isNumbers =
	< T extends number[] >( length: T[ 'length' ] ) =>
	( value: unknown ): value is T =>
		Array.isArray( value ) &&
		length === value.length &&
		value.every( isNumber );

/** A category leaderboard, `leaderboard()`, `[]` for an empty map. */
const isLeaderboard = shaped< Leaderboard >( {
	count: isNumber,
	total_time: nullable( isNumber ),
	avg_ms: nullable( isNumber ),
	categories: recordOf(
		shaped< LeaderboardCategory >( {
			time: nullable( isNumber ),
			count: nullable( isNumber ),
			samples: isNumber,
			entries: recordOf( isNumbers< [ number, number, number ] >( 3 ) ),
		} )
	),
} );

/** `answer_overview()`'s answer. */
const isOverviewAnswer = shaped< OverviewAnswer >( {
	as_of: isNumber,
	totals: nullable(
		shaped< NonNullable< OverviewAnswer[ 'totals' ] > >( {
			requests: isNumber,
			timed: isNumber,
			avg_ms: nullable( isNumber ),
			avg_peak_mb: nullable( isNumber ),
			errors: isNumber,
			urls: isNumber,
		} )
	),
	slots: isStrings,
	servers: isStrings,
	leaderboard: isLeaderboard,
	owners: arrayOf( isOwnerRow ),
	available: isBoolean,
} );

/**
 * Whether a value is a flame node, every child one too.
 *
 * @param value A value.
 * @return Whether it is a flame.
 */
function isFlameNode( value: unknown ): value is FlameNode {
	return isFlame( value );
}

/** A flame node's fields, `display_flame()`'s and the fold's. */
const isFlame = shaped< FlameNode >( {
	name: isString,
	value: isNumber,
	children: optional( arrayOf( isFlameNode ) ),
	t: optional( nullable( isNumber ) ),
	t_end: optional( nullable( isNumber ) ),
	n: optional( nullable( isNumber ) ),
	n_end: optional( nullable( isNumber ) ),
	k: optional( isString ),
	l: optional( isString ),
	count: optional( isNumber ),
	merged: optional( isBoolean ),
	max: optional( isNumber ),
	shapes: optional( recordOf( isNumbers< [ number, number ] >( 2 ) ) ),
	i: optional( isNumber ),
	message: optional( isString ),
	spacer: optional( isBoolean ),
} );

/** `dump_url`'s answer: `subject_stats()`, `url_requests()` and the rest. */
export const isUrlDetail = shaped< UrlDetail >( {
	stats: shaped< UrlDetail[ 'stats' ] >( {
		hash: isString,
		url: isString,
		count: isNumber,
		avg_ms: nullable( isNumber ),
		min_ms: nullable( isNumber ),
		max_ms: nullable( isNumber ),
		p50_ms: nullable( isNumber ),
		p95_ms: nullable( isNumber ),
		p99_ms: nullable( isNumber ),
		avg_peak_mb: nullable( isNumber ),
		max_peak_mb: nullable( isNumber ),
		last_updated: nullable( isNumber ),
		errors: isNumber,
		error_rate: nullable( isNumber ),
		requests_per_second: isNumber,
	} ),
	requests: arrayOf(
		shaped< UrlRequest >( {
			rid: isString,
			timestamp: isNumber,
			duration_ms: nullable( isNumber ),
			finished_at: isNumber,
			status_code: nullable( isNumber ),
			peak_mb: isNumber,
			method: isString,
			error_status: isString,
		} )
	),
	requests_capped: isBoolean,
	aggregate_flame: nullable( isFlameNode ),
	flame_cut: isBoolean,
	aggregate_profiles: nullable( isLeaderboard ),
	aggregate_owners: arrayOf( isOwnerRow ),
} );

/** A chart source's model, its `query` answer. */
export const isChartModel = shaped< ChartModel >( {
	data: nullable( isQueryAnswer ),
} );

/** `eln/overview`'s model, its `overview` answer. */
export const isOverviewModel = shaped< OverviewModel >( {
	data: nullable( isOverviewAnswer ),
} );

/** `eln/url-detail`'s model, its `dump_url` answer. */
export const isUrlDetailModel = shaped< UrlDetailModel >( {
	data: nullable( isUrlDetail ),
} );

/** The params every URL window source is read with: its subject's. */
const WINDOW_PARAMS = { url: isString, page_hash: isString, server: isString };

/**
 * The subject a window's source is read for, so its model never stands in
 * for another subject's.
 *
 * @param params The params, `url` and `page_hash` among them.
 * @return `<field>:<hash>`, or '' for none a command may carry.
 */
const subjectScope = ( params: WindowParams ): string => {
	const subject = windowSubject( params );
	return subject?.valid ? `${ subject.field }:${ subject.hash }` : '';
};

/**
 * A window source's question, asking nothing without a subject.
 *
 * @param ask The question's args, from the params and the subject.
 * @return The source's args.
 */
const ofSubject =
	< P extends WindowParams >(
		ask: ( params: P, subject: SubjectKey ) => string[]
	): ( ( params: P ) => string[] | null ) =>
	( params ) => {
		const subject = windowSubject( params );
		return subject?.valid ? ask( params, subject ) : null;
	};

/** What every poll on the page declares beside its question. */
const POLL: Pick<
	PollSource,
	'kind' | 'ci' | 'intervalMs' | 'cadence' | 'retry'
> = {
	kind: 'poll',
	ci: SERVER,
	intervalMs: Number( DEFAULT_REFRESH_MS ),
	cadence: 'refresh',
	retry: false,
};

registerSource( 'eln/overview', {
	...POLL,
	label: __( 'Performance overview', 'newspack-event-logger-nodes' ),
	group: GROUPS.overview,
	command: 'overview',
	args: overviewArgs,
	transform: answered,
	params: { server: isString },
	model: isOverviewModel,
} );

/** A figure's number: absent, null, until it arrives. */
type Figure = number | null;

/** The keys of `T` holding a figure. */
type FigureKey< T > = {
	[ K in keyof T ]-?: T[ K ] extends Figure ? K : never;
}[ keyof T ];

/**
 * A figure: a number as `format` shows it, and one that has not arrived as
 * absent, because a plausible zero beside a real total reads as a
 * measurement.
 *
 * @param value  The figure, from the model.
 * @param label  The tile's caption.
 * @param format How a number shows.
 * @param shown  Whether it shows at all.
 * @return The field.
 */
const figure = < M >(
	value: ( model: M ) => Figure,
	label: string,
	format: ( n: number ) => string,
	shown?: ( n: Figure ) => boolean
): ValueField< M, Figure > => ( {
	kind: 'value',
	label,
	value,
	format: ( n ) => ( null === n ? '—' : format( n ) ),
	...( shown && { shown } ),
} );

/** The `urls` set's totals. */
type Totals = NonNullable< UrlsAnswer[ 'totals' ] >;

/**
 * A headline figure: one of the `urls` totals, under its long label.
 *
 * @param key    The total.
 * @param label  Its label.
 * @param format How it shows.
 * @param shown  Whether it shows at all.
 * @return The field.
 */
const total = (
	key: FigureKey< Totals >,
	label: string,
	format: ( n: number ) => string,
	shown?: ( n: Figure ) => boolean
) =>
	figure< UrlsModel >(
		( model ) => model.data?.totals?.[ key ] ?? null,
		label,
		format,
		shown
	);

/** What the URL table's and an expanded page's question share. */
const URLS_SOURCE = {
	...POLL,
	group: GROUPS.overview,
	command: 'urls',
	args: urlsArgs,
	// The envelope less `limit`, which this page's own args set.
	transform: ( answer: unknown ) =>
		answered(
			isRecord( answer )
				? Object.fromEntries(
						Object.entries( answer ).filter(
							( [ key ] ) => 'limit' !== key
						)
				  )
				: answer
		),
};

registerSource( 'eln/urls', {
	...URLS_SOURCE,
	label: __( 'Pages', 'newspack-event-logger-nodes' ),
	params: { ...FILTERS, ...URL_PARAMS, paged: isPaged },
	model: isPageListModel,
	caption: () => {
		const { window: buckets } = composedPage();
		if ( 'number' !== typeof buckets ) {
			return buckets?.error ?? '';
		}
		return sprintf(
			// translators: %s: the span the window covers, e.g. 2 hours.
			__(
				'The last %s in five-minute buckets, the current one so far.',
				'newspack-event-logger-nodes'
			),
			windowSpan( buckets )
		);
	},
	fields: {
		urls: total(
			'urls',
			__( 'Unique URLs', 'newspack-event-logger-nodes' ),
			formatGroupedCount
		),
		requests: total(
			'requests',
			__( 'Total Requests', 'newspack-event-logger-nodes' ),
			formatGroupedCount
		),
		errors: total(
			'errors',
			__( 'Total Errors', 'newspack-event-logger-nodes' ),
			formatGroupedCount
		),
		avg_ms: total(
			'avg_ms',
			__( 'Avg Response', 'newspack-event-logger-nodes' ),
			wholeMs
		),
		requests_per_second: total(
			'requests_per_second',
			__( 'Req/s', 'newspack-event-logger-nodes' ),
			perSecond
		),
		avg_peak_mb: total(
			'avg_peak_mb',
			__( 'Avg Peak Memory', 'newspack-event-logger-nodes' ),
			megabytes,
			sampled
		),
	},
} );

registerSource( 'eln/url-shapes', {
	...URLS_SOURCE,
	label: __( 'Page shapes', 'newspack-event-logger-nodes' ),
	params: { ...FILTERS, ...URL_PARAMS, page: isString, offset: isNumber },
	model: isShapeListModel,
} );

/** The chart's question. */
const CHART_PARAMS = {
	server: isString,
	chips: isStrings,
	breakdown: isString,
	then: isString,
};

registerSource( 'eln/chart', {
	...POLL,
	label: __( 'Request chart', 'newspack-event-logger-nodes' ),
	group: GROUPS.overview,
	command: 'query',
	args: chartArgs,
	transform: answered,
	params: CHART_PARAMS,
	model: isChartModel,
} );

registerSource( 'eln/categories', {
	...POLL,
	label: __( 'Category chart', 'newspack-event-logger-nodes' ),
	group: GROUPS.overview,
	command: 'query',
	args: categoryArgs,
	transform: answered,
	params: { server: isString },
	model: isChartModel,
} );

/** `dump_url`'s stats. */
type UrlStats = UrlDetail[ 'stats' ];

/**
 * A URL window's header figure: one of `dump_url`'s stats, under the short
 * label the window's header reads.
 *
 * @param key    The stat.
 * @param label  Its short label.
 * @param format How it shows.
 * @param shown  Whether it shows at all.
 * @return The field.
 */
const windowFigure = (
	key: FigureKey< UrlStats >,
	label: string,
	format: ( n: number ) => string,
	shown?: ( n: Figure ) => boolean
) =>
	figure< UrlDetailModel >(
		( model ) => model.data?.stats[ key ] ?? null,
		label,
		format,
		shown
	);

registerSource( 'eln/url-detail', {
	...POLL,
	label: __( 'URL detail', 'newspack-event-logger-nodes' ),
	group: GROUPS.url,
	command: 'dump_url',
	args: ofSubject( ( params, subject ) =>
		detailArgs( {
			subject,
			server: params.server,
			buckets: params.url_buckets,
			chips: params.url_chips,
		} )
	),
	transform: answered,
	scope: subjectScope,
	params: { ...WINDOW_PARAMS, url_buckets: isString, url_chips: isStrings },
	model: isUrlDetailModel,
	fields: {
		requests_per_second: windowFigure(
			'requests_per_second',
			__( 'req/s', 'newspack-event-logger-nodes' ),
			perSecond
		),
		errors: windowFigure(
			'errors',
			__( 'errors', 'newspack-event-logger-nodes' ),
			formatGroupedCount
		),
		error_rate: windowFigure(
			'error_rate',
			__( 'err', 'newspack-event-logger-nodes' ),
			( n ) => `${ ( n * 100 ).toFixed( 2 ) }%`
		),
		avg_ms: windowFigure(
			'avg_ms',
			__( 'avg', 'newspack-event-logger-nodes' ),
			wholeMs
		),
		p50_ms: windowFigure(
			'p50_ms',
			__( 'p50', 'newspack-event-logger-nodes' ),
			wholeMs
		),
		p95_ms: windowFigure(
			'p95_ms',
			__( 'p95', 'newspack-event-logger-nodes' ),
			wholeMs
		),
		p99_ms: windowFigure(
			'p99_ms',
			__( 'p99', 'newspack-event-logger-nodes' ),
			wholeMs
		),
		avg_peak_mb: windowFigure(
			'avg_peak_mb',
			__( 'mem', 'newspack-event-logger-nodes' ),
			megabytes,
			sampled
		),
	},
} );

registerSource( 'eln/url-chart', {
	...POLL,
	label: __( 'URL request chart', 'newspack-event-logger-nodes' ),
	group: GROUPS.url,
	command: 'query',
	args: ofSubject( ( params, subject ) =>
		chartArgs( {
			subject,
			server: params.server,
			chips: params.url_chips,
			breakdown: params.url_breakdown,
			then: params.url_then,
		} )
	),
	transform: answered,
	scope: subjectScope,
	params: {
		...WINDOW_PARAMS,
		url_chips: isStrings,
		url_breakdown: isString,
		url_then: isString,
	},
	model: isChartModel,
} );

registerSource( 'eln/url-categories', {
	...POLL,
	label: __( 'URL category chart', 'newspack-event-logger-nodes' ),
	group: GROUPS.url,
	command: 'query',
	args: ofSubject( ( { server }, subject ) =>
		categoryArgs( { server, subject } )
	),
	transform: answered,
	scope: subjectScope,
	params: WINDOW_PARAMS,
	model: isChartModel,
} );

registerSource( 'eln/request-detail', {
	label: __( 'Request detail', 'newspack-event-logger-nodes' ),
	kind: 'command',
	group: GROUPS.request,
	ci: SERVER,
	command: 'dump_request',
	args: ( { request } ) =>
		isValidRequestId( request ) ? formatCommandArgs( [ request ] ) : null,
	// Each request's record stands for its own request alone.
	scope: ( { request } ) => request,
	params: { request: isString },
	model: isRequestDetail,
} );

/** Every block the Performance page and its windows may hold, by block name. */
export const BLOCK_VIEWS: CompositionViews = {
	...ADMITTED_VIEWS,
	'newspack-event-logger-nodes/breakdown-bar': breakdownBar,
	'newspack-event-logger-nodes/aggregate-chart': aggregateChart,
	'newspack-event-logger-nodes/category-chart': categoryChart,
	'newspack-event-logger-nodes/profile': profile,
	'newspack-event-logger-nodes/url-table': urlTable,
	...URL_WINDOW_VIEWS,
	...REQUEST_WINDOW_VIEWS,
};
