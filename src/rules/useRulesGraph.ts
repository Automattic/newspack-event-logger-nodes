/**
 * useRulesGraph — the per-URL logging-ruleset editor's node graph, clipped onto
 * the canonical rule-#2 backbone (`_command_interpreter` → `_router`) through
 * the substrate's HTTP boundary node:
 *
 *   _http       (HttpOutNode) — the POST /command egress; `.client` is the
 *               transport it POSTs through
 *   rules:fetch (Fetcher) → rules:shell/_http/rules, asking for `dump`
 *   rules:in    (Tee) → rules:view (a RulesView slice), repainted by every
 *               `dump`, then → rules:fetch, settling the ask
 *
 * Nothing here pairs a reply with its request, because the addressing already
 * is the correlation. Each MUTATING command owns its own nodes — one
 * `useCommandOnce` each, scoped `rules:save`, `rules:upsert`, `rules:delete`
 * and `rules:reset` — and every scope mints FROM its own receiver Tee, so the
 * server's TO=FROM reply lands on exactly the Tee that asked. There is no id in
 * `message[ID]`, no `replies` map and nothing keyed by one; sending several
 * commands in one tick means more nodes, never one node telling replies apart.
 *
 * `dump` is the odd one out, deliberately: it is a publish, not an await. The
 * `rules:fetch` Fetcher asks for it FROM the `rules:in` Tee, targeting the
 * editor's `rules:shell` Tap (observable at `connect rules:shell`), so its
 * reply lands back on that Tee and fans into `rules:view`, the render model
 * every consumer reads, and then into the Fetcher, which settles the ask. It
 * passes no `<receiver>:current` gate, because every dump asks the same `[]`:
 * a gate cannot tell a stale reply from a fresh one, and the last one wins.
 * That target is also what mounts the Tap: the exospine claims the group a
 * built node targets.
 *
 * Either way the Router peels `rules:shell` and `_http` off the TO, HttpOutNode
 * POSTs, and the reply routes home by the TO the server echoed.
 *
 * The wire contract mirrors `Rules_CI_Node`: `save` and `upsert` pass the raw
 * JSON as a single argument token (the handler `json_decode`s `$args[0]`),
 * `delete` passes the id as a positional token, and `dump` and `reset` take no
 * arguments. Every successful mutation re-`dump`s, so the table repaints from
 * the server rather than from a locally patched copy; a refusal leaves the
 * server unchanged, so it repaints nothing.
 *
 * Nothing is injected: HttpOutNode defaults its own client lazily, and tests
 * seam at `fetch` (`installFakeCommandWire`), so packing, the POST, the Router
 * and the interpreter all run for real.
 */

import { useCallback, useEffect, useRef, useState } from '@wordpress/element';
import {
	Core,
	isFetcherNode,
	mountExospine,
	useNodeField,
	formatCommandArgs,
	ensureSession,
} from '@newspack-nodes/runtime';

import { views } from './nodes/register';
import { useCommandOnce } from '@newspack-nodes/shared/hooks/useCommandOnce';
import {
	holdsSlice,
	isSliceViewNode,
} from '@newspack-nodes/shared/nodes/slice-view-node';
import { egressPath } from '@newspack-nodes/shared/helpers/egressPath';
import { GROUPS } from '../overview/constants';
import type { CommandInterpreterNode } from '@newspack-nodes/runtime';
import type { CommandAnswer } from '@newspack-nodes/shared/hooks/useCommandOnce';
import type { Rule } from './nodes/register';

/** The `rules:view` render model. */
interface RulesModel {
	rules: Rule[];
	loading: boolean;
	error: string | null;
}

/** The ruleset table and the commands that change it. */
interface RulesGraph {
	rules: Rule[];
	loading: boolean;
	error: string | null;
	dump: () => void;
	saveAll: ( rules: Rule[] ) => void;
	upsert: ( rule: Rule ) => void;
	remove: ( id: string ) => void;
	reset: () => void;
}

/** The server-side CI mount every command here is addressed to. */
const RULES_CI = 'rules';

/** The Tee `dump` is asked FROM and, by TO=FROM, receives its reply. */
const RECV = 'rules:in';

/** The slice view holding the table's render model. */
const VIEW = 'rules:view';

/** The Fetcher that asks for `dump`, targeting the editor's egress. */
const FETCH = 'rules:fetch';

/**
 * Ask the `rules` CI to re-dump, FROM the table's own receiver Tee: the server
 * echoes TO=FROM, so the reply lands on `rules:in`, fans into `rules:view` and
 * repaints the table. That repaint IS the result — nothing is returned and a
 * caller never awaits one. The ask supersedes one still standing, because a
 * dump after a mutation must go out even while an earlier dump is unanswered.
 */
function fireDump() {
	Core.nodeOf( FETCH, isFetcherNode )?.askNow( [] );
}

