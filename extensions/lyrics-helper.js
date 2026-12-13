/*
 * CRC Worship extension: Lyrics helper (TRIAL)
 * --------------------------------------------
 * Tools shown at the top of "Paste your lyrics here" to cut down the
 * search -> Notepad -> reformat routine:
 *   - Find lyrics: opens a lyrics search for the song in a side window.
 *   - Paste from clipboard: pastes, cleans and auto-labels in one click.
 *   - Auto sections: labels unlabeled lyrics as VERSE / CHORUS / BRIDGE.
 *   - LRCLIB search: a free lyrics database (mostly English songs).
 *
 * Plain JavaScript (no JSX) so it also works when index.html is opened from
 * disk. The core passes in its own cleanPastedLyrics() as props.clean.
 */
(function () {
  var h = React.createElement;
  var useState = React.useState;

  // ------------------------------------------------------------------
  //  Auto sections
  // ------------------------------------------------------------------
  var TAG_LINE = /^\s*\[[^\]]+\]\s*$/;

  function blockKey(lines) {
    return lines.join(' ').toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .replace(/\s+/g, ' ').trim();
  }

  // Lines such as "Chorus x2", "(Repeat chorus)", "Repeat" add nothing on screen.
  var REPEAT_NOTE = /^\s*[\(\[]?\s*(repeat|rpt)(\s+(chorus|verse|bridge|all|\d+))?\s*(x\s*\d+)?\s*[\)\]]?\s*$|^\s*[\(\[]?\s*(chorus|refrain)\s*(x\s*\d+)\s*[\)\]]?\s*$|^\s*[\(\[]?\s*x\s*\d+\s*[\)\]]?\s*$/i;

  // Returns { text, changed, summary }.
  function autoSection(rawText) {
    var text = String(rawText || '').replace(/\r\n?/g, '\n').trim();
    if (!text) return { text: '', changed: false, summary: '' };
    var lines = text.split('\n');
    if (lines.some(function (l) { return TAG_LINE.test(l); })) {
      return { text: text, changed: false, summary: 'Sections are already labeled.' };
    }

    // Split into blocks on blank lines.
    var blocks = [];
    var current = [];
    lines.forEach(function (line) {
      if (!line.trim()) { if (current.length) { blocks.push(current); current = []; } return; }
      if (REPEAT_NOTE.test(line)) return;
      current.push(line.replace(/\s+$/, ''));
    });
    if (current.length) blocks.push(current);
    if (blocks.length < 2) {
      return { text: '[VERSE 1]\n' + blocks.map(function (b) { return b.join('\n'); }).join('\n\n'), changed: true, summary: 'One block only, labeled as Verse 1. Add blank lines between parts for better sections.' };
    }

    var keys = blocks.map(blockKey);
    var counts = {};
    keys.forEach(function (k) { counts[k] = (counts[k] || 0) + 1; });

    // The most repeated block is the chorus (ties: the first one seen).
    var chorusKey = null, best = 1;
    keys.forEach(function (k) { if (counts[k] > best) { best = counts[k]; chorusKey = k; } });

    // A different repeated block that always sits right before the chorus is a
    // pre-chorus; any other repeated block is a bridge.
    var labels = {};
    var verseNo = 0, bridgeNo = 0;
    var out = [];
    var seen = {};
    keys.forEach(function (k, i) {
      if (seen[k]) return; // show each repeated part once; operators jump with hotkeys
      seen[k] = true;
      var label;
      if (k === chorusKey) {
        label = 'CHORUS';
      } else if (counts[k] > 1) {
        var always = true;
        keys.forEach(function (k2, j) { if (k2 === k && keys[j + 1] !== chorusKey) always = false; });
        label = always && chorusKey ? 'PRE-CHORUS' : (++bridgeNo > 1 ? 'BRIDGE ' + bridgeNo : 'BRIDGE');
      } else {
        label = 'VERSE ' + (++verseNo);
      }
      labels[k] = label;
      out.push('[' + label + ']\n' + blocks[i].join('\n'));
    });

    var parts = Object.keys(labels).map(function (k) { return labels[k]; });
    var removed = blocks.length - out.length;
    return {
      text: out.join('\n\n'),
      changed: true,
      summary: 'Labeled ' + parts.join(', ') + (removed ? '. Removed ' + removed + ' repeated block' + (removed === 1 ? '' : 's') + '.' : '.') + ' Check the preview.'
    };
  }

  // ------------------------------------------------------------------
  //  LRCLIB search (free, no key, allows browser requests)
  // ------------------------------------------------------------------
  async function searchLrclib(query) {
    var res = await fetch('https://lrclib.net/api/search?q=' + encodeURIComponent(query));
    if (!res.ok) throw new Error('LRCLIB returned ' + res.status);
    var data = await res.json();
    var seen = {};
    return (Array.isArray(data) ? data : []).filter(function (r) {
      if (!r || !r.plainLyrics || r.instrumental) return false;
      var key = (r.trackName + '|' + r.artistName).toLowerCase();
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    }).slice(0, 15).map(function (r) {
      return { id: r.id, title: r.trackName || '', artist: r.artistName || '', album: r.albumName || '', lyrics: r.plainLyrics };
    });
  }

  // ------------------------------------------------------------------
  //  Side window for finding lyrics on the web
  // ------------------------------------------------------------------
  var finderWindow = null;
  function openFinder(query, site) {
    var q = (query || '').trim();
    var url = site === 'tamil'
      ? 'https://www.google.com/search?q=' + encodeURIComponent(q + ' tamil christian song lyrics')
      : 'https://www.google.com/search?q=' + encodeURIComponent(q + ' lyrics');
    var w = Math.round(screen.availWidth * 0.42);
    var left = screen.availWidth - w;
    var features = 'width=' + w + ',height=' + screen.availHeight + ',left=' + left + ',top=0';
    if (finderWindow && !finderWindow.closed) { finderWindow.location.href = url; finderWindow.focus(); return; }
    finderWindow = window.open(url, 'CRCLyricsFinder', features);
  }

  // ------------------------------------------------------------------
  //  Toolbar shown inside the paste lyrics modal
  // ------------------------------------------------------------------
  var btn = 'px-2.5 py-1.5 rounded-md text-[10px] font-black uppercase tracking-wider transition border ';
  var btnGhost = btn + 'bg-slate-800 border-slate-700 hover:border-slate-500 text-slate-200 disabled:opacity-30';
  var btnAccent = btn + 'bg-indigo-600 border-indigo-500 hover:bg-indigo-500 text-white disabled:opacity-30';

  function LyricsTools(props) {
    var qS = useState(''); var query = qS[0], setQuery = qS[1];
    var rS = useState([]); var results = rS[0], setResults = rS[1];
    var sS = useState(''); var status = sS[0], setStatus = sS[1];
    var mS = useState(''); var message = mS[0], setMessage = mS[1];

    var songQuery = function () { return (query || props.title || '').trim(); };
    var clean = function (t) { return props.clean ? props.clean(t) : String(t || '').trim(); };

    var applyText = function (text, note) {
      var result = autoSection(clean(text));
      props.setRawText(result.text);
      setMessage((note ? note + ' ' : '') + (result.summary || ''));
    };

    var pasteClipboard = async function () {
      setMessage('');
      try {
        if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('unsupported');
        var text = await navigator.clipboard.readText();
        if (!text.trim()) { setMessage('The clipboard is empty. Copy the lyrics first.'); return; }
        applyText(text, 'Pasted and cleaned.');
      } catch (e) {
        setMessage('The browser blocked clipboard access. Click in the box below and press Ctrl+V, then click Auto sections.');
      }
    };

    var runAuto = function () {
      var result = autoSection(clean(props.rawText));
      if (result.changed) props.setRawText(result.text);
      setMessage(result.summary);
    };

    var runSearch = async function (e) {
      if (e) e.preventDefault();
      var q = songQuery();
      if (!q) { setStatus('Type a song name first.'); return; }
      setStatus('loading'); setResults([]);
      try {
        var list = await searchLrclib(q);
        setResults(list);
        setStatus(list.length ? '' : 'Not found in LRCLIB. Use Find lyrics to search the web instead.');
      } catch (err) {
        setStatus('LRCLIB search failed (' + err.message + '). Use Find lyrics instead.');
      }
    };

    var pick = function (r) {
      if (!props.title && props.setTitle) props.setTitle(r.title);
      if (!props.groupName && props.setGroupName) props.setGroupName(r.artist);
      applyText(r.lyrics, 'Loaded "' + r.title + '".');
      setResults([]);
    };

    return h('div', { className: 'rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-3 space-y-2' },
      h('form', { onSubmit: runSearch, className: 'flex items-center gap-2' },
        h('input', {
          value: query, onChange: function (e) { setQuery(e.target.value); },
          placeholder: props.title ? 'Song to find (default: ' + props.title + ')' : 'Song name and singer, e.g. Way Maker Sinach',
          className: 'flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-indigo-500 placeholder:text-slate-500'
        }),
        h('button', { type: 'button', onClick: function () { openFinder(songQuery(), 'web'); }, disabled: !songQuery(), className: btnGhost, title: 'Google lyrics search in a side window' }, '🔎 Find lyrics'),
        h('button', { type: 'button', onClick: function () { openFinder(songQuery(), 'tamil'); }, disabled: !songQuery(), className: btnGhost, title: 'Google search for Tamil Christian lyrics' }, '🔎 Tamil'),
        h('button', { type: 'submit', className: btnGhost, title: 'Search the free LRCLIB lyrics database' }, '♫ LRCLIB')),
      h('div', { className: 'flex items-center gap-2' },
        h('button', { type: 'button', onClick: pasteClipboard, className: btnAccent }, '📋 Paste from clipboard'),
        h('button', { type: 'button', onClick: runAuto, disabled: !String(props.rawText || '').trim(), className: btnGhost }, '🪄 Auto sections'),
        h('span', { className: 'text-[10px] text-slate-400 ml-1' }, message || 'Copy the lyrics from any site, then click Paste from clipboard.')),
      status === 'loading'
        ? h('div', { className: 'text-[10px] text-slate-500 font-bold' }, 'Searching LRCLIB…')
        : status ? h('div', { className: 'text-[10px] text-amber-400 font-bold' }, status) : null,
      results.length > 0 && h('div', { className: 'max-h-40 overflow-y-auto space-y-1' },
        results.map(function (r) {
          return h('button', {
            key: r.id, type: 'button', onClick: function () { pick(r); },
            className: 'w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-800/60 border border-slate-700 hover:border-indigo-500'
          },
          h('div', { className: 'text-[11px] font-black text-slate-100 truncate' }, r.title),
          h('div', { className: 'text-[9px] text-slate-500 truncate' }, [r.artist, r.album].filter(Boolean).join(' · ')));
        }))
    );
  }

  window.CRCLyrics = { LyricsTools: LyricsTools, autoSection: autoSection, searchLrclib: searchLrclib };
})();
