/**
 * request-log:view tests — the Request Log's LogStreamViewNode subclass.
 *
 * The shared base owns the ring (`lines`/`lineAt`/`linesCount`), the monotonic
 * `id` + `isEven` stamps, the paused belt + step budget, the decaying `lps`,
 * seek tracking, and the shared controls; those have their
 * own suite in the substrate. Here we pin the subclass surface: `shapeRow`'s
 * defensive enrichment (+ the shared debug trio), the `select` seek arming,
 * and the published view model.
 */

import fnv1a from '@newspack-nodes/shared/utils/fnv1a';
import {
	KEY,
	FROM,
	VALUE,
	TYPE,
	ID,
	TM_STRUCT,
	newMessage,
	Core,
	CommandInterpreterNode,
} from '@newspack-nodes/runtime';
import { LogStreamViewNode } from '@newspack-nodes/shared/nodes/log-stream-view-node';
import { RequestLogViewNode, views } from '../request-log-view-node';

// Naming registers in the per-process Core registry; clear it between tests.
beforeEach( () => Core.reset() );

// Construct + name directly; bare-new + name= is the seam.
function makeView( name, opts = {} ) {
	const node = new RequestLogViewNode( opts.maxLines );
	node.name = name;
	// What the graph does: the dashboard drives controls under the view's name.
	node.controlFrom = name;
	return node;
}

// A completed-request envelope: TM_STRUCT, KEY=rid, VALUE=the raw summary.
function rowMsg( req ) {
	const { rid = '', ...value } = req;
	const m = newMessage();
	m[ TYPE ] = TM_STRUCT;
	m[ KEY ] = rid;
	m[ VALUE ] = value;
	return m;
}

// A control from the dashboard; recognised by FROM, not by payload shape.
function controlMsg( payload ) {
	const m = newMessage();
	m[ TYPE ] = TM_STRUCT;
	m[ FROM ] = 'request-log:view';
	m[ VALUE ] = payload;
	return m;
}

function row( overrides = {} ) {
	return {
		rid: 'r1',
		url: '/foo',
		method: 'GET',
		duration_ms: 50,
		status_code: 200,
		end_time: 1748960000,
		remote_addr: '10.0.0.1',
		user_agent: 'curl/7',
		...overrides,
	};
}

test( 'extends the shared LogStreamViewNode base', () => {
	expect( makeView( 'request-log:view' ) ).toBeInstanceOf(
		LogStreamViewNode
	);
} );

test( 'appends rows newest-first into lines (no publish)', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( row( { rid: 'a' } ) ) );
	v.fill( rowMsg( row( { rid: 'b' } ) ) );
	v.fill( rowMsg( row( { rid: 'c' } ) ) );
	expect( v.lines[ 0 ].rid ).toBe( 'c' ); // newest first
	expect( v.lines ).toHaveLength( 3 );
} );

test( 'appending rows does NOT notify the view (no per-row React re-render)', () => {
	const v = makeView( 'request-log:view' );
	const spy = jest.spyOn( v, 'notify' );
	v.fill( rowMsg( row() ) );
	v.fill( rowMsg( row() ) );
	expect( spy ).not.toHaveBeenCalled();
} );

test( 'caps the ring at maxLines (newest kept)', () => {
	const v = makeView( 'request-log:view', { maxLines: 3 } );
	for ( let i = 0; i < 5; i++ ) {
		v.fill( rowMsg( row( { rid: `r${ i }` } ) ) );
	}
	expect( v.lines ).toHaveLength( 3 );
	expect( v.lines[ 0 ].rid ).toBe( 'r4' ); // newest
	expect( v.lines[ 2 ].rid ).toBe( 'r2' ); // oldest still in cap
} );

test( 'urlHash keeps the ?worker marker so nodes/ELN URLs deep-link (matches PHP url_hash)', () => {
	const v = makeView( 'request-log:view' );
	v.fill(
		rowMsg( row( { rid: 'w', url: '/jobs/x?reconcile', end_time: 1 } ) )
	);
	// PHP url_hash hashes the full string incl. ?worker; don't strip at '?'.
	expect( v.lines[ 0 ].urlHash ).toBe( fnv1a( '/jobs/x?reconcile' ) );
	expect( v.lines[ 0 ].urlHash ).not.toBe( fnv1a( '/jobs/x' ) );
} );

