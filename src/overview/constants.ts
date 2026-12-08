/**
 * The Performance Dashboard's dropdown vocabularies, and the groups its
 * commands travel.
 *
 * The page's state (`./sources`) reads the refresh cadences, the defaults
 * and the whitelists, the breakdown bar the dimensions,
 * `BreakdownControls` the metrics, the dimensions and the chip fields, and
 * `./questions` the series count every chart asks for; the Gyroscope keeps
 * its own cadences in `src/log-pages/sources.tsx`. Each
 * option is a `SelectControl` option, so the `value` is the token the rest of
 * the dashboard — and, for fields, the server — matches on. The metric and
 * field labels are translated; the refresh cadences' unit abbreviations are
 * not.
 */

import { __ } from '@wordpress/i18n';
import { arrayOf, isString } from '@newspack-nodes/runtime/guards';
import { SUBJECT_PARAMS } from './detailSubject';
import type { CSSProperties } from 'react';

/** A list of text: chips, names, slots. */
export const isStrings = arrayOf( isString );

/**
 * Auto-refresh cadences for the dashboard's "Refresh:" dropdown.
 *
 * Each `value` is a number of MILLISECONDS held as a string, as the picker
 * hands it back; every poll reads it as its cadence, the `refresh` page
 * state.
 *
 * The list doubles as the validation whitelist for the persisted
 * `event-logger-refresh-interval` localStorage value: `refresh` opens on a
 * saved string that matches an option here and on `'15000'` otherwise.
 * Dropping that entry would leave the page defaulting to a value the
 * dropdown cannot render.
 */
export const DASHBOARD_REFRESH_OPTIONS = [
	{ label: '1s', value: '1000' },
	{ label: '2s', value: '2000' },
	{ label: '5s', value: '5000' },
	{ label: '15s', value: '15000' },
	{ label: '30s', value: '30000' },
	{ label: '1m', value: '60000' },
];

/**
 * Metric choices for the aggregate time chart's "Metric" dropdown.
 *
 * Every metric reads the same per-bucket sums, `SERIES_MEASURES`, and the
 * `value` decides how `AggregateTimeChart` reduces them: `volume` plots the
 * count, `avg` the mean millisecond of the timed requests, `cumulative` the
 * summed seconds, `memory` the mean megabyte.
 *
 * `DEFAULT_CHART_METRIC` is the default; the list order sets none.
 */
export const CHART_METRIC_OPTIONS = [
	{
		label: __( 'Request Volume', 'newspack-event-logger-nodes' ),
		value: 'volume',
	},
	{
		label: __( 'Avg Response Time', 'newspack-event-logger-nodes' ),
		value: 'avg',
	},
	{
		label: __( 'Cumulative Response Time', 'newspack-event-logger-nodes' ),
		value: 'cumulative',
	},
	{
		label: __( 'Avg Peak Memory', 'newspack-event-logger-nodes' ),
		value: 'memory',
	},
];

/**
 * The `requests` fields `Stats_Query::FIELDS` declares past its time fields
 * (`Stats_Query::TIME_FIELDS`, which every chart already draws as its axis),
 * in its order; a jest test holds `server` and the chip fields, in order, to
 * the PHP by reading it. `kind` says where a field is offered: `series` in
 * the breakdown selects and, `server` aside, the filter chips; `filter` in
 * the chips alone.
 *
 * `worker` is a chip, never a series: the Overview charts ask `worker=0`
 * unless a chip names the workers, so a series by it would draw one line.
 * `url` is a chip by hash; the URL modal is the place to chart one URL. It
 * is `suggested: false`: a reader reaches one URL through the URL table, and
 * a typed `url=<hash>` still filters. `page` is the same, by the page's hash.
 */
