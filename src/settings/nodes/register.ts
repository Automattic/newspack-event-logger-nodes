/**
 * The settings bundle's slice views, declared rather than subclassed.
 *
 * `registerSliceViews` builds each class and merges it into
 * `CommandInterpreterNode.includeNodes`, the name table the debug console's
 * `make_node` and `help` read. That table is a static per bundle, so
 * `useHookCatalogGraph` reaches the class through the `views` export rather
 * than by name.
 */

import { __ } from '@wordpress/i18n';
import {
	arrayOf,
	isRecord,
	isString,
	optional,
	recordOf,
	shaped,
} from '@newspack-nodes/runtime/guards';
import { registerSliceViews } from '@newspack-nodes/shared/nodes/slice-view-node';

/** The `performance` CI's `list_hooks` answer, as far as the picker reads. */
interface HookCatalog {
	category_descriptions?: Record< string, unknown >;
	hooks_by_category: Record< string, string[] >;
	noisy?: string[];
}

/** A list of hook names. */
const isNames = arrayOf( isString );

/**
 * `list_hooks`'s answer as far as the picker reads it. A description is the
 * site's own option merged unvalidated
 * (`Hook_Categorizer::get_descriptions()`), so its values are read one by one.
 */
const isHookCatalog = shaped< HookCatalog >( {
	category_descriptions: optional( isRecord ),
	hooks_by_category: recordOf( isNames ),
	noisy: optional( isNames ),
} );

/**
 * The descriptions that are text, by category.
 *
 * @param descriptions Category => its description, as the answer holds it.
 * @return Category => its description.
 */
const textDescriptions = (
	descriptions: Record< string, unknown >
): Record< string, string > =>
	Object.fromEntries(
		Object.entries( descriptions ).filter(
			( entry ): entry is [ string, string ] =>
				'string' === typeof entry[ 1 ]
		)
	);

/** The view classes, handed to `addSliceFetcher` as its `viewClass`. */
export const views = registerSliceViews( {
	/**
	 * `hook-catalog:view` — the registered-hook taxonomy behind the hook picker.
	 *
	 * The `performance` CI's `list_hooks` command answers a PHP array. The
	 * picker needs three of its five fields: the category-to-hooks map it
	 * lists, the one-liners it prints beside each category name, and the
	 * `noisy` names no bulk selection takes. The descriptions fall back to an
	 * empty map because the modal subscripts them per category as it renders,
	 * and `noisy` to an empty list.
	 *
	 * `hooksByCategory` starts null, the only mark of a taxonomy that has not
	 * arrived — `useHookCatalogGraph` derives the picker's spinner from it, so
	 * this model declares no `loading` of its own. An empty map is an answer
	 * like any other and settles the spinner.
	 *
	 * `error` is the refusal the modal shows, and it also stops the spinner,
	 * which a null `hooksByCategory` would otherwise keep turning. A TM_ERROR
	 * is one refusal: it keeps the taxonomy on screen and adds its error. An
	 * answer the picker does not read is the other: it empties the taxonomy
	 * on screen and publishes its own error. Either way the poll recovers,
	 * because the next answer the picker reads refills it and clears the
	 * error.
	 */
	HookCatalogView: {
		empty: {
			hooksByCategory: null,
			descriptions: {},
			noisy: [],
			error: null,
		},
		parse: ( payload ) =>
			isHookCatalog( payload )
				? {
						hooksByCategory: payload.hooks_by_category,
						descriptions: textDescriptions(
							payload.category_descriptions ?? {}
						),
						noisy: payload.noisy ?? [],
						error: null,
				  }
				: {
						hooksByCategory: null,
						descriptions: {},
						noisy: [],
						error: __(
							'list_hooks answered a catalog this picker does not read.',
							'newspack-event-logger-nodes'
						),
				  },
	},
} );
