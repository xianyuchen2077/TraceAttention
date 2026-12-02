'use strict';
class CancelAIMessage {
  static channel = 'study:ai-cancel';

  constructor(id) {
    this.id = id;
  }

  plan({ service }) {
    return { ok: true, cancelled: service.cancel(typeof this.id === 'string' ? this.id : undefined) };
  }
}
module.exports = CancelAIMessage;
