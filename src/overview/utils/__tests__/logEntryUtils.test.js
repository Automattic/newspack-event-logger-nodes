/**
 * Tests for logEntryUtils — the indent-and-collapse engine that turns
 * a flat list of log entries into the nested view in the request log
 * dashboard.
 *
 * Three exports:
 *   - formatDots(n)              — string of bullets grouped in threes
 *   - computeIndentedEntries(es) — adds indent + pairId + gap placeholders
 *   - computeVisibleEntries     — folds collapsed pairs into merged rows
 *   - getAncestorPairIds       — set of pair ids that must be expanded
 */

import fs from 'fs';
import path from 'path';
import {
	formatDots,
	formatFullTimestamp,
	hasPair,
	isEmptyPairComplete,
	isEmptyPairStart,
	computeIndentedEntries,
	computeVisibleEntries,
	getAncestorPairIds,
	isFoldablePairStart,
	isRequestTerminal,
	spliceFoldedSpans,
	structuredValue,
	prettyJson,
	formatBody,
} from '../logEntryUtils';

describe( 'isFoldablePairStart', () => {
	it( 'is false for the outermost pair, which is the request itself', () => {
		expect( isFoldablePairStart( 'process (start)' ) ).toBe( false );
	} );

	it( 'is true for any other pair start', () => {
		expect( isFoldablePairStart( 'db (start)' ) ).toBe( true );
		expect( isFoldablePairStart( 'render (start)' ) ).toBe( true );
	} );

	it( 'is true for a base name that merely begins with "process"', () => {
		// A startsWith( 'process ' ) spelling excluded this from Unfold All
		// while the table still drew it foldable and toggled it on click.
		expect( isFoldablePairStart( 'process queue (start)' ) ).toBe( true );
	} );

	it( 'is false for anything that is not a pair start', () => {
		expect( isFoldablePairStart( 'db (complete)' ) ).toBe( false );
		expect( isFoldablePairStart( 'plain message' ) ).toBe( false );
		expect( isFoldablePairStart( '' ) ).toBe( false );
		expect( isFoldablePairStart( undefined ) ).toBe( false );
	} );
} );

describe( 'formatFullTimestamp', () => {
	it( 'renders HH:MM:SS with the hundredths of the timestamp', () => {
		expect( formatFullTimestamp( 1700000000.42 ) ).toMatch(
			/^\d{2}:\d{2}:\d{2}\.42$/
		);
	} );

	it( 'is empty for a missing timestamp, not the epoch', () => {
		expect( formatFullTimestamp( 0 ) ).toBe( '' );
		expect( formatFullTimestamp( undefined ) ).toBe( '' );
	} );

	it( 'rounds the clock and the hundredths as one instant', () => {
		// .996 rounds up into the next second; both parts must say so.
		const ts = Date.UTC( 2026, 9, 6, 17, 42, 9 ) / 1000 + 0.996;
		expect( formatFullTimestamp( ts ) ).toBe( '10:42:10.00' );
	} );
} );

describe( 'hasPair', () => {
	it( 'is true for any pairId, including the falsy zero', () => {
		expect( hasPair( { pairId: 0 } ) ).toBe( true );
		expect( hasPair( { pairId: 37 } ) ).toBe( true );
	} );

	it( 'is false when the entry does not belong to a pair', () => {
		expect( hasPair( { pairId: null } ) ).toBe( false );
		expect( hasPair( {} ) ).toBe( false );
	} );
} );

describe( 'isEmptyPairStart', () => {
	const start = { k: 'db (start)', pairId: 37 };
	const complete = { k: 'db (complete)', pairId: 37 };

	it( 'is true for a start its own complete immediately follows', () => {
		expect( isEmptyPairStart( [ start, complete ], 0 ) ).toBe( true );
	} );

	it( 'is false once the pair holds a child', () => {
		const child = { k: 'query', pairId: 37 };
		expect( isEmptyPairStart( [ start, child, complete ], 0 ) ).toBe(
			false
		);
	} );

	it( 'is false for a leaf that merely inherits the enclosing pairId', () => {
		// A leaf carries its parent's pairId, so "next is my complete" alone
		// would call the row before a complete an empty pair start.
		const child = { k: 'query', pairId: 37 };
		expect( isEmptyPairStart( [ start, child, complete ], 1 ) ).toBe(
			false
		);
	} );

	it( 'is true when only gap placeholders separate it from its complete', () => {
		// The ruler's dot and timestamp rows are filler, not children: a pair
		// that spans a gap still has nothing inside it to unfold to.
		const gap = { k: '', pairId: 37, isPlaceholder: true };
		expect( isEmptyPairStart( [ start, gap, gap, complete ], 0 ) ).toBe(
			true
		);
	} );

	it( 'is false when a real child hides among the placeholders', () => {
		const gap = { k: '', pairId: 37, isPlaceholder: true };
		const child = { k: 'query', pairId: 37 };
		expect(
			isEmptyPairStart( [ start, gap, child, gap, complete ], 0 )
		).toBe( false );
	} );

	it( 'is false when the next row only mentions (complete) mid-keyword', () => {
		const leaf = { k: 'render (complete) (truncated)', pairId: 37 };
		expect( isEmptyPairStart( [ start, leaf, complete ], 0 ) ).toBe(
			false
		);
	} );

	it( 'is false for an unpaired row and past the end of the list', () => {
		expect( isEmptyPairStart( [ { k: 'note', pairId: null } ], 0 ) ).toBe(
			false
		);
		expect( isEmptyPairStart( [ start ], 0 ) ).toBe( false );
	} );
} );

describe( 'isEmptyPairComplete', () => {
	const start = { k: 'db (start)', pairId: 37 };
	const complete = { k: 'db (complete)', pairId: 37 };
	const gap = { k: '', pairId: 37, isPlaceholder: true };

	it( 'closes an empty pair across the placeholders between the halves', () => {
		expect( isEmptyPairComplete( [ start, gap, complete ], 2 ) ).toBe(
			true
		);
		expect( isEmptyPairComplete( [ start, complete ], 1 ) ).toBe( true );
	} );

	it( 'is false once the pair holds a child, and for the start itself', () => {
		const child = { k: 'query', pairId: 37 };
		expect( isEmptyPairComplete( [ start, child, complete ], 2 ) ).toBe(
			false
		);
		expect( isEmptyPairComplete( [ start, complete ], 0 ) ).toBe( false );
	} );

	it( 'is false for a complete with nothing before it', () => {
		expect( isEmptyPairComplete( [ complete ], 0 ) ).toBe( false );
	} );
} );

