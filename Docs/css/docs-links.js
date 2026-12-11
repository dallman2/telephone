// docs-links.js — Read-time navigation, rendered from the docs link graph.
// Injected into every page by Docs/scripts/serve.mjs. Fetches /_derived/docs-graph.json
// and appends to the page's <article>:
//   - on an index page: every doc or directory in this directory the index doesn't link;
//   - on any page: every doc that links here ("Linked from");
//   - on a doc with data-epic + data-phase + data-sprint: its sprint-mates it doesn't link.
// Nothing here is stored: a new doc shows up everywhere it belongs the moment it exists.
// Renders nothing if the graph is unavailable (e.g. under a plain static server).

(function () {
  'use strict';

  var article = document.querySelector('article');
  if (!article) return;
  var here = decodeURIComponent(location.pathname).replace(/^\//, '').replace(/(^|\/)$/, '$1index.html');

  fetch('/_derived/docs-graph.json', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
    .then(render)
    .catch(function () { /* no graph, no derived navigation */ });

  function dirOf(p) { var i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }
  function depth(p) { return p ? p.split('/').length : 0; }

  function item(graph, path, label) {
    var li = document.createElement('li');
    var a = document.createElement('a');
    a.href = '/' + path.split('/').map(encodeURIComponent).join('/');
    var doc = graph.docs[path];
    a.textContent = label || (doc && doc.title) || path;
    li.appendChild(a);
    var meta = document.createElement('span');
    meta.className = 'derived-links-meta';
    meta.textContent = [doc && doc.docType, doc && doc.status, path].filter(Boolean).join(' · ');
    li.appendChild(meta);
    return li;
  }

  function section(title, note, items, open) {
    if (!items.length) return null;
    var d = document.createElement('details');
    d.className = 'derived-links';
    if (open) d.open = true;
    var s = document.createElement('summary');
    s.textContent = title + ' (' + items.length + ')';
    d.appendChild(s);
    var p = document.createElement('p');
    p.className = 'derived-links-note';
    p.textContent = note;
    d.appendChild(p);
    var ul = document.createElement('ul');
    items.forEach(function (li) { ul.appendChild(li); });
    d.appendChild(ul);
    return d;
  }

  function render(graph) {
    var self = graph.docs[here];
    var outbound = {};
    ((self && self.links) || []).forEach(function (l) { outbound[l] = true; });
    var parts = [];

    if (/(^|\/)index\.html$/.test(here)) {
      var dir = dirOf(here);
      var d = depth(dir) + 1;
      var inDir = function (p) { return (dir ? p.indexOf(dir + '/') === 0 : true) && depth(p) === d; };
      var dirs = graph.dirs.filter(function (p) { return inDir(p) && !outbound[p + '/index.html']; });
      var docs = Object.keys(graph.docs).filter(function (p) { return inDir(p) && p !== here && !outbound[p]; });
      parts.push(section('Also in this directory', 'Not linked above; listed from the directory itself.',
        dirs.map(function (p) { return item(graph, p + '/index.html', p.split('/').pop() + '/'); })
          .concat(docs.map(function (p) { return item(graph, p); })), true));
    }

    if (self) {
      var inbound = Object.keys(graph.docs).filter(function (p) {
        return p !== here && graph.docs[p].links.indexOf(here) !== -1;
      });
      parts.push(section('Linked from', 'Every doc that links here.', inbound.map(function (p) { return item(graph, p); }), false));

      if (self.epic && self.phase && self.sprint) {
        var mates = Object.keys(graph.docs).filter(function (p) {
          var o = graph.docs[p];
          return p !== here && !outbound[p] && o.epic === self.epic && o.phase === self.phase && o.sprint === self.sprint;
        });
        parts.push(section('Same sprint, not linked above', 'Docs with this data-epic, data-phase and data-sprint.',
          mates.map(function (p) { return item(graph, p); }), true));
      }
    }

    parts = parts.filter(Boolean);
    if (!parts.length) return;
    var box = document.createElement('aside');
    box.className = 'derived-links-box';
    parts.forEach(function (p) { box.appendChild(p); });
    article.appendChild(box);
  }
})();
