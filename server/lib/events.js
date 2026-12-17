const { EventEmitter } = require('events');
const bus = new EventEmitter();
// Events carry no patient data: {type, entity, id}. Clients refetch what they display.
const emit = (type, entity, id) => bus.emit('event', { type, entity, id, ts: Date.now() });
module.exports = { bus, emit };
