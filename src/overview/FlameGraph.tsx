/**
 * Flame graph for the request, per-URL, and current-request detail views.
 *
 * Wraps `d3-flame-graph` in a React component and adds what the dashboards
 * need on top of it: frames colored by the shared hook / plugin / custom-event
 * palette, a viewport-aware tooltip, zoom and tooltip that both survive an
 * auto-refresh re-render, Cmd/Ctrl+Click to reveal a frame in the log table,
 * and a refit when the container (not the window) resizes. `pruneFlameGraph`
 * caps the rendered frame count so a pathological aggregate cannot lock up
 * the browser.
 *
 * D3 owns the SVG; React owns only the container element and two auxiliary
 * pointer handlers.
 *
 * Frames arrive from `Flame_Tree` as `{ name, value, children[], message?, t?,
 * n?, count?, merged? }`, where `value` is milliseconds and a child's value never
 * exceeds its parent's. `t` is the frame's start, in milliseconds from the
 * request's, so a frame occupies `[ t, t + value ]` — but only while it stands
 * for ONE span. `merged` is the marker for those that do not: `Flame_Fold`
 * sets it where it folded repeats together, and there `t` is the earliest
 * span's start while `value` totals them all. Per-request trees carry `t`;
 * aggregates, having merged many requests, do not.
 *
 * Where every frame is positioned, `withTimeSpacers` turns the x-axis into a
 * real chronological one: d3-flame-graph packs children flush, so the dead
 * time between two spans has to be handed to it as a transparent frame of its
 * own or it gets smeared into the widths either side. Without `t` the graph
 * falls back to proportional widths in alphabetical order.
 */

import { useEffect, useRef, useMemo } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import * as d3 from 'd3';
import { flamegraph } from 'd3-flame-graph';
import type { FlameGraph as FlameChart } from 'd3-flame-graph';
import 'd3-flame-graph/dist/d3-flamegraph.css';
import './styles/flame-graph.scss';
import { useContainerRefit } from '@newspack-nodes/shared/hooks/useContainerRefit';
import { pickLabelColor, isColorParseable } from './flameColors';
import {
	getStateColor,
	phosphorColor,
	phosphorInk,
	spanBaseName,
} from '@newspack-nodes/shared/utils/formatUtils';

/**
 * One node of a flame tree, from any of its three producers: one request's
 * tree, `Flame_Tree::build_flame_data()`, sent as a record's `flame_data`; a
 * URL's mean tree, `display_flame()`, sent as `aggregate_flame`; and a
 * folded request's merged tree, `Flame_Fold::tree()`, sent as its `flame`.
 * A key is optional where some producer leaves it out, and null where the
 * fold writes null for a position it never learned.
 */
export interface FlameNode {
	name: string;
	/** Milliseconds: a span's own, a mean, or the fold's total. */
	value: number;
	/** Every producer sends it; a spacer has none. */
	children?: FlameNode[];
	/** Start, in ms after the request began; absent where it had no clock. */
	t?: number | null;
	/** The fold's latest end, ms from the request's start. */
	t_end?: number | null;
	/** The fold's entry number for the node's first open. */
	n?: number | null;
	/** The fold's entry number for the complete that ended it latest. */
	n_end?: number | null;
	/** The fold's category, where the node was logged under one. */
	k?: string;
	/** The fold's label, beside `k`. */
	l?: string;
	/** Instances: the fold's on every node, the URL tree's on its root. */
	count?: number;
	/** The fold's verdict: true where several spans merged into this node. */
	merged?: boolean;
	/** The fold's longest single instance, in ms. */
	max?: number;
	/** The fold's statement or URL => `[ count, ms ]`, where it kept any. */
	shapes?: Record< string, [ number, number ] >;
	/** In one request's trace, the entry that opened the span, by position. */
	i?: number;
	/** In one request's trace, the span's message, where it carried one. */
	message?: string;
	/** A gap `withTimeSpacers` adds, never one PHP sends. */
	spacer?: boolean;
}

/** A frame as d3 lays it out. */
type LaidFrame = d3.HierarchyNode< FlameNode >;

/**
 * The label d3-flame-graph shows for a frame, and the key it sorts on when a
 * start time is unavailable: the stable name, never the message. Spacers carry
 * an empty name.
 *
 * The library's own accessor is `d.data.n || d.data.name`, and a folded frame
 * carries a numeric `n` (the entry that opened it), so the default would label
 * it with that number; this replaces it.
 *
 * @param d D3 hierarchy node.
 * @return Displayed name.
 */
const frameName = ( d: LaidFrame ): string => d.data?.name || '';

/**
 * Order two sibling frames: by when they started, or — for an aggregate, whose
 * frames span many requests and so have no single start — by displayed name.
 *
 * A `merged` frame sorts by `t` like any other, so this deliberately does not
 * use `isPositioned`: ordering needs a start, not a single span, and a merged
 * node's earliest start is a true one. Only extent arithmetic needs more.
 *
 * @param a D3 hierarchy node.
 * @param b D3 hierarchy node.
 * @return Negative, zero or positive, per the comparator contract.
 */
