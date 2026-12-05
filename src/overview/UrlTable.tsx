/**
 * The Performance dashboard's URL leaderboard, one row per page.
 *
 * A page is a URL's lowercased host and path, and its row folds every query
 * shape the set holds of it. A page of one shape is that URL, and a click
 * opens it; a click on a page of more opens the page's own window, and its
 * caret expands it into its shapes, each a URL row beneath it that its own
 * slice answers, at most a page's worth and then how many more.
 *
 * The server owns the set. The `url-table` block reads the `eln/urls` source
 * and this table draws the page it is handed, in the order it arrives: the
 * search box, the sort headers, the Include Workers toggle and the pager
 * write the question through `onQuestion`, and a new question is a new
 * fetch. Re-applying any of it here makes the footer's total describe a
 * different population than the rows, and `localeCompare` re-orders a page
 * the server already cut with PHP's byte-order `<=>`, so rows skip and
 * repeat across pages. The search box writes its text once typing pauses,
 * and an emptied box at once.
 *
 * Each expanded page's shapes read `eln/urls` too, under `--page`, the
 * window of them in view asked from the offset its first shape stands at.
 *
 * Pages and the shapes beneath them virtualize as one list against window
 * scroll, and each row's URL cell carries a background bar scaling the
 * active chart metric against the page's p95.
 */

import {
	useMemo,
	useState,
	useRef,
	useCallback,
	useEffect,
	memo,
} from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { SearchControl, Spinner } from '@wordpress/components';
import useVirtualization from '@newspack-nodes/shared/hooks/useVirtualization';
import { PAGE_CONTENT_CLASS } from '@newspack-nodes/shared/components/DashboardShell';
import SortHeaderButton from './components/SortHeaderButton';
import BucketField from './components/BucketField';
import { gridTemplate } from '@newspack-nodes/shared/hooks/useColumnPicker';
import { isTypingTarget } from '@newspack-nodes/shared/utils/isTypingTarget';
import {
	formatAge,
	formatGroupedCount,
} from '@newspack-nodes/shared/utils/formatters';
import { sameSubject, subjectDescriptor, subjectOfRow } from './detailSubject';
import type { SubjectKey } from './detailSubject';
import { requestedUrl } from '../log-table/urlIdentity';
import { URLS_PER_ASK } from './questions';
import type { UrlsParams, UrlsQuestion } from './questions';
import { useModel } from './hooks/useModel';
import { URLS_MODEL } from './sources';
import type { PageRow, UrlMeasures, UrlRow } from './sources';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import {
	BAR_CELL,
	DEFAULT_CHART_METRIC,
	NO_PAGE_KEYS,
	barStyle,
	SHAPES_PER_ASK,
	cellClass,
	pageKey,
} from './constants';

/** A listed row: a page, or one of a page's shapes. */
type ListedRow = PageRow | UrlRow;

/** A field a column or a bar measures: each but the worker flag. */
type MeasureField = Exclude< keyof UrlMeasures, 'worker' >;

/** The table's number formatter: a value and its unit, or '-' for none. */
type FormatNum = ( num: number | null | undefined, suffix?: string ) => string;

/** What every row takes from the table. */
interface TableRowProps {
	/** Receives the row on click or Enter/Space. */
	onSelect: ( url: ListedRow ) => void;
	/** Receives `expandKey` from the caret or an arrow key. */
	onToggle?: ( key: string ) => void;
	/** Number formatter, from the table. */
	formatNum: FormatNum;
	/** The page's p95 of the measured bar metric; 0 draws no bar. */
	maxAvg: number;
	/** The row field the bar measures, from `barFieldFor()`. */
	barField: MeasureField;
}

/** A `layOut()` row: a page, its open header, a shape slot or the rest's count. */
interface LaidRow {
	page: PageRow;
	open?: boolean;
	shape?: number;
	more?: number;
}

/** The run of one page's shape slots `shapeRuns()` folds. */
interface ShapeRun {
	shapesOf: PageRow;
	from: number;
	to: number;
}

/** A visible row, or a run of shape slots. */
type VisibleRow = LaidRow | ShapeRun;

/**
 * Row height in pixels.
 *
 * The virtualizer's arithmetic and each row's inline style read this one
 * constant. Let them disagree and the padding spacers mis-size the runway,
 * drifting the visible window away from the scroll position.
 */
const ROW_HEIGHT = 40;

/**
 * Page size, in rows.
 *
 * The `urls` command's `limit` for a table page, from which the offset each
 * page asks is derived.
 */
