/**
 * logTable — the vocabulary the Gyroscope, Request Log and Error Log streams
 * share: the columns more than one declares, the cells they draw, and the
 * toolbar's count and rate labels. Each stream source declares its columns
 * as the `rows` fields the log-stream block draws, through `logColumns()`,
 * spelling only its OWN columns, cells and nouns.
 *
 * The cell helpers take explicit values rather than a row: the three streams
 * spell the same quantity differently (`est_ms`/`time_ms` vs `duration_ms`,
 * `ts` vs `timestamp`), and the URL hash is computed client-side on the
 * Gyroscope but stamped by the view node on the other two.
 */

import { __, sprintf } from '@wordpress/i18n';

import {
	formatDuration,
	formatTime,
	getDurationClass,
} from '@newspack-nodes/shared/utils/formatUtils';
import { requestedUrl } from './urlIdentity';
import type { ComponentProps, ReactNode } from 'react';
import type { RowsField } from '@newspack-nodes/shared/sources/registry';

/** What a stream declares of one column: what differs, and its cell. */
type ColumnSpec< Row > = {
	label?: string;
	tooltip?: string;
	width?: string;
	/** The cell a row of the stream draws. */
	cell?: ( row: Row ) => ReactNode;
};

/**
 * The columns more than one stream declares. A stream merges its own
 * `label`, `tooltip`, `width` or `cell` over these.
 *
 * `time` carries no tooltip and no shared meaning beyond its label: the two
 * viewer panes head a wall clock with it, In-Flight a server-side duration.
 */
const SHARED_COLUMNS: Partial<
	Record< string, { label: string; tooltip?: string; width: string } >
> = {
	time: {
		label: __( 'Time', 'newspack-event-logger-nodes' ),
		width: '100px',
	},
	rid: {
		label: __( 'Request ID', 'newspack-event-logger-nodes' ),
		tooltip: __(
			'Unique request identifier - click to view its full trace',
			'newspack-event-logger-nodes'
		),
		width: '240px',
	},
	url: {
		label: __( 'URL', 'newspack-event-logger-nodes' ),
		tooltip: __(
			'Request method and URL - click to view URL stats',
			'newspack-event-logger-nodes'
		),
		width: 'auto',
	},
	status_code: {
		label: __( 'Status', 'newspack-event-logger-nodes' ),
		tooltip: __( 'HTTP status code', 'newspack-event-logger-nodes' ),
		width: '50px',
	},
	remote_addr: {
		label: __( 'IP', 'newspack-event-logger-nodes' ),
		tooltip: __( 'Client IP address', 'newspack-event-logger-nodes' ),
		width: '100px',
	},
	user_agent: {
		label: __( 'UA', 'newspack-event-logger-nodes' ),
		tooltip: __(
			'Browser/client identifier',
			'newspack-event-logger-nodes'
		),
		width: '320px',
	},
};

/**
 * A stream source's columns, as the `rows` fields the log-stream block
 * draws: each entry is the shared declaration with the stream's own merged
 * over it, so a stream spells out only what differs and its own columns in
 * full. Declaration order carries through, because it is the table order the
 * block's column picker reads back. Each cell is the stream's own, handed the
 * row its view node shapes.
 *
 * @param spec Column key → the stream's `{ label, tooltip, width, cell }`.
 * @return The fields.
 */
export const logColumns = < Row, >(
	spec: Record< string, ColumnSpec< Row > >
): Record< string, RowsField< unknown, Row > > =>
	Object.fromEntries(
		Object.entries( spec ).map( ( [ col, own ] ) => {
			const shared = SHARED_COLUMNS[ col ];
			const label = own.label ?? shared?.label;
			if ( undefined === label ) {
				throw new Error( `logTable: column ${ col } has no label` );
			}
			return [ col, { kind: 'rows', ...shared, ...own, label } ];
		} )
	);

/**
 * One table cell — the base class and `role` are the table's a11y contract,
 * spelled once. Anything beyond `mod` lands on the span, `title` most of all.
 *
 * @param props Props: the span's own, `children` its content, plus `mod`.
 * @return The cell.
 */
export const Cell = ( {
	mod = '',
	children,
	...rest
}: ComponentProps< 'span' > & {
	/** Modifier classes after the base one. */
	mod?: string;
} ) => (
	<span
		role="cell"
		className={ `newspack-nodes-table__cell ${ mod }`.trimEnd() }
		{ ...rest }
	>
		{ children }
	</span>
);

