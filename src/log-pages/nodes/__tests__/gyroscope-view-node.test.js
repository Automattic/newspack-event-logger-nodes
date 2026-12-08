/**
 * gyroscope:view tests — owns the in-flight request model.
 *
 * Two cadences: the HIGH-frequency in-flight map (node.requests) + RPS (node.rps)
 * live on the instance and are NOT published — a `snapshot` control, sent at the
 * page's cadence, calls node.snapshot() to reap completed entries, age out
 * stragglers, and serve the sorted+capped rows as a ring. The LOW-frequency
 * control model lives in the `view` field, announced with notify('view').
 *
 * The producer emits ONE record per in-flight request (KEY='inflight', rid in
 * VALUE), not one batched list. The view is written ONCE, correct under BOTH producer
 * modes (full re-emit / delta) with no mode awareness:
 *  - inflight record (KEY='inflight', object with rid) → upsert by rid, stamping a
 *    freshness time; NEVER overwrite a req already marked complete.
 *  - completion (KEY=rid, object with rid) → merge {state:'complete', time/est_ms}.
 *  - snapshot() → show+reap complete entries (one tick), age out in-flight rows not
 *    refreshed within the staleness window (crash/eviction backstop under delta),
 *    update RPS, sort by est_ms desc, cap.
 */

import {
	KEY,
	FROM,
	VALUE,
	TYPE,
	TM_STRUCT,
	newMessage,
	Core,
	CommandInterpreterNode,
} from '@newspack-nodes/runtime';
import { GyroscopeViewNode, views } from '../gyroscope-view-node';

// Naming registers in the per-process Core registry; clear it between tests.
beforeEach( () => Core.reset() );

function makeView( name ) {
	const node = new GyroscopeViewNode();
	node.name = name;
	// What the graph does: the dashboard drives controls under the view's name.
	node.controlFrom = name;
	return node;
}

// A wire envelope: ONE in-flight record — the rid rides KEY ONLY, never VALUE.
function inflightEnvelope( request ) {
	const { rid = '', ...row } = request;
	const m = newMessage();
	m[ KEY ] = rid;
	m[ VALUE ] = row;
	return m;
}

// A completion as produced: KEY=rid, VALUE stamped state:'complete', no rid.
function completeEnvelope( request ) {
	const { rid = '', ...row } = request;
	const m = newMessage();
	m[ KEY ] = rid;
	m[ VALUE ] = { state: 'complete', ...row };
	return m;
}

// A `connected` envelope — KEY='connected', VALUE={pid,slot,partition}.
function connectedEnvelope( payload = { pid: 1, slot: 0, partition: 0 } ) {
	const m = newMessage();
	m[ KEY ] = 'connected';
	m[ VALUE ] = payload;
	return m;
}

// A control from the dashboard; recognised by FROM, not by payload shape.
function controlMsg( payload ) {
	const m = newMessage();
	m[ TYPE ] = TM_STRUCT;
	m[ FROM ] = 'gyroscope:view';
	m[ VALUE ] = payload;
	return m;
}

// A control is recognised by its FROM; an `action` field means nothing.
test( 'a record from another origin is never applied as a control', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'process' } ) );

	const record = newMessage();
	record[ TYPE ] = TM_STRUCT;
	record[ FROM ] = 'gyroscope.p0';
	record[ VALUE ] = { action: 'clear' };
	v.fill( record );

	expect( v.requests.size ).toBe( 1 );
} );

test( 'upserts a per-record inflight envelope into node.requests keyed by rid', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'process' } ) );
	v.fill( inflightEnvelope( { rid: 'b', url: '/b', state: 'query' } ) );
	expect( v.requests.size ).toBe( 2 );
	expect( v.requests.get( 'a' ).url ).toBe( '/a' );
	// An inflight record is NOT a completion — state stays as delivered.
	expect( v.requests.get( 'a' ).state ).toBe( 'process' );
} );