const URLS_PER_PAGE = URLS_PER_ASK;

/**
 * The last offset the `urls` command serves (`Stats_Query::MAX_OFFSET`); it
 * clamps a later one to this, so the pager stops at the page that starts here,
 * and an expanded page's shapes at the window that starts here.
 */
const URLS_MAX_OFFSET = 10000;

/** How long typing pauses before the search box asks afresh, in ms. */
const SEARCH_PAUSE_MS = 300;

/**
 * How far apart the offsets an expanded page's shapes are asked from lie:
 * half of what one ask lists, so the rows in view always sit inside one
 * window, however near a step's edge the scroll stops.
 */
const SHAPES_STEP = SHAPES_PER_ASK / 2;

/** The most shapes the command lists under a page: its last window's end. */
const SHAPES_REACH = URLS_MAX_OFFSET + SHAPES_PER_ASK;

/**
 * The offset an expanded page's shapes are asked from while its shape
 * `index` is the first in view, clamped as the table's pager is.
 *
 * @param index The first shape in view, from 0.
 * @return The offset.
 */
const shapesOffset = ( index: number ): number =>
	Math.min(
		Math.floor( index / SHAPES_STEP ) * SHAPES_STEP,
		URLS_MAX_OFFSET
	);

/**
 * One status class's share of a row's requests, as a whole percentage.
 *
 * A share that rounds to zero reads '-' rather than '0%', so a scan down the
 * four status columns lands on the ones carrying traffic.
 *
 * @param part  Requests in this status class.
 * @param total Requests on the row.
 * @return The percentage, or '-' when it rounds to zero.
 */
const pct = ( part: number, total: number ): string => {
	if ( ! total || total === 0 ) {
		return '-';
	}
	const p = Math.round( ( ( part || 0 ) / total ) * 100 );
	return p > 0 ? `${ p }%` : '-';
};

/** Fits a nine-character timing, such as a timeout's `120,000ms`. */
const TIMING_WIDTH = '76px';

/**
 * A column as declared; the header and every row are two renderings of the
 * list.
 *
 * `kind` defaults to `numeric` — a sortable right-aligned header over a
 * numeric cell. `status` is an unsortable HTTP-class heading over a `pct()`
 * share, `code` the sortable URL heading over the bar-backed `<code>` cell
 * holding the row's `url`, the name a page and a shape row alike carry.
 * `render` overrides the default `formatNum( url[ field ], 'ms' )`, and
 * `width` is the column's grid track.
 *
 * A `status` column's `status` is a representative code, not a count of that
 * one status: the shared `.entry-status[data-status^="2"]` rules colour the
 * cell by the first digit, so any 2xx code paints the 2xx column.
 */
interface ColumnSpec {
	field: MeasureField | 'url';
	width?: string;
	label: string;
	kind?: string;
	status?: string;
	render?: ( url: ListedRow, formatNum: FormatNum ) => ReactNode;
}

/** Each column as declared, before its kind defaults. */
const COLUMN_SPECS: ColumnSpec[] = [
	{
		field: 'count',
		width: '66px',
		label: __( 'Reqs', 'newspack-event-logger-nodes' ),
		render: ( url, formatNum ) => formatNum( url.count ),
	},
	{
		field: 'url',
		width: 'minmax(0, 1fr)',
		label: __( 'URL', 'newspack-event-logger-nodes' ),
		kind: 'code',
		render: ( url ) => <code>{ requestedUrl( url.url ) }</code>,
	},
	{
		field: 'count_2xx',
		label: '2xx',
		kind: 'status',
		status: '218',
		width: '50px',
	},
	{
		field: 'count_3xx',
		label: '3xx',
		kind: 'status',
		status: '307',
		width: '50px',
	},
	{
		field: 'count_4xx',
		label: '4xx',
		kind: 'status',
		status: '418',
		width: '50px',
	},
	{
		field: 'count_5xx',
		label: '5xx',
		kind: 'status',
		status: '599',
		width: '50px',
	},
	{
		field: 'avg_ms',
		label: __( 'Avg', 'newspack-event-logger-nodes' ),
		width: TIMING_WIDTH,
	},
	{
		field: 'min_ms',
		label: __( 'Min', 'newspack-event-logger-nodes' ),
		width: TIMING_WIDTH,
	},
	{
		field: 'max_ms',
		label: __( 'Max', 'newspack-event-logger-nodes' ),
		width: TIMING_WIDTH,
	},
	{
		field: 'avg_peak_mb',
		width: '60px',
		label: __( 'Mem', 'newspack-event-logger-nodes' ),
		render: ( { avg_peak_mb: peak }, formatNum ) =>
			null !== peak && peak > 0 ? formatNum( peak, 'MB' ) : '-',
	},
	{
		field: 'last_updated',
		width: '90px',
		label: __( 'Last seen', 'newspack-event-logger-nodes' ),
		render: ( url ) => lastSeen( url.last_updated ),
	},
];

