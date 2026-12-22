/**
 * Finds JSX components that are USED but never imported or defined in the same file.
 *
 * Why this exists: a missing import is not a bundler error - Metro bundles the file
 * fine and it only blows up as `Property 'X' doesn't exist` the moment that screen
 * renders on a device. `expo export --platform web` never renders the screens, so the
 * whole test suite stayed green while caller/SOS crashed on Android.
 *
 * Usage: node check_jsx_imports.js <src-dir>
 * Exits 1 when something is missing.
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2];
if (!ROOT) { console.error('usage: node check_jsx_imports.js <src-dir>'); process.exit(2); }

// React Native / React built-ins that need no import in a .js file
const GLOBALS = new Set(['React', 'Fragment']);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); }
    else if (/\.(js|jsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Names brought into scope by imports, declarations, destructuring or assignment. */
function declaredNames(src) {
  const names = new Set(GLOBALS);
  const add = (s) => { if (s) s.split(',').forEach((x) => {
    const n = x.split(/\s+as\s+/).pop().trim().replace(/[{}]/g, '');
    if (n) names.add(n);
  }); };

  // import X, { A, B as C } from '...'   |   import * as NS from '...'
  for (const m of src.matchAll(/import\s+([^;]+?)\s+from\s+['"][^'"]+['"]/g)) {
    const clause = m[1];
    const star = clause.match(/\*\s+as\s+(\w+)/);
    if (star) { names.add(star[1]); continue; }
    const named = clause.match(/\{([^}]*)\}/);
    if (named) add(named[1]);
    const def = clause.replace(/\{[^}]*\}/g, '').replace(/,/g, ' ').trim();
    if (def) names.add(def);
  }
  // const/let/function/class declarations, including destructuring
  for (const m of src.matchAll(/(?:const|let|var|function|class)\s+(\w+)/g)) names.add(m[1]);
  for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) add(m[1]);
  for (const m of src.matchAll(/require\(['"][^'"]+['"]\)\.(\w+)/g)) names.add(m[1]);
  return names;
}

/**
 * Blanks out comments and string literals, keeping line breaks so line numbers stay
 * right. Without this, a doc comment like `GET /ws?token=<JWT>` reads as a JSX tag.
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

function stripNonCode(src) {
  // Strings go too, otherwise a doc line like `GET /ws?token=<JWT>` reads as a JSX tag.
  return stripComments(src)
    .replace(/(['"])(?:\\.|(?!\1)[^\\\n])*\1/g, (m) => ' '.repeat(m.length));
}

/**
 * react-native-svg's web build cannot take an Animated node as a prop: it throws
 * "Cannot read properties of undefined" and blanks the screen. It works fine on a phone,
 * so the crash only shows up in a browser. Screens must use components/ProgressRing,
 * which handles the native/web split in one place. See tong_hop.md §6.0g.
 */
/**
 * react-native-maps has no web implementation: MapView becomes an empty box and the ref
 * loses fitToCoordinates, so `mapRef.current.fitToCoordinates(...)` throws and blanks the
 * whole screen. Screens must use components/AppMap, which returns a no-op ref on web.
 * See tong_hop.md §6.0i.
 */
function rawMapViewUse(src, file) {
  if (file.endsWith('AppMap.js')) return null; // the one place allowed to import it
  // Must come FROM react-native-maps. dispatcher-web has its own Leaflet component also
  // called MapView, which is unrelated and perfectly fine.
  return /import\s+MapView\b[^;]*from\s*['"]react-native-maps['"]/.test(src);
}

function animatedSvgMisuse(src, file) {
  if (file.endsWith('ProgressRing.js')) return null; // the one place allowed to do this
  const m = src.match(/Animated\.createAnimatedComponent\(\s*(Circle|Path|Rect|Line|Ellipse|Polygon|Polyline|G)\s*\)/);
  return m ? m[1] : null;
}

let problems = 0;
for (const file of walk(ROOT)) {
  const raw = fs.readFileSync(file, 'utf8');
  const declared = declaredNames(raw);
  const src = stripNonCode(raw);
  // This one needs the module name, which stripNonCode blanks out: keep the strings.
  const withStrings = stripComments(raw);

  const svgTag = animatedSvgMisuse(src, file);
  if (svgTag) {
    console.log(`${path.relative(ROOT, file)}  Animated.createAnimatedComponent(${svgTag}) ` +
                `crashes react-native-svg on web - use components/ProgressRing`);
    problems++;
  }

  if (rawMapViewUse(withStrings, file)) {
    console.log(`${path.relative(ROOT, file)}  raw MapView blanks the screen on web ` +
                `(ref has no fitToCoordinates) - use components/AppMap`);
    problems++;
  }
  const used = new Map(); // name -> first line number

  // Opening JSX tags starting with a capital letter: <Foo ...> or <Foo.Bar ...>
  for (const m of src.matchAll(/<([A-Z]\w*)(?:\.\w+)?[\s/>]/g)) {
    const name = m[1];
    if (declared.has(name)) continue;
    if (!used.has(name)) used.set(name, src.slice(0, m.index).split('\n').length);
  }
  for (const [name, line] of used) {
    console.log(`${path.relative(ROOT, file)}:${line}  <${name}> used but not imported`);
    problems++;
  }
}
console.log(problems === 0
  ? 'OK - every JSX component is imported, no animated-SVG misuse'
  : `${problems} problem(s) that only show up at render time`);
process.exit(problems === 0 ? 0 : 1);
