/**
 * The Error Log dashboard's view node.
 *
 * The `errors.*` partitions carry one record per firehose line whose keyword is
 * `error`, `warning` or `stderr`, or ends in `(error)`, `(warning)`,
 * `(critical)`, `(alert)` or `(emergency)` —
 * `Request_Builder_Node` splits those off. This file maps the raw envelopes to
 * the rows the `eln/errors` source's log-stream block draws, and does
 * nothing else: the source owns the stream graph and its browsing, and the
 * shared `LogStreamViewNode` base owns every generic log-stream behavior.
 */

import {
	KEY,
	VALUE,
	ID,
	CommandInterpreterNode,
} from '@newspack-nodes/runtime';
import { requestedUrl, urlHash } from '../../log-table/urlIdentity';
import { LogStreamViewNode } from '@newspack-nodes/shared/nodes/log-stream-view-node';

/** Rows the ring holds when the graph passes no cap of its own. */
const DEFAULT_MAX_LINES = 5000;

/** Longest message a row displays; `raw` still carries the whole entry. */
const MAX_M_LENGTH = 1000;

/** Longest URL a row displays; `urlHash` hashes the unclipped one. */
const MAX_URL_LENGTH = 2000;

/**
 * Clip a string at `max`, appending an ellipsis.
 *
 * @param {*}      value Candidate string; anything else yields ''.
 * @param {number} max   Longest string kept before the ellipsis.
 * @return {string} The clipped string, or '' for a non-string.
 */
const clip = ( value, max ) => {
	if ( 'string' !== typeof value ) {
		return '';
	}
	return value.length > max ? value.substring( 0, max ) + '...' : value;
};

/**
 * One Error Log row, as `shapeRow()` shapes it.
 *
 * @typedef {Object} ErrorRow
 * @property {unknown} rid       The envelope's KEY as it came, never empty.
 * @property {unknown} ts        The entry's `ts` as it came, else 0.
 * @property {unknown} k         Its category as it came, else ''.
 * @property {unknown} m         Its message as it came, else '', a string
 *                               clipped at MAX_M_LENGTH.
 * @property {string}  msgId     The record's breadcrumb.
 * @property {string}  key       The KEY debug mode shows.
 * @property {string}  raw       The whole entry as JSON.
 * @property {boolean} struct    Whether debug mode pretty-prints `raw`.
 * @property {string}  content   The fields the base's filter reads, joined.
 * @property {string}  [method]  The request's method, when it carried a URL.
 * @property {string}  [url]     Its URL, clipped at MAX_URL_LENGTH.
 * @property {string}  [urlHash] The unclipped URL's identity hash.
 */

/**
 * The Error Log's view — owns its view model.
 *
 * A `LogStreamViewNode` subclass: the ring, the paused belt and step budget,
 * the decaying lps, seek tracking, and the shared controls — `select`
 * included — all live in the shared base. This class adds the Error Log's
 * specifics: `shapeRow()`, which validates and enriches a raw errors envelope
 * (KEY=rid, VALUE={ts, k, m, n, method, url}) into a row, and the ingest
 * filter over the four fields the placeholder names.
 *
 * @testonly The class is exported for its suite; production reaches it
 *           through the `views` map registered at the foot of this file.
 * @augments {LogStreamViewNode<ErrorRow>}
 */
export class PerfErrorsViewNode extends LogStreamViewNode {
	/**
	 * Start disarmed on the glob and hold the initial view model, so a React
	 * subscriber mounting before the first row reads a defined model rather
	 * than undefined. Breadcrumb tracking arms only once `select` names a dir:
	 * across a glob the interleaved segment ids mean nothing.
	 *
	 * @param {number} [maxLines] Ring cap (defaults to DEFAULT_MAX_LINES).
	 */
	constructor( maxLines ) {
		super( maxLines || DEFAULT_MAX_LINES );
		this.seekActive = false;
		this.view = this.viewModel();
	}