describe( 'a folded span row', () => {
	it( 'keeps the key and label the span was logged with', () => {
		// The tree names the node `key: label` to merge by it. The rows are
		// the entry's own two fields, the label on the start as on any pair.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			count: 0,
			value: 500,
			t: 0,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 500,
					t: 0,
					children: [
						{
							name: 'the_content hook: wp_trim_excerpt',
							k: 'the_content hook',
							l: 'wp_trim_excerpt',
							count: 5,
							merged: true,
							value: 10.331,
							t: 5,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'entries (aggregated)', ts: 1000.01, m: '9 merged' },
			{ n: 3, k: 'process (complete)', ts: 1000.5 },
		];
		const rows = spliceFoldedSpans( stored, flame ).filter(
			( e ) => e.fromFold
		);

		expect( rows.map( ( e ) => [ e.k, e.l ] ) ).toEqual( [
			[ 'the_content hook (start)', 'wp_trim_excerpt' ],
			[ 'the_content hook (complete)', undefined ],
		] );
	} );

	it( 'gives a node restored without a key no rows, and keeps its children', () => {
		// `Flame_Fold::flatten()` omits `k` and `l` from a node restored
		// without them; it has no base to pair on.
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 700,
					t: 0,
					children: [
						{
							name: 'pre_render: legacy',
							count: 2,
							merged: true,
							value: 312.5,
							t: 40.25,
							children: [
								{
									name: 'wp_query',
									k: 'wp_query',
									l: '',
									count: 3,
									merged: true,
									value: 81.75,
									t: 52.5,
									children: [],
								},
							],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 2000 },
			{ n: 2, k: 'entries (aggregated)', ts: 2000.01 },
			{ n: 7000, k: 'process (complete)', ts: 2000.7 },
		];

		const rows = spliceFoldedSpans( stored, flame ).filter(
			( e ) => e.fromFold
		);

		expect( rows.map( ( e ) => e.k ) ).toEqual( [
			'wp_query (start)',
			'wp_query (complete)',
		] );
	} );

	it( 'numbers and stamps a folded pair from its first start and its last end', () => {
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'http: wp_remote_post',
							k: 'http',
							l: 'wp_remote_post',
							count: 3,
							merged: true,
							value: 410.7,
							t: 120.5,
							n: 4411,
							t_end: 733.25,
							n_end: 4988,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'entries (aggregated)', ts: 1000.01 },
			{ n: 5000, k: 'process (complete)', ts: 1000.9 },
		];

		const rows = spliceFoldedSpans( stored, flame ).filter(
			( e ) => e.fromFold
		);

		expect( rows.map( ( e ) => [ e.k, e.n ] ) ).toEqual( [
			[ 'http (start)', 4411 ],
			[ 'http (complete)', 4988 ],
		] );
		expect( rows[ 0 ].ts ).toBeCloseTo( 1000.1205, 6 );
		// A merged node's last end has no place in the sequence: it rides
		// beside the row for the time cell, and stays off the ruler.
		expect( rows[ 1 ].ts ).toBe( 0 );
		expect( rows[ 1 ].endTs ).toBeCloseTo( 1000.73325, 6 );
	} );

	it( 'rules a single folded instance from where it ended', () => {
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'http: wp_remote_post',
							k: 'http',
							l: 'wp_remote_post',
							count: 1,
							merged: false,
							value: 410.7,
							t: 120.5,
							n: 4411,
							t_end: 531.2,
							n_end: 4412,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'entries (aggregated)', ts: 1000.01 },
			{ n: 5000, k: 'process (complete)', ts: 1000.9 },
		];

		const complete = spliceFoldedSpans( stored, flame ).find(
			( e ) => e.fromFold && 'http (complete)' === e.k
		);

		expect( complete.ts ).toBeCloseTo( 1000.5312, 6 );
	} );

	it( 'leaves a folded pair unnumbered and unstamped where the tree says nothing', () => {
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'save',
							k: 'save',
							l: '',
							count: 2,
							merged: true,
							value: 12,
							t: 40,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'entries (aggregated)', ts: 1000.01 },
			{ n: 9, k: 'process (complete)', ts: 1000.9 },
		];

		const complete = spliceFoldedSpans( stored, flame ).find(
			( e ) => e.fromFold && 'save (complete)' === e.k
		);

		expect( complete.n ).toBe( '' );
		expect( complete.ts ).toBe( 0 );
	} );

	it( 'never repeats a number or time a kept row already shows', () => {
		// The fold replays the kept head and folds the kept tail as it comes,
		// so a node's first start or last end can be a row still on screen.
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'hook: init',
							k: 'hook',
							l: 'init',
							count: 3,
							merged: true,
							value: 30,
							t: 5,
							n: 2,
							t_end: 880,
							n_end: 98,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'hook (start)', l: 'init', ts: 1000.005 },
			{ n: 3, k: 'hook (complete)', ts: 1000.01, duration_ms: 5 },
			{ n: 4, k: 'entries (aggregated)', ts: 1000.02 },
			{ n: 97, k: 'hook (start)', l: 'init', ts: 1000.87 },
			{ n: 98, k: 'hook (complete)', ts: 1000.88, duration_ms: 10 },
			{ n: 99, k: 'process (complete)', ts: 1000.9 },
		];

		const rows = spliceFoldedSpans( stored, flame ).filter(
			( e ) => e.fromFold
		);

		expect( rows.map( ( e ) => [ e.k, e.n, e.ts ] ) ).toEqual( [
			[ 'hook (start)', '', 0 ],
			[ 'hook (complete)', '', 0 ],
		] );
	} );

	it( 'numbers a folded row whose number a nested render reused', () => {
		// A nested render restarts n, so a kept row sharing the number and
		// keyword but not the time is some other entry.
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'sql: q',
							k: 'sql',
							l: 'q',
							count: 2,
							merged: true,
							value: 8,
							t: 300,
							n: 12,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 12, k: 'sql (start)', l: 'q', ts: 1000.02 },
			{ n: 13, k: 'sql (complete)', ts: 1000.021, duration_ms: 1 },
			{ n: 14, k: 'entries (aggregated)', ts: 1000.03 },
			{ n: 99, k: 'process (complete)', ts: 1000.9 },
		];

		const start = spliceFoldedSpans( stored, flame ).find(
			( e ) => e.fromFold && 'sql (start)' === e.k
		);

		expect( start.n ).toBe( 12 );
		expect( start.ts ).toBeCloseTo( 1000.3, 6 );
	} );

	it( 'shows the statements a merged query node ran, worst first', () => {
		// The fold ate the entries; the shape table is what is left of them.
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					value: 900,
					t: 0,
					children: [
						{
							name: 'sql: WP_Query->get_posts',
							k: 'sql',
							l: 'WP_Query->get_posts',
							count: 4,
							merged: true,
							value: 14,
							t: 5,
							children: [],
							shapes: {
								'SELECT * FROM wp_posts WHERE ID = ?': [
									3, 11,
								],
								'SELECT * FROM wp_postmeta WHERE post_id IN (?)':
									[ 1, 3 ],
							},
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'entries (aggregated)', ts: 1000.01 },
			{ n: 3, k: 'process (complete)', ts: 1000.9 },
		];

		const body = spliceFoldedSpans( stored, flame ).find(
			( e ) => 'sql (complete)' === e.k
		).m;

		expect( body.split( '\n\n' ) ).toEqual( [
			'4 merged',
			'3× 11.0ms  SELECT * FROM wp_posts WHERE ID = ?',
			'1× 3.0ms  SELECT * FROM wp_postmeta WHERE post_id IN (?)',
		] );
	} );

	it( 'says which population the statements are of when the row shows fewer', () => {
		// The table counts every instance; the header counts the ones with no
		// row of their own, and a kept row makes those two numbers differ.
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					value: 900,
					t: 0,
					children: [
						{
							name: 'sql: q',
							k: 'sql',
							l: 'q',
							count: 4,
							merged: true,
							value: 14,
							t: 5,
							children: [],
							shapes: { 'SELECT ?': [ 4, 14 ] },
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'sql (start)', l: 'q', ts: 1000.001 },
			{ n: 3, k: 'entries (aggregated)', ts: 1000.01 },
			{ n: 4, k: 'sql (complete)', ts: 1000.02, duration_ms: 3 },
			{ n: 5, k: 'process (complete)', ts: 1000.9 },
		];

		const body = spliceFoldedSpans( stored, flame ).find(
			( e ) => e.fromFold && 'sql (complete)' === e.k
		).m;

		// One instance shows as its own kept pair and one is the open frame.
		expect( body.split( '\n' )[ 0 ] ).toBe( '2 merged, of 4 in all' );
	} );

	it( 'numbers each stored row by its place in the record, before rows go in', () => {
		// A nested render repeats n; the rows spliced in were never stored.
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					value: 500,
					t: 0,
					children: [
						{
							name: 'q',
							k: 'q',
							count: 3,
							merged: true,
							value: 9,
							t: 5,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 1, k: 'gyrobase (start)', ts: 1000 },
			{ n: 2, k: 'entries (aggregated)', ts: 1000.01 },
			{ n: 2, k: 'process (complete)', ts: 1000.5 },
		];

		const out = spliceFoldedSpans( stored, flame );

		expect( out.some( ( e ) => e.fromFold ) ).toBe( true );
		expect(
			out.filter( ( e ) => ! e.fromFold ).map( ( e ) => [ e.k, e.i ] )
		).toEqual( stored.map( ( e, i ) => [ e.k, i ] ) );
		expect(
			out
				.filter( ( e ) => e.fromFold )
				.every( ( e ) => undefined === e.i )
		).toBe( true );
	} );
} );

describe( 'a kept close in the tail', () => {
	it( 'frames the tail rows that arrived before it', () => {
		// The builder emits a head span's close where it arrived, after the
		// rows logged inside the span, so those rows nest inside it.
		const flame = {
			name: 'request',
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 872,
					t: 0,
					children: [
						{
							name: 'template_redirect hook',
							k: 'template_redirect hook',
							l: '',
							count: 1,
							value: 870,
							t: 2,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 3000 },
			{ n: 2, k: 'template_redirect hook (start)', ts: 3000.002 },
			{ n: 3, k: 'entries (aggregated)', ts: 3000.002, m: '61 merged' },
			{ n: 64, k: 'footer (start)', ts: 3000.806 },
			{ n: 65, k: 'footer (complete)', ts: 3000.807, duration_ms: 1 },
			{
				n: 66,
				k: 'template_redirect hook (complete)',
				ts: 3000.808,
				duration_ms: 870,
				keep: 1,
			},
			{ n: 67, k: 'process (complete)', ts: 3000.809 },
		];

		const { entries } = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		);
		const row = ( k ) => entries.find( ( e ) => k === e.k );

		expect( row( 'footer (start)' ).indent ).toBeGreaterThan(
			row( 'template_redirect hook (start)' ).indent
		);
		expect( row( 'template_redirect hook (complete)' ).pairId ).toBe(
			row( 'template_redirect hook (start)' ).pairId
		);
	} );
} );

describe( 'formatDots', () => {
	it( 'returns empty string for zero or negative counts', () => {
		expect( formatDots( 0 ) ).toBe( '' );
		expect( formatDots( -3 ) ).toBe( '' );
	} );

	it( 'returns bullets grouped in threes with spaces', () => {
		expect( formatDots( 1 ) ).toBe( '•' );
		expect( formatDots( 3 ) ).toBe( '•••' );
		expect( formatDots( 4 ) ).toBe( '••• •' );
		expect( formatDots( 6 ) ).toBe( '••• •••' );
		expect( formatDots( 9 ) ).toBe( '••• ••• •••' );
	} );
} );

describe( 'an unclosed pair', () => {
	it( 'collapses only its own children, not the rest of the request', () => {
		// A folded request's head is cut positionally, so it routinely ends on
		// a `(start)` whose `(complete)` went with the middle. Scanning forward
		// for a complete that never comes swallowed every remaining row — the
		// marker and the whole kept tail — into one collapsed group.
		const { entries } = computeIndentedEntries( [
			{ n: 1, k: 'process (start)', ts: 1 },
			{ n: 2, k: 'query hook (start)', ts: 1 },
			{ n: 3, k: 'entries (aggregated)', m: '63 merged', ts: 1 },
			{ n: 4, k: 'metadatacache', ts: 2 },
			{ n: 5, k: 'process (complete)', ts: 2 },
		] );
		const visible = computeVisibleEntries( entries, new Set() )
			.filter( ( e ) => e.k )
			.map( ( e ) => e.k );

		expect( visible ).toContain( 'entries (aggregated)' );
		expect( visible ).toContain( 'metadatacache' );
		expect( visible ).toContain( 'process (complete)' );
	} );
} );

describe( 'the time ruler', () => {
	it( 'never runs backward past a row stamped earlier than the one above', () => {
		// A merged complete sits at its LAST end; the next merged start at
		// its FIRST start, which can be earlier. Dots measure from the latest.
		const { entries: indented } = computeIndentedEntries( [
			{ n: 1, k: 'a', ts: 1000.0 },
			{ n: 2, k: 'b', ts: 1000.5 },
			{ n: 3, k: 'c', ts: 1000.2 },
			{ n: 4, k: 'd', ts: 1000.51 },
			{ n: 5, k: 'e', ts: 1000.9 },
		] );
		const out = computeVisibleEntries( indented, new Set() );

		expect( out.find( ( e ) => 'd' === e.k ).displayTime ).toBe(
			formatDots( 1 )
		);
		// Nor does it open a gap for time already ruled.
		const c = out.findIndex( ( e ) => 'c' === e.k );
		expect( out[ c + 1 ].k ).toBe( 'd' );
	} );
} );

describe( 'a collapsed folded pair', () => {
	it( 'rules from its start and keeps its end for the time cell', () => {
		// A merged complete carries its LAST instance's end off the ruler;
		// that end can lie long after every sibling that follows started.
		const { entries: indented } = computeIndentedEntries( [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ k: 'sql (start)', ts: 1000.01, fromFold: true },
			{ k: 'sql (complete)', ts: 0, endTs: 1051.9, fromFold: true },
			{ k: 'http (start)', ts: 1000.04, fromFold: true },
			{ k: 'http (complete)', ts: 1000.05, fromFold: true },
			{ n: 9, k: 'process (complete)', ts: 1052 },
		] );
		const out = computeVisibleEntries( indented, new Set( [ 1 ] ) );
		const sql = out.find( ( e ) => 'sql' === e.k );
		const http = out.find( ( e ) => 'http' === e.k );

		expect( sql.ts ).toBe( 1000.01 );
		expect( sql.endTs ).toBe( 1051.9 );
		expect( http.displayTime ).not.toBe( '' );
	} );
} );