const compareFrames = ( a: LaidFrame, b: LaidFrame ): number => {
	const at = a.data?.t;
	const bt = b.data?.t;
	const aPositioned = typeof at === 'number';
	const bPositioned = typeof bt === 'number';
	if ( aPositioned && bPositioned ) {
		return at - bt;
	}
	// Tiered, not mixed: mixing the two keys is intransitive.
	if ( aPositioned !== bPositioned ) {
		return aPositioned ? -1 : 1;
	}
	const an = frameName( a );
	const bn = frameName( b );
	if ( an < bn ) {
		return -1;
	}
	return an > bn ? 1 : 0;
};

/**
 * Lines of message a tooltip shows before it is taller than any viewport.
 */
const TOOLTIP_MAX_LINES = 30;

/**
 * One frame's message, bounded.
 *
 * `message` is the raw message: a query frame carries the whole SQL, and a
 * `the_content` frame the rendered HTML. Untrimmed those run to hundreds of
 * lines, and the tooltip is then taller than the window whichever side of the
 * cursor it lands on — so the top of it cannot be read at all.
 *
 * @param text The raw message.
 * @return At most TOOLTIP_MAX_LINES lines, marked when trimmed.
 */
const capLines = ( text: string ): string => {
	const lines = String( text ).split( '\n' );
	if ( lines.length <= TOOLTIP_MAX_LINES ) {
		return text;
	}
	return (
		lines.slice( 0, TOOLTIP_MAX_LINES ).join( '\n' ) +
		'\n' +
		sprintf(
			// translators: %d: how many further lines the frame's message holds.
			__( '… %d more lines', 'newspack-event-logger-nodes' ),
			lines.length - TOOLTIP_MAX_LINES
		)
	);
};

/**
 * Build the tooltip text for a frame: name, shares of parent and total and
 * duration on the first line, and the frame's message below it. A folded or
 * aggregate frame stands for many spans and carries no message.
 *
 * A frame whose share of its parent matches its share of the total (within
 * 0.1 point) shows one percentage rather than repeating itself.
 *
 * @param d D3 hierarchy node.
 * @return Tooltip text.
 */
const getTooltipText = ( d: LaidFrame ): string => {
	const message = d.data?.message;
	const summary = getTooltipSummary( d );
	return message ? `${ summary }\n${ capLines( message ) }` : summary;
};

/**
 * A frame's first tooltip line: its name, shares and duration.
 *
 * @param d D3 hierarchy node.
 * @return The line.
 */
const getTooltipSummary = ( d: LaidFrame ): string => {
	const name = d.data?.name || 'unknown';
	const value = d.data?.value || 0;

	let root = d;
	while ( root.parent ) {
		root = root.parent;
	}
	const rootValue = root.data?.value || 0;

	const pctTotal = rootValue > 0 ? ( value / rootValue ) * 100 : 100;

	const parentValue = d.parent?.data?.value || 0;
	const pctParent = parentValue > 0 ? ( value / parentValue ) * 100 : 100;

	if ( d.parent && Math.abs( pctParent - pctTotal ) > 0.1 ) {
		return sprintf(
			// translators: 1: node name, 2: percent of parent, 3: percent of total, 4: duration in milliseconds.
			__(
				'%1$s - %2$s%% of parent, %3$s%% of total, %4$sms',
				'newspack-event-logger-nodes'
			),
			name,
			pctParent.toFixed( 1 ),
			pctTotal.toFixed( 1 ),
			value.toFixed( 3 )
		);
	}
	return sprintf(
		// translators: 1: node name, 2: percent of total, 3: duration in milliseconds.
		__( '%1$s - %2$s%%, %3$sms', 'newspack-event-logger-nodes' ),
		name,
		pctTotal.toFixed( 1 ),
		value.toFixed( 3 )
	);
};

/** The methods `createTooltip()` hangs off the tooltip function it returns. */
interface TooltipMembers {
	/** Show the tip for a frame. */
	show: ( d: LaidFrame ) => void;
	/** Hide it, keeping its state. */
	hide: () => void;
	/** Re-show the last tip. */
	restore: () => void;
	/** Whether a tip is replayable. */
	hasState: () => boolean;
	/** Forget the last tip. */
	clearState: () => void;
	/** Remove the element and its state. */
	destroy: () => void;
}

/** The tooltip d3-flame-graph is handed: callable, carrying those methods. */
type Tooltip = ( () => void ) & TooltipMembers;