/** The one column list, each column's kind defaulted. */
const COLUMNS: Array< ColumnSpec & { kind: string } > = COLUMN_SPECS.map(
	( col ) => ( { kind: 'numeric', ...col } )
);

/**
 * How long ago a URL last completed a request, by the browser's clock in
 * whole seconds; a completion the clock has not reached yet reads as now.
 *
 * @param finishedAt Epoch seconds of its newest completion.
 * @return Its age, or '-' for none.
 */
function lastSeen( finishedAt: number | null ): string {
	const now = Math.floor( Date.now() / 1000 );
	return finishedAt
		? formatAge( Math.min( Math.floor( finishedAt ), now ), now )
		: '-';
}

/**
 * The `grid-template-columns` the header and every row are laid out on.
 *
 * One owner, derived from COLUMNS itself, so a deleted column cannot leave a
 * stray track behind for the cells after it to slide into.
 */
const GRID_TEMPLATE = gridTemplate(
	Object.fromEntries( COLUMNS.map( ( col ) => [ col.field, col ] ) ),
	COLUMNS.map( ( col ) => col.field )
);

/**
 * The fields a header click can sort on, and so the `?sort=` whitelist.
 *
 * Every column but the `status` shares, which are not sort keys.
 */
export const SORT_FIELDS = COLUMNS.filter(
	( col ) => 'status' !== col.kind
).map( ( col ) => col.field );

/**
 * Render one column's cell for one URL.
 *
 * A `status` column declares no `render` because its cell divides two fields,
 * the class count over the row's total, which a single field lookup cannot
 * express.
 *
 * @param col       Column declaration from COLUMNS.
 * @param url       One page or shape row.
 * @param formatNum Number formatter, from the table.
 * @return Cell content.
 */
const renderCell = (
	col: ( typeof COLUMNS )[ number ],
	url: ListedRow,
	formatNum: FormatNum
): ReactNode => {
	if ( col.render ) {
		return col.render( url, formatNum );
	}
	if ( 'url' === col.field ) {
		throw new Error( 'UrlTable: the url column renders no measure' );
	}
	const value = url[ col.field ];
	return 'status' === col.kind
		? pct( value ?? 0, url.count )
		: formatNum( value, 'ms' );
};

/**
 * The table's rows in order: each page, and beneath a page of several shapes
 * the reader expanded, one slot per shape, then any shapes past the last the
 * command lists as a count. A slot is a position, filled when the window of the
 * page's slice holding it answers, so every row is laid out before any shape
 * arrives.
 *
 * @param pages    The page rows, as the server ordered them.
 * @param expanded The keys of the pages expanded.
 * @return The rows.
 */
const layOut = ( pages: PageRow[], expanded: Set< string > ): LaidRow[] =>
	pages.flatMap( ( page ) => {
		if ( ! ( 1 < page.shapes && expanded.has( pageKey( page ) ) ) ) {
			return [ { page } ];
		}
		const shown = Math.min( page.shapes, SHAPES_REACH );
		return [
			{ page, open: true },
			...Array.from( { length: shown }, ( _, shape ) => ( {
				page,
				shape,
			} ) ),
			...( shown < page.shapes
				? [ { page, more: page.shapes - shown } ]
				: [] ),
		];
	} );

/**
 * The visible rows with each page's run of shape slots folded into one
 * `{ shapesOf, from, to }`, which one component renders off the page's view.
 *
 * @param rows A window of `layOut()` rows.
 * @return The rows, each run of slots one entry.
 */
const shapeRuns = ( rows: LaidRow[] ): VisibleRow[] =>
	rows.reduce< VisibleRow[] >( ( runs, row ) => {
		const last = runs.at( -1 );
		if ( undefined === row.shape ) {
			runs.push( row );
		} else if ( last && 'shapesOf' in last && last.shapesOf === row.page ) {
			last.to = row.shape + 1;
		} else {
			runs.push( {
				shapesOf: row.page,
				from: row.shape,
				to: row.shape + 1,
			} );
		}
		return runs;
	}, [] );

/**
 * What the table says in place of rows: why it has none it can vouch for.
 *
 * @param error      The last refusal, which outranks every rows state.
 * @param loading    Whether a page is asked for and not yet answered.
 * @param searchTerm The live search, '' for none.
 * @return The message.
 */
