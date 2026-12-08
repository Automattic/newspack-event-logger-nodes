/**
 * The Request Log dashboard's view node.
 *
 * The `completed.*` partitions carry one summary per finished request, written
 * by `Request_Builder_Node` and delivered over SSE. This file maps those raw
 * envelopes to the rows the `eln/requests` source's log-stream block draws,
 * and does nothing else: the source owns the stream graph and its browsing,
 * and the shared `LogStreamViewNode` base owns every generic log-stream
 * behavior.
 */

import {
	KEY,
	VALUE,
	ID,
	CommandInterpreterNode,
	asString,
} from '@newspack-nodes/runtime';
import { isRecord } from '@newspack-nodes/runtime/guards';
import type { Message } from '@newspack-nodes/runtime';
import { requestedUrl, urlHash } from '../../log-table/urlIdentity';
import { LogStreamViewNode } from '@newspack-nodes/shared/nodes/log-stream-view-node';
import type { LogRow } from '@newspack-nodes/shared/nodes/log-stream-view-node';

/** Rows the ring holds until a caller assigns `maxLines` of its own. */
const DEFAULT_MAX_LINES = 1000;

/**
 * @param value A summary field `Request_Builder_Node` writes as a number.
 * @return It, or 0 when it is not one.
 */
const numberOr0 = ( value: unknown ): number =>
	'number' === typeof value ? value : 0;

/** One Request Log row, as `shapeRow()` shapes it. */
export interface RequestRow extends LogRow {
	/** The summary's `end_time`, Unix seconds, else 0. */
	timestamp: number;
	/** The request id, the envelope's KEY. */
	rid: string;
	/** Its method, else ''. */
	method: string;
	/** Its URL. */
	url: string;
	/** The URL's identity hash. */
	urlHash: string;
	/** How long it ran, in milliseconds, else 0. */
	duration_ms: number;
	/** The status it answered, else 0. */
	status_code: number;
	/** The client's address, else ''. */
	remote_addr: string;
	/** The client's user agent, else ''. */
	user_agent: string;
	/** The record's breadcrumb. */
	msgId: string;
	/** The KEY debug mode shows. */
	key: string;
	/** The whole summary as JSON. */
	raw: string;
	/** Whether debug mode pretty-prints `raw`. */
	struct: boolean;
	/** The fields the base's filter reads, joined. */
	content: string;
}

/**
 * The Request Log's view — owns its view model.
 *
 * A `LogStreamViewNode` subclass: the ring, the paused belt and step budget,
 * the decaying lps, seek tracking, and the shared controls — `select`
 * included — all live in the shared base. This class adds the Request Log's
 * specifics: `shapeRow()`, which validates and enriches a raw
 * completed-request envelope (KEY=rid, VALUE=the summary from `_sse`) into a
 * row, and the ingest filter over the URL, the one field the placeholder names.
 *
 * @testonly The class is exported for its suite; production reaches it
 *           through the `views` map registered at the foot of this file.
 */
export class RequestLogViewNode extends LogStreamViewNode< RequestRow > {
	/**
	 * Size the ring and hold the initial view model, so a React subscriber
	 * mounting before the first row reads a defined model rather than
	 * undefined. Seek tracking starts DISARMED because the first subscription
	 * is the `completed.*` glob: breadcrumbs from several partitions interleave
	 * and mean nothing until a `select` picks one dir.
	 *
	 * @param maxLines Ring cap; DEFAULT_MAX_LINES when omitted. Only tests pass
	 *                 it: `makeNode` constructs every node with no arguments,
	 *                 so a stream graph naming a `maxEntries` assigns
	 *                 `maxLines` after construction.
	 */
	constructor( maxLines?: number ) {
		super( maxLines || DEFAULT_MAX_LINES );
		this.seekActive = false;
		this.view = this.viewModel();
	}

	/**
	 * Ingest gate: the toolbar promises "Filter by URL…", so only the URL is
	 * searched — never the base's `content`, which would widen the scope the
	 * placeholder advertises — and as the table shows it, `requestedUrl()`.
	 *
	 * @param fields      Shaped row fields.
	 * @param filterLower The active filter, already lowercased.
	 * @return True to admit the row.
	 */
	matchesFilter( fields: RequestRow, filterLower: string ): boolean {
		return requestedUrl( fields.url ).toLowerCase().includes( filterLower );
	}

	/**
	 * Shape one completed-request envelope into a table row, or decline it.
	 *
	 * VALUE is the request summary `Request_Builder_Node` wrote to
	 * `completed.p{N}` and `_sse` delivered; the request id rides the message
	 * KEY, never VALUE. Anything that is not a plain object carrying a `url` is
	 * dropped, and a declined envelope leaves the seek breadcrumb untouched, so
	 * a record this view never held cannot move the rail highlight.
	 *
	 * Every field is carried whole. `Request_Builder_Node` fits the url and the
	 * user agent under PIPE_BUF through `Line_Fitter::fit()` before it emits, so
	 * a character cap here would be a second, invented bound on a string the
	 * producer already fits — and `urlHash` keys the FULL url's identity,
	 * the hash its row is stored under, so even a long URL deep-links to a
	 * detail view the Overview has stored. `raw` holds the summary's whole JSON
	 * and `struct` marks it parseable, which is what makes debug mode
	 * pretty-print the record rather than print it as one line.
	 *
	 * @param message The 7-field positional message; VALUE is the request
	 *                summary, KEY the rid, ID the `segment:offset:length`
	 *                breadcrumb.
	 * @return The row `LogRowList` renders, or null to drop it.
	 */
	shapeRow( message: Message ): RequestRow | null {
		const req = message[ VALUE ];
		if ( ! isRecord( req ) || Array.isArray( req ) ) {
			return null;
		}
		if ( 'string' !== typeof req.url || ! req.url ) {
			return null;
		}
		const rid = 'string' === typeof message[ KEY ] ? message[ KEY ] : '';
		const url = req.url;
		const method = asString( req.method );
		const statusCode = numberOr0( req.status_code );
		return {
			timestamp: numberOr0( req.end_time ),
			rid,
			method,
			url,
			urlHash: urlHash( req.url ),
			duration_ms: numberOr0( req.duration_ms ),
			status_code: statusCode,
			remote_addr: asString( req.remote_addr ),
			user_agent: asString( req.user_agent ),
			msgId: 'string' === typeof message[ ID ] ? message[ ID ] : '',
			key: rid,
			raw: JSON.stringify( req ),
			struct: true,
			content: `${ method } ${ url } ${ statusCode } ${ rid }`,
		};
	}

	/**
	 * The base's Hidden, target-less schema under this view's description — a
	 * terminal receiver the dashboard graph mounts by class, not a palette
	 * entry, and one that settles replies rather than forwarding them.
	 *
	 * @return Schema the console palette and `help` render.
	 */
	static nodeSchema() {
		return {
			...super.nodeSchema(),
			description: 'Owns the Request Log view model.',
		};
	}
}

/**
 * The view class under the name TSL and the console palette resolve, exported
 * so the `eln/requests` source hands `makeNode` the class itself: that name table is
 * a per-bundle static, and a station tab building its graph through another
 * bundle's interpreter cannot resolve a name this bundle registered (ADR-16).
 */
export const views = CommandInterpreterNode.registerNodeClasses( {
	RequestLogView: RequestLogViewNode,
} );