describe( 'computeIndentedEntries', () => {
	it.each( [ 'entries (aggregated)', 'entries (lost)' ] )(
		'closes spans the break cut open, across %s',
		( marker ) => {
			// A folded request keeps its first and last entries. The head ends
			// wherever the cut fell — often on an unclosed `(start)` — and
			// without a barrier every kept tail row becomes that span's child,
			// so folding it swallows the end of the request into one row.
			const { entries: out } = computeIndentedEntries( [
				{ n: 1, k: 'process (start)', ts: 1 },
				{ n: 2, k: 'query hook (start)', ts: 1 },
				{ n: 3, k: marker, ts: 1 },
				{ n: 4, k: 'resources', ts: 1 },
				{ n: 5, k: 'process (complete)', ts: 1 },
			] );

			// Inside the request, not inside the severed `query hook`.
			expect( out[ 2 ].indent ).toBe( 1 );
			expect( out[ 3 ].indent ).toBe( 1 );
			expect( out[ 3 ].pairId ).toBe( out[ 0 ].pairId );
			// The request's own pair still matches across the break.
			expect( out[ 4 ].indent ).toBe( 0 );
			expect( out[ 4 ].pairId ).toBe( out[ 0 ].pairId );
		}
	);

	// A name opening with `: ` has no base before its label, so it pairs by
	// its whole name: cut at index 0, every such span shares the empty base.
	it( 'pairs a span whose name opens with ": " by its whole name', () => {
		const { entries: out } = computeIndentedEntries( [
			{ n: 1, k: ': kea 7713 (start)', ts: 1 },
			{ n: 2, k: ': moa 7713 (start)', ts: 1 },
			{ n: 3, k: ': kea 7713 (complete)', ts: 1 },
			{ n: 4, k: ': moa 7713 (complete)', ts: 1 },
		] );

		expect( out[ 2 ].pairId ).toBe( out[ 0 ].pairId );
		expect( out[ 3 ].pairId ).toBe( out[ 1 ].pairId );
	} );

	// The pressure fold merges entries out of the MIDDLE of a span. Both ends
	// survive, so `gyrobase` spans the break exactly as the request does.
	const CUT_INSIDE = [
		{ n: 1, k: 'process (start)', ts: 1 },
		{ n: 2, k: 'gyrobase (start)', ts: 1 },
		{ n: 3, k: 'entries (aggregated)', ts: 1 },
		{ n: 4, k: 'query_cache (start)', ts: 1 },
		{ n: 5, k: 'query_cache (complete)', ts: 1 },
		{ n: 6, k: 'gyrobase (complete)', ts: 1 },
		{ n: 7, k: 'process (complete)', ts: 1 },
	];

	it( 'keeps a span the record still closes after the break', () => {
		const { entries: out } = computeIndentedEntries( CUT_INSIDE );

		// Marker and kept children sit INSIDE gyrobase, not beside it.
		expect( out[ 2 ].indent ).toBe( 2 );
		expect( out[ 3 ].indent ).toBe( 2 );
		expect( out[ 4 ].indent ).toBe( 2 );
		// gyrobase closes at its own level, still paired with its start.
		expect( out[ 5 ].indent ).toBe( 1 );
		expect( out[ 5 ].pairId ).toBe( out[ 1 ].pairId );
		expect( out[ 6 ].indent ).toBe( 0 );
	} );

	it( 'folds a break-spanning pair down to its own merged row', () => {
		// With the children beside it rather than under it, the collapsed scan
		// stopped on the first one and the merged row reported no children.
		const { entries: out } = computeIndentedEntries( CUT_INSIDE );
		const visible = computeVisibleEntries( out, new Set() );

		expect( visible.map( ( e ) => e.k ) ).toEqual( [
			'process (start)',
			'gyrobase',
			'process (complete)',
		] );
		expect( visible[ 1 ].childCount ).toBe( 3 );
	} );

	it( 'keeps the request frame across a break that a `(complete)` never closes', () => {
		// `process (aborted)` is a terminal too and matches neither regex, so a
		// rule keeping only spans the record CLOSES drops the request's own
		// frame and every row after the marker escapes it. `loop` is severed,
		// and rightly: a producer drains its open spans as `(orphaned)`
		// completes before any terminal, so one still open here was cut by the
		// fold. Only the request itself can have no closer.
		const { entries: out } = computeIndentedEntries( [
			{ n: 1, k: 'process (start)', ts: 1 },
			{ n: 2, k: 'loop (start)', ts: 1 },
			{ n: 3, k: 'entries (lost)', ts: 1 },
			{ n: 4, k: 'shutdown', ts: 1 },
			{ n: 5, k: 'process (aborted)', ts: 1 },
		] );

		expect( out[ 2 ].indent ).toBe( 1 );
		expect( out[ 3 ].indent ).toBe( 1 );
		// The terminal CLOSES the request, so it draws at its opener's level.
		expect( out[ 4 ].indent ).toBe( 0 );
	} );

	it( 'nests a killed render under the spans its producer closed on the way out', () => {
		// A killed render, as the producers write it: the engine
		// drains its open spans as `(orphaned)` completes and closes the scope
		// it owns (`Gyrobase::Log::_unwind_to`), then the parent writes the
		// terminal it owns. Nothing is left open, so the ordinary
		// straddle budget keeps `gyrobase` and the merged spans land inside it.
		// No abort rule is needed here — that was compensating for the gap.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			t: null,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 0,
					value: 600000,
					t: 0,
					children: [
						{
							name: 'gyrobase',
							k: 'gyrobase',
							l: '',
							count: 1,
							value: 600000,
							t: 350,
							children: [
								{
									name: 'change',
									k: 'change',
									l: '',
									count: 1237,
									value: 433827,
									t: 400,
									children: [],
								},
							],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'gyrobase (start)', ts: 1000.35 },
			{ n: 3, k: 'publication', ts: 1000.35 },
			{ n: 4, k: 'entries (aggregated)', ts: 1000.36 },
			{ n: 5, k: 'include (complete)', ts: 1600.4, m: '(orphaned)' },
			{ n: 6, k: 'gyrobase (complete)', ts: 1600.4 },
			{ n: 7, k: 'process (aborted)', ts: 1600.5 },
		];
		const { entries: out } = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		);
		const byKeyword = new Map(
			out.filter( ( e ) => e.k ).map( ( e ) => [ e.k, e.indent ] )
		);

		expect( byKeyword.get( 'entries (aggregated)' ) ).toBe( 2 );
		expect( byKeyword.get( 'change (start)' ) ).toBe( 2 );
		expect( byKeyword.get( 'include (complete)' ) ).toBe( 2 );
		expect( byKeyword.get( 'gyrobase (complete)' ) ).toBe( 1 );
		expect( byKeyword.get( 'process (aborted)' ) ).toBe( 0 );
	} );

	it( 'does not re-emit a tail row whose parent the record never closed', () => {
		// The tail's `query hook` runs AFTER the gyrobase subprocess, and the
		// tree agrees: it hangs off `process`, beside gyrobase. But gyrobase is
		// never closed, so in the raw entry stream that row reads as
		// `process/gyrobase/query hook` — and `keptPairCounts` keys by PATH, so
		// it matched nothing and the fold drew a synthetic "1 merged" copy of a
		// row already on screen, in a Perl subprocess a PHP hook cannot enter.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			count: 0,
			value: 900,
			t: 0,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'gyrobase',
							k: 'gyrobase',
							l: '',
							count: 1,
							value: 800,
							t: 10,
							children: [
								{
									name: 'parse_template',
									k: 'parse_template',
									l: '',
									count: 1,
									value: 400,
									t: 20,
									children: [],
								},
							],
						},
						{
							name: 'query hook',
							k: 'query hook',
							l: '',
							count: 1,
							value: 3,
							t: 850,
							children: [],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 1, k: 'gyrobase (start)', ts: 1000.01 },
			{
				n: 3,
				k: 'entries (aggregated)',
				ts: 1000.03,
				m: '343760 merged',
			},
			{ n: 6, k: 'nuclear_gyrobase', ts: 1000.85, m: 'engine exit 0' },
			{
				n: 7,
				k: 'query hook (start)',
				ts: 1000.86,
				m: 'SHOW FULL COLUMNS',
			},
			{ n: 8, k: 'query hook (complete)', ts: 1000.863 },
			{ n: 9, k: 'process (complete)', ts: 1000.9 },
		];

		const { entries: out } = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		);
		const starts = out.filter( ( e ) => 'query hook (start)' === e.k );

		expect( starts ).toHaveLength( 1 );
		expect( starts[ 0 ].m ).toBe( 'SHOW FULL COLUMNS' );
	} );

	it( 'nests folded spans under a parent whose close the fold ate', () => {
		// af1nyw's shape: the gyrobase subprocess exits 0, and its own
		// `(complete)` was merged away with the other 343,760 entries, so the
		// record never closes it. `pruneSeveredSpans` is right that a severed
		// span cannot keep the record's RESUMED tail — gyrobase must not adopt
		// `nuclear_gyrobase` — but the folded interior spliced in AT the marker
		// is what the tree puts inside it, so the prune cannot precede it.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			count: 0,
			value: 900,
			t: 0,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'gyrobase',
							k: 'gyrobase',
							l: '',
							count: 1,
							value: 880,
							t: 10,
							children: [
								{
									name: 'parse_template',
									k: 'parse_template',
									l: '',
									count: 1,
									value: 400,
									t: 20,
									children: [],
								},
							],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 1, k: 'gyrobase (start)', ts: 1000.01 },
			{ n: 2, k: 'publication', ts: 1000.02, m: 'harborweekly' },
			{
				n: 3,
				k: 'entries (aggregated)',
				ts: 1000.03,
				m: '343760 merged',
			},
			{ n: 6, k: 'nuclear_gyrobase', ts: 1000.9, m: 'engine exit 0' },
			{ n: 7, k: 'process (complete)', ts: 1000.91 },
		];

		const { entries: out } = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		);
		const at = ( keyword ) => out.find( ( e ) => keyword === e.k )?.indent;

		expect( at( 'gyrobase (start)' ) ).toBe( 1 );
		// The folded interior belongs INSIDE gyrobase, one level in.
		expect( at( 'parse_template (start)' ) ).toBe( 2 );
		// The resumed tail does not: gyrobase never closed.
		expect( at( 'nuclear_gyrobase' ) ).toBe( 1 );
	} );

	it( 'closes an orphan chain in reverse order of opening', () => {
		// Spans are strictly LIFO: a bare `macro (complete)` closes the
		// INNERMOST still-open macro, so a chain of trailing orphaned
		// completes steps out exactly one level at a time. Several folded
		// `macro: …` frames share the base name and must not steal the debt.
		const macros = ( t ) => ( {
			name: 'macro: processimages',
			k: 'macro',
			l: 'processimages',
			count: 6,
			value: 10,
			t,
			children: [],
		} );
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			count: 0,
			value: 600000,
			t: 0,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 0,
					value: 600000,
					t: 0,
					children: [
						{
							name: 'change',
							k: 'change',
							l: '',
							count: 1,
							value: 500000,
							t: 100,
							children: [
								macros( 200 ),
								{
									// Starts LAST but closed; `latestPath()` picks
									// by max `t`, so it points here, not at the
									// chain the drain left open.
									name: 'render',
									k: 'render',
									l: '',
									count: 1,
									value: 100,
									t: 900,
									children: [ macros( 950 ) ],
								},
								{
									name: 'save',
									k: 'save',
									l: '',
									count: 1,
									value: 490000,
									t: 300,
									children: [
										{
											name: 'validation',
											k: 'validation',
											l: '',
											count: 1,
											value: 480000,
											t: 400,
											children: [
												{
													name: 'include: /Validation/Location.html',
													k: 'include',
													l: '/Validation/Location.html',
													count: 1,
													value: 470000,
													t: 500,
													children: [
														{
															name: 'macro: processvideos',
															k: 'macro',
															l: 'processvideos',
															count: 1,
															value: 460000,
															t: 600,
															children: [],
														},
													],
												},
											],
										},
									],
								},
							],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'change (start)', ts: 1000.1 },
			{ n: 3, k: 'save (start)', ts: 1000.3 },
			{ n: 4, k: 'validation (start)', ts: 1000.4 },
			{ n: 5, k: 'entries (aggregated)', ts: 1000.45 },
			{ n: 6, k: 'macro (complete)', ts: 1600.0, m: '(orphaned)' },
			{ n: 7, k: 'include (complete)', ts: 1600.1, m: '(orphaned)' },
			{ n: 8, k: 'validation (complete)', ts: 1600.2, m: '(orphaned)' },
			{ n: 9, k: 'save (complete)', ts: 1600.3, m: '(orphaned)' },
			{ n: 10, k: 'change (complete)', ts: 1600.4, m: '(orphaned)' },
			{ n: 11, k: 'process (complete)', ts: 1600.5 },
		];

		const { entries: out } = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		);
		const chain = out
			.filter(
				( e ) => 'string' === typeof e.m && e.m.includes( 'orphaned' )
			)
			.map( ( e ) => e.indent );

		// macro, include, validation, save, change — one level out each time.
		expect( chain ).toEqual( [ 5, 4, 3, 2, 1 ] );
	} );

	it( 'does not repeat a span the kept head left open', () => {
		// The head shows `gyrobase (start)` and never its complete, so the
		// span STRADDLES the fold. Its merged node counts that same instance,
		// so emitting a frame for it draws the span twice — once real, once
		// synthetic — and hangs every merged child under the copy.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			count: 0,
			value: 600000,
			t: 0,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 0,
					value: 600000,
					t: 0,
					children: [
						{
							name: 'gyrobase',
							k: 'gyrobase',
							l: '',
							count: 1,
							value: 535829,
							t: 350,
							children: [
								{
									name: 'change',
									k: 'change',
									l: '',
									count: 675,
									value: 530143,
									t: 400,
									children: [],
								},
							],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'gyrobase (start)', ts: 1000.35 },
			{ n: 3, k: 'publication', ts: 1000.35 },
			{ n: 4, k: 'entries (aggregated)', ts: 1000.36 },
			// No `gyrobase (complete)`: the span never closes in the record.
			{ n: 5, k: 'nuclear_gyrobase', ts: 1536.1 },
			{ n: 6, k: 'process (complete)', ts: 1536.2 },
		];

		const out = spliceFoldedSpans( stored, flame );

		const starts = out.filter( ( e ) => 'gyrobase (start)' === e.k );
		expect( starts ).toHaveLength( 1 );
		// And the merged children still land, under the real row.
		expect( out.some( ( e ) => 'change (start)' === e.k ) ).toBe( true );
	} );

	it( 'ignores the spliced-in middle when deciding what straddles the break', () => {
		// The splice puts the merged middle back between the marker and the
		// tail. A tree node repeating an open span's own name emits a
		// start-only row there, which swallowed the real `(complete)` proving
		// the span straddles — so the head's `gyrobase` was severed after all.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			t: null,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'gyrobase',
							k: 'gyrobase',
							l: '',
							count: 1,
							value: 880,
							t: 1,
							children: [
								{
									name: 'shortcode',
									k: 'shortcode',
									l: '',
									count: 1,
									value: 10,
									t: 2,
									children: [],
								},
								{
									name: 'gyrobase',
									k: 'gyrobase',
									l: '',
									count: 2,
									value: 20,
									t: 3,
									children: [],
								},
							],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'gyrobase (start)', ts: 1000.01 },
			{ n: 3, k: 'entries (aggregated)', ts: 1000.01 },
			{ n: 4, k: 'gyrobase (complete)', ts: 1002 },
			{ n: 5, k: 'process (complete)', ts: 1002 },
		];
		const { entries: out } = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		);
		const byKeyword = new Map(
			out.filter( ( e ) => e.k ).map( ( e ) => [ e.k, e.indent ] )
		);

		expect( byKeyword.get( 'entries (aggregated)' ) ).toBe( 2 );
		expect( byKeyword.get( 'shortcode (start)' ) ).toBe( 2 );
		expect( byKeyword.get( 'gyrobase (complete)' ) ).toBe( 1 );
	} );

	it( 'counts only real rows when a child outlives its parent', () => {
		// `A (start) B (start) A (complete)` leaves B open under a closed A, so
		// the two passes hold different stacks and the fold emits a start-only
		// `B`. Counting that synthetic row consumed the real `B (complete)`
		// and severed the frame it proves is still open.
		// The tree `Flame_Fold` builds from these rows: it opens B
		// inside A, so B's path is `process/A/B`, not `process/B`.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			t: null,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 90,
					t: 0,
					children: [
						{
							name: 'A',
							k: 'A',
							l: '',
							count: 1,
							value: 30,
							t: 1,
							children: [
								{
									name: 'B',
									k: 'B',
									l: '',
									count: 2,
									value: 20,
									t: 1,
									children: [],
								},
							],
						},
					],
				},
			],
		};
		const { entries: out } = computeIndentedEntries(
			spliceFoldedSpans(
				[
					{ k: 'process (start)', ts: 1000 },
					{ k: 'A (start)', ts: 1000 },
					{ k: 'B (start)', ts: 1000 },
					{ k: 'A (complete)', ts: 1000 },
					{ k: 'entries (aggregated)', ts: 1000 },
					{ k: 'B (complete)', ts: 1002 },
					{ k: 'process (complete)', ts: 1002 },
				],
				flame
			)
		);
		const marker = out.find( ( e ) => 'entries (aggregated)' === e.k );

		// Still inside both `process` and the `B` the record has yet to close.
		expect( marker.indent ).toBe( 2 );
		// `Flame_Fold::close()` pops every frame above the match, so the tree
		// holds B at `process/A/B`. Reading it with the other unwind puts B at
		// `process/B`, and the fold then closes a span the tail already closes.
		// The tail's `(complete)` is owed to the B the DISPLAY leaves open —
		// the head's — not to the frame the merged middle opened.
		const realStart = out.find( ( e ) => 'B (start)' === e.k );
		const realClose = out.find(
			( e ) => 'B (complete)' === e.k && ! e.fromFold
		);
		expect( realClose.pairId ).toBe( realStart.pairId );
	} );

	it( 'severs the outer of two same-named frames when one complete follows', () => {
		// The record closes `gyrobase` once, so exactly one of the two open
		// frames straddles the break; the outer one was severed by it.
		const { entries: out } = computeIndentedEntries( [
			{ n: 1, k: 'process (start)', ts: 1 },
			{ n: 2, k: 'gyrobase (start)', ts: 1 },
			{ n: 3, k: 'gyrobase (start)', ts: 1 },
			{ n: 4, k: 'entries (aggregated)', ts: 1 },
			{ n: 5, k: 'query_cache (start)', ts: 1 },
			{ n: 6, k: 'query_cache (complete)', ts: 1 },
			{ n: 7, k: 'gyrobase (complete)', ts: 1 },
			{ n: 8, k: 'process (complete)', ts: 1 },
		] );

		expect( out[ 3 ].indent ).toBe( 2 );
		expect( out[ 4 ].indent ).toBe( 2 );
		expect( out[ 6 ].indent ).toBe( 1 );
		expect( out[ 6 ].pairId ).toBe( out[ 2 ].pairId );
		expect( out[ 7 ].indent ).toBe( 0 );
	} );

	it( 'renders an orphaned complete inside the spans still open', () => {
		// A `(complete)` whose `(start)` the fold merged away has nothing to
		// close. Showing it at indent 0 put it OUTSIDE the request, beside
		// `process (complete)`; it belongs wherever the record still is.
		const { entries: out } = computeIndentedEntries( [
			{ n: 1, k: 'process (start)', ts: 1 },
			{ n: 2, k: 'gyrobase (start)', ts: 1 },
			{ n: 3, k: 'sql (complete)', ts: 1 },
			{ n: 4, k: 'gyrobase (complete)', ts: 1 },
			{ n: 5, k: 'process (complete)', ts: 1 },
		] );

		expect( out[ 2 ].indent ).toBe( 2 );
	} );

	it( 'returns empty result for null/empty input', () => {
		expect( computeIndentedEntries( null ) ).toEqual( {
			entries: [],
			realCount: 0,
		} );
		expect( computeIndentedEntries( [] ) ).toEqual( {
			entries: [],
			realCount: 0,
		} );
	} );

	it( 'assigns indent based on nested (start)/(complete) pairs', () => {
		const out = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'b (start)', ts: 1.0001 },
			{ k: 'b (complete)', ts: 1.0002 },
			{ k: 'a (complete)', ts: 1.0003 },
		] );
		const indents = out.entries.map( ( e ) => e.indent );
		expect( indents ).toEqual( [ 0, 1, 1, 0 ] );
		expect( out.realCount ).toBe( 4 );
		// Matching start/complete share pairId.
		expect( out.entries[ 0 ].pairId ).toBe( out.entries[ 3 ].pairId );
		expect( out.entries[ 1 ].pairId ).toBe( out.entries[ 2 ].pairId );
	} );

	it( 'uses LIFO name matching for improperly nested pairs', () => {
		const out = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'b (start)', ts: 1.0001 },
			{ k: 'a (complete)', ts: 1.0002 }, // close a while b still open.
			{ k: 'b (complete)', ts: 1.0003 },
		] );
		// 'a (complete)' matches start at idx 0 → indent 0.
		expect( out.entries[ 2 ].indent ).toBe( 0 );
		expect( out.entries[ 0 ].pairId ).toBe( out.entries[ 2 ].pairId );
		// 'b (complete)' still has start on the stack.
		expect( out.entries[ 1 ].pairId ).toBe( out.entries[ 3 ].pairId );
	} );

	it( 'gives orphan completes pairId=null and indent=0', () => {
		const out = computeIndentedEntries( [ { k: 'a (complete)', ts: 1 } ] );
		expect( out.entries[ 0 ].indent ).toBe( 0 );
		expect( out.entries[ 0 ].pairId ).toBeNull();
	} );

	it( 'leaf entries take current stack depth and parent pairId', () => {
		const out = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'something', ts: 1.0001 }, // leaf at indent 1.
			{ k: 'a (complete)', ts: 1.0002 },
		] );
		expect( out.entries[ 1 ].indent ).toBe( 1 );
		expect( out.entries[ 1 ].pairId ).toBe( out.entries[ 0 ].pairId );
	} );

	it( 'inserts placeholder rows for time gaps between entries', () => {
		const out = computeIndentedEntries( [
			{ k: 'a', ts: 1.0 }, // hundredth=100
			{ k: 'b', ts: 1.5 }, // hundredth=150 → 49 placeholders between.
		] );
		const placeholders = out.entries.filter( ( e ) => e.isPlaceholder );
		expect( placeholders.length ).toBeGreaterThan( 0 );
		// realCount should ignore placeholders.
		expect( out.realCount ).toBe( 2 );
	} );
} );

