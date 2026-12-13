// A drawer and the device page can overlap and unmount in either order.
const locks = new WeakMap();

export function holdInert(elements) {
  const held = new Set(elements);
  for (const element of held) {
    const lock = locks.get(element);
    if (lock) {
      lock.count++;
    } else {
      locks.set(element, { count: 1, previous: element.inert });
      element.inert = true;
    }
  }
  return () => {
    for (const element of held) {
      const lock = locks.get(element);
      if (--lock.count === 0) {
        locks.delete(element);
        element.inert = lock.previous;
      }
    }
    held.clear();
  };
}
