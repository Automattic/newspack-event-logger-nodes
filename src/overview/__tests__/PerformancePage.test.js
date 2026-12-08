/* global globalThis, PopStateEvent */
/**
 * Tests for PerformancePage — the composed page's frame: its header controls,
 * its facts, the layout it hands the page it stands on, and the URL and
 * request window over it.
 *
 * The data seam is the source: tests set `mockView`, one slice per source
 * (`{ overview, urls, urlDetail, urlChart, urlCategories, requestDetail }`),
 * and the mocked `useSource` answers each read from it, recording every read
 * in `mockReads`. The layout and the header are mocked at the module
 * boundary as stubs that record their props: `__layoutPage` is the page the
 * layout's blocks stand on, `__urlTableProps` the URL table's view of it,
 * `__windows` each window's layout by its name, `url-detail` or
 * `request-detail`, and `__overviewProps` the header's. A window's own
 * controls are page state, which a test reads and writes on the bar.
 */

// Per-source view model, by the source a read names.
let mockView = null;
// Every source read, oldest first: `{ name, params }`.
const mockReads = [];
// Every hold the page asked, oldest first.
const mockHolds = [];

/**
 * What one source shows the page, from `mockView`.
 *
 * @param {string} name The source.
 * @return {Object} `{ model, error, loading, stale }`.
 */
function mockSourceState( name ) {
	const slice = mockView
		? {
				'eln/urls': mockView.urls,
				'eln/overview': mockView.overview,
				'eln/url-detail': mockView.urlDetail,
				'eln/request-detail': mockView.requestDetail,
				'eln/chart': mockView.chart,
				'eln/categories': mockView.categories,
				'eln/url-chart': mockView.urlChart,
				'eln/url-categories': mockView.urlCategories,
		  }[ name ]
		: undefined;
	if ( ! slice ) {
		return { model: null, error: null, loading: true, stale: false };
	}
	// One state a slice, as a key's state stands until its host publishes.
	const known = mockStates.get( slice )?.[ name ];
	if ( known ) {
		return known;
	}
	const models = {
		'eln/urls': () => ( {
			data: {
				data: slice.data ?? [],
				totals: slice.totals ?? null,
				rows: slice.rows ?? 0,
				offset: slice.offset ?? 0,
				slowest: slice.slowest ?? [],
				filters: slice.filters ?? {},
			},
		} ),
		'eln/request-detail': () => slice.data ?? null,
		// `dump_url` sends every field; a fixture names the ones it is about.
		'eln/url-detail': () => ( {
			data: slice.data
				? {
						requests: [],
						requests_capped: false,
						aggregate_flame: null,
						flame_cut: false,
						aggregate_profiles: null,
						aggregate_owners: [],
						...slice.data,
				  }
				: null,
		} ),
	};
	const state = {
		model: (
			models[ name ] ?? ( () => ( { data: slice.data ?? null } ) )
		)(),
		error: slice.error ?? null,
		loading: !! slice.loading,
		stale: false,
	};
	mockStates.set( slice, { ...mockStates.get( slice ), [ name ]: state } );
	return state;
}

/** Each slice's states, by source, so a slice reads as one state. */
const mockStates = new WeakMap();

jest.mock( '@newspack-nodes/shared/sources', () => ( {
	...jest.requireActual( '@newspack-nodes/shared/sources' ),
	SourcesProvider: ( { children } ) => children,
	useSourcesPaused: ( held, groups ) => mockHolds.push( { held, groups } ),
	useSource: ( name, params ) => {
		mockReads.push( { name, params } );
		return mockSourceState( name );
	},
} ) );

/**
 * What the page asked the window and the table, as the graph once took it:
 * the table's server filter and chips, the window's subject and narrowing,
 * the chart the bar names for it, the request, and whether the page holds
 * its sources still.
 *
 * @param {(name: string) => ?Object} read The read of one source to take.
 * @return {Object} The question.
 */
const questionOf = ( read ) => {
	const detail = read( 'eln/url-detail' );
	const bar = new URLSearchParams( window.location.search );
	return {
		serverFilter: read( 'eln/urls' )?.server,
		chartChips: read( 'eln/urls' )?.chips,
		selectedSubject: globalThis.__layoutPage?.selectedSubject ?? null,
		detailFilters: { bucket: detail?.url_buckets ?? '' },
		detailChart: {
			breakdown: bar.get( 'url_breakdown' ) ?? 'status_class',
			thenBy: bar.get( 'url_then' ) ?? '',
			chips: detail?.url_chips ?? [],
		},
		selectedRequest: read( 'eln/request-detail' )?.request || null,
		held: mockHolds.at( -1 ) ?? null,
	};
};

/** The question the page asks now. */
const graphOpts = () => questionOf( lastRead );

/** The question the page's first render asked. */
const firstGraphOpts = () =>
	questionOf(
		( name ) =>
			mockReads.find( ( read ) => name === read.name )?.params ?? null
	);

/**
 * The params of the latest read of one source.
 *
 * @param {string} name The source.
 * @return {?Object} Its params, or null for none.
 */
const lastRead = ( name ) =>
	mockReads.filter( ( read ) => name === read.name ).at( -1 )?.params ?? null;

jest.mock( '@newspack-nodes/runtime', () => ( {
	...jest.requireActual( '@newspack-nodes/runtime' ),
	// Faithful enough to assert on: positionals then `--key=value`, as the
	// real one emits, so a test sees the tokens the server would.
	formatCommandArgs: ( args, options = {} ) => [
		...args,
		...Object.entries( options ).map( ( [ k, v ] ) => `--${ k }=${ v }` ),
	],
	// The Ask panel prints the MCP endpoint under this site's REST root.
	nodesData: () => ( { restUrl: '/wp-json/', nonce: 'NONCE' } ),
} ) );

// The frame records the page its blocks stand on, the table's view of it,
// and each window's layout, which stands as its name.
jest.mock(
	'@newspack-nodes/shared/composition/page/ComposedPageFrame',
	() => ( {
		__esModule: true,
		default: function MockFrame( props ) {
			const { page, standing, controls, children } = props;
			const React = require( 'react' );
			const shown = 'performance' !== page;
			if ( shown ) {
				globalThis.__windowRenders[ page ] =
					( globalThis.__windowRenders[ page ] ?? 0 ) + 1;
			}
			React.useEffect( () => {
				if ( ! shown ) {
					return undefined;
				}
				( globalThis.__windows ??= {} )[ page ] = props;
				return () => {
					if ( globalThis.__windows[ page ] === props ) {
						delete globalThis.__windows[ page ];
					}
				};
			}, [ shown, page, props ] );
			if ( shown ) {
				return React.createElement(
					'div',
					{ 'data-testid': `window-${ page }` },
					page
				);
			}
			globalThis.__layoutPage = standing;
			globalThis.__urlTableProps = {
				onSelect: standing.openSubject,
				selectedSubject: standing.selectedSubject,
				busy: standing.busySubject,
			};
			return React.createElement(
				'div',
				{ 'data-testid': 'url-table' },
				controls,
				children,
				'Layout'
			);
		},
	} )
);

// The header records the search props the page hands it.
jest.mock( '../components/PerformanceHeader', () => ( {
	__esModule: true,
	// The findings record their props beside the header's, as one header.
	SearchFindings: ( props ) => {
		Object.assign( globalThis.__overviewProps, {
			searchResults: props.results,
			searchResultsTruncated: props.truncated,
			searchUnparseableLines: props.unparseableLines,
			onSelectResult: props.onSelect,
		} );
		return null;
	},
	default: ( props ) => {
		const React = require( 'react' );
		globalThis.__overviewProps = { ...props };
		return React.createElement(
			'div',
			{ 'data-testid': 'overview' },
			'PerformanceHeader'
		);
	},
} ) );

// @longform Every on-demand command this page drives is a one-shot, and this
// suite has no graph for them. The double records each by scope and hands the
// test `answerCommand`, which fires that command's own `onDone` — the same
// callback the real reply would land in, so the paths under test are the real
// ones and only the wire is stood in for. It keeps the asks standing as the
// Fetcher does: `run()` asks, a read's superseding the last, `abandon()`
// withdraws them all, and an answer to nothing asked stops at the gate.
const mockCommands = {};
jest.mock( '@newspack-nodes/shared/hooks/useCommandOnce', () => ( {
	__esModule: true,
	useCommandOnce: ( opts ) => {
		const key =
			opts.scope ||
			`${ opts.ci ? `${ opts.ci }:` : '' }${ opts.command }`;
		// `run` must be STABLE across renders, as the real useCallback one is:
		// an unstable identity re-runs every effect that lists it as a dep.
		const entry = ( mockCommands[ key ] ??= {
			sent: [],
			asked: [],
			api: {
				run: ( args ) => {
					const command = mockCommands[ key ];
					command.sent.push( args );
					command.asked = command.opts.retry
						? [ args ]
						: [ ...command.asked, args ];
				},
				abandon: () => {
					mockCommands[ key ].asked = [];
				},
				result: null,
				error: null,
				errorData: null,
				answeredArgs: null,
				get pending() {
					return 0 < mockCommands[ key ].asked.length;
				},
			},
		} );
		entry.opts = opts;
		return entry.api;
	},
} ) );

/**
 * Deliver a reply to the command registered under `key`. One naming its `args`
 * is judged as the gate judges it: dropped unless an ask standing asked
 * exactly those, which it then settles. Its `subject` is what the real hook
 * reads off the reply's address: the command's `subjectOf` of those args, by
 * default the first token, unless the answer names its own.
 *
 * @param {string} key    Scope, or `<ci>:<command>`.
 * @param {Object} answer `{ result, error, args, subject }`, as `onDone`
 *                        receives it.
 */
function answerCommand( key, answer ) {
	const entry = mockCommands[ key ];
	if ( ! entry ) {
		throw new Error( `no command registered for ${ key }` );
	}
	if ( answer.args ) {
		const echoed = JSON.stringify( answer.args );
		const at = entry.asked.findIndex(
			( asked ) => JSON.stringify( asked ) === echoed
		);
		if ( 0 > at ) {
			return;
		}
		entry.asked.splice( at, 1 );
	}
	const subjectOf = entry.opts.subjectOf ?? ( ( args ) => args[ 0 ] ?? null );
	act( () =>
		entry.opts.onDone?.( {
			result: null,
			error: null,
			errorData: null,
			args: [],
			subject: answer.args ? subjectOf( answer.args ) : null,
			...answer,
		} )
	);
}

/**
 * What a command was asked, most recent last.
 *
 * @param {string} key Scope, or `<ci>:<command>`.
 * @return {Array[]} The argument arrays it was run with.
 */
const sentTo = ( key ) => mockCommands[ key ]?.sent ?? [];

// The scopes this page registers, spelled once.
const SEARCH = 'request-search';
const LOOKUP = 'url-lookup';
const DEEP_REQUEST = 'request-deeplink';
const DEEP_URL = 'url-deeplink';
const GREP = 'grep-requests';
const RULES_DUMP = 'rules:dump';
const RULES_UPSERT = 'rules:upsert';
const RULES_DELETE = 'rules:delete';

// `mock` prefix permits cross-scope reference in jest.mock factories.
const mockNavState = {
	selectedSubject: null,
	selectedRequest: null,
	// Faithful: the real hook HOLDS the selection, and the dashboard reads it
	// back to decide whether a reply still belongs to what is open.
	selectSubject: jest.fn( ( url ) => {
		mockNavState.selectedSubject = url;
	} ),
	selectRequest: jest.fn( ( rid ) => {
		mockNavState.selectedRequest = rid;
	} ),
	initialSearchQuery: '',
	setInitialSearchQuery: jest.fn(),
	deepLink: { requestId: null, subject: null },
	clearDeepLink: jest.fn(),
};
// On, the dashboard runs the real hook, which pushes the entries it navigates.
let mockRealNavigation = false;
jest.mock( '../hooks/useUrlNavigation', () => ( {
	__esModule: true,
	default: ( urls ) =>
		mockRealNavigation
			? jest.requireActual( '../hooks/useUrlNavigation' ).default( urls )
			: mockNavState,
} ) );

jest.mock( '@newspack-nodes/shared/hooks/usePageVisibility', () => ( {
	__esModule: true,
	default: () => true,
} ) );

// Stub RuleEditModal: capture props to assert prefill + drive onSave. Its
// handle's close records that the close came through it, then cancels.
jest.mock( '../../rules/RuleEditModal', () => ( {
	__esModule: true,
	default: function RuleEditStub( props ) {
		const React = require( 'react' );
		globalThis.__ruleEditProps = props;
		React.useImperativeHandle( props.handleRef, () => ( {
			close: () => {
				globalThis.__ruleEditClosedThroughHandle = true;
				props.onCancel();
			},
			closeWith: ( run ) => run(),
		} ) );
		return React.createElement(
			'div',
			{ 'data-testid': 'rule-edit-modal' },
			'RuleEditModal pattern=',
			props.rule?.pattern
		);
	},
} ) );

// The window renders inline, so `container` holds it; every other dialog is
// the real shared one. Its props land on `__windowProps`.
jest.mock( '@newspack-nodes/shared/components/Modal', () => {
	const React = require( 'react' );
	const actual = jest.requireActual(
		'@newspack-nodes/shared/components/Modal'
	);
	const Modal = ( props ) => {
		if ( 'event-logger-performance-modal' !== props.className ) {
			return React.createElement( actual.default, props );
		}
		globalThis.__windowProps = props;
		return React.createElement(
			'div',
			{ 'data-testid': 'modal', className: props.className },
			React.createElement(
				actual.ModalTitleId.Provider,
				{ value: 'window-title' },
				props.children
			)
		);
	};
	return { ...actual, __esModule: true, default: Modal };
} );

jest.mock( '@wordpress/components', () => ( {
	__esModule: true,
	Spinner: () => {
		const React = require( 'react' );
		return React.createElement( 'div', { 'data-testid': 'spinner' } );
	},
	Button: ( { children, onClick, disabled, className } ) => {
		const React = require( 'react' );
		return React.createElement(
			'button',
			{ onClick, disabled, className },
			children
		);
	},
} ) );

import * as React from 'react';
import { setQueryParams } from '@newspack-nodes/shared/utils/queryParams';
import { localizeComposedPage } from '../../test-helpers/localizeComposedPage';
import PerformancePage from '../PerformancePage';
import { BLANK_RULE } from '../../rules/constants';
import { renderComponent, act } from '../../test-helpers/renderHook';
import { slotsEndingAt } from '../../test-helpers/chartWire';
import { dumpedUrl } from '../../test-helpers/performanceWire';

/**
 * Flush React's async passive effects inside `act` so state updates settle
 * before assertions.
 *
 * @param {number} ms How many milliseconds to advance via setTimeout.
 */
async function flushEffects( ms = 60 ) {
	await act( async () => {
		await new Promise( ( r ) => setTimeout( r, ms ) );
	} );
}

/**
 * An `overview` answer naming `servers`, busiest first.
 *
 * @param {string[]} servers The servers with non-worker traffic.
 * @param {Object}   [more]  Fields to set, as `leaderboard`.
 * @return {Object} The answer.
 */
const overviewOf = ( servers, more = {} ) => ( {
	totals: { requests: 100 },
	slots: slotsEndingAt( '2026-09-29-14-35', 24 ),
	servers,
	leaderboard: { count: 0, total_time: null, avg_ms: null, categories: [] },
	owners: [],
	available: true,
	...more,
} );

// A fully-populated, "loaded" view model (lastRefresh stamped).
function loadedView( overrides = {} ) {
	return {
		overview: {
			data: overviewOf( [] ),
			loading: false,
			error: null,
		},
		urls: { data: [], total: 0, loading: false, error: null },
		urlDetail: { data: null, loading: false, error: null },
		requestDetail: { data: null, loading: false, error: null },
		lastRefresh: 123,
		...overrides,
	};
}