describe( 'computeVisibleEntries', () => {
	it( 'returns [] for empty input', () => {
		expect( computeVisibleEntries( [], new Set() ) ).toEqual( [] );
		expect( computeVisibleEntries( null, new Set() ) ).toEqual( [] );
	} );

	it( 'merges a collapsed start/complete pair into one row', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'leaf', ts: 1.001 },
			{ k: 'a (complete)', ts: 1.002, duration_ms: 2 },
		] );
		const visible = computeVisibleEntries( entries, new Set() );
		const merged = visible.find( ( e ) => e.isMerged );
		expect( merged ).toBeDefined();
		expect( merged.k ).toBe( 'a' );
		expect( merged.childCount ).toBe( 1 );
		expect( merged.duration_ms ).toBe( 2 );
		// The complete row is consumed.
		expect(
			visible.find( ( e ) => e.k === 'a (complete)' )
		).toBeUndefined();
	} );

	it( "names a merged row's two halves by their positions, stored or not", () => {
		// Rows the fold rebuilt carry no `i`; their positions still differ.
		const { entries } = computeIndentedEntries( [
			{ k: 'lead', ts: 1, i: 0 },
			{ k: 'sql (start)', ts: 1, fromFold: true },
			{ k: 'sql (complete)', ts: 1, m: 'x', fromFold: true },
			{ k: 'sql (start)', ts: 1, fromFold: true },
			{ k: 'sql (complete)', ts: 1, m: 'y', fromFold: true },
		] );
		const merged = computeVisibleEntries( entries, new Set() ).filter(
			( e ) => e.isMerged
		);
		expect(
			merged.map( ( e ) => [ e.originalIdx, e.completeIdx ] )
		).toEqual( [
			[ 1, 2 ],
			[ 3, 4 ],
		] );
	} );

	it( 'expands a pair when its pairId is in the set', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'leaf', ts: 1.001 },
			{ k: 'a (complete)', ts: 1.002 },
		] );
		const aPairId = entries[ 0 ].pairId;
		const visible = computeVisibleEntries(
			entries,
			new Set( [ aPairId ] )
		);
		// Both start and complete are visible.
		expect( visible.some( ( e ) => e.k === 'a (start)' ) ).toBe( true );
		expect( visible.some( ( e ) => e.k === 'a (complete)' ) ).toBe( true );
		expect( visible.some( ( e ) => e.isMerged ) ).toBe( false );
	} );

	it( 'collapses past a child that only mentions (complete) mid-keyword', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'render (complete) (truncated)', ts: 1.001 },
			{ k: 'a (complete)', ts: 1.002, duration_ms: 7 },
		] );
		const merged = computeVisibleEntries( entries, new Set() ).find(
			( e ) => e.isMerged
		);
		expect( merged.childCount ).toBe( 1 );
		expect( merged.duration_ms ).toBe( 7 );
		expect( merged.completeIdx ).toBe( 2 );
	} );

	it( "never collapses the outermost 'process' pair", () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'process (start)', ts: 1 },
			{ k: 'process (complete)', ts: 1.001 },
		] );
		const visible = computeVisibleEntries( entries, new Set() );
		// process should appear as its start row, never merged.
		expect( visible.some( ( e ) => e.k === 'process (start)' ) ).toBe(
			true
		);
		expect( visible.some( ( e ) => e.isMerged ) ).toBe( false );
	} );
} );

