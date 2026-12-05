/**
 * Current-Request overlay tab — summarizes THIS page's request (the one the
 * overlay is riding), renders its flame graph + profile breakdown, and
 * deep-links to the full performance trace. Data comes from the `performance`
 * CI's `dump_request` command, addressed by the rid the page
 * localizes into `window.NewspackEventLoggerNodes.currentRequest`.
 */

import { Core, TO, FROM, ID, KEY, VALUE } from '@newspack-nodes/runtime';
import { installFakeCommandWire } from '@newspack-nodes/shared/test-utils/fakeCommandWire';
import { renderComponent, act } from '../../test-helpers/renderHook';
import { dumpedRequest } from '../../test-helpers/performanceWire';
import CurrentRequestTab from '../CurrentRequestTab';

// Mock the d3-heavy FlameGraph + RequestProfile to sentinels — test the wiring.
jest.mock( '../../overview/FlameGraph', () => ( {
	__esModule: true,
	default: ( { data, order } ) => (
		<div data-testid="flame" data-order={ ( order || [] ).join( ',' ) }>
			{ data && data.name }
		</div>
	),
} ) );
jest.mock( '../../overview/RequestProfile', () => ( {
	__esModule: true,
	profileOrder: jest.requireActual( '../../overview/RequestProfile' )
		.profileOrder,
	default: ( { profiles } ) => (
		<div data-testid="profiles">
			{ profiles && Object.keys( profiles ).join( ',' ) }
		</div>
	),
} ) );

// The tab's command rides the graph; this answers the wire, replying
// TO = FROM the way the server does, a record as `dump_request` sends it.
let seen;
function answerWith( payload, { error = false } = {} ) {
	const answer =
		null !== payload && 'object' === typeof payload
			? dumpedRequest( payload )
			: payload;
	seen = jest.fn( () => ( error ? new Error( String( payload ) ) : answer ) );
	return installFakeCommandWire( ( m ) => seen( m ) );
}

function setBlob( blob ) {
	window.NewspackEventLoggerNodes = { currentRequest: blob };
}

// @longform
// Every render is torn down: Core.reset() clears the node registry but stops
// no timers, so a tab left mounted keeps its reconcile loop running and can
// mint into the NEXT test's node — which is the same name every time.
const views = [];
const render = ( ...args ) => {
	const view = renderComponent( ...args );
	views.push( view );
	return view;
};

beforeEach( () => {
	Core.reset();
	window.NewspackNodesData = { restUrl: '/wp-json/', nonce: 'NONCE' };
} );

afterEach( () => {
	nowSpy?.mockRestore();
	nowSpy = null;
	while ( views.length ) {
		views.pop().unmount();
	}
	delete window.NewspackEventLoggerNodes;
	delete global.fetch;
} );

// Each tick a second on, so a 1s poll is owed it rather than throttled.
let nowSpy = null;

// One router heartbeat — the tick the tab's poll rides — plus the microtask
// turns the reply needs to cross the wire and land on the view node.
const tick = async () => {
	const next = Core.now() + 1;
	nowSpy ??= jest.spyOn( Core, 'now' );
	nowSpy.mockReturnValue( next );
	await act( async () => {
		Core.node( '_router' ).fireCb();
	} );
	await act( async () => {} );
};

// Poll until `assert` holds; the reply crosses a real async wire.
const waitFor = async ( assert ) => {
	for ( let i = 0; i < 50; i++ ) {
		try {
			assert();
			return;
		} catch ( e ) {
			await new Promise( ( r ) => setTimeout( r, 10 ) );
		}
	}
	assert();
};

