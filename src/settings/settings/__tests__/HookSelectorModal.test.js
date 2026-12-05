/* global KeyboardEvent */
/**
 * Tests for HookSelectorModal — renders a category-grouped checkbox tree from
 * the render model published by useHookCatalogGraph. The modal is purely
 * presentational over the hook's `{ hooksByCategory, loading, error }`
 * shape, so these tests mock the hook directly. The hook's own tests
 * (../../hooks/__tests__/useHookCatalogGraph.test.js) cover the graph wiring.
 */

// Mock useHookCatalogGraph; state on globalThis (jest.mock can't see locals).
jest.mock( '../../hooks/useHookCatalogGraph', () => ( {
	__esModule: true,
	useHookCatalogGraph: jest.fn( ( opts ) => {
		global.__hookcatalogLastIsOpen = opts ? opts.isOpen : undefined;
		// The hook returns every field; a test names the ones it is about.
		return {
			hooksByCategory: {},
			descriptions: {},
			noisy: [],
			loading: false,
			error: null,
			...global.__hookcatalogMockModel,
		};
	} ),
} ) );

beforeAll( () => {
	window.newspackNodesRecommendedHooks = [ 'init', 'shutdown' ];
	window.newspackNodesOwnerTimeEvents = [ 'kea_7746_boot', 'kea_7746_done' ];
} );

import { throughExit } from '@newspack-nodes/shared/test-utils/answerConfirm';

let React;
let HookSelectorModal;
beforeAll( () => {
	React = require( 'react' );
	HookSelectorModal = require( '../HookSelectorModal' ).default;
} );

const HOOKS = {
	Lifecycle: [ 'init', 'shutdown', 'wp_loaded' ],
	'REST API': [ 'rest_api_init' ],
};

function productRootClasses( element ) {
	return Array.from( element.classList ).filter(
		( className ) =>
			'topology-app' === className ||
			className.startsWith( 'theme-' ) ||
			className.startsWith( 'newspack-nodes-' )
	);
}