test( 'appending inflight rows does NOT notify the view (no per-row re-render)', () => {
	const v = makeView( 'gyroscope:view' );
	const spy = jest.spyOn( v, 'notify' );
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'process' } ) );
	v.fill( completeEnvelope( { rid: 'a', url: '/a', duration_ms: 5 } ) );
	expect( spy ).not.toHaveBeenCalled();
} );

test( 'a later inflight record updates an in-flight request', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'process' } ) );
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'render' } ) );
	expect( v.requests.get( 'a' ).state ).toBe( 'render' );
} );

test( 'an inflight record never overwrites a request already marked complete', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( completeEnvelope( { rid: 'a', url: '/a', duration_ms: 7 } ) );
	// A late record (produced before the completion) must not resurrect it.
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'process' } ) );
	expect( v.requests.get( 'a' ).state ).toBe( 'complete' );
} );

test( 'a completion retires the matching in-flight entry, merging + marking complete', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill(
		inflightEnvelope( {
			rid: 'a',
			url: '/a',
			method: 'GET',
			state: 'process',
		} )
	);
	v.fill(
		completeEnvelope( { rid: 'a', duration_ms: 33, status_code: 200 } )
	);
	const req = v.requests.get( 'a' );
	expect( req.state ).toBe( 'complete' );
	expect( req.method ).toBe( 'GET' ); // preserved from the inflight entry
	expect( req.url ).toBe( '/a' );
	expect( req.time_ms ).toBe( 33 );
	expect( req.est_ms ).toBe( 33 );
	expect( req.status_code ).toBe( 200 );
} );

test( 'a completion empties the frame the request was last inside', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill(
		inflightEnvelope( {
			rid: 'a',
			url: '/a',
			state: 'include template',
			what: 'Foundation\\Bundle::render_sidebar',
		} )
	);
	// The completion carries no `what`: a finished request is inside nothing.
	v.fill( completeEnvelope( { rid: 'a', duration_ms: 12 } ) );
	expect( v.requests.get( 'a' ).what ).toBe( '' );
} );

test( 'a rid literally named "inflight" routes purely by state', () => {
	// No sentinel exists to collide with: KEY is always the rid and the
	// server-owned state field alone discriminates.
	const view = makeView( 'gyroscope:view' );
	view.fill(
		inflightEnvelope( { rid: 'inflight', state: 'render', url: '/x' } )
	);
	expect( view.requests.get( 'inflight' ).state ).toBe( 'render' );
	view.fill( completeEnvelope( { rid: 'inflight', duration_ms: 4321 } ) );
	expect( view.requests.get( 'inflight' ).state ).toBe( 'complete' );
	expect( view.requests.get( 'inflight' ).est_ms ).toBe( 4321 );
} );

test( 'completion with no prior inflight entry still records the request', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( completeEnvelope( { rid: 'z', url: '/z', duration_ms: 10 } ) );
	expect( v.requests.get( 'z' ).state ).toBe( 'complete' );
	expect( v.requests.get( 'z' ).est_ms ).toBe( 10 );
} );

test( 'completion missing duration_ms defaults time_ms/est_ms to 0', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( completeEnvelope( { rid: 'z', url: '/z' } ) );
	expect( v.requests.get( 'z' ).time_ms ).toBe( 0 );
	expect( v.requests.get( 'z' ).est_ms ).toBe( 0 );
} );

test( 'drops the substrate `connected` envelope (never a gyroscope record)', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( connectedEnvelope() );
	expect( v.requests.size ).toBe( 0 );
} );

test( 'drops an unrecognized wire envelope (string VALUE, no rid)', () => {
	const v = makeView( 'gyroscope:view' );
	const m = newMessage();
	m[ KEY ] = 'x';
	m[ VALUE ] = 'string';
	v.fill( m );
	expect( v.requests.size ).toBe( 0 );
} );

test( 'drops an object VALUE missing rid (defensive)', () => {
	const v = makeView( 'gyroscope:view' );
	const m = newMessage();
	m[ KEY ] = 'x';
	m[ VALUE ] = { method: 'GET', url: '/y' };
	v.fill( m );
	expect( v.requests.size ).toBe( 0 );
} );

