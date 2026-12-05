/**
 * The plugin's shipped source, walked and parsed once per test process.
 *
 * Every contract suite that reads the source text or the JSX tree goes
 * through here, so they agree on which files ship — everything under `src`
 * but `__tests__` and `test-helpers` — and each file is read and parsed once
 * however many suites inspect it.
 */

import fs from 'fs';
import path from 'path';
import { parseScript } from '@newspack-nodes/shared/test-utils/scriptAst';

/** The plugin's `src` directory. */
export const SRC = path.resolve( __dirname, '..' );

const SKIPPED_DIRS = new Set( [ '__tests__', 'test-helpers' ] );

/** A script's extension: `.js`, `.jsx`, `.ts` or `.tsx`. */
const SCRIPT = /\.[jt]sx?$/;

const walk = ( root ) =>
	fs.readdirSync( root, { withFileTypes: true } ).flatMap( ( entry ) => {
		const absolute = path.join( root, entry.name );
		if ( entry.isDirectory() ) {
			return SKIPPED_DIRS.has( entry.name ) ? [] : walk( absolute );
		}
		return SCRIPT.test( entry.name ) || entry.name.endsWith( '.scss' )
			? [ absolute ]
			: [];
	} );

let files = null;
const texts = new Map();
const trees = new Map();

/**
 * Every shipped script and `.scss` file, or those ending in `extension`.
 *
 * @param {string} [extension] A suffix such as `.scss`; omitted, every file.
 * @return {Array<string>} Absolute paths, in directory order.
 */
export const sourceFiles = ( extension = '' ) => {
	files ??= walk( SRC );
	return files.filter( ( file ) => file.endsWith( extension ) );
};

/**
 * Every shipped script, whichever of its four extensions it carries.
 *
 * @return {Array<string>} Absolute paths, in directory order.
 */
export const scriptFiles = () =>
	sourceFiles().filter( ( file ) => SCRIPT.test( file ) );

/**
 * A file's path below `src`, the form every offender list reports.
 *
 * @param {string} file Absolute path.
 * @return {string} The path relative to `src`.
 */
export const relativeSource = ( file ) => path.relative( SRC, file );

/**
 * A file's text, read once.
 *
 * @param {string} file Absolute path, or a path relative to `src`.
 * @return {string} The file's contents.
 */
export const readSource = ( file ) => {
	const absolute = path.resolve( SRC, file );
	if ( ! texts.has( absolute ) ) {
		texts.set( absolute, fs.readFileSync( absolute, 'utf8' ) );
	}
	return texts.get( absolute );
};

/**
 * A script's Babel AST, parsed once, with the plugins its extension needs.
 *
 * @param {string} file Absolute path, or a path relative to `src`.
 * @return {Object} The `File` node.
 */
export const parseSource = ( file ) => {
	const absolute = path.resolve( SRC, file );
	if ( ! trees.has( absolute ) ) {
		trees.set( absolute, parseScript( absolute, readSource( absolute ) ) );
	}
	return trees.get( absolute );
};