const emptyText = (
	error: string | null,
	loading: boolean,
	searchTerm: string
): string => {
	if ( error ) {
		return sprintf(
			// translators: %s: the error message.
			__( 'Could not load URLs: %s', 'newspack-event-logger-nodes' ),
			error
		);
	}
	if ( loading ) {
		return __( 'Loading URLs…', 'newspack-event-logger-nodes' );
	}
	return searchTerm
		? sprintf(
				// translators: %s: the URL search term.
				__( 'No URLs match "%s"', 'newspack-event-logger-nodes' ),
				searchTerm
		  )
		: __( 'No URLs to display', 'newspack-event-logger-nodes' );
};

/**
 * The row field a URL cell's bar measures, the one the table scales by too.
 *
 * `volume` bars the request count, `memory` the peak, and the two time
 * metrics `avg_ms`.
 *
 * @param metric The chart metric the bars follow.
 * @return The row field.
 */
const barFieldFor = ( metric: string ): MeasureField => {
	if ( 'memory' === metric ) {
		return 'avg_peak_mb';
	}
	if ( 'volume' === metric ) {
		return 'count';
	}
	return 'avg_ms';
};

/**
 * A key handler that runs `activate` on Enter or Space, as a click would.
 *
 * @param activate What the key activates.
 * @return The `onKeyDown` handler.
 */
const onActivationKey =
	( activate: ( e: KeyboardEvent ) => void ) => ( e: KeyboardEvent ) => {
		if ( 'Enter' === e.key || ' ' === e.key ) {
			e.preventDefault();
			activate( e );
		}
	};

/** Whether each tree-row arrow key leaves a page expanded. */
const ARROW_EXPANDS: Partial< Record< string, boolean > > = {
	ArrowRight: true,
	ArrowLeft: false,
};

// Types ride the inner function: on the const, memo() infers props as `{}`.
const UrlRow = memo(
	/**
	 * One page or shape row, memoized so a scroll re-renders only the rows
	 * that entered the window.
	 *
	 * The URL cell carries a background bar whose width is this row's value as
	 * a fraction of `maxAvg`; a row above that value fills the cell and stops.
	 * Every row is a button carrying the `?` picker's descriptor for the
	 * window it opens, and a click or Enter/Space opens that window: a row
	 * naming one URL opens its URL's, a page of several shapes its page's.
	 * Such a page is a tree row: ArrowRight expands it, ArrowLeft shuts it,
	 * and its caret, presentational, expands or shuts it on a mouse click.
	 *
	 * @param props Component props.
	 * @return Rendered row.
	 */
	function UrlRow( {
		url,
		shape = false,
		expandKey = null,
		open = false,
		isSelected,
		isBusy = false,
		onSelect,
		onToggle,
		formatNum,
		maxAvg,
		barField,
	}: TableRowProps & {
		/** A page row, or a shape's URL row. */
		url: ListedRow;
		/** Whether it is a shape beneath its page. */
		shape?: boolean;
		/**
		 * The key a page of several shapes toggles by; null for any other
		 * row.
		 */
		expandKey?: string | null;
		/** Whether that page is expanded. */
		open?: boolean;
		/** Whether the detail modal is open on the window it opens. */
		isSelected: boolean;
		/** Whether a click on it waits for its one request to open. */
		isBusy?: boolean;
	} ) {
		// A URL without a timed request is unmeasured, and draws no bar.
		const barValue = url[ barField ];
		const bar =
			'number' === typeof barValue && Number.isFinite( barValue )
				? barStyle( maxAvg > 0 ? ( barValue / maxAvg ) * 100 : 0 )
				: null;
		const expandable = null !== expandKey;
		const select = () => onSelect( url );
		const selectKey = onActivationKey( select );
		const toggleOpen = () => {
			if ( null === expandKey || ! onToggle ) {
				throw new Error( 'UrlTable: a toggled row has no toggle' );
			}
			onToggle( expandKey );
		};
		const handleKeyDown = ( e: KeyboardEvent ) => {
			const expands = ARROW_EXPANDS[ e.key ];
			if ( ! expandable || undefined === expands ) {
				selectKey( e );
				return;
			}
			e.preventDefault();
			if ( expands !== open ) {
				toggleOpen();
			}
		};
		// A caret click is the row's toggle, never its open.
		const toggle = ( e: MouseEvent ) => {
			e.stopPropagation();
			toggleOpen();
		};

		return (
			<div
				role="button"
				tabIndex={ 0 }
				data-ask={ subjectDescriptor( subjectOfRow( url ) ) }
				aria-expanded={ expandable ? open : undefined }
				aria-busy={ isBusy || undefined }
				onClick={ select }
				onKeyDown={ handleKeyDown }
				className={ `event-logger-table__row newspack-nodes-table__row${
					shape ? ' is-shape' : ''
				}${ isSelected ? ' is-selected' : '' }` }
				style={ {
					height: ROW_HEIGHT,
					gridTemplateColumns: GRID_TEMPLATE,
				} }
			>
				{ COLUMNS.map( ( col ) => (
					<div
						key={ col.field }
						data-field={ col.field }
						data-status={ col.status }
						className={
							bar && 'code' === col.kind
								? `${ cellClass( col ) } ${ BAR_CELL }`
								: cellClass( col )
						}
						style={ 'code' === col.kind && bar ? bar : undefined }
					>
						{ 'code' === col.kind &&
							! shape &&
							( expandable ? (
								// The row's arrow keys are the caret's keys.
								<span
									className="event-logger-table__caret newspack-nodes-disclosure"
									aria-hidden="true"
									onClick={ toggle }
								>
									<span className="event-logger-table__caret-glyph">
										▾
									</span>
								</span>
							) : (
								<span
									className="event-logger-table__caret"
									aria-hidden="true"
								/>
							) ) }
						{ renderCell( col, url, formatNum ) }
						{ 'code' === col.kind && isBusy && <Spinner /> }
					</div>
				) ) }
			</div>
		);
	}
);

