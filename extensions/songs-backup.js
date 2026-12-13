/*
 * CRC Worship extension: Songs Backup search
 * ------------------------------------------
 * Reads the "Songs Backup" tab of the worship Google Sheet (read-only) and
 * searches it by title, singer and lyrics. Kept outside index.html so the
 * core console stays untouched apart from a few hook-up lines.
 *
 * Uses the Sheet's public gviz endpoint with a JSONP callback, so it works on
 * GitHub Pages and when index.html is opened straight from disk (file://).
 * The Sheet must be shared as "Anyone with the link" (viewer is enough).
 */
(function () {
  var SHEET_ID = '1gDLQIMkrymY52RbIBdcAmJhVPsctsLT1yDAyLwT-fu8';
  var TAB_NAME = 'Songs Backup';
  var TIMEOUT_MS = 15000;
  var counter = 0;

  function loadTab(tabName) {
    return new Promise(function (resolve, reject) {
      var cbName = '__crcSheetCb' + (++counter) + '_' + Date.now();
      var script = document.createElement('script');
      var timer = setTimeout(function () { cleanup(); reject(new Error('Sheet request timed out')); }, TIMEOUT_MS);
      function cleanup() {
        clearTimeout(timer);
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      }
      window[cbName] = function (resp) {
        cleanup();
        if (!resp || resp.status !== 'ok' || !resp.table) { reject(new Error('Sheet returned an error')); return; }
        resolve(resp.table);
      };
      script.onerror = function () { cleanup(); reject(new Error('Sheet could not be reached')); };
      script.src = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID +
        '/gviz/tq?tqx=out:json;responseHandler:' + cbName +
        '&headers=1&sheet=' + encodeURIComponent(tabName) + '&_=' + Date.now();
      document.head.appendChild(script);
    });
  }

  // Turn a gviz table into [{ id, title, singer, sectionsJson }, ...]
  function tableToRecords(table) {
    var cols = (table.cols || []).map(function (c) { return (c.label || '').trim(); });
    var rows = (table.rows || []).map(function (r) {
      return (r.c || []).map(function (cell) { return cell && cell.v != null ? String(cell.v) : ''; });
    });
    if (!cols.some(Boolean) && rows.length) cols = rows.shift().map(function (v) { return v.trim(); });
    return rows.map(function (row) {
      var rec = {};
      cols.forEach(function (name, i) { if (name) rec[name] = row[i] || ''; });
      return rec;
    }).filter(function (rec) { return (rec.title || '').trim(); });
  }

  // Same shape the core's normalizeCloudSong() expects from the Songs tab.
  function toRawSong(rec) {
    return {
      id: 'backup-' + (rec.id || Math.random().toString(36).slice(2, 10)),
      sourceId: rec.id || '',
      title: rec.title || '',
      singer: rec.singer || '',
      sections: rec.sectionsJson || '[]',
      source: 'SONGS_BACKUP'
    };
  }

  function fold(text) {
    return String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  }

  async function fetchSongs() {
    var table = await loadTab(TAB_NAME);
    return tableToRecords(table).map(toRawSong);
  }

  // songs: normalized songs (with slides). Ranks title hits above singer and lyric hits.
  function search(songs, query) {
    var q = fold(query).trim();
    if (!q) return songs.slice();
    var words = q.split(/\s+/).filter(Boolean);
    return songs.map(function (song) {
      var title = fold(song.title);
      var singer = fold(song.groupName || song.singer);
      var lyrics = fold((song.slides || []).map(function (s) { return s.content; }).join(' '));
      var all = title + ' ' + singer + ' ' + lyrics;
      if (!words.every(function (w) { return all.indexOf(w) !== -1; })) return null;
      var score = title.indexOf(q) === 0 ? 0 : title.indexOf(q) !== -1 ? 1 : singer.indexOf(q) !== -1 ? 2 : 3;
      return { song: song, score: score };
    }).filter(Boolean).sort(function (a, b) {
      return a.score - b.score || String(a.song.title).localeCompare(String(b.song.title));
    }).map(function (hit) { return hit.song; });
  }

  window.CRCSongsBackup = { fetchSongs: fetchSongs, search: search, tabName: TAB_NAME };
})();