/**
 * Mount the ruleset editor's graph and return the table with its CRUD commands.
 *
 * Each mutation's answer lands on the node that asked, and a successful one
 * re-dumps — so the TABLE repaints one round trip after the mutation settles.
 * Read the rules from the returned `rules`, never from a mutation's outcome.
 *
 * @param opts Options.
 * @return The `rules:view` render model plus the CRUD callbacks. `loading`
 *         starts true and clears on the first `dump` reply; `error` carries a
 *         `dump` failure's banner — a mutation's failure goes to `onMutation`
 *         instead, leaving the banner for the caller to own.
 */
export function useRulesGraph(
	opts: {
		/**
		 * Fired once per mutation reply. A refusal arrives here rather than as
		 * a rejected promise: the answer lands a tick later, on the node that
		 * asked for it.
		 */
		onMutation?: ( outcome: {
			verb: string;
			error: string | null;
		} ) => void;
	} = {}
): RulesGraph {
	const { onMutation } = opts;
	const optsRef = useRef( opts );
	optsRef.current = opts;

	const interpreterRef = useRef< CommandInterpreterNode | null >( null );

	// Bumped on every rebuild so useNodeField re-subscribes to the fresh view.
	const [ , bumpBuild ] = useState( 0 );

	useEffect( () => {
		const build = ( {
			interpreter,
		}: {
			interpreter: CommandInterpreterNode;
		} ) => {
			const recv = interpreter.makeNode( 'Tee', RECV );
			interpreter.makeNode( views.RulesView, VIEW );
			interpreter
				.makeNode( 'Fetcher', FETCH, [ RECV, 'dump' ] )
				.connectNode( egressPath( GROUPS.rules, RULES_CI ) );
			// No answers() gate: every dump asks the same, and the last wins.
			recv.connectNode( VIEW );
			recv.connectNode( FETCH );

			interpreterRef.current = interpreter;

			bumpBuild( ( n ) => n + 1 );

			// One dump once the session is up; its reply repaints the table.
			ensureSession().then( () => {
				if ( interpreterRef.current !== interpreter ) {
					return; // unmounted or rebuilt while /auth was in flight
				}
				fireDump();
			} );

			return () => {
				interpreterRef.current = null;
			};
		};

		const { teardown } = mountExospine( build );
		return teardown;
	}, [] );

	// One one-shot per command; a success re-dumps, a refusal only reports.
	const onMutationRef = useRef( onMutation );
	onMutationRef.current = onMutation;
	const settle = useCallback(
		( verb: string ) =>
			( { error }: CommandAnswer ) => {
				if ( ! error ) {
					fireDump();
				}
				onMutationRef.current?.( { verb, error } );
			},
		[]
	);

	// A document cannot address a reply: save sends no subject, upsert an id.
	const saveOnce = useCommandOnce( {
		group: GROUPS.rules,
		ci: RULES_CI,
		command: 'save',
		sendsOnRemoval: true,
		subjectOf: () => null,
		onDone: settle( 'save' ),
	} );
	const upsertOnce = useCommandOnce( {
		group: GROUPS.rules,
		ci: RULES_CI,
		command: 'upsert',
		sendsOnRemoval: true,
		subjectOf: ( [ rule ] ) => JSON.parse( rule ).id ?? null,
		onDone: settle( 'upsert' ),
	} );
	const deleteOnce = useCommandOnce( {
		group: GROUPS.rules,
		ci: RULES_CI,
		command: 'delete',
		sendsOnRemoval: true,
		onDone: settle( 'delete' ),
	} );
	const resetOnce = useCommandOnce( {
		group: GROUPS.rules,
		ci: RULES_CI,
		command: 'reset',
		sendsOnRemoval: true,
		onDone: settle( 'reset' ),
	} );

	const dump = useCallback( () => fireDump(), [] );

	// save/upsert: the JSON is ONE token, the command's `rules` or `rule` arg.
	const saveAll = useCallback(
		( rules: Rule[] ) => saveOnce.run( [ JSON.stringify( rules ) ] ),
		[ saveOnce.run ] // eslint-disable-line react-hooks/exhaustive-deps
	);

	const upsert = useCallback(
		( rule: Rule ) => upsertOnce.run( [ JSON.stringify( rule ) ] ),
		[ upsertOnce.run ] // eslint-disable-line react-hooks/exhaustive-deps
	);

	const remove = useCallback(
		( id: string ) => deleteOnce.run( formatCommandArgs( [ id ] ) ),
		[ deleteOnce.run ] // eslint-disable-line react-hooks/exhaustive-deps
	);

	const reset = useCallback(
		() => resetOnce.run( [] ),
		[ resetOnce.run ] // eslint-disable-line react-hooks/exhaustive-deps
	);

	const view = useNodeField( VIEW, isSliceViewNode, 'view' );
	const model = holdsSlice< RulesModel >( view, 'rules' ) ? view : undefined;
	return {
		rules: model?.rules ?? [],
		loading: model?.loading ?? true,
		error: model?.error ?? null,
		dump,
		saveAll,
		upsert,
		remove,
		reset,
	};
}