describe( 'placeholder runs in computeVisibleEntries', () => {
	it( 'collapses a placeholder gap into dot + timestamp rows', () => {
		// 1.0s→1.5s = 50 hundredths → collapser emits dot + timestamp rows.
		const { entries } = computeIndentedEntries( [
			{ k: 'a', ts: 1.0 },
			{ k: 'b', ts: 1.5 },
		] );
		const visible = computeVisibleEntries( entries, new Set() );
		const placeholders = visible.filter( ( e ) => e.isPlaceholder );
		expect( placeholders.length ).toBeGreaterThan( 0 );
		const dotRows = placeholders.filter( ( e ) =>
			( e.displayTime || '' ).includes( '•' )
		);
		const tsRows = placeholders.filter( ( e ) =>
			( e.displayTime || '' ).match( /\d+:\d+:\d+\.\d+/ )
		);
		expect( dotRows.length ).toBeGreaterThan( 0 );
		expect( tsRows.length ).toBeGreaterThan( 0 );
	} );

	it( 'collapses a long placeholder gap into escalating timestamps (Phase 2)', () => {
		// 1.0s→100.0s = 9900 hundredths: Phase 1 emits 2, then Phase 2.
		const { entries } = computeIndentedEntries( [
			{ k: 'a', ts: 1.0 },
			{ k: 'b', ts: 100.0 },
		] );
		const visible = computeVisibleEntries( entries, new Set() );
		const placeholders = visible.filter( ( e ) => e.isPlaceholder );
		expect( placeholders.length ).toBeGreaterThan( 0 );
		expect( placeholders.length ).toBeLessThan( 1000 );
	} );

	it( 'ensures the last visible row carries a timestamp', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a', ts: 1.0 },
			{ k: 'b', ts: 1.05 },
		] );
		const visible = computeVisibleEntries( entries, new Set() );
		const last = visible[ visible.length - 1 ];
		expect( last.displayTime ).toBeTruthy();
		expect( last.displayTime.startsWith( '•' ) ).toBe( false );
	} );
} );

describe( 'getAncestorPairIds', () => {
	it( 'returns an empty set for an out-of-bounds index', () => {
		expect( getAncestorPairIds( 99, [] ).size ).toBe( 0 );
	} );

	it( 'walks back to collect ancestor pair ids for a nested start', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'b (start)', ts: 1.001 },
			{ k: 'b (complete)', ts: 1.002 },
			{ k: 'a (complete)', ts: 1.003 },
		] );
		// 'b (start)' at indent 1: own pairId + walk back to 'a (start)'.
		const bIdx = entries.findIndex( ( e ) => e.k === 'b (start)' );
		const ids = getAncestorPairIds( bIdx, entries );
		expect( ids.has( entries[ 0 ].pairId ) ).toBe( true );
		expect( ids.has( entries[ 1 ].pairId ) ).toBe( true );
	} );

	it( 'treats a leaf that only mentions (complete) as a child, not a close', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'b (start)', ts: 1.001 },
			{ k: 'render (complete) (truncated)', ts: 1.002 },
			{ k: 'b (complete)', ts: 1.003 },
			{ k: 'a (complete)', ts: 1.004 },
		] );
		const leafIdx = entries.findIndex(
			( e ) => e.k === 'render (complete) (truncated)'
		);
		const ids = getAncestorPairIds( leafIdx, entries );
		expect( ids.has( entries[ 0 ].pairId ) ).toBe( true );
		expect( ids.has( entries[ 1 ].pairId ) ).toBe( true );
	} );

	it( 'expands the containing pair for a nested leaf (error) entry', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'include (start)', ts: 1 },
			{ k: 'include (error)', ts: 1.001 },
			{ k: 'include (complete)', ts: 1.002 },
		] );
		// The error line is a CHILD of include; walk one indent up.
		const errIdx = entries.findIndex( ( e ) => e.k === 'include (error)' );
		const parentPairId = entries.find(
			( e ) => e.k === 'include (start)'
		).pairId;
		expect(
			getAncestorPairIds( errIdx, entries ).has( parentPairId )
		).toBe( true );
	} );

	it( "includes the start entry's own pairId", () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
			{ k: 'a (complete)', ts: 1.001 },
		] );
		const ids = getAncestorPairIds( 0, entries );
		expect( ids.has( entries[ 0 ].pairId ) ).toBe( true );
	} );

	it( 'returns an empty set when targetIdx is null/out-of-range', () => {
		const { entries } = computeIndentedEntries( [
			{ k: 'a (start)', ts: 1 },
		] );
		expect( getAncestorPairIds( 100, entries ).size ).toBe( 0 );
	} );
} );

describe( 'getAncestorPairIds for an orphaned complete', () => {
	it( 'reveals only the spans that actually contain it', () => {
		// An orphan has no `(start)`, so nothing at its own level encloses it.
		// Looking there matched a preceding SIBLING pair, and clicking a search
		// hit unfolded a span the row was never inside.
		const { entries } = computeIndentedEntries( [
			{ n: 1, k: 'process (start)', ts: 1 },
			{ n: 2, k: 'gyrobase (start)', ts: 1 },
			{ n: 3, k: 'template (start)', ts: 1 },
			{ n: 4, k: 'template (complete)', ts: 1 },
			{ n: 5, k: 'sql (complete)', ts: 1 },
			{ n: 6, k: 'gyrobase (complete)', ts: 1 },
			{ n: 7, k: 'process (complete)', ts: 1 },
		] );
		const orphan = entries.findIndex( ( e ) => 'sql (complete)' === e.k );
		const ids = getAncestorPairIds( orphan, entries );

		// process and gyrobase enclose it; the closed template does not.
		expect( ids.size ).toBe( 2 );
		expect( ids.has( entries[ 2 ].pairId ) ).toBe( false );
	} );
} );