/**
 * Build a tooltip satisfying d3-flame-graph's tooltip contract.
 *
 * The chart calls the returned function once to create the element, then
 * `.show(d)` and `.hide()` on hover. Positioning prefers the space right of
 * and below the cursor, flipping or clamping when the tip would overflow a
 * viewport edge.
 *
 * `.show()` also records what it rendered so `.restore()` can replay it: an
 * auto-refresh destroys the hovered frame, and without the replay the tooltip
 * vanishes mid-read. `.clearState()` drops that record when the pointer
 * leaves the graph.
 *
 * @return Tooltip exposing .show(), .hide(), .restore(), .hasState(), .clearState() and .destroy().
 */
const createTooltip = (): Tooltip => {
	let tooltipEl: d3.Selection<
		HTMLDivElement,
		unknown,
		HTMLElement,
		unknown
	> | null = null;
	let lastState: { text: string; left: number; top: number } | null = null;

	/**
	 * Create the tooltip element. d3-flame-graph calls this once, on attach.
	 *
	 * @return The element.
	 */
	const tip = function () {
		tooltipEl = d3
			.select( 'body' )
			.append( 'div' )
			.attr( 'class', 'd3-flame-graph-tip' )
			.style( 'display', 'none' )
			.style( 'position', 'absolute' )
			.style( 'pointer-events', 'none' );
		return tooltipEl;
	};

	/**
	 * Show the tooltip for a frame, positioned near the cursor.
	 *
	 * @param d D3 hierarchy node under the pointer.
	 */
	tip.show = function ( d: LaidFrame ) {
		// A gap has no name; calling it "unknown" is worse than saying nothing.
		if ( d?.data?.spacer ) {
			tip.hide();
			return;
		}
		const el = tooltipEl ?? tip();

		const text = getTooltipText( d );

		// d3-flame-graph passes no event; window.event is the only source.
		const mouseEvent = window.event as MouseEvent;
		const mouseX = mouseEvent?.pageX || 0;
		const mouseY = mouseEvent?.pageY || 0;
		const viewportWidth = window.innerWidth;

		const spaceOnRight = viewportWidth - ( mouseX - window.scrollX ) - 25;

		const maxWidth = Math.min( 500, Math.max( 250, spaceOnRight ) );

		let left = mouseX + 15;
		const rightEdge = window.scrollX + viewportWidth - 10;

		// Text and styles must land before the element can be measured.
		el.style( 'max-width', maxWidth + 'px' )
			.style( 'max-height', window.innerHeight - 20 + 'px' )
			.style( 'overflow-y', 'auto' )
			.style( 'white-space', 'pre-wrap' )
			.style( 'word-wrap', 'break-word' )
			.style( 'overflow-wrap', 'break-word' )
			.text( text )
			.style( 'display', 'block' );

		const tipNode = el.node();
		if ( ! tipNode ) {
			throw new Error( 'FlameGraph: tooltip element missing' );
		}
		const tipWidth = tipNode.offsetWidth;
		const tipHeight = tipNode.offsetHeight;

		if ( left + tipWidth > rightEdge ) {
			left = rightEdge - tipWidth;
		}

		if ( left < window.scrollX + 10 ) {
			left = window.scrollX + 10;
		}

		// @longform Flip above the cursor rather than run off the bottom, then
		// clamp: a tooltip taller than the space above would otherwise run off
		// the TOP, where it can never be scrolled back into view.
		const viewTop = window.scrollY + 10;
		const viewBottom = window.scrollY + window.innerHeight - 10;
		let top = mouseY + 15;
		if ( top + tipHeight > viewBottom ) {
			top = mouseY - tipHeight - 15;
		}
		if ( top < viewTop ) {
			top = viewTop;
		}

		el.style( 'left', left + 'px' ).style( 'top', top + 'px' );

		lastState = { text, left, top };
	};

	/**
	 * Hide the tooltip, keeping its state so `restore()` can bring it back.
	 */
	tip.hide = function () {
		if ( tooltipEl ) {
			tooltipEl.style( 'display', 'none' );
		}
	};

	/**
	 * Re-show the last tooltip after a data update destroyed its frame.
	 */
	tip.restore = function () {
		if ( lastState && tooltipEl ) {
			tooltipEl
				.text( lastState.text )
				.style( 'display', 'block' )
				.style( 'left', lastState.left + 'px' )
				.style( 'top', lastState.top + 'px' );
		}
	};

	/**
	 * Whether a tooltip state exists to restore — not whether one is displayed.
	 *
	 * @return True when `restore()` has something to replay.
	 */
	tip.hasState = function () {
		return lastState !== null;
	};

	/**
	 * Forget the last tooltip, so a refresh does not resurrect it.
	 */
	tip.clearState = function () {
		lastState = null;
	};

	/**
	 * Remove the tooltip element and drop its state.
	 */
	tip.destroy = function () {
		if ( tooltipEl ) {
			tooltipEl.remove();
			tooltipEl = null;
		}
		lastState = null;
	};

	return tip;
};

