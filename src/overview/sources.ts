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
 * Four polls answer the page, in the `overview` group, at that cadence:
 * `eln/overview`, the site's servers, leaderboard and owners; `eln/urls`,
 * one page of the URL table or one expanded page's shapes, with the set's
 * own totals, which the headline stats show from the table's one fetch
 * under a caption naming the stats window the server localized; `eln/chart`,
 * a chart's series by its dimensions; and `eln/categories`, the category
 * charts' totals. Three polls in the `url` group answer the URL window at the
 * same cadence: `eln/url-detail`, keyed by its subject and its own
 * narrowing, and its two charts, `eln/url-chart` and `eln/url-categories`;
 * each keeps nothing of another subject. A command answers the request
 * window, `eln/request-detail`, keyed by its request. Each window source
 * declares the page state it is read with, so any block on a window's layout
 * reads it as the window's own blocks do. A key naming nothing a command may
 * carry asks nothing. Every stats poll asks once however long
 * its answer takes, a chipped page answering in tens of seconds, and the
 * poll that retires the ask asks again.
 */

import { __, sprintf } from '@wordpress/i18n';
import {
	formatCommandArgs,
	isRecord,
	isStringList,
} from '@newspack-nodes/runtime';
import { definePageState } from '@newspack-nodes/shared/composition/page/pageState';
import { registerSource } from '@newspack-nodes/shared/sources';
import { readStorage } from '@newspack-nodes/shared/utils/storage';
import { formatGroupedCount } from '@newspack-nodes/shared/utils/formatters';
import { serverName } from '../log-table/urlIdentity';
import type { ModelShape } from './hooks/useModel';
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
	wholeMs,
} from './constants';
import {
	categoryArgs,
	chartArgs,
	detailArgs,
	isChartParams,
	isDetailParams,
	isScopeParams,
	isUrlsParams,
	isValidRequestId,
	overviewArgs,
	urlsArgs,
} from './questions';
import breakdownBar from './blocks/breakdown-bar';
import aggregateChart from './blocks/aggregate-chart';
import categoryChart from './blocks/category-chart';
import profile from './blocks/profile';
import urlTable from './blocks/url-table';
import { URL_WINDOW_VIEWS } from './blocks/url-window';
import { REQUEST_WINDOW_VIEWS } from './blocks/request-window';
import { WINDOW_PARAMS, windowSubject } from './blocks/windowQuestions';
import { getQueryParam } from '@newspack-nodes/shared/utils/queryParams';
import { SORT_FIELDS } from './UrlTable';
import type { CompositionViews } from '@newspack-nodes/shared/composition/CompositionView';
import type { FlameNode } from './FlameGraph';
import type {
	FieldKind,
	PollSource,
	SourceParams,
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
export const NO_CHIPS = [];

/** The URL table's question until someone moves a control. */
const URL_PARAMS = [ 'sort', 'order', 'q', 'workers', 'paged' ];

/** The filters that narrow the charts, the URL table and the totals. */
const FILTERS = [ 'server', 'chips', 'buckets' ];

/**
 * A scalar key's param: the bar hands a list only to a key whose default is
 * one.
 *
 * @param raw The param.
 * @return It.
 */
const scalarParam = ( raw: string | string[] ): string => {
	if ( Array.isArray( raw ) ) {
		throw new Error( 'overview: a scalar key read a list' );
	}
	return raw;
};

/**
 * A list key's param.
 *
 * @param raw The param.
 * @return It.
 */
const listParam = ( raw: string | string[] ): string[] => {
	if ( ! Array.isArray( raw ) ) {
		throw new Error( 'overview: a list key read a scalar' );
	}
	return raw;
};

/**
 * A value one of `values`, else `fallback`.
 *
 * @param values   What the param may hold.
 * @param fallback What it holds otherwise.
 * @return The parse.
 */
const oneOf =
	(
		values: string[],
		fallback: string
	): ( ( raw: string | string[] ) => string ) =>
	( raw ) => {
		const value = scalarParam( raw );
		return values.includes( value ) ? value : fallback;
	};

/** Every dimension the chart offers. */
const BREAKDOWNS = CHART_BREAKDOWN_OPTIONS.map( ( option ) => option.value );

/** Every dimension the URL window's chart offers: a URL names its host. */
const WINDOW_BREAKDOWNS = SCOPED_BREAKDOWN_OPTIONS.map(
	( option ) => option.value
);

/** The URL window chart's first dimension until someone changes it. */
export const WINDOW_BREAKDOWN = 'status_class';

/**
 * A chart's Breakdown and Then by parses over the dimensions it offers: the
 * Breakdown one of them, else `fallback`; the Then by one of them, else
 * none, and none where it repeats the Breakdown the bar names under
 * `breakdownKey`, so a link holding both reads it as none before any chart
 * asks.
 *
 * @param values       The dimensions it offers.
 * @param fallback     Its Breakdown otherwise.
 * @param breakdownKey The param its Breakdown is linked under.
 * @return The parses.
 */
const chartParses = (
	values: string[],
	fallback: string,
	breakdownKey: string
): {
	breakdown: ( raw: string | string[] ) => string;
	then: ( raw: string | string[] ) => string;
} => {
	const breakdown = oneOf( values, fallback );
	const then = oneOf( values, '' );
	return {
		breakdown,
		then: ( raw ) =>
			thenUnder(
				breakdown( getQueryParam( breakdownKey ) ?? '' ),
				then( raw )
			),
	};
};

/** The page chart's Breakdown and Then by parses. */
const PAGE_CHART = chartParses(
	BREAKDOWNS,
	DEFAULT_CHART_BREAKDOWN,
	'breakdown'
);

/** The URL window chart's Breakdown and Then by parses. */
const WINDOW_CHART = chartParses(
	WINDOW_BREAKDOWNS,
	WINDOW_BREAKDOWN,
	'url_breakdown'
);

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

definePageState( {
	server: {
		default: '',
		query: 'server',
		parse: ( raw ) => serverName( scalarParam( raw ) ),
	},
	chips: {
		default: NO_CHIPS,
		query: 'chip',
		parse: ( raw ) => keptChips( listParam( raw ), FILTER_FIELD_OPTIONS ),
	},
	buckets: { default: '', query: 'bucket' },
	metric: {
		default: DEFAULT_CHART_METRIC,
		query: 'metric',
		parse: oneOf(
			CHART_METRIC_OPTIONS.map( ( option ) => option.value ),
			DEFAULT_CHART_METRIC
		),
	},
	breakdown: {
		default: DEFAULT_CHART_BREAKDOWN,
		query: 'breakdown',
		parse: PAGE_CHART.breakdown,
	},
	then: { default: '', query: 'then', parse: PAGE_CHART.then },
	sort: {
		default: 'count',
		query: 'sort',
		parse: oneOf( SORT_FIELDS, 'count' ),
	},
	order: {
		default: 'desc',
		query: 'order',
		parse: oneOf( SORT_ORDERS, 'desc' ),
	},
	q: { default: '', query: 'q' },
	workers: {
		default: false,
		query: 'workers',
		parse: ( raw ) => '1' === raw,
		format: () => '1',
	},
	paged: {
		default: 1,
		query: 'paged',
		// Safe, or `1e21` reaches the wire as an exponent the command refuses.
		parse: ( raw ) => {
			const n = Number( raw );
			return Number.isSafeInteger( n ) && n > 0 ? n : 1;
		},
	},
	url: { default: '', query: 'url', push: true },
	page_hash: { default: '', query: 'page_hash', push: true },
	request: {
		default: '',
		query: 'request',
		push: true,
		// Echoed into the bar and sent to the server, so only the id alphabet.
		parse: ( raw ) => ( isValidRequestId( raw ) ? raw : '' ),
	},
	url_buckets: { default: '', query: 'url_bucket' },
	// A linked window's chips are judged by the field its link keys on.
	url_chips: {
		default: NO_CHIPS,
		query: 'url_chip',
		parse: ( raw ) =>
			keptChips(
				listParam( raw ),
				SUBJECT_CHIP_OPTIONS[ linkedSubject()?.field ?? 'url' ]
			),
	},
	url_metric: {
		default: DEFAULT_CHART_METRIC,
		query: 'url_metric',
		parse: oneOf(
			CHART_METRIC_OPTIONS.map( ( option ) => option.value ),
			DEFAULT_CHART_METRIC
		),
	},
	url_breakdown: {
		default: WINDOW_BREAKDOWN,
		query: 'url_breakdown',
		parse: WINDOW_CHART.breakdown,
	},
	url_then: { default: '', query: 'url_then', parse: WINDOW_CHART.then },
	refresh: {
		default:
			DASHBOARD_REFRESH_OPTIONS.find(
				( option ) => option.value === readStorage( REFRESH_KEY )
			)?.value ?? DEFAULT_REFRESH_MS,
	},
} );

/**
 * A figure: a number as `format` shows it, and one that has not arrived as
 * absent, because a plausible zero beside a real total reads as a
 * measurement.
 *
 * @param label  The tile's caption.
 * @param format How a number shows.
 * @return The field.
 */
const figure = (
	label: string,
	format: ( n: number ) => string
): { label: string; kind: FieldKind; format: ( n: unknown ) => string } => ( {
	label,
	kind: 'value',
	format: ( n ) => ( 'number' === typeof n ? format( n ) : '—' ),
} );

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
const sampled = ( n: number ): boolean => n > 0;

/**
 * Each answer whole, an envelope a block reads its answer from: an answer
 * that is null is still an answer, which a block shows as empty rather than
 * as loading.
 *
 * @param answer The command's answer.
 * @return The model.
 */
const answered = ( answer: unknown ): { data: unknown } => ( {
	data: answer ?? null,
} );

/**
 * A page-state key's value, as its declaration here parses it, and its
 * setter, taking a value or an updater of the value held.
 */
export type PageSlot< T > = [ T, ( next: T | ( ( held: T ) => T ) ) => void ];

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
 * The `urls` command's answer, `url_reply()`: page rows, or one page's URL
 * rows under `--page`, the set's totals, null where the stats did not open,
 * and the set as applied.
 */
export interface UrlsAnswer {
	as_of: number;
	data: Array< PageRow | UrlRow >;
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
	slowest: Array< PageRow | UrlRow >;
	filters: {
		server: string;
		page: string;
		search: string;
		filter: string[];
		include_workers: boolean;
		bucket: string;
	};
	limit: number;
	offset: number;
	available: boolean;
}

/** The `urls` answer less `limit`, which this page's own args set. */
type UrlsReply = Omit< UrlsAnswer, 'limit' >;

/** `eln/urls`'s model, its `urls` answer less `limit`. */
export interface UrlsModel {
	data: UrlsReply | null;
}

/**
 * Whether an answer is the `urls` envelope less `limit`: its lists, counts,
 * totals and filters of their kinds, each row an object. A row's fields are
 * `url_reply()`'s contract, which `PerformanceCITest` holds.
 *
 * @param answer The command's answer, less `limit`.
 * @return Whether it is one.
 */
const isUrlsReply = ( answer: unknown ): answer is UrlsReply =>
	isRecord( answer ) &&
	Array.isArray( answer.data ) &&
	answer.data.every( isRecord ) &&
	Array.isArray( answer.slowest ) &&
	answer.slowest.every( isRecord ) &&
	'number' === typeof answer.rows &&
	'number' === typeof answer.offset &&
	( null === answer.totals || isRecord( answer.totals ) ) &&
	isRecord( answer.filters );

/**
 * Whether an answer is `answer_query()`'s: its columns named, each row a
 * list, and the selection it read.
 *
 * @param answer The command's answer.
 * @return Whether it is one.
 */
const isQueryAnswer = ( answer: unknown ): answer is QueryAnswer =>
	isRecord( answer ) &&
	isStringList( answer.columns ) &&
	Array.isArray( answer.rows ) &&
	answer.rows.every( Array.isArray ) &&
	isRecord( answer.filters ) &&
	'string' === typeof answer.filters.bucket;

/**
 * Whether an answer is `answer_overview()`'s: its names listed, its
 * leaderboard and owner rows of their kinds.
 *
 * @param answer The command's answer.
 * @return Whether it is one.
 */
const isOverviewAnswer = ( answer: unknown ): answer is OverviewAnswer =>
	isRecord( answer ) &&
	isStringList( answer.servers ) &&
	isStringList( answer.slots ) &&
	isRecord( answer.leaderboard ) &&
	Array.isArray( answer.owners ) &&
	answer.owners.every( isRecord ) &&
	( null === answer.totals || isRecord( answer.totals ) ) &&
	'boolean' === typeof answer.available;

/**
 * Whether an answer is `dump_url`'s: its stats, its request rows, and its
 * flame, profile and owners, each null or of its kind.
 *
 * @param answer The command's answer.
 * @return Whether it is one.
 */
export const isUrlDetail = ( answer: unknown ): answer is UrlDetail =>
	isRecord( answer ) &&
	isRecord( answer.stats ) &&
	Array.isArray( answer.requests ) &&
	answer.requests.every( isRecord ) &&
	'boolean' === typeof answer.requests_capped &&
	( null === answer.aggregate_flame || isRecord( answer.aggregate_flame ) ) &&
	'boolean' === typeof answer.flame_cut &&
	( null === answer.aggregate_profiles ||
		isRecord( answer.aggregate_profiles ) ) &&
	Array.isArray( answer.aggregate_owners ) &&
	answer.aggregate_owners.every( isRecord );

/**
 * The shape of an `answered` model: its answer null or passing `fits`, and
 * a refusal naming the command.
 *
 * @param fits    The answer's guard.
 * @param refusal The error a model failing it reads as.
 * @return The shape.
 */
const answeredShape = < A >(
	fits: ( answer: unknown ) => answer is A,
	refusal: () => string
): ModelShape< { data: A | null } > => ( {
	fits: ( model ): model is { data: A | null } =>
		isRecord( model ) && ( null === model.data || fits( model.data ) ),
	refusal,
} );

/** A chart source's model, its `query` answer. */
export const CHART_MODEL: ModelShape< ChartModel > = answeredShape(
	isQueryAnswer,
	() =>
		__(
			'query answered in a shape this page does not read.',
			'newspack-event-logger-nodes'
		)
);

/** `eln/overview`'s model, its `overview` answer. */
export const OVERVIEW_MODEL: ModelShape< OverviewModel > = answeredShape(
	isOverviewAnswer,
	() =>
		__(
			'overview answered in a shape this page does not read.',
			'newspack-event-logger-nodes'
		)
);

/** `eln/url-detail`'s model, its `dump_url` answer. */
export const URL_DETAIL_MODEL: ModelShape< UrlDetailModel > = answeredShape(
	isUrlDetail,
	() =>
		__(
			'dump_url answered a record this page does not read.',
			'newspack-event-logger-nodes'
		)
);

/** `eln/urls`'s model, its `urls` answer less `limit`. */
export const URLS_MODEL: ModelShape< UrlsModel > = answeredShape(
	isUrlsReply,
	() =>
		__(
			'urls answered in a shape this page does not read.',
			'newspack-event-logger-nodes'
		)
);

/**
 * The subject a window's source is read for, so its model never stands in
 * for another subject's.
 *
 * @param params The params.
 * @return `<field>:<hash>`, or '' for none a command may carry.
 */
const subjectScope = ( params: SourceParams ): string => {
	if ( ! isRecord( params ) ) {
		throw new Error( 'overview: source params malformed' );
	}
	const subject = windowSubject( params );
	return subject?.valid ? `${ subject.field }:${ subject.hash }` : '';
};

/** Whether a source's params are the params a question reads. */
type ParamsGuard< P extends object > = ( params: object ) => params is P;

/**
 * A source's args from a question over params of the shape it reads. The
 * page builds every source's params, so any other shape is a defect here.
 *
 * @param fits Whether params are the params the question reads.
 * @param ask  The question's args.
 * @return The source's args.
 */
const asked =
	< P extends object >(
		fits: ParamsGuard< P >,
		ask: ( params: P ) => string[]
	): ( ( params: SourceParams ) => string[] ) =>
	( params ) => {
		if ( ! fits( params ) ) {
			throw new Error( 'overview: source params malformed' );
		}
		return ask( params );
	};

/**
 * A window source's question, asking nothing without a subject.
 *
 * @param fits     Whether a question is the one `ask` reads.
 * @param ask      The question's args.
 * @param question The question, from the params and the subject.
 * @return The source's args.
 */
const ofSubject = < P extends object >(
	fits: ParamsGuard< P >,
	ask: ( question: P ) => string[],
	question: ( params: Record< string, unknown > ) => object
): ( ( params: SourceParams ) => string[] | null ) => {
	const args = asked( fits, ask );
	return ( params ) => {
		if ( ! isRecord( params ) ) {
			throw new Error( 'overview: source params malformed' );
		}
		const subject = windowSubject( params );
		return subject?.valid
			? args( { subject, ...question( params ) } )
			: null;
	};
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
	args: asked( isScopeParams, overviewArgs ),
	transform: answered,
	params: [ 'server' ],
} );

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
	key: string,
	label: string,
	format: ( n: number ) => string,
	shown?: ( n: number ) => boolean
) => ( {
	...figure( label, format ),
	value: ( model: unknown ) =>
		isRecord( model ) &&
		isRecord( model.data ) &&
		isRecord( model.data.totals )
			? model.data.totals[ key ]
			: undefined,
	...( shown && { shown } ),
} );

