/**
 * Members d3-flame-graph 4.1.3 ships but does not declare, or declares for a
 * shape it never passes.
 *
 * Its bundled `index.d.ts` covers most of the chart API. Everything here
 * exists in the published bundle (`src/flamegraph.js` defines each), and
 * declaring it restores type-checking across a builder chain that would
 * otherwise go `any` at the first undeclared call.
 *
 * - `getName( fn )` overrides the frame label accessor. The library's own is
 *   `d.data.n || d.data.name`, and a folded frame carries a numeric `n` (the
 *   entry that opened it), so without the override it would be labelled
 *   with a number rather than its name.
 * - `tooltip` is declared upstream as taking a boolean, but the implementation
 *   assigns only when handed a FUNCTION and ignores everything else — a
 *   boolean is silently a no-op. The tooltip object `createTooltip()` builds
 *   is what it actually wants.
 * - `sort( comparator )` is declared upstream over `StackFrame`, but the
 *   chart sorts the laid-out hierarchy, so the comparator receives d3
 *   hierarchy nodes whose `data` is the frame.
 * - `update( data )` is declared upstream over `StackFrame`, whose `children`
 *   are required; a flame tree's spacer carries none.
 * - `zoomTo( node )` zooms to a laid-out node, and upstream omits it.
 */

import type { HierarchyNode } from 'd3';
import type { FlameNode } from '../src/overview/FlameGraph';

declare module 'd3-flame-graph' {
	interface FlameGraph {
		getName(
			val: ( node: HierarchyNode< FlameNode > ) => string
		): FlameGraph;
		tooltip( val: ( ...args: never[] ) => unknown ): FlameGraph;
		sort(
			comparator: (
				a: HierarchyNode< FlameNode >,
				b: HierarchyNode< FlameNode >
			) => number
		): FlameGraph;
		update( data: FlameNode ): void;
		zoomTo( node: HierarchyNode< FlameNode > ): void;
	}
}