/**
 * A row holding only a line of text in the URL column, under a page: why a
 * shape slot is empty, or how many shapes the page holds past those shown.
 *
 * @param props Component props.
 * @return Rendered row.
 */
function NoteRow( {
	text,
}: {
	/** The line; '' for a slot still empty. */
	text: string;
} ) {
	return (
		<div
			className="event-logger-table__row newspack-nodes-table__row is-shape is-note"
			style={ { height: ROW_HEIGHT, gridTemplateColumns: GRID_TEMPLATE } }
		>
			{ COLUMNS.map( ( col ) => (
				<div
					key={ col.field }
					data-field={ col.field }
					className={ `${ cellClass( col ) } is-muted` }
				>
					{ 'code' === col.kind ? text : null }
				</div>
			) ) }
		</div>
	);
}

/**
 * The selection a row shows, settled here so a memoized row re-renders only
 * when its own flags move: whether the modal is open on the window it opens,
 * and whether a click on it waits for its one request.
 *
 * @param row      A page row, or a shape's URL row.
 * @param selected The open window's subject, or null.
 * @param busy     The subject a click waits on, or null.
 * @return The row's flags.
 */
const rowState = (
	row: ListedRow,
	selected: SubjectKey | null,
	busy: SubjectKey | null
): { isSelected: boolean; isBusy: boolean } => {
	const subject = subjectOfRow( row );
	return {
		isSelected: sameSubject( selected, subject ),
		isBusy: sameSubject( busy, subject ),
	};
};

/**
 * A page's chips less any on `page`, which its shapes' `--page` owns.
 *
 * @param chips The table's chips.
 * @return Those its shapes ask under.
 */
const pageChips = ( chips: string[] ): string[] =>
	chips.filter(
		( chip ) => 'page' !== chip.split( '=' )[ 0 ].replace( /!$/, '' )
	);

/**
 * One run of an expanded page's shape slots, filled from the window of shapes
 * its `eln/urls` read holds, each shape keyed by its hash: the table's
 * question on the page's own server, naming the page by `--page`, from the
 * offset the run's first slot stands at. A slot outside that window waits
 * for the next, and until the read answers, the run's first slot says it is
 * loading or why it failed.
 *
 * @param props Component props.
 * @return The rows.
 */