/**
 * A loaded view whose overview answer names `servers`.
 *
 * @param {string[]} servers The servers, busiest first.
 * @return {Object} The view model.
 */
const serverView = ( servers ) =>
	loadedView( {
		overview: { data: overviewOf( servers ), loading: false, error: null },
	} );

// A hub's two servers, busiest first, and a site reporting one.
const hub = [ 'edge-02', 'edge-01' ];

const dashboard = () =>
	React.createElement( PerformancePage, { onError: jest.fn() } );
// Every dashboard a test mounts, so a failing one cannot outlive its test.
const mounted = [];
const mountDash = () => {
	const mount = renderComponent( dashboard() );
	mounted.push( mount );
	return mount;
};

/**
 * Close the URL modal by its X, then render the selection it cleared, as the
 * real navigation hook's own state change does.
 *
 * @param {Function} rerender The mount's rerender.
 */
const closeModal = async ( rerender ) => {
	act( () => globalThis.__windowProps.onClose() );
	await act( async () => rerender( dashboard() ) );
};

/**
 * The URL window's layout as the frame took it; undefined while it is shut.
 *
 * @return {?Object} The frame's props.
 */
const urlWindow = () => globalThis.__windows?.[ 'url-detail' ];

/**
 * Set the URL window's own controls on the bar, as its blocks write them.
 *
 * @param {Object<string,*>} params Each `url_` param to its value.
 */
const setWindowBar = ( params ) => act( () => setQueryParams( params ) );

