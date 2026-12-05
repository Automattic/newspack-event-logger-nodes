/**
 * Declares the rules editor's one slice view, `rules:view`.
 *
 * `registerSliceViews` builds the class and merges it into
 * `CommandInterpreterNode.includeNodes`, the flat type→class table
 * `resolveClass` reads, so `make_node RulesView` in the debug console names
 * the same node the editor mounts.
 */

import { registerSliceViews } from '@newspack-nodes/shared/nodes/slice-view-node';

/**
 * One rule as the `rules` CI sends it, `Rule::to_array()` with its hooks
 * resolved inline (`Rules_CI_Node::wire_shape()`).
 */
export interface Rule {
	id: string;
	pattern: string;
	action: 'log' | 'skip';
	/**
	 * Per-request occurrences above which auto-tune proposes disabling a hook
	 * or custom event; 0 is off.
	 */
	auto_disable_threshold: number;
	/**
	 * Average ms per call at or above which auto-tune promotes a hook to
	 * significant; 0 is off.
	 */
	auto_protect_time_threshold: number;
	significant_events: string[];
	custom_events: string[];
	hooks: string[];
	hooks_in: 'inline';
	log_queries: boolean;
	log_http: boolean;
	log_plugin_loads: boolean;
	trace_hooks: boolean;
	trace_callers: number;
	log_memory: boolean;
	flush_every_line: boolean;
	log_context: boolean;
	log_cache: boolean;
	log_resources: boolean;
	log_php_errors: boolean;
	sample_rate: number;
	group_paths: boolean;
}

/** The `rules` CI's `dump` answer: every rule. */
export interface RulesDump {
	rules: Rule[];
}

/**
 * The view classes. `useRulesGraph` hands `makeNode` the class itself rather
 * than the name `RulesView`, because every bundle links its own copy of the
 * runtime: `includeNodes` is a per-bundle static, and the name resolves only
 * in a bundle that imported this module.
 */
export const views = registerSliceViews( {
	/**
	 * `rules:view` — the per-URL logging-ruleset editor's table.
	 *
	 * Only `dump` replies reach here: every mutation owns its own
	 * `useCommandOnce` node and its answer lands there. The whole list is
	 * replaced rather than merged, because `dump` always answers with the
	 * complete ruleset, so a rule deleted on the server has to disappear.
	 *
	 * `loading` starts true because an empty ruleset is a real state rather
	 * than a missing answer: no rule matching means nothing is logged, and
	 * `RulesAdmin` renders "No rules configured." for it, so the table must
	 * read "Loading rules…" until the one `dump` the graph fires at mount
	 * lands. A payload carrying no `rules` array publishes an empty table
	 * rather than throwing; a refusal arrives as TM_ERROR instead, and the
	 * base keeps the list already on screen.
	 */
	RulesView: {
		description: 'Owns the per-URL logging-ruleset editor view model.',
		empty: { rules: [], loading: true, error: null },
		parse: ( payload ) => {
			const dump = payload as RulesDump | null;
			return {
				rules: dump && Array.isArray( dump.rules ) ? dump.rules : [],
				loading: false,
				error: null,
			};
		},
	},
} );