test( 'a row shows its URL as sent and links by its identity', () => {
	const v = makeView( 'request-log:view' );
	v.fill(
		rowMsg(
			row( {
				rid: 'case-4402',
				url: 'http://Kea.Test/Metro/EventSearch?v=?',
				end_time: 1,
			} )
		)
	);

	expect( v.lines[ 0 ].url ).toBe( 'http://Kea.Test/Metro/EventSearch?v=?' );
	expect( v.lines[ 0 ].urlHash ).toBe(
		fnv1a( 'https://kea.test/metro/eventsearch?v=?' )
	);
} );

test( 'urlHash keys the FULL url, not the display clip', () => {
	// The display clip is a display decision; `urlHash` is an identity. PHP's
	// `Log_Manager::url_hash()` hashes the whole string, and the Error Log's
	// view node says so in its own docblock — so a URL past the clip must not
	// deep-link to a hash the Overview has never heard of.
	const long = '/reports/' + 'q'.repeat( 2600 );
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( row( { rid: 'long', url: long, end_time: 1 } ) ) );

	expect( v.lines[ 0 ].urlHash ).toBe( fnv1a( long ) );
	expect( v.lines[ 0 ].url ).toBe( long );
} );

test( 'stamps each row with the base monotonic id + isEven stripe', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( row( { rid: 'first', url: '/a', end_time: 111 } ) ) );
	v.fill( rowMsg( row( { rid: 'second', url: '/b', end_time: 222 } ) ) );
	expect( v.lines[ 0 ] ).toMatchObject( {
		id: 2,
		isEven: true,
		rid: 'second',
		url: '/b',
		timestamp: 222,
	} );
	expect( typeof v.lines[ 0 ].urlHash ).toBe( 'string' );
	expect( v.lines[ 1 ] ).toMatchObject( {
		id: 1,
		isEven: false,
		rid: 'first',
		timestamp: 111,
	} );
} );

test( 'carries the shared debug trio + a searchable content line on each row', () => {
	const v = makeView( 'request-log:view' );
	const m = rowMsg(
		row( { rid: 'r-dbg-407', url: '/dbg-407', status_code: 503 } )
	);
	m[ ID ] = '7:120:30';
	v.fill( m );
	const shaped = v.lines[ 0 ];
	expect( shaped.msgId ).toBe( '7:120:30' );
	expect( shaped.key ).toBe( 'r-dbg-407' );
	expect( shaped.struct ).toBe( true );
	expect( JSON.parse( shaped.raw ) ).toMatchObject( {
		url: '/dbg-407',
		status_code: 503,
	} );
	expect( shaped.content ).toBe( 'GET /dbg-407 503 r-dbg-407' );
} );

test( 'keeps the debug raw JSON whole and parseable', () => {
	const v = makeView( 'request-log:view' );
	v.fill(
		rowMsg(
			row( { rid: 'r-raw', url: '/raw', user_agent: 'u'.repeat( 9000 ) } )
		)
	);
	// Parsing proves the row carries the whole JSON, long fields included.
	expect( JSON.parse( v.lines[ 0 ].raw ).user_agent ).toBe(
		'u'.repeat( 9000 )
	);
} );

test( 'drops a row whose url is not a string', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( row( { rid: 'r-num-563', url: 563 } ) ) );
	expect( v.lines ).toHaveLength( 0 );
} );

test( 'exposes a decaying lps rate on the node instance', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( row() ) );
	expect( typeof v.lps ).toBe( 'number' );
	expect( v.lps ).toBeGreaterThan( 0 );
} );