/**
 * Color frames by what they ARE — the hook, plugin or custom-event palette the
 * Inflight badges and the log rows already share, so one span is the same
 * color in all three.
 *
 * Depth shading is the rejected alternative: it draws a validation frame and a
 * database frame at the same depth identically, discarding the one distinction
 * that carries meaning, and depth is already legible from the y-axis.
 *
 * @return d3-flame-graph color mapper.
 * @testonly Exported for FlameGraph-colors.test.js.
 */
export const createColorMapper = (): ( ( d: LaidFrame ) => string ) => ( d ) =>
	d.data?.spacer ? 'transparent' : getStateColor( d.data?.name );

/**
 * Each frame's place in CRT's greens: a category the Time Breakdown beside it
 * lists takes its rank there, so the two agree; one it does not list takes
 * the next free place, on first sight.
 *
 * @param order The breakdown's categories, in its colour order.
 * @return A frame name's place, from 0.
 */
export const framePlaces = (
	order: string[]
): ( ( name: string ) => number ) => {
	const places = new Map( order.map( ( state, i ) => [ state, i ] ) );
	return ( name ) => {
		const base = spanBaseName( name );
		const known = places.get( base );
		if ( undefined !== known ) {
			return known;
		}
		const next = places.size;
		places.set( base, next );
		return next;
	};
};

/**
 * Paint each frame CRT's green for its place, and its label the ink that
 * reads on its fill.
 *
 * d3-flame-graph fills the frame's `<rect>` by attribute, which resolves no
 * `var()`, so the green rides the `style` over it. The label is a
 * `div.d3-flame-graph-label` inside the frame's `<foreignObject>`. Re-run
 * after every chart render, update and zoom: the frames persist and are
 * re-bound, so this pass overwrites or clears every style it sets.
 *
 * A spacer's fill is `transparent`, and a style an earlier pass left on its
 * element is cleared. A fill against which a contrast cannot be read still
 * takes its green, and its label takes the default ink.
 *
 * @param container Flame graph container element.
 * @param order     The breakdown's categories, in its colour order.
 */
export const applyFrameColors = ( container: Element, order: string[] ) => {
	const placeOf = framePlaces( order );
	d3.select( container )
		.selectAll< SVGGElement, LaidFrame >( 'g.frame' )
		.each( function ( d ) {
			const frame = d3.select( this );
			const rect = frame.select( 'rect' );
			const label = frame.select( '.d3-flame-graph-label' );
			const fill = rect.attr( 'fill' );
			// A frame is reused across updates: clear what this pass owns.
			if ( ! fill || 'transparent' === fill ) {
				rect.style( 'fill', null );
				label.style( 'color', null );
				return;
			}
			const place = placeOf( d?.data?.name ?? '' );
			rect.style( 'fill', phosphorColor( place, fill ) );
			if ( isColorParseable( fill ) ) {
				label.style(
					'color',
					phosphorInk( place, pickLabelColor( fill ) )
				);
			} else {
				label.style( 'color', null );
			}
		} );
};

/**
 * Stamp each frame with its `span:` descriptor so the `?` picker can ask about
 * it. The span alone is not addressable — the picker resolves the request from
 * the containing `[data-ask]`, which is why nothing here carries a rid.
 *
 * Re-run after every render: d3 recreates the frames.
 *
 * @param container Flame graph container element.
 */
const applyAskDescriptors = ( container: Element ) => {
	d3.select( container )
		.selectAll< SVGGElement, LaidFrame >( 'g.frame' )
		.attr( 'data-ask', ( d ) => {
			const name = d?.data?.name;
			return name ? `span:${ name }` : null;
		} );
};

/**
 * Re-apply everything a frame carries beyond its geometry.
 *
 * d3-flame-graph keeps its frame elements across an update and a zoom: an
 * update binds them afresh to whichever node takes each id, and both re-run
 * the colour mapper. So every pass re-applies both stamps, overwriting or
 * clearing every style it owns, since an element painted for one frame may
 * now hold another, a spacer among them. One function, because applying half
 * leaves the labels at the default colour on a shade chosen to need the other
 * one.
 *
 * @param container The chart container.
 * @param order     The breakdown's categories, in its colour order.
 */
const restamp = ( container: HTMLElement, order: string[] ) => {
	applyFrameColors( container, order );
	applyAskDescriptors( container );
};

/**
 * The position in the record of the log entry a frame opened at, or null for
 * a frame that carries none: an aggregate frame, or any frame of a request
 * folded under load. Two frames that share a name share nothing else but this,
 * and a nested render repeats n, so it is what the log table finds a row by.
 *
 * @param d A d3 hierarchy node.
 * @return The frame's `i`.
 */
const frameEntry = ( d: LaidFrame ): number | null => {
	const i = d?.data?.i;
	return 'number' === typeof i && Number.isInteger( i ) ? i : null;
};

/**
 * Build the root-to-node path, one node name per frame — what
 * `LogEntriesTable` keys a folded request's rows by and `findNodeByPath()`
 * walks.
 *
 * @param d D3 hierarchy node.
 * @return Frame names from the root down to this node.
 */
