/*
 * CRC Worship extension: Web panel (TRIAL)
 * ----------------------------------------
 * A large panel in the dashboard to find things on the web and send them to
 * the projector ("professional") window:
 *   1. Image search  - free, no key: Openverse and Wikimedia Commons.
 *   2. Paste a link  - any image address, YouTube link or web page.
 *   3. Share a tab   - stream any Chrome tab/window live to the projector.
 *
 * Plain JavaScript (no JSX) so it also works when index.html is opened from
 * disk. The core only renders CRCWebPanel.WebPanel and CRCWebPanel.ProjectorView.
 *
 * Projector payload types added here: WEBPAGE (iframe) and SCREEN_SHARE (live
 * stream). Images reuse the core IMAGE type.
 */
(function () {
  var h = React.createElement;
  var useState = React.useState, useEffect = React.useEffect, useRef = React.useRef;

  // ------------------------------------------------------------------
  //  Image search sources (both allow browser requests without a key)
  // ------------------------------------------------------------------
  async function searchOpenverse(q) {
    var url = 'https://api.openverse.org/v1/images/?page_size=40&q=' + encodeURIComponent(q);
    var res = await fetch(url);
    if (!res.ok) throw new Error('Openverse returned ' + res.status);
    var data = await res.json();
    return (data.results || []).map(function (r) {
      return {
        id: 'ov-' + r.id,
        title: r.title || q,
        thumb: r.thumbnail || r.url,
        full: r.url,
        credit: [r.creator, r.license ? 'CC ' + String(r.license).toUpperCase() : ''].filter(Boolean).join(' · '),
        page: r.foreign_landing_url || r.url
      };
    });
  }

  async function searchWikimedia(q) {
    var url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*' +
      '&generator=search&gsrnamespace=6&gsrlimit=40&gsrsearch=' + encodeURIComponent(q + ' filetype:bitmap') +
      '&prop=imageinfo&iiprop=url&iiurlwidth=1920';
    var res = await fetch(url);
    if (!res.ok) throw new Error('Wikimedia returned ' + res.status);
    var data = await res.json();
    var pages = data && data.query && data.query.pages ? Object.values(data.query.pages) : [];
    pages.sort(function (a, b) { return (a.index || 0) - (b.index || 0); });
    return pages.filter(function (p) { return p.imageinfo && p.imageinfo[0]; }).map(function (p) {
      var info = p.imageinfo[0];
      return {
        id: 'wm-' + p.pageid,
        title: String(p.title || '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
        thumb: info.thumburl || info.url,
        full: info.thumburl || info.url,
        credit: 'Wikimedia Commons',
        page: info.descriptionurl || info.url
      };
    });
  }

  var SOURCES = { openverse: searchOpenverse, wikimedia: searchWikimedia };

  // ------------------------------------------------------------------
  //  Link helpers
  // ------------------------------------------------------------------
  function normalizeUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (/^(data:image\/|blob:)/i.test(s)) return s;
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    try { return new URL(s).href; } catch (e) { return ''; }
  }

  function youtubeEmbed(url) {
    var m = String(url).match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/i);
    return m ? 'https://www.youtube.com/embed/' + m[1] + '?autoplay=1&rel=0&modestbranding=1' : '';
  }

  function looksLikeImage(url) {
    return /^data:image\//i.test(url) || /\.(png|jpe?g|gif|webp|avif|bmp|svg)(\?|#|$)/i.test(url) ||
      /(googleusercontent\.com|gstatic\.com\/images|upload\.wikimedia\.org|images\.unsplash\.com|i\.imgur\.com)/i.test(url);
  }

  // Try loading the address as an image; resolves true/false.
  function probeImage(url) {
    return new Promise(function (resolve) {
      var img = new Image();
      var done = false;
      var finish = function (ok) { if (!done) { done = true; resolve(ok); } };
      img.onload = function () { finish(img.naturalWidth > 0); };
      img.onerror = function () { finish(false); };
      setTimeout(function () { finish(false); }, 8000);
      img.src = url;
    });
  }

  // ------------------------------------------------------------------
  //  Live tab sharing: console -> projector over a local WebRTC link.
  //  Signalling goes over BroadcastChannel and window.postMessage, so it
  //  works on GitHub Pages and from file://.
  // ------------------------------------------------------------------
  var CHANNEL = 'crc-screen-share';
  var share = { stream: null, peers: [], listeners: [], proWindowRef: null, bound: false };
  var seen = new Set();

  function mkId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  function sendSignal(msg, targetWindow) {
    msg = Object.assign({ crcScreen: true, msgId: mkId() }, msg);
    try { var bc = new BroadcastChannel(CHANNEL); bc.postMessage(msg); bc.close(); } catch (e) {}
    try { if (targetWindow && !targetWindow.closed) targetWindow.postMessage(msg, '*'); } catch (e) {}
  }

  function onSignal(handler) {
    var bc = null;
    var wrap = function (data) {
      if (!data || !data.crcScreen || seen.has(data.msgId)) return;
      seen.add(data.msgId);
      handler(data);
    };
    try { bc = new BroadcastChannel(CHANNEL); bc.onmessage = function (e) { wrap(e.data); }; } catch (e) {}
    var winHandler = function (e) { wrap(e.data); };
    window.addEventListener('message', winHandler);
    return function () { if (bc) bc.close(); window.removeEventListener('message', winHandler); };
  }

  function waitForIce(pc) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise(function (resolve) {
      var t = setTimeout(resolve, 2500);
      pc.addEventListener('icegatheringstatechange', function () {
        if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
      });
    });
  }

  function notify() { share.listeners.forEach(function (fn) { try { fn(share.stream); } catch (e) {} }); }

  function closePeers() {
    share.peers.forEach(function (p) { try { p.pc.close(); } catch (e) {} });
    share.peers = [];
  }

  function proWindow() { return share.proWindowRef && share.proWindowRef.current; }

  // Console side: answer projector "ready" requests with an offer.
  function bindSharer() {
    if (share.bound) return;
    share.bound = true;
    onSignal(async function (msg) {
      if (msg.kind === 'ready' && share.stream) {
        var pc = new RTCPeerConnection({ iceServers: [] });
        share.peers.push({ id: msg.viewerId, pc: pc });
        share.stream.getTracks().forEach(function (t) { pc.addTrack(t, share.stream); });
        await pc.setLocalDescription(await pc.createOffer());
        await waitForIce(pc);
        sendSignal({ kind: 'offer', viewerId: msg.viewerId, sdp: pc.localDescription.toJSON() }, proWindow());
      } else if (msg.kind === 'answer') {
        var peer = share.peers.find(function (p) { return p.id === msg.viewerId; });
        if (peer && !peer.pc.currentRemoteDescription) {
          try { await peer.pc.setRemoteDescription(msg.sdp); } catch (e) { console.error('Screen share answer failed', e); }
        }
      }
    });
  }

  async function startShare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('This browser cannot share tabs. Use Chrome or Edge.');
    }
    stopShare();
    var stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include'
    });
    share.stream = stream;
    stream.getVideoTracks().forEach(function (t) { t.addEventListener('ended', stopShare); });
    bindSharer();
    notify();
    // A projector already showing the share should reconnect to the new stream.
    sendSignal({ kind: 'restart' }, proWindow());
    return stream;
  }

  function stopShare() {
    if (share.stream) share.stream.getTracks().forEach(function (t) { t.stop(); });
    share.stream = null;
    closePeers();
    notify();
  }

  // ------------------------------------------------------------------
  //  Projector side views
  // ------------------------------------------------------------------
  function ScreenShareView(props) {
    var videoRef = useRef(null);
    var stateHook = useState('connecting');
    var status = stateHook[0], setStatus = stateHook[1];

    useEffect(function () {
      var viewerId = mkId();
      var pc = null;
      var opener = window.opener;
      var connect = function () {
        if (pc) { try { pc.close(); } catch (e) {} }
        pc = new RTCPeerConnection({ iceServers: [] });
        pc.ontrack = function (e) {
          if (videoRef.current) { videoRef.current.srcObject = e.streams[0]; videoRef.current.play().catch(function () {}); }
          setStatus('live');
        };
        pc.onconnectionstatechange = function () {
          if (['failed', 'disconnected', 'closed'].indexOf(pc.connectionState) !== -1) setStatus('waiting');
        };
        setStatus('connecting');
        sendSignal({ kind: 'ready', viewerId: viewerId }, opener);
      };
      var off = onSignal(async function (msg) {
        if (msg.kind === 'restart') { connect(); return; }
        if (msg.kind !== 'offer' || msg.viewerId !== viewerId || !pc) return;
        try {
          await pc.setRemoteDescription(msg.sdp);
          await pc.setLocalDescription(await pc.createAnswer());
          await waitForIce(pc);
          sendSignal({ kind: 'answer', viewerId: viewerId, sdp: pc.localDescription.toJSON() }, opener);
        } catch (e) { console.error('Screen share connect failed', e); setStatus('waiting'); }
      });
      connect();
      var retry = setInterval(function () { if (!pc || pc.connectionState !== 'connected') connect(); }, 5000);
      return function () { clearInterval(retry); off(); if (pc) pc.close(); };
    }, []);

    return h('div', { className: 'absolute inset-0 bg-black flex items-center justify-center' },
      h('video', { ref: videoRef, autoPlay: true, muted: true, playsInline: true, className: 'w-full h-full object-contain bg-black' }),
      status !== 'live' && h('div', { className: 'absolute text-white/60 text-xl font-bold tracking-wide' },
        status === 'connecting' ? 'Connecting to shared tab…' : 'Waiting for a shared tab…')
    );
  }

  function ProjectorView(props) {
    var d = props.display || {};
    if (d.type === 'WEBPAGE') {
      return h('iframe', {
        title: d.title || 'Web page',
        src: d.src,
        allow: 'autoplay; fullscreen; encrypted-media; picture-in-picture',
        referrerPolicy: 'strict-origin-when-cross-origin',
        className: 'absolute inset-0 w-full h-full border-0 bg-white'
      });
    }
    if (d.type === 'SCREEN_SHARE') return h(ScreenShareView, { display: d });
    return null;
  }

  function isProjectorType(type) { return type === 'WEBPAGE' || type === 'SCREEN_SHARE'; }

  // ------------------------------------------------------------------
  //  Dashboard panel
  // ------------------------------------------------------------------
  var btn = 'px-3 py-1.5 rounded-md text-[11px] font-black uppercase tracking-wider transition border ';
  var btnPrimary = btn + 'bg-rose-600 border-rose-500 hover:bg-rose-500 text-white';
  var btnGhost = btn + 'bg-slate-800 border-slate-700 hover:border-slate-500 text-slate-200';
  var inputCls = 'flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm font-bold text-white focus:outline-none focus:border-indigo-500 placeholder:text-slate-500';

  function WebPanel(props) {
    share.proWindowRef = props.proWindowRef || share.proWindowRef;
    var tabS = useState('search'); var tab = tabS[0], setTab = tabS[1];
    var qS = useState(''); var query = qS[0], setQuery = qS[1];
    var srcS = useState('openverse'); var source = srcS[0], setSource = srcS[1];
    var resS = useState([]); var results = resS[0], setResults = resS[1];
    var stS = useState(''); var status = stS[0], setStatus = stS[1];
    var selS = useState(null); var selected = selS[0], setSelected = selS[1];
    var linkS = useState(''); var link = linkS[0], setLink = linkS[1];
    var lpS = useState(null); var linkPreview = lpS[0], setLinkPreview = lpS[1];
    var shS = useState(share.stream); var stream = shS[0], setStream = shS[1];
    var shareErrS = useState(''); var shareErr = shareErrS[0], setShareErr = shareErrS[1];
    var previewVideo = useRef(null);

    useEffect(function () {
      var fn = function (s) { setStream(s); };
      share.listeners.push(fn);
      var onKey = function (e) { if (e.key === 'Escape') props.onClose(); };
      window.addEventListener('keydown', onKey);
      return function () {
        share.listeners = share.listeners.filter(function (x) { return x !== fn; });
        window.removeEventListener('keydown', onKey);
      };
    }, []);

    useEffect(function () {
      if (previewVideo.current) previewVideo.current.srcObject = stream || null;
    }, [stream, tab]);

    var runSearch = async function (e) {
      if (e) e.preventDefault();
      var q = query.trim();
      if (!q) return;
      setStatus('loading'); setResults([]); setSelected(null);
      try {
        var list = await SOURCES[source](q);
        setResults(list);
        setStatus(list.length ? '' : 'No images found. Try other words or the other source.');
      } catch (err) {
        console.error(err);
        setStatus('Search failed: ' + err.message);
      }
    };

    var checkLink = async function (e) {
      if (e) e.preventDefault();
      var url = normalizeUrl(link);
      if (!url) { setLinkPreview({ error: 'That doesn’t look like a web address.' }); return; }
      var yt = youtubeEmbed(url);
      if (yt) { setLinkPreview({ kind: 'WEBPAGE', src: yt, title: 'YouTube video', note: 'YouTube plays on the projector. Sound comes from the projector computer.' }); return; }
      setLinkPreview({ kind: 'checking' });
      var isImg = looksLikeImage(url) ? await probeImage(url) : false;
      if (!isImg && !looksLikeImage(url)) isImg = await probeImage(url);
      if (isImg) { setLinkPreview({ kind: 'IMAGE', src: url, title: (url.split('/').pop() || 'Web image').split('?')[0] }); return; }
      var host = ''; try { host = new URL(url).hostname; } catch (er) {}
      setLinkPreview({ kind: 'WEBPAGE', src: url, title: host || 'Web page', note: 'If the preview stays blank, this site blocks being shown inside other pages. Use Share a tab instead.' });
    };

    var goLiveImage = function (img) { props.onGoLive({ type: 'IMAGE', src: img.full || img.src, title: img.title || '' }); };
    var addImage = function (img) { props.onAddImage({ title: img.title || 'Web image', imageData: img.full || img.src }); };

    var tabButton = function (id, label) {
      return h('button', {
        key: id, onClick: function () { setTab(id); },
        className: 'px-4 py-2 text-[11px] font-black uppercase tracking-wider rounded-t-lg border-b-2 ' +
          (tab === id ? 'border-rose-500 text-white bg-slate-800/60' : 'border-transparent text-slate-400 hover:text-white')
      }, label);
    };

    // ---- Search tab
    var searchTab = h('div', { className: 'flex-1 flex min-h-0' },
      h('div', { className: 'flex-1 flex flex-col min-h-0 p-4' },
        h('form', { onSubmit: runSearch, className: 'flex items-center gap-2 mb-3' },
          h('input', { autoFocus: true, value: query, onChange: function (e) { setQuery(e.target.value); }, placeholder: 'Search images (e.g. cross sunrise, nativity, open bible)…', className: inputCls }),
          h('select', { value: source, onChange: function (e) { setSource(e.target.value); }, className: 'bg-slate-800 border border-slate-700 rounded-lg px-2 py-2 text-xs font-bold text-slate-200' },
            h('option', { value: 'openverse' }, 'Openverse'),
            h('option', { value: 'wikimedia' }, 'Wikimedia Commons')),
          h('button', { type: 'submit', className: btnPrimary }, 'Search')),
        status === 'loading'
          ? h('div', { className: 'text-slate-500 text-xs font-bold py-8 text-center' }, 'Searching…')
          : status ? h('div', { className: 'text-slate-500 text-xs font-bold py-8 text-center' }, status) : null,
        h('div', { className: 'flex-1 overflow-y-auto grid grid-cols-3 xl:grid-cols-4 gap-2 content-start pr-1' },
          results.map(function (img) {
            var active = selected && selected.id === img.id;
            return h('button', {
              key: img.id, onClick: function () { setSelected(img); }, onDoubleClick: function () { goLiveImage(img); },
              title: img.title,
              className: 'relative aspect-video bg-slate-900 rounded-lg overflow-hidden border-2 ' + (active ? 'border-rose-500' : 'border-transparent hover:border-slate-600')
            }, h('img', { src: img.thumb, alt: img.title, loading: 'lazy', className: 'w-full h-full object-cover' }));
          }))),
      h('div', { className: 'w-[38%] border-l border-slate-800 p-4 flex flex-col min-h-0' },
        selected
          ? [
            h('div', { key: 'pv', className: 'flex-1 bg-black rounded-lg overflow-hidden flex items-center justify-center min-h-0' },
              h('img', { src: selected.full, alt: selected.title, className: 'max-w-full max-h-full object-contain' })),
            h('div', { key: 'tt', className: 'mt-3 text-sm font-black text-slate-100 truncate' }, selected.title),
            h('div', { key: 'cr', className: 'text-[10px] text-slate-500 truncate' }, selected.credit),
            h('div', { key: 'ac', className: 'flex gap-2 mt-3' },
              h('button', { onClick: function () { goLiveImage(selected); }, className: btnPrimary }, '● Go Live'),
              h('button', { onClick: function () { addImage(selected); }, className: btnGhost }, '+ Add to service'),
              h('a', { href: selected.page, target: '_blank', rel: 'noopener noreferrer', className: btnGhost }, 'Source ↗'))
          ]
          : h('div', { className: 'flex-1 flex items-center justify-center text-center text-slate-600 text-xs font-bold px-6' },
            'Pick an image to preview it. Double-click an image to send it straight to the projector.'))
    );

    // ---- Link tab
    var lp = linkPreview;
    var linkTab = h('div', { className: 'flex-1 flex flex-col min-h-0 p-4' },
      h('form', { onSubmit: checkLink, className: 'flex items-center gap-2' },
        h('input', { autoFocus: true, value: link, onChange: function (e) { setLink(e.target.value); setLinkPreview(null); }, placeholder: 'Paste an image address, YouTube link or web page…', className: inputCls }),
        h('button', { type: 'submit', className: btnPrimary }, 'Preview')),
      h('div', { className: 'text-[10px] text-slate-500 mt-2' }, 'Tip: in Google Images, open an image, right-click it and choose “Copy image address”, then paste it here.'),
      h('div', { className: 'flex-1 mt-3 bg-black rounded-lg overflow-hidden flex items-center justify-center min-h-0 relative' },
        !lp ? h('div', { className: 'text-slate-600 text-xs font-bold' }, 'Preview appears here')
          : lp.error ? h('div', { className: 'text-rose-400 text-xs font-bold' }, lp.error)
          : lp.kind === 'checking' ? h('div', { className: 'text-slate-500 text-xs font-bold' }, 'Checking link…')
          : lp.kind === 'IMAGE' ? h('img', { src: lp.src, alt: lp.title, className: 'max-w-full max-h-full object-contain' })
          : h('iframe', { src: lp.src, title: lp.title, allow: 'autoplay; encrypted-media; picture-in-picture', className: 'absolute inset-0 w-full h-full border-0 bg-white' })),
      lp && (lp.kind === 'IMAGE' || lp.kind === 'WEBPAGE') && h('div', { className: 'flex items-center gap-2 mt-3' },
        h('button', { onClick: function () { props.onGoLive({ type: lp.kind, src: lp.src, title: lp.title }); }, className: btnPrimary }, '● Go Live'),
        lp.kind === 'IMAGE' && h('button', { onClick: function () { addImage(lp); }, className: btnGhost }, '+ Add to service'),
        lp.note && h('span', { className: 'text-[10px] text-slate-500 ml-2' }, lp.note))
    );

    // ---- Share tab
    var shareTab = h('div', { className: 'flex-1 flex flex-col min-h-0 p-4' },
      h('div', { className: 'flex items-center gap-2' },
        h('button', {
          onClick: function () { setShareErr(''); startShare().catch(function (err) { if (err && err.name !== 'NotAllowedError') setShareErr(err.message || String(err)); }); },
          className: btnGhost
        }, stream ? '↻ Choose another tab' : '🖥 Choose a tab to share'),
        stream && h('button', { onClick: function () { props.onGoLive({ type: 'SCREEN_SHARE', title: 'Live tab' }); }, className: btnPrimary }, '● Go Live'),
        stream && h('button', { onClick: stopShare, className: btnGhost }, '■ Stop sharing')),
      h('div', { className: 'text-[10px] text-slate-500 mt-2' },
        'Open any site in a normal Chrome tab (Google Images, a website, slides), then pick that tab here. The projector shows the tab live, so scrolling and clicking there shows up on screen. Sound is not sent.'),
      shareErr && h('div', { className: 'text-rose-400 text-xs font-bold mt-2' }, shareErr),
      h('div', { className: 'flex-1 mt-3 bg-black rounded-lg overflow-hidden flex items-center justify-center min-h-0 relative' },
        stream
          ? h('video', { ref: previewVideo, autoPlay: true, muted: true, playsInline: true, className: 'w-full h-full object-contain' })
          : h('div', { className: 'text-slate-600 text-xs font-bold' }, 'No tab shared yet'))
    );

    return h('div', { className: 'fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-6', onMouseDown: function (e) { if (e.target === e.currentTarget) props.onClose(); } },
      h('div', { className: 'w-full max-w-[1400px] h-[88vh] bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl flex flex-col overflow-hidden' },
        h('div', { className: 'flex items-center justify-between px-4 pt-3 border-b border-slate-800' },
          h('div', { className: 'flex items-end gap-1' },
            h('span', { className: 'text-xs font-black tracking-[0.2em] text-slate-400 mr-4 pb-2' }, '🌐 WEB'),
            tabButton('search', 'Image search'), tabButton('link', 'Paste a link'), tabButton('share', 'Share a tab' + (stream ? ' ●' : ''))),
          h('div', { className: 'flex items-center gap-3 pb-2' },
            !props.projectorOpen && h('span', { className: 'text-[10px] text-amber-400 font-bold' }, 'Projector window is not open'),
            h('button', { onClick: props.onClose, className: 'text-slate-400 hover:text-white text-lg font-black px-2', title: 'Close (Esc)' }, '✕'))),
        tab === 'search' ? searchTab : tab === 'link' ? linkTab : shareTab));
  }

  window.CRCWebPanel = {
    WebPanel: WebPanel,
    ProjectorView: ProjectorView,
    isProjectorType: isProjectorType,
    stopShare: stopShare
  };
})();