describe( 'HookSelectorModal', () => {
	const mounted = [];

	function mount( props ) {
		const {
			renderComponent,
		} = require( '../../../test-helpers/renderHook' );
		const r = renderComponent(
			React.createElement( HookSelectorModal, props )
		);
		mounted.push( r );
		return r;
	}

	beforeEach( () => {
		global.__hookcatalogMockModel = { hooksByCategory: {}, loading: false };
		global.__hookcatalogLastIsOpen = undefined;
	} );

	afterEach( () => {
		while ( mounted.length ) {
			mounted.pop().unmount();
		}
	} );

	it( 'renders nothing when isOpen=false', () => {
		mount( {
			isOpen: false,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		// The modal portals to document.body, so the container proves nothing.
		expect(
			document.body.querySelector( '.event-logger-hook-selector-modal' )
		).toBeNull();
	} );

	it( 'passes isOpen through to useHookCatalogGraph', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		expect( global.__hookcatalogLastIsOpen ).toBe( true );
	} );

	it( 'renders the description the server ships for a category', () => {
		// The server ships each category's description; the modal holds no
		// map of its own.
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			descriptions: { Lifecycle: 'Core request lifecycle' },
			loading: false,
		};
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		// The modal renders through a portal, not into `container`.
		expect( document.body.textContent ).toContain(
			'Core request lifecycle'
		);
	} );

	it( 'draws on the shared medium box under the skinned portal host', () => {
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		const frame = document.querySelector(
			'.event-logger-hook-selector-modal'
		);
		expect( frame ).toBeTruthy();
		expect( productRootClasses( frame ) ).toEqual( [
			'newspack-nodes-modal',
			'newspack-nodes-modal--medium',
		] );
		// The shared portal host wears the skin, so the box needs none.
		expect(
			frame.parentElement.closest(
				'.newspack-nodes-skin-root.newspack-nodes-theme.newspack-nodes-ui'
			)
		).not.toBeNull();
	} );

	it( 'renders categories from the hook model', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		expect( document.body.textContent ).toContain( 'Lifecycle' );
		expect( document.body.textContent ).toContain( 'REST API' );
		const category = document.querySelector( '.hook-selector-category' );
		expect( category.classList.contains( 'newspack-nodes-card' ) ).toBe(
			false
		);
		expect(
			category
				.querySelector( '.hook-selector-category-header' )
				.classList.contains( 'button' )
		).toBe( false );
	} );

	it( 'shows a spinner while loading', () => {
		global.__hookcatalogMockModel = { hooksByCategory: {}, loading: true };
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		expect( document.body.textContent ).toContain(
			'Loading registered hooks'
		);
	} );

	it( 'shows the refusal the catalog publishes', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: {},
			loading: false,
			error: 'kea-8012 catalog refused',
		};
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		expect(
			document.body.querySelector( '.hook-selector-error.is-error' )
				?.textContent
		).toBe( 'kea-8012 catalog refused' );
	} );

	it( 'pre-selects passed-in hooks (Apply emits exactly them)', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		const onSelect = jest.fn();
		const onClose = jest.fn();
		mount( {
			isOpen: true,
			onClose,
			selected: [ 'init' ],
			onSelect,
		} );
		const apply = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent.includes( 'Apply' )
		);
		const { act } = require( '../../../test-helpers/renderHook' );
		throughExit( () =>
			act( () => {
				apply.click();
			} )
		);
		expect( onSelect ).toHaveBeenCalledWith( [ 'init' ] );
		expect( onClose ).toHaveBeenCalledTimes( 1 );
	} );

	it( 'Recommended button replaces selection with recommended set', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		const onSelect = jest.fn();
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [ 'rest_api_init' ],
			onSelect,
		} );
		const rec = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent === 'Recommended'
		);
		const apply = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent.includes( 'Apply' )
		);
		const { act } = require( '../../../test-helpers/renderHook' );
		act( () => {
			rec.click();
		} );
		act( () => {
			apply.click();
		} );
		// The seeded rest_api_init goes: Recommended replaces, never adds.
		expect( [ ...onSelect.mock.calls[ 0 ][ 0 ] ].sort() ).toEqual( [
			'init',
			'shutdown',
		] );
	} );

	it( 'expands a category and toggles individual hook checkboxes', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		const onSelect = jest.fn();
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect,
		} );
		const categoryHeader = Array.from(
			document.querySelectorAll( '.hook-selector-category-header' )
		).find( ( el ) => el.textContent.includes( 'Lifecycle' ) );
		const { act } = require( '../../../test-helpers/renderHook' );
		act( () => {
			categoryHeader.click();
		} );
		const initCheckbox = document.querySelector( '#hook-init' );
		expect( initCheckbox ).toBeTruthy();
		act( () => {
			initCheckbox.click();
		} );
		const apply = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent.includes( 'Apply' )
		);
		act( () => {
			apply.click();
		} );
		expect( onSelect ).toHaveBeenCalledWith( [ 'init' ] );
	} );

	it( 'Select All adds every visible hook', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		const onSelect = jest.fn();
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect,
		} );
		const { act } = require( '../../../test-helpers/renderHook' );
		const selectAll = Array.from(
			document.querySelectorAll( 'button' )
		).find( ( b ) => /Select All|Select Matches/.test( b.textContent ) );
		act( () => {
			selectAll.click();
		} );
		const apply = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent.includes( 'Apply' )
		);
		act( () => {
			apply.click();
		} );
		expect( [ ...onSelect.mock.calls[ 0 ][ 0 ] ].sort() ).toEqual( [
			'init',
			'rest_api_init',
			'shutdown',
			'wp_loaded',
		] );
	} );

	it( 'Clear Matches removes only the hooks the search leaves visible', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		const onSelect = jest.fn();
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [ 'init', 'rest_api_init' ],
			onSelect,
		} );
		const { act } = require( '../../../test-helpers/renderHook' );
		const input = document.querySelector( 'input[type="search"], input' );
		act( () => {
			Object.getOwnPropertyDescriptor(
				window.HTMLInputElement.prototype,
				'value'
			).set.call( input, 'rest' );
			input.dispatchEvent( new Event( 'input', { bubbles: true } ) );
		} );
		const clearMatches = Array.from(
			document.querySelectorAll( 'button' )
		).find( ( b ) => 'Clear Matches' === b.textContent );
		act( () => {
			clearMatches.click();
		} );
		const apply = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent.includes( 'Apply' )
		);
		act( () => {
			apply.click();
		} );
		expect( onSelect ).toHaveBeenCalledWith( [ 'init' ] );
	} );

	it( 'unchecks a pre-selected hook on click; Clear All wipes everything', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		const onSelect = jest.fn();
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [ 'init', 'shutdown', 'wp_loaded' ],
			onSelect,
		} );
		const { act } = require( '../../../test-helpers/renderHook' );
		const header = Array.from(
			document.querySelectorAll( '.hook-selector-category-header' )
		).find( ( el ) => el.textContent.includes( 'Lifecycle' ) );
		act( () => {
			header.click();
		} );
		const initCheckbox = document.querySelector( '#hook-init' );
		act( () => {
			initCheckbox.click();
		} );
		const clearAll = Array.from(
			document.querySelectorAll( 'button' )
		).find( ( b ) => /Clear All|Clear Matches/.test( b.textContent ) );
		act( () => {
			clearAll.click();
		} );
		const apply = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent.includes( 'Apply' )
		);
		act( () => {
			apply.click();
		} );
		expect( onSelect ).toHaveBeenCalledWith( [] );
	} );

	it( 'category checkbox selects and clears every hook in that category', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		const onSelect = jest.fn();
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect,
		} );
		const lifecycleHeader = Array.from(
			document.querySelectorAll( '.hook-selector-category-header' )
		).find( ( el ) => el.textContent.includes( 'Lifecycle' ) );
		const categoryCheckbox = lifecycleHeader.querySelector(
			'input[type="checkbox"]'
		);
		const apply = Array.from( document.querySelectorAll( 'button' ) ).find(
			( b ) => b.textContent.includes( 'Apply' )
		);
		const { act } = require( '../../../test-helpers/renderHook' );
		act( () => {
			categoryCheckbox.click();
		} );
		act( () => {
			apply.click();
		} );
		expect( [ ...onSelect.mock.calls.at( -1 )[ 0 ] ].sort() ).toEqual( [
			'init',
			'shutdown',
			'wp_loaded',
		] );

		onSelect.mockClear();
		act( () => {
			categoryCheckbox.click();
		} );
		act( () => {
			apply.click();
		} );
		expect( onSelect ).toHaveBeenLastCalledWith( [] );
	} );

	it( 'expands and collapses a category from keyboard activation', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		const header = Array.from(
			document.querySelectorAll( '.hook-selector-category-header' )
		).find( ( el ) => el.textContent.includes( 'Lifecycle' ) );
		const { act } = require( '../../../test-helpers/renderHook' );
		act( () => {
			header.dispatchEvent(
				new KeyboardEvent( 'keydown', {
					key: 'Enter',
					bubbles: true,
				} )
			);
		} );
		expect( document.querySelector( '#hook-init' ) ).toBeTruthy();
		act( () => {
			header.dispatchEvent(
				new KeyboardEvent( 'keydown', {
					key: ' ',
					bubbles: true,
				} )
			);
		} );
		expect( document.querySelector( '#hook-init' ) ).toBeNull();
	} );

	it( 'collapses an expanded category when its header is clicked twice', () => {
		global.__hookcatalogMockModel = {
			hooksByCategory: HOOKS,
			loading: false,
		};
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		const { act } = require( '../../../test-helpers/renderHook' );
		const header = Array.from(
			document.querySelectorAll( '.hook-selector-category-header' )
		).find( ( el ) => el.textContent.includes( 'Lifecycle' ) );
		act( () => {
			header.click();
		} );
		expect( document.querySelector( '#hook-init' ) ).toBeTruthy();
		act( () => {
			header.click();
		} );
		expect( document.querySelector( '#hook-init' ) ).toBeNull();
	} );

	it( 'renders an empty modal when the hook returns an empty map', () => {
		global.__hookcatalogMockModel = { hooksByCategory: {}, loading: false };
		mount( {
			isOpen: true,
			onClose: jest.fn(),
			selected: [],
			onSelect: jest.fn(),
		} );
		// No category names from HOOKS appear.
		expect( document.body.textContent ).not.toContain( 'Lifecycle' );
	} );

	describe( 'noisy hooks and plugin time', () => {
		const NOISY_HOOKS = {
			Mixed: [ 'kea_7746_init', 'gettext', 'pre_option' ],
		};

		function button( label ) {
			return Array.from( document.querySelectorAll( 'button' ) ).find(
				( b ) => b.textContent.startsWith( label )
			);
		}

		function click( element ) {
			const { act } = require( '../../../test-helpers/renderHook' );
			act( () => {
				element.click();
			} );
		}

		function mountNoisy( selected, noisy = [ 'gettext', 'pre_option' ] ) {
			global.__hookcatalogMockModel = {
				hooksByCategory: NOISY_HOOKS,
				noisy,
				loading: false,
			};
			const onSelect = jest.fn();
			mount( {
				isOpen: true,
				onClose: jest.fn(),
				selected,
				onSelect,
			} );
			return onSelect;
		}

		it( 'Select All skips noisy hooks', () => {
			const onSelect = mountNoisy( [] );
			click( button( 'Select All' ) );
			click( button( 'Apply' ) );
			expect( onSelect ).toHaveBeenCalledWith( [ 'kea_7746_init' ] );
		} );

		it( 'takes noisy from the catalog, never from the hook name', () => {
			const onSelect = mountNoisy( [], [ 'kea_7746_init' ] );
			click( button( 'Select All' ) );
			click( button( 'Apply' ) );
			expect( onSelect.mock.calls[ 0 ][ 0 ].sort() ).toEqual( [
				'gettext',
				'pre_option',
			] );
		} );

		it( 'Select Matches skips a noisy match', () => {
			const onSelect = mountNoisy( [] );
			const { act } = require( '../../../test-helpers/renderHook' );
			const input = document.querySelector(
				'input[type="search"], input'
			);
			act( () => {
				const setter = Object.getOwnPropertyDescriptor(
					window.HTMLInputElement.prototype,
					'value'
				).set;
				setter.call( input, 'e' );
				input.dispatchEvent( new Event( 'input', { bubbles: true } ) );
			} );
			click( button( 'Select Matches' ) );
			click( button( 'Apply' ) );
			expect( onSelect ).toHaveBeenCalledWith( [ 'kea_7746_init' ] );
		} );

		it( 'Plugin time adds the owner list as published', () => {
			const onSelect = mountNoisy( [ 'kea_7746_init' ] );
			click( button( 'Plugin time' ) );
			click( button( 'Apply' ) );
			expect( onSelect.mock.calls[ 0 ][ 0 ].sort() ).toEqual( [
				'kea_7746_boot',
				'kea_7746_done',
				'kea_7746_init',
			] );
		} );

		it( 'marks a noisy hook and leaves it checkable', () => {
			const onSelect = mountNoisy( [] );
			click( document.querySelector( '.hook-selector-category-header' ) );
			const marked = document.querySelectorAll( '.hook-selector-noisy' );
			expect( marked ).toHaveLength( 2 );
			click( document.querySelector( '#hook-gettext' ) );
			click( button( 'Apply' ) );
			expect( onSelect ).toHaveBeenCalledWith( [ 'gettext' ] );
		} );

		it( 'a category header selects only its non-noisy hooks, then clears', () => {
			const onSelect = mountNoisy( [] );
			const checkbox = document.querySelector(
				'.hook-selector-category-header input[type="checkbox"]'
			);
			click( checkbox );
			click( button( 'Apply' ) );
			expect( onSelect ).toHaveBeenLastCalledWith( [ 'kea_7746_init' ] );
			click( checkbox );
			click( button( 'Apply' ) );
			expect( onSelect ).toHaveBeenLastCalledWith( [] );
		} );

		it( 'a noisy-only category header does not read as all-selected', () => {
			global.__hookcatalogMockModel = {
				hooksByCategory: { Noise: [ 'gettext', 'pre_option' ] },
				noisy: [ 'gettext', 'pre_option' ],
				loading: false,
			};
			mount( {
				isOpen: true,
				onClose: jest.fn(),
				selected: [],
				onSelect: jest.fn(),
			} );
			const header = document.querySelector(
				'.hook-selector-category-header'
			);
			expect( header.classList.contains( 'is-selected' ) ).toBe( false );
			click( header.querySelector( 'input[type="checkbox"]' ) );
			expect( button( 'Apply' ).textContent ).toBe( 'Apply (0)' );
		} );

		function search( term ) {
			const { act } = require( '../../../test-helpers/renderHook' );
			const input = document.querySelector(
				'input[type="search"], input'
			);
			act( () => {
				const setter = Object.getOwnPropertyDescriptor(
					window.HTMLInputElement.prototype,
					'value'
				).set;
				setter.call( input, term );
				input.dispatchEvent( new Event( 'input', { bubbles: true } ) );
			} );
		}

		it( 'Select Matches counts the selectable matches it would add', () => {
			mountNoisy( [] );
			search( 'e' );
			expect( button( 'Select Matches' ).textContent ).toBe(
				'Select Matches (1)'
			);
		} );

		it( 'Select Matches does not count a match already chosen', () => {
			mountNoisy( [ 'kea_7746_init' ] );
			search( 'e' );
			expect( button( 'Select Matches' ).textContent ).toBe(
				'Select Matches (0)'
			);
		} );

		function headerOf( name ) {
			return Array.from(
				document.querySelectorAll( '.hook-selector-category-header' )
			).find( ( el ) => el.textContent.includes( name ) );
		}

		it( 'a noisy-only category disables its header and still counts its picks', () => {
			global.__hookcatalogMockModel = {
				hooksByCategory: {
					Noise: [ 'gettext', 'pre_option' ],
					Mixed: [ 'kea_7746_init', 'ngettext' ],
				},
				noisy: [ 'gettext', 'pre_option', 'ngettext' ],
				loading: false,
			};
			mount( {
				isOpen: true,
				onClose: jest.fn(),
				selected: [ 'gettext' ],
				onSelect: jest.fn(),
			} );
			const disabled = Array.from(
				document.querySelectorAll(
					'.hook-selector-category-header input[type="checkbox"]'
				)
			).map( ( input ) => input.disabled );
			expect( disabled ).toEqual( [ false, true ] );
			expect(
				headerOf( 'Noise' ).querySelector(
					'.hook-selector-category-count'
				).textContent
			).toBe( '1/2' );
		} );

		it( 'a lone noisy pick shows on its collapsed category badge only', () => {
			mountNoisy( [ 'gettext' ] );
			const mixed = headerOf( 'Mixed' );
			const checkbox = mixed.querySelector( 'input[type="checkbox"]' );
			expect( document.querySelector( '#hook-gettext' ) ).toBeNull();
			expect(
				mixed.querySelector( '.hook-selector-category-count' )
					.textContent
			).toBe( '1/3' );
			expect( checkbox.checked ).toBe( false );
			expect( checkbox.indeterminate ).toBe( false );
		} );

		it( 'the header checks over selectable hooks while the badge counts all', () => {
			mountNoisy( [ 'gettext', 'pre_option' ] );
			const mixed = headerOf( 'Mixed' );
			const checkbox = mixed.querySelector( 'input[type="checkbox"]' );
			const badge = mixed.querySelector(
				'.hook-selector-category-count'
			);
			expect( badge.textContent ).toBe( '2/3' );
			expect( checkbox.checked ).toBe( false );
			click( checkbox );
			expect( badge.textContent ).toBe( '3/3' );
			expect( checkbox.checked ).toBe( true );
		} );

		it( 'exports the owner list as the window publishes it', () => {
			const mod = require( '../HookSelectorModal' );
			expect( mod.PLUGIN_TIME_HOOKS ).toEqual( [
				'kea_7746_boot',
				'kea_7746_done',
			] );
		} );
	} );
} );
