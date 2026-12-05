/**
 * useHookCatalogGraph — the registered-hook taxonomy behind the hook picker, as
 * a batched-poll slice.
 *
 * The ask rides the router's tick, so it travels in the same POST as everything
 * else due that tick, and `isOpen` gates the whole graph: a picker that is
 * never opened mounts no nodes and sends no request.
 *
 * An open picker keeps asking. A refusal publishes an error, which clears the
 * spinner and which the modal shows, and the next answer it reads fills the
 * picker and clears the error; a plugin activated while the picker is on screen
 * reaches the taxonomy on the following tick.
 */

import { useNodeField } from '@newspack-nodes/runtime';
import { useBatchedPoll } from '@newspack-nodes/shared/hooks/useBatchedPoll';
import {
	holdsSlice,
	isSliceViewNode,
} from '@newspack-nodes/shared/nodes/slice-view-node';
import { addSliceFetcher } from '@newspack-nodes/shared/helpers/addSliceFetcher';
import { views } from '../nodes/register';
import { egressPath } from '@newspack-nodes/shared/helpers/egressPath';
import { GROUPS } from '../../overview/constants';

/** Fetcher node: turns each tick into one `list_hooks` command. */
const FETCHER = 'hook-catalog:fetch';

/** Receiver Tee: the Fetcher's FROM, so the CI's reply routes back here. */
const RECEIVER = 'hook-catalog:in';

/** View node: parses the reply and publishes the slice `useNodeField` reads. */
const VIEW = 'hook-catalog:view';

/**
 * Poll cadence. The taxonomy moves when a plugin registers a hook rather than
 * with traffic, so the picker asks on a slow retry instead of every tick.
 */
const POLL_INTERVAL_MS = 10000;

/** The `hook-catalog:view` model. */
interface HookCatalogModel {
	hooksByCategory: Record< string, string[] > | null;
	descriptions: Record< string, string >;
	noisy: string[];
	error: string | null;
}

/**
 * The model read without a view node: a closed picker mounts none, and
 * the first render of an open one precedes the mount. It matches the view
 * class's own empty slice, where `hooksByCategory: null` marks a taxonomy that
 * has not arrived.
 */
const EMPTY: HookCatalogModel = {
	hooksByCategory: null,
	descriptions: {},
	noisy: [],
	error: null,
};

/**
 * Poll the `performance` CI's `list_hooks` command while the picker is open,
 * and hand back the taxonomy it publishes.
 *
 * @param opts Options.
 * @return The taxonomy as a map the modal subscripts before it lands, its
 *         category one-liners, the hook names no bulk selection takes, and
 *         whether the picker is still waiting — true until either a taxonomy
 *         or a refusal arrives — and the refusal, null while there is none.
 */
export function useHookCatalogGraph(
	opts: {
		/** Gate — a picker that is never opened asks for nothing at all. */
		isOpen?: boolean;
	} = {}
): {
	hooksByCategory: Record< string, string[] >;
	descriptions: Record< string, string >;
	noisy: string[];
	loading: boolean;
	error: string | null;
} {
	const { isOpen } = opts;

	useBatchedPoll( {
		build: ( { interpreter, tee } ) =>
			addSliceFetcher( interpreter, {
				fetcher: FETCHER,
				receiver: RECEIVER,
				command: 'list_hooks',
				view: VIEW,
				viewClass: views.HookCatalogView,
				tee,
				target: egressPath( GROUPS.hooks, 'performance' ),
			} ),
		timerName: 'hook-catalog:timer',
		teeName: 'hook-catalog:tee',
		enabled: Boolean( isOpen ),
		intervalMs: POLL_INTERVAL_MS,
	} );

	const view = useNodeField( VIEW, isSliceViewNode, 'view' );
	const model = holdsSlice< HookCatalogModel >( view, 'hooksByCategory' )
		? view
		: EMPTY;

	return {
		hooksByCategory: model.hooksByCategory ?? {},
		descriptions: model.descriptions,
		noisy: model.noisy,
		// A refusal is an answer too: clear the spinner, keep asking.
		loading:
			Boolean( isOpen ) &&
			null === model.hooksByCategory &&
			! model.error,
		error: model.error,
	};
}