describe( 'PerformancePage', () => {
	beforeEach( () => {
		globalThis.__windowRenders = {};
		mockView = null;
		localizeComposedPage( 'performance' );
		window.localStorage.clear();
		// The page writes its filters into the bar; a test never inherits them.
		window.history.replaceState(
			null,
			'',
			'/wp-admin/admin.php?page=perf'
		);
	} );

	afterEach( () => {
		mounted.splice( 0 ).forEach( ( mount ) => mount.unmount() );
		mockReads.length = 0;
		mockHolds.length = 0;
		Object.keys( mockCommands ).forEach(
			( k ) => delete mockCommands[ k ]
		);
		globalThis.__ruleEditProps = null;
		globalThis.__ruleEditClosedThroughHandle = false;
		mockNavState.deepLink = { requestId: null, subject: null };
		mockNavState.selectedSubject = null;
		mockNavState.selectedRequest = null;
		mockNavState.initialSearchQuery = '';
		mockNavState.selectSubject.mockClear();
		mockNavState.selectRequest.mockClear();
		mockRealNavigation = false;
		jest.clearAllMocks();
	} );

	it( 'sends each one-shot under the group of the family it belongs to', () => {
		mockView = null;
		const { unmount } = mountDash();
		const groupOf = Object.fromEntries(
			Object.entries( mockCommands ).map( ( [ key, c ] ) => [
				key,
				c.opts.group,
			] )
		);
		expect( groupOf ).toMatchObject( {
			'url-lookup': 'url',
			'url-deeplink': 'url',
			'request-deeplink': 'request',
			'request-search': 'request',
			'grep-requests': 'performance',
			ask: 'performance',
			'rules:dump': 'rules',
			'rules:upsert': 'rules',
			'rules:delete': 'rules',
		} );
		unmount();
	} );

	// @longform A write still queued when the dashboard unmounts must land; a
	// read, retried or not, answers nobody then. `ask` and `grep_requests`
	// decline retries and are reads all the same.
	it( 'declares only its rule writes sent on removal', () => {
		mockView = null;
		const { unmount } = mountDash();
		const declared = Object.entries( mockCommands )
			.filter( ( [ , c ] ) => true === c.opts.sendsOnRemoval )
			.map( ( [ key ] ) => key )
			.sort();
		expect( declared ).toEqual( [ 'rules:delete', 'rules:upsert' ] );
		unmount();
	} );

	it( 'hands UrlTable no ranking flag and no server clock', async () => {
		mockView = loadedView( {
			urls: {
				data: [],
				total: 0,
				loading: false,
				error: null,
				ranked: true,
				as_of: 1758500000,
			},
		} );
		const { unmount } = mountDash();
		await flushEffects();
		expect( globalThis.__urlTableProps ).not.toHaveProperty( 'ranked' );
		expect( globalThis.__urlTableProps ).not.toHaveProperty( 'now' );
		unmount();
	} );

	it( 'opens the URL window on its chart defaults, and resets its chart on close', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'beef7743',
			url: '/huia',
		};
		mockView = loadedView( {
			urlDetail: {
				data: { stats: {}, requests: [] },
				loading: false,
				error: null,
			},
		} );
		const { rerender, unmount } = mountDash();
		await flushEffects();

		expect( urlWindow() ).toBeDefined();
		expect( graphOpts().detailChart ).toEqual( {
			breakdown: 'status_class',
			thenBy: '',
			chips: [],
		} );

		setWindowBar( { url_breakdown: 'ja4' } );
		await flushEffects();
		expect( graphOpts().detailChart.breakdown ).toBe( 'ja4' );

		await closeModal( rerender );
		expect(
			new URLSearchParams( window.location.search ).get( 'url_breakdown' )
		).toBeNull();
		unmount();
	} );

	it( 'reads refresh interval from localStorage on mount', () => {
		window.localStorage.setItem( 'event-logger-refresh-interval', '5000' );
		mockView = loadedView();
		const { unmount } = mountDash();
		// localStorage value is preserved (not overwritten).
		expect(
			window.localStorage.getItem( 'event-logger-refresh-interval' )
		).toBe( '5000' );
		window.localStorage.removeItem( 'event-logger-refresh-interval' );
		unmount();
	} );

	it( 'falls back to default when localStorage is empty', () => {
		window.localStorage.removeItem( 'event-logger-refresh-interval' );
		mockView = loadedView();
		const { unmount } = mountDash();
		const stored = window.localStorage.getItem(
			'event-logger-refresh-interval'
		);
		expect( stored === null || stored === '15000' ).toBe( true );
		unmount();
	} );

	it( 'ignores invalid localStorage value', () => {
		window.localStorage.setItem(
			'event-logger-refresh-interval',
			'not-a-valid-interval'
		);
		mockView = loadedView();
		const { unmount } = mountDash();
		window.localStorage.removeItem( 'event-logger-refresh-interval' );
		unmount();
		// No throw == success; invalid value was filtered.
		expect( true ).toBe( true );
	} );

	it( 'unmounts cleanly without throwing', () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		expect( () => unmount() ).not.toThrow();
	} );

	describe( 'the address bar', () => {
		const param = ( name ) =>
			new URLSearchParams( window.location.search ).get( name );
		const linkTo = ( query ) =>
			window.history.replaceState(
				null,
				'',
				`/wp-admin/admin.php?page=perf&${ query }`
			);
		let pushSpy;

		beforeEach( () => {
			pushSpy = jest.spyOn( window.history, 'pushState' );
		} );

		afterEach( () => {
			pushSpy.mockRestore();
		} );

		it( 'scopes the first fetch to a linked server', async () => {
			linkTo( 'server=edge-02' );
			mockView = loadedView( {
				overview: { data: null, loading: true, error: null },
			} );
			const { rerender, unmount } = mountDash();
			await flushEffects();
			expect( firstGraphOpts().serverFilter ).toBe( 'edge-02' );

			mockView = serverView( hub );
			rerender( dashboard() );
			await flushEffects();

			expect( lastRead( 'eln/urls' ).server ).toBe( 'edge-02' );
			expect( graphOpts().serverFilter ).toBe( 'edge-02' );
			unmount();
		} );

		it( 'reads a server linked in other capitals as the one the list names', async () => {
			linkTo( 'server=Edge-02' );
			mockView = loadedView( {
				overview: { data: null, loading: true, error: null },
			} );
			const { rerender, unmount } = mountDash();
			await flushEffects();
			expect( firstGraphOpts().serverFilter ).toBe( 'edge-02' );

			mockView = serverView( hub );
			rerender( dashboard() );
			await flushEffects();

			expect( lastRead( 'eln/urls' ).server ).toBe( 'edge-02' );
			expect( graphOpts().serverFilter ).toBe( 'edge-02' );
			unmount();
		} );

		it( 'resets a linked server the list does not name, and drops it', async () => {
			linkTo( 'server=edge-09&url=a1' );
			mockView = loadedView( {
				overview: { data: null, loading: true, error: null },
			} );
			const { rerender, unmount } = mountDash();
			await flushEffects();
			// Trusted until the list can judge it; the server scopes it empty.
			expect( firstGraphOpts().serverFilter ).toBe( 'edge-09' );
			expect( param( 'server' ) ).toBe( 'edge-09' );

			mockView = serverView( hub );
			rerender( dashboard() );
			await flushEffects();

			expect( lastRead( 'eln/urls' ).server ).toBe( '' );
			expect( graphOpts().serverFilter ).toBe( '' );
			expect( window.location.search ).toBe( '?page=perf&url=a1' );
			unmount();
		} );

		it( 'keeps a chosen server through a window with no traffic', async () => {
			mockView = serverView( hub );
			const { rerender, unmount } = mountDash();
			await flushEffects();
			act( () => setQueryParams( { server: 'edge-01' || null } ) );

			mockView = serverView( [] );
			rerender( dashboard() );
			await flushEffects();

			expect( lastRead( 'eln/urls' ).server ).toBe( 'edge-01' );
			expect( graphOpts().serverFilter ).toBe( 'edge-01' );
			expect( param( 'server' ) ).toBe( 'edge-01' );
			unmount();
		} );

		it( 'puts the live server back over an entry Back restored', async () => {
			mockView = serverView( hub );
			const { unmount } = mountDash();
			await flushEffects();
			act( () => setQueryParams( { server: 'edge-02' || null } ) );

			// The restored entry was pushed under another server.
			linkTo( 'server=edge-01&url=a1' );
			act( () => {
				window.dispatchEvent( new PopStateEvent( 'popstate' ) );
			} );

			expect( graphOpts().serverFilter ).toBe( 'edge-02' );
			expect( param( 'server' ) ).toBe( 'edge-02' );
			expect( param( 'url' ) ).toBe( 'a1' );
			unmount();
		} );

		describe( 'the chart chips', () => {
			const UA = 'ua=Mozilla/5.0 (X11, Linux)';
			const chips = () =>
				new URLSearchParams( window.location.search ).getAll( 'chip' );

			it( 'opens on the chips a link names as the editor spells them, dropping one it refuses and a Server chip', async () => {
				linkTo(
					[
						'chip=status_class%3D5xx',
						'chip=referrer%3Dt.co',
						'chip=server%3Dkea.example',
						`chip=${ encodeURIComponent( UA ) }`,
						'chip=status_class%3Dunknown',
						'chip=country%3D',
						'url=a1',
					].join( '&' )
				);
				mockView = serverView( hub );
				const { unmount } = mountDash();
				await flushEffects();

				const spelled = [
					'status_class=5',
					UA,
					'status_class=Unknown',
				];
				expect( firstGraphOpts().chartChips ).toEqual( spelled );
				expect( lastRead( 'eln/urls' ).chips ).toEqual( spelled );
				expect( chips() ).toEqual( spelled );
				expect( param( 'url' ) ).toBe( 'a1' );
				unmount();
			} );

			it( 'opens on a linked chip whose field is capitalised, and on a repeated chip once', async () => {
				linkTo(
					[
						'chip=Country%3DSG',
						'chip=country%3DUS',
						'chip=COUNTRY%3DUS',
						'url=a1',
					].join( '&' )
				);
				mockView = serverView( hub );
				const { unmount } = mountDash();
				await flushEffects();

				expect( firstGraphOpts().chartChips ).toEqual( [
					'country=SG',
					'country=US',
				] );
				unmount();
			} );

			it( 'puts the live chips back over an entry Back restored', async () => {
				mockView = serverView( hub );
				const { unmount } = mountDash();
				await flushEffects();
				act( () => setQueryParams( { chip: [ UA ] } ) );

				linkTo( 'chip=method%3DPURGE&url=a1' );
				act( () => {
					window.dispatchEvent( new PopStateEvent( 'popstate' ) );
				} );

				expect( graphOpts().chartChips ).toEqual( [ UA ] );
				expect( chips() ).toEqual( [ UA ] );
				expect( param( 'url' ) ).toBe( 'a1' );
				unmount();
			} );

			it( 'leaves the URL modal chips off the bar', async () => {
				mockNavState.selectedSubject = {
					field: 'url',
					hash: 'beef7743',
					url: '/huia',
				};
				mockView = loadedView( {
					urlDetail: {
						data: { stats: {}, requests: [] },
						loading: false,
						error: null,
					},
				} );
				const { unmount } = mountDash();
				await flushEffects();

				setWindowBar( { url_chip: [ 'method=PURGE' ] } );
				await flushEffects();

				expect( graphOpts().detailChart.chips ).toEqual( [
					'method=PURGE',
				] );
				expect( chips() ).toEqual( [] );
				unmount();
			} );
		} );

		it( 'writes a server pick, and All Servers drops it', async () => {
			linkTo( 'url=a1' );
			mockView = serverView( hub );
			const { unmount } = mountDash();
			await flushEffects();

			act( () => setQueryParams( { server: 'edge-01' || null } ) );
			expect( param( 'server' ) ).toBe( 'edge-01' );
			// The table returns to page 1 on it, as on its own filters.
			expect( lastRead( 'eln/urls' ).server ).toBe( 'edge-01' );

			act( () => setQueryParams( { server: '' || null } ) );
			expect( window.location.search ).toBe( '?page=perf&url=a1' );
			expect( pushSpy ).not.toHaveBeenCalled();
			unmount();
		} );

		it( 'pushes the request a search found, and forgets the search', async () => {
			linkTo( 'search=r1&metric=avg' );
			mockView = serverView( hub );
			const { unmount } = mountDash();
			await flushEffects();

			await act( async () => {
				await globalThis.__overviewProps.onSearch( 'r1' );
			} );
			answerCommand( SEARCH, {
				result: { rid: 'r1', url_hash: 'a1' },
				args: [ 'r1' ],
			} );

			expect( pushSpy ).toHaveBeenCalledTimes( 1 );
			expect( window.location.search ).toBe(
				'?page=perf&metric=avg&url=a1&request=r1'
			);
			unmount();
		} );

		it( 'drops the server when a found request leaves the filter', async () => {
			mockView = serverView( hub );
			const { unmount } = mountDash();
			await flushEffects();
			act( () => setQueryParams( { server: 'edge-01' || null } ) );

			await act( async () => {
				await globalThis.__overviewProps.onSearch( 'r1' );
			} );
			answerCommand( SEARCH, {
				result: { rid: 'r1', url_hash: 'a1' },
				args: [ 'r1' ],
			} );
			await flushEffects();

			expect( lastRead( 'eln/urls' ).server ).toBe( '' );
			expect( param( 'server' ) ).toBeNull();
			unmount();
		} );

		describe( 'the URL window', () => {
			const ROW = { hash: 'beef7743', url: '/huia' };
			// Default order is r3, r2, r1; ascending duration is r2, r3, r1.
			const REQUESTS = [
				{ rid: 'r1', timestamp: 1, duration_ms: 300 },
				{ rid: 'r2', timestamp: 2, duration_ms: 100 },
				{ rid: 'r3', timestamp: 3, duration_ms: 200 },
			];
			const LINKED = [
				'url_bucket=2026-09-29-14-30',
				'url_metric=memory',
				'url_breakdown=ja4',
				'url_then=country',
				'url_chip=status_class%3D5xx',
				'url_chip=method%3DPURGE',
				'url_sort=duration_ms',
				'url_order=asc',
			].join( '&' );
			// The window's params as the bar holds them, spelled as written.
			const RESTORED = {
				url_bucket: [ '2026-09-29-14-30' ],
				url_metric: [ 'memory' ],
				url_breakdown: [ 'ja4' ],
				url_then: [ 'country' ],
				url_chip: [ 'status_class=5', 'method=PURGE' ],
				url_sort: [ 'duration_ms' ],
				url_order: [ 'asc' ],
			};
			// Every `url_*` param on the bar, each name to its values in order.
			const windowParams = () => {
				const query = new URLSearchParams( window.location.search );
				return Object.fromEntries(
					[ ...new Set( query.keys() ) ]
						.filter( ( name ) => name.startsWith( 'url_' ) )
						.map( ( name ) => [ name, query.getAll( name ) ] )
				);
			};
			const detailView = ( urls ) =>
				loadedView( {
					urls,
					urlDetail: {
						data: { stats: {}, requests: REQUESTS },
						loading: false,
						error: null,
					},
				} );
			const urlsOf = ( data, filters = null ) => ( {
				data,
				filters,
				loading: false,
				error: null,
			} );

			/**
			 * What the open window asks and draws, read off the graph and
			 * the bar its blocks read.
			 *
			 * @param {Object} opts The graph options to read.
			 * @return {Object} Its filters, chart, metric and sort.
			 */
			const windowState = ( opts ) => ( {
				filters: opts.detailFilters,
				chart: opts.detailChart,
				metric: param( 'url_metric' ) ?? 'volume',
				sort: {
					field: param( 'url_sort' ) ?? 'timestamp',
					dir: param( 'url_order' ) ?? 'desc',
				},
			} );
			/**
			 * The subject the open window's body names to the picker.
			 *
			 * @return {?string} Its descriptor; null while it is shut.
			 */
			const windowAsk = () =>
				urlWindow()
					? document
							.querySelector(
								'[data-testid="window-url-detail"]'
							)
							.parentElement.getAttribute( 'data-ask' )
					: null;
			const LINKED_STATE = {
				filters: { bucket: '2026-09-29-14-30' },
				chart: {
					breakdown: 'ja4',
					thenBy: 'country',
					chips: [ 'status_class=5', 'method=PURGE' ],
				},
				metric: 'memory',
				sort: { field: 'duration_ms', dir: 'asc' },
			};

			it( 'reopens a linked URL on its own chips, Time, chart and sort', async () => {
				mockRealNavigation = true;
				linkTo( `url=beef7743&${ LINKED }` );
				mockView = detailView( urlsOf( [ ROW ] ) );
				const { unmount } = mountDash();
				await flushEffects();

				expect( windowAsk() ).toBe( 'url:beef7743' );
				expect( windowState( graphOpts() ) ).toEqual( LINKED_STATE );
				// The first ask already carries the link: no default fetch.
				expect( firstGraphOpts().detailFilters ).toEqual(
					LINKED_STATE.filters
				);
				expect( firstGraphOpts().detailChart ).toEqual(
					LINKED_STATE.chart
				);
				expect( windowParams() ).toEqual( RESTORED );
				expect( param( 'url' ) ).toBe( 'beef7743' );
				expect( pushSpy ).not.toHaveBeenCalled();
				unmount();
			} );

			it( 'keeps the window on the bar while the server resolves the link', async () => {
				mockRealNavigation = true;
				linkTo( `url=beef7743&${ LINKED }` );
				mockView = detailView( urlsOf( [] ) );
				const { unmount } = mountDash();
				await flushEffects();

				expect( sentTo( DEEP_URL ) ).toEqual( [
					[ '--url=beef7743' ],
				] );
				expect( urlWindow() ).toBeUndefined();
				expect( windowParams() ).toEqual( RESTORED );

				answerCommand( DEEP_URL, {
					result: dumpedUrl( { url: '/huia' } ),
					args: [ '--url=beef7743' ],
				} );
				await flushEffects();

				expect( windowAsk() ).toBe( 'url:beef7743' );
				expect( windowState( graphOpts() ) ).toEqual( LINKED_STATE );
				expect( windowParams() ).toEqual( RESTORED );
				unmount();
			} );

			it( 'writes each control while a URL is open, and closing drops them all', async () => {
				mockRealNavigation = true;
				linkTo( 'url=beef7743' );
				mockView = detailView( urlsOf( [ ROW ] ) );
				const { unmount } = mountDash();
				await flushEffects();
				expect( windowParams() ).toEqual( {} );

				setWindowBar( { url_bucket: '2026-09-29-14-30' } );
				setWindowBar( { url_breakdown: 'ja4' } );
				setWindowBar( { url_then: 'country' } );
				setWindowBar( { url_chip: [ 'method=PURGE', 'country=SG' ] } );
				setWindowBar( { url_metric: 'avg' } );
				setWindowBar( { url_sort: 'duration_ms' } );
				expect( windowParams() ).toEqual( {
					url_bucket: [ '2026-09-29-14-30' ],
					url_breakdown: [ 'ja4' ],
					url_then: [ 'country' ],
					url_chip: [ 'method=PURGE', 'country=SG' ],
					url_metric: [ 'avg' ],
					url_sort: [ 'duration_ms' ],
				} );
				expect( graphOpts().detailFilters ).toEqual( {
					bucket: '2026-09-29-14-30',
				} );
				expect( graphOpts().detailChart ).toEqual( {
					breakdown: 'ja4',
					thenBy: 'country',
					chips: [ 'method=PURGE', 'country=SG' ],
				} );
				setWindowBar( { url_order: 'asc' } );
				expect( param( 'url_order' ) ).toBe( 'asc' );
				setWindowBar( { url_metric: null } );
				expect( param( 'url_metric' ) ).toBeNull();

				act( () => globalThis.__windowProps.onClose() );
				await flushEffects();
				expect( window.location.search ).toBe( '?page=perf' );

				// The sort outlives the window; its chart and Time do not.
				await act( async () => {
					globalThis.__urlTableProps.onSelect( ROW );
				} );
				await flushEffects();
				expect( windowState( graphOpts() ).sort ).toEqual( {
					field: 'duration_ms',
					dir: 'asc',
				} );
				expect( param( 'url_metric' ) ).toBeNull();
				expect( graphOpts().detailChart.breakdown ).toBe(
					'status_class'
				);
				expect( windowParams() ).toEqual( {
					url_sort: [ 'duration_ms' ],
					url_order: [ 'asc' ],
				} );
				unmount();
			} );

			it( 'opens a linked value that the controls do not offer on its default, and drops it', async () => {
				mockNavState.selectedSubject = ROW;
				linkTo(
					[
						'url=beef7743',
						'url_metric=p99',
						'url_breakdown=server',
						'url_then=referrer',
						'url_sort=rid',
						'url_order=sideways',
						'url_chip=server%3Dkea.example',
						'url_chip=url%3Dfeed1234',
						'url_chip=method%3DPURGE',
					].join( '&' )
				);
				mockView = detailView( urlsOf( [] ) );
				const { unmount } = mountDash();
				await flushEffects();

				expect( windowState( graphOpts() ) ).toEqual( {
					filters: { bucket: '' },
					chart: {
						breakdown: 'status_class',
						thenBy: '',
						chips: [ 'method=PURGE' ],
					},
					metric: 'volume',
					sort: { field: 'timestamp', dir: 'desc' },
				} );
				expect( window.location.search ).toBe(
					'?page=perf&url=beef7743&url_chip=method%3DPURGE'
				);
				unmount();
			} );

			/**
			 * Narrow the open window by every control, as an operator would.
			 */
			const narrowWindow = () => {
				setWindowBar( { url_bucket: '2026-09-29-14-30' } );
				setWindowBar( { url_breakdown: 'ja4' } );
				setWindowBar( { url_then: 'country' } );
				setWindowBar( { url_chip: [ 'status_class=5' ] } );
				setWindowBar( { url_metric: 'memory' } );
				setWindowBar( { url_sort: 'duration_ms' } );
			};
			const DEFAULT_WINDOW = {
				filters: { bucket: '' },
				chart: { breakdown: 'status_class', thenBy: '', chips: [] },
				metric: 'volume',
			};
			const openWindow = ( opts ) => ( {
				filters: opts.detailFilters,
				chart: opts.detailChart,
				metric: param( 'url_metric' ) ?? 'volume',
			} );

			it( 'forgets a window closed other than by its X, but keeps its sort', async () => {
				mockNavState.selectedSubject = ROW;
				mockView = detailView( urlsOf( [] ) );
				const { rerender, unmount } = mountDash();
				await flushEffects();
				narrowWindow();

				// Back closes the window without the modal's close handler.
				mockNavState.selectedSubject = null;
				await act( async () => rerender( dashboard() ) );
				mockNavState.selectedSubject = {
					field: 'url',
					hash: 'cafe1234',
					url: '/kea',
				};
				await act( async () => rerender( dashboard() ) );

				expect( openWindow( graphOpts() ) ).toEqual( DEFAULT_WINDOW );
				expect( param( 'url_sort' ) ).toBe( 'duration_ms' );
				expect( param( 'url_order' ) ).toBeNull();
				unmount();
			} );

			it( "opens a searched request's URL on the window's defaults", async () => {
				mockNavState.selectedSubject = ROW;
				mockView = detailView( urlsOf( [] ) );
				const { rerender, unmount } = mountDash();
				await flushEffects();
				narrowWindow();

				await act( async () => {
					await globalThis.__overviewProps.onSearch( 'r9' );
				} );
				answerCommand( SEARCH, {
					result: { rid: 'r9', url_hash: 'cafe1234' },
					args: [ 'r9' ],
				} );
				await flushEffects();

				expect( mockNavState.selectedSubject.hash ).toBe( 'cafe1234' );
				// Back from the found request, to the window it opened in.
				mockNavState.selectedRequest = null;
				await act( async () => rerender( dashboard() ) );
				expect( openWindow( graphOpts() ) ).toEqual( DEFAULT_WINDOW );
				unmount();
			} );

			it( 'pushes one entry for a search, which one Back leaves', async () => {
				mockRealNavigation = true;
				mockView = detailView( urlsOf( [ ROW ] ) );
				const { container, unmount } = mountDash();
				await flushEffects();
				const before = window.history.length;

				await act( async () => {
					await globalThis.__overviewProps.onSearch( 'r9' );
				} );
				answerCommand( SEARCH, {
					result: { rid: 'r9', url_hash: 'beef7743' },
					args: [ 'r9' ],
				} );
				await flushEffects();
				expect( window.history.length ).toBe( before + 1 );
				expect( window.location.search ).toBe(
					'?page=perf&url=beef7743&request=r9'
				);

				await act( async () => {
					window.history.back();
					await new Promise( ( r ) => setTimeout( r, 20 ) );
				} );
				await flushEffects();
				expect( window.location.search ).toBe( '?page=perf' );
				expect(
					container.querySelector( '[data-testid="modal"]' )
				).toBeNull();
				unmount();
			} );

			it( 'opens no window on what a link held for a URL it never named', async () => {
				linkTo( LINKED );
				mockView = detailView( urlsOf( [] ) );
				const { rerender, unmount } = mountDash();
				await flushEffects();

				mockNavState.selectedSubject = ROW;
				await act( async () => rerender( dashboard() ) );

				expect( openWindow( graphOpts() ) ).toEqual( DEFAULT_WINDOW );
				unmount();
			} );

			it( 'carries no window on the bar until a URL opens', async () => {
				linkTo( LINKED );
				mockView = detailView( urlsOf( [] ) );
				const { unmount } = mountDash();
				await flushEffects();

				expect( window.location.search ).toBe( '?page=perf' );
				unmount();
			} );

			it( 'writes the window into the entry its opening pushed', async () => {
				mockRealNavigation = true;
				mockView = detailView(
					urlsOf( [ ROW ], {
						bucket: '2026-09-29-14-30',
						filter: [ 'method=PURGE', 'url=feed1234' ],
					} )
				);
				const { unmount } = mountDash();
				await flushEffects();
				const replaceSpy = jest.spyOn( window.history, 'replaceState' );

				await act( async () => {
					globalThis.__urlTableProps.onSelect( ROW );
				} );
				await flushEffects();

				expect( pushSpy ).toHaveBeenCalledTimes( 1 );
				const pushedAt = pushSpy.mock.invocationCallOrder[ 0 ];
				const before = replaceSpy.mock.calls.filter(
					( _call, i ) =>
						replaceSpy.mock.invocationCallOrder[ i ] < pushedAt
				);
				// The entry the push leaves behind never names the window.
				before.forEach( ( [ , , url ] ) =>
					expect( url ).not.toContain( 'url_' )
				);
				expect( pushSpy.mock.calls[ 0 ][ 2 ] ).toBe(
					'/wp-admin/admin.php?page=perf&url=beef7743'
				);
				expect( window.location.search ).toBe(
					'?page=perf&url=beef7743&url_bucket=2026-09-29-14-30&url_chip=method%3DPURGE'
				);
				replaceSpy.mockRestore();
				unmount();
			} );

			it( 'leaves the entry it navigates from as it stood, filters declared above the navigation included', async () => {
				mockRealNavigation = true;
				linkTo( 'server=edge-02&request=r1' );
				mockView = detailView( urlsOf( [ ROW ] ) );
				mockView.overview = {
					data: overviewOf( hub ),
					loading: false,
					error: null,
				};
				const { unmount } = mountDash();
				await flushEffects();
				let leftBehind = null;
				const push = Object.getPrototypeOf( window.history ).pushState;
				pushSpy.mockImplementation( ( ...args ) => {
					leftBehind = window.location.search;
					push.apply( window.history, args );
				} );

				// The found request resets the server in the same batch.
				answerCommand( DEEP_REQUEST, {
					result: { rid: 'r1', url_hash: 'beef7743' },
					args: [ 'r1' ],
				} );
				await flushEffects();

				expect( pushSpy ).toHaveBeenCalledTimes( 1 );
				expect( leftBehind ).toBe(
					'?page=perf&server=edge-02&request=r1'
				);
				expect( window.location.search ).toBe(
					'?page=perf&request=r1&url=beef7743'
				);
				unmount();
			} );
		} );
	} );

	it( "renders the modal's rate from the payload, not a second derivation", async () => {
		// The header divides by the fixed hour, so a client that summed this
		// URL's series and divided by the buckets it had would read a URL seen
		// in two of twelve buckets at six times its rate under the same "req/s"
		// label. One owner, one window, one divisor.
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = null;
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: { requests_per_second: 3.75 },
					requests: [],
				},
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();

		expect( container.textContent ).toContain( '3.75' );
		unmount();
	} );

	it.each( [
		[ 'url', null, null, 'Loading URL…' ],
		[ 'url', 'nope', null, 'Could not load this URL: nope' ],
		[ 'request', null, 'r7', 'Loading request…' ],
		[ 'request', 'gone', 'r7', 'Could not load this request: gone' ],
	] )(
		'a selected %s with no detail is a state, never a blank panel',
		async ( which, error, request, expected ) => {
			// Both panels answer the same two questions — is it still coming,
			// or did it fail — so neither may render empty.
			mockNavState.selectedSubject = {
				field: 'url',
				hash: 'a1',
				url: '/foo',
			};
			mockNavState.selectedRequest = request;
			const slice = { data: null, loading: null === error, error };
			mockView = loadedView(
				'url' === which
					? { urlDetail: slice }
					: { urlDetail: null, requestDetail: slice }
			);
			const { container, unmount } = mountDash();
			await flushEffects();

			expect( container.textContent ).toContain( expected );
			unmount();
		}
	);

	it( 'shows the URL modal header p50, p95, p99 and error rate', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a9',
			url: '/heron',
		};
		mockNavState.selectedRequest = null;
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: {
						errors: 3,
						error_rate: 0.0375,
						p50_ms: 111,
						p95_ms: 987,
						p99_ms: 1543,
					},
					requests: [],
				},
				loading: false,
				error: null,
			},
		} );
		const { container } = mountDash();
		await flushEffects();

		const text = container.querySelector(
			'.event-logger-header-stats'
		).textContent;
		expect( text ).toContain( '111ms' );
		expect( text ).toContain( '987ms' );
		expect( text ).toContain( '1543ms' );
		expect( text ).toContain( '3.75%' );
	} );

	it( 'keeps the URL modal mounted while a chip change relists it', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a9',
			url: '/heron',
		};
		mockNavState.selectedRequest = null;
		const held = {
			stats: { errors: 7, avg_ms: 431, requests_per_second: 2.5 },
			requests: [ { rid: 'r-held', status_code: 200 } ],
		};
		mockView = loadedView( {
			urlDetail: { data: held, loading: false, error: null },
		} );
		const { container, rerender } = mountDash();
		await flushEffects();
		const view = container.querySelector(
			'[data-testid="window-url-detail"]'
		);
		const stats = container.querySelector( '.event-logger-header-stats' );

		mockView = loadedView( {
			urlDetail: { data: held, loading: true, error: null },
		} );
		await act( async () => {
			setQueryParams( { url_chip: [ 'status_class=5' ] } );
		} );

		expect( graphOpts().detailChart.chips ).toEqual( [ 'status_class=5' ] );
		expect(
			container.querySelector( '[data-testid="window-url-detail"]' )
		).toBe( view );
		expect( container.querySelector( '.event-logger-header-stats' ) ).toBe(
			stats
		);
		expect( container.textContent ).not.toContain( 'Loading URL' );
		expect( stats.textContent ).toContain( '431ms' );

		mockView = loadedView( {
			urlDetail: {
				data: {
					...held,
					requests: [ { rid: 'r-fatal', status_code: 500 } ],
				},
				loading: false,
				error: null,
			},
		} );
		rerender( dashboard() );

		expect(
			container.querySelector( '[data-testid="window-url-detail"]' )
		).toBe( view );
	} );

	it( 'sorts the URL window’s list descending by a new column, and flips the column sorted descending', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a7936',
			url: '/kea-7936',
		};
		mockView = loadedView( {
			urlDetail: {
				data: { stats: {}, requests: [] },
				loading: false,
				error: null,
			},
		} );
		const { unmount } = mountDash();
		await flushEffects();
		const bar = () => new URLSearchParams( window.location.search );

		await act( async () =>
			urlWindow().standing.sortRequests( 'duration_ms' )
		);
		expect( urlWindow().standing.requestSort ).toEqual( {
			field: 'duration_ms',
			dir: 'desc',
		} );
		expect( bar().get( 'url_sort' ) ).toBe( 'duration_ms' );

		await act( async () =>
			urlWindow().standing.sortRequests( 'duration_ms' )
		);
		expect( urlWindow().standing.requestSort.dir ).toBe( 'asc' );
		expect( bar().get( 'url_order' ) ).toBe( 'asc' );
		unmount();
	} );

	it( 'renders no window layout again for a poll of the page behind it', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a7937',
			url: '/kea-7937',
		};
		const detail = {
			data: { stats: { avg_ms: 7937 }, requests: [] },
			loading: false,
			error: null,
		};
		mockView = loadedView( { urlDetail: detail } );
		const { rerender, unmount } = mountDash();
		await flushEffects();
		const renders = globalThis.__windowRenders[ 'url-detail' ];
		const standing = urlWindow().standing;

		mockView = loadedView( {
			urlDetail: detail,
			urls: {
				data: [ { hash: 'b7937', url: '/ruru-7937', count: 37 } ],
				loading: false,
				error: null,
			},
		} );
		await act( async () => rerender( dashboard() ) );
		expect( urlWindow().standing ).toBe( standing );
		expect( globalThis.__windowRenders[ 'url-detail' ] ).toBe( renders );
		unmount();
	} );

	it( 'keeps each window’s layout standing while its detail is refused, and says why', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a7934',
			url: '/kea-7934',
		};
		mockView = loadedView( {
			urlDetail: {
				data: { stats: { avg_ms: 7934 }, requests: [] },
				loading: false,
				error: null,
			},
		} );
		const { container, rerender, unmount } = mountDash();
		await flushEffects();
		const layout = container.querySelector(
			'[data-testid="window-url-detail"]'
		);
		expect( layout ).not.toBeNull();

		mockView = loadedView( {
			urlDetail: {
				data: null,
				loading: false,
				error: 'kea 7934 refused',
			},
		} );
		await act( async () => rerender( dashboard() ) );
		expect(
			container.querySelector( '[data-testid="window-url-detail"]' )
		).toBe( layout );
		expect( container.textContent ).toContain(
			'Could not load this URL: kea 7934 refused'
		);

		mockNavState.selectedRequest = 'rid-kea-7934';
		mockView = loadedView( {
			requestDetail: {
				data: null,
				loading: false,
				error: 'kea 7935 refused',
			},
		} );
		await act( async () => rerender( dashboard() ) );
		expect(
			container.querySelector( '[data-testid="window-request-detail"]' )
		).not.toBeNull();
		expect( container.textContent ).toContain(
			'Could not load this request: kea 7935 refused'
		);
		unmount();
	} );

	it( 'renders the URL modal when a URL is selected and detail is present', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = null;
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: {
						avg_ms: 50,
						avg_peak_mb: 4,
					},
					requests: [],
				},
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();
		expect( container.textContent ).toContain( '/foo' );
		expect(
			container.querySelector( '[data-testid="window-url-detail"]' )
		).not.toBeNull();
		expect( container.textContent ).toContain( 'req/s' );
		const modal = container.querySelector( '[data-testid="modal"]' );
		expect( modal ).toBeTruthy();
		const headerStats = Array.from(
			modal.querySelectorAll(
				'.event-logger-header-stats > .newspack-nodes-stat'
			)
		);
		expect( headerStats ).toHaveLength( 8 );
		for ( const stat of headerStats ) {
			expect(
				stat.querySelector( '.newspack-nodes-stat-value' )
			).toBeNull();
			expect(
				Array.from( stat.childNodes ).some(
					( node ) =>
						window.Node.TEXT_NODE === node.nodeType &&
						'' !== node.textContent.trim()
				)
			).toBe( true );
			expect( stat.querySelector( ':scope > small' ) ).not.toBeNull();
		}
		unmount();
	} );

	it.each( [
		[
			'renders each header stat as its own text, unit and label',
			{
				requests_per_second: 7.125,
				errors: 1207,
				error_rate: 0.0211,
				avg_ms: 412.6,
				p50_ms: 301.2,
				p95_ms: 1204.4,
				p99_ms: 2890.5,
				avg_peak_mb: 26.45,
			},
			[
				[ '7.13', 'req/s' ],
				[ '1,207', 'errors' ],
				[ '2.11%', 'err' ],
				[ '413ms', 'avg' ],
				[ '301ms', 'p50' ],
				[ '1204ms', 'p95' ],
				[ '2891ms', 'p99' ],
				[ '26.4MB', 'mem' ],
			],
		],
		[
			'renders a stat the reply did not answer as absent, not zero',
			{
				requests_per_second: 3.75,
				avg_peak_mb: 0,
			},
			[
				[ '3.75', 'req/s' ],
				[ '—', 'errors' ],
				[ '—', 'err' ],
				[ '—', 'avg' ],
				[ '—', 'p50' ],
				[ '—', 'p95' ],
				[ '—', 'p99' ],
			],
		],
		[
			'drops the memory stat when nothing measured a peak',
			{
				requests_per_second: 2.5,
				errors: 0,
				avg_ms: 77,
				avg_peak_mb: 0,
			},
			[
				[ '2.50', 'req/s' ],
				[ '0', 'errors' ],
				[ '—', 'err' ],
				[ '77ms', 'avg' ],
				[ '—', 'p50' ],
				[ '—', 'p95' ],
				[ '—', 'p99' ],
			],
		],
	] )( '%s', async ( _name, stats, expected ) => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = null;
		mockView = loadedView( {
			urlDetail: {
				data: { stats, requests: [] },
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();

		const stat = Array.from(
			container.querySelectorAll(
				'.event-logger-header-stats > .newspack-nodes-stat'
			)
		).map( ( node ) => [
			node.textContent.replace(
				node.querySelector( ':scope > small' ).textContent,
				''
			),
			node.querySelector( ':scope > small' ).textContent,
		] );

		expect( stat ).toEqual( expected );
		unmount();
	} );

	it( "heads the URL modal with the URL's errors beside its rate", async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a7',
			url: '/kea',
		};
		mockNavState.selectedRequest = null;
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: {
						errors: 29,
						avg_ms: 812,
						requests_per_second: 3.75,
					},
					requests: [],
				},
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();
		const header = container.querySelector(
			'.event-logger-header-stats'
		).textContent;

		expect( header ).toContain( '29errors' );
		expect( header ).toContain( '812ms' );
		expect( header ).toContain( '3.75' );
		expect( header ).not.toContain( 'timeouts' );
		expect( header ).not.toContain( 'fatal' );
		unmount();
	} );

	describe( 'the chips carry into the URL modal', () => {
		/**
		 * Open `/kea` from a table its chips narrowed, as a row click does.
		 *
		 * @param {string[]} echoed The `filter` tokens the rows were fetched
		 *                          under.
		 * @return {Promise<Object>} The mount.
		 */
		const openFromChippedTable = async ( echoed ) => {
			window.history.replaceState(
				null,
				'',
				`/wp-admin/admin.php?page=perf&${ echoed
					.map( ( chip ) => `chip=${ encodeURIComponent( chip ) }` )
					.join( '&' ) }`
			);
			mockNavState.selectedSubject = {
				field: 'url',
				hash: 'a7',
				url: '/kea',
			};
			mockNavState.selectedRequest = null;
			mockView = loadedView( {
				urls: {
					data: [],
					filters: { filter: echoed, bucket: '' },
					loading: false,
					error: null,
				},
				urlDetail: {
					data: { stats: { errors: 4 }, requests: [] },
					loading: false,
					error: null,
				},
			} );
			const mount = mountDash();
			await flushEffects();
			await act( async () => {
				globalThis.__urlTableProps.onSelect( {
					hash: 'a7',
					url: '/kea',
				} );
			} );
			return mount;
		};

		it( 'opens the detail with the chips its rows were fetched under', async () => {
			await openFromChippedTable( [
				'status_class=5',
				'country=Kiribati',
			] );

			expect( graphOpts().detailChart.chips ).toEqual( [
				'status_class=5',
				'country=Kiribati',
			] );
		} );

		it( 'leaves a URL chip behind, since the detail is one URL', async () => {
			await openFromChippedTable( [ 'url=feed1234', 'method=POST' ] );

			expect( graphOpts().detailChart.chips ).toEqual( [
				'method=POST',
			] );
		} );

		it( "removing a chip in the detail leaves the Overview's alone", async () => {
			await openFromChippedTable( [
				'status_class=5',
				'country=Kiribati',
			] );
			setWindowBar( { url_chip: [ 'country=Kiribati' ] } );

			expect( graphOpts().detailChart.chips ).toEqual( [
				'country=Kiribati',
			] );
			expect( graphOpts().chartChips ).toEqual( [
				'status_class=5',
				'country=Kiribati',
			] );
			expect( lastRead( 'eln/urls' ).chips ).toEqual( [
				'status_class=5',
				'country=Kiribati',
			] );
			expect(
				new URLSearchParams( window.location.search ).getAll( 'chip' )
			).toEqual( [ 'status_class=5', 'country=Kiribati' ] );
		} );

		it( 'hands the facts block the detail chips, and no errors-only flag', async () => {
			const { container } = await openFromChippedTable( [
				'status_class=Unknown',
			] );
			const facts = JSON.parse(
				container.querySelector( '#newspack-nodes-page-facts' )
					.textContent
			);

			expect( facts ).toMatchObject( {
				surface: 'url',
				filter: [ 'status_class=Unknown' ],
			} );
			expect( facts ).not.toHaveProperty( 'errors_only' );
			expect( facts ).not.toHaveProperty( 'error_summary' );
		} );

		/**
		 * Arm the picker and pick a `url:` element, as a click in the modal does.
		 */
		const pickUrl = async () => {
			const target = document.createElement( 'div' );
			target.setAttribute( 'data-ask', 'url:a7' );
			document.body.appendChild( target );
			await act( async () => {
				globalThis.__overviewProps.ask.start();
			} );
			await act( async () => {
				target.dispatchEvent(
					new window.MouseEvent( 'mousedown', { bubbles: true } )
				);
				target.dispatchEvent(
					new window.MouseEvent( 'click', { bubbles: true } )
				);
			} );
			target.remove();
		};

		it( "asks a url: brief under the detail's chips, not the table's", async () => {
			await openFromChippedTable( [ 'method=POST' ] );
			setWindowBar( { url_chip: [ 'status_class=Unknown' ] } );
			await pickUrl();

			const asked = sentTo( 'ask' ).at( -1 );
			expect( asked ).toContain( '--filter=status_class=Unknown' );
			expect( asked ).not.toContain( '--filter=method=POST' );
		} );
	} );

	describe( 'the five-minute bucket', () => {
		const bucketParam = () =>
			new URLSearchParams( window.location.search ).get( 'bucket' );

		/**
		 * Open `/kea` from a table narrowed to 13:35, as a row click does.
		 *
		 * @return {Promise<Object>} The mount.
		 */
		const openFromBucketedTable = async () => {
			window.history.replaceState(
				null,
				'',
				'/wp-admin/admin.php?page=perf&bucket=2026-10-04-13-35'
			);
			mockNavState.selectedSubject = {
				field: 'url',
				hash: 'a7',
				url: '/kea',
			};
			mockNavState.selectedRequest = null;
			mockView = loadedView( {
				urls: {
					data: [],
					filters: { bucket: '2026-10-04-13-35' },
					loading: false,
					error: null,
				},
				urlDetail: {
					data: { stats: {}, requests: [] },
					loading: false,
					error: null,
				},
			} );
			const mount = mountDash();
			await flushEffects();
			await act( async () => {
				globalThis.__urlTableProps.onSelect( {
					hash: 'a7',
					url: '/kea',
				} );
			} );
			return mount;
		};

		it( 'drops a removed token from ?bucket= and from the ask', async () => {
			window.history.replaceState(
				null,
				'',
				'/wp-admin/admin.php?page=perf&bucket=2026-10-04-13-35..2026-10-04-13-45,2026-10-04-14-00'
			);
			mockNavState.selectedSubject = null;
			mockView = loadedView();
			const { rerender } = mountDash();
			await flushEffects();

			await act( async () => {
				setQueryParams( {
					bucket: '2026-10-04-13-35..2026-10-04-13-45' || null,
				} );
			} );
			expect( bucketParam() ).toBe(
				'2026-10-04-13-35..2026-10-04-13-45'
			);
			expect( lastRead( 'eln/urls' ).buckets ).toBe(
				'2026-10-04-13-35..2026-10-04-13-45'
			);

			// The urls reply echoes the selection it was asked under.
			mockView = loadedView( {
				urls: {
					data: [],
					filters: { bucket: '2026-10-04-13-35..2026-10-04-13-45' },
					loading: false,
					error: null,
				},
			} );
			await act( async () => {
				rerender( dashboard() );
			} );
			const target = document.createElement( 'div' );
			target.setAttribute( 'data-ask', 'url:a7' );
			document.body.appendChild( target );
			await act( async () => {
				globalThis.__overviewProps.ask.start();
			} );
			await act( async () => {
				target.dispatchEvent(
					new window.MouseEvent( 'mousedown', { bubbles: true } )
				);
				target.dispatchEvent(
					new window.MouseEvent( 'click', { bubbles: true } )
				);
			} );
			target.remove();

			expect( sentTo( 'ask' ).at( -1 ) ).toContain(
				'--bucket=2026-10-04-13-35..2026-10-04-13-45'
			);
		} );

		it( "opens a URL on the table's bucket, then moves the modal's alone", async () => {
			const { container } = await openFromBucketedTable();

			expect( graphOpts().detailFilters.bucket ).toBe(
				'2026-10-04-13-35'
			);
			setWindowBar( { url_bucket: '2026-10-04-13-40' } );
			expect( graphOpts().detailFilters.bucket ).toBe(
				'2026-10-04-13-40'
			);
			expect( lastRead( 'eln/urls' ).buckets ).toBe( '2026-10-04-13-35' );
			const facts = JSON.parse(
				container.querySelector( '#newspack-nodes-page-facts' )
					.textContent
			);
			expect( facts ).toMatchObject( {
				surface: 'url',
				bucket: '2026-10-04-13-40',
			} );

			setWindowBar( { url_bucket: null } );
			expect( graphOpts().detailFilters.bucket ).toBe( '' );
			expect( lastRead( 'eln/urls' ).buckets ).toBe( '2026-10-04-13-35' );
			expect( bucketParam() ).toBe( '2026-10-04-13-35' );
		} );

		it( 'keeps the modal filters when a click names the bucket they hold', async () => {
			await openFromBucketedTable();
			const held = graphOpts().detailFilters;
			expect( held ).toEqual( {
				bucket: '2026-10-04-13-35',
			} );

			setWindowBar( { url_bucket: '2026-10-04-13-35' } );

			// The same question, so the window re-asks nothing.
			expect( graphOpts().detailFilters ).toEqual( held );
		} );

		it( 'forgets the modal bucket when the modal closes', async () => {
			const { rerender } = await openFromBucketedTable();
			await closeModal( rerender );

			mockNavState.selectedSubject = {
				field: 'url',
				hash: 'a4',
				url: '/linked',
			};
			await act( async () => {
				rerender( dashboard() );
			} );

			expect( graphOpts().detailFilters.bucket ).toBe( '' );
		} );

		it( "asks under the modal's bucket, not the table's", async () => {
			await openFromBucketedTable();
			setWindowBar( { url_bucket: '2026-10-04-13-40' } );
			const target = document.createElement( 'div' );
			target.setAttribute( 'data-ask', 'url:a7' );
			document.body.appendChild( target );
			await act( async () => {
				globalThis.__overviewProps.ask.start();
			} );
			await act( async () => {
				target.dispatchEvent(
					new window.MouseEvent( 'mousedown', { bubbles: true } )
				);
				target.dispatchEvent(
					new window.MouseEvent( 'click', { bubbles: true } )
				);
			} );
			target.remove();

			expect( sentTo( 'ask' ).at( -1 ) ).toContain(
				'--bucket=2026-10-04-13-40'
			);
		} );
	} );

	it( 'opens a URL reached any other way with no chip', async () => {
		// Only the table narrows a URL; closing forgets that, so a deep link
		// or a request search cannot open on a list hiding what it sought.
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a9',
			url: '/erring',
		};
		mockNavState.selectedRequest = null;
		mockView = loadedView( {
			urls: {
				data: [],
				filters: { filter: [ 'status_class=5' ], bucket: '' },
				loading: false,
				error: null,
			},
			urlDetail: {
				data: { stats: {}, requests: [] },
				loading: false,
				error: null,
			},
		} );
		const { rerender, unmount } = mountDash();
		await act( async () => {} );
		await act( async () => {
			globalThis.__urlTableProps.onSelect( {
				hash: 'a9',
				url: '/erring',
			} );
		} );
		await closeModal( rerender );

		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a4',
			url: '/linked',
		};
		await act( async () => {
			rerender( dashboard() );
		} );

		expect( graphOpts().detailChart.chips ).toEqual( [] );
		unmount();
	} );

	it( 'hands the graph a selected request by its rid alone', async () => {
		// The request's row names its partition; a caller never supplies one.
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = null;
		mockView = loadedView( {
			urlDetail: {
				data: { stats: {}, requests: [] },
				loading: false,
				error: null,
			},
		} );

		const { unmount } = mountDash();
		await act( async () => {} );

		await act( async () => {
			urlWindow().standing.selectRequest( 'rid-kokako-41' );
		} );

		expect( mockNavState.selectRequest ).toHaveBeenCalledWith(
			'rid-kokako-41'
		);
		expect( graphOpts() ).not.toHaveProperty( 'requestPartition' );
		unmount();
	} );

	// @longform The picker arms, and the page keeps polling underneath it: the
	// row under the pointer is replaced between hover and click, the `?`
	// cursor goes stale until the window is re-entered, and the brief
	// describes numbers the reader never saw. A modal already holds the poll
	// for the same reason; being asked about is the same reason.
	it( 'holds the poll while the picker is armed', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();

		expect( graphOpts().held ).toEqual( {
			held: false,
			groups: [ 'overview' ],
		} );

		// PerformanceHeader is mocked here, so the trigger it renders is not on
		// the page: the picker is armed through the `ask` state the dashboard
		// hands it, which is the same object the button calls `start` on.
		await act( async () => {
			globalThis.__overviewProps.ask.start();
		} );

		expect( graphOpts().held ).toEqual( {
			held: true,
			groups: [ 'overview' ],
		} );
		unmount();
	} );

	it( 'holds the page while a URL window stands over it, leaving the window asking', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'beef7961',
			url: '/kokako-7961',
		};
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		expect( graphOpts().held ).toEqual( {
			held: true,
			groups: [ 'overview' ],
		} );
		unmount();
	} );

	it( 'never renders an empty modal for a request that has not loaded', async () => {
		// Both body sections gate on `selectedRequest`: one needs it set AND
		// the detail present, the other needs it unset. A selected request
		// whose detail never arrived fell between them, and the modal showed
		// the URL as its title over a blank panel.
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = 'r1';
		mockView = loadedView( {
			urlDetail: {
				data: { stats: {}, requests: [] },
				loading: false,
				error: null,
			},
			requestDetail: { data: null, loading: false, error: null },
		} );

		const { container, unmount } = mountDash();
		await act( async () => {} );

		expect( container.textContent ).toMatch( /Loading request/ );
		unmount();
	} );

	it( 'surfaces the reason a request detail failed', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = 'r1';
		mockView = loadedView( {
			urlDetail: {
				data: { stats: {}, requests: [] },
				loading: false,
				error: null,
			},
			requestDetail: {
				data: null,
				loading: false,
				error: 'Request not found: rid=r1',
			},
		} );

		const { container, unmount } = mountDash();
		await act( async () => {} );

		expect( container.textContent ).toMatch( /Request not found: rid=r1/ );
		unmount();
	} );

	it( 'renders the Request modal when a request is selected', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = 'r1';
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: { avg_ms: 50 },
					requests: [
						{
							rid: 'r1',
							timestamp: 1700000000,
							duration_ms: 100,
						},
					],
				},
				loading: false,
				error: null,
			},
			requestDetail: {
				data: { rid: 'r1', entries: [] },
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();
		expect(
			container.querySelector( '[data-testid="window-request-detail"]' )
		).toBeTruthy();
		unmount();
	} );

	it( 'searchRequest asks search_requests and selects what it answers', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( 'r1' );
		} );
		expect( sentTo( SEARCH ) ).toContainEqual( [ 'r1' ] );

		answerCommand( SEARCH, {
			result: { rid: 'r1', url_hash: 'a1' },
			args: [ 'r1' ],
		} );
		expect( mockNavState.selectSubject ).toHaveBeenCalledWith(
			expect.objectContaining( { hash: 'a1' } )
		);
		expect( mockNavState.selectRequest ).toHaveBeenCalledWith( 'r1' );
		unmount();
	} );

	it( 'landing on a request leaves the server filter behind', async () => {
		// A rid names one request; the server filter is a browsing scope. Now
		// that dump_url honours that scope, a search landing on a URL outside
		// it would ask for a row the scope excludes and answer "URL not found"
		// for a URL plainly on screen. The navigation wins, visibly.
		mockView = serverView( hub );
		const { unmount } = mountDash();
		await flushEffects();
		act( () => {
			setQueryParams( { server: 'edge-01' || null } );
		} );
		await flushEffects();
		expect( lastRead( 'eln/urls' ).server ).toBe( 'edge-01' );

		await act( async () => {
			await globalThis.__overviewProps.onSearch( 'r1' );
		} );
		answerCommand( SEARCH, {
			result: { rid: 'r1', url_hash: 'a1' },
			args: [ 'r1' ],
		} );
		await flushEffects();

		expect( lastRead( 'eln/urls' ).server ).toBe( '' );
		unmount();
	} );

	it( 'names the defect, and opens nothing, when search_requests answers another shape', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( 'kea-8022' );
		} );
		answerCommand( SEARCH, {
			result: { rid: 'kea-8022', url_hash: 8022 },
			args: [ 'kea-8022' ],
		} );
		expect( globalThis.__overviewProps.searchError ).toBe(
			'search_requests answered in a shape this page does not read.'
		);
		expect( mockNavState.selectSubject ).not.toHaveBeenCalled();
		unmount();
	} );

	it( 'shows a search_requests refusal that is not a miss in its own words', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( 'kea-8031' );
		} );
		answerCommand( SEARCH, {
			result: null,
			error: 'no request kea-8031: the stats rows did not open',
			args: [ 'kea-8031' ],
		} );
		expect( globalThis.__overviewProps.searchError ).toBe(
			'no request kea-8031: the stats rows did not open'
		);
		unmount();
	} );

	it( 'a rid-shaped miss hints at the /pattern syntax', async () => {
		// 'checkout' is rid-shaped so it routes to exact lookup; the miss must
		// teach the text-searcher the escape hatch instead of dead-ending.
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( 'checkout' );
		} );
		answerCommand( SEARCH, {
			result: null,
			error: 'Request not found: rid=checkout',
			args: [ 'checkout' ],
		} );
		expect( globalThis.__overviewProps.searchError ).toContain(
			'prefix with / to search recent traffic'
		);
		unmount();
	} );

	// A ?request= deep link asks on its OWN node, and its reply names the
	// rid's URL, which is why the rid outranks the ?url= hash.
	it( 'a ?request= deep link selects the URL and the request', async () => {
		mockNavState.deepLink = { requestId: 'rid-deep', subject: null };
		mockView = loadedView( {
			urls: {
				data: [ { hash: 'c0de', url: '/known' } ],
				total: 1,
				loading: false,
				error: null,
			},
		} );
		const { unmount } = mountDash();
		await flushEffects();
		expect( sentTo( DEEP_REQUEST ) ).toContainEqual( [ 'rid-deep' ] );

		answerCommand( DEEP_REQUEST, {
			result: { rid: 'rid-deep', url_hash: 'c0de' },
			args: [ 'rid-deep' ],
		} );
		expect( mockNavState.selectSubject ).toHaveBeenCalledWith(
			expect.objectContaining( { hash: 'c0de' } )
		);
		expect( mockNavState.selectRequest ).toHaveBeenCalledWith( 'rid-deep' );
		expect( mockNavState.clearDeepLink ).toHaveBeenCalled();
		unmount();
	} );

	it( 'a ?request= deep link answered in another shape selects nothing', async () => {
		mockNavState.deepLink = { requestId: 'rid-kea-8023', subject: null };
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		answerCommand( DEEP_REQUEST, {
			result: { rid: 'rid-kea-8023', url_hash: 8023 },
			args: [ 'rid-kea-8023' ],
		} );
		expect( mockNavState.selectSubject ).not.toHaveBeenCalled();
		expect( mockNavState.selectRequest ).not.toHaveBeenCalled();
		expect( mockNavState.clearDeepLink ).toHaveBeenCalledWith( 'request' );
		unmount();
	} );

	// search_requests answers {rid, url_hash} — never a url. A
	// deep-linked request whose URL is off the loaded page therefore has no
	// title until the hash is looked up, which is what this asserts.
	it( 'a deep link asks dump_url for a hash outside the loaded page', async () => {
		mockNavState.deepLink = { requestId: 'rid-offpage', subject: null };
		mockView = loadedView( {
			urls: {
				data: [ { hash: 'c0de', url: '/known' } ],
				total: 1,
				loading: false,
				error: null,
			},
		} );
		const { unmount } = mountDash();
		await flushEffects();
		answerCommand( DEEP_REQUEST, {
			result: { rid: 'rid-offpage', url_hash: '0ff9a9e' },
			args: [ 'rid-offpage' ],
		} );
		expect( sentTo( LOOKUP ) ).toContainEqual( [ '--url=0ff9a9e' ] );

		answerCommand( LOOKUP, {
			result: dumpedUrl( { url: '/quokka/census-2026' } ),
			args: [ '--url=0ff9a9e' ],
		} );
		expect( mockNavState.selectSubject ).toHaveBeenLastCalledWith( {
			field: 'url',
			hash: '0ff9a9e',
			url: '/quokka/census-2026',
		} );
		unmount();
	} );

	it( 'leaves a deep-linked URL untitled when its lookup answers another shape', async () => {
		mockNavState.deepLink = { requestId: 'rid-offpage', subject: null };
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		answerCommand( DEEP_REQUEST, {
			result: { rid: 'rid-offpage', url_hash: '0ff97971' },
			args: [ 'rid-offpage' ],
		} );
		answerCommand( LOOKUP, {
			result: { stats: { url: '/kea-7971' } },
			args: [ '--url=0ff97971' ],
		} );
		expect( mockNavState.selectSubject ).not.toHaveBeenCalledWith(
			expect.objectContaining( { url: '/kea-7971' } )
		);
		unmount();
	} );

	// The sentinel is load-bearing: canLogUrl compares against it to disable
	// "Log this URL". Titling with the raw hash would re-enable the button and
	// offer to write a rule whose pattern is a hash.
	it( 'keeps the Unknown URL sentinel when the hash will not resolve', async () => {
		mockNavState.deepLink = { requestId: 'rid-offpage', subject: null };
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		answerCommand( DEEP_REQUEST, {
			result: { rid: 'rid-offpage', url_hash: '0ff9a9e' },
			args: [ 'rid-offpage' ],
		} );
		expect( mockNavState.selectSubject ).toHaveBeenCalledWith( {
			field: 'url',
			hash: '0ff9a9e',
			url: 'Unknown URL',
		} );

		// A lookup that answers no url leaves the sentinel standing.
		answerCommand( LOOKUP, { result: null, args: [ '--url=0ff9a9e' ] } );
		expect( mockNavState.selectSubject ).toHaveBeenLastCalledWith( {
			field: 'url',
			hash: '0ff9a9e',
			url: 'Unknown URL',
		} );
		unmount();
	} );

	// A hash title is not merely ugly: canLogUrl only rejects the sentinel, so
	// a hash would offer to write a rule keyed on `<hash>?`.
	it( 'a ?url= deep link applies the sentinel, never a hash title', async () => {
		mockNavState.deepLink = {
			requestId: null,
			subject: { field: 'url', hash: 'e3e3' },
		};
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		expect( sentTo( DEEP_URL ) ).toContainEqual( [ '--url=e3e3' ] );

		answerCommand( DEEP_URL, {
			result: dumpedUrl( { url: '' } ),
			args: [ '--url=e3e3' ],
		} );
		expect( mockNavState.selectSubject ).toHaveBeenCalledWith( {
			field: 'url',
			hash: 'e3e3',
			url: 'Unknown URL',
		} );
		unmount();
	} );

	// Back before the answer lands: the intent is gone, so the reply answers a
	// question that is no longer being asked and must not reopen the modal the
	// operator just left — nor push a fresh entry over the one they walked to.
	it( 'a deep-link reply that no longer matches the standing intent is dropped', async () => {
		mockNavState.deepLink = { requestId: 'tqz9ldm3wp', subject: null };
		mockView = loadedView( {
			urls: {
				data: [ { hash: '0b1c', url: '/deep/omicron' } ],
				total: 1,
				loading: false,
				error: null,
			},
		} );
		const { rerender, unmount } = mountDash();
		await flushEffects();
		expect( sentTo( DEEP_REQUEST ) ).toContainEqual( [ 'tqz9ldm3wp' ] );

		// Back to the dashboard: the hook drops the intent and the selection.
		mockNavState.deepLink = { requestId: null, subject: null };
		rerender( dashboard() );
		await flushEffects();

		answerCommand( DEEP_REQUEST, {
			result: { rid: 'tqz9ldm3wp', url_hash: '0b1c' },
			args: [ 'tqz9ldm3wp' ],
		} );
		expect( mockNavState.selectRequest ).not.toHaveBeenCalled();
		expect( mockNavState.selectSubject ).not.toHaveBeenCalled();
		unmount();
	} );

	// The same rule on the hash resolver: a `?url=` reply applies only while
	// that hash is still the standing intent.
	it( 'a ?url= reply that no longer matches the standing intent is dropped', async () => {
		mockNavState.deepLink = {
			requestId: null,
			subject: { field: 'url', hash: '5a88' },
		};
		mockView = loadedView();
		const { rerender, unmount } = mountDash();
		await flushEffects();
		expect( sentTo( DEEP_URL ) ).toContainEqual( [ '--url=5a88' ] );

		mockNavState.deepLink = { requestId: null, subject: null };
		rerender( dashboard() );
		await flushEffects();

		answerCommand( DEEP_URL, {
			result: dumpedUrl( { url: '/deep/sigma' } ),
			args: [ '--url=5a88' ],
		} );
		expect( mockNavState.selectSubject ).not.toHaveBeenCalled();
		unmount();
	} );

	it( 'searchRequest selects nothing when the request is not found', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			// Empty + whitespace early-returns, then an unresolved rid.
			await globalThis.__overviewProps.onSearch( '' );
			await globalThis.__overviewProps.onSearch( '   ' );
			await globalThis.__overviewProps.onSearch( 'r1' );
		} );
		answerCommand( SEARCH, {
			result: null,
			error: 'Request not found: rid=r1',
			args: [ 'r1' ],
		} );
		expect( mockNavState.selectRequest ).not.toHaveBeenCalled();
		unmount();
	} );

	it( 'a /url-pattern search runs grep_requests and renders the result list', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/calendar' );
		} );
		// Pattern (has '/') → grep, NOT the exact-rid search_requests. The
		// pattern rides by name, so one opening `--` is never read as an option.
		expect( sentTo( GREP ) ).toContainEqual( [
			'--pattern=/calendar',
			'--limit=20',
		] );
		expect( sentTo( SEARCH ) ).toEqual( [] );

		answerCommand( GREP, {
			result: {
				results: [
					{
						rid: 'r1',
						url: '/calendar',
						method: 'GET',
						match_count: 2,
					},
				],
				truncated: true,
			},
			args: sentTo( GREP ).at( -1 ),
		} );
		expect( globalThis.__overviewProps.searchResults ).toEqual( [
			{ rid: 'r1', url: '/calendar', method: 'GET', match_count: 2 },
		] );
		expect( globalThis.__overviewProps.searchResultsTruncated ).toBe(
			true
		);
		unmount();
	} );

	it( 'names a grep answer of another shape as the search error', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/kea-7938' );
		} );
		answerCommand( GREP, {
			result: { results: 'kea-7938', truncated: false },
			args: sentTo( GREP ).at( -1 ),
		} );
		expect( globalThis.__overviewProps.searchError ).toBe(
			'grep_requests answered in a shape this page does not read.'
		);
		expect( globalThis.__overviewProps.searchResults ).toBeNull();
		unmount();
	} );

	it( 'hands the section the lines a grep skipped as unparseable, matches or none', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/torn' );
		} );
		answerCommand( GREP, {
			result: { results: [], truncated: false, unparseable_lines: 14 },
			args: sentTo( GREP ).at( -1 ),
		} );
		expect( globalThis.__overviewProps.searchUnparseableLines ).toBe( 14 );

		// A new search clears the last one's count until its own answer lands.
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/again' );
		} );
		expect(
			globalThis.__overviewProps.searchUnparseableLines
		).toBeUndefined();
		unmount();
	} );

	it( 'an empty grep result surfaces the no-matches message', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/nope' );
		} );
		answerCommand( GREP, {
			result: { results: [], truncated: false },
			args: sentTo( GREP ).at( -1 ),
		} );
		expect( globalThis.__overviewProps.searchResults ).toBeNull();
		expect(
			( globalThis.__overviewProps.searchError || '' ).toLowerCase()
		).toContain( 'no matches in recent traffic' );
		unmount();
	} );

	it( 'emptying the search box drops the last answer with the text', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/takahe-71' );
		} );
		answerCommand( GREP, {
			result: {
				results: [
					{
						rid: 'r71',
						url: '/takahe-71',
						method: 'GET',
						match_count: 4,
					},
				],
				truncated: true,
				unparseable_lines: 9,
			},
			args: sentTo( GREP ).at( -1 ),
		} );
		act( () => globalThis.__overviewProps.setSearchQuery( '/takahe-71' ) );
		expect( globalThis.__overviewProps.searchResults ).toHaveLength( 1 );

		act( () => globalThis.__overviewProps.setSearchQuery( '' ) );

		expect( globalThis.__overviewProps.searchQuery ).toBe( '' );
		expect( globalThis.__overviewProps.searchResults ).toBeNull();
		expect( globalThis.__overviewProps.searchResultsTruncated ).toBe(
			false
		);
		expect(
			globalThis.__overviewProps.searchUnparseableLines
		).toBeUndefined();

		await act( async () => {
			await globalThis.__overviewProps.onSearch( 'r404' );
		} );
		answerCommand( SEARCH, {
			result: null,
			error: 'Request not found: rid=r404',
			args: [ 'r404' ],
		} );
		expect( globalThis.__overviewProps.searchError ).toContain( 'r404' );

		act( () => globalThis.__overviewProps.setSearchQuery( '' ) );

		expect( globalThis.__overviewProps.searchError ).toBeNull();
		unmount();
	} );

	it( 'opens what a ?search= lookup finds, leaving the box empty', async () => {
		mockNavState.initialSearchQuery = 'r-moa-3';
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		expect( sentTo( SEARCH ) ).toContainEqual( [ 'r-moa-3' ] );
		expect( globalThis.__overviewProps.searchQuery ).toBe( '' );

		answerCommand( SEARCH, {
			result: { rid: 'r-moa-3', url_hash: 'd0a' },
			args: [ 'r-moa-3' ],
		} );
		expect( mockNavState.selectRequest ).toHaveBeenCalledWith( 'r-moa-3' );
		unmount();
	} );

	/**
	 * Show a grep's one matching row under the box, the pattern typed there.
	 *
	 * @param {string} pattern The box's text, a pattern.
	 * @param {string} rid     The row's request id.
	 */
	async function grepShowing( pattern, rid ) {
		act( () => globalThis.__overviewProps.setSearchQuery( pattern ) );
		await act( async () => {
			await globalThis.__overviewProps.onSearch( pattern );
		} );
		answerCommand( GREP, {
			result: {
				results: [
					{ rid, url: pattern, method: 'GET', match_count: 2 },
				],
				truncated: false,
			},
			args: sentTo( GREP ).at( -1 ),
		} );
	}

	it( 'keeps the pattern in the box while a clicked row is looked up and opened', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await grepShowing( '/hoiho-12', 'r-hoiho' );

		await act( async () => {
			await globalThis.__overviewProps.onSelectResult( 'r-hoiho' );
		} );
		expect( globalThis.__overviewProps.searchQuery ).toBe( '/hoiho-12' );

		answerCommand( SEARCH, {
			result: { rid: 'r-hoiho', url_hash: 'b0b0' },
			args: [ 'r-hoiho' ],
		} );
		expect( mockNavState.selectRequest ).toHaveBeenCalledWith( 'r-hoiho' );
		unmount();
	} );

	it( 'abandons a clicked row lookup once the box is edited', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await grepShowing( '/pukeko-8', 'r-pukeko' );

		await act( async () => {
			await globalThis.__overviewProps.onSelectResult( 'r-pukeko' );
		} );
		act( () => globalThis.__overviewProps.setSearchQuery( '/pukeko-9' ) );
		answerCommand( SEARCH, {
			result: null,
			error: 'Request not found: rid=r-pukeko',
			args: [ 'r-pukeko' ],
		} );

		expect( globalThis.__overviewProps.searchError ).toBeNull();
		unmount();
	} );

	it( 'drops an answer that lands after the box emptied or changed under it', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		const grepHit = {
			results: [
				{ rid: 'r-kea', url: '/kea-44', method: 'GET', match_count: 3 },
			],
			truncated: true,
			unparseable_lines: 6,
		};

		act( () => globalThis.__overviewProps.setSearchQuery( '/kea-44' ) );
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/kea-44' );
		} );
		act( () => globalThis.__overviewProps.setSearchQuery( '' ) );
		answerCommand( GREP, {
			result: grepHit,
			args: sentTo( GREP ).at( -1 ),
		} );
		expect( globalThis.__overviewProps.searchResults ).toBeNull();
		expect( globalThis.__overviewProps.searchError ).toBeNull();
		expect(
			globalThis.__overviewProps.searchUnparseableLines
		).toBeUndefined();

		act( () => globalThis.__overviewProps.setSearchQuery( '/kea-44' ) );
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/kea-44' );
		} );
		act( () => globalThis.__overviewProps.setSearchQuery( '/kea-45' ) );
		answerCommand( GREP, {
			result: grepHit,
			args: sentTo( GREP ).at( -1 ),
		} );
		expect( globalThis.__overviewProps.searchResults ).toBeNull();

		act( () => globalThis.__overviewProps.setSearchQuery( 'r-kaka-9' ) );
		await act( async () => {
			await globalThis.__overviewProps.onSearch( 'r-kaka-9' );
		} );
		act( () => globalThis.__overviewProps.setSearchQuery( '' ) );
		answerCommand( SEARCH, {
			result: null,
			error: 'Request not found: rid=r-kaka-9',
			args: [ 'r-kaka-9' ],
		} );
		expect( globalThis.__overviewProps.searchError ).toBeNull();
		answerCommand( SEARCH, {
			result: { rid: 'r-kaka-9', url_hash: 'caca' },
			args: [ 'r-kaka-9' ],
		} );
		expect( mockNavState.selectRequest ).not.toHaveBeenCalled();
		expect( globalThis.__overviewProps.searchLoading ).toBe( false );
		unmount();
	} );

	it( 'selecting a grep result deep-links via the exact-rid path', async () => {
		mockView = loadedView();
		const { unmount } = mountDash();
		await flushEffects();
		await act( async () => {
			await globalThis.__overviewProps.onSearch( '/x' );
		} );
		answerCommand( GREP, {
			result: {
				results: [
					{
						rid: 'grep-rid',
						url: '/x',
						method: 'GET',
						match_count: 1,
					},
				],
				truncated: false,
			},
			args: sentTo( GREP ).at( -1 ),
		} );
		await act( async () => {
			await globalThis.__overviewProps.onSelectResult( 'grep-rid' );
		} );
		expect( sentTo( SEARCH ) ).toContainEqual( [ 'grep-rid' ] );

		answerCommand( SEARCH, {
			result: { rid: 'grep-rid', url_hash: 'a9' },
			args: [ 'grep-rid' ],
		} );
		expect( mockNavState.selectRequest ).toHaveBeenCalledWith( 'grep-rid' );
		unmount();
	} );

	it( 'modal close clears both selected URL and selected request', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = 'r1';
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: { avg_ms: 50 },
					requests: [],
				},
				loading: false,
				error: null,
			},
			requestDetail: {
				data: { rid: 'r1', entries: [] },
				loading: false,
				error: null,
			},
		} );
		const { unmount } = mountDash();
		await flushEffects();
		act( () => {
			globalThis.__windowProps.onClose();
		} );
		expect( mockNavState.selectSubject ).toHaveBeenCalledWith( null );
		expect( mockNavState.selectRequest ).toHaveBeenCalledWith( null );
		unmount();
	} );

	it( 'request-detail back button returns to URL detail without closing the URL modal', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = 'r1';
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: { avg_ms: 50 },
					requests: [],
				},
				loading: false,
				error: null,
			},
			requestDetail: {
				data: { rid: 'r1', entries: [] },
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();
		const backButton = container.querySelector(
			'.event-logger-modal-back-button'
		);
		// Bare glyph, matching the modal close beside it: the canonical button
		// base carrying the plain role, never the boxed secondary chrome.
		expect( backButton.classList.contains( 'button' ) ).toBe( true );
		expect( backButton.classList.contains( 'is-plain' ) ).toBe( true );
		expect( backButton.classList.contains( 'button-small' ) ).toBe( false );
		act( () => {
			backButton.click();
		} );
		expect( mockNavState.selectRequest ).toHaveBeenCalledWith( null );
		expect( mockNavState.selectSubject ).not.toHaveBeenCalledWith( null );
		unmount();
	} );

	// @longform The brief is summoned FROM the request-detail window, so it
	// has to paint over it. Both are shared dialogs on the body's one modal
	// layer, and the backdrop — where the layer lives — carries the class that
	// raises the brief.
	it( 'raises the assembled brief above the modal that summoned it', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = 'r1';
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: { avg_ms: 50 },
					requests: [],
				},
				loading: false,
				error: null,
			},
			requestDetail: {
				data: { rid: 'r1', entries: [] },
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();
		// A brief answers a pick; the request view is mocked, so plant one.
		const request = document.createElement( 'div' );
		request.setAttribute( 'data-ask', 'request:r1' );
		document.body.appendChild( request );
		act( () => container.querySelector( '[data-ask-trigger]' ).click() );
		act( () => {
			request.dispatchEvent(
				new window.MouseEvent( 'mousedown', { bubbles: true } )
			);
			request.dispatchEvent(
				new window.MouseEvent( 'click', { bubbles: true } )
			);
		} );
		request.remove();
		expect( sentTo( 'ask' ).at( -1 )[ 0 ] ).toBe( 'request:r1' );
		answerCommand( 'ask', {
			result: {
				subject: 'request',
				url: '/foo',
				duration_ms: 50,
				status_code: 200,
				env: {},
				flame: { top_level: [] },
				entries: [],
				entries_truncated: false,
				rule: null,
				findings: [],
				fetch: [],
				caveat: 'c',
			},
			args: sentTo( 'ask' ).at( -1 ),
		} );

		expect(
			document.querySelector( '.event-logger-performance-modal' )
		).toBeTruthy();
		const backdrop = document.querySelector(
			'.newspack-nodes-modal__backdrop'
		);
		expect( backdrop ).toBeTruthy();
		expect( backdrop.className ).toContain( 'event-logger-ask__backdrop' );
		unmount();
	} );

	it( 'renders the Ask trigger immediately before the request-detail back button', async () => {
		mockNavState.selectedSubject = {
			field: 'url',
			hash: 'a1',
			url: '/foo',
		};
		mockNavState.selectedRequest = 'r1';
		mockView = loadedView( {
			urlDetail: {
				data: {
					stats: { avg_ms: 50 },
					requests: [],
				},
				loading: false,
				error: null,
			},
			requestDetail: {
				data: { rid: 'r1', entries: [] },
				loading: false,
				error: null,
			},
		} );
		const { container, unmount } = mountDash();
		await flushEffects();
		const trigger = container.querySelector( '[data-ask-trigger]' );
		expect( trigger ).toBeTruthy();
		expect( trigger.nextElementSibling ).toBe(
			container.querySelector( '.event-logger-modal-back-button' )
		);
		unmount();
	} );

	// URL modal inline "Log this URL" affordance (spec section C).
	describe( 'Log this URL affordance', () => {
		// A URL-detail-loaded view model with the modal open on `url`.
		function urlModalView( url = '/foo' ) {
			mockNavState.selectedSubject = { field: 'url', hash: 'a1', url };
			mockNavState.selectedRequest = null;
			return loadedView( {
				urlDetail: {
					data: {
						stats: { avg_ms: 50 },
						requests: [],
					},
					loading: false,
					error: null,
				},
			} );
		}

		// @longform It waits for the ruleset. Enabled before the `dump` reply
		// lands, the button reads "Log this URL" and opens a BLANK draft — and
		// an id-less upsert matches by pattern, so saving it would replace a
		// configured rule's hooks and thresholds with nothing.
		it( 'enables "Log this URL" only once the ruleset is known', async () => {
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			const btn = container.querySelector(
				'.event-logger-rule-control button'
			);
			expect( btn ).toBeTruthy();
			expect( btn.disabled ).toBe( true );

			answerCommand( RULES_DUMP, { result: { rules: [] } } );
			expect( btn.textContent ).toContain( 'Log this URL' );
			expect( btn.disabled ).toBe( false );
			unmount();
		} );

		it( 'renders the Ask trigger immediately before the rule control', async () => {
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			const trigger = container.querySelector( '[data-ask-trigger]' );
			const control = container.querySelector(
				'.event-logger-rule-control'
			);
			expect( trigger ).toBeTruthy();
			expect( trigger.nextElementSibling ).toBe( control );
			unmount();
		} );

		it( 'disables the button when the URL is unknown', async () => {
			mockView = urlModalView( 'Unknown URL' );
			const { container, unmount } = mountDash();
			await flushEffects();
			const btn = container.querySelector(
				'.event-logger-rule-control button'
			);
			expect( btn ).toBeTruthy();
			expect( btn.disabled ).toBe( true );
			unmount();
		} );

		it( 'hides the button when a request is drilled in', async () => {
			mockNavState.selectedSubject = {
				field: 'url',
				hash: 'a1',
				url: '/foo',
			};
			mockNavState.selectedRequest = 'r1';
			mockView = loadedView( {
				urlDetail: {
					data: {
						stats: { avg_ms: 50 },
						requests: [],
					},
					loading: false,
					error: null,
				},
				requestDetail: {
					data: { rid: 'r1', entries: [] },
					loading: false,
					error: null,
				},
			} );
			const { container, unmount } = mountDash();
			await flushEffects();
			expect(
				container.querySelector( '.event-logger-rule-control button' )
			).toBeNull();
			unmount();
		} );

		it( 'looks up rules on open and, when an exact rule exists, labels the button "Edit logging rule" and prefills it', async () => {
			const existing = {
				...BLANK_RULE,
				id: 'rule-1',
				pattern: '/foo?',
				action: 'log',
				hooks: [ 'template_redirect' ],
				significant_events: [],
				custom_events: [],
			};
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [ existing ] } } );
			expect( sentTo( RULES_DUMP ) ).not.toEqual( [] );
			const btn = container.querySelector(
				'.event-logger-rule-control button'
			);
			expect( btn.textContent ).toContain( 'Edit logging rule' );
			await act( async () => {
				btn.click();
			} );
			expect(
				container.querySelector( '[data-testid="rule-edit-modal"]' )
			).toBeTruthy();
			expect( globalThis.__ruleEditProps.rule ).toEqual( existing );
			unmount();
		} );

		it( 'opens a blank exact-pattern rule when none exists', async () => {
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [] } } );
			const btn = container.querySelector(
				'.event-logger-rule-control button'
			);
			expect( btn.textContent ).toContain( 'Log this URL' );
			await act( async () => {
				btn.click();
			} );
			expect( globalThis.__ruleEditProps.rule.pattern ).toBe( '/foo?' );
			expect( globalThis.__ruleEditProps.rule.action ).toBe( 'log' );
			expect( globalThis.__ruleEditProps.rule.id ).toBe( '' );
			unmount();
		} );

		it( 'reads no rule, offers none, and says why, when the dump answers rules of another shape', async () => {
			const malformed = {
				...BLANK_RULE,
				id: 'rule-7961',
				pattern: '/foo?',
				action: 'log',
				hooks: 'kea-7961',
				significant_events: [],
				custom_events: [],
			};
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [ malformed ] } } );
			const btn = container.querySelector(
				'.event-logger-rule-control button'
			);
			expect( btn.textContent ).toContain( 'Log this URL' );
			expect( btn.disabled ).toBe( true );
			expect(
				container.querySelector( '.event-logger-rule-error' )
					?.textContent
			).toBe( 'dump answered rules this editor does not read.' );
			unmount();
		} );

		it( 'says why when the dump answers no rules and an empty error', async () => {
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: null, error: '' } );
			expect(
				container.querySelector( '.event-logger-rule-error' )
					?.textContent
			).toBe( 'dump answered rules this editor does not read.' );
			unmount();
		} );

		it( 'editing an existing rule exposes onDelete: it removes and closes the editor', async () => {
			const existing = {
				...BLANK_RULE,
				id: 'r-77',
				pattern: '/foo?',
				action: 'log',
				hooks: [],
				significant_events: [],
				custom_events: [],
			};
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [ existing ] } } );
			await act( async () => {
				container
					.querySelector( '.event-logger-rule-control button' )
					.click();
			} );
			expect( typeof globalThis.__ruleEditProps.onDelete ).toBe(
				'function'
			);
			await act( async () => {
				await globalThis.__ruleEditProps.onDelete();
			} );
			expect( sentTo( RULES_DELETE ) ).toContainEqual( [ 'r-77' ] );
			answerCommand( RULES_DELETE, { result: { deleted: true } } );
			// The URL modal stays open; only the RuleEditModal closed.
			expect(
				container.querySelector( '[data-testid="rule-edit-modal"]' )
			).toBeNull();
			expect( globalThis.__ruleEditClosedThroughHandle ).toBe( true );
			unmount();
		} );

		it( 'a blank add draft gets no onDelete', async () => {
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [] } } );
			await act( async () => {
				container
					.querySelector( '.event-logger-rule-control button' )
					.click();
			} );
			expect( globalThis.__ruleEditProps.onDelete ).toBeUndefined();
			unmount();
		} );

		// A stored query is masked keys and a worker mark, neither sent by any
		// request, so the exact pattern is the path alone.
		it.each( [
			[ '/kea?page=?&rest_route=/wp/v2/posts', '/kea?' ],
			[ '/wp-cron.php?doing_wp_cron=?&cron', '/wp-cron.php?' ],
			[ '/jobs/x?reconcile', '/jobs/x?' ],
			[ 'https://kea.test/moa?x=?', '/moa?' ],
		] )( 'patterns %s on its path alone', async ( url, pattern ) => {
			mockView = urlModalView( url );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [] } } );
			await act( async () => {
				container
					.querySelector( '.event-logger-rule-control button' )
					.click();
			} );
			expect( globalThis.__ruleEditProps.rule.pattern ).toBe( pattern );
			unmount();
		} );

		it( 'saving upserts the exact rule and flips the button label without closing the URL modal', async () => {
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [] } } );
			await act( async () => {
				container
					.querySelector( '.event-logger-rule-control button' )
					.click();
			} );
			const draft = {
				id: '',
				pattern: '/foo?',
				action: 'log',
			};
			await act( async () => {
				await globalThis.__ruleEditProps.onSave( draft );
			} );
			expect( sentTo( RULES_UPSERT ) ).toContainEqual( [
				JSON.stringify( draft ),
			] );
			answerCommand( RULES_UPSERT, {
				result: { rule: { id: 'new-1', pattern: '/foo?' } },
			} );
			// The ruleset re-reads, so the label follows the SERVER.
			answerCommand( RULES_DUMP, {
				result: {
					rules: [
						{
							...BLANK_RULE,
							id: 'new-1',
							pattern: '/foo?',
							action: 'log',
							hooks: [],
							significant_events: [],
							custom_events: [],
						},
					],
				},
			} );
			// The URL modal stays open; only the RuleEditModal closed.
			expect(
				container.querySelector( '[data-testid="modal"]' )
			).toBeTruthy();
			expect(
				container.querySelector( '[data-testid="rule-edit-modal"]' )
			).toBeNull();
			expect( globalThis.__ruleEditClosedThroughHandle ).toBe( true );
			// Success = button label flips (no status banner).
			expect( container.textContent ).toContain( 'Edit logging rule' );
			unmount();
		} );

		it( 'shows an inline error and keeps the URL modal open when the upsert fails', async () => {
			mockView = urlModalView( '/foo' );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [] } } );
			await act( async () => {
				container
					.querySelector( '.event-logger-rule-control button' )
					.click();
			} );
			await act( async () => {
				await globalThis.__ruleEditProps.onSave( {
					id: '',
					pattern: '/foo?',
					action: 'log',
				} );
			} );
			// A REFUSAL is an answer; it fills the banner and closes only the
			// rule editor.
			answerCommand( RULES_UPSERT, {
				result: null,
				error: 'unparseable rule',
			} );
			expect(
				container.querySelector( '[data-testid="modal"]' )
			).toBeTruthy();
			expect(
				container.querySelector( '.event-logger-rule-error' )
			).toBeTruthy();
			expect(
				container.querySelector( '.event-logger-rule-error' ).className
			).toBe( 'event-logger-rule-error newspack-nodes-status is-error' );
			unmount();
		} );
	} );
	// @longform A rid found by search carries its own record. Gating the modal
	// on the URL slice would make a found request render NOTHING when that URL
	// has no stats to answer with — and leave the rid selected, so the next URL
	// the operator opens renders the stale request instead of itself.
	describe( 'a found request does not wait on the URL slice', () => {
		it( 'opens the request detail when only the URL slice is missing', async () => {
			mockNavState.selectedSubject = {
				field: 'url',
				hash: '905b81442680',
				url: 'https://weeklygazette.example/jobs/filmtimes/import-film-times',
			};
			mockNavState.selectedRequest = 'bki3lhqsa3bkfvp63qw1ws1k2qx9sxp0';
			mockView = loadedView( {
				urlDetail: { data: null, loading: false, error: null },
				requestDetail: {
					data: {
						rid: 'bki3lhqsa3bkfvp63qw1ws1k2qx9sxp0',
						entries: [],
					},
					loading: false,
					error: null,
				},
			} );
			const { container, unmount } = mountDash();
			await flushEffects();
			expect(
				container.querySelector(
					'[data-testid="window-request-detail"]'
				)
			).toBeTruthy();
			unmount();
		} );

		// Back out of that request and the URL pane has nothing to show — but
		// the modal must stay up, or the operator is left on a paused dashboard
		// with the selection still set and no close button to clear it.
		it( 'keeps the modal up when the request is closed and a URL slice never came', async () => {
			mockNavState.selectedSubject = {
				field: 'url',
				hash: '905b81442680',
				url: 'https://weeklygazette.example/jobs/filmtimes/import-film-times',
			};
			mockNavState.selectedRequest = null;
			// A REFUSAL, distinct from the empty default: the URL pane must say
			// so inside a modal that is still there to be closed.
			mockView = loadedView( {
				urlDetail: {
					data: null,
					loading: false,
					error: 'no stats for this url',
				},
			} );
			const { container, unmount } = mountDash();
			await flushEffects();
			expect(
				container.querySelector( '[data-testid="modal"]' )
			).toBeTruthy();
			expect( container.textContent ).toContain(
				'no stats for this url'
			);
			unmount();
		} );

		it( 'drops the open request when another URL is selected', async () => {
			mockNavState.selectedRequest = 'bki3lhqsa3bkfvp63qw1ws1k2qx9sxp0';
			mockView = loadedView();
			const { unmount } = mountDash();
			await flushEffects();
			act( () =>
				globalThis.__urlTableProps.onSelect( {
					hash: 'fac69dee1c14',
					url: 'https://community.example/heron/MovieTimes',
				} )
			);
			expect( mockNavState.selectRequest ).toHaveBeenCalledWith( null );
			expect( mockNavState.selectSubject ).toHaveBeenCalledWith( {
				field: 'url',
				hash: 'fac69dee1c14',
				url: 'https://community.example/heron/MovieTimes',
			} );
			unmount();
		} );
	} );

	describe( 'pages and their shapes', () => {
		/** A page of one shape, as a `urls` row. */
		const HIHI = {
			page_hash: '0b9d3e6a5172',
			page: 'hoiho-5172.example/hihi-5172/',
			server: 'hoiho-5172.example',
			shapes: 1,
			hash: 'f1e2d3c45172',
			count: 17,
		};
		it( "titles a one-shape page's window, and its rule, by the URL dump_url names", async () => {
			mockNavState.selectedSubject = { field: 'url', hash: HIHI.hash };
			mockView = loadedView( {
				urlDetail: {
					data: {
						stats: {
							hash: 'f1e2d3c45172',
							avg_ms: 50,
							url: 'https://hoiho-5172.example/Hihi-5172/?kaka=?',
						},
						requests: [],
					},
					loading: false,
					error: null,
				},
			} );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [] } } );

			const modal = container.querySelector( '[data-testid="modal"]' );
			expect( modal.querySelector( 'h2' ).textContent ).toBe(
				'https://hoiho-5172.example/Hihi-5172/?kaka=?'
			);
			const btn = container.querySelector(
				'.event-logger-rule-control button'
			);
			expect( btn.disabled ).toBe( false );
			act( () => btn.click() );
			expect( globalThis.__ruleEditProps.rule.pattern ).toBe(
				'/Hihi-5172/?'
			);
			unmount();
		} );

		it( 'does not name a one-shape page by another URL the window last answered', async () => {
			mockNavState.selectedSubject = { field: 'url', hash: HIHI.hash };
			mockView = loadedView( {
				urlDetail: {
					data: {
						stats: {
							hash: '77aa00bb5172',
							url: 'https://hoiho-5172.example/kea-5172/',
						},
						requests: [],
					},
					loading: false,
					error: null,
				},
			} );
			const { container, unmount } = mountDash();
			await flushEffects();
			answerCommand( RULES_DUMP, { result: { rules: [] } } );

			const modal = container.querySelector( '[data-testid="modal"]' );
			expect( modal.querySelector( 'h2' ).textContent ).toBe( '' );
			expect(
				container.querySelector( '.event-logger-rule-control button' )
					.disabled
			).toBe( true );
			unmount();
		} );
	} );

	describe( 'a page window', () => {
		/** A page of three shapes on `hoiho-6610.example`, as `urls` lists it. */
		const TAKAHE = {
			page_hash: 'd00dfeed6610',
			page: 'hoiho-6610.example/takahe-6610/',
			server: 'hoiho-6610.example',
			shapes: 3,
			hash: null,
			url: 'https://hoiho-6610.example/takahe-6610/',
			count: 88,
		};
		const TAKAHE_SUBJECT = {
			field: 'page',
			hash: 'd00dfeed6610',
			url: 'https://hoiho-6610.example/takahe-6610/',
		};
		const param = ( name ) =>
			new URLSearchParams( window.location.search ).get( name );
		const linkTo = ( query ) =>
			window.history.replaceState(
				null,
				'',
				`/wp-admin/admin.php?page=perf&${ query }`
			);
		const pageView = ( filter = [] ) =>
			loadedView( {
				urls: {
					data: [ TAKAHE ],
					rows: 1,
					filters: { filter, bucket: '' },
					loading: false,
					error: null,
				},
				urlDetail: {
					data: { stats: { count: 88 }, requests: [] },
					loading: false,
					error: null,
				},
			} );
		const facts = ( container ) =>
			JSON.parse(
				container.querySelector( '#newspack-nodes-page-facts' )
					.textContent
			);

		it( "opens a page of several shapes as its page, less the table's page chips", async () => {
			mockRealNavigation = true;
			mockView = pageView( [
				'page=d00dfeed6610',
				'url=0ddba11c6610',
				'method=PATCH',
			] );
			const { container, unmount } = mountDash();
			await flushEffects();

			await act( async () => {
				globalThis.__urlTableProps.onSelect( TAKAHE );
			} );
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( TAKAHE_SUBJECT );
			expect( globalThis.__urlTableProps.selectedSubject ).toEqual(
				TAKAHE_SUBJECT
			);
			expect( graphOpts().detailChart.chips ).toEqual( [
				'url=0ddba11c6610',
				'method=PATCH',
			] );
			expect(
				container
					.querySelector( '[data-testid="window-url-detail"]' )
					.parentElement.getAttribute( 'data-ask' )
			).toBe( `page:${ TAKAHE_SUBJECT.hash }` );
			expect(
				container.querySelector( '[data-testid="modal"] h2' )
					.textContent
			).toBe( 'https://hoiho-6610.example/takahe-6610/' );
			expect( facts( container ).surface ).toBe( 'page' );
			expect( facts( container ).page ).toEqual( {
				hash: 'd00dfeed6610',
				url: 'https://hoiho-6610.example/takahe-6610/',
			} );
			expect( param( 'page_hash' ) ).toBe( 'd00dfeed6610' );
			expect( param( 'url' ) ).toBeNull();
			expect( param( 'page' ) ).toBe( 'perf' );
			unmount();
		} );

		it( 'drops ?page_hash= when the page window closes', async () => {
			mockRealNavigation = true;
			mockView = pageView();
			const { unmount } = mountDash();
			await flushEffects();
			await act( async () => {
				globalThis.__urlTableProps.onSelect( TAKAHE );
			} );
			await flushEffects();
			expect( param( 'page_hash' ) ).toBe( 'd00dfeed6610' );

			act( () => globalThis.__windowProps.onClose() );
			await flushEffects();

			expect( graphOpts().selectedSubject ).toBeNull();
			expect( window.location.search ).toBe( '?page=perf' );
			unmount();
		} );

		it( 'restores a linked page window from the loaded rows, its URL chips kept', async () => {
			mockRealNavigation = true;
			linkTo( 'page_hash=d00dfeed6610&url_chip=url%3D0ddba11c6611' );
			mockView = pageView();
			const { unmount } = mountDash();
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( TAKAHE_SUBJECT );
			expect( graphOpts().detailChart.chips ).toEqual( [
				'url=0ddba11c6611',
			] );
			expect( param( 'page_hash' ) ).toBe( 'd00dfeed6610' );
			unmount();
		} );

		it( 'asks dump_url --page= for a linked page off the loaded rows', async () => {
			mockRealNavigation = true;
			linkTo( 'page_hash=d00dfeed6612' );
			mockView = pageView();
			const { unmount } = mountDash();
			await flushEffects();

			expect( sentTo( DEEP_URL ) ).toEqual( [
				[ '--page=d00dfeed6612' ],
			] );
			expect( graphOpts().selectedSubject ).toBeNull();

			answerCommand( DEEP_URL, {
				result: dumpedUrl( {
					hash: 'd00dfeed6612',
					url: 'https://hoiho-6610.example/weka-6612/',
				} ),
				args: [ '--page=d00dfeed6612' ],
			} );
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( {
				field: 'page',
				hash: 'd00dfeed6612',
				url: 'https://hoiho-6610.example/weka-6612/',
			} );
			expect( param( 'page_hash' ) ).toBe( 'd00dfeed6612' );
			expect( param( 'url' ) ).toBeNull();
			unmount();
		} );

		it( 'restores a request linked under a page window inside that page window', async () => {
			mockRealNavigation = true;
			linkTo( 'page_hash=d00dfeed6610&request=takahe6610rid' );
			mockView = pageView();
			const { unmount } = mountDash();
			await flushEffects();

			expect( sentTo( DEEP_REQUEST ) ).toContainEqual( [
				'takahe6610rid',
			] );
			answerCommand( DEEP_REQUEST, {
				result: { rid: 'takahe6610rid', url_hash: '0ddba11c6611' },
				args: [ 'takahe6610rid' ],
			} );
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( TAKAHE_SUBJECT );
			expect( graphOpts().selectedRequest ).toBe( 'takahe6610rid' );
			expect( param( 'page_hash' ) ).toBe( 'd00dfeed6610' );
			expect( param( 'url' ) ).toBeNull();
			expect( param( 'request' ) ).toBe( 'takahe6610rid' );

			act( () =>
				document
					.querySelector( '.event-logger-modal-back-button' )
					.click()
			);
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( TAKAHE_SUBJECT );
			expect( graphOpts().selectedRequest ).toBeNull();
			expect( param( 'page_hash' ) ).toBe( 'd00dfeed6610' );
			expect( param( 'request' ) ).toBeNull();
			unmount();
		} );

		it( 'titles a linked page the loaded rows lack when its linked request opens', async () => {
			mockRealNavigation = true;
			linkTo( 'page_hash=d00dfeed6614&request=weka6614rid' );
			mockView = pageView();
			const { unmount } = mountDash();
			await flushEffects();

			answerCommand( DEEP_REQUEST, {
				result: { rid: 'weka6614rid', url_hash: '0ddba11c6615' },
				args: [ 'weka6614rid' ],
			} );
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( {
				field: 'page',
				hash: 'd00dfeed6614',
				url: 'Unknown URL',
			} );
			expect( sentTo( LOOKUP ) ).toEqual( [ [ '--page=d00dfeed6614' ] ] );

			answerCommand( LOOKUP, {
				result: dumpedUrl( {
					url: 'https://hoiho-6610.example/weka/',
				} ),
				args: [ '--page=d00dfeed6614' ],
			} );
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( {
				field: 'page',
				hash: 'd00dfeed6614',
				url: 'https://hoiho-6610.example/weka/',
			} );
			expect( param( 'page_hash' ) ).toBe( 'd00dfeed6614' );
			unmount();
		} );

		// @longform The reply's address names what it answers; its echoed
		// args are the server's spelling of the question, and a resolver
		// keyed on them drops a reply the server spelled another way.
		it( 'takes a linked page from the reply its subject names, whatever it echoes', async () => {
			mockRealNavigation = true;
			linkTo( 'page_hash=d00dfeed6613' );
			mockView = pageView();
			const { unmount } = mountDash();
			await flushEffects();

			answerCommand( DEEP_URL, {
				result: dumpedUrl( { url: 'https://hoiho-6610.example/kea/' } ),
				subject: '--url=d00dfeed6613',
			} );
			await flushEffects();
			expect( graphOpts().selectedSubject ).toBeNull();

			answerCommand( DEEP_URL, {
				result: dumpedUrl( { url: 'https://hoiho-6610.example/kea/' } ),
				subject: '--page=d00dfeed6613',
			} );
			await flushEffects();

			expect( graphOpts().selectedSubject ).toEqual( {
				field: 'page',
				hash: 'd00dfeed6613',
				url: 'https://hoiho-6610.example/kea/',
			} );
			unmount();
		} );
	} );

	describe( 'a URL of one request', () => {
		const KIWI = 'c1a7e0f45108';
		const KIWI_URL = 'https://hoiho-5108.example/Kiwi-5108/?toroa=?';

		/**
		 * A loaded view whose URL window answered `requests` for KIWI.
		 *
		 * @param {Object[]} requests The rows its `dump_url` listed.
		 * @param {number}   [count]  The requests its stats count.
		 * @return {Object} The view model.
		 */
		const answered = ( requests, count = requests.length ) =>
			loadedView( {
				urlDetail: {
					data: {
						stats: { hash: KIWI, url: KIWI_URL, count },
						requests,
					},
					loading: false,
					error: null,
				},
			} );

		/**
		 * Click the table's row for KIWI, then render the selection it made.
		 *
		 * @param {Function} rerender The mount's rerender.
		 * @param {number}   count    The row's request count.
		 */
		const clickRow = async ( rerender, count ) => {
			act( () =>
				globalThis.__urlTableProps.onSelect( {
					hash: KIWI,
					url: KIWI_URL,
					count,
				} )
			);
			await act( async () => rerender( dashboard() ) );
			await flushEffects();
		};

		it( 'opens the request detail of a one-request row by its rid', async () => {
			mockView = answered( [ { rid: 'kiwi5108rid', status: 200 } ] );
			const { rerender, unmount } = mountDash();
			await flushEffects();

			await clickRow( rerender, 1 );

			expect( mockNavState.selectSubject ).toHaveBeenCalledWith(
				expect.objectContaining( { hash: KIWI } )
			);
			expect( mockNavState.selectRequest ).toHaveBeenLastCalledWith(
				'kiwi5108rid'
			);
			unmount();
		} );

		it( 'paints no URL window before a one-request row opens its request', async () => {
			mockView = loadedView();
			const { container, rerender, unmount } = mountDash();
			await flushEffects();

			await clickRow( rerender, 1 );
			expect( mockNavState.selectedSubject.hash ).toBe( KIWI );
			expect(
				container.querySelector( '[data-testid="modal"]' )
			).toBeNull();

			mockView = answered( [ { rid: 'kiwi5108rid', status: 200 } ] );
			await act( async () => rerender( dashboard() ) );
			await flushEffects();
			expect( mockNavState.selectedRequest ).toBe( 'kiwi5108rid' );
			await act( async () => rerender( dashboard() ) );
			expect(
				container.querySelector( '[data-testid="window-url-detail"]' )
			).toBeNull();
			expect( container.textContent ).toContain( 'Loading request' );
			unmount();
		} );

		it( "holds a one-request row's window past the last window's error", async () => {
			mockView = loadedView( {
				urlDetail: {
					data: null,
					loading: false,
					error: 'moa7731 stats will not open',
				},
			} );
			const { container, rerender, unmount } = mountDash();
			await flushEffects();

			await clickRow( rerender, 1 );
			expect(
				container.querySelector( '[data-testid="modal"]' )
			).toBeNull();

			mockView = answered( [ { rid: 'kiwi5108rid', status: 200 } ] );
			await act( async () => rerender( dashboard() ) );
			await flushEffects();
			expect( mockNavState.selectedRequest ).toBe( 'kiwi5108rid' );
			await act( async () => rerender( dashboard() ) );
			expect(
				container.querySelector( '[data-testid="window-url-detail"]' )
			).toBeNull();
			unmount();
		} );

		it( 'paints the URL window when its dump_url refuses', async () => {
			mockView = loadedView();
			const { container, rerender, unmount } = mountDash();
			await flushEffects();
			await clickRow( rerender, 1 );

			mockView = loadedView( {
				urlDetail: {
					data: null,
					loading: false,
					error: 'kiwi5108 stats will not open',
				},
			} );
			await act( async () => rerender( dashboard() ) );
			await flushEffects();

			expect( container.textContent ).toContain(
				'Could not load this URL: kiwi5108 stats will not open'
			);
			unmount();
		} );

		it( 'marks the clicked row busy while held, and clears it once the request opens', async () => {
			mockView = loadedView();
			const { rerender, unmount } = mountDash();
			await flushEffects();
			expect( globalThis.__urlTableProps.busy ).toBeNull();

			await clickRow( rerender, 1 );
			expect( globalThis.__urlTableProps.busy ).toMatchObject( {
				field: 'url',
				hash: KIWI,
			} );

			mockView = answered( [ { rid: 'kiwi5108rid', status: 200 } ] );
			await act( async () => rerender( dashboard() ) );
			await flushEffects();
			await act( async () => rerender( dashboard() ) );
			expect( mockNavState.selectedRequest ).toBe( 'kiwi5108rid' );
			expect( globalThis.__urlTableProps.busy ).toBeNull();
			unmount();
		} );

		it( 'holds the click on Escape alone, listening for no press', async () => {
			mockRealNavigation = true;
			mockView = loadedView();
			const { unmount } = mountDash();
			await flushEffects();
			const listen = jest.spyOn( document, 'addEventListener' );
			act( () =>
				globalThis.__urlTableProps.onSelect( {
					hash: KIWI,
					url: KIWI_URL,
					count: 1,
				} )
			);
			await flushEffects();
			expect( globalThis.__urlTableProps.busy ).not.toBeNull();
			const events = listen.mock.calls.map( ( [ type ] ) => type );
			listen.mockRestore();
			expect( events ).toContain( 'keydown' );
			expect( events ).not.toContain( 'mousedown' );
			unmount();
		} );

		it( 'cancels the hold on Escape, and the link with it', async () => {
			mockRealNavigation = true;
			mockView = loadedView();
			const { container, unmount } = mountDash();
			await flushEffects();
			act( () =>
				globalThis.__urlTableProps.onSelect( {
					hash: KIWI,
					url: KIWI_URL,
					count: 1,
				} )
			);
			await flushEffects();
			expect( globalThis.__urlTableProps.busy ).toMatchObject( {
				field: 'url',
				hash: KIWI,
			} );
			expect(
				new URLSearchParams( window.location.search ).get( 'url' )
			).toBe( KIWI );

			act( () => {
				document.dispatchEvent(
					new window.KeyboardEvent( 'keydown', {
						key: 'Escape',
						bubbles: true,
					} )
				);
			} );
			await flushEffects();

			expect( globalThis.__urlTableProps.busy ).toBeNull();
			expect(
				new URLSearchParams( window.location.search ).get( 'url' )
			).toBeNull();
			mockView = answered( [ { rid: 'kiwi5108rid', status: 200 } ] );
			await flushEffects();
			expect(
				container.querySelector( '[data-testid="modal"]' )
			).toBeNull();
			unmount();
		} );

		it( 'paints the URL window when the answer counts more than the row did', async () => {
			mockView = loadedView();
			const { container, rerender, unmount } = mountDash();
			await flushEffects();
			await clickRow( rerender, 1 );

			mockView = answered( [ { rid: 'kiwi5108new', status: 200 } ], 7 );
			await act( async () => rerender( dashboard() ) );
			await flushEffects();

			expect( mockNavState.selectRequest ).not.toHaveBeenCalledWith(
				'kiwi5108new'
			);
			expect(
				container.querySelector( '[data-testid="window-url-detail"]' )
			).toBeTruthy();
			unmount();
		} );

		it( 'opens the URL window of a row of two requests', async () => {
			mockView = answered( [
				{ rid: 'kiwi5108one', status: 200 },
				{ rid: 'kiwi5108two', status: 200 },
			] );
			const { rerender, unmount } = mountDash();
			await flushEffects();

			await clickRow( rerender, 2 );

			expect( mockNavState.selectedSubject.hash ).toBe( KIWI );
			expect( mockNavState.selectRequest ).not.toHaveBeenCalledWith(
				'kiwi5108one'
			);
			expect( mockNavState.selectedRequest ).toBeNull();
			unmount();
		} );

		it( 'stays on the URL window when its one request comes back as none', async () => {
			mockView = answered( [] );
			const { container, rerender, unmount } = mountDash();
			await flushEffects();

			await clickRow( rerender, 1 );

			expect( mockNavState.selectedRequest ).toBeNull();
			expect(
				container.querySelector( '[data-testid="window-url-detail"]' )
			).toBeTruthy();
			unmount();
		} );
	} );
} );