test( 'drops a record carrying a field not of the type its producer writes', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill(
		inflightEnvelope( {
			rid: 'r-kilo-31',
			url: '/kilo',
			state: 'render',
			est_ms: '412.5',
		} )
	);
	v.fill(
		inflightEnvelope( {
			rid: 'r-lima-32',
			url: 3207,
			state: 'query',
		} )
	);
	expect( v.requests.size ).toBe( 0 );
} );

test( 'drops an inflight record missing rid (defensive)', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( inflightEnvelope( { url: '/no-rid', state: 'process' } ) );
	expect( v.requests.size ).toBe( 0 );
} );

test( 'snapshot() reaps complete entries (shown one tick then deleted)', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'process' } ) );
	v.fill( completeEnvelope( { rid: 'b', url: '/b', duration_ms: 5 } ) );
	// First snapshot still includes the completed request.
	const first = v.snapshot( 100 );
	expect( first.map( ( r ) => r.rid ).sort() ).toEqual( [ 'a', 'b' ] );
	// It was deleted from the map during that snapshot.
	expect( v.requests.has( 'b' ) ).toBe( false );
	// Second snapshot no longer includes it.
	const second = v.snapshot( 100 );
	expect( second.map( ( r ) => r.rid ) ).toEqual( [ 'a' ] );
} );

test( 'snapshot() ages out an in-flight row not refreshed within the staleness window', () => {
	const nowSpy = jest.spyOn( Date, 'now' );
	try {
		nowSpy.mockReturnValue( 10_000 );
		const v = makeView( 'gyroscope:view' );
		v.fill(
			inflightEnvelope( {
				rid: 'stale-8201',
				url: '/s',
				state: 'process',
			} )
		);
		v.fill(
			inflightEnvelope( {
				rid: 'fresh-8202',
				url: '/f',
				state: 'process',
			} )
		);
		// 21 min later, refresh ONLY 'fresh'; 'stale' passes the twenty-minute window.
		nowSpy.mockReturnValue( 10_000 + 21 * 60 * 1000 );
		v.fill(
			inflightEnvelope( {
				rid: 'fresh-8202',
				url: '/f',
				state: 'render',
			} )
		);
		const rows = v.snapshot( 100 ).map( ( r ) => r.rid );
		expect( rows ).toEqual( [ 'fresh-8202' ] );
		expect( v.requests.has( 'stale-8201' ) ).toBe( false );
	} finally {
		nowSpy.mockRestore();
	}
} );

test( 'snapshot() sorts by est_ms descending and caps to maxRows', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill(
		inflightEnvelope( {
			rid: 'a',
			url: '/a',
			state: 'process',
			est_ms: 10,
		} )
	);
	v.fill(
		inflightEnvelope( {
			rid: 'b',
			url: '/b',
			state: 'process',
			est_ms: 90,
		} )
	);
	v.fill(
		inflightEnvelope( {
			rid: 'c',
			url: '/c',
			state: 'process',
			est_ms: 50,
		} )
	);
	const sorted = v.snapshot( 2 );
	expect( sorted ).toHaveLength( 2 ); // capped
	expect( sorted[ 0 ].rid ).toBe( 'b' ); // 90 first
	expect( sorted[ 1 ].rid ).toBe( 'c' ); // 50 next
} );

test( 'snapshot() updates rps from the reaped completed count', () => {
	const v = makeView( 'gyroscope:view' );
	expect( v.rps ).toBe( 0 );
	v.fill( completeEnvelope( { rid: 'a', url: '/a', duration_ms: 5 } ) );
	v.fill( completeEnvelope( { rid: 'b', url: '/b', duration_ms: 5 } ) );
	v.snapshot( 100 );
	expect( v.rps ).toBeGreaterThan( 0 );
} );