const getNodePath = ( d: LaidFrame ): string[] => {
	const path: string[] = [];
	let current: LaidFrame | null = d;
	while ( current ) {
		path.unshift( current.data?.name || 'unknown' );
		current = current.parent;
	}
	return path;
};

/**
 * Walk a path of frame names down from the root and return the node it names.
 *
 * @param node D3 hierarchy node (root).
 * @param path Names to follow, root first.
 * @return The named node, or null when the path does not resolve.
 */
const findNodeByPath = (
	node: LaidFrame,
	path: string[]
): LaidFrame | null => {
	if ( ! path || path.length === 0 ) {
		return null;
	}

	if ( node.data?.name !== path[ 0 ] ) {
		return null;
	}

	if ( path.length === 1 ) {
		return node;
	}

	if ( node.children ) {
		const remainingPath = path.slice( 1 );
		for ( const child of node.children ) {
			const found = findNodeByPath( child, remainingPath );
			if ( found ) {
				return found;
			}
		}
	}

	return null;
};

/**
 * Share of the root's time a frame must reach to survive past the soft cap.
 */
const PRUNE_MIN_FRACTION = 0.001;

/**
 * Frame count at or under which pruning keeps everything, and — once it does
 * prune — the rank within which a frame is kept whatever its share.
 */
const PRUNE_SOFT_MAX_NODES = 1000;

/**
 * Absolute ceiling on rendered frames, and `withTimeSpacers`' default spacer
 * budget. The component derives that budget from what pruning left under this
 * number instead, so the two passes together stay within one ceiling.
 */
const PRUNE_HARD_MAX_NODES = 5000;

/**
 * Clone a flame node, keeping only descendants whose value >= cutoff.
 *
 * Children are nested within their parent, so a node's value never exceeds its
 * parent's — dropping a node below cutoff safely drops its whole subtree.
 *
 * @param node   Flame node.
 * @param cutoff Minimum value (in ms) a child must reach to survive.
 * @return New node with pruned children.
 */
const cloneAboveCutoff = ( node: FlameNode, cutoff: number ): FlameNode => {
	const children = ( node.children || [] )
		.filter( ( child ) => ( child.value || 0 ) >= cutoff )
		.map( ( child ) => cloneAboveCutoff( child, cutoff ) );
	return { ...node, children };
};

/**
 * Count nodes in a flame tree.
 *
 * @param node Flame node.
 * @return Total node count including this node.
 */
const countNodes = ( node: FlameNode ): number =>
	( node.children || [] ).reduce(
		( sum, child ) => sum + countNodes( child ),
		1
	);

/**
 * Collect the values of every node BELOW the given one.
 *
 * Called on the root, whose own value is the whole request and would swamp
 * any cutoff derived from the rest.
 *
 * @param node   Flame node whose descendants are collected.
 * @param values Accumulator.
 */
const collectDescendantValues = ( node: FlameNode, values: number[] ) => {
	( node.children || [] ).forEach( ( child ) => {
		values.push( child.value || 0 );
		collectDescendantValues( child, values );
	} );
};

/**
 * Prune a flame graph tree for rendering.
 *
 * A frame is kept if it is among the largest `softMaxNodes` frames OR is at
 * least `minFraction` of the total (root) time — so small frames are never
 * stripped while the graph is under the soft cap, and stay visible past it as
 * long as they clear the fraction. `hardMaxNodes` is an absolute ceiling that
 * raises the cutoff to the largest frames if survivors still exceed it. The
 * root is always preserved. Frame values are monotonic down the tree (a child
 * never exceeds its parent), so a single value cutoff prunes consistently.
 *
 * @param    root    Flame graph root (value = total time).
 * @param    options Tuning.
 * @return Pruned copy — the input is never mutated; a falsy root comes back unchanged.
 * @testonly Exported for FlameGraph.test.js; the component prunes internally.
 */
export const pruneFlameGraph = (
	root: FlameNode | null,
	options: {
		/** Min fraction of total kept past the soft cap (default 0.001). */
		minFraction?: number;
		/** Frames ranked within this are always kept (default 1000). */
		softMaxNodes?: number;
		/** Absolute ceiling on rendered node count (default 5000). */
		hardMaxNodes?: number;
	} = {}
): FlameNode | null => {
	if ( ! root ) {
		return root;
	}
	const minFraction = options.minFraction ?? PRUNE_MIN_FRACTION;
	const softMaxNodes = options.softMaxNodes ?? PRUNE_SOFT_MAX_NODES;
	const hardMaxNodes = options.hardMaxNodes ?? PRUNE_HARD_MAX_NODES;
	const total = root.value || 0;

	// Under the soft cap, keep all frames (common case; skips the sort). Clone.
	if ( countNodes( root ) <= softMaxNodes ) {
		return cloneAboveCutoff( root, 0 );
	}

	const values: number[] = [];
	collectDescendantValues( root, values );
	values.sort( ( a, b ) => b - a );

	// Value of the frame at rank maxNodes; 0 = fewer frames, keep everything.
	const valueAtRank = ( maxNodes: number ) => values[ maxNodes - 2 ] ?? 0;

	// Keep frames in the top softMaxNodes OR >= minFraction of total.
	let cutoff = Math.min( total * minFraction, valueAtRank( softMaxNodes ) );
	let pruned = cloneAboveCutoff( root, cutoff );

	if ( countNodes( pruned ) > hardMaxNodes ) {
		// Still too many — raise cutoff to the top hardMaxNodes frames.
		cutoff = Math.max( cutoff, valueAtRank( hardMaxNodes ) );
		pruned = cloneAboveCutoff( root, cutoff );
	}

	return pruned;
};

