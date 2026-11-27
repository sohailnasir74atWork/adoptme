// Home quick actions → Calculator tab hand-off (simpler Home, 2026-11-27).
//
// "Pet Values" opens the Calculator tab with its Values side showing, and
// "Scanner" opens the calculator with the Trade Scanner up, instead of a second
// copy of the Values screen. Same pattern as CounterOffer/counterOffer.js: the
// calculator tab mounts lazily, so a scanner request waits here until
// HomeScreen takes it.
export const CALC_REQUEST = { VALUES: 'values', SCANNER: 'scanner' };

let pendingScanner = false;
const viewListeners = new Set();
const scannerListeners = new Set();

/** Home: ask for the Values side (VALUES) or the calculator with the scanner open (SCANNER). */
export const requestCalc = (kind) => {
  if (kind === CALC_REQUEST.SCANNER) pendingScanner = true;
  viewListeners.forEach((fn) => { try { fn(kind); } catch (e) { /* one listener must not block the rest */ } });
  if (kind === CALC_REQUEST.SCANNER) {
    scannerListeners.forEach((fn) => { try { fn(); } catch (e) { /* see above */ } });
  }
};

/** Tab host (MainTabs): switch the Calculator | Values header. */
export const subscribeCalcView = (fn) => {
  viewListeners.add(fn);
  return () => { viewListeners.delete(fn); };
};

/** Calculator: take (and clear) a waiting scanner request. */
export const takeScannerRequest = () => {
  const wanted = pendingScanner;
  pendingScanner = false;
  return wanted;
};

export const subscribeScannerRequest = (fn) => {
  scannerListeners.add(fn);
  return () => { scannerListeners.delete(fn); };
};