	/**
	 * Ingest gate over the four fields the toolbar placeholder names — request
	 * id, keyword, message and url — each searched on its own. The base's
	 * `content` joins the same four with spaces, so matching there would also
	 * admit a term straddling two of them, which a column on screen never
	 * contains.
	 *
	 * @param {ErrorRow} fields      Shaped row fields.
	 * @param {string}   filterLower The active filter, already lowercased.
	 * @return {boolean} True to admit the row.
	 */
	matchesFilter( fields, filterLower ) {
		return [ fields.rid, fields.k, fields.m, fields.url ].some(
			( field ) =>
				'string' === typeof field &&
				field.toLowerCase().includes( filterLower )
		);
	}

	/**
	 * Validate and enrich one raw errors envelope into a row.
	 *
	 * Drops an empty rid, the `connected` sentinel, and any VALUE that is not a
	 * plain object. Clips the message at `MAX_M_LENGTH` and the displayed URL at
	 * `MAX_URL_LENGTH`, but hashes the UNCLIPPED URL's identity, so `urlHash`
	 * keys the same Overview URL detail its row is stored under. The
	 * `method`, `url` and `urlHash` trio appears only when the entry carried a
	 * URL, which is what leaves that cell empty for an entry with none.
	 *
	 * The `n` line number survives only inside `raw`, the debug-mode JSON of the
	 * whole VALUE, which rides along with `msgId`, `key` and the `struct` flag
	 * that makes debug mode pretty-print the record instead of printing it as
	 * one line. `content` satisfies the base's row contract — it is the fallback
	 * debug mode renders when a row carries no `raw` — and `matchesFilter()`
	 * reads the shaped fields rather than it.
	 *
	 * @param {Array} message The 7-field envelope (KEY=rid, VALUE=entry, ID the
	 *                        `segment:offset:length` breadcrumb).
	 * @return {?ErrorRow} Row fields, or null to drop the envelope.
	 */
	shapeRow( message ) {
		const rid = message[ KEY ];
		if ( ! rid ) {
			return null;
		}
		// SseIn snoops the `connected` handshake off; drop it if it lands.
		if ( 'connected' === rid ) {
			return null;
		}
		const value = message[ VALUE ];
		if ( ! value || 'object' !== typeof value || Array.isArray( value ) ) {
			return null;
		}

		let m = value.m || '';
		if ( 'string' === typeof m && m.length > MAX_M_LENGTH ) {
			m = m.substring( 0, MAX_M_LENGTH ) + '...';
		}
		const k = value.k || '';
		const method = 'string' === typeof value.method ? value.method : '';
		const rawUrl = 'string' === typeof value.url ? value.url : '';
		// Read back before the clip, which could cut a moved path's escape.
		const url = clip( requestedUrl( rawUrl ), MAX_URL_LENGTH );
		const row = {
			rid,
			ts: value.ts || 0,
			k,
			m,
			msgId: 'string' === typeof message[ ID ] ? message[ ID ] : '',
			key: 'string' === typeof rid ? rid : '',
			raw: JSON.stringify( value ),
			struct: true,
			content: `${ rid } ${ k } ${ m }${ url ? ' ' + url : '' }`,
		};
		if ( url ) {
			row.method = method;
			row.url = url;
			row.urlHash = urlHash( rawUrl );
		}
		return row;
	}

	/**
	 * The base's Hidden, target-less schema under this node's description.
	 *
	 * @return {Object} Schema the console palette and `help` render.
	 */
	static nodeSchema() {
		return {
			...super.nodeSchema(),
			description: 'Owns the Error Log view model.',
		};
	}
}

/**
 * The view class under the name TSL and the console palette resolve, exported
 * so the `eln/errors` source hands `makeNode` the class itself: that name table is a
 * per-bundle static, and a station tab building its graph through another bundle's
 * interpreter cannot resolve a name this bundle registered (ADR-16).
 */
export const views = CommandInterpreterNode.registerNodeClasses( {
	PerfErrorsView: PerfErrorsViewNode,
} );