/** A frame that knows its start and stands for a single span. */
type PositionedNode = FlameNode & { t: number };

/**
 * Whether a frame sits at one honest place on the axis: it must know its start,
 * and it must stand for a single span. `Flame_Fold` marks a node it folded
 * several spans into `merged`, and there `t` is the earliest span's start while
 * `value` totals them all — `t + value` is then not the end of any span, and a gap
 * measured from it is fiction. The fold decides; this only reads the verdict.
 *
 * @param node Flame node.
 * @return True when the frame can be laid out from its own `t`.
 */
const isPositioned = ( node: FlameNode ): node is PositionedNode =>
	typeof node.t === 'number' && ! node.merged;

/**
 * How far two siblings may overlap and still count as abutting.
 *
 * `Flame_Tree::offset_ms()` rounds `t` to 3 decimals and a span's duration is
 * rounded as well, so two that do abut can land a microsecond the wrong
 * way. Reading that as a true overlap declines the whole FAMILY: on a real
 * request one such pair costs the other 45 siblings their positions and packs
 * every one of them flush left. A hundredth of a millisecond is far above the
 * rounding and far below anything a pixel could show.
 */
const ABUT_TOLERANCE_MS = 0.01;

/**
 * Order a parent's children by start time and measure the time it leaves
 * uncovered, or null when the family cannot honestly be laid out flat.
 *
 * Three cases decline: a parent or child with no `t` — the whole aggregate view
 * — a MERGED parent or child, which stands for several spans and so for no one
 * interval, and children that OVERLAP, which have no side-by-side arrangement
 * and whose combined width already exceeds the interval they span.
 *
 * @param node Flame node whose children are being placed.
 * @return Ordered children and the gap before each, or null.
 */
const placeChildren = (
	node: FlameNode
): { ordered: PositionedNode[]; gaps: number[] } | null => {
	const children = node.children || [];
	if ( ! isPositioned( node ) || ! children.every( isPositioned ) ) {
		return null;
	}
	const ordered = [ ...children ].sort( ( a, b ) => a.t - b.t );
	const gaps: number[] = [];
	let cursor = node.t;
	for ( const child of ordered ) {
		const gap = child.t - cursor;
		if ( gap < -ABUT_TOLERANCE_MS ) {
			return null;
		}
		// Clamped, so a rounded abutment contributes no width either way.
		gaps.push( Math.max( 0, gap ) );
		cursor = child.t + ( child.value || 0 );
	}
	return { ordered, gaps };
};

/**
 * Collect every gap width in the tree, so a budget can be spent on the widest.
 *
 * @param node Flame node.
 * @param out  Accumulator.
 */
const collectGaps = ( node: FlameNode, out: number[] ) => {
	const placed = placeChildren( node );
	if ( placed ) {
		out.push( ...placed.gaps );
	}
	( node.children || [] ).forEach( ( child ) => collectGaps( child, out ) );
};

/**
 * Rebuild the tree with a spacer wherever a gap clears the cutoff.
 *
 * A subtree that gains nothing comes back as the same object, so an aggregate —
 * where a family cannot be placed at all — is never copied to reproduce itself.
 *
 * @param node   Flame node.
 * @param cutoff Gaps must exceed this to earn a spacer.
 * @return The rebuilt node, or the input when the rebuild added no spacer.
 */
const insertSpacers = ( node: FlameNode, cutoff: number ): FlameNode => {
	if ( ! node?.children?.length ) {
		return node;
	}
	let changed = false;
	const children = node.children.map( ( child ) => {
		const next = insertSpacers( child, cutoff );
		changed = changed || next !== child;
		return next;
	} );
	const placed = placeChildren( { ...node, children } );
	if ( ! placed ) {
		// Unchanged below too: never rebuild a tree to reproduce itself.
		return changed ? { ...node, children } : node;
	}
	const packed: FlameNode[] = [];
	let cursor = node.t;
	placed.ordered.forEach( ( child, i ) => {
		if ( placed.gaps[ i ] > cutoff ) {
			packed.push( {
				name: '',
				value: placed.gaps[ i ],
				t: cursor,
				spacer: true,
				children: [],
			} );
		}
		packed.push( child );
		cursor = child.t + ( child.value || 0 );
	} );
	return { ...node, children: packed };
};