describe( 'a merged span beside the one the head left open', () => {
	// Named as `Flame_Fold` names a node, carrying the key and label it keeps.
	const node = ( name, count, children = [] ) => ( {
		name,
		k: name.split( ': ' )[ 0 ],
		l: name.split( ': ' ).slice( 1 ).join( ': ' ),
		count,
		value: 10,
		t: 1,
		children,
	} );
	const nest = ( children ) => ( {
		name: 'request',
		k: 'request',
		l: '',
		t: null,
		children: [ node( 'process', 1, children ) ],
	} );
	const indentsOf = ( stored, flame ) =>
		computeIndentedEntries( spliceFoldedSpans( stored, flame ) )
			.entries.filter( ( e ) => e.k )
			.map( ( e ) => [ e.k, e.indent ] );

	it( "emits the siblings that only share the open span's base name", () => {
		// `Flame_Fold` names nodes `base: label`, so `template: Home.html` and
		// `template: Nav.html` are distinct spans with one base. Skipping by
		// base dissolved BOTH, and Nav's children became Home's.
		const stored = [
			{ k: 'process (start)', ts: 1000 },
			{ k: 'template (start)', l: 'Home.html', ts: 1000 },
			{ k: 'entries (aggregated)', ts: 1000 },
			{ k: 'template (complete)', ts: 1002 },
			{ k: 'process (complete)', ts: 1002 },
		];
		const flame = nest( [
			node( 'template: Home.html', 1, [ node( 'sql', 4 ) ] ),
			node( 'template: Nav.html', 1, [ node( 'shortcode', 2 ) ] ),
		] );
		const rows = indentsOf( stored, flame );
		const folded = spliceFoldedSpans( stored, flame )
			.filter( ( e ) => e.fromFold )
			.map( ( e ) => [ e.k, e.l ] );

		expect( folded ).toContainEqual( [ 'template (start)', 'Nav.html' ] );
		// Nav's child is inside Nav, not beside Home's.
		expect( rows ).toContainEqual( [ 'sql (start)', 2 ] );
		expect( rows ).toContainEqual( [ 'shortcode (start)', 3 ] );
	} );

	it( 'never reports a negative or phantom merge count', () => {
		// `kept` counts complete pairs by path, and labelled siblings share one,
		// so it is spent rather than re-read: otherwise the second says
		// "0 merged" for a span never merged and the third goes negative.
		// Unreachable before these siblings were emitted at all, so this pins
		// the rule rather than proving a fix.
		const rows = computeIndentedEntries(
			spliceFoldedSpans(
				[
					{ k: 'process (start)', ts: 1000 },
					{ k: 'template (start)', ts: 1000 },
					{ k: 'template (complete)', ts: 1000 },
					{ k: 'template (start)', ts: 1000 },
					{ k: 'template (complete)', ts: 1000 },
					{ k: 'template (start)', ts: 1000 },
					{ k: 'entries (aggregated)', ts: 1000 },
					{ k: 'template (complete)', ts: 1002 },
					{ k: 'process (complete)', ts: 1002 },
				],
				nest( [
					node( 'template: Home.html', 1, [ node( 'sql', 4 ) ] ),
					node( 'template: Nav.html', 1, [ node( 'shortcode', 2 ) ] ),
					node( 'template: Foot.html', 1, [ node( 'menu', 2 ) ] ),
				] )
			)
		).entries;
		const merges = rows
			.filter( ( e ) => ( e.m || '' ).includes( 'merged' ) )
			.map( ( e ) => e.m );

		// Neither a negative count nor a merge that never happened.
		expect( merges.some( ( m ) => m.startsWith( '-' ) ) ).toBe( false );
		expect( merges ).not.toContain( '0 merged' );
	} );

	it( 'claims the labelled sibling the head actually left open', () => {
		// `Flame_Fold::open()` names a node `base: label` and paths it by that
		// name, though its stack still MATCHES on the base. Reading the open
		// path as bare bases hands the claim to the first sibling sharing it —
		// here the Nav that already closed — so Nav's children reparent onto
		// the real open span and Home is re-emitted inside itself.
		const rows = computeIndentedEntries(
			spliceFoldedSpans(
				[
					{ k: 'process (start)', ts: 1000 },
					{ k: 'template (start)', l: 'Nav.html', ts: 1000 },
					{ k: 'template (complete)', ts: 1000 },
					{ k: 'template (start)', l: 'Home.html', ts: 1000 },
					{ k: 'entries (aggregated)', ts: 1000 },
					{ k: 'template (complete)', ts: 1002 },
					{ k: 'process (complete)', ts: 1002 },
				],
				nest( [
					node( 'template: Nav.html', 1, [ node( 'shortcode', 2 ) ] ),
					node( 'template: Home.html', 1, [ node( 'sql', 4 ) ] ),
				] )
			)
		).entries;
		const folded = rows
			.filter( ( e ) => e.fromFold )
			.map( ( e ) => [ e.k, e.l ] );

		// Home is the span on screen, so the tree must not re-emit it.
		expect( folded ).not.toContainEqual( [
			'template (start)',
			'Home.html',
		] );
		// Nav is a different span and keeps its own frame.
		expect( folded ).toContainEqual( [ 'template (start)', 'Nav.html' ] );
	} );

	it( 'stops carrying the chain at the end of the claimed subtree', () => {
		// The claim is per sibling LIST, so a sibling after the claimed one must
		// not inherit the open chain and dissolve a same-named node in its own
		// branch. `other`'s `template` must keep its frame, and `cache`
		// must stay inside it rather than reparenting onto `other`.
		const rows = indentsOf(
			[
				{ k: 'process (start)', ts: 1000 },
				{ k: 'gyrobase (start)', ts: 1000 },
				{ k: 'template (start)', ts: 1000 },
				{ k: 'entries (aggregated)', ts: 1000 },
				{ k: 'template (complete)', ts: 1002 },
				{ k: 'gyrobase (complete)', ts: 1002 },
				{ k: 'process (complete)', ts: 1002 },
			],
			nest( [
				node( 'gyrobase', 1, [
					node( 'template', 1, [ node( 'sql', 2 ) ] ),
				] ),
				node( 'other', 2, [
					node( 'template', 0, [ node( 'cache', 3 ) ] ),
				] ),
			] )
		);
		const keywords = rows.map( ( [ k ] ) => k );

		// Two `template` rows: the head's own, and `other`'s merged one.
		expect(
			keywords.filter( ( k ) => k.startsWith( 'template (' ) )
		).toHaveLength( 4 );
		expect( rows ).toContainEqual( [ 'cache (start)', 5 ] );
	} );

	it( 'reads kept paths the way the merged tree built them', () => {
		// `Flame_Fold::close()` pops every frame above the match, so closing X
		// drops Y and the later Z opens at `process/Z`. Reading the log with
		// the other unwind leaves Y on the stack and keys the kept pair
		// `process/Y/Z`, so the tree's Z finds nothing on screen to deduct.
		const rows = computeIndentedEntries(
			spliceFoldedSpans(
				[
					{ k: 'process (start)', ts: 1000 },
					{ k: 'X (start)', ts: 1000 },
					{ k: 'Y (start)', ts: 1000 },
					{ k: 'X (complete)', ts: 1000 },
					{ k: 'Z (start)', ts: 1000 },
					{ k: 'Z (complete)', ts: 1000 },
					{ k: 'entries (aggregated)', ts: 1000 },
					{ k: 'process (complete)', ts: 1002 },
				],
				nest( [ node( 'X', 1, [ node( 'Y', 1 ) ] ), node( 'Z', 2 ) ] )
			)
		).entries;
		const merged = rows.find(
			( e ) => e.fromFold && 'Z (complete)' === e.k
		);

		// Two ran at that path and one is on screen, so one was merged away.
		expect( merged.m ).toBe( '1 merged' );
	} );

	it( 'attributes a kept pair to the node whose path it ran at', () => {
		// The kept `sql` pair ran INSIDE gyrobase. Spending the count on the
		// first same-base node visited gave it to the shallow one, dropping
		// that span from the record and over-counting the deep one.
		const rows = computeIndentedEntries(
			spliceFoldedSpans(
				[
					{ k: 'process (start)', ts: 1000 },
					{ k: 'gyrobase (start)', ts: 1000 },
					{ k: 'sql (start)', ts: 1000 },
					{ k: 'sql (complete)', ts: 1000 },
					{ k: 'entries (aggregated)', ts: 1000 },
					{ k: 'gyrobase (complete)', ts: 1002 },
					{ k: 'process (complete)', ts: 1002 },
				],
				nest( [
					node( 'sql', 1 ),
					node( 'gyrobase', 1, [ node( 'sql', 3 ) ] ),
				] )
			)
		).entries;
		const starts = rows.filter( ( e ) => 'sql (start)' === e.k );

		// The kept row, plus a frame for each node: base keying cancelled the
		// shallow one against a pair that ran at the deep path.
		expect( starts ).toHaveLength( 3 );
		// Three ran at the deep path, one of them already on screen.
		expect( rows.map( ( e ) => e.m ) ).toContain( '2 merged' );
	} );

	it( 'keeps claiming the open chain below a span with merged instances', () => {
		// When the open span's node has merged instances it emits a frame
		// rather than being skipped, and the chain has to carry on below it or
		// the `template` the head still has open is re-emitted as a duplicate.
		// Unreachable before that node could emit, so this pins the rule.
		const rows = computeIndentedEntries(
			spliceFoldedSpans(
				[
					{ k: 'process (start)', ts: 1000 },
					{ k: 'gyrobase (start)', ts: 1000 },
					{ k: 'template (start)', ts: 1000 },
					{ k: 'entries (aggregated)', ts: 1000 },
					{ k: 'template (complete)', ts: 1002 },
					{ k: 'gyrobase (complete)', ts: 1002 },
					{ k: 'gyrobase (complete)', ts: 1002 },
					{ k: 'process (complete)', ts: 1002 },
				],
				nest( [
					node( 'gyrobase', 3, [
						node( 'template', 1, [ node( 'sql', 2 ) ] ),
					] ),
				] )
			)
		).entries;

		expect(
			rows.filter( ( e ) => 'template (start)' === e.k )
		).toHaveLength( 1 );
	} );

	it( 'claims the open span only inside the subtree that is on the path', () => {
		// `onScreen` resets for every sibling's child list, so a node in an
		// unrelated subtree matched `openPath[ depth ]` and was dissolved —
		// its frame vanished and its children rendered one level too shallow.
		const rows = indentsOf(
			[
				{ k: 'process (start)', ts: 1000 },
				{ k: 'gyrobase (start)', ts: 1000 },
				{ k: 'entries (aggregated)', ts: 1000 },
				{ k: 'gyrobase (complete)', ts: 1002 },
				{ k: 'process (complete)', ts: 1002 },
			],
			{
				name: 'request',
				k: 'request',
				l: '',
				t: null,
				children: [
					node( 'process', 1, [ node( 'gyrobase', 1 ) ] ),
					node( 'bootstrap', 1, [
						node( 'gyrobase', 1, [ node( 'cache', 2 ) ] ),
					] ),
				],
			}
		);
		const keywords = rows.map( ( [ k ] ) => k );

		// bootstrap's own gyrobase is not the span the head left open.
		expect( keywords ).toContain( 'bootstrap (start)' );
		expect(
			keywords.filter( ( k ) => 'gyrobase (start)' === k )
		).toHaveLength( 2 );
	} );

	it( 'unwinds the stack when reading which spans the head left open', () => {
		// Three readers share one LIFO walk, so its unwind is load-bearing:
		// leave a CLOSED span in `openPath` and every depth shifts, so the span
		// still open is re-emitted as a merged frame. Pins the rule.
		const rows = indentsOf(
			[
				{ k: 'process (start)', ts: 1000 },
				{ k: 'template (start)', ts: 1000 },
				{ k: 'template (complete)', ts: 1000 },
				{ k: 'gyrobase (start)', ts: 1000 },
				{ k: 'entries (aggregated)', ts: 1000 },
				{ k: 'gyrobase (complete)', ts: 1002 },
				{ k: 'process (complete)', ts: 1002 },
			],
			nest( [ node( 'gyrobase', 1, [ node( 'sql', 4 ) ] ) ] )
		);
		const keywords = rows.map( ( [ k ] ) => k );

		expect( keywords ).toContain( 'sql (start)' );
		// One real `gyrobase (start)`; the tree's is the same span, not a new one.
		expect(
			keywords.filter( ( k ) => 'gyrobase (start)' === k )
		).toHaveLength( 1 );
	} );

	it( 'gives a middle-born span of the same name its own frame', () => {
		// Three `gyrobase` instances merge into one node: the head instance, plus two
		// from the middle. Skipping the node whole would leave the second tail
		// `(complete)` with nothing to close, orphaning it outside the request.
		const rows = indentsOf(
			[
				{ k: 'process (start)', ts: 1000 },
				{ k: 'gyrobase (start)', ts: 1000 },
				{ k: 'entries (aggregated)', ts: 1000 },
				{ k: 'gyrobase (complete)', ts: 1002 },
				{ k: 'gyrobase (complete)', ts: 1002 },
				{ k: 'process (complete)', ts: 1002 },
			],
			nest( [ node( 'gyrobase', 3, [ node( 'sql', 5 ) ] ) ] )
		);

		expect(
			rows.filter( ( [ k ] ) => 'gyrobase (start)' === k )
		).toHaveLength( 2 );
		// Both completes close a frame inside the request; neither escapes it.
		expect(
			rows.filter( ( [ k ] ) => 'gyrobase (complete)' === k )
		).toEqual( [
			[ 'gyrobase (complete)', 2 ],
			[ 'gyrobase (complete)', 1 ],
		] );
	} );
} );

