/* ====================================================================
   STOCK RADAR — SPA FALLBACK DECISION (v265)

   The app is a single-page shell: extensionless client routes (/OPEN) and
   .html entries should return index.html. But requests for file-like /
   dotfile paths that reached the final catch-all are MISSING files (real
   assets are already served by express.static). Returning the HTML shell
   for /.env or /server.js is a harmless-but-noisy "soft 200"; security
   scanners prefer a real 404. This pure helper makes that decision and is
   unit tested.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SpaFallback = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';
  var SHELL_EXTS = { '': true, html: true, htm: true };

  function pathDecision(pathname) {
    var p = String(pathname || '/');
    if (p.indexOf('/api/') === 0) return 'api'; /* handled before the SPA catch-all */

    /* Dotfiles / dot-directories are never SPA routes: .env, .git/config,
       .vault-key, .env.production. Allow .well-known for domain validation. */
    if (/(^|\/)\.(?!well-known(?:\/|$))[^/]*/.test(p)) return 'notfound';

    /* Last path segment extension. */
    var base = p.split('/').pop() || '';
    var dot = base.lastIndexOf('.');
    var ext = dot >= 1 ? base.slice(dot + 1).toLowerCase() : '';

    if (Object.prototype.hasOwnProperty.call(SHELL_EXTS, ext)) return 'shell';
    /* Extensionless client route (e.g. /OPEN, /trade) or .html fallback. */
    if (!ext) return 'shell';
    /* Any other extension on a path that missed static => missing asset. */
    return 'notfound';
  }

  return { VERSION: VERSION, pathDecision: pathDecision };
});