/**
 * Insert transparent spacer children so proportional packing lands every frame
 * at its true chronological position.
 *
 * `treemapDice` scales a parent's children by `parentWidth / parent.value`, so
 * a frame's width is already honest and any shortfall renders as empty space
 * on the right. What it cannot express is a start offset: children pack flush
 * from the left, and the dead time before or between two spans is smeared into
 * them. Handing that time over as a frame of its own is what makes the axis
 * mean something. `reappraiseNode` computes a parent as `raw - Σ children +
 * Σ children`, so the spacers cancel and every node keeps its value.
 *
 * Runs AFTER pruning, deliberately: the prune cutoff and node count must be
 * computed on real frames. That is also why `maxSpacers` exists — pruning caps
 * the rendered frame count, and an unbounded spacer pass would walk straight
 * back through that ceiling, since real spans are almost never contiguous. The
 * budget goes to the WIDEST gaps, which are the ones worth seeing; children
 * after a skipped gap shift left by its width.
 *
 * @param    root       Flame graph root.
 * @param    maxSpacers Spacers to emit at most (default 5000).
 * @return The tree with spacers, or the input when it placed no spacers; never mutated.
 * @testonly Exported for FlameGraph.test.js; the component applies it internally.
 */
export const withTimeSpacers = (
	root: FlameNode | null,
	maxSpacers: number = PRUNE_HARD_MAX_NODES
): FlameNode | null => {
	if ( ! root ) {
		return root;
	}
	const gaps: number[] = [];
	collectGaps( root, gaps );
	let cutoff = 0;
	if ( gaps.length > maxSpacers ) {
		gaps.sort( ( a, b ) => b - a );
		cutoff = gaps[ maxSpacers ];
	}
	return insertSpacers( root, cutoff );
};

/**
 * Flame graph component.
 *
 * The chart is built once and updated in place each time `data` is a new
 * tree, so an auto-refresh neither flickers nor loses the viewer's zoom and
 * tooltip.
 *
 * @param props Component props.
 * @return Rendered component.
 */
