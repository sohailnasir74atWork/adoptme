import { MAX_PINS, orderWithPins, togglePin, dropPins } from '../Code/ChatScreen/PrivateChat/inboxPins';

const chat = (id, ts) => ({ chatId: `c_${id}`, otherUserId: id, lastMessageTimestamp: ts });

describe('inbox pins', () => {
  test('pinned chats go first, newest pin on top, rest keep their order', () => {
    const chats = [chat('a', 5), chat('b', 4), chat('c', 3), chat('d', 2)];
    const out = orderWithPins(chats, { d: 100, b: 200 });
    expect(out.map(c => c.otherUserId)).toEqual(['b', 'd', 'a', 'c']);
  });

  test('no pins returns the same list', () => {
    const chats = [chat('a', 1)];
    expect(orderWithPins(chats, {})).toBe(chats);
  });

  test('pin, unpin and the cap', () => {
    const present = new Set(['a', 'b', 'c', 'd', 'e', 'f']);
    let pins = {};
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const r = togglePin(pins, id, present, 1);
      expect(r.result).toBe('pinned');
      pins = r.pins;
    }
    expect(Object.keys(pins)).toHaveLength(MAX_PINS);
    const full = togglePin(pins, 'f', present);
    expect(full.result).toBe('full');
    expect(full.pins).toBe(pins);
    const un = togglePin(pins, 'a', present);
    expect(un.result).toBe('unpinned');
    expect(un.pins.a).toBeUndefined();
  });

  test('pins of chats that are gone do not count toward the cap', () => {
    const pins = { a: 1, b: 1, c: 1, d: 1, gone: 1 };
    const r = togglePin(pins, 'e', new Set(['a', 'b', 'c', 'd', 'e']), 2);
    expect(r.result).toBe('pinned');
    expect(r.pins.gone).toBeUndefined();
    expect(r.pins.e).toBe(2);
  });

  test('dropPins removes blocked or deleted chats, same object if nothing changed', () => {
    const pins = { a: 1, b: 2 };
    expect(dropPins(pins, ['x'])).toBe(pins);
    expect(dropPins(pins, ['a'])).toEqual({ b: 2 });
  });
});
