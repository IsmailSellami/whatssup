const MAX_EVENTS = 8;

const status = {
  state: 'starting',
  connected: false,
  connecting: false,
  phone: null,
  qr: null,
  qrAt: null,
  lastError: null,
  disconnectedAt: null,
  reconnectInMs: null,
  workerStartedAt: new Date().toISOString(),
  events: [],
};

function set(next) {
  Object.assign(status, next);
}

function pushEvent(source, message) {
  status.events = [
    ...status.events,
    { at: new Date().toISOString(), source, message },
  ].slice(-MAX_EVENTS);
}

function getSnapshot() {
  return {
    ...status,
    events: [...status.events],
  };
}

export { status, set, pushEvent, getSnapshot, MAX_EVENTS };