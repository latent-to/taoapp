// Empty module for packages webpack aliases to `false`. Turbopack cannot use
// `false`; it needs a real file. Keep this free of named exports so it is not
// mistaken for a wallet SDK.
const empty = {};
export default empty;