test( 'RPS tracking aggregates per second, not one entry per tick (bounded window)', () => {
	// Perf: requests/sec window is per-second buckets, not one per tick.
	const v = makeView( 'gyroscope:view' );
	for ( let i = 0; i < 500; i++ ) {
		v.fill(
			completeEnvelope( { rid: `r${ i }`, url: '/x', duration_ms: 5 } )
		);
		v.snapshot( 100 );
	}
	expect( Array.isArray( v.rpsBuckets ) ).toBe( true );
	expect( v.rpsBuckets.length ).toBeLessThanOrEqual( 12 );
} );

test( 'clear empties the map, history and rps', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( inflightEnvelope( { rid: 'a', url: '/a', state: 'process' } ) );
	v.fill( inflightEnvelope( { rid: 'b', url: '/b', state: 'process' } ) );
	v.fill( completeEnvelope( { rid: 'c', url: '/c', duration_ms: 5 } ) );
	v.snapshot( 100 ); // builds some rps history
	v.fill( controlMsg( { action: 'clear' } ) );
	expect( v.requests.size ).toBe( 0 );
	const after = v.snapshot( 100 );
	expect( after ).toHaveLength( 0 );
	expect( v.rps ).toBe( 0 );
} );

test( 'connection control publishes connectionError', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	expect( v.view.connectionError ).toBe( true );
} );

test( 'a connectionError:false control clears the published flag', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	v.fill( controlMsg( { action: 'connection', connectionError: false } ) );
	expect( v.view.connectionError ).toBe( false );
} );

test( 'a truthy connectionError control publishes a boolean flag', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: 'zulu-4' } ) );
	expect( v.view ).toEqual( { paused: false, connectionError: true } );
} );

test( 'an unrelated control leaves connectionError untouched', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	v.fill( controlMsg( { action: 'clear' } ) );
	expect( v.view.connectionError ).toBe( true );
} );

test( 'publishes an initial view model on construction', () => {
	const v = makeView( 'gyroscope:view' );
	expect( v.view ).toEqual( { paused: false, connectionError: false } );
} );

test( 'announces each view change to a registered listener', () => {
	const v = makeView( 'gyroscope:view' );
	const seen = [];
	v.register( 'view', 'probe', () => {
		seen.push( v.view );
		return true;
	} );
	const before = v.view;
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	expect( seen ).toEqual( [ { paused: false, connectionError: true } ] );
	// A fresh object per change, so useNodeField re-renders.
	expect( v.view ).not.toBe( before );
} );

test( 'dumpNode omits the view field and keeps the substrate state', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	const dump = v.dumpNode();
	expect( dump ).not.toHaveProperty( 'view' );
	expect( dump ).toHaveProperty( 'registrations' );
	expect( dump ).toHaveProperty( 'setStateCache' );
} );

// The flag lives in `view` alone; a second copy on the node could disagree.
test( 'holds the reconnect flag in the view model only', () => {
	const v = makeView( 'gyroscope:view' );
	v.fill( controlMsg( { action: 'connection', connectionError: true } ) );
	expect( v ).not.toHaveProperty( 'connectionError' );
	expect( v.view.connectionError ).toBe( true );
} );

test( 'names the node', () => {
	const v = makeView( 'gyroscope:view' );
	expect( v.name ).toBe( 'gyroscope:view' );
} );

