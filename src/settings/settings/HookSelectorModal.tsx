/**
 * Hook picker for the rule editor.
 *
 * Presents the registered-hook taxonomy as a collapsible tree of categories so
 * a rule's hook list is built from thousands of names without scrolling one
 * flat list. `useHookCatalogGraph` supplies the taxonomy and `useMultiSelect`
 * holds the pending selection, which leaves here only on Apply; this file owns
 * the search filter, the per-category counts and the tree itself.
 */

import { useState, useMemo, useCallback, useRef } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { CheckboxControl, Spinner } from '@wordpress/components';

import { useHookCatalogGraph } from '../hooks/useHookCatalogGraph';
import '../styles/hook-selector.scss';
import { useMultiSelect } from '../../hooks/useMultiSelect';
import SelectorModal from './SelectorModal';
import type { DialogHandle } from '@newspack-nodes/shared/hooks/useDialog';

/**
 * Hook names the tree stars and the "Recommended" button selects.
 *
 * PHP publishes the `recommended_log_events` config list on the window, as an
 * inline script printed before this bundle, so the set is settled at module
 * load. The button REPLACES the pending selection with it rather than adding
 * to it, and a star binds nothing: each rule's own `hooks` list decides what a
 * request instruments, so this is a menu.
 */
const RECOMMENDED_HOOKS = new Set( window.newspackNodesRecommendedHooks || [] );

/**
 * Hook names "Plugin time" and the rule editor's "Measure plugin time" add.
 *
 * PHP publishes the `owner_time_events` config list on the window, as it does
 * the recommended one, already less every noisy name.
 */
export const PLUGIN_TIME_HOOKS = window.newspackNodesOwnerTimeEvents || [];

/** One category's counts: its bulk-selectable, chosen, total and starred. */
interface CategoryCounts {
	selectable: number;
	selectableSelected: number;
	selected: number;
	total: number;
	recommended: number;
}

/**
 * Hook Selector Modal component.
 *
 * A closed picker renders nothing and passes `isOpen` down to the catalog
 * hook, which then mounts no nodes and asks the server for nothing. Closing it
 * clears no state, so a caller that leaves it mounted finds the search term
 * and the expanded categories still there on reopen, while the pending
 * selection resets to `selected`.
 *
 * Searching drops the categories that match nothing and expands none of the
 * rest, so a matched name shows only inside a category already open; "Select
 * Matches" takes every match that is not noisy either way, and counts the
 * ones it would add: those not chosen already.
 *
 * @param props Component props.
 * @return Rendered component, or null while closed.
 */