registerSource( 'eln/urls', {
	...POLL,
	label: __( 'Pages', 'newspack-event-logger-nodes' ),
	group: GROUPS.overview,
	command: 'urls',
	args: asked( isUrlsParams, urlsArgs ),
	// The envelope less `limit`, which this page's own args set.
	transform: ( answer ) =>
		answered(
			isRecord( answer )
				? Object.fromEntries(
						Object.entries( answer ).filter(
							( [ key ] ) => 'limit' !== key
						)
				  )
				: answer
		),
	params: [ ...FILTERS, ...URL_PARAMS ],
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

registerSource( 'eln/chart', {
	...POLL,
	label: __( 'Request chart', 'newspack-event-logger-nodes' ),
	group: GROUPS.overview,
	command: 'query',
	args: asked( isChartParams, chartArgs ),
	transform: answered,
} );

registerSource( 'eln/categories', {
	...POLL,
	label: __( 'Category chart', 'newspack-event-logger-nodes' ),
	group: GROUPS.overview,
	command: 'query',
	args: asked( isScopeParams, categoryArgs ),
	transform: answered,
	params: [ 'server' ],
} );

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
	key: string,
	label: string,
	format: ( n: number ) => string,
	shown?: ( n: number ) => boolean
) => ( {
	...figure( label, format ),
	value: ( model: unknown ) =>
		isRecord( model ) &&
		isRecord( model.data ) &&
		isRecord( model.data.stats )
			? model.data.stats[ key ]
			: undefined,
	...( shown && { shown } ),
} );

registerSource( 'eln/url-detail', {
	...POLL,
	label: __( 'URL detail', 'newspack-event-logger-nodes' ),
	group: GROUPS.url,
	command: 'dump_url',
	args: ofSubject( isDetailParams, detailArgs, ( params ) => ( {
		server: params.server,
		buckets: params.url_buckets,
		chips: params.url_chips,
	} ) ),
	transform: answered,
	scope: subjectScope,
	params: [ ...WINDOW_PARAMS, 'url_buckets', 'url_chips' ],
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
	args: ofSubject( isChartParams, chartArgs, ( params ) => ( {
		server: params.server,
		chips: params.url_chips,
		breakdown: params.url_breakdown,
		then: params.url_then,
	} ) ),
	transform: answered,
	scope: subjectScope,
	params: [ ...WINDOW_PARAMS, 'url_chips', 'url_breakdown', 'url_then' ],
} );

registerSource( 'eln/url-categories', {
	...POLL,
	label: __( 'URL category chart', 'newspack-event-logger-nodes' ),
	group: GROUPS.url,
	command: 'query',
	args: ofSubject( isScopeParams, categoryArgs, ( params ) => ( {
		server: params.server,
	} ) ),
	transform: answered,
	scope: subjectScope,
	params: WINDOW_PARAMS,
} );

registerSource( 'eln/request-detail', {
	label: __( 'Request detail', 'newspack-event-logger-nodes' ),
	kind: 'command',
	group: GROUPS.request,
	ci: SERVER,
	command: 'dump_request',
	args: ( params ) => {
		const request = isRecord( params ) ? params.request : null;
		return isValidRequestId( request )
			? formatCommandArgs( [ request ] )
			: null;
	},
	// Each request's record stands for its own request alone.
	scope: ( params ) =>
		isRecord( params ) && 'string' === typeof params.request
			? params.request
			: '',
	params: [ 'request' ],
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