describe( 'gyroscope:view — the snapshot it serves', () => {
	const KEA = {
		rid: 'kea-7990',
		url: '/alpine/7990',
		state: 'mysql',
		what: 'SELECT ridge',
		est_ms: 900,
	};
	const KAKA = {
		rid: 'kaka-7991',
		url: '/forest/7991',
		state: 'theme',
		what: 'Guide.html',
		est_ms: 4100,
	};

	test( 'serves nothing until a snapshot control takes one', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill( inflightEnvelope( KEA ) );
		expect( v.linesCount ).toBe( 0 );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( v.linesCount ).toBe( 1 );
		expect( v.lineAt( 0 ).rid ).toBe( 'kea-7990' );
	} );

	test( 'serves its rows by est_ms, newest render first, each striped by its place', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill( inflightEnvelope( KEA ) );
		v.fill( inflightEnvelope( KAKA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( [ v.lineAt( 0 ).rid, v.lineAt( 1 ).rid ] ).toEqual( [
			'kaka-7991',
			'kea-7990',
		] );
		expect( [ v.lineAt( 0 ).isEven, v.lineAt( 1 ).isEven ] ).toEqual( [
			true,
			false,
		] );
	} );

	test( 'caps a snapshot at its maxRows', () => {
		const v = makeView( 'gyroscope:view' );
		v.maxRows = 1;
		v.fill( inflightEnvelope( KEA ) );
		v.fill( inflightEnvelope( KAKA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( v.linesCount ).toBe( 1 );
	} );

	test( 'holds a hundred rows unless a caller says otherwise', () => {
		expect( new GyroscopeViewNode().maxRows ).toBe( 100 );
	} );

	test( 'keys each row by its request, and carries its record for debug rows', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill( inflightEnvelope( KEA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		const row = v.lineAt( 0 );
		expect( [ row.id, row.key, row.struct ] ).toEqual( [
			'kea-7990',
			'kea-7990',
			true,
		] );
		expect( JSON.parse( row.raw ).what ).toBe( 'SELECT ridge' );
	} );

	test( 'keeps a row’s record out of its keys, so a dump never encodes it', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill( inflightEnvelope( KEA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( Object.keys( v.lineAt( 0 ) ) ).not.toContain( 'raw' );
		expect( Object.keys( v.lineAt( 0 ) ) ).toContain( 'isEven' );
		expect( JSON.parse( v.lineAt( 0 ).raw ).rid ).toBe( 'kea-7990' );
	} );

	test( 'serves fresh row objects each snapshot, so a list redraws', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill( inflightEnvelope( KEA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		const first = v.lineAt( 0 );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( v.lineAt( 0 ) ).not.toBe( first );
	} );

	test( 'reads its rate as the completions per second it measures', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill(
			completeEnvelope( { rid: 'weka-7992', url: '/c', duration_ms: 7 } )
		);
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( v.lps ).toBe( v.rps );
		expect( v.lps ).toBeCloseTo( 0.1 );
	} );

	test( 'while paused, keeps the rows it served and says it is paused', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill( inflightEnvelope( KEA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		v.fill( controlMsg( { action: 'pause', paused: true } ) );
		expect( v.view.paused ).toBe( true );
		v.fill( inflightEnvelope( KAKA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( v.linesCount ).toBe( 1 );

		v.fill( controlMsg( { action: 'pause', paused: false } ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		expect( v.view.paused ).toBe( false );
		expect( v.linesCount ).toBe( 2 );
	} );

	test( 'a clear empties the rows it serves', () => {
		const v = makeView( 'gyroscope:view' );
		v.fill( inflightEnvelope( KEA ) );
		v.fill( controlMsg( { action: 'snapshot' } ) );
		v.fill( controlMsg( { action: 'clear' } ) );
		expect( v.linesCount ).toBe( 0 );
	} );
} );

describe( 'gyroscope:view — nodeSchema', () => {
	test( 'is a Hidden, terminal (no output port) node', () => {
		const schema = makeView( 'gyroscope:view' ).constructor.nodeSchema();
		expect( schema.has_target ).toBe( false );
		expect( schema.category ).toBe( 'Hidden' );
		expect( typeof schema.description ).toBe( 'string' );
		expect( schema.description.length ).toBeGreaterThan( 0 );
		expect( schema.arguments ).toEqual( [] );
		expect( schema.commands ).toEqual( [] );
	} );
} );

// Importing the view registers it: the class table `make_node` and the palette
// resolve names against is what the dashboard's TSL reaches this class through.
describe( 'registration', () => {
	it( 'registers GyroscopeView for make_node', () => {
		expect( views ).toEqual( { GyroscopeView: GyroscopeViewNode } );
		expect( CommandInterpreterNode.includeNodes.GyroscopeView ).toBe(
			GyroscopeViewNode
		);
	} );
} );