describe( 'spliceFoldedSpans', () => {
	const FLAME = {
		name: 'request',
		k: 'request',
		l: '',
		t: null,
		children: [
			{
				name: 'process',
				k: 'process',
				l: '',
				count: 1,
				value: 900,
				t: 0,
				children: [
					{
						name: 'pyrobase',
						k: 'pyrobase',
						l: '',
						count: 1,
						value: 880,
						t: 8.7,
						children: [
							{
								name: 'function',
								k: 'function',
								l: '',
								count: 200,
								value: 56,
								t: 1373.3,
								children: [],
							},
						],
					},
				],
			},
		],
	};

	// A head cut mid-request: `process` and `pyrobase` are both still open when
	// the fold takes over, and the tail closes them.
	const STRADDLING = [
		{ n: 1, k: 'process (start)', ts: 1000 },
		{ n: 2, k: 'pyrobase (start)', ts: 1000.01 },
		{ n: 3, k: 'entries (aggregated)', m: '63 merged', ts: 1000.01 },
		{ n: 4, k: 'pyrobase (complete)', ts: 1002 },
		{ n: 5, k: 'process (complete)', ts: 1002 },
	];

	it( 'emits no second pair for a span the head already opened', () => {
		// `pyrobase` straddles the gap: opened in the kept head, closed in the
		// kept tail. Emitting it again from the tree showed it twice.
		const out = spliceFoldedSpans( STRADDLING, FLAME );
		const keywords = out.map( ( e ) => e.k );

		expect(
			keywords.filter( ( k ) => 'pyrobase (complete)' === k )
		).toHaveLength( 1 );
		expect(
			keywords.filter( ( k ) => 'pyrobase (start)' === k )
		).toHaveLength( 1 );
		// Its merged child is what the gap actually contributes.
		expect( keywords ).toContain( 'function (start)' );
	} );

	it( 'emits no complete for a span the kept tail closes', () => {
		// `pyrobase` opens in the FOLDED MIDDLE and closes in the kept tail, so
		// the tree supplied a merged pair AND the tail supplied a real complete
		// — two `pyrobase (complete)` rows for one span. The tail's is the real
		// one; the tree contributes only the opening.
		const straddlesFooter = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'query hook (start)', ts: 1000.01 },
			{ n: 3, k: 'entries (aggregated)', m: '40249 merged', ts: 1000.01 },
			{ n: 40266, k: 'pyrobase (complete)', ts: 1044 },
			{ n: 40269, k: 'process (complete)', ts: 1044 },
		];

		const out = spliceFoldedSpans( straddlesFooter, FLAME );
		const keywords = out.map( ( e ) => e.k );

		expect(
			keywords.filter( ( k ) => 'pyrobase (complete)' === k )
		).toHaveLength( 1 );
		expect( keywords ).toContain( 'pyrobase (start)' );
		// Its wholly-inside-the-gap child keeps both halves.
		expect(
			keywords.filter( ( k ) => 'function (complete)' === k )
		).toHaveLength( 1 );
	} );

	it( 'does not re-emit a span that lives wholly inside the kept head', () => {
		// The fold replays the kept head into the tree and adds every tail
		// entry to it, so a pair that opens AND closes inside either end is in
		// the merged tree too — shown once for real and once as a "1 merged"
		// ghost of itself.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			t: null,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					count: 1,
					value: 900,
					t: 0,
					children: [
						{
							name: 'locale hook',
							k: 'locale hook',
							l: '',
							count: 1,
							value: 0.005,
							t: 1,
							children: [],
						},
						{
							name: 'loop',
							k: 'loop',
							l: '',
							count: 5674,
							value: 27,
							t: 500,
							children: [],
						},
					],
				},
			],
		};
		const entries = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'locale hook (start)', ts: 1000.001 },
			{ n: 3, k: 'locale hook (complete)', ts: 1000.001 },
			{
				n: 4,
				k: 'entries (aggregated)',
				m: '40249 merged',
				ts: 1000.001,
			},
			{ n: 40269, k: 'process (complete)', ts: 1044 },
		];

		const keywords = spliceFoldedSpans( entries, flame ).map(
			( e ) => e.k
		);

		expect(
			keywords.filter( ( k ) => 'locale hook (complete)' === k )
		).toHaveLength( 1 );
		// The one inside the gap still comes through.
		expect( keywords ).toContain( 'loop (complete)' );
	} );

	it( 'stamps merged rows with a real timestamp off the request origin', () => {
		// Not a "+1373.3ms" caption: a ts the view can gap and rule like any
		// other row. Origin is the first kept entry, so 1000 + 1.3733s.
		const out = spliceFoldedSpans( STRADDLING, FLAME );
		const opened = out.find( ( e ) => 'function (start)' === e.k );

		expect( opened.ts ).toBeCloseTo( 1001.3733, 4 );
	} );

	it( 'leaves an unfolded request alone', () => {
		const plain = [ { n: 1, k: 'process (start)', ts: 1000 } ];
		expect( spliceFoldedSpans( plain, null ) ).toEqual( [
			{ ...plain[ 0 ], i: 0 },
		] );
	} );
} );

describe( 'placeholder gap rows across a sequence break', () => {
	// A folded record: kept head, the marker, then rows the fold selected out
	// of the middle — non-contiguous, so the interval between them is missing
	// detail rather than elapsed time.
	const FOLDED = [
		{ n: 71, k: 'process (start)', ts: 4242.07 },
		{
			n: 72,
			k: 'entries (aggregated)',
			m: '5312 entries merged under memory pressure',
			ts: 4242.07,
		},
		{ n: 73, k: 'shortcode (start)', ts: 4242.53 },
		{ n: 74, k: 'shortcode (complete)', ts: 4242.61, duration_ms: 83 },
		{ n: 75, k: 'process (complete)', ts: 4242.88 },
	];

	it( 'draws no ruler anywhere in a folded record', () => {
		const { entries } = computeIndentedEntries( FOLDED );

		expect( entries.filter( ( e ) => e.isPlaceholder ) ).toHaveLength( 0 );
	} );

	it( "leaves a folded record's real rows exactly as they were", () => {
		const { entries, realCount } = computeIndentedEntries( FOLDED );

		expect( entries.map( ( e ) => e.k ) ).toEqual( [
			'process (start)',
			'entries (aggregated)',
			'shortcode (start)',
			'shortcode (complete)',
			'process (complete)',
		] );
		expect( entries.map( ( e ) => e.indent ) ).toEqual( [ 0, 1, 1, 1, 0 ] );
		expect( entries[ 2 ].pairId ).toBe( entries[ 3 ].pairId );
		expect( realCount ).toBe( 5 );
	} );

	it( 'still draws it for the same gaps without the fold marker', () => {
		// The one that proves the ruler was scoped rather than deleted.
		const unfolded = FOLDED.map( ( e ) =>
			'entries (aggregated)' === e.k ? { ...e, k: 'metadatacache' } : e
		);
		const { entries } = computeIndentedEntries( unfolded );

		expect(
			entries.filter( ( e ) => e.isPlaceholder ).length
		).toBeGreaterThan( 0 );
	} );

	// A record that merely LOST entries keeps a real timestamp on every
	// survivor, so only the interval touching the marker is unmeasurable.
	const LOST = [
		{ n: 71, k: 'process (start)', ts: 4242.07 },
		{ n: 72, k: 'template', ts: 4242.53 },
		{
			n: 73,
			k: 'entries (lost)',
			m: 'discarded entries after #72',
			ts: 4242.61,
		},
		{ n: 74, k: 'process (complete)', ts: 4243.44 },
	];

	it( 'draws no ruler across a lost-entries marker', () => {
		const { entries } = computeIndentedEntries( LOST );
		const spanned = entries
			.filter( ( e ) => e.isPlaceholder )
			.map( ( e ) => e.ts );

		expect( spanned.filter( ( ts ) => ts > 4242.53 ) ).toHaveLength( 0 );
	} );

	it( 'still draws it between two survivors of a lost-entries record', () => {
		const { entries } = computeIndentedEntries( LOST );

		expect(
			entries.filter( ( e ) => e.isPlaceholder ).length
		).toBeGreaterThan( 0 );
	} );

	it( 'rules the visible rows of a folded record with no placeholder run', () => {
		const { entries } = computeIndentedEntries( FOLDED );
		const visible = computeVisibleEntries( entries, new Set() );

		expect( visible.filter( ( e ) => e.isPlaceholder ) ).toHaveLength( 0 );
		const merged = visible.find( ( e ) => e.isMerged );
		expect( merged.k ).toBe( 'shortcode' );
		expect( merged.duration_ms ).toBe( 83 );
		expect( visible[ visible.length - 1 ].displayTime ).toMatch(
			/^\d{2}:\d{2}:\d{2}\.88$/
		);
	} );
} );