export default function HookSelectorModal( {
	isOpen,
	onClose,
	selected = [],
	onSelect,
	mode = 'exclude',
}: {
	/** Whether the modal is open. */
	isOpen: boolean;
	/** Runs once a close has played the exit. */
	onClose: () => void;
	/** Hooks the modal opens with; reopening resets to these. */
	selected?: string[];
	/** Called on Apply with the selected hook names. */
	onSelect: ( hooks: string[] ) => void;
	/** Title wording: 'exclude' asks which hooks to skip, 'include' which to log. */
	mode?: 'exclude' | 'include';
} ) {
	const [ search, setSearch ] = useState( '' );
	const [ expandedCategories, setExpandedCategories ] = useState(
		new Set< string >()
	);
	const chosen = useMultiSelect( { selected, isOpen } );
	const handle = useRef< DialogHandle | null >( null );

	// The taxonomy arrives on a batched poll that `isOpen` gates.
	const { hooksByCategory, descriptions, noisy, loading, error } =
		useHookCatalogGraph( { isOpen } );

	// `list_hooks` names the noisy hooks; bulk selections leave them out.
	const noisySet = useMemo( () => new Set( noisy ), [ noisy ] );
	const selectable = useCallback(
		( hooks: string[] ) =>
			hooks.filter( ( hook ) => ! noisySet.has( hook ) ),
		[ noisySet ]
	);

	const filteredCategories = useMemo( () => {
		const searchLower = search.toLowerCase();
		const result: Record< string, string[] > = {};

		Object.entries( hooksByCategory ).forEach( ( [ category, hooks ] ) => {
			const filtered = hooks.filter( ( hook ) =>
				hook.toLowerCase().includes( searchLower )
			);
			if ( filtered.length > 0 ) {
				result[ category ] = filtered;
			}
		} );

		return result;
	}, [ search, hooksByCategory ] );

	// Counts cover the whole category, so the badge ignores the search.
	const categoryCounts = useMemo( () => {
		const counts: Record< string, CategoryCounts > = {};
		Object.entries( hooksByCategory ).forEach( ( [ category, hooks ] ) => {
			const bulk = selectable( hooks );
			counts[ category ] = {
				selectable: bulk.length,
				selectableSelected: bulk.filter( ( h ) => chosen.has( h ) )
					.length,
				selected: hooks.filter( ( h ) => chosen.has( h ) ).length,
				total: hooks.length,
				recommended: hooks.filter( ( h ) => RECOMMENDED_HOOKS.has( h ) )
					.length,
			};
		} );
		return counts;
	}, [ chosen, hooksByCategory, selectable ] );

	/**
	 * Toggle every selectable hook in a category, on unless they are all on.
	 *
	 * A header is a bulk selection, so it leaves noisy hooks alone, and it
	 * toggles the whole category, hooks the search hides included. Its
	 * checked and indeterminate states count exactly the hooks it toggles,
	 * and a category holding none disables it. Its count badge counts every
	 * chosen hook over all of them, so a noisy hook picked on its own still
	 * shows on a collapsed category.
	 *
	 * @param category Category name.
	 */
	const toggleCategory = ( category: string ) => {
		const hooks = selectable( hooksByCategory[ category ] || [] );
		if ( hooks.length > 0 && hooks.every( ( h ) => chosen.has( h ) ) ) {
			chosen.removeAll( hooks );
		} else {
			chosen.addAll( hooks );
		}
	};

	/**
	 * Expand a collapsed category, or collapse an expanded one.
	 *
	 * Each category carries its own state, so opening one leaves every other
	 * category exactly as the operator left it.
	 *
	 * @param category Category name.
	 */
	const toggleExpanded = ( category: string ) => {
		const newExpanded = new Set( expandedCategories );
		if ( ! newExpanded.delete( category ) ) {
			newExpanded.add( category );
		}
		setExpandedCategories( newExpanded );
	};

	/**
	 * Every hook the search filter currently leaves visible.
	 *
	 * An empty search leaves every hook visible, which is why "Select All"
	 * and "Select Matches" are one handler behind two labels.
	 *
	 * @return Visible hook names.
	 */
	const getVisibleHooks = (): string[] =>
		Object.values( filteredCategories ).filter( Array.isArray ).flat();

	// Bulk selections skip noisy hooks; a noisy hook stays checkable alone.
	const getSelectableHooks = () => selectable( getVisibleHooks() );

	if ( ! isOpen ) {
		return null;
	}

	const totalSelected = chosen.count;
	const addable = getSelectableHooks().filter(
		( hook ) => ! chosen.has( hook )
	).length;
	const isFiltered = search.length > 0;
	const categoryOrder = Object.keys( filteredCategories ).sort();

	return (
		<SelectorModal
			title={
				mode === 'exclude'
					? __(
							'Select Hooks to Skip',
							'newspack-event-logger-nodes'
					  )
					: __( 'Select Hooks to Log', 'newspack-event-logger-nodes' )
			}
			className="event-logger-hook-selector-modal"
			onClose={ onClose }
			handleRef={ handle }
			search={ search }
			onSearch={ setSearch }
			placeholder={ __( 'Search hooks…', 'newspack-event-logger-nodes' ) }
			actions={
				<>
					<button
						type="button"
						className="button"
						onClick={ () => chosen.addAll( getSelectableHooks() ) }
					>
						{ isFiltered
							? sprintf(
									// translators: %d: number of hooks matching the current search filter.
									__(
										'Select Matches (%d)',
										'newspack-event-logger-nodes'
									),
									addable
							  )
							: __(
									'Select All',
									'newspack-event-logger-nodes'
							  ) }
					</button>
					<button
						type="button"
						className="button"
						onClick={ () =>
							chosen.replaceWith( RECOMMENDED_HOOKS )
						}
					>
						{ __( 'Recommended', 'newspack-event-logger-nodes' ) }
					</button>
					<button
						type="button"
						className="button"
						onClick={ () => chosen.addAll( PLUGIN_TIME_HOOKS ) }
					>
						{ __( 'Plugin time', 'newspack-event-logger-nodes' ) }
					</button>
					<button
						type="button"
						className="button"
						onClick={ () => chosen.removeAll( getVisibleHooks() ) }
					>
						{ isFiltered
							? __(
									'Clear Matches',
									'newspack-event-logger-nodes'
							  )
							: __( 'Clear All', 'newspack-event-logger-nodes' ) }
					</button>
					<button
						type="button"
						className="button button-primary"
						onClick={ () =>
							chosen.apply( onSelect, () => {
								if ( null === handle.current ) {
									throw new Error(
										'HookSelectorModal: dialog handle missing'
									);
								}
								handle.current.close();
							} )
						}
					>
						{ sprintf(
							// translators: %d: number of currently selected hooks.
							__( 'Apply (%d)', 'newspack-event-logger-nodes' ),
							totalSelected
						) }
					</button>
				</>
			}
		>
			{ loading && (
				<div
					className="hook-selector-loading newspack-nodes-status"
					style={ {
						padding: '12px 16px',
						display: 'flex',
						alignItems: 'center',
						gap: '8px',
					} }
				>
					<Spinner />
					<span>
						{ __(
							'Loading registered hooks…',
							'newspack-event-logger-nodes'
						) }
					</span>
				</div>
			) }
			{ error && (
				<div className="hook-selector-error newspack-nodes-status is-error">
					{ error }
				</div>
			) }
			{ categoryOrder
				.filter( ( cat ) => filteredCategories[ cat ] )
				.map( ( category ) => {
					const hooks = filteredCategories[ category ];
					const description = descriptions[ category ] || '';
					const counts = categoryCounts[ category ] || {
						selectable: 0,
						selectableSelected: 0,
						selected: 0,
						total: 0,
						recommended: 0,
					};
					const isExpanded = expandedCategories.has( category );
					const allSelected =
						counts.selectable > 0 &&
						counts.selectableSelected === counts.selectable;
					const someSelected =
						! allSelected && counts.selectableSelected > 0;

					return (
						<div
							key={ category }
							className="hook-selector-category"
						>
							<div
								className={ `hook-selector-category-header newspack-nodes-interactive-row${
									allSelected ? ' is-selected' : ''
								}` }
								role="button"
								tabIndex={ 0 }
								onClick={ () => toggleExpanded( category ) }
								onKeyDown={ ( e ) => {
									if ( e.key === 'Enter' || e.key === ' ' ) {
										e.preventDefault();
										toggleExpanded( category );
									}
								} }
							>
								<span className="hook-selector-expand">
									{ isExpanded ? '▼' : '▶' }
								</span>
								<CheckboxControl
									checked={ allSelected }
									indeterminate={ someSelected }
									disabled={ 0 === counts.selectable }
									onChange={ () =>
										toggleCategory( category )
									}
									onClick={ ( e ) => e.stopPropagation() }
								/>
								<span className="hook-selector-category-name">
									{ category }
									{ counts.recommended > 0 && (
										<span className="hook-selector-recommended">
											★{ counts.recommended }
										</span>
									) }
								</span>
								<span className="hook-selector-category-desc">
									{ description }
								</span>
								<span className="hook-selector-category-count newspack-nodes-badge">
									{ counts.selected }/{ counts.total }
								</span>
							</div>

							{ isExpanded && (
								<div className="hook-selector-hooks">
									{ hooks.map( ( hook ) => {
										const isRecommended =
											RECOMMENDED_HOOKS.has( hook );
										const isSelected = chosen.has( hook );
										const hookId = `hook-${ hook.replace(
											/[^a-z0-9]/gi,
											'-'
										) }`;
										return (
											<label
												key={ hook }
												htmlFor={ hookId }
												className={ `hook-selector-hook newspack-nodes-interactive-row${
													isSelected
														? ' is-selected'
														: ''
												}${
													isRecommended
														? ' hook-selector-hook-recommended'
														: ''
												}` }
											>
												<CheckboxControl
													id={ hookId }
													checked={ chosen.has(
														hook
													) }
													onChange={ () =>
														chosen.toggle( hook )
													}
												/>
												<span className="hook-selector-hook-name">
													{ hook }
													{ isRecommended && (
														<span className="hook-selector-recommended-star">
															★
														</span>
													) }
													{ noisySet.has( hook ) && (
														<span className="hook-selector-noisy">
															{ __(
																'noisy',
																'newspack-event-logger-nodes'
															) }
														</span>
													) }
												</span>
											</label>
										);
									} ) }
								</div>
							) }
						</div>
					);
				} ) }
		</SelectorModal>
	);
}