test( 'exposes O(1) windowed reads — linesCount + lineAt (newest-first) — for the virtual list', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( row( { rid: 'a' } ) ) );
	v.fill( rowMsg( row( { rid: 'b' } ) ) );
	v.fill( rowMsg( row( { rid: 'c' } ) ) );
	expect( v.linesCount ).toBe( 3 );
	expect( v.lineAt( 0 ).rid ).toBe( 'c' ); // newest
	expect( v.lineAt( 2 ).rid ).toBe( 'a' ); // oldest
	expect( v.lineAt( 3 ) ).toBeUndefined();
} );

test( 'pause stops appends and the published model reflects paused', () => {
	const v = makeView( 'request-log:view' );
	v.fill( controlMsg( { action: 'pause', paused: true } ) );
	v.fill( rowMsg( row( { rid: 'ignored' } ) ) );
	expect( v.lines ).toHaveLength( 0 );
	expect( v.view.paused ).toBe( true );
} );

test( 'a step budget admits exactly that many rows through the paused belt', () => {
	const v = makeView( 'request-log:view' );
	v.fill( controlMsg( { action: 'pause', paused: true } ) );
	v.fill( controlMsg( { action: 'step', frames: 2 } ) );
	v.fill( rowMsg( row( { rid: 'stepped-1' } ) ) );
	v.fill( rowMsg( row( { rid: 'stepped-2' } ) ) );
	v.fill( rowMsg( row( { rid: 'dropped-3' } ) ) );
	expect( v.lines.map( ( e ) => e.rid ) ).toEqual( [
		'stepped-2',
		'stepped-1',
	] );
} );

test( 'resume after pause lets rows through again', () => {
	const v = makeView( 'request-log:view' );
	v.fill( controlMsg( { action: 'pause', paused: true } ) );
	v.fill( rowMsg( row( { rid: 'dropped' } ) ) );
	v.fill( controlMsg( { action: 'pause', paused: false } ) );
	v.fill( rowMsg( row( { rid: 'kept' } ) ) );
	expect( v.view.paused ).toBe( false );
	expect( v.lines ).toHaveLength( 1 );
	expect( v.lines[ 0 ].rid ).toBe( 'kept' );
} );

test( 'clear empties the ring and resets the id counter', () => {
	const v = makeView( 'request-log:view' );
	for ( let i = 0; i < 10; i++ ) {
		v.fill( rowMsg( row( { rid: `r${ i }` } ) ) );
	}
	v.fill( controlMsg( { action: 'clear' } ) );
	expect( v.lines ).toHaveLength( 0 );
	// Counter reset: the next row is id 1 again.
	v.fill( rowMsg( row( { rid: 'after' } ) ) );
	expect( v.lines[ 0 ].id ).toBe( 1 );
} );

test( 'the published model carries paused, connectionError, and seek feedback', () => {
	const v = makeView( 'request-log:view' );
	v.fill( controlMsg( { action: 'pause', paused: false } ) );
	expect( Object.keys( v.view ).sort() ).toEqual( [
		'connectionError',
		'lastReceivedSegment',
		'mode',
		'paused',
	] );
} );

test( 'connection control publishes connectionError', () => {
	const v = makeView( 'request-log:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	expect( v.view.connectionError ).toBe( true );
} );

test( 'a connectionError:false control clears the published flag', () => {
	const v = makeView( 'request-log:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	v.fill( controlMsg( { action: 'connection', connectionError: false } ) );
	expect( v.view.connectionError ).toBe( false );
} );

test( 'an unrelated control leaves connectionError untouched', () => {
	const v = makeView( 'request-log:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	v.fill( controlMsg( { action: 'pause', paused: true } ) );
	expect( v.view.connectionError ).toBe( true );
} );

test( 'publishes an initial view model on construction', () => {
	const v = makeView( 'request-log:view' );
	expect( v.view ).toEqual( {
		paused: false,
		connectionError: false,
		mode: 'live',
		lastReceivedSegment: null,
	} );
} );

test( 'names the node', () => {
	const v = makeView( 'request-log:view' );
	expect( v.name ).toBe( 'request-log:view' );
} );

// Defensive shaping inlined from the dropped request-log:transform node.

test( 'drops a raw envelope whose VALUE has no url (defensive)', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( { rid: 'no-url' } ) );
	expect( v.lines ).toHaveLength( 0 );
} );

test( 'drops a raw envelope whose VALUE is not an object', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( 'string' ) );
	v.fill( rowMsg( [ 1, 2, 3 ] ) );
	expect( v.lines ).toHaveLength( 0 );
} );

