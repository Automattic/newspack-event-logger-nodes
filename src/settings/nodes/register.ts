/**
 * The settings bundle's slice views, declared rather than subclassed.
 *
 * `registerSliceViews` builds each class and merges it into
 * `CommandInterpreterNode.includeNodes`, the name table the debug console's
 * `make_node` and `help` read. That table is a static per bundle, so
 * `useHookCatalogGraph` reaches the class through the `views` export rather
 * than by name.
 */

import { registerSliceViews } from '@newspack-nodes/shared/nodes/slice-view-node';

/** The `performance` CI's `list_hooks` answer. */
interface HookCatalog {
	total_hooks: number;
	categories: Record< string, string >;
	category_descriptions: Record< string, string >;
	hooks_by_category: Record< string, string[] >;
	noisy: string[];
}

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
	 * `error` serves that same spinner, not a display: the modal has no error
	 * UI, and a refusal leaves `hooksByCategory` null, so the field is what
	 * stops the picker spinning for as long as the refusals last. The poll is
	 * what makes a refusal survivable — one tick publishes nothing and the
	 * next fills the picker — so a payload whose `hooks_by_category` is not an
	 * object returns null and keeps the last good taxonomy on screen.
	 */
	HookCatalogView: {
		empty: {
			hooksByCategory: null,
			descriptions: {},
			noisy: [],
			error: null,
		},
		parse: ( payload ) => {
			const hooks = payload as HookCatalog | null;
			return hooks && 'object' === typeof hooks.hooks_by_category
				? {
						hooksByCategory: hooks.hooks_by_category,
						descriptions: hooks.category_descriptions ?? {},
						noisy: hooks.noisy ?? [],
						error: null,
				  }
				: null;
		},
	},
} );