describe( 'the PHP vocabulary this module mirrors', () => {
	// A separate deploy unit cannot import the constants, so it copies them —
	// and a hand-kept copy nobody re-reads is exactly how `A` and then `I`
	// shipped writable by the node and unreadable by the dashboards. Both sides
	// are read as SOURCE here, because neither module exports its own copy.
	const read = ( ...parts ) =>
		fs.readFileSync( path.join( __dirname, ...parts ), 'utf8' );
	const js = read( '..', 'logEntryUtils.ts' );
	const phpConst = ( file, name ) => {
		const match = read( '..', '..', '..', '..', 'includes', file ).match(
			new RegExp( `const ${ name } = '([^']*)';` )
		);
		expect( match ).toBeTruthy();
		return match[ 1 ];
	};
	const jsConst = ( name ) => {
		const match = js.match( new RegExp( `const ${ name } = '([^']*)';` ) );
		expect( match ).toBeTruthy();
		return match[ 1 ];
	};

	it( 'spells the request label as Log_Manager mints it', () => {
		expect( jsConst( 'OUTERMOST_PAIR' ) ).toBe(
			phpConst( 'class-log-manager.php', 'REQUEST_LABEL' )
		);
	} );

	it( 'spells the fold marker as Request_Builder_Node mints it', () => {
		expect( jsConst( 'FOLD_MARKER' ) ).toBe(
			phpConst( 'class-request-builder-node.php', 'FOLD_MARKER_KEY' )
		);
	} );

	it( 'carries every keyword in SEQUENCE_BREAK_KEYS, and no others', () => {
		// Read the PHP list's own members rather than naming them here: a
		// hand-written expectation is the very parallel list this test exists
		// to forbid, and a third keyword would slip past it silently.
		const RBN = 'class-request-builder-node.php';
		const members = read( '..', '..', '..', '..', 'includes', RBN ).match(
			/const SEQUENCE_BREAK_KEYS = \[([^\]]*)\];/
		);
		expect( members ).toBeTruthy();
		const php = members[ 1 ]
			.split( ',' )
			.map( ( part ) => part.trim().replace( /^self::/, '' ) )
			.filter( Boolean )
			.map( ( name ) => phpConst( RBN, name ) );
		expect( php.length ).toBeGreaterThan( 1 );

		const match = js.match(
			/const SEQUENCE_BREAK_KEYWORDS = new Set\( \[([^\]]*)\] \);/
		);
		expect( match ).toBeTruthy();
		const mirrored = match[ 1 ]
			.split( ',' )
			.map( ( part ) => part.trim().replace( /^'|'$/g, '' ) )
			.filter( Boolean )
			.map( ( name ) =>
				'FOLD_MARKER' === name ? jsConst( 'FOLD_MARKER' ) : name
			);
		expect( mirrored.sort() ).toEqual( php.sort() );
	} );
} );

describe( 'a terminal closes the record it opened', () => {
	it( 'indents process (aborted) at its own opener, not at its children', () => {
		// The request's terminal carries whatever suffix ended it — Perl's
		// abort_process() writes `aborted`, Log_Manager::complete() takes any
		// suffix — so it matches no `(complete)` and never popped `process`.
		// It then drew one level deeper than `process (start)`, beside the
		// siblings it closes over. Seeds distinct from every default.
		const row = ( n, k ) => ( { n, k, m: '', ts: n / 100 } );
		const { entries } = computeIndentedEntries( [
			row( 1, 'process (start)' ),
			row( 2, 'request' ),
			row( 3, 'gyrobase (start)' ),
			row( 4, 'publication' ),
			row( 5, 'gyrobase (complete)' ),
			row( 6, 'resources' ),
			row( 7, 'process (aborted)' ),
		] );
		const at = ( keyword ) =>
			entries.find( ( e ) => e.k === keyword ).indent;

		expect( at( 'process (aborted)' ) ).toBe( at( 'process (start)' ) );
		expect( at( 'resources' ) ).toBe( at( 'request' ) );
	} );
} );

describe( 'a span the record never closes cannot outlive its parent', () => {
	it( 'returns the tail to the parent level after the parent closes', () => {
		// Delta-debugged from the real aborted nuclear-gyrobase record: 498
		// flame nodes shrank to this one span. The producer drains correctly —
		// `include (complete)` is written — but the SPLICED frame is named for
		// the flame node, `include: /Macros/Global.html`, so the LIFO name
		// match can never pair them and the frame stays open. Keeping every
		// child that outlives its parent then re-parented the whole PHP tail
		// under it: `nuclear_gyrobase` drew at 2 where `request` drew at 1.
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			value: 600716.7,
			count: 0,
			t: null,
			folded: true,
			children: [
				{
					name: 'process',
					k: 'process',
					l: '',
					value: 600716.7,
					count: 0,
					t: 0,
					children: [
						{
							name: 'gyrobase',
							k: 'gyrobase',
							l: '',
							value: 600310.7,
							count: 1,
							t: 405.957,
							children: [
								{
									name: 'include: /Macros/Global.html',
									k: 'include',
									l: '/Macros/Global.html',
									value: 134.87,
									count: 1,
									t: 516.697,
									children: [],
								},
							],
						},
					],
				},
			],
		};
		const stored = [
			{ n: 1, k: 'process (start)', ts: 1000 },
			{ n: 2, k: 'request', ts: 1000 },
			{ n: 1, k: 'gyrobase (start)', ts: 1000.4 },
			{
				n: 2,
				k: 'entries (aggregated)',
				ts: 1000.4,
				m: '328091 entries merged',
			},
			{ n: 3, k: 'include (complete)', ts: 1600.4, m: '(orphaned)' },
			{
				n: 4,
				k: 'gyrobase (complete)',
				ts: 1600.4,
				m: 'render exceeded the 600s lease window',
			},
			{ n: 5, k: 'nuclear_gyrobase', ts: 1600.4, m: 'engine exit 75' },
			{ n: 6, k: 'process (aborted)', ts: 1600.5 },
		];
		const { entries } = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		);
		const at = ( k ) => entries.find( ( e ) => e.k === k ).indent;

		expect( at( 'gyrobase (complete)' ) ).toBe( at( 'gyrobase (start)' ) );
		expect( at( 'nuclear_gyrobase' ) ).toBe( at( 'request' ) );
		expect( at( 'process (aborted)' ) ).toBe( at( 'process (start)' ) );
	} );
} );

describe( 'the drained completes belong to the spans that were still open', () => {
	it( 'does not let a closed sibling spend the debt of a deeper span', () => {
		// From the real aborted record. `include: /Macros/Global.html` closed
		// normally early on and the fold ate its complete; the surviving
		// `include (complete)` is the producer's drain of a DIFFERENT include,
		// five levels down on the abort chain. Keyed on the bare base, the
		// first same-base node in walk order took that debt, skipped its own
		// complete, and stayed open across every sibling after it.
		const kid = ( name, t, children = [] ) => ( {
			name,
			k: name.split( ': ' )[ 0 ],
			l: name.split( ': ' ).slice( 1 ).join( ': ' ),
			count: 1,
			value: 100,
			t,
			children,
		} );
		const flame = {
			name: 'request',
			k: 'request',
			l: '',
			t: null,
			children: [
				kid( 'process', 0, [
					kid( 'gyrobase', 10, [
						// Closed long before the abort; its complete was merged.
						kid( 'include: /Macros/Global.html', 20 ),
						// The abort chain: deepest by `t`.
						kid( 'change', 30, [
							kid( 'include: /Validation/Location.html', 40 ),
						] ),
					] ),
				] ),
			],
		};
		const stored = [
			{ k: 'process (start)', ts: 1000 },
			{ k: 'gyrobase (start)', ts: 1000 },
			{ k: 'entries (aggregated)', ts: 1000 },
			// The drain, innermost first.
			{ k: 'include (complete)', ts: 1600, m: '(orphaned)' },
			{ k: 'change (complete)', ts: 1600, m: '(orphaned)' },
			{ k: 'gyrobase (complete)', ts: 1600 },
			{ k: 'tail', ts: 1600 },
			{ k: 'process (aborted)', ts: 1600 },
		];
		const rows = computeIndentedEntries(
			spliceFoldedSpans( stored, flame )
		).entries.filter( ( e ) => e.k );
		const folded = rows.filter( ( e ) => e.fromFold );
		const global = folded.findIndex(
			( e ) => 'include (start)' === e.k && '/Macros/Global.html' === e.l
		);

		// The early sibling closes itself rather than waiting for the drain.
		expect( global ).toBeGreaterThanOrEqual( 0 );
		expect( folded[ global + 1 ] ).toMatchObject( {
			k: 'include (complete)',
		} );
		// And the tail is not re-parented under it.
		const at = ( k ) => rows.find( ( e ) => e.k === k ).indent;
		expect( at( 'tail' ) ).toBe( at( 'gyrobase (start)' ) );
	} );
} );

describe( 'structuredValue and prettyJson', () => {
	it( 'parses a JSON string to the value it carries and indents it with keys sorted', () => {
		expect( structuredValue( '{"b":1,"a":{"d":2,"c":3}}' ) ).toEqual( {
			b: 1,
			a: { d: 2, c: 3 },
		} );
		expect( prettyJson( structuredValue( '{"b":1,"a":"?"}' ) ) ).toBe(
			'{\n  "a": "?",\n  "b": 1\n}'
		);
		expect( structuredValue( [ 1 ] ) ).toEqual( [ 1 ] );
	} );

	it( 'leaves a scalar, a scalar JSON string and a clipped string alone', () => {
		expect( structuredValue( '123' ) ).toBeUndefined();
		expect( structuredValue( '"x"' ) ).toBeUndefined();
		expect( structuredValue( '{"a":' ) ).toBeUndefined();
		expect( structuredValue( 'SELECT 1' ) ).toBeUndefined();
		expect( structuredValue( 7 ) ).toBeUndefined();
		expect( structuredValue( null ) ).toBeUndefined();
	} );
} );

describe( 'formatBody', () => {
	it( 'prints a scalar message as itself', () => {
		// A hook argument can be a number or a bool, written verbatim.
		expect( formatBody( 55 ) ).toBe( '55' );
		expect( formatBody( true ) ).toBe( 'true' );
		expect( formatBody( 0 ) ).toBe( '0' );
		expect( formatBody( undefined ) ).toBe( '' );
		expect( formatBody( null ) ).toBe( '' );
		expect( formatBody( '-' ) ).toBe( '' );
	} );
} );

describe( 'isRequestTerminal', () => {
	it.each( [ 'process (complete)', 'process (aborted)' ] )(
		'names %s, a close the record takes its fatal from',
		( keyword ) => {
			expect( isRequestTerminal( keyword ) ).toBe( true );
		}
	);

	it.each( [
		'process (start)',
		'gyrobase (complete)',
		'weka 4440 (aborted)',
		'process (complete) (truncated)',
	] )( 'does not name %s', ( keyword ) => {
		expect( isRequestTerminal( keyword ) ).toBe( false );
	} );
} );