export default function FlameGraph( {
	data,
	onRevealEntry,
	order = [],
}: {
	/** Flame tree root. */
	data: FlameNode | null;
	/**
	 * Called on Cmd/Ctrl+Click with the position of the log entry the frame
	 * opened at — null for a frame carrying none, an aggregate's or a folded
	 * request's — and the frame's path, root-first frame names; absent
	 * disables reveal.
	 */
	onRevealEntry?: ( i: number | null, path: string[] ) => void;
	/**
	 * The Time Breakdown's categories beside it, in its colour order, which
	 * give each frame its place in CRT's greens.
	 */
	order?: string[];
} ) {
	const containerRef = useRef< HTMLDivElement >( null );
	// The latest order, for the restamps a zoom's timer runs after a render.
	const orderRef = useRef( order );
	orderRef.current = order;
	// The order the frames were last painted in, so a new one repaints them.
	const orderKey = order.join( '\n' );
	const paintedOrderRef = useRef( orderKey );
	// Paint the frames in the latest order, and remember which order it was.
	const repaint = useRef( ( container: HTMLElement ) => {
		paintedOrderRef.current = orderRef.current.join( '\n' );
		restamp( container, orderRef.current );
	} ).current;
	const chartRef = useRef< FlameChart | null >( null );
	const tooltipRef = useRef< Tooltip | null >( null );
	const metaClickRef = useRef( false ); // Cmd/Ctrl held at the last mousedown.
	const zoomedNodeRef = useRef< string[] | null >( null ); // zoomed path.

	const prunedData = useMemo( () => pruneFlameGraph( data ), [ data ] );
	// Spacers ride the same ceiling pruning enforces.
	const framedData = useMemo( () => {
		if ( ! prunedData ) {
			return prunedData;
		}
		const room = Math.max(
			0,
			PRUNE_HARD_MAX_NODES - countNodes( prunedData )
		);
		return withTimeSpacers( prunedData, room );
	}, [ prunedData ] );

	// Build the chart on first run; update it in place on every later one.
	useEffect( () => {
		if ( ! framedData || ! containerRef.current ) {
			return;
		}

		const container = containerRef.current;
		const width = container.clientWidth || 800;

		// Category palette: a span reads the same color everywhere.
		const colorMapper = createColorMapper();

		if ( chartRef.current ) {
			const tooltipHasState = tooltipRef.current?.hasState?.();

			// Update in place — rebuilding the chart flickers.
			chartRef.current
				.width( width )
				.setColorMapper( colorMapper )
				.transitionDuration( 0 );
			chartRef.current.update( framedData );

			// Re-zoom to where the viewer was before the data changed.
			if ( zoomedNodeRef.current ) {
				const selection = d3
					.select< HTMLDivElement, LaidFrame >( container )
					.datum();
				const targetNode = findNodeByPath(
					selection,
					zoomedNodeRef.current
				);
				if ( targetNode ) {
					chartRef.current.zoomTo( targetNode );
				}
			}
			// After the re-zoom: it rebuilds the frames, unstamped.
			repaint( container );

			// Restore tooltip state (else it vanishes on refresh/zoom).
			if ( tooltipHasState ) {
				tooltipRef.current?.restore?.();
			}
		} else {
			// First run: build the chart and its tooltip.
			const tip = createTooltip();
			tooltipRef.current = tip;

			const chart = flamegraph()
				.width( width )
				.cellHeight( 20 )
				.transitionDuration( 0 ) // no transitions for auto-refresh.
				.minFrameSize( 0 )
				.sort( compareFrames )
				.title( '' )
				.getName( frameName )
				// Keep the object: only a function is kept; true no-ops.
				.tooltip( tip )
				.selfValue( false )
				.setColorMapper( colorMapper )
				.onClick( ( d ) => {
					// Cmd/Ctrl+Click: reveal in log table.
					if ( d?.data?.spacer ) {
						return;
					}
					if ( onRevealEntry && d && metaClickRef.current ) {
						metaClickRef.current = false;
						onRevealEntry( frameEntry( d ), getNodePath( d ) );
						return;
					}

					// Remember the zoom so a refresh can return to it.
					zoomedNodeRef.current = d ? getNodePath( d ) : null;

					// 305ms: just past the 300ms zoom mousedown enabled.
					setTimeout( () => {
						if ( chartRef.current ) {
							chartRef.current.transitionDuration( 0 );
						}
						// New frames; unstamped.
						repaint( container );
					}, 305 );
				} );

			chartRef.current = chart;
			d3.select( container ).datum( framedData ).call( chart );
			repaint( container );

			// Track Cmd/Ctrl on mousedown (more reliable than click on Mac).
			container.addEventListener( 'mousedown', ( e ) => {
				metaClickRef.current = e.metaKey || e.ctrlKey;
			} );
		}
	}, [ framedData, onRevealEntry, repaint ] );

	// Tear down on unmount; tooltips live on <body>, outside React's reach.
	useEffect( () => {
		const container = containerRef.current;
		return () => {
			if ( chartRef.current?.destroy ) {
				chartRef.current.destroy();
			}
			if ( container ) {
				d3.select( container ).selectAll( '*' ).remove();
			}
			tooltipRef.current?.destroy?.();
			// Sweep any tip d3-flame-graph created behind our back.
			d3.selectAll( '.d3-flame-graph-tip' ).remove();
			chartRef.current = null;
			tooltipRef.current = null;
			zoomedNodeRef.current = null;
		};
	}, [] );

	// Refit on CONTAINER resize; a window listener misses panel resizes.
	useContainerRefit(
		containerRef,
		() => {
			if (
				! chartRef.current ||
				! containerRef.current ||
				! framedData
			) {
				return;
			}
			chartRef.current.width( containerRef.current.clientWidth || 800 );
			d3.select( containerRef.current )
				.datum( framedData )
				.call( chartRef.current );
			repaint( containerRef.current );
		},
		// The dep that binds the observer: the empty state has no container.
		[ framedData ]
	);

	// A new ranking under the same data repaints the frames it already drew.
	useEffect( () => {
		if (
			paintedOrderRef.current !== orderKey &&
			chartRef.current &&
			containerRef.current
		) {
			repaint( containerRef.current );
		}
	}, [ orderKey, repaint ] );

	// Gate the empty state on original data; pruning must not fake "no data".
	if ( ! data || ! data.children || data.children.length === 0 ) {
		return (
			<div className="event-logger-flame-empty newspack-nodes-empty-state">
				<p>
					{ __(
						'No flame graph data available.',
						'newspack-event-logger-nodes'
					) }
				</p>
			</div>
		);
	}

	/**
	 * Forget the tooltip when the pointer leaves, so a refresh never revives
	 * it.
	 */
	const handleMouseLeave = () => {
		tooltipRef.current?.clearState?.();
	};

	/**
	 * Animate the zoom about to happen: d3-flame-graph reads the duration when
	 * it handles the click, and the chart's own onClick zeroes it again once
	 * the animation has run.
	 */
	const handleMouseDown = () => {
		if ( chartRef.current ) {
			chartRef.current.transitionDuration( 300 );
		}
	};

	// Handlers are auxiliary (tooltip/transition); D3 owns the interactive SVG.
	return (
		<div
			ref={ containerRef }
			role="presentation"
			className="event-logger-flame-graph"
			style={ { width: '100%', minHeight: '200px' } }
			onMouseLeave={ handleMouseLeave }
			onMouseDown={ handleMouseDown }
		/>
	);
}
