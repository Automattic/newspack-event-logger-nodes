/**
 * error-log:view tests — the Error Log's LogStreamViewNode subclass.
 *
 * The shared base owns the ring (`lines`/`lineAt`/`linesCount`), the monotonic
 * `id` + `isEven` stamps, the paused belt + step budget, the decaying `lps`,
 * seek tracking, and the shared controls; those have their
 * own suite in the substrate. Here we pin the subclass surface: `shapeRow`'s
 * envelope validation + enrichment (KEY=rid, VALUE={ts, k, m, n, method, url},
 * plus the shared debug trio), the `select` seek arming, and the published
 * view model.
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
import { PerfErrorsViewNode, views } from '../perf-errors-view-node';

// Naming registers in the per-process Core registry; clear it between tests.
beforeEach( () => Core.reset() );

// Construct + name directly; bare-new is the seam.
function makeView( name, opts = {} ) {
	const node = new PerfErrorsViewNode( opts.maxLines );
	node.name = name;
	// What the graph does: the dashboard drives controls under the view's name.
	node.controlFrom = name;
	return node;
}

// An envelope as the wire delivers it: KEY=rid, VALUE={ts, k, m, n, method, url}.
const envMsg = ( rid, value ) => {
	const m = newMessage();
	m[ TYPE ] = TM_STRUCT;
	m[ KEY ] = rid;
	m[ VALUE ] = value;
	return m;
};

// A control from the dashboard; recognised by FROM, not by payload shape.
const controlMsg = ( payload ) => {
	const m = newMessage();
	m[ TYPE ] = TM_STRUCT;
	m[ FROM ] = 'error-log:view';
	m[ VALUE ] = payload;
	return m;
};

test( 'extends the shared LogStreamViewNode base', () => {
	expect( makeView( 'error-log:view' ) ).toBeInstanceOf( LogStreamViewNode );
} );

test( 'appends rows newest-first with the base monotonic id, capped', () => {
	const v = makeView( 'error-log:view', { maxLines: 2 } );
	v.fill( envMsg( 'a', { ts: 1, k: 'error', m: 'x' } ) );
	v.fill( envMsg( 'b', { ts: 2, k: 'warning', m: 'y' } ) );
	v.fill( envMsg( 'c', { ts: 3, k: 'error', m: 'z' } ) );
	expect( v.lines.map( ( e ) => e.rid ) ).toEqual( [ 'c', 'b' ] );
	expect( v.lines[ 0 ].id ).toBe( 3 );
	expect( v.lines[ 0 ].isEven ).toBe( false );
} );

test( 'exposes a decaying lps rate on the node instance', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'a', { ts: 1, k: 'error', m: 'x' } ) );
	expect( typeof v.lps ).toBe( 'number' );
	expect( v.lps ).toBeGreaterThan( 0 );
} );

test( 'exposes O(1) windowed reads — linesCount + lineAt (newest-first) — for the virtual list', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'a', { ts: 1, k: 'error', m: 'x' } ) );
	v.fill( envMsg( 'b', { ts: 2, k: 'error', m: 'y' } ) );
	v.fill( envMsg( 'c', { ts: 3, k: 'error', m: 'z' } ) );
	expect( v.linesCount ).toBe( 3 );
	expect( v.lineAt( 0 ).rid ).toBe( 'c' ); // newest
	expect( v.lineAt( 2 ).rid ).toBe( 'a' ); // oldest
	expect( v.lineAt( 3 ) ).toBeUndefined();
} );

test( 'lineAt + linesCount respect the cap (oldest overwritten) on a small ring', () => {
	const v = makeView( 'error-log:view', { maxLines: 3 } );
	for ( let i = 0; i < 10; i++ ) {
		v.fill( envMsg( `r${ i }`, { ts: i, k: 'error', m: `m${ i }` } ) );
	}
	expect( v.linesCount ).toBe( 3 );
	expect( v.lineAt( 0 ).rid ).toBe( 'r9' ); // newest
	expect( v.lineAt( 2 ).rid ).toBe( 'r7' ); // oldest in cap
} );

test( 'enriches each row with rid, ts, k, m + the shared debug trio', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'first', { ts: 111, k: 'error', m: 'one' } ) );
	const m2 = envMsg( 'second', { ts: 222, k: 'warning', m: 'two' } );
	m2[ ID ] = '4:640:80';
	v.fill( m2 );
	expect( v.lines[ 0 ] ).toMatchObject( {
		id: 2,
		rid: 'second',
		ts: 222,
		k: 'warning',
		m: 'two',
		msgId: '4:640:80',
		key: 'second',
		struct: true,
	} );
	expect( JSON.parse( v.lines[ 0 ].raw ) ).toEqual( {
		ts: 222,
		k: 'warning',
		m: 'two',
	} );
	expect( v.lines[ 0 ].content ).toContain( 'second' );
	expect( v.lines[ 0 ].content ).toContain( 'warning' );
	expect( v.lines[ 0 ].content ).toContain( 'two' );
	expect( v.lines[ 1 ] ).toMatchObject( {
		id: 1,
		rid: 'first',
		ts: 111,
		k: 'error',
		m: 'one',
	} );
} );

test( 'retains request URL context and hashes it for the URL detail link', () => {
	const v = makeView( 'error-log:view' );
	const url = '/error-context-731?errors-worker-731';
	v.fill(
		envMsg( 'url-context-rid-731', {
			ts: 731,
			k: 'error',
			m: 'sentinel failure 731',
			method: 'PATCH',
			url,
		} )
	);

	expect( v.lines[ 0 ] ).toEqual(
		expect.objectContaining( {
			method: 'PATCH',
			url,
			urlHash: fnv1a( url ),
		} )
	);
} );

test( 'shows the URL as sent and links by its identity', () => {
	const v = makeView( 'error-log:view' );
	const url = 'http://Kea.Test/Moa-4402/?v=?';
	v.fill(
		envMsg( 'case-rid-4402', {
			k: 'error',
			m: 'case failure 4402',
			method: 'GET',
			url,
		} )
	);

	expect( v.lines[ 0 ].url ).toBe( url );
	expect( v.lines[ 0 ].urlHash ).toBe(
		fnv1a( 'https://kea.test/moa-4402/?v=?' )
	);
} );

test( 'shows a grouped key as the URL its request asked for, hashing the key', () => {
	const v = makeView( 'error-log:view' );
	const url = 'https://kea.test/author/sociales?/page/2/&moa=?';
	v.fill(
		envMsg( 'grouped-rid-5108', {
			k: 'error',
			m: 'grouped failure 5108',
			method: 'GET',
			url,
		} )
	);

	expect( v.lines[ 0 ].url ).toBe(
		'https://kea.test/author/sociales/page/2/?moa=?'
	);
	expect( v.lines[ 0 ].urlHash ).toBe( fnv1a( url ) );
} );

test( 'hashes the full request URL while clipping only its display value', () => {
	const v = makeView( 'error-log:view' );
	const url = `/long-error-url-731/${ 'x731'.repeat(
		525
	) }?errors-worker-731`;
	v.fill(
		envMsg( 'long-url-rid-731', {
			k: 'error',
			m: 'long URL failure 731',
			method: 'PATCH',
			url,
		} )
	);

	expect( v.lines[ 0 ].url ).toHaveLength( 2003 );
	expect( v.lines[ 0 ].urlHash ).toBe( fnv1a( url ) );
	expect( v.lines[ 0 ].urlHash ).not.toBe( fnv1a( v.lines[ 0 ].url ) );
} );

test( 'defaults missing optional VALUE fields (ts=0, k="", m="")', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'rid', {} ) );
	expect( v.lines[ 0 ] ).toEqual(
		expect.objectContaining( { rid: 'rid', ts: 0, k: '', m: '' } )
	);
} );

test( 'reads a structured message as its JSON, and each field by its type', () => {
	const v = makeView( 'perf-errors:view' );
	v.fill(
		envMsg( 'rid-oscar-9', {
			ts: '1748962000',
			k: 4413,
			m: { code: 'papa-17', rows: [ 3, 5 ] },
		} )
	);
	expect( v.lines[ 0 ] ).toEqual(
		expect.objectContaining( {
			ts: 0,
			k: '4413',
			m: '{"code":"papa-17","rows":[3,5]}',
		} )
	);
} );

test( 'clips long m at 1000 chars with ellipsis', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'rid', { ts: 1, k: 'X', m: 'x'.repeat( 2000 ), n: 0 } ) );
	expect( v.lines[ 0 ].m.length ).toBe( 1003 );
	expect( v.lines[ 0 ].m.endsWith( '...' ) ).toBe( true );
} );

test( 'keeps the debug raw JSON whole and parseable', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'rid-raw', { ts: 1, k: 'X', m: 'y'.repeat( 9000 ) } ) );
	expect( JSON.parse( v.lines[ 0 ].raw ).m ).toBe( 'y'.repeat( 9000 ) );
} );

test( 'drops envelopes with no rid (KEY empty)', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( '', { ts: 1, k: 'error', m: 'x' } ) );
	expect( v.lines ).toHaveLength( 0 );
} );

test( 'drops envelopes whose VALUE is a string (not an object)', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'rid', 'just a string' ) );
	expect( v.lines ).toHaveLength( 0 );
} );

test( 'drops envelopes whose VALUE is an array', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'rid', [ 1, 2, 3 ] ) );
	expect( v.lines ).toHaveLength( 0 );
} );

test( 'drops the `connected` sentinel (which the SseInNode would otherwise stream through)', () => {
	const v = makeView( 'error-log:view' );
	// The `connected` sentinel must NOT land in the error buffer.
	v.fill( envMsg( 'connected', { slot: 0, partition: 0, pid: 1 } ) );
	expect( v.lines ).toHaveLength( 0 );
} );

test( 'appending rows does NOT notify the view (no per-row React re-render)', () => {
	const v = makeView( 'error-log:view' );
	const spy = jest.spyOn( v, 'notify' );
	v.fill( envMsg( 'a', { ts: 1, k: 'error', m: 'x' } ) );
	v.fill( envMsg( 'b', { ts: 2, k: 'error', m: 'y' } ) );
	expect( spy ).not.toHaveBeenCalled();
} );

test( 'pause stops appends and publishes paused', () => {
	const v = makeView( 'error-log:view' );
	v.fill( controlMsg( { action: 'pause', paused: true } ) );
	v.fill( envMsg( 'a', { ts: 1, k: 'error', m: 'x' } ) );
	expect( v.lines ).toHaveLength( 0 );
	expect( Core.node( 'error-log:view' ).view.paused ).toBe( true );
} );

test( 'a step budget admits exactly that many rows through the paused belt', () => {
	const v = makeView( 'error-log:view' );
	v.fill( controlMsg( { action: 'pause', paused: true } ) );
	v.fill( controlMsg( { action: 'step', frames: 2 } ) );
	v.fill( envMsg( 'stepped-1', { ts: 1, k: 'error', m: 'x' } ) );
	v.fill( envMsg( 'stepped-2', { ts: 2, k: 'error', m: 'y' } ) );
	v.fill( envMsg( 'dropped-3', { ts: 3, k: 'error', m: 'z' } ) );
	expect( v.lines.map( ( e ) => e.rid ) ).toEqual( [
		'stepped-2',
		'stepped-1',
	] );
} );

test( 'connection control publishes connectionError', () => {
	const v = makeView( 'error-log:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	expect( Core.node( 'error-log:view' ).view.connectionError ).toBe( true );
} );

test( 'clear empties the ring and resets the id counter', () => {
	const v = makeView( 'error-log:view' );
	v.fill( envMsg( 'a', { ts: 1, k: 'error', m: 'x' } ) );
	v.fill( controlMsg( { action: 'clear' } ) );
	expect( v.lines ).toHaveLength( 0 );
	// Counter reset: the next row is id 1 again.
	v.fill( envMsg( 'after', { ts: 2, k: 'error', m: 'y' } ) );
	expect( v.lines[ 0 ].id ).toBe( 1 );
} );

test( 'publishes an initial view model on construction', () => {
	const v = makeView( 'error-log:view' );
	expect( v.view ).toEqual( {
		paused: false,
		connectionError: false,
		mode: 'live',
		lastReceivedSegment: null,
	} );
} );

test( 'names the node', () => {
	const v = makeView( 'error-log:view' );
	expect( v.name ).toBe( 'error-log:view' );
} );

// Seek/live feedback: only meaningful while browsing ONE partition dir, so it is
// gated on `seekActive` (armed by a `select` control carrying a dir). Distinct
// values (segments 98/105, offset 1200) so a silently-dropped change fails loud.
describe( 'error-log:view — seek feedback (single-dir browse)', () => {
	const envWithId = ( id, rid = 'e1' ) => {
		const m = envMsg( rid, { ts: 1, k: 'error', m: 'x' } );
		m[ ID ] = id;
		return m;
	};

	test( 'does not track breadcrumbs under the glob-live default (seekActive off)', () => {
		const v = makeView( 'error-log:view' );
		v.fill( envWithId( '98:0:40' ) );
		expect( v.seekActive ).toBe( false );
		expect( v.lastReceivedSegment ).toBe( null );
		expect( v.mode ).toBe( 'live' );
	} );

	test( 'a select control with a dir arms tracking, clears the ring, and follows the segment', () => {
		const v = makeView( 'error-log:view' );
		v.fill( envMsg( 'pre-select', { ts: 1, k: 'error', m: 'x' } ) );
		v.fill( controlMsg( { action: 'select', dir: 'errors.p3' } ) );
		expect( v.seekActive ).toBe( true );
		expect( v.lines ).toHaveLength( 0 );
		v.fill( envWithId( '98:0:40' ) );
		expect( v.lastReceivedSegment ).toBe( 98 );
		expect( v.view.lastReceivedSegment ).toBe( 98 );
	} );

	test( 'a select control with an empty dir disarms tracking and resets it', () => {
		const v = makeView( 'error-log:view' );
		v.fill( controlMsg( { action: 'select', dir: 'errors.p3' } ) );
		v.fill( envWithId( '98:0:40' ) );
		v.fill( controlMsg( { action: 'select', dir: '' } ) );
		expect( v.seekActive ).toBe( false );
		expect( v.lastReceivedSegment ).toBe( null );
		v.fill( envWithId( '77:0:40' ) );
		expect( v.lastReceivedSegment ).toBe( null );
	} );

	test( 'browse enters replay from a clean slate and flips to live at the end', () => {
		const v = makeView( 'error-log:view' );
		v.fill( controlMsg( { action: 'select', dir: 'errors.p3' } ) );
		v.fill( envWithId( '97:0:40', 'pre-browse' ) );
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
		v.fill( envWithId( '98:100:20' ) ); // behind the end segment
		expect( v.mode ).toBe( 'replay' );
		v.fill( envWithId( '105:1160:40' ) ); // 1160 + 40 = 1200 → caught up
		expect( v.mode ).toBe( 'live' );
		expect( v.view.mode ).toBe( 'live' );
	} );

	test( 'follow returns the view to live', () => {
		const v = makeView( 'error-log:view' );
		v.fill( controlMsg( { action: 'select', dir: 'errors.p3' } ) );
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

describe( 'error-log:view — nodeSchema', () => {
	test( 'is a Hidden, terminal (no output port) node', () => {
		const schema = makeView( 'error-log:view' ).constructor.nodeSchema();
		expect( schema.has_target ).toBe( false );
		expect( schema.category ).toBe( 'Hidden' );
		expect( typeof schema.description ).toBe( 'string' );
		expect( schema.description.length ).toBeGreaterThan( 0 );
		expect( schema.arguments ).toEqual( [] );
		expect( schema.commands ).toEqual( [] );
	} );
} );

describe( 'ingest filter', () => {
	it( 'matches the fields the toolbar placeholder promises', () => {
		const v = new PerfErrorsViewNode();

		expect( v.matchesFilter( { m: 'db timeout' }, 'timeout' ) ).toBe(
			true
		);
		expect( v.matchesFilter( { m: 'all good' }, 'timeout' ) ).toBe( false );
	} );

	it( 'does not fall back to the base content match', () => {
		const v = new PerfErrorsViewNode();

		// `content` is the base's field; a hit there must not admit a row
		// whose searchable fields miss, or the filter lies about its scope.
		expect( v.matchesFilter( { content: 'db timeout' }, 'timeout' ) ).toBe(
			false
		);
	} );
} );

// Importing the view registers it: the class table `make_node` and the palette
// resolve names against is what the dashboard's TSL reaches this class through.
describe( 'registration', () => {
	it( 'registers PerfErrorsView for make_node', () => {
		expect( views ).toEqual( { PerfErrorsView: PerfErrorsViewNode } );
		expect( CommandInterpreterNode.includeNodes.PerfErrorsView ).toBe(
			PerfErrorsViewNode
		);
	} );
} );