test( 'renders the request summary cards + full-trace deep link when found', async () => {
	setBlob( {
		rid: 'abc123',
		perfUrl: 'admin.php?page=event-logger-overview',
	} );
	// `dump_request` returns the request envelope this fixture mirrors.
	answerWith( {
		rid: 'abc123',
		url: 'https://example.test/wp-admin/index.php',
		request_method: 'POST',
		request_url: 'https://example.test/wp-admin/index.php?weka=7713',
		duration_ms: 432,
		status_code: 200,
		error_status: '-',
		peak_mb: 64,
		timestamp: 1700000000,
		flame_data: {
			name: 'request',
			value: 432,
			children: [ { name: 'x' } ],
		},
		profiles: { db: 10, hooks: 20 },
		findings: [
			{
				kind: 'plugin_load',
				severity: 'medium',
				title: 'Loading 41 plugins took 302ms, 70% of the request',
				measured: 'profiles',
				proposal: { action: 'none' },
			},
		],
	} );

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	// Flush the lazy FlameGraph import (Suspense) after the fetch.
	await act( async () => {} );

	// The same record's answer, as the dashboard's request page shows it.
	expect( view.container.textContent ).toContain(
		'Loading 41 plugins took 302ms, 70% of the request'
	);
	const sent = seen.mock.calls[ 0 ][ 0 ];
	expect( sent[ TO ] ).toBe( 'performance' );
	expect( sent[ VALUE ].name ).toBe( 'dump_request' );
	expect( sent[ VALUE ].arguments ).toEqual( [ 'abc123' ] );
	// Addressed, not correlated: the reply routes back on FROM alone.
	expect( sent[ FROM ] ).toBe( 'current-request:in' );
	// The ask left through the tab's own Tap.
	expect( Core.node( 'current-request:shell' ).counter ).toBeGreaterThan( 0 );
	expect( Core.node( 'current-request:view' ) ).toBeTruthy();
	expect( Core.node( 'currentrequest:view' ) ).toBeNull();
	expect( sent[ ID ] ).toBe( '' );
	expect( sent[ KEY ] ).toBe( '' );
	const text = view.container.textContent;
	expect( text ).toContain( 'Request:' ); // the rid heading
	expect( text ).toContain( 'abc123' ); // the rid itself
	expect( text ).toContain( '432' ); // duration ms
	expect( text ).toContain( '200' ); // status code
	const urlRow = [ ...view.container.querySelectorAll( 'p' ) ].find(
		( p ) => 'URL:' === p.querySelector( 'strong' )?.textContent
	);
	expect( urlRow.textContent ).toBe(
		'URL: POST https://example.test/wp-admin/index.php?weka=7713'
	);
	expect( text ).toContain( 'Time' ); // the timestamp card label
	const link = view.container.querySelector( 'a[href*="request=abc123"]' );
	expect( link ).not.toBeNull();
	// Flame graph + profiles wired from the command's flame_data / profiles.
	expect(
		view.container.querySelector( '[data-testid="flame"]' )
	).not.toBeNull();
	expect(
		view.container.querySelector( '[data-testid="profiles"]' )
	).not.toBeNull();
	expect(
		view.container.querySelector( '.eln-current-request' ).className
	).toBe( 'eln-current-request' );
} );

test( 'hands the flame graph the breakdown order, so the two share CRT greens', async () => {
	setBlob( {
		rid: 'kea7071',
		perfUrl: 'admin.php?page=event-logger-overview',
	} );
	answerWith( {
		rid: 'kea7071',
		url: 'https://example.test/kea-7071',
		duration_ms: 71,
		status_code: 200,
		timestamp: 1700000071,
		flame_data: { name: 'request', value: 71, children: [ { name: 'x' } ] },
		profiles: {
			'kea-7072': { time: 4, count: 1 },
			'kea-7073': { time: 9, count: 1 },
		},
	} );

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	await act( async () => {} );

	expect(
		view.container
			.querySelector( '[data-testid="flame"]' )
			.getAttribute( 'data-order' )
	).toBe( 'kea-7073,kea-7072' );
} );

// The overlay host re-renders the tab on every drag and resize, and a found
// request must survive every one of them — it lives on the view node, which
// stays mounted for as long as the tab does.
test( 'keeps the found request across a re-render from the host', async () => {
	setBlob( {
		rid: 'sticky77',
		perfUrl: 'admin.php?page=event-logger-overview',
	} );
	answerWith( {
		rid: 'sticky77',
		url: '/wp-admin/edit.php',
		duration_ms: 987.65,
		status_code: 503,
		error_status: 'T',
		peak_mb: 128,
		timestamp: 1750000000,
	} );

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	await act( async () => {} );
	expect( view.container.textContent ).toContain( 'sticky77' );
	// The node that owns the answer is still there to answer with.
	expect( Core.node( 'current-request:view' ) ).not.toBeNull();

	// One re-render from the host — what a drag or a tab switch delivers.
	view.rerender( <CurrentRequestTab /> );

	const text = view.container.textContent;
	expect( text.toLowerCase() ).not.toContain( 'still processing' );
	expect( text ).toContain( 'sticky77' );
	expect( text ).toContain( '987.65' );
	expect( text ).toContain( '503' );
} );