function PageShapes( {
	page,
	from,
	to,
	question,
	rowProps,
	selected,
	busy,
}: {
	/** The page row. */
	page: PageRow;
	/** Its first slot in this run. */
	from: number;
	/** One past its last slot. */
	to: number;
	/** The table's question, less its page. */
	question: UrlsQuestion;
	/** What every row takes from the table. */
	rowProps: TableRowProps;
	/** The open window's subject, or null. */
	selected: SubjectKey | null;
	/** The subject a click waits on, or null. */
	busy: SubjectKey | null;
} ) {
	const { model, error } = useModel(
		'eln/urls',
		{
			...question,
			server: page.server,
			chips: pageChips( question.chips ),
			page: page.page_hash,
			offset: shapesOffset( from ),
		},
		URLS_MODEL
	);
	const waiting = error
		? sprintf(
				// translators: %s: the error message.
				__( 'Could not load URLs: %s', 'newspack-event-logger-nodes' ),
				error
		  )
		: __( 'Loading URLs…', 'newspack-event-logger-nodes' );
	return Array.from( { length: to - from }, ( _, at ) => {
		const index = from + at;
		const shape = model?.data?.data[ index - model.data.offset ];
		return shape ? (
			<UrlRow
				key={ shape.hash }
				{ ...rowProps }
				url={ shape }
				shape
				{ ...rowState( shape, selected, busy ) }
			/>
		) : (
			<NoteRow
				key={ `#${ index }` }
				text={ 0 === at && ! model ? waiting : '' }
			/>
		);
	} );
}

/**
 * The URL leaderboard: its search and filter controls, the virtualized table,
 * and the pager beneath it.
 *
 * @param props Component props.
 * @return Rendered component.
 */