/**
 * Request id, linked to its trace in the Performance Dashboard.
 *
 * @param rid Request id.
 * @return The cell.
 */
export const ridCell = ( rid: string ) => (
	<Cell>
		<a
			className="entry-rid"
			href={ `admin.php?page=event-logger-overview&request=${ encodeURIComponent(
				rid
			) }` }
			title={ __( 'View request trace', 'newspack-event-logger-nodes' ) }
		>
			{ rid }
		</a>
	</Cell>
);

/**
 * Method and URL, the URL linked to its stats by the hash it is given and
 * shown as the request asked for it (`requestedUrl()`).
 *
 * Draws nothing when the entry carried no URL — an error can be logged
 * outside a request.
 *
 * @param method  HTTP method.
 * @param url     Request URL.
 * @param urlHash FNV-1a hash of the URL, for the deep link.
 * @return The cell.
 */
export const urlCell = (
	method: string | undefined,
	url: string | undefined,
	urlHash: string | undefined
) => (
	<Cell mod="entry-url" title={ requestedUrl( url ) }>
		{ url && (
			<>
				<span className="entry-method">{ method }</span>{ ' ' }
				<a
					href={ `admin.php?page=event-logger-overview&url=${ urlHash }` }
					className="entry-url-link"
					title={ __(
						'View URL stats',
						'newspack-event-logger-nodes'
					) }
				>
					{ requestedUrl( url ) }
				</a>
			</>
		) }
	</Cell>
);

/**
 * HTTP status code; `data-status` carries it for the scss accent.
 *
 * @param status HTTP status code.
 * @return The cell.
 */
export const statusCell = ( status: number | undefined ) => (
	<Cell mod="entry-status" data-status={ status }>
		{ status }
	</Cell>
);

/**
 * Client IP address, or a dash when the entry carried none.
 *
 * @param remoteAddr Client IP.
 * @return The cell.
 */
export const ipCell = ( remoteAddr: string | undefined ) => (
	<Cell mod="entry-ip">{ remoteAddr || '-' }</Cell>
);

/**
 * User agent, truncated by the column with the full text as its tooltip.
 * Draws a dash when the entry carried none.
 *
 * @param userAgent Browser/client identifier.
 * @return The cell.
 */
export const uaCell = ( userAgent: string | undefined ) => (
	<Cell mod="entry-ua" title={ userAgent }>
		{ userAgent || '-' }
	</Cell>
);

/**
 * A duration, graded fast/slow/critical by the shared thresholds.
 *
 * @param ms Duration in milliseconds.
 * @return The cell.
 */
export const durationCell = ( ms: number | undefined ) => (
	<Cell
		mod={ `entry-duration entry-duration--${ getDurationClass(
			ms ?? 0
		) }` }
	>
		{ formatDuration( ms ) }
	</Cell>
);

/**
 * A timestamp as a local wall clock.
 *
 * @param ts Unix seconds.
 * @return The cell.
 */
export const timeCell = ( ts: number | null ) => (
	<Cell mod="entry-time">{ formatTime( ts ) }</Cell>
);

/**
 * `sprintf` under a looser type: it reads its argument types off a LITERAL
 * format, and every format reaching it here is already translated.
 */
const interpolate: ( format: string, ...args: unknown[] ) => string = sprintf;

/**
 * The toolbar's count label: shown over held while a filter hides rows,
 * otherwise the plain total. Both forms arrive already translated, since
 * `_n()` extracts only literals. A stream that filters nothing — the
 * Gyroscope — passes its total alone and names no split form.
 *
 * @param stats Ring stats: `{ total }`, plus `visible` when the stream
 *              filters.
 * @param plain `sprintf` format taking the total alone.
 * @param split `sprintf` format taking rows shown, then rows held.
 * @return The label.
 */
export const countLabel = (
	stats: { total: number; visible?: number },
	plain: string,
	split?: string | null
): string =>
	split && stats.visible !== stats.total
		? interpolate( split, stats.visible, stats.total )
		: interpolate( plain, stats.total );

/**
 * The toolbar's rate label, to one decimal place.
 *
 * @param unit Already-translated `sprintf` format taking the rate.
 * @return The label builder.
 */
export const rateLabel =
	( unit: string ): ( ( lps: number ) => string ) =>
	( lps ) =>
		interpolate( unit, lps.toFixed( 1 ) );
