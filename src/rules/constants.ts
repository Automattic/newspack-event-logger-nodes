/**
 * The rule values shared by the two trees that create rules: the one
 * BLANK_RULE definition, and the one guard on a `dump` answer.
 *
 * The settings editor's Add flow (RulesAdmin) and the performance dashboard's
 * "Log this URL" affordance both seed RuleEditModal with a fresh draft and
 * read the rules a `dump` answers. A second copy is how a field added to
 * `Rule` reaches one entry point and not the other. Neither registers the
 * rules view, so the dashboard's bundle does not carry it.
 */

import { __ } from '@wordpress/i18n';
import {
	arrayOf,
	isBoolean,
	isNumber,
	isString,
	oneOf,
	shaped,
} from '@newspack-nodes/runtime/guards';
import type { Rule } from './nodes/register';

/** The `rules` CI's `dump` answer: every rule. */
interface RulesDump {
	rules: Rule[];
}

/** A list of names. */
const isNames = arrayOf( isString );

/** A rule as `wire_shape()` sends one, `Rule::to_array()` field for field. */
const isRule = shaped< Rule >( {
	id: isString,
	pattern: isString,
	action: oneOf( 'log', 'skip' ),
	auto_disable_threshold: isNumber,
	auto_protect_time_threshold: isNumber,
	significant_events: isNames,
	custom_events: isNames,
	hooks: isNames,
	hooks_in: oneOf( 'inline' ),
	log_queries: isBoolean,
	log_http: isBoolean,
	log_plugin_loads: isBoolean,
	trace_hooks: isBoolean,
	trace_callers: isNumber,
	log_memory: isBoolean,
	flush_every_line: isBoolean,
	log_context: isBoolean,
	log_cache: isBoolean,
	log_resources: isBoolean,
	log_php_errors: isBoolean,
	sample_rate: isNumber,
	group_paths: isBoolean,
} );

/** The `rules` CI's `dump`, each rule of its shape. */
export const isRulesDump = shaped< RulesDump >( { rules: arrayOf( isRule ) } );

/**
 * What a reader of a `dump` says of an answer `isRulesDump()` refuses.
 *
 * @return The refusal.
 */
export const rulesDumpRefusal = (): string =>
	__(
		'dump answered rules this editor does not read.',
		'newspack-event-logger-nodes'
	);

/**
 * A brand-new rule draft, in `Rule::to_array()`'s wire shape.
 *
 * Two fields are placeholders the draft cannot fill. The modal refuses to save
 * an empty pattern, and `Rules_CI_Node`'s `upsert` mints the id from whatever
 * pattern the operator types — so a draft on a new pattern appends, and one
 * repeating an existing pattern replaces that rule in place.
 *
 * `action` is `log` because both entry points exist to start logging. A blank
 * draft could as easily have defaulted to the quieter verdict, and then every
 * new rule would open on a form whose payload fields the modal empties on save.
 *
 * `hooks_in` is inline because `Rule`'s constructor pairs a null hook list with
 * the `mc` tier and a real list with `inline`. Which tier a saved rule lands in
 * is `Rule_Set`'s call, re-derived from the hook count on every save.
 *
 * Every diagnostic starts off, as it does on a stored rule that says nothing
 * about it: HTTP spans cost two entries per outbound call, query spans two
 * per query and need SAVEQUERIES, plugin loads two per site-activated plugin,
 * the provenance knobs buy a backtrace at hook firings, a flushed line costs a
 * write of its own, the memory, context, cache and resources switches each
 * add to every record the rule logs, and PHP errors cost an error handler and
 * a row per distinct error.
 */
export const BLANK_RULE: Rule = {
	id: '',
	pattern: '',
	action: 'log',
	auto_disable_threshold: 0,
	auto_protect_time_threshold: 0,
	significant_events: [],
	custom_events: [],
	hooks: [],
	hooks_in: 'inline',
	log_queries: false,
	log_http: false,
	log_plugin_loads: false,
	trace_hooks: false,
	trace_callers: 0,
	log_memory: false,
	flush_every_line: false,
	log_context: false,
	log_cache: false,
	log_resources: false,
	log_php_errors: false,
	sample_rate: 1,
	group_paths: false,
};
