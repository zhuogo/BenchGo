const NEAR_BOTTOM = 24;
const FOLLOW_RATE = 18;
const positions = new Map();

/** Owns one transcript's scrolling. DOM access stays local to its scroll container. */
export function createChatScroll({ scroller, content, sessionKey, onChange, reducedMotion = () => false,
  requestFrame = requestAnimationFrame, cancelFrame = cancelAnimationFrame }) {
  let following = true, unread = false, frame = null, animating = false, disposed = false;
  let anchor = null, previousTop = scroller.scrollTop, initialized = false;
  let latestUser = null, latestReply = null, lastTailKey = null, touchY = null;
  let previousRows, reply, replyIndex;
  let published;
  const knownUsers = new Set();
  const floor = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const emit = () => {
    const visible = !following && floor() - scroller.scrollTop > NEAR_BOTTOM;
    if (visible === published?.visible && unread === published.unread) return;
    published = { visible, unread };
    onChange(published);
  };
  const elements = () => [...content.querySelectorAll('[data-chat-key]')];
  // Rows stack in document order, so the first one crossing the top edge is a
  // binary search rather than a rectangle read for every message above it.
  function firstVisible(top) {
    const rows = elements();
    let low = 0, high = rows.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rows[middle].getBoundingClientRect().bottom > top) high = middle; else low = middle + 1;
    }
    return rows[low];
  }
  function capture() {
    const top = scroller.getBoundingClientRect().top;
    const row = firstVisible(top);
    anchor = { key: row?.getAttribute('data-chat-key'), offset: row ? row.getBoundingClientRect().top - top : 0, top: scroller.scrollTop };
  }
  function save() {
    if (!sessionKey) return;
    positions.delete(sessionKey);
    positions.set(sessionKey, { following, anchor });
    if (positions.size > 80) positions.delete(positions.keys().next().value);
  }
  function stopAnimation() {
    if (frame !== null) cancelFrame(frame);
    frame = null; animating = false;
  }
  function restoreAnchor() {
    if (!anchor) return;
    const row = anchor.key && (typeof CSS === 'undefined'
      ? elements().find(element => element.getAttribute('data-chat-key') === anchor.key)
      : content.querySelector(`[data-chat-key="${CSS.escape(anchor.key)}"]`));
    scroller.scrollTop = row
      ? scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset
      : anchor.top;
    previousTop = scroller.scrollTop;
  }
  function bottom(smooth = false) {
    following = true; unread = false;
    if (!smooth || reducedMotion() || Math.abs(floor() - scroller.scrollTop) < 1) {
      stopAnimation();
      scroller.scrollTop = floor(); previousTop = scroller.scrollTop; emit(); save(); return;
    }
    // One critically damped trajectory retains its velocity when the tail
    // grows. Text chunks never restart an ease-out from a fresh zero speed.
    if (animating) return;
    animating = true;
    let position = scroller.scrollTop, velocity = 0, previousTime;
    const tick = time => {
      if (disposed) return;
      frame = null;
      const destination = floor();
      if (reducedMotion() || destination <= scroller.scrollTop) {
        scroller.scrollTop = destination; previousTop = scroller.scrollTop;
        animating = false; emit(); save(); return;
      }
      const dt = previousTime === undefined ? 0 : Math.max(0, (time - previousTime) / 1000);
      const offset = position - destination, carry = velocity + FOLLOW_RATE * offset;
      const decay = Math.exp(-FOLLOW_RATE * dt);
      position = Math.min(destination, destination + (offset + carry * dt) * decay);
      velocity = (velocity - FOLLOW_RATE * carry * dt) * decay;
      // Retain fractional position: scrollTop may round to integer pixels,
      // otherwise the last pixel can leave an animation running forever.
      scroller.scrollTop = position;
      previousTop = scroller.scrollTop;
      previousTime = time;
      if (destination - position > .5 || Math.abs(velocity) > 3) frame = requestFrame(tick);
      else {
        scroller.scrollTop = destination; previousTop = scroller.scrollTop;
        animating = false; emit(); save();
      }
    };
    frame = requestFrame(tick); emit();
  }
  function interrupt() {
    stopAnimation(); following = false; capture(); emit(); save();
  }
  function scroll() {
    if (animating) return;
    const top = scroller.scrollTop;
    // Upward intent wins even inside the near-bottom tolerance.
    if (top < previousTop - 1) following = false;
    else if (top > previousTop && floor() - top <= NEAR_BOTTOM) { following = true; unread = false; }
    previousTop = top; capture(); emit(); save();
  }
  function resize() {
    if (!initialized || animating || disposed) return;
    if (following) { bottom(true); return; }
    restoreAnchor();
    emit(); save();
  }
  const wheel = event => { if (event.deltaY < 0 || animating) interrupt(); };
  const touchStart = event => { touchY = event.touches[0]?.clientY ?? null; if (animating) interrupt(); };
  const touchMove = event => {
    const y = event.touches[0]?.clientY;
    if (touchY !== null && y > touchY) interrupt();
    touchY = y ?? null;
  };
  const key = event => {
    if (event.target?.closest?.('textarea,input,[contenteditable="true"]')) return;
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey) || animating) interrupt();
  };
  const pointer = () => { if (animating) interrupt(); };
  const events = { scroll, wheel, touchstart: touchStart, touchmove: touchMove, keydown: key, pointerdown: pointer };
  for (const [name, handler] of Object.entries(events)) scroller.addEventListener(name, handler, { passive: true });
  return {
    bottom, resize,
    holdPosition() { previousTop = scroller.scrollTop; interrupt(); },
    update(rows, liveRows) {
      const changed = rows !== previousRows;
      const previousTailIndex = changed ? rows.findIndex(row => row.key === lastTailKey) : rows.length - 1;
      let ownInput = false;
      if (changed) {
        const ids = row => [row?.rpcId && `rpc:${row.rpcId}`, Number.isFinite(row?.seq) && `seq:${row.seq}`, row?.key].filter(Boolean);
        const userIndex = rows.findLastIndex(row => row.role === 'user'), user = rows[userIndex];
        ownInput = initialized && user && userIndex >= previousTailIndex
          && ids(user).every(id => !knownUsers.has(id)) && user.key !== latestUser;
        for (const row of rows) if (row.role === 'user') for (const id of ids(row)) knownUsers.add(id);
        latestUser = user?.key;
        replyIndex = rows.findLastIndex(row => row.role === 'assistant');
        reply = rows[replyIndex];
        previousRows = rows;
      }
      const currentReply = liveRows?.get(reply?.key) || reply;
      const replySignature = currentReply ? `${currentReply.key}\0${currentReply.text || ''}` : null;
      if (!initialized) {
        initialized = true;
        const saved = positions.get(sessionKey);
        if (saved && !saved.following) { following = false; anchor = saved.anchor; restoreAnchor(); capture(); emit(); }
        else bottom();
      } else if (ownInput) bottom();
      else {
        if (!following && replySignature !== latestReply && reply && replyIndex >= previousTailIndex) unread = true;
        if (changed || (following && reducedMotion())) resize();
        else emit();
      }
      latestReply = replySignature;
      lastTailKey = rows.at(-1)?.key;
    },
    dispose() {
      save(); disposed = true; stopAnimation();
      for (const [name, handler] of Object.entries(events)) scroller.removeEventListener(name, handler);
    },
  };
}