test( 'carries url whole when appending', () => {
	const v = makeView( 'request-log:view' );
	const longUrl = 'https://x/' + 'a'.repeat( 5000 );
	v.fill(
		rowMsg( {
			rid: 'r-long',
			method: 'GET',
			url: longUrl,
			duration_ms: 1,
		} )
	);
	expect( v.lines ).toHaveLength( 1 );
	expect( v.lines[ 0 ].url ).toBe( longUrl );
} );

test( 'carries user_agent whole when appending', () => {
	const v = makeView( 'request-log:view' );
	const longUA = 'a'.repeat( 1000 );
	v.fill(
		rowMsg( {
			rid: 'r-ua',
			method: 'GET',
			url: 'https://x',
			user_agent: longUA,
		} )
	);
	expect( v.lines ).toHaveLength( 1 );
	expect( v.lines[ 0 ].user_agent ).toBe( longUA );
} );

test( 'fills sensible defaults for missing fields on the appended row', () => {
	const v = makeView( 'request-log:view' );
	v.fill( rowMsg( { url: 'https://x' } ) );
	expect( v.lines ).toHaveLength( 1 );
	const e = v.lines[ 0 ];
	expect( e.rid ).toBe( '' );
	expect( e.duration_ms ).toBe( 0 );
	expect( e.status_code ).toBe( 0 );
	expect( e.remote_addr ).toBe( '' );
	expect( e.user_agent ).toBe( '' );
	expect( e.timestamp ).toBe( 0 );
} );

test( 'reads a field not of the type its producer writes as missing', () => {
	const v = makeView( 'request-log:view' );
	v.fill(
		rowMsg( {
			url: '/mike-58',
			method: [ 'PATCH' ],
			status_code: '503',
			duration_ms: '61.25',
			end_time: '1748961234',
			remote_addr: { ip: '10.9.8.7' },
			user_agent: false,
		} )
	);
	const e = v.lines[ 0 ];
	expect( e.method ).toBe( '' );
	expect( e.status_code ).toBe( 0 );
	expect( e.duration_ms ).toBe( 0 );
	expect( e.timestamp ).toBe( 0 );
	expect( e.remote_addr ).toBe( '' );
	expect( e.user_agent ).toBe( '' );
} );