export default function UrlTable( {
	urls,
	selectedSubject,
	onSelect,
	expanded = NO_PAGE_KEYS,
	onToggleExpand,
	busy = null,
	question,
	onQuestion,
	slots = null,
	onBucketChange,
	totalRows = null,
	metric = DEFAULT_CHART_METRIC,
	error = null,
	loading = false,
}: {
	/** The page rows the `urls` command returned. */
	urls: PageRow[];
	/** The `{ field, hash }` the detail modal is open on, or null. */
	selectedSubject: SubjectKey | null;
	/**
	 * Receives the row clicked or activated by Enter/Space: a page, or a
	 * shape.
	 */
	onSelect: ( url: ListedRow ) => void;
	/** The keys of the expanded pages, as `pageKey()` spells them. */
	expanded?: string[];
	/**
	 * The subject a click waits on to open its one request; its row shows
	 * busy.
	 */
	busy?: SubjectKey | null;
	/** Receives the key of a page of several shapes to expand or shut. */
	onToggleExpand?: ( key: string ) => void;
	/**
	 * The `eln/urls` params the rows answer: `server`, `chips`, `buckets`,
	 * `sort`, `order`, `q`, `workers` and `paged`.
	 */
	question: UrlsParams;
	/**
	 * Receives the controls this table moves, `sort`, `order`, `q`, `workers`
	 * or `paged`, to ask afresh.
	 */
	onQuestion: ( patch: Partial< UrlsParams > ) => void;
	/**
	 * The charted bucket keys, newest first, which the Time field resolves a
	 * typed time against.
	 */
	slots?: string[] | null;
	/** Receives the selection the Time field leaves. */
	onBucketChange: ( spelling: string ) => void;
	/**
	 * The pages the server's filters left, which the pager pages over. Null
	 * until a reply has counted them.
	 */
	totalRows?: number | null;
	/** Chart metric the row bars scale. */
	metric?: string;
	/**
	 * The last `urls` refusal; the table shows it in place of rows it cannot
	 * vouch for.
	 */
	error?: string | null;
	/** Whether a page is asked for and not yet answered. */
	loading?: boolean;
} ) {
	const { sort: sortField, order: sortOrder, q, workers } = question;
	const currentPage = question.paged;
	const setCurrentPage = ( paged: number ) => onQuestion( { paged } );
	// The box answers each key; the question moves once typing pauses.
	const [ searchTerm, setSearchTerm ] = useState( q );
	const [ typedFor, setTypedFor ] = useState( q );
	if ( typedFor !== q ) {
		setTypedFor( q );
		setSearchTerm( q );
	}
	useEffect( () => {
		if ( searchTerm === q ) {
			return undefined;
		}
		const timer = setTimeout(
			() => onQuestion( { q: searchTerm } ),
			SEARCH_PAUSE_MS
		);
		return () => clearTimeout( timer );
	}, [ searchTerm, q, onQuestion ] );
	// An emptied box is one deliberate act, so it asks at once.
	const changeSearch = ( next: string ) => {
		setSearchTerm( next );
		if ( '' === next ) {
			onQuestion( { q: '' } );
		}
	};
	const listRef = useRef< HTMLDivElement >( null );
	const searchContainerRef = useRef< HTMLDivElement >( null );

	// Focus search input on '/'.
	useEffect( () => {
		const handleKeyDown = ( e: globalThis.KeyboardEvent ) => {
			if ( e.key === '/' ) {
				if ( isTypingTarget( e.target ) ) {
					return;
				}
				e.preventDefault();
				const input =
					searchContainerRef.current?.querySelector( 'input' );
				if ( input ) {
					input.focus();
				}
			}
		};
		document.addEventListener( 'keydown', handleKeyDown );
		return () => document.removeEventListener( 'keydown', handleKeyDown );
	}, [] );

	/**
	 * Sort by a column, flipping direction when it already holds the sort.
	 *
	 * A new field starts descending, which puts the busiest and costliest
	 * rows first on the columns that rank them.
	 *
	 * @param field Field to sort by.
	 */
	const handleSort = ( field: string ) =>
		onQuestion(
			sortField === field
				? { order: sortOrder === 'asc' ? 'desc' : 'asc' }
				: { sort: field, order: 'desc' }
		);

	// Clamped on READ: a shrinking set strands the page, pager and all.
	const total = totalRows ?? 0;
	const totalPages = Math.max(
		1,
		Math.min(
			Math.ceil( total / URLS_PER_PAGE ),
			URLS_MAX_OFFSET / URLS_PER_PAGE + 1
		)
	);
	// An unmeasured set clamps nothing, so a linked page survives to its reply.
	const page =
		null === totalRows ? currentPage : Math.min( currentPage, totalPages );
	const offset = ( page - 1 ) * URLS_PER_PAGE;
	// Move the state too, or a growing set springs the page back.
	useEffect( () => {
		if ( currentPage !== page ) {
			onQuestion( { paged: page } );
		}
	}, [ currentPage, page, onQuestion ] );

	const expandedKeys = useMemo( () => new Set( expanded ), [ expanded ] );
	const rows = useMemo(
		() => layOut( urls, expandedKeys ),
		[ urls, expandedKeys ]
	);

	const barField = barFieldFor( metric );
	// Bar-background max uses p95 so outliers don't blow out the scale.
	const maxAvg = useMemo( () => {
		const values = urls
			.map( ( u ) => u[ barField ] )
			.filter(
				( value ): value is number =>
					'number' === typeof value && Number.isFinite( value )
			)
			.sort( ( a, b ) => a - b );
		if ( values.length === 0 ) {
			return 0;
		}
		const p95Index = Math.floor( values.length * 0.95 );
		return values[ Math.min( p95Index, values.length - 1 ) ];
	}, [ urls, barField ] );

	/**
	 * Format a count or a measurement for one cell.
	 *
	 * @param num    The value; null and undefined read '-'.
	 * @param suffix Unit to append, such as 'ms' or 'MB'.
	 * @return The rounded, locale-grouped number, or '-'.
	 */
	const formatNum: FormatNum = useCallback( ( num, suffix = '' ) => {
		if ( num === null || num === undefined ) {
			return '-';
		}
		return formatGroupedCount( Math.round( num ) ) + suffix;
	}, [] );

	// The page scrolls, not the window; the list scrolls only sideways.
	const { startIndex, endIndex, paddingTop, paddingBottom } =
		useVirtualization(
			listRef,
			ROW_HEIGHT,
			rows.length,
			`.${ PAGE_CONTENT_CLASS }`
		);
	const visible = shapeRuns( rows.slice( startIndex, endIndex ) );
	// A page's shapes ask the table's question from offsets of their own.
	const shapesQuestion = {
		server: question.server,
		chips: question.chips,
		buckets: question.buckets,
		sort: sortField,
		order: sortOrder,
		q,
		workers,
	};
	const rowProps = {
		onSelect,
		onToggle: onToggleExpand,
		formatNum,
		maxAvg,
		barField,
	};

	return (
		<div className="event-logger-table event-logger-table--urls">
			<div
				className="event-logger-url-search"
				style={ {
					marginBottom: '10px',
					display: 'flex',
					gap: '8px',
					alignItems: 'center',
				} }
			>
				<div ref={ searchContainerRef } style={ { flex: 1 } }>
					<SearchControl
						label={ __(
							'Search by whole URL word',
							'newspack-event-logger-nodes'
						) }
						placeholder={ __(
							'Search by whole URL word…',
							'newspack-event-logger-nodes'
						) }
						value={ searchTerm }
						onChange={ changeSearch }
					/>
				</div>
				<BucketField
					value={ question.buckets }
					slots={ slots }
					onChange={ onBucketChange }
				/>
				<button
					type="button"
					className={ workers ? 'button is-active' : 'button' }
					onClick={ () => onQuestion( { workers: ! workers } ) }
				>
					{ workers
						? __( 'Showing Workers', 'newspack-event-logger-nodes' )
						: __(
								'Include Workers',
								'newspack-event-logger-nodes'
						  ) }
				</button>
			</div>

			{ /* One x-scroller, so header and rows keep the same tracks. */ }
			<div className="event-logger-table__scroll">
				<div
					className="event-logger-table__header newspack-nodes-table__header"
					role="row"
					style={ { gridTemplateColumns: GRID_TEMPLATE } }
				>
					{ COLUMNS.map( ( col ) =>
						'status' === col.kind ? (
							<span
								key={ col.field }
								data-field={ col.field }
								data-status={ col.status }
								className={ cellClass( col ) }
							>
								{ col.label }
							</span>
						) : (
							<SortHeaderButton
								key={ col.field }
								field={ col.field }
								label={ col.label }
								dir={
									sortField === col.field ? sortOrder : null
								}
								variant={
									'numeric' === col.kind ? 'numeric' : ''
								}
								onSort={ handleSort }
							/>
						)
					) }
				</div>

				<div
					ref={ listRef }
					className="event-logger-table__list newspack-nodes-table"
					style={ { paddingTop, paddingBottom } }
				>
					{ error || urls.length === 0 ? (
						<div
							className={ `event-logger-table__empty newspack-nodes-empty-state${
								error ? ' newspack-nodes-status is-error' : ''
							}` }
						>
							{ emptyText( error, loading, searchTerm ) }
						</div>
					) : (
						visible.map( ( row ) => {
							if ( 'shapesOf' in row ) {
								return (
									<PageShapes
										key={ `shapes:${ pageKey(
											row.shapesOf
										) }` }
										page={ row.shapesOf }
										from={ row.from }
										to={ row.to }
										question={ shapesQuestion }
										rowProps={ rowProps }
										selected={ selectedSubject }
										busy={ busy }
									/>
								);
							}
							const key = pageKey( row.page );
							if ( row.more ) {
								return (
									<NoteRow
										key={ `more:${ key }` }
										text={ sprintf(
											// translators: 1: how many URLs the page holds past those listed, 2: how many the server lists under one page.
											_n(
												'%1$s more URL, past the first %2$s the server lists',
												'%1$s more URLs, past the first %2$s the server lists',
												row.more,
												'newspack-event-logger-nodes'
											),
											formatGroupedCount( row.more ),
											formatGroupedCount( SHAPES_REACH )
										) }
									/>
								);
							}
							return (
								<UrlRow
									key={ key }
									{ ...rowProps }
									url={ row.page }
									expandKey={
										1 < row.page.shapes ? key : null
									}
									open={ !! row.open }
									{ ...rowState(
										row.page,
										selectedSubject,
										busy
									) }
								/>
							);
						} )
					) }
				</div>
			</div>

			<div className="event-logger-table__pagination">
				<span className="event-logger-table__pagination-info newspack-nodes-status">
					{ total > URLS_PER_PAGE &&
						sprintf(
							// translators: 1: first row number on the page, 2: last row number on the page, 3: total number of pages listed.
							__(
								'%1$s–%2$s of %3$s pages',
								'newspack-event-logger-nodes'
							),
							formatGroupedCount( offset + 1 ),
							formatGroupedCount(
								Math.min( offset + URLS_PER_PAGE, total )
							),
							formatGroupedCount( total )
						) }
					{ total > 0 &&
						total <= URLS_PER_PAGE &&
						sprintf(
							// translators: %s: number of pages in the table.
							_n(
								'%s page',
								'%s pages',
								total,
								'newspack-event-logger-nodes'
							),
							formatGroupedCount( total )
						) }
				</span>
				{ total > URLS_PER_PAGE && (
					<div className="event-logger-table__pagination-controls">
						<button
							type="button"
							className="event-logger-table__pagination-btn button button-small"
							disabled={ page <= 1 }
							onClick={ () => setCurrentPage( page - 1 ) }
						>
							‹ { __( 'Prev', 'newspack-event-logger-nodes' ) }
						</button>
						<span className="event-logger-table__pagination-page">
							{ sprintf(
								// translators: 1: current page number, 2: total number of pages.
								__(
									'Page %1$d of %2$d',
									'newspack-event-logger-nodes'
								),
								page,
								totalPages
							) }
						</span>
						<button
							type="button"
							className="event-logger-table__pagination-btn button button-small"
							disabled={ page >= totalPages }
							onClick={ () => setCurrentPage( page + 1 ) }
						>
							{ __( 'Next', 'newspack-event-logger-nodes' ) } ›
						</button>
					</div>
				) }
			</div>
		</div>
	);
}
