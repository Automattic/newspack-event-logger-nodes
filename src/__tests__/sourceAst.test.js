/* @jest-environment node */

import {
	parseSource,
	relativeSource,
	scriptFiles,
	sourceFiles,
} from '../test-helpers/sourceAst';
import { walkAst } from '@newspack-nodes/shared/test-utils/scriptAst';

describe( 'the shipped source walk', () => {
	it( 'lists the TypeScript scripts and no test or helper', () => {
		const scripts = scriptFiles().map( relativeSource );

		expect( scripts ).toEqual(
			expect.arrayContaining( [
				'overview/sources.ts',
				'overview/PerformancePage.tsx',
			] )
		);
		expect(
			scripts.filter(
				( file ) =>
					! /\.[jt]sx?$/.test( file ) ||
					/(?:^|\/)(?:__tests__|test-helpers)\//.test( file )
			)
		).toEqual( [] );
	} );

	it( 'lists every stylesheet apart from the scripts', () => {
		const styles = sourceFiles( '.scss' ).map( relativeSource );

		expect( styles ).toContain( 'overview/styles/tables.scss' );
		expect(
			styles.filter( ( file ) => ! file.endsWith( '.scss' ) )
		).toEqual( [] );
	} );

	it( 'parses a .ts module and a .tsx module, each as its extension says', () => {
		const kinds = ( file ) => {
			const seen = new Set();
			walkAst( parseSource( file ), ( node ) => seen.add( node.type ) );
			return seen;
		};

		expect( kinds( 'overview/PerformancePage.tsx' ) ).toContain(
			'JSXOpeningElement'
		);
		expect( kinds( 'overview/sources.ts' ) ).toContain(
			'TSInterfaceDeclaration'
		);
	} );

	it( 'reads `<T>expr` in a .ts module as a type assertion, not JSX', () => {
		const kinds = new Set();
		walkAst(
			parseSource( '__tests__/fixtures/angle-assertion.ts' ),
			( node ) => kinds.add( node.type )
		);

		expect( kinds ).toContain( 'TSTypeAssertion' );
		expect( kinds ).not.toContain( 'JSXElement' );
	} );
} );