// Seek/live feedback: only meaningful while browsing ONE partition dir, so it is
// gated on `seekActive` (armed by a `select` control carrying a dir). Distinct
// values (segments 98/105, offsets 1200) so a silently-dropped change fails loud.
describe( 'request-log:view — seek feedback (single-dir browse)', () => {
	const rowWithId = ( id, overrides = {} ) => {
		const m = rowMsg( row( overrides ) );
		m[ ID ] = id;
		return m;
	};

	test( 'does not track breadcrumbs under the glob-live default (seekActive off)', () => {
		const v = makeView( 'request-log:view' );
		v.fill( rowWithId( '98:0:40' ) );
		expect( v.seekActive ).toBe( false );
		expect( v.lastReceivedSegment ).toBe( null );
		expect( v.mode ).toBe( 'live' );
	} );

	test( 'a select control with a dir arms tracking, clears the ring, and follows the segment', () => {
		const v = makeView( 'request-log:view' );
		v.fill( rowMsg( row( { rid: 'pre-select' } ) ) );
		v.fill( controlMsg( { action: 'select', dir: 'completed.p4' } ) );
		expect( v.seekActive ).toBe( true );
		expect( v.lines ).toHaveLength( 0 );
		v.fill( rowWithId( '98:0:40' ) );
		expect( v.lastReceivedSegment ).toBe( 98 );
		expect( v.view.lastReceivedSegment ).toBe( 98 );
	} );

	test( 'a select control with an empty dir disarms tracking and resets it', () => {
		const v = makeView( 'request-log:view' );
		v.fill( controlMsg( { action: 'select', dir: 'completed.p4' } ) );
		v.fill( rowWithId( '98:0:40' ) );
		v.fill( controlMsg( { action: 'select', dir: '' } ) );
		expect( v.seekActive ).toBe( false );
		expect( v.lastReceivedSegment ).toBe( null );
		v.fill( rowWithId( '77:0:40' ) );
		expect( v.lastReceivedSegment ).toBe( null );
	} );

	test( 'browse enters replay from a clean slate and flips to live at the end', () => {
		const v = makeView( 'request-log:view' );
		v.fill( controlMsg( { action: 'select', dir: 'completed.p4' } ) );
		v.fill( rowWithId( '97:0:40', { rid: 'pre-browse' } ) );
		v.fill(
			controlMsg( {
				action: 'browse',
				segments: [
					{ id: 97, size: 1 },
					{ id: 98, size: 1 },
					{ id: 105, size: 1200 },
				],
			} )
		);
		// A rewind starts clean: replays must not mix into the live tail.
		expect( v.lines ).toHaveLength( 0 );
		expect( v.mode ).toBe( 'replay' );
		expect( v.view.mode ).toBe( 'replay' );
		v.fill( rowWithId( '98:100:20' ) ); // behind the end segment
		expect( v.mode ).toBe( 'replay' );
		v.fill( rowWithId( '105:1160:40' ) ); // 1160 + 40 = 1200 → caught up
		expect( v.mode ).toBe( 'live' );
		expect( v.view.mode ).toBe( 'live' );
	} );

	test( 'follow returns the view to live', () => {
		const v = makeView( 'request-log:view' );
		v.fill( controlMsg( { action: 'select', dir: 'completed.p4' } ) );
		v.fill(
			controlMsg( {
				action: 'browse',
				segments: [
					{ id: 97, size: 1 },
					{ id: 98, size: 1 },
					{ id: 105, size: 1200 },
				],
			} )
		);
		v.fill( controlMsg( { action: 'follow' } ) );
		expect( v.mode ).toBe( 'live' );
	} );
} );

describe( 'request-log:view — nodeSchema', () => {
	test( 'is a Hidden, terminal (no output port) node', () => {
		const schema = makeView( 'request-log:view' ).constructor.nodeSchema();
		expect( schema.has_target ).toBe( false );
		expect( schema.category ).toBe( 'Hidden' );
		expect( typeof schema.description ).toBe( 'string' );
		expect( schema.description.length ).toBeGreaterThan( 0 );
		expect( schema.arguments ).toEqual( [] );
		expect( schema.commands ).toEqual( [] );
	} );
} );

describe( 'ingest filter', () => {
	it( 'matches a grouped row by the URL it shows', () => {
		const v = new RequestLogViewNode();
		const url = 'https://kea.test/author/sociales?/page/2/';
		expect( v.matchesFilter( { url }, '/author/sociales/page/2' ) ).toBe(
			true
		);
	} );

	it( 'matches the fields the toolbar placeholder promises', () => {
		const v = new RequestLogViewNode();

		expect( v.matchesFilter( { url: '/checkout/cart' }, 'checkout' ) ).toBe(
			true
		);
		expect( v.matchesFilter( { url: '/about' }, 'checkout' ) ).toBe(
			false
		);
	} );

	it( 'does not fall back to the base content match', () => {
		const v = new RequestLogViewNode();

		// `content` is the base's field; a hit there must not admit a row
		// whose searchable fields miss, or the filter lies about its scope.
		expect(
			v.matchesFilter( { content: '/checkout/cart' }, 'checkout' )
		).toBe( false );
	} );
} );

// Importing the view registers it: the class table `make_node` and the palette
// resolve names against is what the dashboard's TSL reaches this class through.
describe( 'registration', () => {
	it( 'registers RequestLogView for make_node', () => {
		expect( views ).toEqual( { RequestLogView: RequestLogViewNode } );
		expect( CommandInterpreterNode.includeNodes.RequestLogView ).toBe(
			RequestLogViewNode
		);
	} );
} );