const REQUEST_FIELDS: Array< {
	value: string;
	label: string;
	kind: 'series' | 'filter';
	suggested?: boolean;
} > = [
	{
		value: 'server',
		label: __( 'Server', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'url',
		label: __( 'URL Hash', 'newspack-event-logger-nodes' ),
		kind: 'filter',
		suggested: false,
	},
	{
		value: 'page',
		label: __( 'Page Hash', 'newspack-event-logger-nodes' ),
		kind: 'filter',
		suggested: false,
	},
	{
		value: 'status',
		label: __( 'Status Code', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'status_class',
		label: __( 'Status Class', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'method',
		label: __( 'Method', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'country',
		label: __( 'Country', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'ua',
		label: __( 'User Agent', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'ja4',
		label: __( 'JA4 Hash', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'from',
		label: __( 'From', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'worker',
		label: __( 'Worker', 'newspack-event-logger-nodes' ),
		kind: 'filter',
	},
	{
		value: 'profiled',
		label: __( 'Profiled', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
	{
		value: 'error',
		label: __( 'Error', 'newspack-event-logger-nodes' ),
		kind: 'series',
	},
];

/**
 * A field as a `SelectControl` option.
 *
 * @param field A `REQUEST_FIELDS` entry.
 * @return The option.
 */
const asOption = ( {
	value,
	label,
}: {
	/** Its value. */
	value: string;
	/** Its label. */
	label: string;
} ): { label: string; value: string } => ( { label, value } );

/**
 * Dimension choices for the aggregate time chart's two breakdown selects:
 * every `series` field.
 *
 * Each caller hands `BreakdownControls` the list it offers. The breakdown
 * bar offers this one while `canBreakDownByServer` holds and
 * `SCOPED_BREAKDOWN_OPTIONS` once it does not — a server filter is on, or a
 * landed server list names fewer than two; `useChartQuestion()` computes
 * that flag and resolves the active dimension against it, so a list that has
 * not landed yet keeps the default. The URL modal offers the scoped list
 * always.
 */
export const CHART_BREAKDOWN_OPTIONS = REQUEST_FIELDS.filter(
	( field ) => 'series' === field.kind
).map( asOption );

/**
 * The dimensions that still split INSIDE one server's scope: the list above
 * minus `server`. The server is a URL's host, so a chart already scoped
 * to one server — a server filter, or one URL, whose hash is over the whole
 * URL and therefore its host — would draw one line under that axis.
 */
export const SCOPED_BREAKDOWN_OPTIONS = CHART_BREAKDOWN_OPTIONS.filter(
	( option ) => option.value !== 'server'
);

/**
 * The fields a filter chip may name: every one but `server`, each saying
 * whether the box suggests it. The Server
 * select is the one place a server is chosen, and the `urls`, `dump_url` and
 * `ask` commands refuse a `server=` filter as `--server`'s, so a chip on it
 * would refuse the table the chart's chips ride.
 */
export const FILTER_FIELD_OPTIONS = REQUEST_FIELDS.filter(
	( field ) => 'server' !== field.value
).map( ( field ) => ( {
	...asOption( field ),
	suggested: false !== field.suggested,
} ) );

/**
 * The fields a detail modal's chip may name, by the field its subject keys
 * on: every chip field but that one, the URL or the page the modal is.
 */
export const SUBJECT_CHIP_OPTIONS: Record<
	string,
	Array< { label: string; value: string; suggested: boolean } >
> = Object.fromEntries(
	Object.keys( SUBJECT_PARAMS ).map( ( field ) => [
		field,
		FILTER_FIELD_OPTIONS.filter( ( option ) => field !== option.value ),
	] )
);

/** The classes every table cell carries, header or row. */
export const CELL_BASE = 'event-logger-table__cell newspack-nodes-table__cell';

/**
 * Per-kind cell modifiers, for the URL table and the URL modal's requests;
 * `code` and a column naming no kind add none.
 */
const CELL_CLASS: Partial< Record< string, string > > = {
	code: '',
	mono: ' event-logger-table__cell--mono',
	numeric: ' event-logger-table__cell--numeric',
	status: ' event-logger-table__cell--status entry-status',
};

/**
 * The class list for one cell, in the header or in a row.
 *
 * @param col Column declaration, from the URL table's or the URL modal's
 *            request columns.
 * @return `CELL_BASE` plus the kind's modifier.
 */
export const cellClass = ( col: { kind?: string } ): string =>
	`${ CELL_BASE }${ col.kind ? CELL_CLASS[ col.kind ] ?? '' : '' }`;

/** The class a cell drawing its row's share bar adds; `tables.scss` paints it. */
export const BAR_CELL = 'event-logger-table__cell--bar';

/**
 * The inline style a `BAR_CELL` reads its filled share from.
 *
 * @param pct The filled share, 0 to 100.
 * @return The `--bar-pct` custom property.
 */
export const barStyle = ( pct: number ): CSSProperties => ( {
	'--bar-pct': `${ pct }%`,
} );

/** The two sort directions, and so every `?order=`-style whitelist. */
export const SORT_ORDERS = [ 'asc', 'desc' ];

/**
 * What the aggregate chart breaks down by until someone chooses otherwise.
 *
 * The `breakdown` page state opens on this, and `useChartQuestion()`
 * resolves `server` to `status_class` whenever `canBreakDownByServer` is
 * false. That fallback is DERIVED, never written back over the state, so a
 * hub whose second server reports late gets the axis back rather than
 * staying on `status_class` for the session.
 */
export const DEFAULT_CHART_BREAKDOWN = 'server';

/**
 * What every aggregate chart plots until someone chooses otherwise: request
 * volume. The Overview, the URL table's bars and the URL modal all open on it.
 */
export const DEFAULT_CHART_METRIC = 'volume';

/**
 * The series a chart asks `query` for, ranked by `top_by`:
 * `Stats_Query::MAX_TOP`, the most a top answer holds.
 */
export const CHART_TOP = 20;

/**
 * What the aggregate chart asks `query` to measure per bucket and series:
 * every metric reduces these four (`AggregateTimeChart`'s `slotValue()`).
 */
export const SERIES_MEASURES = [ 'count', 'sum_ms', 'sum_peak_mb', 'timed' ];

/**
 * What the category charts ask `query` to measure per bucket and category:
 * its milliseconds and calls, which the three views read.
 */
export const CATEGORY_MEASURES = [ 'ms', 'calls' ];

/**
 * The groups this plugin's commands travel, each through its own
 * `<group>:shell` Tap so `connect <group>:shell` watches one family alone.
 * The Performance page's sources ask under `overview`, `url` and `request`,
 * and its layout's commands go under `performance`, each window layout's
 * under `url` and `request`; `PerformancePage` and `AskPanel` send their
 * one-shot commands under `url`, `request`, `performance` and `rules`; the
 * rules editor
 * sends under `rules`, the hook picker under `hooks`, the current-request tab
 * under `currentRequest`, and the request, error and gyroscope pages under
 * `requestLog`, `errorLog` and `gyroscope`.
 */
export const GROUPS = {
	overview: 'overview',
	performance: 'performance',
	request: 'request',
	url: 'url',
	rules: 'rules',
	hooks: 'hooks',
	currentRequest: 'current-request',
	requestLog: 'request-log',
	errorLog: 'error-log',
	gyroscope: 'gyroscope',
};

/**
 * A `urls` page row's identity: its page hash and its server, because one
 * page served under two servers lists twice. The URL table keys its row by it
 * and the address bar names an expanded page by it, as `?expand=`.
 *
 * @param page A page row.
 * @return `<page_hash>:<server>`.
 */
export const pageKey = ( page: {
	page_hash: string;
	server: string;
} ): string => `${ page.page_hash }:${ page.server }`;

/** What `pageKey()` writes: a page hash, then the server, which holds no `/`. */
export const PAGE_KEY = /^[a-f0-9]+:[^\s/]+$/;

/** No page expanded: one array, so an unset list re-lays and re-asks nothing. */
export const NO_PAGE_KEYS = [];

/**
 * The shapes one ask for an expanded page lists: `Stats_Query::MAX_LIMIT`,
 * the most the `urls` command answers at once.
 */
export const SHAPES_PER_ASK = 1000;

/**
 * A duration in whole milliseconds.
 *
 * @param n Milliseconds.
 * @return `n` rounded, with its unit.
 */
export const wholeMs = ( n: number ): string => `${ n.toFixed( 0 ) }ms`;