// A reply can find the request without its flame, when `MAX_SCAN_S` cut the
// flame lookup. Settling on that first reply forfeits the trace until a reload.
test( 'renders the flame graph written after the record was found', async () => {
	setBlob( {
		rid: 'lateflame42',
		perfUrl: 'admin.php?page=event-logger-overview',
	} );
	const record = dumpedRequest( {
		rid: 'lateflame42',
		url: '/wp-admin/upload.php',
		duration_ms: 314.15,
		status_code: 207,
		error_status: '-',
		peak_mb: 96,
		timestamp: 1760000000,
	} );
	// Nothing has folded a flame yet; the builder does that a beat later.
	let flame = null;
	installFakeCommandWire( () =>
		flame ? { ...record, flame_data: flame } : record
	);

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	await act( async () => {} );
	expect( view.container.textContent ).toContain( 'lateflame42' );
	expect(
		view.container.querySelector( '[data-testid="flame"]' )
	).toBeNull();

	flame = {
		name: 'lateflame-root',
		value: 314.15,
		children: [ { name: 'wp_loaded' } ],
	};
	await tick();

	await waitFor( () =>
		expect(
			view.container.querySelector( '[data-testid="flame"]' )
		).not.toBeNull()
	);
	expect(
		view.container.querySelector( '[data-testid="flame"]' ).textContent
	).toBe( 'lateflame-root' );
	expect( view.container.textContent ).toContain( 'Request Trace' );
} );

// An unprofiled request has no flame coming, so waiting on one is waiting
// forever. The ask outlives the record by a few ticks, no more.
test( 'stops asking a few ticks past the record when a flame never arrives', async () => {
	setBlob( { rid: 'noflame13', perfUrl: 'admin.php?page=x' } );
	const wire = installFakeCommandWire( () =>
		dumpedRequest( {
			rid: 'noflame13',
			url: '/wp-admin/themes.php',
			duration_ms: 55.5,
			status_code: 418,
			error_status: '-',
			timestamp: 1760000001,
		} )
	);

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	await act( async () => {} );
	expect( view.container.textContent ).toContain( 'noflame13' );

	for ( let i = 0; i < 12; i++ ) {
		await tick();
	}
	const asks = wire.batches.length;
	await tick();
	await tick();

	// It kept asking past the record, and then it stopped.
	expect( asks ).toBeGreaterThan( 1 );
	expect( asks ).toBeLessThanOrEqual( 8 );
	expect( wire.batches.length ).toBe( asks );
} );

// A site running no `stats-builder` topology has no stats rows to find the
// request by, so an ask will never find it: the tab says why and stops.
test( 'stops asking and says why when the stats rows did not open', async () => {
	setBlob( { rid: 'nofacts21', perfUrl: 'admin.php?page=x' } );
	const wire = installFakeCommandWire(
		() => new Error( 'no request nofacts21: the stats rows did not open' )
	);

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	await waitFor( () =>
		expect( view.container.textContent ).toContain(
			'no request nofacts21: the stats rows did not open'
		)
	);
	const asks = wire.batches.length;
	for ( let i = 0; i < 4; i++ ) {
		await tick();
	}

	expect( wire.batches.length ).toBe( asks );
	expect( view.container.textContent.toLowerCase() ).not.toContain(
		'still processing'
	);
} );

// A cut lookup is not an unprofiled request: the tab says the lookup timed out.
test( 'says the flame lookup ran out of time when it was cut', async () => {
	setBlob( { rid: 'cutflame8', perfUrl: 'admin.php?page=x' } );
	answerWith( {
		rid: 'cutflame8',
		url: '/wp-admin/tools.php',
		duration_ms: 77.5,
		status_code: 200,
		error_status: '-',
		timestamp: 1760000002,
		flame_cut: true,
	} );

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	await act( async () => {} );

	expect( view.container.textContent ).toContain(
		'The flame lookup ran out of time, so the trace is not shown here; one may still have been recorded.'
	);
} );

