/*
 * CRC Worship extension: Bible verse layout (TRIAL)
 * -------------------------------------------------
 * Projector layout for bilingual verses:
 *   - English verse as large as possible, aiming for 2 lines and growing to
 *     3 (or more for very long passages) only when needed.
 *   - Tamil underneath, in proportion to the English size.
 *   - Bold reference (John 3:7, John 3:7-10) centered at the top or bottom.
 *
 * Sizes are found by measuring the real text on the projector screen (not by
 * guessing character widths), so every verse and every screen size fits.
 * Plain JavaScript (no JSX) so it also works when index.html is opened from disk.
 */
(function () {
  var h = React.createElement;
  var useRef = React.useRef, useState = React.useState, useLayoutEffect = React.useLayoutEffect, useEffect = React.useEffect;

  var REF_POS_KEY = 'crc_bible_ref_position';
  var TAMIL_RATIO = 0.62;      // Tamil size relative to English
  var EN_LINE = 1.22, TA_LINE = 1.4;

  function getRefPosition() {
    try { return localStorage.getItem(REF_POS_KEY) === 'bottom' ? 'bottom' : 'top'; } catch (e) { return 'top'; }
  }
  function setRefPosition(pos) {
    try { localStorage.setItem(REF_POS_KEY, pos === 'bottom' ? 'bottom' : 'top'); } catch (e) {}
  }

  function lineCount(el, fontPx, lineHeight) {
    if (!el || !el.textContent.trim()) return 0;
    return Math.round(el.getBoundingClientRect().height / (fontPx * lineHeight));
  }

  function BibleView(props) {
    var d = props.display || {};
    var boxRef = useRef(null), innerRef = useRef(null), enRef = useRef(null), taRef = useRef(null);
    var sizeS = useState(null); var size = sizeS[0], setSize = sizeS[1];
    var vpS = useState(0); var bump = vpS[1];
    var refPos = d.refPosition === 'bottom' || d.refPosition === 'top' ? d.refPosition : getRefPosition();
    var hasTamil = !!String(d.tamil || '').trim();
    var hasEnglish = !!String(d.english || '').trim();

    useEffect(function () {
      var onResize = function () { bump(function (n) { return n + 1; }); };
      window.addEventListener('resize', onResize);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(onResize);
      return function () { window.removeEventListener('resize', onResize); };
    }, []);

    useLayoutEffect(function () {
      var box = boxRef.current, inner = innerRef.current, en = enRef.current, ta = taRef.current;
      if (!box || !inner) return;
      var vh = window.innerHeight, vw = window.innerWidth;
      var maxH = box.clientHeight * 0.95; // keep a little breathing room
      var apply = function (s) {
        if (en) en.style.fontSize = s + 'px';
        if (ta) ta.style.fontSize = (s * (hasEnglish ? TAMIL_RATIO : 1)) + 'px';
      };
      var fits = function (s, maxLines) {
        apply(s);
        if (inner.getBoundingClientRect().height > maxH) return false;
        if (maxLines && hasEnglish && lineCount(en, s, EN_LINE) > maxLines) return false;
        return true;
      };
      var best = function (lo, hi, maxLines) {
        if (!fits(lo, maxLines)) return 0;
        for (var i = 0; i < 18; i++) {
          var mid = (lo + hi) / 2;
          if (fits(mid, maxLines)) lo = mid; else hi = mid;
        }
        return Math.floor(lo);
      };
      var minPx = Math.max(16, vh * 0.026);
      var maxPx = Math.min(vh * 0.13, vw * 0.07);
      // Prefer English on 2 lines, then 3, as long as that doesn't make the
      // text much smaller than the biggest size that fits on screen. Long
      // passages simply use the biggest size that fits.
      var free = best(minPx * 0.6, maxPx, 0) || minPx * 0.6;
      var two = best(minPx, maxPx, 2);
      var three = best(minPx, maxPx, 3);
      var chosen = two && two >= free * 0.7 ? two : three && three >= free * 0.75 ? three : free;
      apply(chosen);
      setSize(chosen);
    });

    var refEl = d.reference || d.title
      ? h('div', {
        className: 'shrink-0 text-center font-black text-slate-900 tracking-wide',
        style: { fontSize: 'min(5.2vh, 3.2vw)', lineHeight: 1.1 }
      }, d.reference || d.title)
      : null;

    var verseNumbers = Array.isArray(d.parts) && d.parts.length > 1;
    var renderText = function (key, lang) {
      if (!verseNumbers) return d[key];
      return d.parts.map(function (p, i) {
        return h('span', { key: i },
          h('sup', { className: 'font-black text-indigo-600', style: { fontSize: '0.5em', marginRight: '0.15em' } }, p.verse),
          (p[key] || '') + (i < d.parts.length - 1 ? ' ' : ''));
      });
    };

    return h('div', {
      className: 'absolute inset-0 bg-white flex flex-col items-center px-[5vw] ' + (props.transitionClass || ''),
      style: { paddingTop: '5vh', paddingBottom: '9vh' } // bottom room for the footer line
    },
      refPos === 'top' && refEl,
      refPos === 'top' && refEl && h('div', { className: 'shrink-0 w-24 h-1 bg-indigo-500 rounded-full mt-[1.6vh]' }),
      h('div', { ref: boxRef, className: 'flex-1 min-h-0 w-full max-w-[90vw] flex flex-col justify-center items-center text-center overflow-hidden', style: { visibility: size ? 'visible' : 'hidden' } },
        h('div', { ref: innerRef, className: 'w-full flex flex-col items-center' },
        hasEnglish && h('p', { ref: enRef, className: 'font-black text-slate-900 normal-case [overflow-wrap:anywhere] [text-wrap:balance]', style: { lineHeight: EN_LINE, margin: 0 } }, renderText('english')),
        hasEnglish && hasTamil && h('div', { className: 'shrink-0', style: { height: '2.4vh' } }),
        hasTamil && h('p', { ref: taRef, lang: 'ta', className: 'font-semibold text-black normal-case [overflow-wrap:anywhere] [text-wrap:balance]', style: { lineHeight: TA_LINE, margin: 0 } }, renderText('tamil')))),
      refPos === 'bottom' && refEl && h('div', { className: 'shrink-0 w-24 h-1 bg-indigo-500 rounded-full mt-[1.2vh] mb-[1.6vh]' }),
      refPos === 'bottom' && refEl
    );
  }

  // Small top/bottom switch for the Bible window.
  function RefPositionToggle() {
    var s = useState(getRefPosition()); var pos = s[0], setPos = s[1];
    var choose = function (p) { setRefPosition(p); setPos(p); };
    var cls = function (p) {
      return 'px-2.5 py-1 text-[10px] font-black uppercase rounded ' + (pos === p ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white');
    };
    return h('div', { className: 'flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg p-0.5', title: 'Where the verse reference shows on the projector' },
      h('span', { className: 'text-[9px] font-black text-slate-500 uppercase px-1.5' }, 'Reference'),
      h('button', { type: 'button', onClick: function () { choose('top'); }, className: cls('top') }, 'Top'),
      h('button', { type: 'button', onClick: function () { choose('bottom'); }, className: cls('bottom') }, 'Bottom'));
  }

  window.CRCBible = { BibleView: BibleView, RefPositionToggle: RefPositionToggle, getRefPosition: getRefPosition };
})();