// No Refresh button: the tab asks again every tick, so the only thing one
// could do is what is already happening.
test( 'shows a still-processing state when the request is not in the log yet', async () => {
	setBlob( { rid: 'pending9', perfUrl: 'admin.php?page=x' } );
	answerWith( 'Request not found: rid=pending9', {
		error: true,
	} );

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );

	expect( view.container.textContent.toLowerCase() ).toContain(
		'still processing'
	);
	expect( view.container.querySelector( 'button' ) ).toBeNull();
} );

// The worker writes the record moments after the page rendered, so an early ask
// answers with nothing at all. That is not a failure and must not blank the tab.
test( 'keeps waiting when the reply carries no record yet', async () => {
	setBlob( { rid: 'notyet7', perfUrl: 'admin.php?page=x' } );
	answerWith( null );

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );

	expect( view.container.textContent.toLowerCase() ).toContain(
		'still processing'
	);
	expect( view.container.textContent ).not.toContain( 'Request:' );
} );

test( 'renders an idle hint without a localized request id', async () => {
	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	expect( view.container.textContent.toLowerCase() ).toContain(
		'no request'
	);
} );

// error_status renders the Status card via errorStatus(); ts 0 → placeholder.
test.each( [
	[ 'F', 'Fatal error' ],
	[ 'T', 'Timed out (orphaned request)' ],
	// killed mid-flight: a worker stop, or a stolen lease
	[ 'A', 'Aborted (worker stopped mid-request)' ],
	// a nominal finish over a firehose hole: the trace is partial
	[ 'I', 'Incomplete (gap in the log)' ],
	[ 'weird', 'weird' ], // an unrecognized code passes through unchanged
] )(
	'labels error_status %s as "%s" in the status card',
	async ( errorStatus, label ) => {
		setBlob( { rid: 'err1', perfUrl: 'admin.php?page=x' } );
		answerWith( {
			rid: 'err1',
			url: '/x',
			duration_ms: 1,
			status_code: 500,
			error_status: errorStatus,
			timestamp: 0,
		} );
		let view;
		await act( async () => {
			view = render( <CurrentRequestTab /> );
		} );
		await act( async () => {} );
		expect( view.container.textContent ).toContain( label );
		// Scope the — check to the Time <p>: Status uses the same em-dash.
		const timeRow = Array.from(
			view.container.querySelectorAll( '.eln-current-request__info p' )
		).find( ( p ) =>
			p.querySelector( 'strong' )?.textContent.includes( 'Time' )
		);
		expect( timeRow ).toBeTruthy();
		expect( timeRow.textContent ).toContain( '—' );
	}
);

// A reply resolving after unmount must be swallowed by the mountedRef guard.
test( 'ignores a dump_request reply that arrives after the tab unmounts', async () => {
	setBlob( { rid: 'late1', perfUrl: 'admin.php?page=x' } );
	// Hold the wire open so the reply lands only after the unmount.
	const wire = answerWith( { rid: 'late1', url: '/x', duration_ms: 1 } );
	let resolveReply;
	global.fetch = jest.fn(
		( ...args ) =>
			new Promise( ( resolve ) => {
				resolveReply = () => resolve( wire( ...args ) );
			} )
	);
	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	// load() fired; the reply is in flight.
	await waitFor( () => expect( global.fetch ).toHaveBeenCalled() );
	// Tear the tab down while the dump_request call is still in flight.
	view.unmount();
	// Unmounting removed the node, so its request already rejected; the late
	// reply has nowhere to land. A setState here would fail the suite's
	// console gate with React's update-after-unmount warning.
	await act( async () => {
		resolveReply();
	} );
	expect( view.container.textContent ).toBe( '' );
	// And it never reached the tab: the found-state heading would show it.
	expect( view.container.textContent ).not.toContain( 'late1' );
} );

// A record of another shape is a defect, said once rather than asked forever.
test( 'stops asking and says so when dump_request answers another shape', async () => {
	setBlob( { rid: 'weka7937', perfUrl: 'admin.php?page=x' } );
	const wire = answerWith( { rid: 'weka7937', duration_ms: '7937ms' } );

	let view;
	await act( async () => {
		view = render( <CurrentRequestTab /> );
	} );
	await waitFor( () =>
		expect( view.container.textContent ).toContain(
			'dump_request answered a record this dashboard does not read.'
		)
	);
	const asks = wire.batches.length;
	for ( let i = 0; i < 4; i++ ) {
		await tick();
	}
	expect( wire.batches.length ).toBe( asks );
} );
